import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Plus,
  Loader2,
  Eye,
  Ban,
  DollarSign,
  ScanLine,
  Paperclip,
  AlertTriangle,
} from 'lucide-react';
import {
  supabase,
  Account,
  SupplierBill,
  ThirdParty,
} from '@/lib/supabase';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { NoOrgSelected } from '@/components/shared';
import { formatCOP, formatShortDate } from '@/lib/format';

interface BillForm {
  supplier_id: string;
  bill_number: string;
  bill_date: string;
  due_date: string;
  accounting_date: string;
  expense_account_id: string;
  vat_mode: 'incluido' | 'desagregado';
  base_amount: string;
  vat_amount: string;
  withholding_pct: string;
  notes: string;
  support_url: string;
}

interface OcrState {
  running: boolean;
  message: string;
  error: string;
}

const emptyForm = (): BillForm => ({
  supplier_id: '',
  bill_number: '',
  bill_date: new Date().toISOString().slice(0, 10),
  due_date: '',
  accounting_date: new Date().toISOString().slice(0, 10),
  expense_account_id: '',
  vat_mode: 'incluido',
  base_amount: '',
  vat_amount: '',
  withholding_pct: '0',
  notes: '',
  support_url: '',
});

function statusBadge(status: SupplierBill['status']) {
  if (status === 'pendiente') return <Badge variant="yellow">Pendiente</Badge>;
  if (status === 'pagada') return <Badge variant="green">Pagada</Badge>;
  return <Badge variant="gray">Anulada</Badge>;
}

export default function SupplierBillsPage() {
  const { activeOrg } = useOrg();

  const [bills, setBills] = useState<SupplierBill[]>([]);
  const [thirdParties, setThirdParties] = useState<ThirdParty[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<Account[]>([]);
  const [cashAccounts, setCashAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<BillForm>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [ocr, setOcr] = useState<OcrState>({ running: false, message: '', error: '' });
  const [ocrApplied, setOcrApplied] = useState(false);
  const lastOcrUrlRef = useRef('');

  const [viewTarget, setViewTarget] = useState<SupplierBill | null>(null);
  const [payTarget, setPayTarget] = useState<SupplierBill | null>(null);
  const [payAccountId, setPayAccountId] = useState('');
  const [voidTarget, setVoidTarget] = useState<SupplierBill | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    if (activeOrg) loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrg]);

  async function loadData() {
    if (!activeOrg) return;
    setLoading(true);
    setPageError('');

    const [billsRes, tpRes, accRes] = await Promise.all([
      supabase
        .from('supplier_bills')
        .select('*, third_parties(*)')
        .eq('organization_id', activeOrg.id)
        .order('bill_date', { ascending: false })
        .order('created_at', { ascending: false }),
      supabase
        .from('third_parties')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('name'),
      supabase.from('accounts').select('*').eq('organization_id', activeOrg.id).order('code'),
    ]);

    if (billsRes.error) {
      setPageError(billsRes.error.message);
    } else {
      setBills(billsRes.data || []);
    }
    setThirdParties(tpRes.data || []);
    const accs = accRes.data || [];
    setExpenseAccounts(accs.filter(a => a.type === 'gasto' || a.type === 'costo'));
    setCashAccounts(accs.filter(a => a.type === 'activo'));
    setLoading(false);
  }

  const openBills = bills.filter(b => b.status === 'pendiente');
  const totalPending = openBills.reduce(
    (s, b) => s + (b.total_amount - b.withholding_amount),
    0
  );

  const baseNum = parseFloat(form.base_amount) || 0;
  const vatNum = form.vat_mode === 'desagregado' ? parseFloat(form.vat_amount) || 0 : 0;
  const whPct = parseFloat(form.withholding_pct) || 0;
  const whAmount = Math.round(((baseNum * whPct) / 100) * 100) / 100;
  const netToPay = Math.max(0, baseNum + vatNum - whAmount);

  function openCreate() {
    setForm(emptyForm());
    setOcrApplied(false);
    lastOcrUrlRef.current = '';
    setOcr({ running: false, message: '', error: '' });
    setFormError('');
    setModalOpen(true);
  }

  function runOcr() {
    const url = form.support_url.trim();
    if (!url) {
      setOcr({ running: false, message: '', error: 'Pegue primero la ruta del soporte PDF para extraer los datos.' });
      return;
    }
    setOcr({ running: true, message: 'Extrayendo datos del soporte…', error: '' });
    const run = async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) throw new Error('Sesión no válida. Vuelva a iniciar sesión.');

        const apiUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ocr-extract-bill`;
        const response = await fetch(apiUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ url }),
        });

        const body = await response.json().catch(() => null);
        if (!response.ok || !body || typeof body !== 'object') {
          throw new Error((body && body.error) || `No fue posible extraer los datos (${response.status}).`);
        }

        const d = body as {
          bill_number?: string;
          bill_date?: string;
          due_date?: string;
          base_amount?: number;
          vat_amount?: number;
          withholding_pct?: number;
          supplier_name?: string;
        };

        const supplier = d.supplier_name
          ? thirdParties.find(t => t.name.toLowerCase().includes(String(d.supplier_name).toLowerCase()))
          : undefined;

        setForm(prev => ({
          ...prev,
          bill_number: d.bill_number || prev.bill_number,
          bill_date: d.bill_date || prev.bill_date,
          due_date: d.due_date || prev.due_date,
          base_amount: d.base_amount != null ? String(d.base_amount) : prev.base_amount,
          vat_amount: d.vat_amount != null ? String(d.vat_amount) : prev.vat_amount,
          withholding_pct: d.withholding_pct != null ? String(d.withholding_pct) : prev.withholding_pct,
          vat_mode: (d.vat_amount != null && d.vat_amount > 0) ? 'desagregado' : prev.vat_mode,
          supplier_id: supplier ? supplier.id : prev.supplier_id,
        }));
        lastOcrUrlRef.current = url;
        setOcrApplied(true);
        setOcr({ running: false, message: 'Datos extraídos. Revise y complete los campos restantes.', error: '' });
      } catch (e) {
        setOcr({ running: false, message: '', error: e instanceof Error ? e.message : 'Error al extraer los datos del soporte.' });
      }
    };
    run();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeOrg) return;
    setSaving(true);
    setFormError('');

    if (!form.supplier_id) {
      setFormError('Seleccione el proveedor.');
      setSaving(false);
      return;
    }
    if (!form.bill_number.trim()) {
      setFormError('Ingrese el número de factura del proveedor.');
      setSaving(false);
      return;
    }
    if (baseNum + vatNum <= 0) {
      setFormError('El total de la factura debe ser mayor a cero.');
      setSaving(false);
      return;
    }
    if (form.vat_mode === 'desagregado' && vatNum <= 0) {
      setFormError('Con IVA desagregado, ingrese el valor del IVA.');
      setSaving(false);
      return;
    }

    const { data, error } = await supabase.rpc('post_supplier_bill', {
      p_organization_id: activeOrg.id,
      p_supplier_id: form.supplier_id,
      p_bill_number: form.bill_number.trim(),
      p_bill_date: form.bill_date,
      p_due_date: form.due_date || null,
      p_accounting_date: form.accounting_date,
      p_expense_account_id: form.expense_account_id || null,
      p_vat_mode: form.vat_mode,
      p_base_amount: baseNum,
      p_vat_amount: vatNum,
      p_withholding_pct: whPct,
      p_notes: form.notes || null,
      p_support_url: form.support_url.trim() || null,
      p_ocr_meta: ocrApplied ? { extracted_from: lastOcrUrlRef.current } : null,
    });

    if (error) {
      setFormError(error.message);
      setSaving(false);
      return;
    }

    setSaving(false);
    setModalOpen(false);
    await loadData();
    void data;
  }

  async function handlePay() {
    if (!payTarget || !activeOrg) return;
    if (!payAccountId) {
      setPageError('Seleccione la cuenta bancaria o de caja con la que se realiza el pago.');
      return;
    }
    setActionBusy(true);
    const { error } = await supabase.rpc('pay_supplier_bill', {
      p_organization_id: activeOrg.id,
      p_bill_id: payTarget.id,
      p_payment_date: new Date().toISOString().slice(0, 10),
      p_payment_method_account_id: payAccountId,
    });
    setActionBusy(false);
    if (error) {
      setPageError(error.message);
    } else {
      setPayTarget(null);
      setPayAccountId('');
      await loadData();
    }
  }

  async function handleVoid() {
    if (!voidTarget || !activeOrg) return;
    setActionBusy(true);
    const { error } = await supabase.rpc('void_supplier_bill', {
      p_organization_id: activeOrg.id,
      p_bill_id: voidTarget.id,
      p_date: new Date().toISOString().slice(0, 10),
    });
    setActionBusy(false);
    if (error) {
      setPageError(error.message);
    } else {
      setVoidTarget(null);
      await loadData();
    }
  }

  if (!activeOrg) return <NoOrgSelected />;

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Facturas de Proveedores</h1>
          <p className="text-gray-500 mt-1">
            Cuentas por pagar con IVA incluido o desagregado, retenciones y soporte PDF
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="w-4 h-4" /> Registrar Factura
        </Button>
      </div>

      {pageError && (
        <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-3 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
          <p className="text-sm text-red-700">{pageError}</p>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mb-6">
        <Card className="p-4">
          <p className="text-sm text-gray-500">Facturas pendientes</p>
          <p className="text-xl font-bold text-gray-900">{openBills.length}</p>
        </Card>
        <Card className="p-4">
          <p className="text-sm text-gray-500">Saldo por pagar (neto)</p>
          <p className="text-xl font-bold text-gray-900">{formatCOP(totalPending)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-sm text-gray-500">Total registrado</p>
          <p className="text-xl font-bold text-gray-900">
            {formatCOP(bills.filter(b => b.status !== 'anulada').reduce((s, b) => s + b.total_amount, 0))}
          </p>
        </Card>
      </div>

      <Card>
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
          </div>
        ) : bills.length === 0 ? (
          <div className="text-center py-16">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gray-100 mb-4">
              <FileText className="w-8 h-8 text-gray-400" />
            </div>
            <p className="text-gray-500">No hay facturas de proveedores registradas</p>
            <p className="text-sm text-gray-400 mt-1">Use "Registrar Factura" para crear la primera.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500 uppercase border-b border-gray-200">
                <tr>
                  <th className="text-left px-4 py-3">Factura</th>
                  <th className="text-left px-4 py-3">Proveedor</th>
                  <th className="text-left px-4 py-3">Fecha</th>
                  <th className="text-right px-4 py-3">Base</th>
                  <th className="text-right px-4 py-3">IVA</th>
                  <th className="text-right px-4 py-3">Retención</th>
                  <th className="text-right px-4 py-3">Total</th>
                  <th className="text-left px-4 py-3">Estado</th>
                  <th className="text-right px-4 py-3">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {bills.map(b => (
                  <tr key={b.id} className={b.status === 'anulada' ? 'opacity-50' : ''}>
                    <td className="px-4 py-3 font-medium text-gray-900">
                      {b.bill_number}
                      {b.support_url && (
                        <a
                          href={b.support_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex ml-1.5 text-blue-600 hover:text-blue-700 align-middle"
                          title="Ver soporte PDF"
                        >
                          <Paperclip className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </td>
                    <td className="px-4 py-3 text-gray-700">{b.third_parties?.name || '—'}</td>
                    <td className="px-4 py-3 text-gray-600">{formatShortDate(b.bill_date)}</td>
                    <td className="px-4 py-3 text-right text-gray-900">{formatCOP(b.base_amount)}</td>
                    <td className="px-4 py-3 text-right text-gray-900">
                      {b.vat_amount > 0 ? formatCOP(b.vat_amount) : '—'}
                      <span className="block text-[11px] text-gray-400">
                        {b.vat_mode === 'desagregado' ? 'Desagregado' : 'Incluido'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-gray-900">
                      {b.withholding_amount > 0 ? formatCOP(b.withholding_amount) : '—'}
                      {b.withholding_pct > 0 && (
                        <span className="block text-[11px] text-gray-400">{b.withholding_pct}%</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-gray-900">{formatCOP(b.total_amount)}</td>
                    <td className="px-4 py-3">{statusBadge(b.status)}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setViewTarget(b)}
                          className="p-2 rounded-lg text-gray-600 hover:bg-blue-50 hover:text-blue-700"
                          title="Ver detalle"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {b.status === 'pendiente' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setPayTarget(b);
                                setPayAccountId('');
                              }}
                              className="p-2 rounded-lg text-gray-500 hover:bg-green-50 hover:text-green-700"
                              title="Registrar pago"
                            >
                              <DollarSign className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setVoidTarget(b)}
                              className="p-2 rounded-lg text-gray-500 hover:bg-amber-50 hover:text-amber-700"
                              title="Anular"
                            >
                              <Ban className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Create modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Registrar Factura de Proveedor" size="lg">
        <form onSubmit={handleSubmit} className="space-y-5">
          {formError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3">
              <p className="text-sm text-red-700">{formError}</p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Select
              label="Proveedor *"
              value={form.supplier_id}
              onChange={e => setForm({ ...form, supplier_id: e.target.value })}
              required
            >
              <option value="">Seleccione el proveedor...</option>
              {thirdParties.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.document_type.toUpperCase()} {t.document_number})
                </option>
              ))}
            </Select>
            <Input
              label="Número de Factura *"
              value={form.bill_number}
              onChange={e => setForm({ ...form, bill_number: e.target.value })}
              placeholder="Ej: FV-2026-001"
              required
            />
            <Input label="Fecha de Factura *" type="date" value={form.bill_date} onChange={e => setForm({ ...form, bill_date: e.target.value })} required />
            <Input label="Fecha de Vencimiento" type="date" value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} />
            <Input label="Fecha Contable *" type="date" value={form.accounting_date} onChange={e => setForm({ ...form, accounting_date: e.target.value })} required />
            <Select
              label="Cuenta de Gasto"
              value={form.expense_account_id}
              onChange={e => setForm({ ...form, expense_account_id: e.target.value })}
            >
              <option value="">Usar cuenta del mapeo de egresos...</option>
              {expenseAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </Select>
          </div>

          {/* VAT mode toggle */}
          <div className="rounded-lg border border-gray-200 p-4 space-y-3">
            <p className="text-sm font-semibold text-gray-800">Tratamiento del IVA *</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label
                className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                  form.vat_mode === 'incluido' ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'
                }`}
              >
                <input
                  type="radio"
                  name="vat_mode"
                  checked={form.vat_mode === 'incluido'}
                  onChange={() => setForm({ ...form, vat_mode: 'incluido' })}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-sm font-medium text-gray-900">IVA en el gasto (mayor valor)</span>
                  <span className="block text-xs text-gray-500">
                    El IVA hace parte del costo: se carga el total (base + IVA) a la cuenta de gasto.
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                  form.vat_mode === 'desagregado' ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'
                }`}
              >
                <input
                  type="radio"
                  name="vat_mode"
                  checked={form.vat_mode === 'desagregado'}
                  onChange={() => setForm({ ...form, vat_mode: 'desagregado' })}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-sm font-medium text-gray-900">IVA como impuesto desagregado</span>
                  <span className="block text-xs text-gray-500">
                    Base al gasto e IVA a la cuenta de impuesto descontable como separado.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Input
              label={form.vat_mode === 'incluido' ? 'Total (base + IVA) *' : 'Base Gravable *'}
              type="number"
              step="0.01"
              min="0"
              value={form.base_amount}
              onChange={e => setForm({ ...form, base_amount: e.target.value })}
              required
            />
            <Input
              label="IVA *"
              type="number"
              step="0.01"
              min="0"
              value={form.vat_amount}
              onChange={e => setForm({ ...form, vat_amount: e.target.value })}
              disabled={form.vat_mode === 'incluido'}
              required={form.vat_mode === 'desagregado'}
            />
            <Input
              label="Retención en la Fuente (%)"
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={form.withholding_pct}
              onChange={e => setForm({ ...form, withholding_pct: e.target.value })}
            />
          </div>

          <Input
            label="Soporte PDF (ruta o URL)"
            value={form.support_url}
            onChange={e => setForm({ ...form, support_url: e.target.value })}
            placeholder="https://… o /soportes/factura.pdf"
          />

          {/* OCR hook */}
          <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-4 space-y-2">
            <div className="flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-blue-600" />
              <p className="text-sm font-medium text-blue-900">Extracción automática (OCR)</p>
            </div>
            <p className="text-xs text-blue-700">
              Intente completar el formulario a partir del soporte PDF. Luego revise y ajuste los valores.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" onClick={runOcr} disabled={ocr.running}>
                {ocr.running ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Extrayendo…
                  </>
                ) : (
                  <>
                    <ScanLine className="w-4 h-4" /> Extraer datos del soporte
                  </>
                )}
              </Button>
              {ocr.message && !ocr.error && <span className="text-xs text-green-700">{ocr.message}</span>}
              {ocr.error && <span className="text-xs text-red-600">{ocr.error}</span>}
            </div>
          </div>

          <Input label="Notas" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Observaciones opcionales…" />

          {/* Summary */}
          <div className="flex flex-wrap items-center justify-between gap-4 bg-gray-100 rounded-lg px-4 py-3 text-sm border border-gray-200">
            <span className="font-semibold text-gray-700">Resumen del comprobante:</span>
            <div className="flex flex-wrap gap-6">
              <span className="text-gray-900">Base/Gasto: {formatCOP(baseNum)}</span>
              {form.vat_mode === 'desagregado' && <span className="text-gray-900">IVA: {formatCOP(vatNum)}</span>}
              {whPct > 0 && <span className="text-amber-700">Retención: -{formatCOP(whAmount)}</span>}
              <span className="font-bold text-gray-900">Por pagar: {formatCOP(netToPay)}</span>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-gray-200">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Guardando...
                </>
              ) : (
                'Registrar Factura'
              )}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View modal with PDF support viewer */}
      <Modal
        open={!!viewTarget}
        onClose={() => setViewTarget(null)}
        title={viewTarget ? `Factura ${viewTarget.bill_number}` : 'Factura'}
        size="xl"
        className="!max-w-[92vw] w-full"
      >
        {viewTarget && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-50 p-3.5 rounded-lg border border-gray-200 text-xs">
              <div>
                <span className="text-gray-500 block">Proveedor</span>
                <strong className="text-sm text-gray-900">{viewTarget.third_parties?.name || '—'}</strong>
              </div>
              <div>
                <span className="text-gray-500 block">Fecha</span>
                <strong className="text-sm text-gray-900">{formatShortDate(viewTarget.bill_date)}</strong>
              </div>
              <div>
                <span className="text-gray-500 block">Estado</span>
                {statusBadge(viewTarget.status)}
              </div>
              <div>
                <span className="text-gray-500 block">Total</span>
                <strong className="text-sm text-gray-900">{formatCOP(viewTarget.total_amount)}</strong>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-gray-200 p-3">
                <span className="text-gray-500 block">Base / Gasto</span>
                <strong className="text-sm text-gray-900">{formatCOP(viewTarget.base_amount)}</strong>
              </div>
              <div className="rounded-lg border border-gray-200 p-3">
                <span className="text-gray-500 block">IVA ({viewTarget.vat_mode === 'desagregado' ? 'desagregado' : 'incluido'})</span>
                <strong className="text-sm text-gray-900">{formatCOP(viewTarget.vat_amount)}</strong>
              </div>
              <div className="rounded-lg border border-gray-200 p-3">
                <span className="text-gray-500 block">Retención ({viewTarget.withholding_pct}%)</span>
                <strong className="text-sm text-gray-900">-{formatCOP(viewTarget.withholding_amount)}</strong>
              </div>
            </div>
            {viewTarget.notes && <p className="text-sm text-gray-600">{viewTarget.notes}</p>}

            {viewTarget.support_url ? (
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <div className="bg-gray-50 px-4 py-2 text-xs font-medium text-gray-600 flex items-center gap-2">
                  <Paperclip className="w-3.5 h-3.5" /> Soporte PDF
                </div>
                <iframe
                  src={viewTarget.support_url}
                  title="Soporte de la factura"
                  className="w-full h-[60vh]"
                />
              </div>
            ) : (
              <p className="text-sm text-gray-400">Esta factura no tiene soporte PDF adjunto.</p>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-gray-200">
              <Button variant="outline" onClick={() => setViewTarget(null)}>Cerrar</Button>
              {viewTarget.support_url && (
                <a href={viewTarget.support_url} target="_blank" rel="noreferrer">
                  <Button variant="outline">Abrir en nueva pestaña</Button>
                </a>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Pay modal */}
      <Modal open={!!payTarget} onClose={() => setPayTarget(null)} title="Registrar Pago a Proveedor" size="sm">
        {payTarget && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600">
              Pagar <strong>{payTarget.bill_number}</strong> — Neto a pagar:{' '}
              <strong>{formatCOP(payTarget.total_amount - payTarget.withholding_amount)}</strong>
            </p>
            <Select label="Cuenta de Pago *" value={payAccountId} onChange={e => setPayAccountId(e.target.value)} required>
              <option value="">Seleccione la cuenta bancaria o de caja...</option>
              {cashAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </Select>
            <div className="flex justify-end gap-3">
              <Button variant="outline" onClick={() => setPayTarget(null)} disabled={actionBusy}>Cancelar</Button>
              <Button onClick={handlePay} disabled={actionBusy || !payAccountId}>
                {actionBusy ? 'Pagando…' : 'Registrar Pago'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Void modal */}
      <Modal open={!!voidTarget} onClose={() => setVoidTarget(null)} title="Anular Factura" size="sm">
        <p className="text-sm text-gray-600 mb-2">
          ¿Anular la factura <strong>{voidTarget?.bill_number}</strong>?
        </p>
        <p className="text-xs text-gray-400 mb-4">
          Se registrará un asiento de reversión y la factura quedará anulada. No disponible para facturas pagadas.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="outline" onClick={() => setVoidTarget(null)} disabled={actionBusy}>Cancelar</Button>
          <Button variant="danger" onClick={handleVoid} disabled={actionBusy}>
            {actionBusy ? 'Anulando…' : 'Sí, Anular'}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
