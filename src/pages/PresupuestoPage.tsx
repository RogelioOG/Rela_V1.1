import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Printer, FileSpreadsheet, Trash2, Save, Table2 } from 'lucide-react';
import { supabase, Account } from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { NoOrgSelected } from '@/components/shared';

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const BUDGETED_TYPES = ['ingreso', 'gasto', 'costo', 'costo_ventas'];

interface BudgetRow {
  id: string;
  budget_id: string;
  account_id: string;
  month: number;
  amount: number;
}

interface Budget {
  id: string;
  organization_id: string;
  year: number;
  name: string;
}

interface AccountOption { id: string; code: string; name: string; type: string; }

interface CompareRow {
  account: AccountOption;
  monthlyBudget: number[];
  monthlyActual: number[];
  annualBudget: number;
  annualActual: number;
}

function downloadCSV(filename: string, rows: (string | number)[][]) {
  const csv = rows.map(r =>
    r.map(c => {
      const s = String(c ?? '');
      return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(';')
  ).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function PresupuestoPage() {
  const { activeOrg } = useOrg();
  const currentYear = new Date().getFullYear();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [budgetId, setBudgetId] = useState('');
  const [budgetLines, setBudgetLines] = useState<BudgetRow[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);

  // Actuals keyed by `${account_id}|${month}` (journal dates)
  const [actuals, setActuals] = useState<Record<string, { debit: number; credit: number }>>({});

  const [showNewBudget, setShowNewBudget] = useState(false);
  const [newYear, setNewYear] = useState(String(currentYear));
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [cellErrors, setCellErrors] = useState<Record<string, string>>({});

  const [viewMode, setViewMode] = useState<'presupuesto' | 'comparativo'>('presupuesto');

  const load = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setError('');

    const [budgetsRes, accountsRes] = await Promise.all([
      supabase
        .from('budgets')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('year', { ascending: false }),
      supabase
        .from('accounts')
        .select('id, code, name, type')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('code', { ascending: true }),
    ]);

    if (budgetsRes.error || accountsRes.error) {
      setError('No se pudieron cargar los presupuestos.');
      setLoading(false);
      return;
    }

    const bs = (budgetsRes.data || []) as Budget[];
    setBudgets(bs);
    setAccounts((accountsRes.data || []) as AccountOption[]);

    if (bs.length > 0) {
      setBudgetId(prev => (bs.some(b => b.id === prev) ? prev : bs[0].id));
    } else {
      setBudgetId('');
      setBudgetLines([]);
      setLoading(false);
      return;
    }

    setLoading(false);
  }, [activeOrg]);

  useEffect(() => { load(); }, [load]);

  const loadLines = useCallback(async () => {
    if (!activeOrg || !budgetId) return;
    setLoading(true);
    const res = await supabase
      .from('budget_lines')
      .select('id, budget_id, account_id, month, amount')
      .eq('organization_id', activeOrg.id)
      .eq('budget_id', budgetId);
    if (res.error) setError('No se pudieron cargar las líneas del presupuesto.');
    else setBudgetLines((res.data || []) as BudgetRow[]);
    setLoading(false);
  }, [activeOrg, budgetId]);

  useEffect(() => { loadLines(); }, [loadLines]);

  // Load actuals: all journal lines of the org with their entry dates
  const loadActuals = useCallback(async () => {
    if (!activeOrg) return;
    const res = await supabase
      .from('journal_entries')
      .select('date, journal_lines(account_id, debit, credit)')
      .eq('organization_id', activeOrg.id);
    if (res.error) return;
    const map: Record<string, { debit: number; credit: number }> = {};
    for (const je of (res.data || []) as any[]) {
      const month = Number(je.date.slice(5, 7));
      for (const jl of (je.journal_lines || []) as any[]) {
        const key = `${jl.account_id}|${month}`;
        const cur = map[key] || { debit: 0, credit: 0 };
        cur.debit += Number(jl.debit || 0);
        cur.credit += Number(jl.credit || 0);
        map[key] = cur;
      }
    }
    setActuals(map);
  }, [activeOrg]);

  useEffect(() => { loadActuals(); }, [loadActuals]);

  const budget = budgets.find(b => b.id === budgetId) || null;
  const budgetedAccounts = useMemo(
    () => accounts.filter(a => BUDGETED_TYPES.includes(a.type)),
    [accounts]
  );

  // Cell editing grid: accountId -> month(1..12) -> amount string
  const [grid, setGrid] = useState<Record<string, string[]>>({});
  const [gridDirty, setGridDirty] = useState(false);

  useEffect(() => {
    const g: Record<string, string[]> = {};
    for (const acc of budgetedAccounts) {
      const row = Array(12).fill('');
      for (const line of budgetLines.filter(l => l.account_id === acc.id)) {
        row[line.month - 1] = line.amount ? String(line.amount) : '';
      }
      g[acc.id] = row;
    }
    setGrid(g);
    setGridDirty(false);
  }, [budgetLines, budgetedAccounts]);

  function setCell(accountId: string, monthIdx: number, value: string) {
    setGrid(prev => {
      const row = [...(prev[accountId] || Array(12).fill(''))];
      row[monthIdx] = value;
      return { ...prev, [accountId]: row };
    });
    setGridDirty(true);
  }

  async function handleSaveGrid() {
    if (!activeOrg || !budget) return;
    setSaving(true);
    setCellErrors({});

    const toUpsert: { budget_id: string; organization_id: string; account_id: string; month: number; amount: number }[] = [];
    const toDelete: string[] = [];

    for (const line of budgetLines) {
      const row = grid[line.account_id];
      const val = row ? Number(row[line.month - 1] || 0) : 0;
      if (val <= 0) toDelete.push(line.id);
    }
    for (const acc of budgetedAccounts) {
      const row = grid[acc.id] || [];
      for (let m = 1; m <= 12; m++) {
        const val = Number(row[m - 1] || 0);
        const existing = budgetLines.find(l => l.account_id === acc.id && l.month === m);
        if (val > 0 && (!existing || existing.amount !== val)) {
          toUpsert.push({
            budget_id: budget.id,
            organization_id: activeOrg.id,
            account_id: acc.id,
            month: m,
            amount: val,
          });
        }
      }
    }

    if (toDelete.length > 0) {
      const { error: delError } = await supabase.from('budget_lines').delete().in('id', toDelete);
      if (delError) { setError(delError.message); setSaving(false); return; }
    }
    if (toUpsert.length > 0) {
      const { error: upError } = await supabase.from('budget_lines').upsert(toUpsert, {
        onConflict: 'budget_id,account_id,month',
      });
      if (upError) { setError(upError.message); setSaving(false); return; }
    }

    setGridDirty(false);
    setSaving(false);
    await loadLines();
  }

  async function handleCreateBudget() {
    if (!activeOrg) return;
    setError('');
    const year = Number(newYear);
    if (!(year >= 2000 && year <= 2100)) { setError('Ingrese un año válido.'); return; }
    if (budgets.some(b => b.year === year)) { setError(`Ya existe un presupuesto para el año ${year}.`); return; }

    setSaving(true);
    const { data, error: insError } = await supabase
      .from('budgets')
      .insert({
        organization_id: activeOrg.id,
        year,
        name: newName.trim() || `Presupuesto ${year}`,
      })
      .select('id')
      .maybeSingle();
    setSaving(false);
    if (insError) { setError(insError.message); return; }
    setShowNewBudget(false);
    setNewYear(String(currentYear));
    setNewName('');
    await load();
    if (data) setBudgetId(data.id);
  }

  async function handleDeleteBudget() {
    if (!budget) return;
    if (!window.confirm(`¿Eliminar el presupuesto ${budget.name} y todas sus líneas mensuales?`)) return;
    setSaving(true);
    const { error: delError } = await supabase.from('budgets').delete().eq('id', budget.id);
    setSaving(false);
    if (delError) { setError(delError.message); return; }
    setBudgetId('');
    await load();
  }

  // Comparison: budget vs actual, monthly + YTD
  const compareRows: CompareRow[] = useMemo(() => {
    const rows: CompareRow[] = [];
    for (const acc of budgetedAccounts) {
      const monthlyBudget = Array(12).fill(0);
      const gridRow = grid[acc.id] || [];
      for (let m = 1; m <= 12; m++) {
        const gVal = Number(gridRow[m - 1] || 0);
        if (gVal > 0) { monthlyBudget[m - 1] = gVal; continue; }
        const line = budgetLines.find(l => l.account_id === acc.id && l.month === m);
        if (line) monthlyBudget[m - 1] = Number(line.amount || 0);
      }
      const monthlyActual = Array(12).fill(0);
      for (let m = 1; m <= 12; m++) {
        const t = actuals[`${acc.id}|${m}`];
        if (!t) continue;
        const raw = acc.type === 'ingreso' ? t.credit - t.debit : t.debit - t.credit;
        monthlyActual[m - 1] = Math.max(0, raw);
      }
      const annualBudget = monthlyBudget.reduce((s, v) => s + v, 0);
      const annualActual = monthlyActual.reduce((s, v) => s + v, 0);
      if (annualBudget === 0 && annualActual === 0) continue;
      rows.push({ account: acc, monthlyBudget, monthlyActual, annualBudget, annualActual });
    }
    return rows;
  }, [budgetedAccounts, grid, budgetLines, actuals]);

  const totals = useMemo(() => {
    const monthlyBudget = Array(12).fill(0);
    const monthlyActual = Array(12).fill(0);
    for (const r of compareRows) {
      for (let i = 0; i < 12; i++) {
        monthlyBudget[i] += r.monthlyBudget[i];
        monthlyActual[i] += r.monthlyActual[i];
      }
    }
    const annualBudget = monthlyBudget.reduce((s, v) => s + v, 0);
    const annualActual = monthlyActual.reduce((s, v) => s + v, 0);
    return { monthlyBudget, monthlyActual, annualBudget, annualActual };
  }, [compareRows]);

  const currentMonthIdx = new Date().getFullYear() === Number(budget?.year) ? new Date().getMonth() : 11;
  const ytdBudget = totals.monthlyBudget.slice(0, currentMonthIdx + 1).reduce((s, v) => s + v, 0);
  const ytdActual = totals.monthlyActual.slice(0, currentMonthIdx + 1).reduce((s, v) => s + v, 0);

  function variance(actual: number, bud: number): { amount: number; pct: number | null; favorable: boolean } {
    const amount = actual - bud;
    const pct = bud > 0 ? (amount / bud) * 100 : null;
    const favorable = amount <= 0.005; // under budget
    return { amount, pct, favorable };
  }

  function fmtPct(p: number | null): string {
    if (p === null) return '—';
    return `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;
  }

  function exportComparativoCSV() {
    const header = ['Código', 'Cuenta', 'Tipo', ...MONTH_LABELS.map(m => `Presupuesto ${m}`), ...MONTH_LABELS.map(m => `Ejecutado ${m}`), 'Presupuesto Anual', 'Ejecutado Anual', 'Variación $', 'Variación %'];
    const rows: (string | number)[][] = [header];
    for (const r of compareRows) {
      const v = variance(r.annualActual, r.annualBudget);
      rows.push([
        r.account.code, r.account.name, r.account.type,
        ...r.monthlyBudget, ...r.monthlyActual,
        r.annualBudget, r.annualActual, v.amount.toFixed(2), v.pct === null ? '' : v.pct.toFixed(1),
      ]);
    }
    const tv = variance(totals.annualActual, totals.annualBudget);
    rows.push(['', 'TOTAL', '', ...totals.monthlyBudget, ...totals.monthlyActual, totals.annualBudget, totals.annualActual, tv.amount.toFixed(2), tv.pct === null ? '' : tv.pct.toFixed(1)]);
    downloadCSV(`presupuesto-comparativo-${budget?.year || 'x'}.csv`, rows);
  }

  if (!activeOrg) return <NoOrgSelected />;

  const th = 'px-3 py-2 text-xs font-semibold text-gray-600 uppercase';
  const cellInput = 'w-full px-1.5 py-1 text-right text-xs border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-500';

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 print:hidden">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Presupuesto</h1>
          <p className="text-gray-500 mt-1">Presupuesto anual y mensual por cuentas de ingresos y gastos, con comparativo presupuesto vs. ejecutado</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowNewBudget(true)}><Plus className="w-4 h-4" /> Nuevo Presupuesto</Button>
        </div>
      </div>

      {error && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm print:hidden">{error}</div>}

      {loading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="w-6 h-6 animate-spin text-blue-600" /></div>
      ) : budgets.length === 0 ? (
        <Card><div className="p-12 text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gray-100 mb-4"><Table2 className="w-8 h-8 text-gray-400" /></div>
          <p className="text-gray-500">No hay presupuestos creados. Cree uno para empezar.</p>
        </div></Card>
      ) : (
        <>
          <Card className="p-4 mb-4 print:hidden">
            <div className="flex flex-wrap items-end gap-4">
              <div className="min-w-[240px]">
                <label className="block text-sm font-medium text-gray-700 mb-1">Presupuesto</label>
                <Select value={budgetId} onChange={e => setBudgetId(e.target.value)}>
                  {budgets.map(b => <option key={b.id} value={b.id}>{b.name} ({b.year})</option>)}
                </Select>
              </div>
              <div className="flex rounded-lg bg-gray-100 p-1">
                <button
                  onClick={() => setViewMode('presupuesto')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium ${viewMode === 'presupuesto' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600'}`}
                >
                  Presupuesto
                </button>
                <button
                  onClick={() => setViewMode('comparativo')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium ${viewMode === 'comparativo' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600'}`}
                >
                  Presupuesto vs. Ejecutado
                </button>
              </div>
              {viewMode === 'comparativo' && (
                <div className="flex gap-2 ml-auto">
                  <Button variant="outline" onClick={exportComparativoCSV}><FileSpreadsheet className="w-4 h-4" /> CSV</Button>
                  <Button variant="outline" onClick={() => window.print()}><Printer className="w-4 h-4" /> Imprimir</Button>
                </div>
              )}
            </div>
          </Card>

          <div className="hidden print:block mb-6">
            <h1 className="text-2xl font-bold">Rela ERP — Presupuesto {budget?.year}</h1>
            <p className="text-sm text-gray-600">{activeOrg.name} · {viewMode === 'comparativo' ? 'Presupuesto vs. Ejecutado' : 'Presupuesto'}</p>
          </div>

          {viewMode === 'presupuesto' && (
            <Card>
              <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between print:hidden">
                <h3 className="font-medium text-gray-900">Presupuesto mensual {budget?.year}</h3>
                <div className="flex gap-2">
                  {gridDirty && <span className="text-xs text-yellow-700 self-center">Cambios sin guardar</span>}
                  <Button onClick={handleSaveGrid} disabled={saving || !gridDirty}>
                    {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4" />} Guardar
                  </Button>
                  <Button variant="outline" onClick={handleDeleteBudget}><Trash2 className="w-4 h-4" /> Eliminar</Button>
                </div>
              </div>
              <div className="overflow-x-auto p-2">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className={`${th} text-left sticky left-0 bg-gray-50 min-w-[200px]`}>Cuenta</th>
                      {MONTH_LABELS.map(m => <th key={m} className={`${th} text-right min-w-[70px]`}>{m}</th>)}
                      <th className={`${th} text-right`}>Total Año</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {budgetedAccounts.map(acc => {
                      const row = grid[acc.id] || Array(12).fill('');
                      const annual = row.reduce((s, v) => s + Number(v || 0), 0);
                      return (
                        <tr key={acc.id} className="hover:bg-gray-50">
                          <td className="px-3 py-1.5 sticky left-0 bg-white text-xs text-gray-700">
                            <span className="font-mono text-gray-500 mr-1">{acc.code}</span>
                            {acc.name}
                          </td>
                          {row.map((val, i) => (
                            <td key={i} className="p-0">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={val}
                                onChange={e => setCell(acc.id, i, e.target.value)}
                                className={`${cellInput} border-transparent bg-transparent hover:bg-gray-50 focus:bg-white focus:border-blue-400`}
                              />
                            </td>
                          ))}
                          <td className="px-3 py-1.5 text-right text-xs font-medium text-gray-900">{formatCOP(annual)}</td>
                        </tr>
                      );
                    })}
                    <tr className="bg-gray-50 font-semibold">
                      <td className="px-3 py-2 sticky left-0 bg-gray-50 text-sm">TOTAL MENSUAL</td>
                      {MONTH_LABELS.map((m, i) => (
                        <td key={m} className="px-3 py-2 text-right text-xs">
                          {formatCOP(budgetedAccounts.reduce((s, acc) => s + Number((grid[acc.id] || [])[i] || 0), 0))}
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right text-xs">
                        {formatCOP(budgetedAccounts.reduce((s, acc) => s + (grid[acc.id] || []).reduce((rs, v) => rs + Number(v || 0), 0), 0))}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-3 bg-blue-50 border-t border-blue-100 text-xs text-blue-600 print:hidden">
                Ingrese el valor presupuestado de cada cuenta por mes. La suma de los 12 meses es el presupuesto anual de la cuenta.
              </div>
            </Card>
          )}

          {viewMode === 'comparativo' && (
            <Card>
              <div className="px-4 py-3 border-b border-gray-100">
                <h3 className="font-medium text-gray-900">Comparativo Presupuesto vs. Ejecutado — {budget?.year}</h3>
                <p className="text-sm text-gray-500">YTD a {MONTH_LABELS[currentMonthIdx]} · Variación positiva = sobreejecución del gasto o subejecución del ingreso</p>
              </div>
              <div className="overflow-x-auto p-2">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className={`${th} text-left sticky left-0 bg-gray-50 min-w-[180px]`}>Cuenta</th>
                      <th className={`${th} text-right`}>Presupuesto YTD</th>
                      <th className={`${th} text-right`}>Ejecutado YTD</th>
                      <th className={`${th} text-right`}>Var. $</th>
                      <th className={`${th} text-right`}>Var. %</th>
                      <th className={`${th} text-right`}>Presupuesto Anual</th>
                      <th className={`${th} text-right`}>Ejecutado Anual</th>
                      <th className={`${th} text-right`}>Var. $ Anual</th>
                      <th className={`${th} text-right`}>Var. % Anual</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {compareRows.length === 0 ? (
                      <tr><td colSpan={9} className="px-4 py-8 text-center text-gray-500">Sin datos de presupuesto o ejecución para este año.</td></tr>
                    ) : compareRows.map(r => {
                      const ytdB = r.monthlyBudget.slice(0, currentMonthIdx + 1).reduce((s, v) => s + v, 0);
                      const ytdA = r.monthlyActual.slice(0, currentMonthIdx + 1).reduce((s, v) => s + v, 0);
                      const vY = variance(ytdA, ytdB);
                      const vAn = variance(r.annualActual, r.annualBudget);
                      return (
                        <tr key={r.account.id} className="hover:bg-gray-50">
                          <td className="px-3 py-2 sticky left-0 bg-white text-xs text-gray-700">
                            <span className="font-mono text-gray-500 mr-1">{r.account.code}</span>
                            {r.account.name}
                          </td>
                          <td className="px-3 py-2 text-right text-xs">{formatCOP(ytdB)}</td>
                          <td className="px-3 py-2 text-right text-xs">{formatCOP(ytdA)}</td>
                          <td className={`px-3 py-2 text-right text-xs font-medium ${vY.favorable ? 'text-green-700' : 'text-red-700'}`}>{formatCOP(vY.amount)}</td>
                          <td className={`px-3 py-2 text-right text-xs font-medium ${vY.favorable ? 'text-green-700' : 'text-red-700'}`}>{fmtPct(vY.pct)}</td>
                          <td className="px-3 py-2 text-right text-xs">{formatCOP(r.annualBudget)}</td>
                          <td className="px-3 py-2 text-right text-xs">{formatCOP(r.annualActual)}</td>
                          <td className={`px-3 py-2 text-right text-xs font-medium ${vAn.favorable ? 'text-green-700' : 'text-red-700'}`}>{formatCOP(vAn.amount)}</td>
                          <td className={`px-3 py-2 text-right text-xs font-medium ${vAn.favorable ? 'text-green-700' : 'text-red-700'}`}>{fmtPct(vAn.pct)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-gray-50 font-semibold border-t-2 border-gray-200">
                      <td className="px-3 py-2 sticky left-0 bg-gray-50 text-sm">TOTAL</td>
                      <td className="px-3 py-2 text-right text-xs">{formatCOP(ytdBudget)}</td>
                      <td className="px-3 py-2 text-right text-xs">{formatCOP(ytdActual)}</td>
                      {(() => { const v = variance(ytdActual, ytdBudget); return (
                        <td className={`px-3 py-2 text-right text-xs ${v.favorable ? 'text-green-700' : 'text-red-700'}`}>{formatCOP(v.amount)}</td>
                      ); })()}
                      {(() => { const v = variance(ytdActual, ytdBudget); return (
                        <td className={`px-3 py-2 text-right text-xs ${v.favorable ? 'text-green-700' : 'text-red-700'}`}>{fmtPct(v.pct)}</td>
                      ); })()}
                      <td className="px-3 py-2 text-right text-xs">{formatCOP(totals.annualBudget)}</td>
                      <td className="px-3 py-2 text-right text-xs">{formatCOP(totals.annualActual)}</td>
                      {(() => { const v = variance(totals.annualActual, totals.annualBudget); return (
                        <td className={`px-3 py-2 text-right text-xs ${v.favorable ? 'text-green-700' : 'text-red-700'}`}>{formatCOP(v.amount)}</td>
                      ); })()}
                      {(() => { const v = variance(totals.annualActual, totals.annualBudget); return (
                        <td className={`px-3 py-2 text-right text-xs ${v.favorable ? 'text-green-700' : 'text-red-700'}`}>{fmtPct(v.pct)}</td>
                      ); })()}
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="px-4 py-3 border-t border-gray-100 print:hidden">
                <h4 className="text-sm font-medium text-gray-700 mb-2">Detalle mensual</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-gray-50">
                        <th className={`${th} text-left`}>Cuenta</th>
                        {MONTH_LABELS.map(m => <th key={m} className={`${th} text-right`} colSpan={2}>{m}</th>)}
                      </tr>
                      <tr>
                        <th className="px-3 py-1"></th>
                        {MONTH_LABELS.map(m => (<><th key={`${m}p`} className="px-1 py-1 text-[10px] text-gray-400">Pres</th><th key={`${m}e`} className="px-1 py-1 text-[10px] text-gray-400">Ejec</th></>))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {compareRows.map(r => (
                        <tr key={r.account.id} className="hover:bg-gray-50">
                          <td className="px-3 py-1 text-gray-700">{r.account.code} — {r.account.name}</td>
                          {r.monthlyBudget.map((b, i) => (
                            <td key={i} colSpan={2} className="px-1 py-1 text-right">
                              <span className="text-gray-500">{b > 0 ? formatCOP(b) : '—'}</span>
                              {' / '}
                              <span className={r.monthlyActual[i] > b ? 'text-red-700 font-medium' : 'text-green-700'}>{r.monthlyActual[i] > 0 ? formatCOP(r.monthlyActual[i]) : '—'}</span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="px-4 py-3 bg-blue-50 border-t border-blue-100 text-xs text-blue-600 print:hidden">
                El ejecutado se calcula desde los asientos contables por mes natural de la fecha del asiento. Ingresos: créditos − débitos. Gastos y costos: débitos − créditos.
              </div>
            </Card>
          )}
        </>
      )}

      {showNewBudget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40 print:hidden" onClick={() => setShowNewBudget(false)}>
          <div className="bg-white rounded-xl p-6 max-w-md w-full mx-4 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-gray-900 mb-4">Nuevo presupuesto</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Año *</label>
                <Input type="number" min="2000" max="2100" value={newYear} onChange={e => setNewYear(e.target.value)} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nombre</label>
                <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder={`Presupuesto ${newYear}`} />
              </div>
              {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setShowNewBudget(false)}>Cancelar</Button>
                <Button onClick={handleCreateBudget} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null} Crear
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
