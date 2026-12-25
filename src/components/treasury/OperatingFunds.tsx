import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Wallet } from 'lucide-react';
import { supabase, OperatingFund } from '@/lib/supabase';
import { formatCOP } from '@/lib/format';
import { useOrg } from '@/contexts/OrganizationContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select, TextArea } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { NoOrgSelected } from '@/components/shared';

interface AccountOption { id: string; code: string; name: string; type?: string; }
interface MovementRow {
  id: string;
  fund_id: string;
  movement_type: 'aporte' | 'giro' | 'reembolso';
  date: string;
  amount: number;
  notes: string | null;
}

function todayISO(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

const movementLabels: Record<string, string> = {
  aporte: 'Aporte (ingreso al fondo)',
  giro: 'Giro (salida del fondo)',
  reembolso: 'Reembolso (devolución)',
};

export function OperatingFunds() {
  const { activeOrg } = useOrg();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [funds, setFunds] = useState<OperatingFund[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);

  const [showFundModal, setShowFundModal] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState<OperatingFund | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [fundName, setFundName] = useState('');
  const [fundAccountId, setFundAccountId] = useState('');
  const [fundTarget, setFundTarget] = useState('');

  const [moveType, setMoveType] = useState<'aporte' | 'giro' | 'reembolso'>('aporte');
  const [moveDate, setMoveDate] = useState(todayISO());
  const [moveAmount, setMoveAmount] = useState('');
  const [moveSource, setMoveSource] = useState('');
  const [moveNotes, setMoveNotes] = useState('');

  const load = useCallback(async () => {
    if (!activeOrg) return;
    setLoading(true);
    setError('');

    const [fundsRes, movesRes, accountsRes] = await Promise.all([
      supabase
        .from('operating_funds')
        .select('*, account:accounts(code, name)')
        .eq('organization_id', activeOrg.id)
        .order('created_at', { ascending: true }),
      supabase
        .from('operating_fund_movements')
        .select('*')
        .eq('organization_id', activeOrg.id)
        .order('date', { ascending: false })
        .limit(200),
      supabase
        .from('accounts')
        .select('id, code, name, type')
        .eq('organization_id', activeOrg.id)
        .eq('is_active', true)
        .order('code', { ascending: true }),
    ]);

    if (fundsRes.error || movesRes.error || accountsRes.error) {
      setError('No se pudieron cargar los fondos operativos.');
      setLoading(false);
      return;
    }

    setFunds((fundsRes.data || []) as unknown as OperatingFund[]);
    setMovements((movesRes.data || []) as MovementRow[]);
    const accs = (accountsRes.data || []) as (AccountOption & { type: string })[];
    setAccounts(accs);
    setLoading(false);
  }, [activeOrg]);

  useEffect(() => { load(); }, [load]);

  const assetAccounts = useMemo(
    () => accounts.filter(a => a.type === 'activo' || /^(1[0-9]|2)/.test(a.code)),
    [accounts]
  );

  const balances = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of movements) {
      const signed = m.movement_type === 'aporte' ? Number(m.amount) : -Number(m.amount);
      map[m.fund_id] = (map[m.fund_id] || 0) + signed;
    }
    return map;
  }, [movements]);

  async function handleCreateFund() {
    if (!activeOrg) return;
    setFormError('');
    if (!fundName.trim()) { setFormError('Ingrese el nombre del fondo.'); return; }
    if (!fundAccountId) { setFormError('Seleccione la cuenta contable del fondo.'); return; }

    setSaving(true);
    const { error: insError } = await supabase.from('operating_funds').insert({
      organization_id: activeOrg.id,
      name: fundName.trim(),
      account_id: fundAccountId,
      target_amount: Number(fundTarget || 0),
    });
    setSaving(false);
    if (insError) { setFormError(insError.message); return; }
    setShowFundModal(false);
    setFundName(''); setFundAccountId(''); setFundTarget('');
    await load();
  }

  async function handleMovement() {
    if (!activeOrg || !showMoveModal) return;
    setFormError('');
    const amt = Number(moveAmount || 0);
    if (!(amt > 0)) { setFormError('Ingrese un valor mayor a cero.'); return; }
    if (!moveSource) { setFormError('Seleccione la cuenta de origen o destino.'); return; }

    setSaving(true);
    const { error: rpcError } = await supabase.rpc('post_fund_movement', {
      p_organization_id: activeOrg.id,
      p_fund_id: showMoveModal.id,
      p_movement_type: moveType,
      p_date: moveDate,
      p_amount: amt,
      p_source_account_id: moveSource,
      p_notes: moveNotes.trim(),
    });
    setSaving(false);
    if (rpcError) { setFormError(rpcError.message); return; }
    setShowMoveModal(null);
    setMoveAmount(''); setMoveSource(''); setMoveNotes('');
    await load();
  }

  if (!activeOrg) return <NoOrgSelected />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Fondos Operativos</h2>
          <p className="text-sm text-gray-500">Fondos de caja menor y operación diaria, independientes del Fondo de Imprevistos (prefijo FO)</p>
        </div>
        <Button onClick={() => { setFormError(''); setShowFundModal(true); }}>
          <Plus className="w-4 h-4 mr-2" /> Nuevo Fondo
        </Button>
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      {loading ? (
        <Card><div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div></Card>
      ) : funds.length === 0 ? (
        <Card><div className="p-8 text-center text-gray-500">No hay fondos operativos creados.</div></Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {funds.map(f => {
            const bal = balances[f.id] || 0;
            const target = Number(f.target_amount || 0);
            const pct = target > 0 ? Math.min(100, Math.round((bal / target) * 100)) : null;
            return (
              <Card key={f.id} className="p-4">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2">
                    <div className="p-2 rounded-lg bg-blue-50"><Wallet className="w-5 h-5 text-blue-600" /></div>
                    <div>
                      <div className="font-medium text-gray-900">{f.name}</div>
                      <div className="text-xs text-gray-500">{f.account ? `${f.account.code} · ${f.account.name}` : '—'}</div>
                    </div>
                  </div>
                  {!f.is_active && <span className="text-xs text-gray-400">Inactivo</span>}
                </div>
                <div className="mt-3">
                  <div className="text-2xl font-bold text-gray-900">{formatCOP(bal)}</div>
                  {target > 0 && (
                    <div className="text-xs text-gray-500">Meta: {formatCOP(target)}{pct !== null ? ` (${pct}%)` : ''}</div>
                  )}
                </div>
                {target > 0 && (
                  <div className="mt-2 h-2 rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${bal >= target ? 'bg-green-500' : 'bg-blue-500'}`}
                      style={{ width: `${Math.max(0, pct || 0)}%` }}
                    />
                  </div>
                )}
                <Button
                  variant="outline"
                  className="w-full mt-3"
                  onClick={() => { setFormError(''); setMoveType('aporte'); setMoveDate(todayISO()); setShowMoveModal(f); }}
                >
                  Registrar movimiento
                </Button>
              </Card>
            );
          })}
        </div>
      )}

      {movements.length > 0 && (
        <Card>
          <div className="px-4 py-3 border-b border-gray-100">
            <h3 className="font-medium text-gray-900">Últimos movimientos</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                  <th className="px-4 py-3 font-medium">Fondo</th>
                  <th className="px-4 py-3 font-medium">Tipo</th>
                  <th className="px-4 py-3 font-medium">Valor</th>
                  <th className="px-4 py-3 font-medium">Notas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {movements.slice(0, 20).map(m => (
                  <tr key={m.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">{m.date}</td>
                    <td className="px-4 py-3">{funds.find(f => f.id === m.fund_id)?.name || '—'}</td>
                    <td className="px-4 py-3 capitalize">{m.movement_type}</td>
                    <td className={`px-4 py-3 font-medium ${m.movement_type === 'aporte' ? 'text-green-700' : 'text-red-700'}`}>
                      {m.movement_type === 'aporte' ? '+' : '−'}{formatCOP(Number(m.amount))}
                    </td>
                    <td className="px-4 py-3 text-gray-500">{m.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={showFundModal} onClose={() => setShowFundModal(false)} title="Nuevo fondo operativo">
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Nombre *</label>
            <Input value={fundName} onChange={e => setFundName(e.target.value)} placeholder="Ej: Caja Menor Administración" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Cuenta contable del fondo *</label>
            <Select value={fundAccountId} onChange={e => setFundAccountId(e.target.value)}>
              <option value="">— Seleccione —</option>
              {assetAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </Select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Meta del fondo</label>
            <Input type="number" min="0" step="0.01" value={fundTarget} onChange={e => setFundTarget(e.target.value)} />
          </div>
          {formError && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{formError}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowFundModal(false)}>Cancelar</Button>
            <Button onClick={handleCreateFund} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null} Crear fondo
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!showMoveModal} onClose={() => setShowMoveModal(null)} title={`Movimiento — ${showMoveModal?.name || ''}`}>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Tipo de movimiento *</label>
            <Select value={moveType} onChange={e => setMoveType(e.target.value as typeof moveType)}>
              {Object.entries(movementLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Fecha *</label>
              <Input type="date" value={moveDate} onChange={e => setMoveDate(e.target.value)} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valor *</label>
              <Input type="number" min="0" step="0.01" value={moveAmount} onChange={e => setMoveAmount(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {moveType === 'aporte' ? 'Cuenta de origen (banco/caja que aporta) *' : 'Cuenta de destino (donde se recibe) *'}
            </label>
            <Select value={moveSource} onChange={e => setMoveSource(e.target.value)}>
              <option value="">— Seleccione —</option>
              {assetAccounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </Select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Notas</label>
            <TextArea value={moveNotes} onChange={e => setMoveNotes(e.target.value)} rows={2} />
          </div>
          <p className="text-xs text-gray-500">El movimiento genera un asiento contable balanceado con consecutivo FO.</p>
          {formError && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{formError}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowMoveModal(null)}>Cancelar</Button>
            <Button onClick={handleMovement} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null} Registrar movimiento
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
