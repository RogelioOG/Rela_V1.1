import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileWarning,
  Loader2,
  Plus,
  Printer,
  Save,
  Trash2,
} from 'lucide-react';
import { supabase, Account, JournalEntry, JournalLine, ThirdParty, AccountingPeriod } from '@/lib/supabase';
import { formatCOP, formatShortDate } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { NoOrgSelected } from '@/components/shared';

type AuditStatus = 'ok' | 'warning' | 'error';

interface AuditFinding {
  id: string;
  check: string;
  status: AuditStatus;
  message: string;
  detail?: string;
}

interface DianMapping {
  id: string;
  format_code: '1001' | '1007';
  concept_code: string;
  concept_name: string;
  account_id: string;
}

interface DianRow {
  concepto: string;
  nombreConcepto: string;
  nit: string;
  dv: string;
  apellido1: string;
  apellido2: string;
  nombre: string;
  razonSocial: string;
  direccion: string;
  departamento: string;
  ciudad: string;
  pagos: number;
  ingresos: number;
}

const DEFAULT_1001_CONCEPTS = [
  { code: '5010', name: 'Pago a empleados' },
  { code: '5011', name: 'Honorarios, comisiones y servicios' },
  { code: '5035', name: 'Pago a attorneys, contadores, apoderados' },
  { code: '5800', name: 'Otros pagos o abonos' },
];

const DEFAULT_1007_CONCEPTS = [
  { code: '1560', name: 'Arrendamiento de casas, apartamentos y oficinas' },
  { code: '1561', name: 'Cuotas de administración' },
  { code: '1535', name: 'Servicios de aseo y vigilancia' },
  { code: '1550', name: 'Servicios de mantenimiento y reparaciones' },
];

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8;') {
  const blob = new Blob(['\uFEFF' + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function csvEscape(s: string | number): string {
  const str = String(s ?? '');
  return /[";\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export default function CierrePage() {
  const { activeOrg } = useOrg();
  const currentYear = new Date().getFullYear();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [entries, setEntries] = useState<(JournalEntry & { journal_lines?: (JournalLine & { accounts?: Account })[] })[]>([]);
  const [thirdParties, setThirdParties] = useState<ThirdParty[]>([]);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);

  const [tab, setTab] = useState<'auditoria' | 'exogena' | 'checklist'>('auditoria');
  const [running, setRunning] = useState(false);
  const [findings, setFindings] = useState<AuditFinding[]>([]);
  const [hasRunAudit, setHasRunAudit] = useState(false);

  const [reportYear, setReportYear] = useState(currentYear);
  const [mappings, setMappings] = useState<DianMapping[]>([]);
  const [newFormat, setNewFormat] = useState<'1001' | '1007'>('1001');
  const [newConcept, setNewConcept] = useState('');
  const [newConceptName, setNewConceptName] = useState('');
  const [newAccountId, setNewAccountId] = useState('');
  const [savingMapping, setSavingMapping] = useState(false);

  const [checklistState, setChecklistState] = useState<Record<string, boolean>>({});
  const [checklistNotes, setChecklistNotes] = useState('');

  const load = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setError('');
    const [accsRes, jeRes, tpRes, periodsRes] = await Promise.all([
      supabase.from('accounts').select('*').eq('organization_id', activeOrg.id).order('code'),
      supabase.from('journal_entries').select('*, journal_lines(*, accounts(*))').eq('organization_id', activeOrg.id).order('date'),
      supabase.from('third_parties').select('*').eq('organization_id', activeOrg.id),
      supabase.from('accounting_periods').select('*').eq('organization_id', activeOrg.id).order('year').order('month'),
    ]);
    if (accsRes.error || jeRes.error) {
      setError('No se pudieron cargar los datos contables.');
      setLoading(false);
      return;
    }
    setAccounts((accsRes.data || []) as Account[]);
    setEntries((jeRes.data || []) as any[]);
    setThirdParties((tpRes.data || []) as ThirdParty[]);
    setPeriods((periodsRes.data || []) as AccountingPeriod[]);
    setLoading(false);
  }, [activeOrg]);

  const loadMappings = useCallback(async () => {
    if (!activeOrg) return;
    const { data } = await supabase
      .from('dian_concept_mappings')
      .select('*')
      .eq('organization_id', activeOrg.id)
      .order('format_code').order('concept_code');
    setMappings((data || []) as DianMapping[]);
  }, [activeOrg]);

  useEffect(() => { load(); loadMappings(); }, [load, loadMappings]);

  const allLines = useMemo(() => {
    const lines: (JournalLine & { accounts?: Account; entry_date: string; entry_desc: string })[] = [];
    for (const je of entries) {
      for (const jl of je.journal_lines || []) {
        lines.push({ ...jl, entry_date: je.date, entry_desc: je.description });
      }
    }
    return lines;
  }, [entries]);

  function runAudit() {
    if (!activeOrg) return;
    setRunning(true);
    const found: AuditFinding[] = [];
    const R = (check: string, status: AuditStatus, message: string, detail?: string) =>
      found.push({ id: `${check}-${found.length}`, check, status, message, detail });

    // 1. Asientos descuadrados
    const unbalanced = entries.filter(je => {
      const lines = je.journal_lines || [];
      const deb = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
      const cre = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
      return Math.abs(deb - cre) > 0.01;
    });
    R(
      'Asientos balanceados',
      unbalanced.length === 0 ? 'ok' : 'error',
      unbalanced.length === 0
        ? 'Todos los asientos cumplen partida doble (débitos = créditos).'
        : `${unbalanced.length} asiento(s) descuadrado(s) detectado(s).`,
      unbalanced.slice(0, 10).map(je => `${je.date}: ${je.description}`).join(' | ') || undefined
    );

    // 2. Asientos sin líneas
    const empty = entries.filter(je => (je.journal_lines || []).length === 0);
    R(
      'Asientos con líneas',
      empty.length === 0 ? 'ok' : 'warning',
      empty.length === 0
        ? 'Todos los asientos tienen al menos una línea contable.'
        : `${empty.length} asiento(s) sin líneas contables.`,
      empty.slice(0, 10).map(je => `${je.date}: ${je.description}`).join(' | ') || undefined
    );

    // 3. Cuentas de orden 8/9 emparejadas (diferencia global)
    const ordenDeudora = allLines.filter(l => l.accounts?.type === 'orden_deudora')
      .reduce((s, l) => s + Number(l.debit || 0) - Number(l.credit || 0), 0);
    const ordenAcreedora = allLines.filter(l => l.accounts?.type === 'orden_acreedora')
      .reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0);
    const ordenDiff = Math.abs(ordenDeudora - ordenAcreedora);
    R(
      'Cuentas de orden (8/9) pareadas',
      ordenDiff <= 0.01 ? 'ok' : 'warning',
      ordenDiff <= 0.01
        ? 'Las clases 8 y 9 están pareadas (débitos = créditos entre ambas).'
        : `Diferencia de ${formatCOP(ordenDiff)} entre orden deudora y acreedora. Revise las notas de orden.`,
      `Orden deudora: ${formatCOP(ordenDeudora)} · Orden acreedora: ${formatCOP(ordenAcreedora)}`
    );

    // 4. Cuentas con saldo contrario a su naturaleza
    const totalsByAccount: Record<string, { debit: number; credit: number }> = {};
    for (const l of allLines) {
      if (!l.accounts) continue;
      const t = totalsByAccount[l.accounts.id] || { debit: 0, credit: 0 };
      t.debit += Number(l.debit || 0);
      t.credit += Number(l.credit || 0);
      totalsByAccount[l.accounts.id] = t;
    }
    const debitNature = (type: string) => ['activo', 'gasto', 'costo', 'costo_ventas', 'orden_deudora'].includes(type);
    const opposite = accounts.filter(acc => {
      const t = totalsByAccount[acc.id];
      if (!t) return false;
      const bal = debitNature(acc.type) ? t.debit - t.credit : t.credit - t.debit;
      return bal < -0.01;
    });
    R(
      'Saldos según naturaleza',
      opposite.length === 0 ? 'ok' : 'warning',
      opposite.length === 0
        ? 'Ninguna cuenta presenta saldo contrario a su naturaleza.'
        : `${opposite.length} cuenta(s) con saldo contrario a su naturaleza (revisar).`,
      opposite.slice(0, 10).map(a => `${a.code} ${a.name}`).join(' | ') || undefined
    );

    // 5. Periodos abiertos con movimientos del año seleccionado
    const yearEntries = entries.filter(je => new Date(je.date).getFullYear() === reportYear);
    const openPeriods = periods.filter(p => p.status === 'open' && p.year === reportYear);
    const yearPeriods = periods.filter(p => p.year === reportYear);
    const missingPeriods: number[] = [];
    for (let m = 1; m <= 12; m++) {
      if (!yearEntries.some(je => Number(je.date.slice(5, 7)) === m)) continue;
      const p = yearPeriods.find(pp => pp.month === m);
      if (!p || p.status !== 'closed') missingPeriods.push(m);
    }
    R(
      'Periodos contables',
      missingPeriods.length === 0 ? 'ok' : 'warning',
      missingPeriods.length === 0
        ? `Todos los meses con movimientos de ${reportYear} están en periodo cerrado.`
        : `Meses con movimientos sin cerrar en ${reportYear}: ${missingPeriods.map(m => MONTH_LABELS[m - 1]).join(', ')}.`
    );
    if (openPeriods.length === 0) {
      R('Periodo de trabajo', 'warning', `No hay periodos abiertos en ${reportYear}. El siguiente cierre requerirá reabrir un periodo.`);
    }

    // 6. Terceros NIT en asientos manuales (coherencia exógena)
    const manualNoTp = entries.filter(je => je.is_manual && (je.journal_lines || []).some(l => !l.third_party_id));
    R(
      'Terceros en asientos manuales',
      manualNoTp.length === 0 ? 'ok' : 'warning',
      manualNoTp.length === 0
        ? 'Las líneas de asientos manuales tienen tercero asignado (requisito exógena).'
        : `${manualNoTp.length} asiento(s) manual(es) con líneas sin tercero.`,
      manualNoTp.slice(0, 10).map(je => `${je.date}: ${je.description}`).join(' | ') || undefined
    );

    setFindings(found);
    setHasRunAudit(true);
    setRunning(false);
  }

  // ============================================================
  // DIAN exógena export builders
  // ============================================================
  const tpById = useMemo(() => {
    const map: Record<string, ThirdParty> = {};
    for (const t of thirdParties) map[t.id] = t;
    return map;
  }, [thirdParties]);

  function computeDianRows(format: '1001' | '1007'): DianRow[] {
    const rowsMap: Record<string, DianRow> = {};
    const relevant = mappings.filter(m => m.format_code === format);

    for (const m of relevant) {
      const acc = accounts.find(a => a.id === m.account_id);
      if (!acc) continue;
      for (const l of allLines) {
        if (l.account_id !== m.account_id) continue;
        if (new Date(l.entry_date).getFullYear() !== reportYear) continue;
        const tp = l.third_party_id ? tpById[l.third_party_id] : null;
        const key = tp?.document_number || 'SIN-TERCERO';
        const row = rowsMap[key] || {
          concepto: m.concept_code,
          nombreConcepto: m.concept_name,
          nit: tp?.document_number || '',
          dv: '',
          apellido1: '', apellido2: '', nombre: '',
          razonSocial: tp?.type === 'proveedor' ? tp.name : '',
          direccion: tp?.address || '',
          departamento: '', ciudad: tp?.city || '',
          pagos: 0, ingresos: 0,
        };
        // 1001 = pagos (débitos de gasto), 1007 = ingresos (créditos de ingreso)
        if (format === '1001') row.pagos += Number(l.debit || 0) - Number(l.credit || 0);
        else row.ingresos += Number(l.credit || 0) - Number(l.debit || 0);
        rowsMap[key] = row;
      }
    }
    return Object.values(rowsMap).map(r => ({
      ...r,
      pagos: Math.max(0, r.pagos),
      ingresos: Math.max(0, r.ingresos),
    })).filter(r => (format === '1001' ? r.pagos : r.ingresos) > 0);
  }

  function buildDianTxt(format: '1001' | '1007'): string {
    // Simplified fixed-width layout: concept + NIT + value per line
    return computeDianRows(format)
      .map(r => [
        format.padStart(4, '0'),
        r.concepto.padStart(6, '0'),
        (r.nit || '').padEnd(15, ' '),
        (format === '1001' ? r.pagos : r.ingresos).toFixed(2).padStart(16, '0'),
      ].join(''))
      .join('\n');
  }

  function buildDianCsv(format: '1001' | '1007'): string {
    const header = format === '1001'
      ? ['Concepto', 'Nombre concepto', 'NIT', 'Razón social', 'Dirección', 'Ciudad', 'Pagos']
      : ['Concepto', 'Nombre concepto', 'NIT', 'Razón social', 'Dirección', 'Ciudad', 'Ingresos'];
    const rows = computeDianRows(format).map(r => [
      r.concepto, r.nombreConcepto, r.nit, r.razonSocial, r.direccion, r.ciudad,
      (format === '1001' ? r.pagos : r.ingresos).toFixed(2),
    ]);
    return [header, ...rows].map(r => r.map(csvEscape).join(';')).join('\n');
  }

  async function seedDefaultConcepts(format: '1001' | '1007') {
    if (!activeOrg) return;
    const defaults = format === '1001' ? DEFAULT_1001_CONCEPTS : DEFAULT_1007_CONCEPTS;
    const candidates = accounts.filter(a => format === '1001'
      ? ['gasto', 'costo', 'costo_ventas'].includes(a.type)
      : a.type === 'ingreso');
    if (candidates.length === 0) { setError('No hay cuentas de ' + (format === '1001' ? 'gasto' : 'ingreso') + ' para mapear.'); return; }

    const inserts = defaults.map((d, i) => ({
      organization_id: activeOrg.id,
      format_code: format,
      concept_code: d.code,
      concept_name: d.name,
      account_id: candidates[i % candidates.length].id,
    }));
    const { error: insError } = await supabase.from('dian_concept_mappings').upsert(inserts, {
      onConflict: 'organization_id,format_code,concept_code,account_id',
    });
    if (insError) setError(insError.message);
    await loadMappings();
  }

  async function addMapping() {
    if (!activeOrg) return;
    if (!newConcept.trim() || !newAccountId) { setError('Seleccione el concepto y la cuenta.'); return; }
    setSavingMapping(true);
    const { error: insError } = await supabase.from('dian_concept_mappings').insert({
      organization_id: activeOrg.id,
      format_code: newFormat,
      concept_code: newConcept.trim(),
      concept_name: newConceptName.trim(),
      account_id: newAccountId,
    });
    setSavingMapping(false);
    if (insError) { setError(insError.message); return; }
    setNewConcept(''); setNewConceptName(''); setNewAccountId('');
    await loadMappings();
  }

  async function removeMapping(id: string) {
    const { error: delError } = await supabase.from('dian_concept_mappings').delete().eq('id', id);
    if (delError) setError(delError.message);
    await loadMappings();
  }

  // ============================================================
  // Checklist de cierre
  // ============================================================
  const checklistItems = [
    { id: 'asientos', label: 'Todos los asientos del periodo registrados y balanceados' },
    { id: 'facturas', label: 'Facturas de proveedor registradas y pagos aplicados' },
    { id: 'recaudos', label: 'Recaudos y recibos de caja aplicados' },
    { id: 'conciliacion', label: 'Conciliación bancaria del mes realizada' },
    { id: 'fondos', label: 'Fondos operativos y Fondo de Imprevistos conciliados' },
    { id: 'orden', label: 'Cuentas de orden (8/9) pareadas y verificadas' },
    { id: 'ajustes', label: 'Asientos de ajuste y causación pendientes registrados' },
    { id: 'exogena', label: 'Exportación de exógena DIAN generada y revisada' },
    { id: 'notas', label: 'Notas a los estados financieros actualizadas' },
    { id: 'periodo', label: 'Periodo pasado a "En Revisión" y luego "Cerrado"' },
  ];

  const checklistDone = checklistItems.filter(i => checklistState[i.id]).length;

  function toggleChecklistItem(id: string) {
    setChecklistState(prev => ({ ...prev, [id]: !prev[id] }));
  }

  if (!activeOrg) return <NoOrgSelected />;

  const th = 'text-left text-xs font-semibold text-gray-600 uppercase px-4 py-2';

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Cierre Contable y Reportes</h1>
        <p className="text-gray-500 mt-1">Auditoría pre-cierre, exportación de exógena DIAN (1001/1007/1008/1009) y paquete de cierre imprimible</p>
      </div>

      <div className="flex gap-2 mb-5 flex-wrap">
        {([
          { id: 'auditoria', label: 'Auditoría Pre-Cierre' },
          { id: 'exogena', label: 'Exógena DIAN' },
          { id: 'checklist', label: 'Paquete de Cierre' },
        ] as const).map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === t.id ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      {loading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="w-6 h-6 animate-spin text-blue-600" /></div>
      ) : (
        <>
          {/* ============================================================ */}
          {/* AUDITORÍA */}
          {/* ============================================================ */}
          {tab === 'auditoria' && (
            <Card>
              <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">Validación Pre-Cierre</h3>
                  <p className="text-sm text-gray-500">Revise inconsistencias antes de pasar los periodos a "Cerrado"</p>
                </div>
                <div className="flex items-center gap-3">
                  <Select value={String(reportYear)} onChange={e => setReportYear(Number(e.target.value))} className="w-32">
                    {[0, 1, 2, 3, 4].map(o => <option key={currentYear - o} value={currentYear - o}>{currentYear - o}</option>)}
                  </Select>
                  <Button onClick={runAudit} disabled={running}>
                    {running ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ClipboardCheck className="w-4 h-4" />}
                    Ejecutar auditoría
                  </Button>
                </div>
              </div>
              {!hasRunAudit ? (
                <div className="p-12 text-center text-gray-500">
                  Ejecute la auditoría para validar asientos, cuentas de orden, saldos, periodos y terceros antes del cierre.
                </div>
              ) : (
                <div className="divide-y divide-gray-100">
                  {findings.map(f => (
                    <div key={f.id} className="px-6 py-3 flex items-start gap-3">
                      {f.status === 'ok'
                        ? <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 shrink-0" />
                        : f.status === 'warning'
                          ? <AlertTriangle className="w-5 h-5 text-yellow-600 mt-0.5 shrink-0" />
                          : <FileWarning className="w-5 h-5 text-red-600 mt-0.5 shrink-0" />}
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-gray-900">{f.check}</span>
                          {f.status === 'ok' && <Badge variant="green">OK</Badge>}
                          {f.status === 'warning' && <Badge variant="yellow">Revisar</Badge>}
                          {f.status === 'error' && <Badge variant="red">Error</Badge>}
                        </div>
                        <p className="text-sm text-gray-600 mt-0.5">{f.message}</p>
                        {f.detail && <p className="text-xs text-gray-400 mt-1 break-words">{f.detail}</p>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {/* ============================================================ */}
          {/* EXÓGENA DIAN */}
          {/* ============================================================ */}
          {tab === 'exogena' && (
            <div className="space-y-4">
              <Card>
                <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900">Mapeo de conceptos DIAN</h3>
                    <p className="text-sm text-gray-500">Asocie conceptos de los formatos 1001 (pagos) y 1007 (ingresos) a cuentas PUC. 1008/1009 se derivan de estos.</p>
                  </div>
                  <Select value={String(reportYear)} onChange={e => setReportYear(Number(e.target.value))} className="w-32">
                    {[0, 1, 2, 3, 4].map(o => <option key={currentYear - o} value={currentYear - o}>{currentYear - o}</option>)}
                  </Select>
                </div>
                <div className="px-6 py-4 grid grid-cols-1 md:grid-cols-5 gap-3 border-b border-gray-100">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Formato</label>
                    <Select value={newFormat} onChange={e => setNewFormat(e.target.value as '1001' | '1007')}>
                      <option value="1001">1001 — Pagos</option>
                      <option value="1007">1007 — Ingresos</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Código concepto</label>
                    <Input value={newConcept} onChange={e => setNewConcept(e.target.value)} placeholder="Ej: 5010" />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Nombre concepto</label>
                    <Input value={newConceptName} onChange={e => setNewConceptName(e.target.value)} placeholder="Ej: Pago a empleados" />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Cuenta PUC</label>
                    <Select value={newAccountId} onChange={e => setNewAccountId(e.target.value)}>
                      <option value="">— Seleccione —</option>
                      {accounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                    </Select>
                  </div>
                  <div className="flex items-end gap-2">
                    <Button onClick={addMapping} disabled={savingMapping}>
                      {savingMapping ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4" />} Agregar
                    </Button>
                  </div>
                </div>
                <div className="px-6 pb-4">
                  <button
                    className="text-xs text-blue-600 hover:text-blue-800 mb-3"
                    onClick={() => seedDefaultConcepts(newFormat)}
                  >
                    Cargar conceptos sugeridos para {newFormat === '1001' ? 'pagos' : 'ingresos'} de propiedad horizontal
                  </button>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="bg-gray-50">
                        <th className={th}>Formato</th><th className={th}>Concepto</th><th className={th}>Nombre</th><th className={th}>Cuenta</th><th className="px-4 py-2"></th>
                      </tr></thead>
                      <tbody className="divide-y divide-gray-100">
                        {mappings.length === 0 ? (
                          <tr><td colSpan={5} className="px-4 py-6 text-center text-gray-500">Sin mapeos. Agregue conceptos o cargue los sugeridos.</td></tr>
                        ) : mappings.map(m => {
                          const acc = accounts.find(a => a.id === m.account_id);
                          return (
                            <tr key={m.id} className="hover:bg-gray-50">
                              <td className="px-4 py-2"><Badge variant={m.format_code === '1001' ? 'blue' : 'green'}>{m.format_code}</Badge></td>
                              <td className="px-4 py-2 font-mono text-xs">{m.concept_code}</td>
                              <td className="px-4 py-2">{m.concept_name}</td>
                              <td className="px-4 py-2">{acc ? `${acc.code} · ${acc.name}` : '—'}</td>
                              <td className="px-4 py-2 text-right">
                                <button onClick={() => removeMapping(m.id)} className="text-red-600 hover:text-red-800"><Trash2 className="w-4 h-4" /></button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </Card>

              {(['1001', '1007'] as const).map(fmt => {
                const rows = computeDianRows(fmt);
                const total = rows.reduce((s, r) => s + (fmt === '1001' ? r.pagos : r.ingresos), 0);
                return (
                  <Card key={fmt}>
                    <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-lg font-semibold text-gray-900">
                          Formato {fmt} — {fmt === '1001' ? 'Pagos' : 'Ingresos'} {reportYear}
                        </h3>
                        <p className="text-sm text-gray-500">{rows.length} registro(s) · Total {formatCOP(total)}</p>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" onClick={() => downloadText(`exogena-${fmt}-${reportYear}.txt`, buildDianTxt(fmt))} disabled={rows.length === 0}>
                          <Download className="w-4 h-4" /> TXT
                        </Button>
                        <Button variant="outline" onClick={() => downloadText(`exogena-${fmt}-${reportYear}.csv`, buildDianCsv(fmt), 'text/csv;charset=utf-8;')} disabled={rows.length === 0}>
                          <Download className="w-4 h-4" /> CSV
                        </Button>
                        <Button variant="outline" onClick={() => window.print()}>
                          <Printer className="w-4 h-4" /> Imprimir
                        </Button>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead><tr className="bg-gray-50">
                          <th className={th}>Concepto</th><th className={th}>NIT</th><th className={th}>Razón social / Tercero</th><th className={th}>Ciudad</th>
                          <th className="text-right text-xs font-semibold text-gray-600 uppercase px-4 py-2">{fmt === '1001' ? 'Pagos' : 'Ingresos'}</th>
                        </tr></thead>
                        <tbody className="divide-y divide-gray-100">
                          {rows.length === 0 ? (
                            <tr><td colSpan={5} className="px-4 py-6 text-center text-gray-500">Sin datos para {reportYear}. Verifique el mapeo de conceptos.</td></tr>
                          ) : rows.map((r, i) => (
                            <tr key={i} className="hover:bg-gray-50">
                              <td className="px-4 py-2"><span className="font-mono text-xs">{r.concepto}</span> · {r.nombreConcepto}</td>
                              <td className="px-4 py-2">{r.nit || '—'}</td>
                              <td className="px-4 py-2">{r.razonSocial || 'Sin tercero'}</td>
                              <td className="px-4 py-2">{r.ciudad || '—'}</td>
                              <td className="px-4 py-2 text-right font-medium">{formatCOP(fmt === '1001' ? r.pagos : r.ingresos)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="px-6 py-3 bg-blue-50 border-t border-blue-100 text-xs text-blue-600">
                      El TXT usa un layout de ancho fijo simplificado. Antes de radicar, valide la estructura vigente exigida por la DIAN y los códigos de concepto con su contador.
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          {/* ============================================================ */}
          {/* CHECKLIST */}
          {/* ============================================================ */}
          {tab === 'checklist' && (
            <div className="print-area">
              <Card>
                <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 print:hidden">
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900">Paquete de Cierre {reportYear}</h3>
                    <p className="text-sm text-gray-500">{checklistDone} de {checklistItems.length} pasos completados</p>
                  </div>
                  <Button variant="outline" onClick={() => window.print()}>
                    <Printer className="w-4 h-4" /> Imprimir paquete
                  </Button>
                </div>

                <div className="hidden print:block px-6 pt-4">
                  <h1 className="text-xl font-bold">Rela ERP — Paquete de Cierre Contable {reportYear}</h1>
                  <p className="text-sm text-gray-600">{activeOrg.name} · Generado: {formatShortDate(new Date().toISOString())}</p>
                </div>

                <div className="px-6 py-4">
                  <div className="mb-4 h-2 rounded-full bg-gray-100 overflow-hidden print:hidden">
                    <div className="h-full bg-green-500 rounded-full transition-all" style={{ width: `${(checklistDone / checklistItems.length) * 100}%` }} />
                  </div>
                  <div className="space-y-2">
                    {checklistItems.map(item => (
                      <label key={item.id} className="flex items-start gap-3 p-3 rounded-lg border border-gray-100 hover:bg-gray-50 cursor-pointer break-inside-avoid print:break-inside-avoid">
                        <input
                          type="checkbox"
                          checked={!!checklistState[item.id]}
                          onChange={() => toggleChecklistItem(item.id)}
                          className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span className={`text-sm ${checklistState[item.id] ? 'text-gray-400 line-through' : 'text-gray-800'}`}>{item.label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="mt-6">
                    <label className="block text-sm font-medium text-gray-700 mb-1">Observaciones del cierre</label>
                    <textarea
                      value={checklistNotes}
                      onChange={e => setChecklistNotes(e.target.value)}
                      rows={4}
                      placeholder="Observaciones, pendientes y responsable del cierre…"
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 print:border-0"
                    />
                  </div>

                  <div className="mt-8 grid grid-cols-2 gap-8 print:grid-cols-2">
                    <div className="border-t border-gray-400 pt-2 text-xs text-gray-500">Contador / Responsable</div>
                    <div className="border-t border-gray-400 pt-2 text-xs text-gray-500">Representante / Administrador</div>
                  </div>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
