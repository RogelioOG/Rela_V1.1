import { useCallback, useEffect, useState } from 'react';
import { Ban, Loader2, Plus } from 'lucide-react';
import { supabase, DisbursementVoucher } from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select, TextArea } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { NoOrgSelected } from '@/components/shared';

interface AccountOption { id: string; code: string; name: string; }
interface ThirdPartyOption { id: string; name: string; document_number: string; }
interface PendingBillOption { id: string; label: string; net: number; }

function todayISO(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

export function DisbursementVouchers() {
  const { activeOrg } = useOrg();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [vouchers, setVouchers] = useState<DisbursementVoucher[]>([]);
  const [bankAccounts, setBankAccounts] = useState<AccountOption[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<AccountOption[]>([]);
  const [thirdParties, setThirdParties] = useState<ThirdPartyOption[]>([]);
  const [pendingBills, setPendingBills] = useState<PendingBillOption[]>([]);

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionId, setActionId] = useState<string | null>(null);

  const [date, setDate] = useState(todayISO());
  const [payeeName, setPayeeName] = useState('');
  const [thirdPartyId, setThirdPartyId] = useState('');
  const [billId, setBillId] = useState('');
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('transferencia');

  const load = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setError('');

    const [vouchersRes, accountsRes, tpRes, billsRes] = await Promise.all([
      supabase
        .from('disbursement_vouchers')
        .select('*, payment_account:accounts!disbursement_vouchers_payment_account_id_fkey(code, name), supplier_bills(bill_number)')
        .eq('organization_id', activeOrg.id)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('accounts')
        .select('id, code, name, type')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('code', { ascending: true }),
      supabase
        .from('third_parties')
        .select('id, name, document_number')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('name', { ascending: true }),
      supabase
        .from('supplier_bills')
        .select('id, bill_number, total_amount, withholding_amount')
        .eq('organization_id', activeOrg.id)
        .eq('status', 'pendiente')
        .order('bill_date', { ascending: true }),
    ]);

    if (vouchersRes.error || accountsRes.error) {
      setError('No se pudieron cargar los comprobantes de egreso.');
      setLoading(false);
      return;
    }

    const accs = (accountsRes.data || []) as (AccountOption & { type: string })[];
    setBankAccounts(accs.filter(a => a.type === 'activo' && /1110|1105|banco|caja/i.test(`${a.code} ${a.name}`)));
    setExpenseAccounts(accs.filter(a => ['gasto', 'costo', 'pasivo'].includes(a.type)));
    setThirdParties((tpRes.data || []) as ThirdPartyOption[]);
    setPendingBills(
      ((billsRes.data || []) as any[]).map(b => ({
        id: b.id,
        label: `${b.bill_number} — ${formatCOP(Number(b.total_amount || 0) - Number(b.withholding_amount || 0))}`,
        net: Number(b.total_amount || 0) - Number(b.withholding_amount || 0),
      }))
    );
    setVouchers((vouchersRes.data || []) as unknown as DisbursementVoucher[]);
    setLoading(false);
  }, [activeOrg]);

  useEffect(() => { load(); }, [load]);

  function resetForm() {
    setDate(todayISO());
    setPayeeName('');
    setThirdPartyId('');
    setBillId('');
    setPaymentAccountId('');
    setExpenseAccountId('');
    setAmount('');
    setDescription('');
    setPaymentMethod('transferencia');
    setFormError('');
  }

  async function handlePayBillChange(id: string) {
    setBillId(id);
    const bill = pendingBills.find(b => b.id === id);
    if (bill) {
      setAmount(String(bill.net));
      setPayeeName(prev => prev || bill.label.split('—')[0].trim());
    }
  }

  async function handleSubmit() {
    if (!activeOrg) return;
    setFormError('');

    if (!payeeName.trim()) { setFormError('Ingrese el nombre del beneficiario.'); return; }
    if (!paymentAccountId) { setFormError('Seleccione la cuenta bancaria o de caja de salida.'); return; }
    const amt = Number(amount || 0);
    if (!(amt > 0)) { setFormError('Ingrese un valor mayor a cero.'); return; }

    setSaving(true);
    const { data, error: rpcError } = await supabase.rpc('post_disbursement_voucher', {
      p_organization_id: activeOrg.id,
      p_date: date,
      p_payee_name: payeeName.trim(),
      p_third_party_id: thirdPartyId || null,
      p_supplier_bill_id: billId || null,
      p_payment_account_id: paymentAccountId,
      p_expense_account_id: billId ? null : (expenseAccountId || null),
      p_amount: amt,
      p_description: description.trim(),
      p_payment_method: paymentMethod,
    });

    if (rpcError) {
      setFormError(rpcError.message);
      setSaving(false);
      return;
    }

    setSaving(false);
    setShowForm(false);
    resetForm();
    await load();
  }

  async function handleVoid(v: DisbursementVoucher) {
    if (!activeOrg) return;
    if (!window.confirm(`¿Anular el comprobante ${v.voucher_number} por ${formatCOP(Number(v.amount))}? Se registrará un asiento de reversión.`)) return;
    setActionId(v.id);
    const { error: rpcError } = await supabase.rpc('void_disbursement_voucher', {
      p_organization_id: activeOrg.id,
      p_voucher_id: v.id,
    });
    if (rpcError) setError(rpcError.message);
    setActionId(null);
    await load();
  }

  if (!activeOrg) return <NoOrgSelected />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Comprobantes de Egreso</h2>
          <p className="text-sm text-gray-500">Pagos a proveedores y beneficiarios con asiento contable automático (prefijo EG)</p>
        </div>
        <Button onClick={() => { resetForm(); setShowForm(true); }}>
          <Plus className="w-4 h-4 mr-2" /> Nuevo Egreso
        </Button>
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      {showForm && (
        <Card className="p-4">
          <h3 className="font-medium text-gray-900 mb-4">Registrar egreso</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Fecha</label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Pagar factura pendiente (opcional)</label>
              <Select value={billId} onChange={e => handlePayBillChange(e.target.value)}>
                <option value="">— Pago libre —</option>
                {pendingBills.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
              </Select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Beneficiario *</label>
              <Input value={payeeName} onChange={e => setPayeeName(e.target.value)} placeholder="Nombre del beneficiario" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Tercero (NIT)</label>
              <Select value={thirdPartyId} onChange={e => setThirdPartyId(e.target.value)}>
                <option value="">— Sin tercero —</option>
                {thirdParties.map(tp => <option key={tp.id} value={tp.id}>{tp.name} ({tp.document_number})</option>)}
              </Select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta bancaria / caja *</label>
              <Select value={paymentAccountId} onChange={e => setPaymentAccountId(e.target.value)}>
                <option value="">— Seleccione —</option>
                {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </Select>
            </div>
            {!billId && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta de gasto / por pagar</label>
                <Select value={expenseAccountId} onChange={e => setExpenseAccountId(e.target.value)}>
                  <option value="">— Seleccione —</option>
                  {expenseAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                </Select>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valor *</label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Forma de pago</label>
              <Select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                <option value="transferencia">Transferencia</option>
                <option value="cheque">Cheque</option>
                <option value="efectivo">Efectivo</option>
              </Select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Descripción</label>
              <TextArea value={description} onChange={e => setDescription(e.target.value)} rows={2} placeholder="Concepto del pago" />
            </div>
          </div>

          {formError && <div className="mt-3 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{formError}</div>}

          <div className="mt-4 flex gap-2 justify-end">
            <Button variant="outline" onClick={() => { setShowForm(false); resetForm(); }}>Cancelar</Button>
            <Button onClick={handleSubmit} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
              Registrar egreso
            </Button>
          </div>
        </Card>
      )}

      <Card>
        {loading ? (
          <div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div>
        ) : vouchers.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No hay comprobantes de egreso registrados.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Número</th>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                  <th className="px-4 py-3 font-medium">Beneficiario</th>
                  <th className="px-4 py-3 font-medium">Valor</th>
                  <th className="px-4 py-3 font-medium">Forma de pago</th>
                  <th className="px-4 py-3 font-medium">Estado</th>
                  <th className="px-4 py-3 font-medium text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {vouchers.map(v => (
                  <tr key={v.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900">{v.voucher_number}</td>
                    <td className="px-4 py-3">{v.date}</td>
                    <td className="px-4 py-3">{v.payee_name}</td>
                    <td className="px-4 py-3">{formatCOP(Number(v.amount))}</td>
                    <td className="px-4 py-3 capitalize">{v.payment_method}</td>
                    <td className="px-4 py-3">
                      {v.status === 'registrado'
                        ? <Badge variant="green">Registrado</Badge>
                        : <Badge variant="red">Anulado</Badge>}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {v.status === 'registrado' && (
                        <button
                          onClick={() => handleVoid(v)}
                          disabled={actionId === v.id}
                          className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 disabled:opacity-50"
                          title="Anular con reversión"
                        >
                          {actionId === v.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Ban className="w-4 h-4" />}
                          Anular
                        </button>
                      )}
                    </td>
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
