import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Printer,
  Receipt,
  RotateCcw,
  Scale,
  Table as TableIcon,
} from 'lucide-react';
import {
  supabase,
  Unit,
  BillingConcept,
  PaymentHierarchyConfig,
} from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { NoOrgSelected } from '@/components/shared';
import {
  buildDetailedDueItems,
  DetailedDueItem,
  roundMoney,
} from '@/components/treasury/receiptAllocation';

type ReportKey =
  | 'statement_summary'
  | 'statement_detailed'
  | 'by_concept'
  | 'by_aging'
  | 'receipts_list'
  | 'paz_y_salvo'
  | 'treasury_notes'
  | 'delinquency';

interface PaymentMethodOption {
  id: string;
  name: string;
}

interface ThirdPartyOption {
  id: string;
  name: string;
  document_number?: string | null;
  phone?: string | null;
  email?: string | null;
}

interface ConceptColumnDef {
  key: string;
  label: string;
  conceptId?: string;
  isAdvance?: boolean;
}

function todayISO(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function unitLabelText(u: any): string {
  if (!u) return '—';
  return u.tower ? `Torre ${u.tower} · ${u.unit_label}` : String(u.unit_label || '—');
}

function normalizeStatusText(val?: string | null): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '_');
}

function isAllowedPaymentPlanStatus(status?: string | null): boolean {
  const norm = normalizeStatusText(status);
  return (
    norm === 'en_cumplimiento' ||
    norm === 'cumplimiento' ||
    norm === 'finalizado' ||
    norm === 'finalizada'
  );
}

function extractOwnerDetails(
  u: any,
  tpMap: Map<string, ThirdPartyOption>
): {
  names: string[];
  documents: string[];
  phones: string[];
  emails: string[];
} {
  const names: string[] = [];
  const documents: string[] = [];
  const phones: string[] = [];
  const emails: string[] = [];

  const pushUnique = (arr: string[], val?: string | null) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    if (!arr.some(existing => existing.toLowerCase() === clean.toLowerCase())) {
      arr.push(clean);
    }
  };

  const pushSplitNames = (val?: string | null) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    clean
      .split(/[\/,&;]+|\s+\by\b\s+/i)
      .map(s => s.trim())
      .filter(Boolean)
      .forEach(part => pushUnique(names, part));
  };

  if (u?.third_party_id) {
    const tp = tpMap.get(String(u.third_party_id));
    if (tp?.name) pushSplitNames(tp.name);
    if (tp?.document_number) pushUnique(documents, tp.document_number);
    if (tp?.phone) pushUnique(phones, tp.phone);
    if (tp?.email) pushUnique(emails, tp.email);
  }

  if (Array.isArray(u?.owners) && u.owners.length > 0) {
    u.owners.forEach((own: any) => {
      if (typeof own === 'string') {
        pushSplitNames(own);
      } else if (own && typeof own === 'object') {
        const linkedTp = own.third_party_id ? tpMap.get(String(own.third_party_id)) : undefined;
        pushSplitNames(own.name || own.full_name || linkedTp?.name);
        pushUnique(
          documents,
          own.document_number || own.document || own.identification || linkedTp?.document_number
        );
        pushUnique(phones, own.phone || own.mobile || linkedTp?.phone);
        pushUnique(emails, own.email || linkedTp?.email);
      }
    });
  }

  if (Array.isArray(u?.owner_names)) {
    u.owner_names.forEach((n: any) => pushSplitNames(n));
  }
  if (Array.isArray(u?.secondary_owners)) {
    u.secondary_owners.forEach((n: any) => {
      if (typeof n === 'string') pushSplitNames(n);
      else if (n?.name) pushSplitNames(n.name);
    });
  }

  if (u?.owner_name) pushSplitNames(u.owner_name);
  if (u?.secondary_owner_name) pushSplitNames(u.secondary_owner_name);
  if (u?.co_owner_name) pushSplitNames(u.co_owner_name);

  if (u?.owner_document) pushUnique(documents, u.owner_document);
  if (u?.secondary_owner_document) pushUnique(documents, u.secondary_owner_document);
  if (u?.owner_phone) pushUnique(phones, u.owner_phone);
  if (u?.secondary_owner_phone) pushUnique(phones, u.secondary_owner_phone);
  if (u?.owner_email) pushUnique(emails, u.owner_email);
  if (u?.secondary_owner_email) pushUnique(emails, u.secondary_owner_email);

  return { names, documents, phones, emails };
}

function formatOwnerNamesSlash(
  u: any,
  tpMap: Map<string, ThirdPartyOption>
): string {
  const { names } = extractOwnerDetails(u, tpMap);
  return names.length > 0 ? names.join(' / ') : '—';
}

function formatOwnerDocsSlash(
  u: any,
  tpMap: Map<string, ThirdPartyOption>
): string {
  const { documents } = extractOwnerDetails(u, tpMap);
  return documents.length > 0 ? documents.join(' / ') : '—';
}

function formatOwnerPhonesSlash(
  u: any,
  tpMap: Map<string, ThirdPartyOption>
): string {
  const { phones } = extractOwnerDetails(u, tpMap);
  return phones.length > 0 ? phones.join(' / ') : '—';
}

function formatOwnerEmailsSlash(
  u: any,
  tpMap: Map<string, ThirdPartyOption>
): string {
  const { emails } = extractOwnerDetails(u, tpMap);
  return emails.length > 0 ? emails.join(' / ') : '—';
}

function daysPastDue(dueDateStr: string | null | undefined, cutoffDateStr: string): number {
  if (!dueDateStr || !cutoffDateStr) return 0;
  const due = new Date(`${dueDateStr.slice(0, 10)}T00:00:00`);
  const cut = new Date(`${cutoffDateStr.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(due.getTime()) || Number.isNaN(cut.getTime())) return 0;
  return Math.floor((cut.getTime() - due.getTime()) / 86400000);
}

function classifyConcept(
  code?: string | null,
  name?: string | null,
  isLateInterest?: boolean
): 'admon' | 'intereses' | 'retroactivo' | 'cuotaExtra' | 'other' {
  const c = String(code || '').toUpperCase().trim();
  const n = String(name || '').toUpperCase().trim();
  if (isLateInterest || c.startsWith('MORA') || n.includes('INTERES')) {
    return 'intereses';
  }
  if (c === 'REA' || n.includes('RETRO')) {
    return 'retroactivo';
  }
  if (c === 'EXT' || n.includes('EXTRAORDINARIA') || n.includes('CUOTA EXTRA')) {
    return 'cuotaExtra';
  }
  if (c === 'ADM' || n.includes('ADMINISTRACI') || n.includes('ADMON')) {
    return 'admon';
  }
  return 'other';
}

function noteLineSignedDelta(parentNote: any, line: any): number {
  const val = roundMoney(
    Number(line?.amount || 0) +
      Number(line?.discount_amount || 0) +
      Number(line?.advance_amount || 0)
  );
  if (val === 0) return 0;

  const noteType = String(parentNote?.note_type || '').toUpperCase().trim();
  const section = String(line?.section || '').toLowerCase().trim();

  if (section === 'abono') return -Math.abs(val);
  if (section === 'cargo') return Math.abs(val);

  if (noteType === 'ND') return Math.abs(val);
  if (noteType === 'NC') return -Math.abs(val);
  return 0;
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const sep = ';';
  const lines = [
    headers.map(h => `"${String(h).replace(/"/g, '""')}"`).join(sep),
    ...rows.map(r =>
      r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(sep)
    ),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const REPORT_TABS: { key: ReportKey; label: string; icon: any }[] = [
  { key: 'statement_summary', label: 'Estado de Cuenta Resumido', icon: TableIcon },
  { key: 'statement_detailed', label: 'Estado de Cuenta Detallado', icon: FileText },
  { key: 'by_concept', label: 'Cartera por Conceptos', icon: Layers },
  { key: 'by_aging', label: 'Cartera por Edades', icon: FileSpreadsheet },
  { key: 'receipts_list', label: 'Relación de Recaudos', icon: Receipt },
  { key: 'paz_y_salvo', label: 'Paz y Salvo', icon: CheckCircle2 },
  { key: 'treasury_notes', label: 'Notas NC / ND / NT', icon: Scale },
  { key: 'delinquency', label: 'Cartera Morosa', icon: AlertTriangle },
];

export function PortfolioReportsTab() {
  const { activeOrg } = useOrg();
  const today = todayISO();

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [activeReport, setActiveReport] = useState<ReportKey>('statement_summary');
  const [cutoffDate, setCutoffDate] = useState<string>(today);
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [selectedUnitId, setSelectedUnitId] = useState<string>('');
  const [selectedTower, setSelectedTower] = useState<string>('ALL');
  const [selectedConceptId, setSelectedConceptId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [includeNames, setIncludeNames] = useState<boolean>(false);

  const [excludeAdvancesInConcept, setExcludeAdvancesInConcept] = useState<boolean>(false);
  const [onlyAdvancesInConcept, setOnlyAdvancesInConcept] = useState<boolean>(false);
  const [sortReceiptsByDate, setSortReceiptsByDate] = useState<boolean>(false);

  // Opciones de Paz y Salvo
  const [pazYSalvoGeneralInfo, setPazYSalvoGeneralInfo] = useState<string>('');
  const [pazYSalvoPurpose, setPazYSalvoPurpose] = useState<string>('');
  const [pazYSalvoCity, setPazYSalvoCity] = useState<string>('Cali');
  const [pazYSalvoSigner, setPazYSalvoSigner] = useState<string>('Administración / Representación Legal');

  // Opciones de Cartera Morosa
  const [showDelinquencyContact, setShowDelinquencyContact] = useState<boolean>(true);
  const [includeCompliantOrFinishedPlans, setIncludeCompliantOrFinishedPlans] =
    useState<boolean>(false);

  const [units, setUnits] = useState<Unit[]>([]);
  const [concepts, setConcepts] = useState<BillingConcept[]>([]);
  const [hierarchy, setHierarchy] = useState<PaymentHierarchyConfig[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodOption[]>([]);
  const [thirdParties, setThirdParties] = useState<ThirdPartyOption[]>([]);
  const [dues, setDues] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);
  const [receiptAllocations, setReceiptAllocations] = useState<any[]>([]);
  const [notes, setNotes] = useState<any[]>([]);
  const [noteLines, setNoteLines] = useState<any[]>([]);
  const [paymentPlans, setPaymentPlans] = useState<any[]>([]);

  const handleClearFilters = useCallback(() => {
    setCutoffDate(today);
    setDateFrom('');
    setDateTo('');
    setSelectedTower('ALL');
    setSelectedUnitId('');
    setSelectedConceptId('ALL');
    setStatusFilter('ALL');
    setIncludeNames(false);
    setExcludeAdvancesInConcept(false);
    setOnlyAdvancesInConcept(false);
    setSortReceiptsByDate(false);
    setIncludeCompliantOrFinishedPlans(false);
  }, [today]);

  const loadData = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setErrorMsg('');

    const [
      unitsRes,
      conceptsRes,
      hierarchyRes,
      pmRes,
      tpRes,
      duesRes,
      invRes,
      recRes,
      allocRes,
      notesRes,
      noteLinesRes,
      plansRes,
    ] = await Promise.all([
      supabase
        .from('units')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('tower', { ascending: true })
        .order('unit_label', { ascending: true }),
      supabase
        .from('billing_concepts')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('name', { ascending: true }),
      supabase
        .from('payment_hierarchy_configs')
        .select('*, billing_concept:billing_concepts!concept_id(*)')
        .eq('organization_id', activeOrg.id)
        .order('priority_order', { ascending: true }),
      supabase
        .from('payment_methods')
        .select('id, name')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true),
      supabase
        .from('third_parties')
        .select('*')
        .eq('organization_id', activeOrg.id),
      supabase
        .from('dues')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('due_date', { ascending: true }),
      supabase
        .from('invoices')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('issue_date', { ascending: true }),
      supabase
        .from('receipts')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('payment_date', { ascending: true }),
      supabase.from('receipt_allocations').select('*'),
      supabase
        .from('treasury_notes')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('accounting_date', { ascending: true }),
      supabase
        .from('treasury_note_lines')
        .select('*')
        .eq('organization_id', activeOrg.id),
      supabase
        .from('payment_plans')
        .select('*')
        .eq('organization_id', activeOrg.id),
    ]);

    if (unitsRes.error || conceptsRes.error || duesRes.error) {
      setErrorMsg('No se pudieron cargar los datos de cartera para los reportes.');
      setLoading(false);
      return;
    }

    setUnits((unitsRes.data || []) as Unit[]);
    setConcepts((conceptsRes.data || []) as BillingConcept[]);
    setHierarchy((hierarchyRes.data || []) as PaymentHierarchyConfig[]);
    setPaymentMethods((pmRes.data || []) as PaymentMethodOption[]);
    setThirdParties((tpRes.data || []) as ThirdPartyOption[]);
    setDues(duesRes.data || []);
    setInvoices(invRes.data || []);
    setReceipts(recRes.data || []);
    setReceiptAllocations(allocRes.data || []);
    setNotes(notesRes.data || []);
    setNoteLines(noteLinesRes.data || []);
    setPaymentPlans(plansRes.data || []);
    setLoading(false);
  }, [activeOrg]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const isDateAllowed = useCallback(
    (docDateStr?: string | null) => {
      const dt = String(docDateStr || '').slice(0, 10);
      if (!dt) return true;
      if (dateFrom && dt < dateFrom) return false;
      if (dateTo && dt > dateTo) return false;
      if (!dateFrom && !dateTo && cutoffDate && dt > cutoffDate) return false;
      return true;
    },
    [cutoffDate, dateFrom, dateTo]
  );

  const effectiveCutoff = useMemo(() => {
    return dateTo || cutoffDate || today;
  }, [dateTo, cutoffDate, today]);

  const isStatusAllowed = useCallback(
    (st?: string | null) => {
      const status = String(st || 'pendiente').toLowerCase();
      if (statusFilter === 'ALL') {
        return status !== 'anulado' && status !== 'void';
      }
      return status === statusFilter.toLowerCase();
    },
    [statusFilter]
  );

  const towers = useMemo(() => {
    const set = new Set<string>();
    units.forEach(u => {
      if (u.tower) set.add(String(u.tower));
    });
    return Array.from(set).sort();
  }, [units]);

  const filteredUnits = useMemo(() => {
    return units.filter(u => {
      if (selectedTower !== 'ALL' && String(u.tower || '') !== selectedTower) return false;
      if (selectedUnitId && String(u.id) !== selectedUnitId) return false;
      return true;
    });
  }, [units, selectedTower, selectedUnitId]);

  const allowedUnitIds = useMemo(() => {
    return new Set(filteredUnits.map(u => String(u.id)));
  }, [filteredUnits]);

  const unitMap = useMemo(() => {
    const m = new Map<string, any>();
    units.forEach(u => m.set(String(u.id), u));
    return m;
  }, [units]);

  const conceptMap = useMemo(() => {
    const m = new Map<string, BillingConcept>();
    concepts.forEach(c => m.set(String(c.id), c));
    return m;
  }, [concepts]);

  const activeConceptById = useMemo(() => {
    const m = new Map<string, BillingConcept>();
    concepts.forEach(c => {
      if (c.is_active !== false) {
        m.set(String(c.id), c);
      }
    });
    return m;
  }, [concepts]);

  const pmMap = useMemo(() => {
    const m = new Map<string, string>();
    paymentMethods.forEach(p => m.set(String(p.id), p.name));
    return m;
  }, [paymentMethods]);

  const tpMap = useMemo(() => {
    const m = new Map<string, ThirdPartyOption>();
    thirdParties.forEach(t => m.set(String(t.id), t));
    return m;
  }, [thirdParties]);

  const dueByIdMap = useMemo(() => {
    const m = new Map<string, any>();
    dues.forEach(d => m.set(String(d.id), d));
    return m;
  }, [dues]);

  const receiptByIdMap = useMemo(() => {
    const m = new Map<string, any>();
    receipts.forEach(r => m.set(String(r.id), r));
    return m;
  }, [receipts]);

  const noteByIdMap = useMemo(() => {
    const m = new Map<string, any>();
    notes.forEach(n => m.set(String(n.id), n));
    return m;
  }, [notes]);

  const allocsByReceiptId = useMemo(() => {
    const m = new Map<string, any[]>();
    receiptAllocations.forEach(al => {
      const rid = String(al.receipt_id || '');
      if (!m.has(rid)) m.set(rid, []);
      m.get(rid)!.push(al);
    });
    return m;
  }, [receiptAllocations]);

  // Acuerdos de pago por unidad:
  // - allowedPlanByUnit: solo estados "En cumplimiento" o "Finalizado"
  // - anyPlanByUnit: cualquier acuerdo de pago activo/registrado en la unidad
  const paymentPlanStateByUnit = useMemo(() => {
    const allowedPlanByUnit = new Map<string, string>();
    const anyPlanByUnit = new Map<string, string>();

    paymentPlans.forEach(plan => {
      const uid = String(plan.unit_id || '');
      if (!uid) return;
      const rawStatus = String(plan.status || '').trim();
      const norm = normalizeStatusText(rawStatus);
      if (norm === 'anulado' || norm === 'cancelado' || norm === 'rechazado') return;

      if (!anyPlanByUnit.has(uid)) {
        anyPlanByUnit.set(uid, rawStatus || 'Acuerdo de pago');
      }
      if (isAllowedPaymentPlanStatus(rawStatus)) {
        const label =
          norm === 'finalizado' || norm === 'finalizada'
            ? 'Finalizado'
            : 'En cumplimiento';
        allowedPlanByUnit.set(uid, label);
      }
    });

    return { allowedPlanByUnit, anyPlanByUnit };
  }, [paymentPlans]);

  const getInvoiceBaseConceptAmounts = useCallback(
    (inv: any) => {
      const uid = String(inv.unit_id || '');
      const period = String(inv.period || '');
      const snapItems = Array.isArray(inv.items_snapshot) ? inv.items_snapshot : [];

      const restoredByConcept = new Map<string, number>();

      receiptAllocations.forEach(al => {
        const rec = receiptByIdMap.get(String(al.receipt_id || ''));
        if (!rec || !isStatusAllowed(rec.status)) return;
        const dueObj = al.due_id ? dueByIdMap.get(String(al.due_id)) : null;
        const alUnit = String(dueObj?.unit_id || rec.unit_id || '');
        const alPeriod = String(dueObj?.period || al.period || '');
        if (alUnit === uid && alPeriod === period) {
          const cid = String(al.concept_id || '');
          const applied = roundMoney(
            Number(al.capital_applied || 0) +
              Number(al.interest_applied || 0) +
              Number(al.discount_applied || 0)
          );
          if (cid && applied > 0) {
            restoredByConcept.set(cid, roundMoney((restoredByConcept.get(cid) || 0) + applied));
          }
        }
      });

      noteLines.forEach(ln => {
        const parent = noteByIdMap.get(String(ln.note_id || ''));
        if (!parent || !isStatusAllowed(parent.status)) return;
        const dueObj = ln.due_id ? dueByIdMap.get(String(ln.due_id)) : null;
        const lnUnit = String(ln.unit_id || dueObj?.unit_id || parent.unit_id || '');
        const lnPeriod = String(ln.period || dueObj?.period || '');
        if (lnUnit === uid && lnPeriod === period) {
          const cid = String(ln.concept_id || ln.conceptId || '');
          const delta = noteLineSignedDelta(parent, ln);
          if (cid && Math.abs(delta) > 0) {
            restoredByConcept.set(cid, roundMoney((restoredByConcept.get(cid) || 0) - delta));
          }
        }
      });

      const result: {
        conceptId?: string;
        code: string;
        name: string;
        baseAmount: number;
        isLateInterest: boolean;
      }[] = [];

      if (snapItems.length > 0) {
        snapItems.forEach((it: any) => {
          const cid = String(it.conceptId ?? it.concept_id ?? it.billing_concept_id ?? '');
          const cObj = cid ? conceptMap.get(cid) : undefined;
          const currentSnapAmt = roundMoney(Number(it.amount ?? it.total ?? it.value ?? 0));
          const restoredDelta = cid ? roundMoney(restoredByConcept.get(cid) || 0) : 0;
          const originalAmt = roundMoney(Math.max(currentSnapAmt + restoredDelta, 0));

          result.push({
            conceptId: cid || undefined,
            code: cObj?.code || String(it.conceptCode ?? it.concept_code ?? ''),
            name:
              cObj?.name ||
              String(it.conceptName ?? it.concept_name ?? it.name ?? 'Concepto'),
            baseAmount: originalAmt,
            isLateInterest: Boolean(
              cObj?.is_late_interest ?? it.isLateInterest ?? it.is_late_interest
            ),
          });
        });

        const intr = roundMoney(Number(inv.interest_amount || 0));
        const hasInterestInSnap = result.some(
          r => classifyConcept(r.code, r.name, r.isLateInterest) === 'intereses'
        );
        if (intr > 0 && !hasInterestInSnap) {
          const moraConcept = concepts.find(c => c.is_late_interest);
          result.push({
            conceptId: moraConcept?.id ? String(moraConcept.id) : undefined,
            code: moraConcept?.code || 'MORA_ADM',
            name: moraConcept?.name || 'Intereses de Mora',
            baseAmount: intr,
            isLateInterest: true,
          });
        }
      } else {
        const sub = roundMoney(Number(inv.subtotal || 0));
        const intr = roundMoney(Number(inv.interest_amount || 0));
        if (sub > 0) {
          const admConcept = concepts.find(
            c =>
              !c.is_late_interest &&
              classifyConcept(c.code, c.name, false) === 'admon'
          );
          result.push({
            conceptId: admConcept?.id ? String(admConcept.id) : undefined,
            code: admConcept?.code || 'ADM',
            name: admConcept?.name || 'Cuota de Administración',
            baseAmount: sub,
            isLateInterest: false,
          });
        }
        if (intr > 0) {
          const moraConcept = concepts.find(c => c.is_late_interest);
          result.push({
            conceptId: moraConcept?.id ? String(moraConcept.id) : undefined,
            code: moraConcept?.code || 'MORA_ADM',
            name: moraConcept?.name || 'Intereses de Mora',
            baseAmount: intr,
            isLateInterest: true,
          });
        }
      }

      return result;
    },
    [
      conceptMap,
      concepts,
      receiptAllocations,
      receiptByIdMap,
      dueByIdMap,
      noteLines,
      noteByIdMap,
      isStatusAllowed,
    ]
  );

  // Motor unificado de partidas con cruces reales (facturas/cuotas + recibos + notas NC/ND/NT)
  const reconciledItemsByUnit = useMemo(() => {
    type ReconciledEntry = {
      id: string;
      unitId: string;
      period: string;
      dueDate: string;
      conceptId?: string;
      conceptKey: string;
      conceptCode: string;
      conceptName: string;
      netBalance: number;
    };

    const byUnit = new Map<string, ReconciledEntry[]>();
    filteredUnits.forEach(u => byUnit.set(String(u.id), []));

    const periodDueDateMap = new Map<string, string>();
    dues.forEach(d => {
      const uid = String(d.unit_id || '');
      const p = String(d.period || '');
      const dt = String(d.due_date || d.period_start || '');
      if (uid && p && dt && !periodDueDateMap.has(`${uid}__${p}`)) {
        periodDueDateMap.set(`${uid}__${p}`, dt);
      }
    });

    const entriesMap = new Map<string, ReconciledEntry>();

    const getEntry = (
      uid: string,
      period: string,
      dueDate: string,
      cid: string | undefined,
      code: string,
      name: string
    ) => {
      const colKey = cid ? `cid_${cid}` : `lbl_${String(name || 'CONCEPTO').toUpperCase()}`;
      const k = `${uid}__${period}__${colKey}`;
      if (!entriesMap.has(k)) {
        entriesMap.set(k, {
          id: k,
          unitId: uid,
          period,
          dueDate:
            dueDate ||
            periodDueDateMap.get(`${uid}__${period}`) ||
            (period.length >= 7 ? `${period.slice(0, 7)}-01` : effectiveCutoff),
          conceptId: cid,
          conceptKey: colKey,
          conceptCode: code,
          conceptName: name,
          netBalance: 0,
        });
      }
      const ent = entriesMap.get(k)!;
      if (dueDate && !ent.dueDate) ent.dueDate = dueDate;
      return ent;
    };

    invoices
      .filter(
        inv =>
          allowedUnitIds.has(String(inv.unit_id || '')) &&
          isStatusAllowed(inv.status) &&
          isDateAllowed(inv.issue_date || inv.due_date)
      )
      .forEach(inv => {
        const uid = String(inv.unit_id || '');
        const p = String(inv.period || 'SIN PERIODO');
        const dueDt = String(inv.due_date || periodDueDateMap.get(`${uid}__${p}`) || inv.issue_date || '');
        const baseLines = getInvoiceBaseConceptAmounts(inv);

        baseLines.forEach(line => {
          const cid = line.conceptId ? String(line.conceptId) : undefined;
          if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
          if (selectedConceptId !== 'ALL' && String(cid || '') !== selectedConceptId) return;
          const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
          const ent = getEntry(
            uid,
            p,
            dueDt,
            cid,
            cObj?.code || line.code || '—',
            cObj?.name || line.name || 'Concepto'
          );
          ent.netBalance = roundMoney(ent.netBalance + Number(line.baseAmount || 0));
        });
      });

    dues
      .filter(
        d =>
          allowedUnitIds.has(String(d.unit_id || '')) &&
          isStatusAllowed(d.status) &&
          isDateAllowed(d.due_date || d.period_start)
      )
      .forEach(d => {
        const uid = String(d.unit_id || '');
        const p = String(d.period || 'SIN PERIODO');
        const hasInvoiceForPeriod = invoices.some(
          inv =>
            String(inv.unit_id) === uid &&
            String(inv.period || '') === p &&
            isStatusAllowed(inv.status) &&
            isDateAllowed(inv.issue_date || inv.due_date)
        );
        const dueAmt = roundMoney(Number(d.amount ?? d.base_amount ?? 0));
        if (!hasInvoiceForPeriod && dueAmt > 0) {
          const cid =
            String(d.conceptId ?? d.concept_id ?? d.billing_concept_id ?? '') || undefined;
          if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
          if (selectedConceptId !== 'ALL' && String(cid || '') !== selectedConceptId) return;
          const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
          const dueDt = String(d.due_date || d.period_start || '');
          const ent = getEntry(
            uid,
            p,
            dueDt,
            cid,
            cObj?.code || d.conceptCode || 'ADM',
            cObj?.name || d.conceptName || 'Cuota de Administración'
          );
          ent.netBalance = roundMoney(ent.netBalance + dueAmt);
        }
      });

    receipts
      .filter(
        r =>
          allowedUnitIds.has(String(r.unit_id || '')) &&
          isStatusAllowed(r.status) &&
          isDateAllowed(r.payment_date || r.accounting_date)
      )
      .forEach(r => {
        const uid = String(r.unit_id || '');
        const recDate = String(r.payment_date || r.accounting_date || '');
        const rAllocs = allocsByReceiptId.get(String(r.id)) || [];

        if (rAllocs.length > 0) {
          rAllocs.forEach(al => {
            const cid = al.concept_id ? String(al.concept_id) : undefined;
            if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
            if (selectedConceptId !== 'ALL' && String(cid || '') !== selectedConceptId) return;

            const red = roundMoney(
              Number(al.capital_applied || 0) +
                Number(al.interest_applied || 0) +
                Number(al.discount_applied || 0)
            );
            if (Math.abs(red) < 0.005) return;

            const dueObj = al.due_id ? dueByIdMap.get(String(al.due_id)) : null;
            const p = String(
              dueObj?.period || al.period || (recDate ? recDate.slice(0, 7) : 'GENERAL')
            );
            const dueDt = String(dueObj?.due_date || recDate || '');
            const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
            const ent = getEntry(
              uid,
              p,
              dueDt,
              cid,
              cObj?.code || '—',
              cObj?.name || 'Concepto'
            );
            ent.netBalance = roundMoney(ent.netBalance - red);
          });
        } else if (selectedConceptId === 'ALL') {
          const amt = roundMoney(Number(r.total_amount || 0));
          if (amt > 0) {
            const p = recDate ? recDate.slice(0, 7) : 'GENERAL';
            const ent = getEntry(uid, p, recDate, undefined, 'RC', 'Recaudo / Pago');
            ent.netBalance = roundMoney(ent.netBalance - amt);
          }
        }
      });

    noteLines.forEach(ln => {
      const parent = noteByIdMap.get(String(ln.note_id));
      if (!parent || !isStatusAllowed(parent.status)) return;
      if (!isDateAllowed(parent.accounting_date || parent.application_date)) return;
      const uid = String(ln.unit_id || parent.unit_id || '');
      if (!allowedUnitIds.has(uid)) return;

      const cid = String(ln.conceptId ?? ln.concept_id ?? '') || undefined;
      if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
      if (selectedConceptId !== 'ALL' && String(cid || '') !== selectedConceptId) return;

      const delta = noteLineSignedDelta(parent, ln);
      if (Math.abs(delta) < 0.005) return;

      const dueObj = ln.due_id ? dueByIdMap.get(String(ln.due_id)) : null;
      const noteDate = String(parent.accounting_date || parent.application_date || '');
      const p = String(
        dueObj?.period || ln.period || (noteDate ? noteDate.slice(0, 7) : 'GENERAL')
      );
      const dueDt = String(dueObj?.due_date || noteDate || '');
      const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
      const ent = getEntry(
        uid,
        p,
        dueDt,
        cid,
        cObj?.code || 'AJ',
        cObj?.name || 'Ajuste Nota'
      );
      ent.netBalance = roundMoney(ent.netBalance + delta);
    });

    entriesMap.forEach(ent => {
      if (Math.abs(ent.netBalance) >= 0.005) {
        byUnit.get(ent.unitId)?.push(ent);
      }
    });

    return byUnit;
  }, [
    filteredUnits,
    allowedUnitIds,
    dues,
    invoices,
    receipts,
    allocsByReceiptId,
    dueByIdMap,
    noteLines,
    noteByIdMap,
    conceptMap,
    activeConceptById,
    getInvoiceBaseConceptAmounts,
    isStatusAllowed,
    isDateAllowed,
    selectedConceptId,
    effectiveCutoff,
  ]);

  const allDetailedItems = useMemo(() => {
    const items: (DetailedDueItem & { unitId: string })[] = [];
    const duesByUnit = new Map<string, any[]>();
    const invByUnit = new Map<string, Record<string, any>>();

    dues.forEach(d => {
      const uid = String(d.unit_id || '');
      if (!allowedUnitIds.has(uid)) return;
      if (!isStatusAllowed(d.status)) return;
      if (!isDateAllowed(d.due_date || d.period_start)) return;
      if (!duesByUnit.has(uid)) duesByUnit.set(uid, []);
      duesByUnit.get(uid)!.push(d);
    });

    invoices.forEach(inv => {
      const uid = String(inv.unit_id || '');
      if (!allowedUnitIds.has(uid)) return;
      if (!isStatusAllowed(inv.status)) return;
      if (!isDateAllowed(inv.issue_date || inv.due_date)) return;
      if (!invByUnit.has(uid)) invByUnit.set(uid, {});
      const map = invByUnit.get(uid)!;
      map[`${inv.unit_id}_${inv.period}`] = inv;
      map[inv.period] = inv;
      map[inv.id] = inv;
    });

    allowedUnitIds.forEach(uid => {
      const uDues = duesByUnit.get(uid) || [];
      const uInv = invByUnit.get(uid) || {};
      const det = buildDetailedDueItems(
        uDues,
        hierarchy,
        concepts,
        uInv,
        [],
        effectiveCutoff,
        0
      );
      det.forEach(item => {
        if (
          selectedConceptId !== 'ALL' &&
          String(item.conceptId) !== selectedConceptId
        ) {
          return;
        }
        items.push({ ...item, unitId: uid });
      });
    });

    return items;
  }, [
    dues,
    invoices,
    allowedUnitIds,
    isStatusAllowed,
    isDateAllowed,
    hierarchy,
    concepts,
    effectiveCutoff,
    selectedConceptId,
  ]);

  // 1. Estado de Cuenta Resumido
  const summaryStatementData = useMemo(() => {
    const targetUnitId =
      selectedUnitId || (filteredUnits.length === 1 ? String(filteredUnits[0].id) : '');
    if (!targetUnitId) {
      return { rows: [] as any[], hasAnyDiscount: false };
    }

    const byPeriod = new Map<
      string,
      {
        period: string;
        admon: number;
        intereses: number;
        retroactivo: number;
        cuotaExtra: number;
        otros: number;
        totalCobro: number;
        ajustes: number;
        pagos: number;
        descuento: number;
        saldo: number;
        lastPaymentDate: string;
      }
    >();

    const getOrCreate = (periodKey: string) => {
      if (!byPeriod.has(periodKey)) {
        byPeriod.set(periodKey, {
          period: periodKey,
          admon: 0,
          intereses: 0,
          retroactivo: 0,
          cuotaExtra: 0,
          otros: 0,
          totalCobro: 0,
          ajustes: 0,
          pagos: 0,
          descuento: 0,
          saldo: 0,
          lastPaymentDate: '',
        });
      }
      return byPeriod.get(periodKey)!;
    };

    const addDiscriminatedAmount = (
      row: ReturnType<typeof getOrCreate>,
      conceptId: string | null | undefined,
      fallbackCode: string,
      fallbackName: string,
      val: number,
      isLateInterest = false
    ) => {
      const amount = roundMoney(val);
      if (Math.abs(amount) < 0.005) return;
      if (selectedConceptId !== 'ALL' && String(conceptId || '') !== selectedConceptId) {
        return;
      }
      const cObj = conceptId ? conceptMap.get(String(conceptId)) : undefined;
      const cat = classifyConcept(
        cObj?.code || fallbackCode,
        cObj?.name || fallbackName,
        Boolean(cObj?.is_late_interest || isLateInterest)
      );
      if (cat === 'intereses') row.intereses = roundMoney(row.intereses + amount);
      else if (cat === 'retroactivo') row.retroactivo = roundMoney(row.retroactivo + amount);
      else if (cat === 'cuotaExtra') row.cuotaExtra = roundMoney(row.cuotaExtra + amount);
      else if (cat === 'admon') row.admon = roundMoney(row.admon + amount);
      else row.otros = roundMoney(row.otros + amount);
    };

    invoices
      .filter(
        inv =>
          String(inv.unit_id) === targetUnitId &&
          isStatusAllowed(inv.status) &&
          isDateAllowed(inv.issue_date || inv.due_date)
      )
      .forEach(inv => {
        const p = String(inv.period || 'SIN PERIODO');
        const row = getOrCreate(p);
        const baseLines = getInvoiceBaseConceptAmounts(inv);
        baseLines.forEach(line => {
          addDiscriminatedAmount(
            row,
            line.conceptId,
            line.code,
            line.name,
            line.baseAmount,
            line.isLateInterest
          );
        });
      });

    dues
      .filter(
        d =>
          String(d.unit_id) === targetUnitId &&
          isStatusAllowed(d.status) &&
          isDateAllowed(d.due_date || d.period_start)
      )
      .forEach(d => {
        const p = String(d.period || 'SIN PERIODO');
        const row = getOrCreate(p);
        const hasInvoiceForPeriod = invoices.some(
          inv =>
            String(inv.unit_id) === targetUnitId &&
            String(inv.period || '') === p &&
            isStatusAllowed(inv.status) &&
            isDateAllowed(inv.issue_date || inv.due_date)
        );
        const dueAmt = Number(d.amount ?? d.base_amount ?? 0);
        if (!hasInvoiceForPeriod && dueAmt > 0) {
          addDiscriminatedAmount(
            row,
            d.conceptId ?? d.concept_id ?? d.billing_concept_id ?? null,
            d.conceptCode ?? d.concept_code ?? 'ADM',
            d.conceptName ?? d.concept_name ?? 'Cuota de Administración',
            dueAmt,
            false
          );
        }
      });

    receipts
      .filter(
        r =>
          String(r.unit_id) === targetUnitId &&
          isStatusAllowed(r.status) &&
          isDateAllowed(r.payment_date || r.accounting_date)
      )
      .forEach(r => {
        const dt = String(r.payment_date || r.accounting_date || '');
        const rAllocs = allocsByReceiptId.get(String(r.id)) || [];
        const totalReceiptAmt = roundMoney(Number(r.total_amount || 0));

        if (rAllocs.length > 0) {
          const matchingAllocs = rAllocs.filter(
            al => selectedConceptId === 'ALL' || String(al.concept_id || '') === selectedConceptId
          );
          if (matchingAllocs.length > 0) {
            const firstAl = matchingAllocs[0];
            const firstDue = firstAl.due_id ? dueByIdMap.get(String(firstAl.due_id)) : null;
            const defaultPKey = String(
              firstDue?.period || firstAl.period || (dt ? dt.slice(0, 7) : 'GENERAL')
            );
            const defaultTarget = getOrCreate(defaultPKey);
            if (selectedConceptId === 'ALL' && totalReceiptAmt > 0) {
              defaultTarget.pagos = roundMoney(defaultTarget.pagos - totalReceiptAmt);
            }

            matchingAllocs.forEach(al => {
              const dueObj = al.due_id ? dueByIdMap.get(String(al.due_id)) : null;
              const pKey = String(
                dueObj?.period || al.period || (dt ? dt.slice(0, 7) : 'GENERAL')
              );
              const target = getOrCreate(pKey);
              const paidAmt = roundMoney(
                Number(al.capital_applied || 0) + Number(al.interest_applied || 0)
              );
              if (selectedConceptId !== 'ALL') {
                target.pagos = roundMoney(target.pagos - paidAmt);
              }
              const discAmt = roundMoney(Number(al.discount_applied || 0));
              target.descuento = roundMoney(target.descuento - discAmt);
              if (dt && (!target.lastPaymentDate || dt > target.lastPaymentDate)) {
                target.lastPaymentDate = dt;
              }
            });
          }
        } else if (selectedConceptId === 'ALL') {
          const pKey = dt ? dt.slice(0, 7) : 'GENERAL';
          const target = byPeriod.has(pKey)
            ? byPeriod.get(pKey)!
            : Array.from(byPeriod.values()).slice(-1)[0] || getOrCreate(pKey);
          target.pagos = roundMoney(target.pagos - totalReceiptAmt);
          if (dt && (!target.lastPaymentDate || dt > target.lastPaymentDate)) {
            target.lastPaymentDate = dt;
          }
        }
      });

    noteLines.forEach(ln => {
      const parent = noteByIdMap.get(String(ln.note_id));
      if (!parent || !isStatusAllowed(parent.status)) return;
      const lineUnit = String(ln.unit_id || parent.unit_id || '');
      if (lineUnit !== targetUnitId) return;
      if (!isDateAllowed(parent.accounting_date || parent.application_date)) return;
      const cid = String(ln.conceptId ?? ln.concept_id ?? '');
      if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) {
        return;
      }

      const dueObj = ln.due_id ? dueByIdMap.get(String(ln.due_id)) : null;
      const pKey = String(
        dueObj?.period ||
          ln.period ||
          (parent.accounting_date ? parent.accounting_date.slice(0, 7) : 'GENERAL')
      );
      const target = getOrCreate(pKey);
      const delta = noteLineSignedDelta(parent, ln);
      target.ajustes = roundMoney(target.ajustes + delta);
    });

    const sorted = Array.from(byPeriod.values()).sort((a, b) =>
      a.period.localeCompare(b.period)
    );

    let runningSaldo = 0;
    let hasAnyDiscount = false;
    const rows = sorted.map(r => {
      const totalCobro = roundMoney(
        r.admon + r.intereses + r.retroactivo + r.cuotaExtra + r.otros
      );
      if (Math.abs(r.descuento) >= 0.005) {
        hasAnyDiscount = true;
      }
      const netPeriod = roundMoney(totalCobro + r.ajustes + r.pagos + r.descuento);
      runningSaldo = roundMoney(runningSaldo + netPeriod);
      return {
        ...r,
        totalCobro,
        saldo: runningSaldo,
      };
    });

    return { rows, hasAnyDiscount };
  }, [
    selectedUnitId,
    filteredUnits,
    invoices,
    dues,
    receipts,
    allocsByReceiptId,
    dueByIdMap,
    noteByIdMap,
    noteLines,
    conceptMap,
    getInvoiceBaseConceptAmounts,
    isStatusAllowed,
    isDateAllowed,
    selectedConceptId,
  ]);

  const summaryStatementRows = summaryStatementData.rows;
  const hasSummaryDiscount = summaryStatementData.hasAnyDiscount;

  // 2. Estado de Cuenta Detallado
  const detailedStatementData = useMemo(() => {
    const targetUnitId =
      selectedUnitId || (filteredUnits.length === 1 ? String(filteredUnits[0].id) : '');
    if (!targetUnitId) {
      return {
        columns: [] as ConceptColumnDef[],
        rows: [] as any[],
        finalTotalDoc: 0,
        finalConceptTotals: {} as Record<string, number>,
        finalBalance: 0,
      };
    }

    const uObj = unitMap.get(targetUnitId);
    const tpObj = uObj?.third_party_id ? tpMap.get(String(uObj.third_party_id)) : null;

    const rawEvents: {
      date: string;
      doc: string;
      detail: string;
      totalDoc: number;
      discountApplied: number;
      byConceptKey: Record<string, number>;
    }[] = [];

    const candidateCols = new Map<string, ConceptColumnDef>();

    const addMovementToConcept = (
      eventMap: Record<string, number>,
      colKey: string,
      label: string,
      conceptId: string | undefined,
      amount: number
    ) => {
      const rounded = roundMoney(amount);
      if (Math.abs(rounded) < 0.005) return;
      if (conceptId && activeConceptById.size > 0 && !activeConceptById.has(conceptId)) return;

      if (!candidateCols.has(colKey)) {
        candidateCols.set(colKey, {
          key: colKey,
          label,
          conceptId,
        });
      }
      eventMap[colKey] = roundMoney((eventMap[colKey] || 0) + rounded);
    };

    invoices
      .filter(
        inv =>
          String(inv.unit_id) === targetUnitId &&
          isStatusAllowed(inv.status) &&
          isDateAllowed(inv.issue_date || inv.due_date)
      )
      .forEach(inv => {
        const byConceptKey: Record<string, number> = {};
        const baseLines = getInvoiceBaseConceptAmounts(inv);

        baseLines.forEach(line => {
          const cid = line.conceptId ? String(line.conceptId) : '';
          if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
          if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) return;

          const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
          const label = cObj?.name || line.name || 'Concepto';
          const key = cid ? `cid_${cid}` : `lbl_${label.toUpperCase()}`;
          addMovementToConcept(byConceptKey, key, label, cid || undefined, line.baseAmount);
        });

        const totalDoc = roundMoney(
          Object.values(byConceptKey).reduce((s, v) => s + v, 0)
        );

        if (selectedConceptId === 'ALL' || Math.abs(totalDoc) > 0) {
          rawEvents.push({
            date: String(inv.issue_date || inv.due_date || ''),
            doc: String(inv.invoice_number || `CC-${inv.period || ''}`),
            detail: `Cuenta de cobro período ${inv.period || ''}`,
            totalDoc,
            discountApplied: 0,
            byConceptKey,
          });
        }
      });

    receipts
      .filter(
        r =>
          String(r.unit_id) === targetUnitId &&
          isStatusAllowed(r.status) &&
          isDateAllowed(r.payment_date || r.accounting_date)
      )
      .forEach(r => {
        const amt = roundMoney(Number(r.total_amount || 0));
        const pmName = r.payment_method_id ? pmMap.get(String(r.payment_method_id)) : '';
        const byConceptKey: Record<string, number> = {};
        const rAllocs = allocsByReceiptId.get(String(r.id)) || [];

        let receiptDiscount = 0;

        if (rAllocs.length > 0) {
          rAllocs.forEach(al => {
            const cid = String(al.concept_id || '');
            if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
            if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) return;

            const paidVal = roundMoney(
              Number(al.capital_applied || 0) + Number(al.interest_applied || 0)
            );
            const discVal = roundMoney(Number(al.discount_applied || 0));
            const totalConceptReduction = roundMoney(paidVal + discVal);
            receiptDiscount = roundMoney(receiptDiscount - discVal);

            if (Math.abs(totalConceptReduction) >= 0.005) {
              const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
              const label = cObj?.name || 'Concepto';
              const key = cid ? `cid_${cid}` : `lbl_${label.toUpperCase()}`;
              addMovementToConcept(
                byConceptKey,
                key,
                label,
                cid || undefined,
                -totalConceptReduction
              );
            }
          });
        } else if (selectedConceptId === 'ALL') {
          addMovementToConcept(byConceptKey, 'lbl_RECAUDO', 'Recaudo / Pago', undefined, -Math.abs(amt));
        }

        const adv = roundMoney(Number(r.advance_amount || 0));
        if (adv > 0 && selectedConceptId === 'ALL') {
          const advCid = r.advance_concept_id ? String(r.advance_concept_id) : '';
          const advConcept = advCid ? activeConceptById.get(advCid) || conceptMap.get(advCid) : undefined;
          const advLabel = advConcept?.name || 'Anticipo / Saldo a Favor';
          const advKey = advCid ? `cid_${advCid}` : 'lbl_ANTICIPO';
          addMovementToConcept(byConceptKey, advKey, advLabel, advCid || undefined, -adv);
        }

        const totalDoc =
          rAllocs.length > 0 && selectedConceptId === 'ALL'
            ? -Math.abs(amt)
            : roundMoney(Object.values(byConceptKey).reduce((s, v) => s + v, 0) || -Math.abs(amt));

        if (selectedConceptId === 'ALL' || Math.abs(totalDoc) > 0 || Math.abs(receiptDiscount) > 0) {
          rawEvents.push({
            date: String(r.payment_date || r.accounting_date || ''),
            doc: String(r.receipt_number || 'RC'),
            detail: `Recibo de caja${pmName ? ` (${pmName})` : ''}${r.notes ? ` · ${r.notes}` : ''}`,
            totalDoc,
            discountApplied: receiptDiscount,
            byConceptKey,
          });
        }
      });

    const linesByNote = new Map<string, any[]>();
    noteLines.forEach(ln => {
      const nid = String(ln.note_id || '');
      if (!linesByNote.has(nid)) linesByNote.set(nid, []);
      linesByNote.get(nid)!.push(ln);
    });

    notes
      .filter(parent => {
        if (!isStatusAllowed(parent.status)) return false;
        if (!isDateAllowed(parent.accounting_date || parent.application_date)) return false;
        const nLines = linesByNote.get(String(parent.id)) || [];
        return nLines.some(l => String(l.unit_id || parent.unit_id || '') === targetUnitId);
      })
      .forEach(parent => {
        const nLines = (linesByNote.get(String(parent.id)) || []).filter(
          l => String(l.unit_id || parent.unit_id || '') === targetUnitId
        );

        const byConceptKey: Record<string, number> = {};

        nLines.forEach(ln => {
          const cid = String(ln.conceptId ?? ln.concept_id ?? '');
          if (cid && activeConceptById.size > 0 && !activeConceptById.has(cid)) return;
          if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) return;
          const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
          const label = cObj?.name || 'Ajuste Nota';
          const key = cid ? `cid_${cid}` : `lbl_${label.toUpperCase()}`;
          const delta = noteLineSignedDelta(parent, ln);
          addMovementToConcept(byConceptKey, key, label, cid || undefined, delta);
        });

        const totalDoc = roundMoney(
          Object.values(byConceptKey).reduce((s, v) => s + v, 0)
        );

        if (selectedConceptId === 'ALL' || Math.abs(totalDoc) > 0) {
          const typeLabel =
            parent.note_type === 'NT'
              ? 'Traslado de cartera (NT)'
              : parent.note_type === 'NC'
              ? 'Nota crédito (NC)'
              : parent.note_type === 'ND'
              ? 'Nota débito (ND)'
              : parent.note_type || 'Nota';
          rawEvents.push({
            date: String(parent.accounting_date || parent.application_date || ''),
            doc: String(parent.note_number || parent.note_type),
            detail: `${typeLabel}${parent.description ? ` · ${parent.description}` : ''}`,
            totalDoc,
            discountApplied: 0,
            byConceptKey,
          });
        }
      });

    rawEvents.sort((a, b) => a.date.localeCompare(b.date));

    const columns = Array.from(candidateCols.values()).filter(col =>
      rawEvents.some(ev => Math.abs(roundMoney(ev.byConceptKey[col.key] || 0)) > 0.005)
    );

    let runningSaldo = 0;
    let finalTotalDoc = 0;
    const finalConceptTotals: Record<string, number> = {};
    columns.forEach(col => {
      finalConceptTotals[col.key] = 0;
    });

    const rows = rawEvents.map(ev => {
      const disc = roundMoney(ev.discountApplied || 0);
      const netDocImpact = roundMoney(ev.totalDoc + disc);
      runningSaldo = roundMoney(runningSaldo + netDocImpact);
      finalTotalDoc = roundMoney(finalTotalDoc + netDocImpact);
      const conceptValues: Record<string, number> = {};
      columns.forEach(col => {
        const v = roundMoney(ev.byConceptKey[col.key] || 0);
        conceptValues[col.key] = v;
        finalConceptTotals[col.key] = roundMoney((finalConceptTotals[col.key] || 0) + v);
      });
      return {
        date: ev.date,
        doc: ev.doc,
        detail: ev.detail,
        totalDoc: ev.totalDoc,
        discountApplied: disc,
        conceptValues,
        balance: runningSaldo,
        code: unitLabelText(uObj),
        ownerName: tpObj?.name || uObj?.owner_name || '—',
        docId: tpObj?.document_number || uObj?.owner_document || '—',
      };
    });

    return {
      columns,
      rows,
      finalTotalDoc,
      finalConceptTotals,
      finalBalance: runningSaldo,
    };
  }, [
    selectedUnitId,
    filteredUnits,
    unitMap,
    tpMap,
    pmMap,
    conceptMap,
    activeConceptById,
    getInvoiceBaseConceptAmounts,
    invoices,
    receipts,
    allocsByReceiptId,
    notes,
    noteLines,
    isStatusAllowed,
    isDateAllowed,
    selectedConceptId,
  ]);

  // 3. Cartera por Conceptos
  const byConceptMatrixData = useMemo(() => {
    const showAdvanceColumn =
      selectedConceptId === 'ALL' && !excludeAdvancesInConcept;

    const unitConceptBalances = new Map<string, Record<string, number>>();
    const unitAdvanceBalances = new Map<string, number>();

    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const uMap: Record<string, number> = {};
      const entries = reconciledItemsByUnit.get(uid) || [];
      entries.forEach(ent => {
        uMap[ent.conceptKey] = roundMoney((uMap[ent.conceptKey] || 0) + ent.netBalance);
      });
      unitConceptBalances.set(uid, uMap);
      unitAdvanceBalances.set(uid, 0);
    });

    receipts
      .filter(
        r =>
          allowedUnitIds.has(String(r.unit_id || '')) &&
          isStatusAllowed(r.status) &&
          isDateAllowed(r.payment_date || r.accounting_date)
      )
      .forEach(r => {
        const uid = String(r.unit_id || '');
        const adv = roundMoney(Number(r.advance_amount || 0));
        if (adv > 0 && selectedConceptId === 'ALL') {
          unitAdvanceBalances.set(uid, roundMoney((unitAdvanceBalances.get(uid) || 0) - adv));
        }
      });

    noteLines.forEach(ln => {
      const parent = noteByIdMap.get(String(ln.note_id));
      if (!parent || !isStatusAllowed(parent.status)) return;
      if (!isDateAllowed(parent.accounting_date || parent.application_date)) return;
      const uid = String(ln.unit_id || parent.unit_id || '');
      if (!allowedUnitIds.has(uid)) return;
      const cid = String(ln.conceptId ?? ln.concept_id ?? '');
      if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) return;
      const lnAdv = roundMoney(Number(ln.advance_amount || 0));
      if (lnAdv > 0 && selectedConceptId === 'ALL') {
        unitAdvanceBalances.set(uid, roundMoney((unitAdvanceBalances.get(uid) || 0) - lnAdv));
      }
    });

    const conceptKeyMeta = new Map<string, ConceptColumnDef>();
    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const uMap = unitConceptBalances.get(uid) || {};
      Object.entries(uMap).forEach(([key, val]) => {
        if (Math.abs(roundMoney(val)) >= 0.005 && !conceptKeyMeta.has(key)) {
          const cid = key.startsWith('cid_') ? key.slice(4) : undefined;
          const cObj = cid ? activeConceptById.get(cid) || conceptMap.get(cid) : undefined;
          const fallbackLbl = key.startsWith('lbl_') ? key.slice(4) : 'Concepto';
          conceptKeyMeta.set(key, {
            key,
            label: cObj?.name || fallbackLbl,
            conceptId: cid,
          });
        }
      });
    });

    const activeConceptColumns: ConceptColumnDef[] = Array.from(conceptKeyMeta.values()).sort(
      (a, b) => a.label.localeCompare(b.label)
    );

    const advanceCol: ConceptColumnDef = {
      key: '__ADVANCE__',
      label: 'Anticipo / Saldo a Favor',
      isAdvance: true,
    };

    const columns: ConceptColumnDef[] = showAdvanceColumn
      ? [advanceCol, ...activeConceptColumns]
      : activeConceptColumns;

    const rows = filteredUnits
      .map(u => {
        const uid = String(u.id);
        const uMap = unitConceptBalances.get(uid) || {};
        const advVal = roundMoney(unitAdvanceBalances.get(uid) || 0);
        const hasAdvance = Math.abs(advVal) >= 0.005;

        const values: Record<string, number> = {};
        if (showAdvanceColumn) {
          values[advanceCol.key] = advVal;
        }
        activeConceptColumns.forEach(col => {
          values[col.key] = roundMoney(uMap[col.key] || 0);
        });

        const total = roundMoney(
          (showAdvanceColumn ? advVal : 0) +
            activeConceptColumns.reduce((sum, col) => sum + (values[col.key] || 0), 0)
        );

        return {
          unitId: uid,
          unitLabel: unitLabelText(u),
          ownerName: formatOwnerNamesSlash(u, tpMap),
          values,
          total,
          hasAdvance,
        };
      })
      .filter(r => {
        if (onlyAdvancesInConcept) {
          return r.hasAdvance;
        }
        const hasAnyNonZero =
          columns.some(col => Math.abs(roundMoney(r.values[col.key] || 0)) >= 0.005) ||
          Math.abs(roundMoney(r.total)) >= 0.005;
        return hasAnyNonZero;
      });

    const columnTotals: Record<string, number> = {};
    columns.forEach(col => {
      columnTotals[col.key] = roundMoney(
        rows.reduce((sum, r) => sum + (r.values[col.key] || 0), 0)
      );
    });
    const grandTotal = roundMoney(rows.reduce((sum, r) => sum + (r.total || 0), 0));

    return {
      columns,
      rows,
      columnTotals,
      grandTotal,
    };
  }, [
    filteredUnits,
    reconciledItemsByUnit,
    allowedUnitIds,
    receipts,
    noteLines,
    noteByIdMap,
    conceptMap,
    activeConceptById,
    isStatusAllowed,
    isDateAllowed,
    selectedConceptId,
    excludeAdvancesInConcept,
    onlyAdvancesInConcept,
    tpMap,
  ]);

  // 4. Cartera por Edades + Totales
  const byAgingData = useMemo(() => {
    const map = new Map<
      string,
      {
        unitId: string;
        unitLabel: string;
        ownerName: string;
        currentAmt: number;
        d1_30: number;
        d31_60: number;
        d61_90: number;
        d90_plus: number;
        totalAmt: number;
      }
    >();

    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const entries = reconciledItemsByUnit.get(uid) || [];
      let currentAmt = 0;
      let d1_30 = 0;
      let d31_60 = 0;
      let d61_90 = 0;
      let d90_plus = 0;
      let totalAmt = 0;

      entries.forEach(ent => {
        const bal = roundMoney(ent.netBalance || 0);
        if (bal <= 0) return;
        const past = daysPastDue(ent.dueDate, effectiveCutoff);

        if (past <= 0) {
          currentAmt = roundMoney(currentAmt + bal);
        } else if (past <= 30) {
          d1_30 = roundMoney(d1_30 + bal);
        } else if (past <= 60) {
          d31_60 = roundMoney(d31_60 + bal);
        } else if (past <= 90) {
          d61_90 = roundMoney(d61_90 + bal);
        } else {
          d90_plus = roundMoney(d90_plus + bal);
        }
        totalAmt = roundMoney(totalAmt + bal);
      });

      if (totalAmt > 0) {
        map.set(uid, {
          unitId: uid,
          unitLabel: unitLabelText(u),
          ownerName: formatOwnerNamesSlash(u, tpMap),
          currentAmt,
          d1_30,
          d31_60,
          d61_90,
          d90_plus,
          totalAmt,
        });
      }
    });

    const rows = Array.from(map.values()).sort((a, b) => b.totalAmt - a.totalAmt);
    const totals = {
      currentAmt: roundMoney(rows.reduce((s, r) => s + r.currentAmt, 0)),
      d1_30: roundMoney(rows.reduce((s, r) => s + r.d1_30, 0)),
      d31_60: roundMoney(rows.reduce((s, r) => s + r.d31_60, 0)),
      d61_90: roundMoney(rows.reduce((s, r) => s + r.d61_90, 0)),
      d90_plus: roundMoney(rows.reduce((s, r) => s + r.d90_plus, 0)),
      totalAmt: roundMoney(rows.reduce((s, r) => s + r.totalAmt, 0)),
    };

    return { rows, totals };
  }, [filteredUnits, reconciledItemsByUnit, effectiveCutoff, tpMap]);

  const byAgingRows = byAgingData.rows;

  // 5. Relación de Recaudos
  const receiptsReportData = useMemo(() => {
    const colMetaMap = new Map<string, ConceptColumnDef>();

    const baseList = receipts
      .filter(r => {
        if (!allowedUnitIds.has(String(r.unit_id || ''))) return false;
        if (!isDateAllowed(r.payment_date || r.accounting_date)) return false;
        if (!isStatusAllowed(r.status)) return false;
        return true;
      })
      .map(r => {
        const uObj = unitMap.get(String(r.unit_id || ''));
        const rAllocs = allocsByReceiptId.get(String(r.id)) || [];

        const appliedByConcept: Record<string, number> = {};
        let receiptDiscount = 0;
        let allocAppliedSum = 0;

        rAllocs.forEach(al => {
          const cid = al.concept_id ? String(al.concept_id) : '';
          const pureApplied = roundMoney(
            Number(al.capital_applied || 0) + Number(al.interest_applied || 0)
          );
          const discApplied = roundMoney(Number(al.discount_applied || 0));
          receiptDiscount = roundMoney(receiptDiscount + discApplied);

          if (Math.abs(pureApplied) >= 0.005) {
            allocAppliedSum = roundMoney(allocAppliedSum + pureApplied);
            const cObj = cid ? conceptMap.get(cid) : undefined;
            const label = cObj?.name || 'Concepto';
            const key = cid ? `cid_${cid}` : `lbl_${label.toUpperCase()}`;
            appliedByConcept[key] = roundMoney((appliedByConcept[key] || 0) + pureApplied);

            if (!colMetaMap.has(key)) {
              colMetaMap.set(key, {
                key,
                label,
                conceptId: cid || undefined,
              });
            }
          }
        });

        const appliedAmt =
          r.applied_amount != null ? roundMoney(Number(r.applied_amount)) : allocAppliedSum;

        return {
          id: String(r.id),
          receiptNumber: String(r.receipt_number || 'RC'),
          paymentDate: String(r.payment_date || '—'),
          accountingDate: String(r.accounting_date || '—'),
          unitLabel: unitLabelText(uObj),
          ownerName: formatOwnerNamesSlash(uObj, tpMap),
          paymentMethod: r.payment_method_id
            ? pmMap.get(String(r.payment_method_id)) || '—'
            : '—',
          totalAmount: roundMoney(Number(r.total_amount || 0)),
          appliedAmount: appliedAmt,
          appliedByConcept,
          discountAmount: receiptDiscount,
          advanceAmount: roundMoney(Number(r.advance_amount || 0)),
          status: String(r.status || 'contabilizado'),
          notes: String(r.notes || ''),
        };
      });

    const filteredByConcept =
      selectedConceptId === 'ALL'
        ? baseList
        : baseList.filter(item => {
            const targetKey = `cid_${selectedConceptId}`;
            return Math.abs(roundMoney(item.appliedByConcept[targetKey] || 0)) >= 0.005;
          });

    const columns: ConceptColumnDef[] = Array.from(colMetaMap.values())
      .filter(col => {
        if (selectedConceptId !== 'ALL' && col.conceptId !== selectedConceptId) {
          return false;
        }
        return filteredByConcept.some(
          item => Math.abs(roundMoney(item.appliedByConcept[col.key] || 0)) >= 0.005
        );
      })
      .sort((a, b) => a.label.localeCompare(b.label));

    const sortedRows = [...filteredByConcept].sort((a, b) => {
      if (sortReceiptsByDate) {
        const dCmp = a.paymentDate.localeCompare(b.paymentDate);
        if (dCmp !== 0) return dCmp;
      }
      return a.receiptNumber.localeCompare(b.receiptNumber, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });

    const conceptTotals: Record<string, number> = {};
    columns.forEach(col => {
      conceptTotals[col.key] = roundMoney(
        sortedRows.reduce((sum, r) => sum + (r.appliedByConcept[col.key] || 0), 0)
      );
    });

    const totals = {
      totalAmount: roundMoney(sortedRows.reduce((s, r) => s + r.totalAmount, 0)),
      appliedAmount: roundMoney(sortedRows.reduce((s, r) => s + r.appliedAmount, 0)),
      conceptTotals,
      discountAmount: roundMoney(sortedRows.reduce((s, r) => s + r.discountAmount, 0)),
      advanceAmount: roundMoney(sortedRows.reduce((s, r) => s + r.advanceAmount, 0)),
    };

    return {
      columns,
      rows: sortedRows,
      totals,
    };
  }, [
    receipts,
    allocsByReceiptId,
    allowedUnitIds,
    isDateAllowed,
    isStatusAllowed,
    unitMap,
    tpMap,
    pmMap,
    conceptMap,
    selectedConceptId,
    sortReceiptsByDate,
  ]);

  const receiptRows = receiptsReportData.rows;

  // 6. Paz y Salvo de Cartera
  const pazYSalvoRows = useMemo(() => {
    const balanceByUnit = new Map<string, { current: number; overdue: number; total: number }>();

    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const entries = reconciledItemsByUnit.get(uid) || [];
      let current = 0;
      let overdue = 0;
      let total = 0;

      entries.forEach(ent => {
        const bal = roundMoney(ent.netBalance || 0);
        if (bal > 0) {
          if (daysPastDue(ent.dueDate, effectiveCutoff) > 0) {
            overdue = roundMoney(overdue + bal);
          } else {
            current = roundMoney(current + bal);
          }
          total = roundMoney(total + bal);
        }
      });

      balanceByUnit.set(uid, { current, overdue, total });
    });

    return filteredUnits.map(u => {
      const b = balanceByUnit.get(String(u.id)) || { current: 0, overdue: 0, total: 0 };
      const isClear = b.total <= 0.01;
      const details = extractOwnerDetails(u, tpMap);
      return {
        unitId: String(u.id),
        unitRaw: u,
        unitLabel: unitLabelText(u),
        ownerNames: details.names.length > 0 ? details.names : ['—'],
        ownerName: details.names.length > 0 ? details.names.join(' / ') : '—',
        ownerDoc: details.documents.length > 0 ? details.documents.join(' / ') : '—',
        currentBalance: b.current,
        overdueBalance: b.overdue,
        totalBalance: b.total,
        statusLabel: isClear ? 'PAZ Y SALVO' : 'CON SALDO PENDIENTE',
        isClear,
      };
    });
  }, [filteredUnits, reconciledItemsByUnit, effectiveCutoff, tpMap]);

  // 7. Relación de Notas NC / ND / NT
  const treasuryNotesRows = useMemo(() => {
    return notes
      .filter(n => {
        const nLines = noteLines.filter(l => String(l.note_id) === String(n.id));
        const matchesUnit =
          allowedUnitIds.size === 0 ||
          (n.unit_id && allowedUnitIds.has(String(n.unit_id))) ||
          nLines.some(l => l.unit_id && allowedUnitIds.has(String(l.unit_id)));
        if (!matchesUnit) return false;
        if (!isDateAllowed(n.accounting_date || n.application_date)) return false;
        if (!isStatusAllowed(n.status)) return false;
        return true;
      })
      .map(n => {
        const uObj = unitMap.get(String(n.unit_id || ''));
        return {
          id: String(n.id),
          noteNumber: String(n.note_number || '—'),
          noteType: String(n.note_type || '—'),
          date: String(n.accounting_date || n.application_date || '—'),
          period: String(n.period || '—'),
          unitLabel: unitLabelText(uObj),
          ownerName: formatOwnerNamesSlash(uObj, tpMap),
          totalAmount: roundMoney(Number(n.total_amount || 0)),
          status: String(n.status || 'contabilizado'),
          description: String(n.description || ''),
        };
      });
  }, [notes, noteLines, allowedUnitIds, isDateAllowed, isStatusAllowed, unitMap, tpMap]);

  // 8. Cartera Morosa
  // Si includeCompliantOrFinishedPlans está activo, incluye unidades con acuerdo de pago
  // SOLO si su estado es "En cumplimiento" o "Finalizado".
  const delinquencyRows = useMemo(() => {
    const map = new Map<
      string,
      {
        unitId: string;
        unitLabel: string;
        ownerNames: string[];
        ownerName: string;
        ownerPhone: string;
        ownerEmail: string;
        overdueBalance: number;
        maxDaysPastDue: number;
        paymentPlanLabel: string;
      }
    >();

    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const entries = reconciledItemsByUnit.get(uid) || [];
      let overdueBalance = 0;
      let maxDaysPastDue = 0;

      entries.forEach(ent => {
        const bal = roundMoney(ent.netBalance || 0);
        if (bal <= 0) return;
        const past = daysPastDue(ent.dueDate, effectiveCutoff);
        if (past <= 0) return;
        overdueBalance = roundMoney(overdueBalance + bal);
        if (past > maxDaysPastDue) maxDaysPastDue = past;
      });

      const allowedPlanLabel = paymentPlanStateByUnit.allowedPlanByUnit.get(uid) || '';
      const hasAnyPlan = paymentPlanStateByUnit.anyPlanByUnit.has(uid);

      if (overdueBalance > 0) {
        // Si tiene algún acuerdo de pago y NO está activada la opción de incluir En cumplimiento / Finalizado,
        // o si tiene acuerdo pero no cumple En cumplimiento / Finalizado y no se pidió excluir solo los cumplidos:
        // Cuando la opción está marcada, incluimos explícitamente los de acuerdo En cumplimiento / Finalizado.
        if (hasAnyPlan && !allowedPlanLabel && !includeCompliantOrFinishedPlans) {
          // sigue normal si está en mora sin acuerdo válido
        }

        const details = extractOwnerDetails(u, tpMap);
        map.set(uid, {
          unitId: uid,
          unitLabel: unitLabelText(u),
          ownerNames: details.names.length > 0 ? details.names : ['—'],
          ownerName: details.names.length > 0 ? details.names.join(' / ') : '—',
          ownerPhone: details.phones.length > 0 ? details.phones.join(' / ') : '—',
          ownerEmail: details.emails.length > 0 ? details.emails.join(' / ') : '—',
          overdueBalance,
          maxDaysPastDue,
          paymentPlanLabel: allowedPlanLabel,
        });
      } else if (includeCompliantOrFinishedPlans && allowedPlanLabel) {
        const details = extractOwnerDetails(u, tpMap);
        map.set(uid, {
          unitId: uid,
          unitLabel: unitLabelText(u),
          ownerNames: details.names.length > 0 ? details.names : ['—'],
          ownerName: details.names.length > 0 ? details.names.join(' / ') : '—',
          ownerPhone: details.phones.length > 0 ? details.phones.join(' / ') : '—',
          ownerEmail: details.emails.length > 0 ? details.emails.join(' / ') : '—',
          overdueBalance: 0,
          maxDaysPastDue: 0,
          paymentPlanLabel: allowedPlanLabel,
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => b.overdueBalance - a.overdueBalance);
  }, [
    filteredUnits,
    reconciledItemsByUnit,
    effectiveCutoff,
    tpMap,
    paymentPlanStateByUnit,
    includeCompliantOrFinishedPlans,
  ]);

  // KPIs calculados con los cruces reales de cartera
  const kpis = useMemo(() => {
    let totalPortfolio = 0;
    let overduePortfolio = 0;

    filteredUnits.forEach(u => {
      const uid = String(u.id);
      const entries = reconciledItemsByUnit.get(uid) || [];
      entries.forEach(ent => {
        const bal = roundMoney(ent.netBalance || 0);
        if (bal <= 0) return;
        totalPortfolio = roundMoney(totalPortfolio + bal);
        if (daysPastDue(ent.dueDate, effectiveCutoff) > 0) {
          overduePortfolio = roundMoney(overduePortfolio + bal);
        }
      });
    });

    let advanceTotal = 0;
    receipts.forEach(r => {
      if (!isStatusAllowed(r.status)) return;
      if (!allowedUnitIds.has(String(r.unit_id || ''))) return;
      if (!isDateAllowed(r.payment_date || r.accounting_date)) return;
      advanceTotal = roundMoney(advanceTotal + Number(r.advance_amount || 0));
    });

    noteLines.forEach(ln => {
      const parentNote = noteByIdMap.get(String(ln.note_id));
      if (!parentNote || !isStatusAllowed(parentNote.status)) return;
      const uid = String(ln.unit_id || parentNote.unit_id || '');
      if (!allowedUnitIds.has(uid)) return;
      if (!isDateAllowed(parentNote.accounting_date || parentNote.application_date)) return;
      const cid = String(ln.conceptId ?? ln.concept_id ?? '');
      if (selectedConceptId !== 'ALL' && cid !== selectedConceptId) {
        return;
      }
      advanceTotal = roundMoney(advanceTotal + Number(ln.advance_amount || 0));
    });

    const collectedInRange = roundMoney(
      receipts.reduce((sum, r) => {
        if (!isStatusAllowed(r.status)) return sum;
        if (!allowedUnitIds.has(String(r.unit_id || ''))) return sum;
        if (!isDateAllowed(r.payment_date || r.accounting_date)) return sum;
        return sum + Number(r.total_amount || 0);
      }, 0)
    );

    return {
      totalPortfolio,
      overduePortfolio,
      collectedInRange,
      advanceTotal,
    };
  }, [
    filteredUnits,
    reconciledItemsByUnit,
    receipts,
    noteByIdMap,
    noteLines,
    allowedUnitIds,
    isStatusAllowed,
    isDateAllowed,
    effectiveCutoff,
    selectedConceptId,
  ]);

  function openPrintHtml(html: string) {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument || win?.document;
    if (doc && win) {
      doc.open();
      doc.write(html);
      doc.close();
      win.focus();
      setTimeout(() => {
        win.print();
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 500);
      }, 150);
    }
  }

  function handlePrintPazYSalvoCertificate(row: (typeof pazYSalvoRows)[number]) {
    if (!row.isClear) return;
    const orgAny = activeOrg as any;
    const orgName = orgAny?.name || 'Copropiedad';
    const orgNit = orgAny?.nit || orgAny?.tax_id || orgAny?.document_number || 'No registrado';
    const orgAddress = orgAny?.address || '';
    const uAny = row.unitRaw as any;
    const registrationNumber =
      uAny?.matricula_inmobiliaria ||
      uAny?.property_registration ||
      uAny?.cadastral_number ||
      '';
    const coefficient = uAny?.coefficient != null ? `${uAny.coefficient}%` : '';

    const ownersHtml = row.ownerNames
      .map(name => `<li>${escapeHtml(name)}</li>`)
      .join('');

    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"/><title>Certificado de Paz y Salvo - ${escapeHtml(row.unitLabel)}</title><style>
      body { font-family: Georgia, "Times New Roman", serif; margin: 36px 44px; color: #111827; line-height: 1.55; }
      .header { text-align: center; border-bottom: 2px solid #1f2937; padding-bottom: 14px; margin-bottom: 22px; }
      .org-name { font-size: 18px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; }
      .org-meta { font-size: 12px; color: #374151; margin-top: 4px; }
      .doc-title { font-size: 16px; font-weight: bold; text-align: center; text-decoration: underline; margin: 20px 0; letter-spacing: 1px; }
      .box { background: #f9fafb; border: 1px solid #d1d5db; border-radius: 6px; padding: 12px 16px; margin: 16px 0; font-size: 13px; }
      .box p { margin: 4px 0; }
      .owners-list { margin: 6px 0 0 18px; padding: 0; }
      .legal-note { font-size: 11.5px; color: #374151; margin-top: 16px; border-left: 3px solid #4b5563; padding-left: 10px; }
      .sign-block { margin-top: 56px; display: flex; justify-content: space-between; gap: 32px; font-size: 12.5px; }
      .sign-line { border-top: 1px solid #111827; padding-top: 6px; width: 320px; }
    </style></head><body>
      <div class="header">
        <div class="org-name">${escapeHtml(orgName)}</div>
        <div class="org-meta">NIT: ${escapeHtml(String(orgNit))}${orgAddress ? ` &nbsp;|&nbsp; Dirección: ${escapeHtml(String(orgAddress))}` : ''}</div>
      </div>

      <div class="doc-title">CERTIFICADO DE PAZ Y SALVO</div>

      <p>La administración de <strong>${escapeHtml(orgName)}</strong> (NIT: <strong>${escapeHtml(String(orgNit))}</strong>), en cumplimiento de las disposiciones de la Propiedad Horizontal (Ley 675 de 2001 y reglamento interno de la copropiedad), hace constar que a la fecha de corte <strong>${escapeHtml(cutoffDate || today)}</strong>:</p>

      <div class="box">
        <p><strong>Inmueble:</strong> ${escapeHtml(row.unitLabel)}${coefficient ? ` &nbsp;|&nbsp; <strong>Coeficiente:</strong> ${escapeHtml(coefficient)}` : ''}${registrationNumber ? ` &nbsp;|&nbsp; <strong>Matrícula / Referencia:</strong> ${escapeHtml(String(registrationNumber))}` : ''}</p>
        <p><strong>Propietario(s) registrado(s):</strong></p>
        <ul class="owners-list">${ownersHtml}</ul>
        <p><strong>Documento(s) de identidad / NIT:</strong> ${escapeHtml(row.ownerDoc)}</p>
        <p><strong>Estado de cartera a la fecha de corte:</strong> ${escapeHtml(row.statusLabel)} &nbsp;|&nbsp; <strong>Saldo pendiente:</strong> ${escapeHtml(formatCOP(row.totalBalance))}</p>
        ${pazYSalvoPurpose ? `<p><strong>Destino del certificado:</strong> ${escapeHtml(pazYSalvoPurpose)}</p>` : ''}
      </div>

      <p>El inmueble antes identificado se encuentra a <strong>PAZ Y SALVO</strong> por concepto de expensas comunes, cuotas ordinarias, extraordinarias y demás obligaciones de cartera causadas y exigibles hasta la fecha de corte indicada.</p>

      ${
        pazYSalvoGeneralInfo
          ? `<div class="box"><p><strong>Información general / Observaciones:</strong></p><p>${escapeHtml(pazYSalvoGeneralInfo)}</p></div>`
          : ''
      }

      <div class="legal-note">
        <strong>Nota legal:</strong> Este certificado se expide con base en los registros contables y de cartera vigentes a la fecha de corte señalada (${escapeHtml(cutoffDate || today)}), sin perjuicio de obligaciones posteriores a dicha fecha o ajustes derivados de verificaciones contables posteriores. Expedido en ${escapeHtml(pazYSalvoCity || 'Colombia')} el día ${escapeHtml(today)}.
      </div>

      <div class="sign-block">
        <div class="sign-line">
          <strong>${escapeHtml(pazYSalvoSigner || 'Administración / Representación Legal')}</strong><br/>
          ${escapeHtml(orgName)}
        </div>
        <div>
          <strong>Fecha de expedición:</strong> ${escapeHtml(today)}<br/>
          <strong>Fecha de corte:</strong> ${escapeHtml(cutoffDate || today)}
        </div>
      </div>
    </body></html>`;

    openPrintHtml(html);
  }

  function handleExportCsv() {
    const stamp = dateTo || cutoffDate || today;
    if (activeReport === 'statement_summary') {
      const headers = [
        'PERIODO',
        'ADMON',
        'INTERESES',
        'RETROACTIVO',
        'CUOTA EXTRA',
        'OTROS',
        'TOTAL COBRO MES',
        'AJUSTES',
        'PAGOS',
        ...(hasSummaryDiscount ? ['DESCUENTO'] : []),
        'SALDO',
        'FECHA PAGO',
      ];
      const rows = summaryStatementRows.map(r => [
        r.period,
        r.admon,
        r.intereses,
        r.retroactivo,
        r.cuotaExtra,
        r.otros,
        r.totalCobro,
        r.ajustes,
        r.pagos,
        ...(hasSummaryDiscount ? [r.descuento] : []),
        r.saldo,
        r.lastPaymentDate,
      ]);
      downloadCsv(`estado-cuenta-resumido-${stamp}.csv`, headers, rows);
    } else if (activeReport === 'statement_detailed') {
      const csvRows: (string | number)[][] = detailedStatementData.rows.map(r => {
        const docText =
          Math.abs(roundMoney(r.discountApplied || 0)) >= 0.005
            ? `${r.totalDoc} (Descuento aplicado: ${r.discountApplied})`
            : r.totalDoc;
        return [
          r.date,
          r.doc,
          r.detail,
          docText,
          ...detailedStatementData.columns.map(c => r.conceptValues[c.key] || 0),
          r.balance,
        ];
      });
      if (detailedStatementData.rows.length > 0) {
        csvRows.push([
          '',
          'SALDO FINAL',
          'Saldo final por concepto',
          detailedStatementData.finalTotalDoc,
          ...detailedStatementData.columns.map(
            c => detailedStatementData.finalConceptTotals[c.key] || 0
          ),
          detailedStatementData.finalBalance,
        ]);
      }
      downloadCsv(
        `estado-cuenta-detallado-${stamp}.csv`,
        [
          'FECHA',
          'DOCUMENTO',
          'DETALLE',
          'TOTAL DOCUMENTO',
          ...detailedStatementData.columns.map(c => c.label.toUpperCase()),
          'SALDO',
        ],
        csvRows
      );
    } else if (activeReport === 'by_concept') {
      const headers = [
        'INMUEBLE',
        ...(includeNames ? ['NOMBRE'] : []),
        ...byConceptMatrixData.columns.map(c => c.label.toUpperCase()),
        'TOTAL',
      ];
      const csvRows: (string | number)[][] = byConceptMatrixData.rows.map(r => [
        r.unitLabel,
        ...(includeNames ? [r.ownerName] : []),
        ...byConceptMatrixData.columns.map(c => r.values[c.key] || 0),
        r.total,
      ]);
      if (byConceptMatrixData.rows.length > 0) {
        csvRows.push([
          'TOTALES',
          ...(includeNames ? [''] : []),
          ...byConceptMatrixData.columns.map(c => byConceptMatrixData.columnTotals[c.key] || 0),
          byConceptMatrixData.grandTotal,
        ]);
      }
      downloadCsv(`cartera-por-conceptos-${stamp}.csv`, headers, csvRows);
    } else if (activeReport === 'by_aging') {
      const csvRows: (string | number)[][] = byAgingRows.map(r => [
        r.unitLabel,
        ...(includeNames ? [r.ownerName] : []),
        r.currentAmt,
        r.d1_30,
        r.d31_60,
        r.d61_90,
        r.d90_plus,
        r.totalAmt,
      ]);
      if (byAgingRows.length > 0) {
        csvRows.push([
          'TOTALES',
          ...(includeNames ? [''] : []),
          byAgingData.totals.currentAmt,
          byAgingData.totals.d1_30,
          byAgingData.totals.d31_60,
          byAgingData.totals.d61_90,
          byAgingData.totals.d90_plus,
          byAgingData.totals.totalAmt,
        ]);
      }
      downloadCsv(
        `cartera-por-edades-${stamp}.csv`,
        [
          'INMUEBLE',
          ...(includeNames ? ['NOMBRE'] : []),
          'POR VENCER',
          '1-30 DIAS',
          '31-60 DIAS',
          '61-90 DIAS',
          '+90 DIAS',
          'TOTAL',
        ],
        csvRows
      );
    } else if (activeReport === 'receipts_list') {
      const headers = [
        'RECIBO',
        'FECHA PAGO',
        'INMUEBLE',
        ...(includeNames ? ['NOMBRE'] : []),
        'MEDIO PAGO',
        'TOTAL',
        ...receiptsReportData.columns.map(c => c.label.toUpperCase()),
        'DESCUENTO',
        'ANTICIPO',
        'ESTADO',
      ];
      const csvRows: (string | number)[][] = receiptRows.map(r => [
        r.receiptNumber,
        r.paymentDate,
        r.unitLabel,
        ...(includeNames ? [r.ownerName] : []),
        r.paymentMethod,
        r.totalAmount,
        ...receiptsReportData.columns.map(c => r.appliedByConcept[c.key] || 0),
        r.discountAmount,
        r.advanceAmount,
        r.status,
      ]);
      if (receiptRows.length > 0) {
        csvRows.push([
          'TOTALES',
          '',
          '',
          ...(includeNames ? [''] : []),
          '',
          receiptsReportData.totals.totalAmount,
          ...receiptsReportData.columns.map(
            c => receiptsReportData.totals.conceptTotals[c.key] || 0
          ),
          receiptsReportData.totals.discountAmount,
          receiptsReportData.totals.advanceAmount,
          '',
        ]);
      }
      downloadCsv(`relacion-recaudos-${stamp}.csv`, headers, csvRows);
    } else if (activeReport === 'paz_y_salvo') {
      downloadCsv(
        `paz-y-salvo-${stamp}.csv`,
        [
          'INMUEBLE',
          'PROPIETARIO(S)',
          'DOCUMENTO',
          'SALDO VENCIDO',
          'SALDO TOTAL',
          'ESTADO',
        ],
        pazYSalvoRows.map(r => [
          r.unitLabel,
          r.ownerName,
          r.ownerDoc,
          r.overdueBalance,
          r.totalBalance,
          r.statusLabel,
        ])
      );
    } else if (activeReport === 'treasury_notes') {
      downloadCsv(
        `notas-tesoreria-${stamp}.csv`,
        [
          'NUMERO',
          'TIPO',
          'FECHA',
          'PERIODO',
          'INMUEBLE',
          ...(includeNames ? ['NOMBRE'] : []),
          'VALOR',
          'ESTADO',
          'DESCRIPCION',
        ],
        treasuryNotesRows.map(r => [
          r.noteNumber,
          r.noteType,
          r.date,
          r.period,
          r.unitLabel,
          ...(includeNames ? [r.ownerName] : []),
          r.totalAmount,
          r.status,
          r.description,
        ])
      );
    } else {
      downloadCsv(
        `cartera-morosa-${stamp}.csv`,
        [
          'INMUEBLE',
          'PROPIETARIO(S)',
          ...(showDelinquencyContact ? ['TELEFONO', 'CORREO'] : []),
          ...(includeCompliantOrFinishedPlans ? ['ACUERDO DE PAGO'] : []),
          'DIAS MORA MAX',
          'SALDO VENCIDO',
        ],
        delinquencyRows.map(r => [
          r.unitLabel,
          r.ownerName,
          ...(showDelinquencyContact ? [r.ownerPhone, r.ownerEmail] : []),
          ...(includeCompliantOrFinishedPlans ? [r.paymentPlanLabel || '—'] : []),
          r.maxDaysPastDue,
          r.overdueBalance,
        ])
      );
    }
  }

  function handlePrintReport() {
    const activeTabObj = REPORT_TABS.find(t => t.key === activeReport);
    const reportTitle = activeTabObj ? activeTabObj.label.toUpperCase() : 'REPORTE DE CARTERA';
    const targetUnit = selectedUnitId ? unitMap.get(selectedUnitId) : null;
    const unitHeaderHtml = targetUnit
      ? `<p style="margin:4px 0 0 0;font-size:12px;"><strong>Inmueble:</strong> ${escapeHtml(unitLabelText(targetUnit))} &nbsp;|&nbsp; <strong>Propietario(s):</strong> ${escapeHtml(formatOwnerNamesSlash(targetUnit, tpMap))}</p>`
      : '';

    let tableHeaders: string[] = [];
    let tableRowsHtml = '';

    if (activeReport === 'statement_summary') {
      tableHeaders = [
        'Período',
        'Admon',
        'Intereses',
        'Retroactivo',
        'Cuota Extra',
        'Otros',
        'Total Cobro',
        'Ajustes',
        'Pagos',
        ...(hasSummaryDiscount ? ['Descuento'] : []),
        'Saldo',
        'Fecha Pago',
      ];
      tableRowsHtml = summaryStatementRows
        .map(
          r => `<tr>
            <td>${escapeHtml(r.period)}</td>
            <td class="num">${escapeHtml(formatCOP(r.admon))}</td>
            <td class="num">${escapeHtml(formatCOP(r.intereses))}</td>
            <td class="num">${escapeHtml(formatCOP(r.retroactivo))}</td>
            <td class="num">${escapeHtml(formatCOP(r.cuotaExtra))}</td>
            <td class="num">${escapeHtml(formatCOP(r.otros))}</td>
            <td class="num">${escapeHtml(formatCOP(r.totalCobro))}</td>
            <td class="num ${r.ajustes < 0 ? 'neg' : ''}">${escapeHtml(formatCOP(r.ajustes))}</td>
            <td class="num ${r.pagos < 0 ? 'neg' : ''}">${escapeHtml(formatCOP(r.pagos))}</td>
            ${
              hasSummaryDiscount
                ? `<td class="num ${r.descuento < 0 ? 'neg' : ''}">${escapeHtml(formatCOP(r.descuento))}</td>`
                : ''
            }
            <td class="num ${r.saldo < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(r.saldo))}</strong></td>
            <td>${escapeHtml(r.lastPaymentDate || '—')}</td>
          </tr>`
        )
        .join('');
    } else if (activeReport === 'statement_detailed') {
      tableHeaders = [
        'Fecha',
        'Documento',
        'Detalle',
        'Total Documento',
        ...detailedStatementData.columns.map(c => c.label),
        'Saldo',
      ];
      const bodyHtml = detailedStatementData.rows
        .map(r => {
          const conceptCells = detailedStatementData.columns
            .map(c => {
              const v = roundMoney(r.conceptValues[c.key] || 0);
              return `<td class="num ${v < 0 ? 'neg' : ''}">${escapeHtml(formatCOP(v))}</td>`;
            })
            .join('');
          const hasDisc = Math.abs(roundMoney(r.discountApplied || 0)) >= 0.005;
          const totalDocHtml = hasDisc
            ? `<div>${escapeHtml(formatCOP(r.totalDoc))}</div><div class="sub-disc">${escapeHtml(formatCOP(r.discountApplied))}</div>`
            : escapeHtml(formatCOP(r.totalDoc));
          return `<tr>
            <td>${escapeHtml(r.date || '—')}</td>
            <td>${escapeHtml(r.doc)}</td>
            <td>${escapeHtml(r.detail)}</td>
            <td class="num ${r.totalDoc < 0 ? 'neg' : ''}">${totalDocHtml}</td>
            ${conceptCells}
            <td class="num ${r.balance < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(r.balance))}</strong></td>
          </tr>`;
        })
        .join('');

      const finalRowHtml =
        detailedStatementData.rows.length > 0
          ? `<tr class="final-row">
              <td colspan="3"><strong>SALDO FINAL POR CONCEPTO</strong></td>
              <td class="num ${detailedStatementData.finalTotalDoc < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(detailedStatementData.finalTotalDoc))}</strong></td>
              ${detailedStatementData.columns
                .map(c => {
                  const v = roundMoney(detailedStatementData.finalConceptTotals[c.key] || 0);
                  return `<td class="num ${v < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(v))}</strong></td>`;
                })
                .join('')}
              <td class="num ${detailedStatementData.finalBalance < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(detailedStatementData.finalBalance))}</strong></td>
            </tr>`
          : '';

      tableRowsHtml = bodyHtml + finalRowHtml;
    } else if (activeReport === 'by_concept') {
      tableHeaders = [
        'Inmueble',
        ...(includeNames ? ['Nombre'] : []),
        ...byConceptMatrixData.columns.map(c => c.label),
        'Total',
      ];
      const bodyHtml = byConceptMatrixData.rows
        .map(r => {
          const cells = byConceptMatrixData.columns
            .map(c => {
              const v = roundMoney(r.values[c.key] || 0);
              return `<td class="num ${v < 0 ? 'neg' : ''}">${escapeHtml(formatCOP(v))}</td>`;
            })
            .join('');
          return `<tr>
            <td>${escapeHtml(r.unitLabel)}</td>
            ${includeNames ? `<td>${escapeHtml(r.ownerName)}</td>` : ''}
            ${cells}
            <td class="num ${r.total < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(r.total))}</strong></td>
          </tr>`;
        })
        .join('');

      const totalsRowHtml =
        byConceptMatrixData.rows.length > 0
          ? `<tr class="final-row">
              <td><strong>Totales</strong></td>
              ${includeNames ? `<td></td>` : ''}
              ${byConceptMatrixData.columns
                .map(c => {
                  const v = roundMoney(byConceptMatrixData.columnTotals[c.key] || 0);
                  return `<td class="num ${v < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(v))}</strong></td>`;
                })
                .join('')}
              <td class="num ${byConceptMatrixData.grandTotal < 0 ? 'neg' : ''}"><strong>${escapeHtml(formatCOP(byConceptMatrixData.grandTotal))}</strong></td>
            </tr>`
          : '';

      tableRowsHtml = bodyHtml + totalsRowHtml;
    } else if (activeReport === 'by_aging') {
      tableHeaders = [
        'Inmueble',
        ...(includeNames ? ['Nombre'] : []),
        'Por Vencer',
        '1-30 Días',
        '31-60 Días',
        '61-90 Días',
        '+90 Días',
        'Total',
      ];
      const bodyHtml = byAgingRows
        .map(
          r => `<tr>
            <td>${escapeHtml(r.unitLabel)}</td>
            ${includeNames ? `<td>${escapeHtml(r.ownerName)}</td>` : ''}
            <td class="num">${escapeHtml(formatCOP(r.currentAmt))}</td>
            <td class="num">${escapeHtml(formatCOP(r.d1_30))}</td>
            <td class="num">${escapeHtml(formatCOP(r.d31_60))}</td>
            <td class="num">${escapeHtml(formatCOP(r.d61_90))}</td>
            <td class="num">${escapeHtml(formatCOP(r.d90_plus))}</td>
            <td class="num"><strong>${escapeHtml(formatCOP(r.totalAmt))}</strong></td>
          </tr>`
        )
        .join('');

      const totalsRowHtml =
        byAgingRows.length > 0
          ? `<tr class="final-row">
              <td><strong>Totales</strong></td>
              ${includeNames ? `<td></td>` : ''}
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.currentAmt))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.d1_30))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.d31_60))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.d61_90))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.d90_plus))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(byAgingData.totals.totalAmt))}</strong></td>
            </tr>`
          : '';

      tableRowsHtml = bodyHtml + totalsRowHtml;
    } else if (activeReport === 'receipts_list') {
      tableHeaders = [
        'Recibo',
        'Fecha Pago',
        'Inmueble',
        ...(includeNames ? ['Nombre'] : []),
        'Medio',
        'Total',
        ...receiptsReportData.columns.map(c => c.label),
        'Descuento',
        'Anticipo',
        'Estado',
      ];
      const bodyHtml = receiptRows
        .map(r => {
          const conceptCells = receiptsReportData.columns
            .map(c => {
              const v = roundMoney(r.appliedByConcept[c.key] || 0);
              return `<td class="num">${escapeHtml(formatCOP(v))}</td>`;
            })
            .join('');
          return `<tr>
            <td>${escapeHtml(r.receiptNumber)}</td>
            <td>${escapeHtml(r.paymentDate)}</td>
            <td>${escapeHtml(r.unitLabel)}</td>
            ${includeNames ? `<td>${escapeHtml(r.ownerName)}</td>` : ''}
            <td>${escapeHtml(r.paymentMethod)}</td>
            <td class="num"><strong>${escapeHtml(formatCOP(r.totalAmount))}</strong></td>
            ${conceptCells}
            <td class="num">${escapeHtml(formatCOP(r.discountAmount))}</td>
            <td class="num">${escapeHtml(formatCOP(r.advanceAmount))}</td>
            <td>${escapeHtml(r.status)}</td>
          </tr>`;
        })
        .join('');

      const totalsRowHtml =
        receiptRows.length > 0
          ? `<tr class="final-row">
              <td colspan="${includeNames ? 5 : 4}"><strong>Totales</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(receiptsReportData.totals.totalAmount))}</strong></td>
              ${receiptsReportData.columns
                .map(c => {
                  const v = roundMoney(receiptsReportData.totals.conceptTotals[c.key] || 0);
                  return `<td class="num"><strong>${escapeHtml(formatCOP(v))}</strong></td>`;
                })
                .join('')}
              <td class="num"><strong>${escapeHtml(formatCOP(receiptsReportData.totals.discountAmount))}</strong></td>
              <td class="num"><strong>${escapeHtml(formatCOP(receiptsReportData.totals.advanceAmount))}</strong></td>
              <td></td>
            </tr>`
          : '';

      tableRowsHtml = bodyHtml + totalsRowHtml;
    } else if (activeReport === 'paz_y_salvo') {
      tableHeaders = [
        'Inmueble',
        'Propietario(s)',
        'Documento',
        'Saldo Vencido',
        'Saldo Total',
        'Estado',
      ];
      tableRowsHtml = pazYSalvoRows
        .map(
          r => `<tr>
            <td>${escapeHtml(r.unitLabel)}</td>
            <td>${escapeHtml(r.ownerNames.join(' / '))}</td>
            <td>${escapeHtml(r.ownerDoc)}</td>
            <td class="num">${escapeHtml(formatCOP(r.overdueBalance))}</td>
            <td class="num">${escapeHtml(formatCOP(r.totalBalance))}</td>
            <td><strong>${escapeHtml(r.statusLabel)}</strong></td>
          </tr>`
        )
        .join('');
    } else if (activeReport === 'treasury_notes') {
      tableHeaders = [
        'Número',
        'Tipo',
        'Fecha',
        'Período',
        'Inmueble',
        ...(includeNames ? ['Nombre'] : []),
        'Valor',
        'Estado',
        'Detalle',
      ];
      tableRowsHtml = treasuryNotesRows
        .map(
          r => `<tr>
            <td>${escapeHtml(r.noteNumber)}</td>
            <td>${escapeHtml(r.noteType)}</td>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.period)}</td>
            <td>${escapeHtml(r.unitLabel)}</td>
            ${includeNames ? `<td>${escapeHtml(r.ownerName)}</td>` : ''}
            <td class="num"><strong>${escapeHtml(formatCOP(r.totalAmount))}</strong></td>
            <td>${escapeHtml(r.status)}</td>
            <td>${escapeHtml(r.description)}</td>
          </tr>`
        )
        .join('');
    } else {
      tableHeaders = [
        'Inmueble',
        'Propietario(s)',
        ...(showDelinquencyContact ? ['Teléfono', 'Correo'] : []),
        ...(includeCompliantOrFinishedPlans ? ['Acuerdo de Pago'] : []),
        'Días Mora',
        'Saldo Vencido',
      ];
      tableRowsHtml = delinquencyRows
        .map(
          r => `<tr>
            <td>${escapeHtml(r.unitLabel)}</td>
            <td>${escapeHtml(r.ownerNames.join(' / '))}</td>
            ${showDelinquencyContact ? `<td>${escapeHtml(r.ownerPhone)}</td><td>${escapeHtml(r.ownerEmail)}</td>` : ''}
            ${includeCompliantOrFinishedPlans ? `<td>${escapeHtml(r.paymentPlanLabel || '—')}</td>` : ''}
            <td class="num">${r.maxDaysPastDue}</td>
            <td class="num"><strong>${escapeHtml(formatCOP(r.overdueBalance))}</strong></td>
          </tr>`
        )
        .join('');
    }

    const rangeSub =
      dateFrom || dateTo
        ? `Rango: ${escapeHtml(dateFrom || 'Inicio')} a ${escapeHtml(dateTo || 'Fin')}`
        : `Fecha de corte: ${escapeHtml(cutoffDate || 'Sin corte')}`;

    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"/><title>${escapeHtml(reportTitle)}</title><style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 24px; color: #111827; }
      h1 { font-size: 16px; margin: 0; }
      .sub { font-size: 12px; color: #4b5563; margin-top: 4px; }
      table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 11px; }
      th, td { border: 1px solid #d1d5db; padding: 6px 8px; text-align: left; }
      th { background: #f3f4f6; font-weight: 700; }
      .num { text-align: right; font-variant-numeric: tabular-nums; }
      .neg { color: #b91c1c; }
      .sub-disc { color: #b91c1c; font-size: 10px; }
      .final-row td { background: #f9fafb; border-top: 2px solid #374151; }
    </style></head><body>
      <h1>${escapeHtml(activeOrg?.name || 'Copropiedad')} — ${escapeHtml(reportTitle)}</h1>
      <div class="sub">${rangeSub}</div>
      ${unitHeaderHtml}
      <table>
        <thead><tr>${tableHeaders.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
        <tbody>${tableRowsHtml || `<tr><td colspan="${tableHeaders.length}">Sin registros</td></tr>`}</tbody>
      </table>
    </body></html>`;

    openPrintHtml(html);
  }

  if (!activeOrg) return <NoOrgSelected />;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-red-600" />
        <p className="text-sm text-red-700">{errorMsg}</p>
      </div>
    );
  }

  const requiresSingleUnit =
    activeReport === 'statement_summary' || activeReport === 'statement_detailed';
  const activeUnitObj = selectedUnitId ? unitMap.get(selectedUnitId) : null;

  return (
    <div className="space-y-6">
      <Card>
        <div className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-4">
            <div>
              <h2 className="text-base font-semibold text-gray-900">
                Reportes de Cartera
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Consultas, estados de cuenta, recaudos, paz y salvo y cartera morosa.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleExportCsv}>
                <Download className="w-4 h-4 mr-1" /> Exportar CSV
              </Button>
              <Button type="button" size="sm" onClick={handlePrintReport}>
                <Printer className="w-4 h-4 mr-1" /> Imprimir
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {REPORT_TABS.map(tab => {
              const IconComp = tab.icon;
              const isActive = activeReport === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveReport(tab.key)}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <IconComp className="w-3.5 h-3.5" /> {tab.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end pt-1">
            <Input
              label="Fecha de corte"
              type="date"
              value={cutoffDate}
              onChange={e => setCutoffDate(e.target.value)}
            />
            <Input
              label="Desde"
              type="date"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
            />
            <Input
              label="Hasta"
              type="date"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
            />
            <Select
              label="Agrupación / Torre"
              value={selectedTower}
              onChange={e => setSelectedTower(e.target.value)}
            >
              <option value="ALL">Todas</option>
              {towers.map(t => (
                <option key={t} value={t}>
                  Torre {t}
                </option>
              ))}
            </Select>
            <Select
              label="Inmueble"
              value={selectedUnitId}
              onChange={e => setSelectedUnitId(e.target.value)}
            >
              <option value="">
                {requiresSingleUnit ? '— Seleccione inmueble —' : 'Todos'}
              </option>
              {units.map(u => (
                <option key={u.id} value={u.id}>
                  {unitLabelText(u)}
                </option>
              ))}
            </Select>
            <Select
              label="Concepto"
              value={selectedConceptId}
              onChange={e => setSelectedConceptId(e.target.value)}
            >
              <option value="ALL">Todos</option>
              {concepts.map(c => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
            <Select
              label="Estado Doc."
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
            >
              <option value="ALL">Todos</option>
              <option value="pendiente">Pendiente</option>
              <option value="contabilizado">Contabilizado</option>
              <option value="pagada">Pagada</option>
              <option value="anulado">Anulado</option>
            </Select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-gray-100">
            <div className="flex flex-wrap items-center gap-5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeNames}
                  onChange={e => setIncludeNames(e.target.checked)}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                Incluir nombres
              </label>

              {activeReport === 'by_concept' && (
                <>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={excludeAdvancesInConcept}
                      onChange={e => {
                        const checked = e.target.checked;
                        setExcludeAdvancesInConcept(checked);
                        if (checked) setOnlyAdvancesInConcept(false);
                      }}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    No incluir anticipos / saldos a favor
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={onlyAdvancesInConcept}
                      onChange={e => {
                        const checked = e.target.checked;
                        setOnlyAdvancesInConcept(checked);
                        if (checked) setExcludeAdvancesInConcept(false);
                      }}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    Solo los Anticipos / Saldo a Favor
                  </label>
                </>
              )}

              {activeReport === 'receipts_list' && (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sortReceiptsByDate}
                    onChange={e => setSortReceiptsByDate(e.target.checked)}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Ordenar por fecha
                </label>
              )}

              {activeReport === 'delinquency' && (
                <>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showDelinquencyContact}
                      onChange={e => setShowDelinquencyContact(e.target.checked)}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    Mostrar teléfono y correo
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeCompliantOrFinishedPlans}
                      onChange={e => setIncludeCompliantOrFinishedPlans(e.target.checked)}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    Incluir acuerdos de pago (En cumplimiento / Finalizado)
                  </label>
                </>
              )}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleClearFilters}
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1" /> Borrar filtro
            </Button>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <div className="p-4">
            <p className="text-xs font-medium text-gray-500 uppercase">Cartera Total</p>
            <p className="text-lg font-bold text-gray-900 mt-1">
              {formatCOP(kpis.totalPortfolio)}
            </p>
          </div>
        </Card>
        <Card>
          <div className="p-4">
            <p className="text-xs font-medium text-gray-500 uppercase">Cartera Vencida</p>
            <p className="text-lg font-bold text-red-700 mt-1">
              {formatCOP(kpis.overduePortfolio)}
            </p>
          </div>
        </Card>
        <Card>
          <div className="p-4">
            <p className="text-xs font-medium text-gray-500 uppercase">Recaudo en Rango</p>
            <p className="text-lg font-bold text-emerald-700 mt-1">
              {formatCOP(kpis.collectedInRange)}
            </p>
          </div>
        </Card>
        <Card>
          <div className="p-4">
            <p className="text-xs font-medium text-gray-500 uppercase">Anticipos / Saldos a Favor</p>
            <p className="text-lg font-bold text-blue-700 mt-1">
              {formatCOP(kpis.advanceTotal)}
            </p>
          </div>
        </Card>
      </div>

      <Card>
        <div className="p-6">
          {requiresSingleUnit && !selectedUnitId ? (
            <div className="text-center py-10 text-sm text-gray-500">
              Seleccione un <strong>Inmueble</strong> en los filtros para visualizar el estado de cuenta.
            </div>
          ) : activeReport === 'statement_summary' ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-gray-50 border border-gray-200 p-3.5 text-xs flex flex-wrap justify-between gap-2">
                <div>
                  <span className="text-gray-500">INMUEBLE: </span>
                  <strong className="text-gray-900">{unitLabelText(activeUnitObj)}</strong>
                </div>
                <div>
                  <span className="text-gray-500">PROPIETARIO: </span>
                  <strong className="text-gray-900">
                    {formatOwnerNamesSlash(activeUnitObj, tpMap)}
                  </strong>
                </div>
                <div>
                  <span className="text-gray-500">CORTE / RANGO: </span>
                  <strong className="text-gray-900">
                    {dateFrom || dateTo
                      ? `${dateFrom || 'Inicio'} → ${dateTo || 'Fin'}`
                      : cutoffDate || 'Sin corte'}
                  </strong>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                    <tr>
                      <th className="px-3 py-2.5">Período</th>
                      <th className="px-3 py-2.5 text-right">Admon</th>
                      <th className="px-3 py-2.5 text-right">Intereses</th>
                      <th className="px-3 py-2.5 text-right">Retroactivo</th>
                      <th className="px-3 py-2.5 text-right">Cuota Extra</th>
                      <th className="px-3 py-2.5 text-right">Otros</th>
                      <th className="px-3 py-2.5 text-right">Total Cobro Mes</th>
                      <th className="px-3 py-2.5 text-right">Ajustes</th>
                      <th className="px-3 py-2.5 text-right">Pagos</th>
                      {hasSummaryDiscount && (
                        <th className="px-3 py-2.5 text-right">Descuento</th>
                      )}
                      <th className="px-3 py-2.5 text-right">Saldo</th>
                      <th className="px-3 py-2.5">Fecha Pago</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {summaryStatementRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={hasSummaryDiscount ? 12 : 11}
                          className="px-4 py-8 text-center text-gray-500"
                        >
                          No hay movimientos registrados para este inmueble con los filtros seleccionados.
                        </td>
                      </tr>
                    ) : (
                      summaryStatementRows.map(r => (
                        <tr key={r.period} className="hover:bg-gray-50">
                          <td className="px-3 py-2 font-mono font-medium">{r.period}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatCOP(r.admon)}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatCOP(r.intereses)}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatCOP(r.retroactivo)}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatCOP(r.cuotaExtra)}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatCOP(r.otros)}</td>
                          <td className="px-3 py-2 text-right font-mono font-semibold">
                            {formatCOP(r.totalCobro)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono ${
                              r.ajustes < 0 ? 'text-red-600' : 'text-gray-900'
                            }`}
                          >
                            {formatCOP(r.ajustes)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono ${
                              r.pagos < 0 ? 'text-red-600' : 'text-gray-900'
                            }`}
                          >
                            {formatCOP(r.pagos)}
                          </td>
                          {hasSummaryDiscount && (
                            <td
                              className={`px-3 py-2 text-right font-mono ${
                                r.descuento < 0 ? 'text-red-600' : 'text-gray-900'
                              }`}
                            >
                              {formatCOP(r.descuento)}
                            </td>
                          )}
                          <td
                            className={`px-3 py-2 text-right font-mono font-bold ${
                              r.saldo < 0 ? 'text-red-600' : 'text-gray-900'
                            }`}
                          >
                            {formatCOP(r.saldo)}
                          </td>
                          <td className="px-3 py-2 text-gray-600">
                            {r.lastPaymentDate || '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : activeReport === 'statement_detailed' ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-gray-50 border border-gray-200 p-3.5 text-xs flex flex-wrap justify-between gap-2">
                <div>
                  <span className="text-gray-500">COPROPIEDAD: </span>
                  <strong className="text-gray-900">{activeOrg.name}</strong>
                </div>
                <div>
                  <span className="text-gray-500">INMUEBLE: </span>
                  <strong className="text-gray-900">{unitLabelText(activeUnitObj)}</strong>
                </div>
                <div>
                  <span className="text-gray-500">PROPIETARIO: </span>
                  <strong className="text-gray-900">
                    {formatOwnerNamesSlash(activeUnitObj, tpMap)}
                  </strong>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                    <tr>
                      <th className="px-3 py-2.5">Fecha</th>
                      <th className="px-3 py-2.5">Documento</th>
                      <th className="px-3 py-2.5">Detalle</th>
                      <th className="px-3 py-2.5 text-right">Total Documento</th>
                      {detailedStatementData.columns.map(col => (
                        <th key={col.key} className="px-3 py-2.5 text-right">
                          {col.label}
                        </th>
                      ))}
                      <th className="px-3 py-2.5 text-right">Saldo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {detailedStatementData.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5 + detailedStatementData.columns.length}
                          className="px-4 py-8 text-center text-gray-500"
                        >
                          Sin movimientos detallados con los filtros seleccionados.
                        </td>
                      </tr>
                    ) : (
                      detailedStatementData.rows.map((r, idx) => {
                        const hasDisc = Math.abs(roundMoney(r.discountApplied || 0)) >= 0.005;
                        return (
                          <tr key={`${r.doc}-${idx}`} className="hover:bg-gray-50">
                            <td className="px-3 py-2 font-mono">{r.date || '—'}</td>
                            <td className="px-3 py-2 font-mono font-semibold text-blue-700">
                              {r.doc}
                            </td>
                            <td className="px-3 py-2">{r.detail}</td>
                            <td
                              className={`px-3 py-2 text-right font-mono font-semibold ${
                                r.totalDoc < 0 ? 'text-red-600' : 'text-gray-900'
                              }`}
                            >
                              <div>{formatCOP(r.totalDoc)}</div>
                              {hasDisc && (
                                <div className="text-[11px] font-medium text-red-600">
                                  {formatCOP(r.discountApplied)}
                                </div>
                              )}
                            </td>
                            {detailedStatementData.columns.map(col => {
                              const v = roundMoney(r.conceptValues[col.key] || 0);
                              return (
                                <td
                                  key={col.key}
                                  className={`px-3 py-2 text-right font-mono ${
                                    v < 0 ? 'text-red-600' : 'text-gray-900'
                                  }`}
                                >
                                  {formatCOP(v)}
                                </td>
                              );
                            })}
                            <td
                              className={`px-3 py-2 text-right font-mono font-bold ${
                                r.balance < 0 ? 'text-red-600' : 'text-gray-900'
                              }`}
                            >
                              {formatCOP(r.balance)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {detailedStatementData.rows.length > 0 && (
                    <tfoot className="bg-gray-100 border-t-2 border-gray-300 text-xs">
                      <tr>
                        <td colSpan={3} className="px-3 py-2.5 font-bold text-gray-800 uppercase">
                          Saldo Final por Concepto
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-bold ${
                            detailedStatementData.finalTotalDoc < 0
                              ? 'text-red-600'
                              : 'text-gray-900'
                          }`}
                        >
                          {formatCOP(detailedStatementData.finalTotalDoc)}
                        </td>
                        {detailedStatementData.columns.map(col => {
                          const v = roundMoney(
                            detailedStatementData.finalConceptTotals[col.key] || 0
                          );
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2.5 text-right font-mono font-bold ${
                                v < 0 ? 'text-red-600' : 'text-gray-900'
                              }`}
                            >
                              {formatCOP(v)}
                            </td>
                          );
                        })}
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-bold ${
                            detailedStatementData.finalBalance < 0
                              ? 'text-red-600'
                              : 'text-gray-900'
                          }`}
                        >
                          {formatCOP(detailedStatementData.finalBalance)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          ) : activeReport === 'by_concept' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Inmueble</th>
                    {includeNames && <th className="px-3 py-2.5">Nombre</th>}
                    {byConceptMatrixData.columns.map(col => (
                      <th key={col.key} className="px-3 py-2.5 text-right">
                        {col.label}
                      </th>
                    ))}
                    <th className="px-3 py-2.5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {byConceptMatrixData.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={
                          (includeNames ? 2 : 1) +
                          byConceptMatrixData.columns.length +
                          1
                        }
                        className="px-4 py-8 text-center text-gray-500"
                      >
                        No hay saldos para mostrar con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    byConceptMatrixData.rows.map(r => (
                      <tr key={r.unitId} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono font-medium">
                          {r.unitLabel}
                        </td>
                        {includeNames && (
                          <td className="px-3 py-2 text-gray-700">{r.ownerName}</td>
                        )}
                        {byConceptMatrixData.columns.map(col => {
                          const v = roundMoney(r.values[col.key] || 0);
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2 text-right font-mono ${
                                v < 0 ? 'text-red-600' : 'text-gray-900'
                              }`}
                            >
                              {formatCOP(v)}
                            </td>
                          );
                        })}
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold ${
                            r.total < 0 ? 'text-red-600' : 'text-gray-900'
                          }`}
                        >
                          {formatCOP(r.total)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {byConceptMatrixData.rows.length > 0 && (
                  <tfoot className="bg-gray-100 border-t-2 border-gray-300 text-xs">
                    <tr>
                      <td className="px-3 py-2.5 font-bold text-gray-800 uppercase">
                        Totales
                      </td>
                      {includeNames && <td className="px-3 py-2.5" />}
                      {byConceptMatrixData.columns.map(col => {
                        const v = roundMoney(byConceptMatrixData.columnTotals[col.key] || 0);
                        return (
                          <td
                            key={col.key}
                            className={`px-3 py-2.5 text-right font-mono font-bold ${
                              v < 0 ? 'text-red-600' : 'text-gray-900'
                            }`}
                          >
                            {formatCOP(v)}
                          </td>
                        );
                      })}
                      <td
                        className={`px-3 py-2.5 text-right font-mono font-bold ${
                          byConceptMatrixData.grandTotal < 0
                            ? 'text-red-600'
                            : 'text-gray-900'
                        }`}
                      >
                        {formatCOP(byConceptMatrixData.grandTotal)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : activeReport === 'by_aging' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Inmueble</th>
                    {includeNames && <th className="px-3 py-2.5">Nombre</th>}
                    <th className="px-3 py-2.5 text-right">Por Vencer</th>
                    <th className="px-3 py-2.5 text-right">1–30 Días</th>
                    <th className="px-3 py-2.5 text-right">31–60 Días</th>
                    <th className="px-3 py-2.5 text-right">61–90 Días</th>
                    <th className="px-3 py-2.5 text-right">+90 Días</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {byAgingRows.length === 0 ? (
                    <tr>
                      <td colSpan={includeNames ? 8 : 7} className="px-4 py-8 text-center text-gray-500">
                        No hay cartera pendiente para mostrar por edades.
                      </td>
                    </tr>
                  ) : (
                    byAgingRows.map(r => (
                      <tr key={r.unitId} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono font-medium">{r.unitLabel}</td>
                        {includeNames && <td className="px-3 py-2">{r.ownerName}</td>}
                        <td className="px-3 py-2 text-right font-mono">
                          {formatCOP(r.currentAmt)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">{formatCOP(r.d1_30)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatCOP(r.d31_60)}</td>
                        <td className="px-3 py-2 text-right font-mono text-amber-700">
                          {formatCOP(r.d61_90)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-red-700">
                          {formatCOP(r.d90_plus)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold">
                          {formatCOP(r.totalAmt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {byAgingRows.length > 0 && (
                  <tfoot className="bg-gray-100 border-t-2 border-gray-300 text-xs">
                    <tr>
                      <td className="px-3 py-2.5 font-bold text-gray-800 uppercase">
                        Totales
                      </td>
                      {includeNames && <td className="px-3 py-2.5" />}
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900">
                        {formatCOP(byAgingData.totals.currentAmt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900">
                        {formatCOP(byAgingData.totals.d1_30)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900">
                        {formatCOP(byAgingData.totals.d31_60)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-700">
                        {formatCOP(byAgingData.totals.d61_90)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-red-700">
                        {formatCOP(byAgingData.totals.d90_plus)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900">
                        {formatCOP(byAgingData.totals.totalAmt)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : activeReport === 'receipts_list' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Recibo</th>
                    <th className="px-3 py-2.5">Fecha Pago</th>
                    <th className="px-3 py-2.5">Inmueble</th>
                    {includeNames && <th className="px-3 py-2.5">Nombre</th>}
                    <th className="px-3 py-2.5">Medio Pago</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    {receiptsReportData.columns.map(col => (
                      <th key={col.key} className="px-3 py-2.5 text-right">
                        {col.label}
                      </th>
                    ))}
                    <th className="px-3 py-2.5 text-right">Descuento</th>
                    <th className="px-3 py-2.5 text-right">Anticipo</th>
                    <th className="px-3 py-2.5">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {receiptRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={
                          (includeNames ? 8 : 7) + receiptsReportData.columns.length
                        }
                        className="px-4 py-8 text-center text-gray-500"
                      >
                        No hay recaudos con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    receiptRows.map(r => (
                      <tr key={r.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono font-semibold text-blue-700">
                          {r.receiptNumber}
                        </td>
                        <td className="px-3 py-2 font-mono">{r.paymentDate}</td>
                        <td className="px-3 py-2 font-mono">{r.unitLabel}</td>
                        {includeNames && <td className="px-3 py-2">{r.ownerName}</td>}
                        <td className="px-3 py-2">{r.paymentMethod}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">
                          {formatCOP(r.totalAmount)}
                        </td>
                        {receiptsReportData.columns.map(col => {
                          const v = roundMoney(r.appliedByConcept[col.key] || 0);
                          return (
                            <td
                              key={col.key}
                              className="px-3 py-2 text-right font-mono text-gray-900"
                            >
                              {formatCOP(v)}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-right font-mono text-amber-700">
                          {formatCOP(r.discountAmount)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-blue-700">
                          {formatCOP(r.advanceAmount)}
                        </td>
                        <td className="px-3 py-2 uppercase text-[11px]">{r.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {receiptRows.length > 0 && (
                  <tfoot className="bg-gray-100 border-t-2 border-gray-300 text-xs">
                    <tr>
                      <td
                        colSpan={includeNames ? 5 : 4}
                        className="px-3 py-2.5 font-bold text-gray-800 uppercase"
                      >
                        Totales
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900">
                        {formatCOP(receiptsReportData.totals.totalAmount)}
                      </td>
                      {receiptsReportData.columns.map(col => {
                        const v = roundMoney(
                          receiptsReportData.totals.conceptTotals[col.key] || 0
                        );
                        return (
                          <td
                            key={col.key}
                            className="px-3 py-2.5 text-right font-mono font-bold text-gray-900"
                          >
                            {formatCOP(v)}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-700">
                        {formatCOP(receiptsReportData.totals.discountAmount)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-blue-700">
                        {formatCOP(receiptsReportData.totals.advanceAmount)}
                      </td>
                      <td className="px-3 py-2.5" />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : activeReport === 'paz_y_salvo' ? (
            <div className="space-y-5">
              <div className="rounded-lg bg-gray-50 border border-gray-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase text-gray-700">
                    Información General y Datos del Certificado de Paz y Salvo
                  </h3>
                  <span className="text-[11px] text-gray-500">
                    Incluye datos de copropiedad, propietario(s), fecha de corte y constancias legales
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <Input
                    label="Destino del certificado (opcional)"
                    placeholder="Ej. Trámite notarial / Escrituración"
                    value={pazYSalvoPurpose}
                    onChange={e => setPazYSalvoPurpose(e.target.value)}
                  />
                  <Input
                    label="Ciudad de expedición"
                    placeholder="Ej. Cali"
                    value={pazYSalvoCity}
                    onChange={e => setPazYSalvoCity(e.target.value)}
                  />
                  <Input
                    label="Quien firma / Cargo"
                    placeholder="Ej. Administradora / Representante Legal"
                    value={pazYSalvoSigner}
                    onChange={e => setPazYSalvoSigner(e.target.value)}
                  />
                </div>
                <Input
                  label="Información general / Observaciones adicionales"
                  placeholder="Digite aquí cualquier información general o constancia adicional para el Paz y Salvo..."
                  value={pazYSalvoGeneralInfo}
                  onChange={e => setPazYSalvoGeneralInfo(e.target.value)}
                />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                    <tr>
                      <th className="px-3 py-2.5">Inmueble</th>
                      <th className="px-3 py-2.5">Propietario(s)</th>
                      <th className="px-3 py-2.5">Documento</th>
                      <th className="px-3 py-2.5 text-right">Saldo Vencido</th>
                      <th className="px-3 py-2.5 text-right">Saldo Total</th>
                      <th className="px-3 py-2.5">Estado</th>
                      <th className="px-3 py-2.5 text-right">Certificado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {pazYSalvoRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-gray-500">
                          No hay inmuebles para evaluar.
                        </td>
                      </tr>
                    ) : (
                      pazYSalvoRows.map(r => (
                        <tr key={r.unitId} className="hover:bg-gray-50">
                          <td className="px-3 py-2 font-mono font-medium">{r.unitLabel}</td>
                          <td className="px-3 py-2 text-gray-800">
                            {r.ownerNames.length > 1 ? (
                              <div className="space-y-0.5">
                                {r.ownerNames.map((own, i) => (
                                  <div key={i}>{own}</div>
                                ))}
                              </div>
                            ) : (
                              r.ownerName
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono">{r.ownerDoc}</td>
                          <td className="px-3 py-2 text-right font-mono text-red-700">
                            {formatCOP(r.overdueBalance)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold">
                            {formatCOP(r.totalBalance)}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                r.isClear
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {r.statusLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {r.isClear ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => handlePrintPazYSalvoCertificate(r)}
                              >
                                <Printer className="w-3.5 h-3.5 mr-1" /> Imprimir
                              </Button>
                            ) : (
                              <span className="text-[11px] text-gray-400">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : activeReport === 'treasury_notes' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Número</th>
                    <th className="px-3 py-2.5">Tipo</th>
                    <th className="px-3 py-2.5">Fecha</th>
                    <th className="px-3 py-2.5">Período</th>
                    <th className="px-3 py-2.5">Inmueble</th>
                    {includeNames && <th className="px-3 py-2.5">Nombre</th>}
                    <th className="px-3 py-2.5 text-right">Valor</th>
                    <th className="px-3 py-2.5">Estado</th>
                    <th className="px-3 py-2.5">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {treasuryNotesRows.length === 0 ? (
                    <tr>
                      <td colSpan={includeNames ? 9 : 8} className="px-4 py-8 text-center text-gray-500">
                        No hay notas de tesorería con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    treasuryNotesRows.map(r => (
                      <tr key={r.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono font-semibold text-blue-700">
                          {r.noteNumber}
                        </td>
                        <td className="px-3 py-2 font-mono font-bold">{r.noteType}</td>
                        <td className="px-3 py-2 font-mono">{r.date}</td>
                        <td className="px-3 py-2 font-mono">{r.period}</td>
                        <td className="px-3 py-2 font-mono">{r.unitLabel}</td>
                        {includeNames && <td className="px-3 py-2">{r.ownerName}</td>}
                        <td className="px-3 py-2 text-right font-mono font-bold">
                          {formatCOP(r.totalAmount)}
                        </td>
                        <td className="px-3 py-2 uppercase text-[11px]">{r.status}</td>
                        <td className="px-3 py-2">{r.description || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Inmueble</th>
                    <th className="px-3 py-2.5">Propietario(s)</th>
                    {showDelinquencyContact && (
                      <>
                        <th className="px-3 py-2.5">Teléfono</th>
                        <th className="px-3 py-2.5">Correo</th>
                      </>
                    )}
                    {includeCompliantOrFinishedPlans && (
                      <th className="px-3 py-2.5">Acuerdo de Pago</th>
                    )}
                    <th className="px-3 py-2.5 text-right">Días Mora Máx.</th>
                    <th className="px-3 py-2.5 text-right">Saldo Vencido</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {delinquencyRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={
                          3 +
                          (showDelinquencyContact ? 2 : 0) +
                          (includeCompliantOrFinishedPlans ? 1 : 0)
                        }
                        className="px-4 py-8 text-center text-gray-500"
                      >
                        No hay inmuebles en mora con los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    delinquencyRows.map(r => (
                      <tr key={r.unitId} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono font-medium">{r.unitLabel}</td>
                        <td className="px-3 py-2 text-gray-800">
                          {r.ownerNames.length > 1 ? (
                            <div className="space-y-0.5">
                              {r.ownerNames.map((own, i) => (
                                <div key={i}>{own}</div>
                              ))}
                            </div>
                          ) : (
                            r.ownerName
                          )}
                        </td>
                        {showDelinquencyContact && (
                          <>
                            <td className="px-3 py-2 font-mono">{r.ownerPhone}</td>
                            <td className="px-3 py-2">{r.ownerEmail}</td>
                          </>
                        )}
                        {includeCompliantOrFinishedPlans && (
                          <td className="px-3 py-2">
                            {r.paymentPlanLabel ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-100 text-blue-800">
                                {r.paymentPlanLabel}
                              </span>
                            ) : (
                              <span className="text-gray-400">—</span>
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2 text-right font-mono text-amber-700">
                          {r.maxDaysPastDue}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-red-700">
                          {formatCOP(r.overdueBalance)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}