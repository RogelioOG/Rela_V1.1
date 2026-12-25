import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export type UserRole = 'master' | 'admin' | 'user';

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Organization {
  id: string;
  name: string;
  type: 'tienda' | 'supermercado' | 'residencial' | 'otro';
  nit: string | null;
  address: string;
  phone: string;
  email: string;
  city: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserOrganization {
  id: string;
  user_id: string;
  organization_id: string;
  role: 'admin' | 'user';
  created_at: string;
  profiles?: Profile;
  organizations?: Organization;
}

export interface ThirdParty {
  id: string;
  organization_id: string;
  type: 'cliente' | 'proveedor';
  name: string;
  document_type: 'nit' | 'cedula';
  document_number: string;
  address: string;
  phone: string;
  email: string;
  city: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  organization_id: string;
  sku: string;
  name: string;
  category: string;
  stock: number;
  min_stock: number;
  cost_price: number;
  sale_price: number;
  is_active: boolean;
  tax_enabled: boolean;
  tax_rate: number;
  tax_name: string;
  discount_enabled: boolean;
  discount_type: 'porcentaje' | 'monto';
  discount_value: number;
  discount_start_date: string | null;
  discount_end_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface Invoice {
  id: string;
  organization_id: string;
  number: string;
  third_party_id: string | null;
  date: string;
  subtotal: number;
  tax: number;
  total: number;
  payment_method: 'efectivo' | 'transferencia' | 'credito';
  status: 'pagada' | 'credito' | 'anulada';
  notes: string;
  credit_term_days: number | null;
  cancelled_at: string | null;
  cancelled_reason: string | null;
  cancelled_by: string | null;
  created_at: string;
  third_parties?: ThirdParty;
  invoice_items?: InvoiceItem[];
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  tax_rate: number;
  tax_amount: number;
  discount_amount: number;
}

export interface CashEntry {
  id: string;
  organization_id: string;
  type: 'ingreso' | 'egreso';
  date: string;
  concept: string;
  amount: number;
  payment_method: 'efectivo' | 'transferencia';
  reference: string;
  document_type: string | null;
  document_number: number | null;
  third_party_id: string | null;
  created_at: string;
}

export interface Unit {
  id: string;
  organization_id: string;
  tower: string;
  unit_label: string;
  type: 'apartamento' | 'casa' | 'local' | 'oficina' | 'parqueadero';
  coefficient: number;
  owner_name: string;
  owner_document: string;
  owner_document_type?: string;
  owner_phone: string;
  email?: string | null;
  payment_reference: string | null;
  built_area: number | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  unique_identifier?: string;
  third_party_id?: string | null;
  unit_owners?: UnitOwner[];
}

export interface UnitOwner {
  id: string;
  organization_id: string;
  unit_id: string;
  position: 1 | 2;
  document_type: 'CC' | 'NIT' | 'CE' | 'Pasaporte';
  document_number: string;
  first_name: string;
  last_name: string;
  business_name: string;
  email: string;
  phone: string;
  is_primary: boolean;
  created_at: string;
  updated_at: string;
}

export interface RevenuePeriod {
  id: string;
  organization_id: string;
  name: string;
  frequency: 'mensual' | 'bimestral' | 'trimestral' | 'anual';
  start_date: string;
  end_date: string;
  billing_day: number;
  due_day: number;
  grace_days: number;
  offset_days: number;
  interest_start_date: string | null;
  late_interest_rate: number;
  discount_threshold_days: number;
  discount_rate: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  work_month: number | null;
  work_year: number | null;
  is_work_period_active: boolean;
}

export interface DiscountTier {
  id: string;
  organization_id: string;
  revenue_period_id: string;
  tier_order: number;
  name: string;
  discount_type: 'porcentaje' | 'monto';
  discount_value: number;
  valid_until_day: number;
  is_active: boolean;
  calculation_base_concept_ids: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface BillingConcept {
  id: string;
  organization_id: string;
  code: string;
  name: string;
  description: string;
  category: 'administracion' | 'extraordinaria' | 'penalizacion' | 'reserva' | 'fondo' | 'servicio' | 'otro';
  account_class: 'real' | 'orden';
  income_account_id: string | null;
  counterpart_account_id: string | null;
  parent_concept_id: string | null;
  is_late_interest: boolean;
  is_default: boolean;
  is_active: boolean;
  causa_intereses: boolean;
  maneja_descuento: boolean;
  discount_income_account_id: string | null;
  discount_counterpart_account_id: string | null;
  advance_account_id: string | null;
  created_at: string;
  updated_at: string;
  income_account?: Account;
  counterpart_account?: Account;
  parent_concept?: BillingConcept;
  discount_income_account?: Account;
  discount_counterpart_account?: Account;
  advance_account?: Account;
}

export interface Due {
  id: string;
  organization_id: string;
  unit_id: string;
  type: 'ordinaria' | 'extraordinaria';
  period: string;
  due_date: string;
  amount: number;
  interest_rate: number;
  balance: number;
  interest_balance?: number;
  invoice_id?: string | null;
  concept_id?: string | null;
  status: 'pendiente' | 'pagada' | 'parcial' | 'anulada';
  created_at: string;
  units?: Unit;
}

export interface Payment {
  id: string;
  organization_id: string;
  due_id: string;
  unit_id: string | null;
  date: string;
  amount: number;
  method: 'efectivo' | 'transferencia' | 'cheque';
  reference: string;
  created_at: string;
}

export interface Account {
  id: string;
  organization_id: string;
  code: string;
  name: string;
  type: 'activo' | 'pasivo' | 'patrimonio' | 'ingreso' | 'gasto' | 'costo' | 'costo_ventas' | 'orden_deudora' | 'orden_acreedora';
  parent_id: string | null;
  is_active: boolean;
  created_at: string;
}

export interface SupplierBill {
  id: string;
  organization_id: string;
  supplier_id: string;
  bill_number: string;
  bill_date: string;
  due_date: string | null;
  accounting_date: string;
  expense_account_id: string | null;
  vat_mode: 'incluido' | 'desagregado';
  base_amount: number;
  vat_amount: number;
  withholding_pct: number;
  withholding_amount: number;
  total_amount: number;
  status: 'pendiente' | 'pagada' | 'anulada';
  notes: string | null;
  support_url: string | null;
  ocr_meta: Record<string, unknown> | null;
  journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
  third_parties?: ThirdParty;
}

export interface DisbursementVoucher {
  id: string;
  organization_id: string;
  voucher_number: string;
  date: string;
  payee_name: string;
  third_party_id: string | null;
  supplier_bill_id: string | null;
  payment_account_id: string;
  expense_account_id: string | null;
  amount: number;
  description: string | null;
  payment_method: 'efectivo' | 'cheque' | 'transferencia';
  status: 'registrado' | 'anulado';
  journal_entry_id: string | null;
  created_at: string;
  updated_at: string;
  payment_account?: Account;
  expense_account?: Account;
  supplier_bills?: SupplierBill;
}

export interface OperatingFund {
  id: string;
  organization_id: string;
  name: string;
  account_id: string;
  target_amount: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  account?: Account;
  operating_fund_movements?: OperatingFundMovement[];
}

export interface OperatingFundMovement {
  id: string;
  organization_id: string;
  fund_id: string;
  movement_type: 'aporte' | 'giro' | 'reembolso';
  date: string;
  amount: number;
  source_account_id: string;
  notes: string | null;
  journal_entry_id: string | null;
  created_at: string;
}

export interface BankStatementLine {
  id: string;
  organization_id: string;
  bank_account_id: string;
  statement_month: string;
  statement_date: string;
  description: string;
  reference: string | null;
  amount: number;
  matched_journal_line_id: string | null;
  created_at: string;
}

export interface MemoEntry {
  id: string;
  organization_id: string;
  entry_date: string;
  description: string;
  debit_account_id: string;
  credit_account_id: string;
  amount: number;
  group_code: string;
  created_at: string;
  debit_account?: Account;
  credit_account?: Account;
}

export interface JournalEntry {
  id: string;
  organization_id: string;
  date: string;
  description: string;
  reference_type: string;
  reference_id: string | null;
  document_type: string | null;
  document_number: number | null;
  is_manual: boolean;
  created_at: string;
  journal_lines?: JournalLine[];
}

export interface AccountingDocument {
  id: string;
  organization_id: string;
  prefix: string;
  label: string;
  next_consecutive: number;
  created_at: string;
  updated_at: string;
}

export interface AccountingPeriod {
  id: string;
  organization_id: string;
  month: number;
  year: number;
  label: string;
  status: 'open' | 'en_revision' | 'closed';
  start_date: string;
  end_date: string;
  closed_at: string | null;
  closed_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface JournalLine {
  id: string;
  journal_entry_id: string;
  account_id: string;
  debit: number;
  credit: number;
  third_party_id: string | null;
  accounts?: Account;
}

export interface AccountMapping {
  id: string;
  organization_id: string;
  movement_type: string;
  account_id: string;
  debit_credit: 'debit' | 'credit';
  created_at: string;
  accounts?: Account;
}

export interface AdminQuota {
  id: string;
  organization_id: string;
  revenue_period_id: string;
  billing_concept_id: string;
  calculation_method: 'presupuesto' | 'fijo' | 'manual';
  budget_amount: number;
  fixed_amount: number;
  rounding_decimals: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  billing_concept?: BillingConcept;
  revenue_period?: RevenuePeriod;
  admin_quota_lines?: AdminQuotaLine[];
}

export interface AdminQuotaLine {
  id: string;
  organization_id: string;
  admin_quota_id: string;
  unit_id: string;
  amount: number;
  created_at: string;
  updated_at: string;
  units?: Unit;
}

export interface PaymentAgreement {
  id: string;
  organization_id: string;
  unit_id: string;
  start_period: string;
  end_period: string;
  months: number;
  monthly_amount: number;
  total_amount: number;
  status: 'en_cumplimiento' | 'incumplido' | 'finalizado';
  notes: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  units?: Unit;
}

export interface PeriodNovelty {
  id: string;
  organization_id: string;
  revenue_period_id: string;
  billing_concept_id: string;
  unit_id: string | null;
  novelty_type: 'individual' | 'grupo' | 'masivo';
  period_label: string;
  description: string;
  value: number;
  group_calculation: 'fijo' | 'coeficiente' | null;
  is_invoiced: boolean;
  created_at: string;
  updated_at: string;
  billing_concept?: BillingConcept;
  units?: Unit;
  revenue_period?: RevenuePeriod;
}

export interface PaymentMethod {
  id: string;
  organization_id: string;
  name: string;
  account_id: string | null;
  is_active: boolean;
  created_at: string;
  account?: Account;
}

export interface PaymentHierarchyConfig {
  id: string;
  organization_id: string;
  concept_id: string;
  priority_order: number | null;
  created_at: string;
  billing_concept?: BillingConcept;
}

export interface Receipt {
  id: string;
  organization_id: string;
  unit_id: string;
  receipt_number: string | null;
  payment_date: string | null;
  accounting_date: string | null;
  payment_method_id: string | null;
  total_amount: number | null;
  applied_amount: number | null;
  advance_amount: number;
  notes: string | null;
  status: string;
  created_at: string;
  units?: Unit;
  payment_method?: PaymentMethod;
  receipt_allocations?: ReceiptAllocation[];
}

export interface ReceiptAllocation {
  id: string;
  receipt_id: string;
  due_id: string;
  concept_id: string | null;
  capital_applied: number;
  interest_applied: number;
  discount_applied: number;
  created_at: string;
  due?: Due;
  billing_concept?: BillingConcept;
}
