import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { supabase, MemoEntry } from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { NoOrgSelected } from '@/components/shared';

interface AccountOption { id: string; code: string; name: string; }

function todayISO(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

export function MemoEntries() {
  const { activeOrg } = useOrg();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [entries, setEntries] = useState<MemoEntry[]>([]);
  const [deudoraAccounts, setDeudoraAccounts] = useState<AccountOption[]>([]);
  const [acreedoraAccounts, setAcreedoraAccounts] = useState<AccountOption[]>([]);

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [entryDate, setEntryDate] = useState(todayISO());
  const [description, setDescription] = useState('');
  const [debitAcc, setDebitAcc] = useState('');
  const [creditAcc, setCreditAcc] = useState('');
  const [amount, setAmount] = useState('');
  const [groupCode, setGroupCode] = useState('');

  const load = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setError('');

    const [entriesRes, accountsRes] = await Promise.all([
      supabase
        .from('memo_entries')
        .select('*, debit_account:accounts!memo_entries_debit_account_id_fkey(code, name), credit_account:accounts!memo_entries_credit_account_id_fkey(code, name)')
        .eq('organization_id', activeOrg.id)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('accounts')
        .select('id, code, name, type')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('code', { ascending: true }),
    ]);

    if (entriesRes.error || accountsRes.error) {
      setError('No se pudieron cargar las cuentas de orden.');
      setLoading(false);
      return;
    }

    const accs = (accountsRes.data || []) as (AccountOption & { type: string })[];
    setDeudoraAccounts(accs.filter(a => a.type === 'orden_deudora'));
    setAcreedoraAccounts(accs.filter(a => a.type === 'orden_acreedora'));
    setEntries((entriesRes.data || []) as unknown as MemoEntry[]);
    setLoading(false);
  }, [activeOrg]);

  useEffect(() => { load(); }, [load]);

  const totalDeudora = useMemo(
    () => entries.reduce((s, e) => s + Number(e.amount || 0), 0),
    [entries]
  );

  async function handleSubmit() {
    if (!activeOrg) return;
    setFormError('');
    if (!description.trim()) { setFormError('Ingrese la descripción de la nota de orden.'); return; }
    if (!debitAcc || !creditAcc) { setFormError('Seleccione las cuentas de orden débito (clase 8) y crédito (clase 9).'); return; }
    if (!(Number(amount || 0) > 0)) { setFormError('Ingrese un valor mayor a cero.'); return; }

    setSaving(true);
    const { error: insError } = await supabase.from('memo_entries').insert({
      organization_id: activeOrg.id,
      entry_date: entryDate,
      description: description.trim(),
      debit_account_id: debitAcc,
      credit_account_id: creditAcc,
      amount: Number(amount),
      group_code: groupCode.trim(),
    });
    setSaving(false);
    if (insError) { setFormError(insError.message); return; }
    setShowForm(false);
    setDescription(''); setAmount(''); setGroupCode('');
    await load();
  }

  if (!activeOrg) return <NoOrgSelected />;

  const noAccounts = deudoraAccounts.length === 0 || acreedoraAccounts.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Cuentas de Orden (8/9)</h2>
          <p className="text-sm text-gray-500">Control de valores que no afectan el balance: garantías, leases, bienes en custodia (prefijo OM)</p>
        </div>
        <Button onClick={() => { setFormError(''); setShowForm(true); }} disabled={noAccounts && deudoraAccounts.length === 0}>
          <Plus className="w-4 h-4 mr-2" /> Nueva Nota de Orden
        </Button>
      </div>

      {noAccounts && !loading && (
        <div className="p-3 rounded-lg bg-yellow-50 text-yellow-800 text-sm">
          Debe crear al menos una cuenta de tipo "Orden Deudora" (clase 8) y una "Orden Acreedora" (clase 9) en el plan de cuentas.
        </div>
      )}

      {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      {showForm && (
        <Card className="p-4">
          <h3 className="font-medium text-gray-900 mb-4">Nueva nota de orden</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Fecha *</label>
              <Input type="date" value={entryDate} onChange={e => setEntryDate(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valor *</label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Descripción *</label>
              <Input value={description} onChange={e => setDescription(e.target.value)} placeholder="Ej: Póliza de garantía Torre A" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta orden débito (clase 8) *</label>
              <Select value={debitAcc} onChange={e => setDebitAcc(e.target.value)}>
                <option value="">— Seleccione —</option>
                {deudoraAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </Select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta orden crédito (clase 9) *</label>
              <Select value={creditAcc} onChange={e => setCreditAcc(e.target.value)}>
                <option value="">— Seleccione —</option>
                {acreedoraAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </Select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Agrupación / código</label>
              <Input value={groupCode} onChange={e => setGroupCode(e.target.value)} placeholder="Ej: GARANTIAS" />
            </div>
          </div>

          {formError && <div className="mt-3 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{formError}</div>}

          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancelar</Button>
            <Button onClick={handleSubmit} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null} Registrar nota
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <h3 className="font-medium text-gray-900">Notas registradas</h3>
          <span className="text-sm text-gray-500">Total débito clase 8: <strong>{formatCOP(totalDeudora)}</strong></span>
        </div>
        {loading ? (
          <div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div>
        ) : entries.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No hay notas de orden registradas.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                  <th className="px-4 py-3 font-medium">Descripción</th>
                  <th className="px-4 py-3 font-medium">Débito (8)</th>
                  <th className="px-4 py-3 font-medium">Crédito (9)</th>
                  <th className="px-4 py-3 font-medium text-right">Valor</th>
                  <th className="px-4 py-3 font-medium">Agrupación</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {entries.map(e => (
                  <tr key={e.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">{e.entry_date}</td>
                    <td className="px-4 py-3">{e.description}</td>
                    <td className="px-4 py-3 text-gray-600">
                      {e.debit_account ? `${e.debit_account.code} · ${e.debit_account.name}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-gray-600">
                      {e.credit_account ? `${e.credit_account.code} · ${e.credit_account.name}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-medium">{formatCOP(Number(e.amount))}</td>
                    <td className="px-4 py-3 text-gray-500">{e.group_code || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
