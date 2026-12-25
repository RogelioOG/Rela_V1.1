import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Plus, Upload } from 'lucide-react';
import { supabase, BankStatementLine, Account } from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { NoOrgSelected } from '@/components/shared';

interface AccountOption { id: string; code: string; name: string; }
interface JournalBookLine {
  id: string;
  journal_entry_id: string;
  debit: number;
  credit: number;
  journal_entries?: { date: string; description: string };
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function BankReconciliation() {
  const { activeOrg } = useOrg();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [bankAccounts, setBankAccounts] = useState<AccountOption[]>([]);
  const [selectedBank, setSelectedBank] = useState('');
  const [month, setMonth] = useState(currentMonth());
  const [lines, setLines] = useState<BankStatementLine[]>([]);
  const [bookLines, setBookLines] = useState<JournalBookLine[]>([]);
  const [matching, setMatching] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [showAdd, setShowAdd] = useState(false);
  const [stDate, setStDate] = useState('');
  const [stDesc, setStDesc] = useState('');
  const [stRef, setStRef] = useState('');
  const [stAmount, setStAmount] = useState('');
  const [formError, setFormError] = useState('');

  const loadAccounts = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    const { data, error: err } = await supabase
      .from('accounts')
      .select('id, code, name, type')
      .eq('organization_id', activeOrg.id)
      .eq('is_active', true)
      .order('code', { ascending: true });
    if (err) {
      setError('No se pudieron cargar las cuentas bancarias.');
      setLoading(false);
      return;
    }
    const accs = (data || []) as (AccountOption & { type: string })[];
    const banks = accs.filter(a => /1110|banco/i.test(`${a.code} ${a.name}`));
    setBankAccounts(banks);
    if (banks.length > 0) setSelectedBank(prev => prev || banks[0].id);
    setLoading(false);
  }, [activeOrg]);

  const loadLines = useCallback(async () => {
    if (!activeOrg || !selectedBank || !month) return;
    setLoading(true);
    setError('');

    const [stRes, bookRes] = await Promise.all([
      supabase
        .from('bank_statement_lines')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .eq('bank_account_id', selectedBank)
        .eq('statement_month', month)
        .order('statement_date', { ascending: true }),
      supabase
        .from('journal_lines')
        .select('id, journal_entry_id, debit, credit, journal_entries!inner(date, description, organization_id)')
        .match({ 'journal_entries.organization_id': activeOrg.id })
        .eq('account_id', selectedBank)
        .gte('journal_entries.date', `${month}-01`)
        .lte('journal_entries.date', `${month}-31`)
        .limit(200),
    ]);

    if (stRes.error || bookRes.error) {
      setError('No se pudo cargar la conciliación.');
      setLoading(false);
      return;
    }

    setLines((stRes.data || []) as BankStatementLine[]);
    setBookLines((bookRes.data || []) as unknown as JournalBookLine[]);
    setLoading(false);
  }, [activeOrg, selectedBank, month]);

  useEffect(() => { loadAccounts(); }, [loadAccounts]);
  useEffect(() => { loadLines(); }, [loadLines]);

  const summary = useMemo(() => {
    const matched = lines.filter(l => l.matched_journal_line_id);
    const unmatched = lines.filter(l => !l.matched_journal_line_id);
    const bookTotal = bookLines.reduce((s, l) => s + Number(l.debit || 0) - Number(l.credit || 0), 0);
    const statementTotal = lines.reduce((s, l) => s + Number(l.amount || 0), 0);
    return { matched, unmatched, bookTotal, statementTotal };
  }, [lines, bookLines]);

  const matchedLineIds = useMemo(
    () => new Set(lines.map(l => l.matched_journal_line_id).filter(Boolean) as string[]),
    [lines]
  );

  async function handleToggleMatch(line: BankStatementLine, journalLineId: string | null) {
    if (!activeOrg) return;
    setMatching(line.id);
    setError('');
    const { data, error: rpcError } = await supabase.rpc('toggle_bank_line_match', {
      p_organization_id: activeOrg.id,
      p_line_id: line.id,
      p_journal_line_id: journalLineId,
    });
    if (rpcError) {
      setError(rpcError.message);
    } else if (data === true) {
      setBookLines(prev => prev.filter(l => l.id !== journalLineId));
    }
    setMatching(null);
    await loadLines();
  }

  async function handleAddLine() {
    if (!activeOrg || !selectedBank) return;
    setFormError('');
    const amt = Number(stAmount || 0);
    if (!stDate) { setFormError('Ingrese la fecha del movimiento.'); return; }
    if (!stDesc.trim()) { setFormError('Ingrese la descripción del movimiento.'); return; }
    if (!amt) { setFormError('Ingrese un valor distinto de cero (positivo = abono, negativo = cargo).'); return; }

    setSaving(true);
    const { error: insError } = await supabase.from('bank_statement_lines').insert({
      organization_id: activeOrg.id,
      bank_account_id: selectedBank,
      statement_month: month,
      statement_date: stDate,
      description: stDesc.trim(),
      reference: stRef.trim() || null,
      amount: amt,
    });
    setSaving(false);
    if (insError) { setFormError(insError.message); return; }
    setShowAdd(false);
    setStDate(''); setStDesc(''); setStRef(''); setStAmount('');
    await loadLines();
  }

  if (!activeOrg) return <NoOrgSelected />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Conciliación Bancaria</h2>
          <p className="text-sm text-gray-500">Compare el extracto bancario con los movimientos del libro por cuenta y mes</p>
        </div>
        <Button onClick={() => { setFormError(''); setShowAdd(true); }}>
          <Plus className="w-4 h-4 mr-2" /> Línea de extracto
        </Button>
      </div>

      <Card className="p-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta bancaria</label>
            <Select value={selectedBank} onChange={e => setSelectedBank(e.target.value)}>
              {bankAccounts.length === 0 && <option value="">No hay cuentas bancarias</option>}
              {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </Select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Mes del extracto</label>
            <Input type="month" value={month} onChange={e => setMonth(e.target.value)} />
          </div>
        </div>
      </Card>

      {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="text-xs text-gray-500">Saldo libro</div>
          <div className="text-lg font-bold text-gray-900">{formatCOP(summary.bookTotal)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-gray-500">Saldo extracto</div>
          <div className="text-lg font-bold text-gray-900">{formatCOP(summary.statementTotal)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-gray-500">Conciliadas</div>
          <div className="text-lg font-bold text-green-700">{summary.matched.length}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-gray-500">Sin conciliar</div>
          <div className="text-lg font-bold text-yellow-700">{summary.unmatched.length}</div>
        </Card>
      </div>

      <Card>
        {loading ? (
          <div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div>
        ) : lines.length === 0 ? (
          <div className="p-8 text-center text-gray-500">
            No hay líneas de extracto para este mes. Agregue los movimientos del extracto bancario para conciliar.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                  <th className="px-4 py-3 font-medium">Descripción</th>
                  <th className="px-4 py-3 font-medium">Referencia</th>
                  <th className="px-4 py-3 font-medium text-right">Valor</th>
                  <th className="px-4 py-3 font-medium">Estado</th>
                  <th className="px-4 py-3 font-medium">Línea de libro</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {lines.map(l => {
                  const book = bookLines.find(b => b.id === l.matched_journal_line_id);
                  return (
                    <tr key={l.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3">{l.statement_date}</td>
                      <td className="px-4 py-3">{l.description}</td>
                      <td className="px-4 py-3 text-gray-500">{l.reference || '—'}</td>
                      <td className={`px-4 py-3 text-right font-medium ${Number(l.amount) >= 0 ? 'text-green-700' : 'text-red-700'}`}>
                        {formatCOP(Number(l.amount))}
                      </td>
                      <td className="px-4 py-3">
                        {l.matched_journal_line_id
                          ? <Badge variant="green"><CheckCircle2 className="w-3 h-3 mr-1 inline" />Conciliada</Badge>
                          : <Badge variant="yellow">Pendiente</Badge>}
                      </td>
                      <td className="px-4 py-3">
                        {book ? (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-600">{book.journal_entries?.description?.slice(0, 40) || '—'}</span>
                            <button
                              className="text-red-600 hover:text-red-800 text-xs"
                              disabled={matching === l.id}
                              onClick={() => handleToggleMatch(l, l.matched_journal_line_id)}
                            >
                              Quitar
                            </button>
                          </div>
                        ) : (
                          <Select
                            value=""
                            disabled={matching === l.id}
                            onChange={e => e.target.value && handleToggleMatch(l, e.target.value)}
                            className="max-w-[240px]"
                          >
                            <option value="">Conciliar con…</option>
                            {bookLines
                              .filter(b => !matchedLineIds.has(b.id))
                              .map(b => {
                                const net = Number(b.debit || 0) - Number(b.credit || 0);
                                return (
                                  <option key={b.id} value={b.id}>
                                    {b.journal_entries?.date} · {net >= 0 ? '+' : ''}{formatCOP(net)} · {b.journal_entries?.description?.slice(0, 30) || ''}
                                  </option>
                                );
                              })}
                          </Select>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {showAdd && (
        <Card className="p-4">
          <h3 className="font-medium text-gray-900 mb-4">Nueva línea de extracto</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Fecha *</label>
              <Input type="date" value={stDate} onChange={e => setStDate(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valor * (abono +, cargo −)</label>
              <Input type="number" step="0.01" value={stAmount} onChange={e => setStAmount(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Descripción *</label>
              <Input value={stDesc} onChange={e => setStDesc(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Referencia</label>
              <Input value={stRef} onChange={e => setStRef(e.target.value)} />
            </div>
          </div>
          {formError && <div className="mt-3 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{formError}</div>}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancelar</Button>
            <Button onClick={handleAddLine} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}
              Agregar línea
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
