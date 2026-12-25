import { useState } from 'react';
import { PaymentMethodsConfig } from '@/components/treasury/PaymentMethodsConfig';
import { PaymentHierarchyConfig } from '@/components/treasury/PaymentHierarchyConfig';
import { ReceiptForm } from '@/components/treasury/ReceiptForm';
import { ReceiptsList } from '@/components/treasury/ReceiptsList';
import { BulkReceiptUpload } from '@/components/treasury/BulkReceiptUpload';
import { NotesTab } from '@/components/treasury/NotesTab';
import { DisbursementVouchers } from '@/components/treasury/DisbursementVouchers';
import { OperatingFunds } from '@/components/treasury/OperatingFunds';
import { BankReconciliation } from '@/components/treasury/BankReconciliation';
import { MemoEntries } from '@/components/treasury/MemoEntries';

type TreasuryTab = 'recibos' | 'cargue_masivo' | 'notas' | 'historial' | 'metodos' | 'prelacion' | 'egresos' | 'fondos' | 'conciliacion' | 'cuentas_orden';

const tabs: { id: TreasuryTab; label: string }[] = [
  { id: 'recibos', label: 'Nuevo Recibo' },
  { id: 'cargue_masivo', label: 'Cargue Masivo' },
  { id: 'notas', label: 'Notas' },
  { id: 'historial', label: 'Historial de Recaudos' },
  { id: 'metodos', label: 'Métodos de Pago' },
  { id: 'prelacion', label: 'Prelación de Pagos' },
  { id: 'egresos', label: 'Comprobantes de Egreso' },
  { id: 'fondos', label: 'Fondos Operativos' },
  { id: 'conciliacion', label: 'Conciliación Bancaria' },
  { id: 'cuentas_orden', label: 'Cuentas de Orden' },
];

export default function TesoreriaPage() {
  const [activeTab, setActiveTab] = useState<TreasuryTab>('recibos');
  const [editingReceiptData, setEditingReceiptData] = useState<any | null>(null);

  function handleEditReceipt(receipt: any) {
    setEditingReceiptData(receipt);
    setActiveTab('recibos');
  }

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Tesorería</h1>
        <p className="text-gray-500 mt-1">Registre recibos de caja, notas de cartera y configure los métodos de pago y el orden de aplicación de los recaudos</p>
      </div>

      <div className="mb-6 inline-flex rounded-lg bg-gray-100 p-1" role="tablist">
        {tabs.map(tab => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === tab.id ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'recibos' && (
        <ReceiptForm
          initialData={editingReceiptData}
          onClearInitialData={() => setEditingReceiptData(null)}
        />
      )}
      {activeTab === 'cargue_masivo' && <BulkReceiptUpload />}
      {activeTab === 'notas' && <NotesTab />}
      {activeTab === 'historial' && (
        <ReceiptsList onEditReceipt={handleEditReceipt} />
      )}
      {activeTab === 'metodos' && <PaymentMethodsConfig />}
      {activeTab === 'prelacion' && <PaymentHierarchyConfig />}
      {activeTab === 'egresos' && <DisbursementVouchers />}
      {activeTab === 'fondos' && <OperatingFunds />}
      {activeTab === 'conciliacion' && <BankReconciliation />}
      {activeTab === 'cuentas_orden' && <MemoEntries />}
    </div>
  );
}