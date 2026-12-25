/*
# MOD-08: Supplier bills / payables with VAT modes, withholding, PDF support and OCR hook

1. Plain-English summary
- New table `supplier_bills` records supplier invoices (facturas de proveedor) per organization.
- Two VAT modes controlled by `vat_mode`:
  - `incluido` (expense / mayor valor): VAT is part of the expense; the voucher debits the full
    total (base + VAT) to the expense account and credits the payable for the same total.
  - `desagregado` (separate tax): base debits the expense account, VAT debits a VAT recoverable
    account (mapping `iva_desagregado`), and the payable is credited for base + VAT.
- Withholding (`withholding_pct`): reduces cash to pay. Credits a withholding account (mapping
  `retencion_impuestos`); the payable is credited only for the net.
- `post_supplier_bill` RPC validates the open accounting period, resolves accounts via
  `account_mappings` (with sensible defaults), assigns the next 'FB' document number atomically,
  and posts a balanced journal voucher through `post_journal_entry` with the supplier as third party.
- `pay_supplier_bill` RPC debits the payable and credits the payment method account ('FBP' prefix).
- `void_supplier_bill` RPC posts a reversal voucher ('FBR') and marks the bill 'anulada'.

2. New tables
- `supplier_bills`: id, organization_id (fk organizations), supplier_id (fk third_parties),
  bill_number, bill_date, due_date, accounting_date, expense_account_id (fk accounts, nullable),
  vat_mode ('incluido' | 'desagregado'), base_amount, vat_amount, withholding_pct,
  withholding_amount, total_amount, status ('pendiente' | 'pagada' | 'anulada'), notes,
  support_url (supporting PDF URL), ocr_meta (jsonb audit of OCR extraction), journal_entry_id,
  created_at, updated_at.

3. Account mappings used (user-configurable in Mapeo de Cuentas, with DB fallbacks)
- `caja_egreso_contrapartida` — expense account fallback (existing key; default: gasto)
- `iva_desagregado` (NEW fallback: pasivo/iva) — VAT recoverable when VAT is separate
- `retencion_impuestos` (NEW fallback: pasivo/retenciones) — withholding account

4. Security
- RLS on supplier_bills: 4 org-scoped policies for authenticated users with org access.
- Grants: CRUD on supplier_bills to authenticated and service_role.
- RPCs are SECURITY INVOKER, revoked from PUBLIC/anon, granted to authenticated.

5. Important notes
- Totals are recomputed server-side from base/vat/withholding; the client cannot dictate them.
- The voucher always balances: expense + VAT recoverable debits = payable + withholding credits.
- OCR hook: the page calls the `ocr-extract-bill` edge function with the support PDF URL; the
  returned fields fill the form. The RPC validates everything server-side, so a bad extraction
  can never post an unbalanced entry.
- get_mapping_account_id is extended with fallbacks for iva_desagregado, retencion_impuestos,
  fondo_imprevistos, fondo_imprevistos_contrapartida and ajustes_cierre.
*/

-- ============================================================
-- 1. Table
-- ============================================================
CREATE TABLE IF NOT EXISTS public.supplier_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL REFERENCES public.third_parties(id),
  bill_number text NOT NULL,
  bill_date date NOT NULL,
  due_date date,
  accounting_date date NOT NULL,
  expense_account_id uuid REFERENCES public.accounts(id),
  vat_mode text NOT NULL DEFAULT 'incluido' CHECK (vat_mode IN ('incluido', 'desagregado')),
  base_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (base_amount >= 0),
  vat_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  withholding_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (withholding_pct >= 0 AND withholding_pct <= 100),
  withholding_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (withholding_amount >= 0),
  total_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (total_amount > 0),
  status text NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'pagada', 'anulada')),
  notes text,
  support_url text,
  ocr_meta jsonb,
  journal_entry_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_bills_org ON public.supplier_bills(organization_id);
CREATE INDEX IF NOT EXISTS idx_supplier_bills_supplier ON public.supplier_bills(supplier_id);

ALTER TABLE public.supplier_bills ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sb_select_org" ON public.supplier_bills;
CREATE POLICY "sb_select_org" ON public.supplier_bills FOR SELECT TO authenticated
  USING (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "sb_insert_org" ON public.supplier_bills;
CREATE POLICY "sb_insert_org" ON public.supplier_bills FOR INSERT TO authenticated
  WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "sb_update_org" ON public.supplier_bills;
CREATE POLICY "sb_update_org" ON public.supplier_bills FOR UPDATE TO authenticated
  USING (public.has_org_access(organization_id))
  WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "sb_delete_org" ON public.supplier_bills;
CREATE POLICY "sb_delete_org" ON public.supplier_bills FOR DELETE TO authenticated
  USING (public.has_org_access(organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.supplier_bills TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.supplier_bills TO service_role;

-- ============================================================
-- 2. get_mapping_account_id: extend with new fallbacks
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_mapping_account_id(org_id uuid, p_movement_type text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  v_mapped_id uuid;
BEGIN
  SELECT account_id INTO v_mapped_id
  FROM public.account_mappings
  WHERE organization_id = org_id AND movement_type = p_movement_type
  LIMIT 1;
  IF v_mapped_id IS NOT NULL THEN
    RETURN v_mapped_id;
  END IF;
  PERFORM public.ensure_default_accounts(org_id);
  IF p_movement_type = 'venta_efectivo_caja' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'venta_efectivo_ingreso' THEN
    RETURN public.get_account_id(org_id, 'ingreso', 'ventas');
  ELSIF p_movement_type = 'venta_credito_cartera' THEN
    RETURN public.get_account_id(org_id, 'activo', 'cobrar');
  ELSIF p_movement_type = 'venta_credito_ingreso' THEN
    RETURN public.get_account_id(org_id, 'ingreso', 'ventas');
  ELSIF p_movement_type = 'iva_recaudado' THEN
    RETURN public.get_account_id(org_id, 'pasivo', 'iva');
  ELSIF p_movement_type = 'cogs_costo' THEN
    RETURN public.get_account_id(org_id, 'gasto', 'costo');
  ELSIF p_movement_type = 'cogs_inventario' THEN
    RETURN public.get_account_id(org_id, 'activo', 'inventario');
  ELSIF p_movement_type = 'compra_inventario' THEN
    RETURN public.get_account_id(org_id, 'activo', 'inventario');
  ELSIF p_movement_type = 'compra_caja' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'recaudo_caja' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'recaudo_ingreso' THEN
    RETURN public.get_account_id(org_id, 'ingreso', 'cuota');
  ELSIF p_movement_type = 'caja_ingreso' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'caja_ingreso_contrapartida' THEN
    RETURN public.get_account_id(org_id, 'ingreso');
  ELSIF p_movement_type = 'caja_egreso' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'caja_egreso_contrapartida' THEN
    RETURN public.get_account_id(org_id, 'gasto');
  ELSIF p_movement_type = 'inventario_activo' THEN
    RETURN public.get_account_id(org_id, 'activo', 'inventario');
  ELSIF p_movement_type = 'salida_inventario_caja' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'venta_descuento' THEN
    RETURN public.get_account_id(org_id, 'ingreso', 'descuento');
  ELSIF p_movement_type = 'iva_desagregado' THEN
    RETURN public.get_account_id(org_id, 'pasivo', 'iva');
  ELSIF p_movement_type = 'retencion_impuestos' THEN
    RETURN public.get_account_id(org_id, 'pasivo', 'rete');
  ELSIF p_movement_type = 'fondo_imprevistos' THEN
    RETURN public.get_account_id(org_id, 'pasivo', 'imprevistos');
  ELSIF p_movement_type = 'fondo_imprevistos_contrapartida' THEN
    RETURN public.get_account_id(org_id, 'activo', 'caja');
  ELSIF p_movement_type = 'ajustes_cierre' THEN
    RETURN public.get_account_id(org_id, 'activo', NULL);
  ELSE
    RETURN NULL;
  END IF;
END $func$;

-- ============================================================
-- 3. post_supplier_bill
-- ============================================================
CREATE OR REPLACE FUNCTION public.post_supplier_bill(
  p_organization_id uuid,
  p_supplier_id uuid,
  p_bill_number text,
  p_bill_date date,
  p_due_date date,
  p_accounting_date date,
  p_expense_account_id uuid,
  p_vat_mode text,
  p_base_amount numeric,
  p_vat_amount numeric,
  p_withholding_pct numeric,
  p_notes text,
  p_support_url text,
  p_ocr_meta jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_base numeric;
  v_vat numeric;
  v_wh_pct numeric;
  v_wh numeric;
  v_total numeric;
  v_expense_acc uuid;
  v_vat_acc uuid;
  v_wh_acc uuid;
  v_payable_acc uuid;
  v_seq integer;
  v_bill_id uuid;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.third_parties
    WHERE id = p_supplier_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'El proveedor seleccionado no existe';
  END IF;

  IF public.is_period_outside_open(p_organization_id, p_accounting_date) THEN
    RAISE EXCEPTION 'La fecha contable % está fuera de los periodos abiertos. No se puede registrar la factura.', p_accounting_date;
  END IF;

  v_base := COALESCE(p_base_amount, 0);
  v_vat := COALESCE(p_vat_amount, 0);
  v_wh_pct := COALESCE(p_withholding_pct, 0);
  IF v_base < 0 OR v_vat < 0 OR v_wh_pct < 0 OR v_wh_pct > 100 THEN
    RAISE EXCEPTION 'Los valores de base, IVA y retención no son válidos';
  END IF;
  IF v_base + v_vat <= 0 THEN
    RAISE EXCEPTION 'El total de la factura debe ser mayor a cero';
  END IF;
  IF COALESCE(NULLIF(trim(p_bill_number), ''), '') = '' THEN
    RAISE EXCEPTION 'El número de factura del proveedor es obligatorio';
  END IF;

  IF p_vat_mode = 'desagregado' AND v_vat = 0 THEN
    RAISE EXCEPTION 'Con IVA desagregado debe indicar el valor del IVA';
  END IF;

  v_total := v_base + v_vat;
  v_wh := ROUND(v_base * v_wh_pct / 100.0, 2);
  IF v_wh >= v_total THEN
    RAISE EXCEPTION 'La retención no puede superar el total de la factura';
  END IF;

  v_expense_acc := COALESCE(
    p_expense_account_id,
    public.get_mapping_account_id(p_organization_id, 'caja_egreso_contrapartida')
  );
  IF v_expense_acc IS NULL THEN
    RAISE EXCEPTION 'Configure una cuenta de gastos o la cuenta del mapeo de egresos';
  END IF;

  IF p_vat_mode = 'desagregado' THEN
    v_vat_acc := public.get_mapping_account_id(p_organization_id, 'iva_desagregado');
    IF v_vat_acc IS NULL THEN
      RAISE EXCEPTION 'Configure la cuenta de IVA desagregado en el mapeo de cuentas';
    END IF;
  ELSE
    v_vat_acc := NULL;
  END IF;

  IF v_wh > 0 THEN
    v_wh_acc := public.get_mapping_account_id(p_organization_id, 'retencion_impuestos');
    IF v_wh_acc IS NULL THEN
      RAISE EXCEPTION 'Configure la cuenta de retenciones en el mapeo de cuentas';
    END IF;
  END IF;

  SELECT id INTO v_payable_acc
  FROM public.accounts
  WHERE organization_id = p_organization_id
    AND type = 'pasivo'
    AND (name ILIKE '%cuenta%pagar%' OR name ILIKE '%proveedor%' OR name ILIKE '%por pagar%')
  ORDER BY code
  LIMIT 1;
  IF v_payable_acc IS NULL THEN
    v_payable_acc := public.get_account_id(p_organization_id, 'pasivo', NULL);
  END IF;
  IF v_payable_acc IS NULL THEN
    RAISE EXCEPTION 'No existe una cuenta de pasivo para cuentas por pagar';
  END IF;

  v_seq := public.get_next_document_number(p_organization_id, 'FB');

  INSERT INTO public.supplier_bills (
    organization_id, supplier_id, bill_number, bill_date, due_date, accounting_date,
    expense_account_id, vat_mode, base_amount, vat_amount,
    withholding_pct, withholding_amount, total_amount,
    notes, support_url, ocr_meta, status
  ) VALUES (
    p_organization_id, p_supplier_id, trim(p_bill_number), p_bill_date, p_due_date, p_accounting_date,
    v_expense_acc, COALESCE(p_vat_mode, 'incluido'), v_base, v_vat,
    v_wh_pct, v_wh, v_total,
    NULLIF(trim(COALESCE(p_notes, '')), ''), p_support_url, p_ocr_meta, 'pendiente'
  )
  RETURNING id INTO v_bill_id;

  IF p_vat_mode = 'desagregado' THEN
    v_entry_id := public.post_journal_entry(
      p_organization_id,
      p_accounting_date,
      'Factura proveedor ' || trim(p_bill_number),
      'supplier_bill',
      v_bill_id,
      jsonb_build_array(
        jsonb_build_object('account_id', v_expense_acc, 'debit', v_base, 'credit', 0),
        jsonb_build_object('account_id', v_vat_acc, 'debit', v_vat, 'credit', 0),
        jsonb_build_object('account_id', v_payable_acc, 'debit', 0, 'credit', v_total - v_wh),
        jsonb_build_object('account_id', v_wh_acc, 'debit', 0, 'credit', v_wh)
      ),
      'FB',
      v_seq,
      p_supplier_id
    );
  ELSE
    v_entry_id := public.post_journal_entry(
      p_organization_id,
      p_accounting_date,
      'Factura proveedor ' || trim(p_bill_number),
      'supplier_bill',
      v_bill_id,
      jsonb_build_array(
        jsonb_build_object('account_id', v_expense_acc, 'debit', v_total, 'credit', 0),
        jsonb_build_object('account_id', v_payable_acc, 'debit', 0, 'credit', v_total - v_wh),
        jsonb_build_object('account_id', v_wh_acc, 'debit', 0, 'credit', v_wh)
      ),
      'FB',
      v_seq,
      p_supplier_id
    );
  END IF;

  UPDATE public.supplier_bills
  SET journal_entry_id = v_entry_id
  WHERE id = v_bill_id;

  RETURN jsonb_build_object(
    'id', v_bill_id,
    'total_amount', v_total,
    'withholding_amount', v_wh,
    'journal_entry_id', v_entry_id
  );
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.post_supplier_bill(uuid, uuid, text, date, date, date, uuid, text, numeric, numeric, numeric, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_supplier_bill(uuid, uuid, text, date, date, date, uuid, text, numeric, numeric, numeric, text, text, jsonb) TO authenticated;

-- ============================================================
-- 4. pay_supplier_bill
-- ============================================================
CREATE OR REPLACE FUNCTION public.pay_supplier_bill(
  p_organization_id uuid,
  p_bill_id uuid,
  p_payment_date date,
  p_payment_method_account_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_bill supplier_bills%ROWTYPE;
  v_payable_acc uuid;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  SELECT * INTO v_bill
  FROM public.supplier_bills
  WHERE id = p_bill_id AND organization_id = p_organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La factura del proveedor no existe';
  END IF;
  IF v_bill.status <> 'pendiente' THEN
    RAISE EXCEPTION 'Solo se pueden pagar facturas en estado pendiente';
  END IF;

  IF public.is_period_outside_open(p_organization_id, p_payment_date) THEN
    RAISE EXCEPTION 'La fecha de pago % está fuera de los periodos abiertos.', p_payment_date;
  END IF;

  IF p_payment_method_account_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.accounts
    WHERE id = p_payment_method_account_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'Seleccione una cuenta bancaria o de caja válida para el pago';
  END IF;

  SELECT id INTO v_payable_acc
  FROM public.accounts
  WHERE organization_id = p_organization_id
    AND type = 'pasivo'
    AND (name ILIKE '%cuenta%pagar%' OR name ILIKE '%proveedor%' OR name ILIKE '%por pagar%')
  ORDER BY code
  LIMIT 1;
  IF v_payable_acc IS NULL THEN
    v_payable_acc := public.get_account_id(p_organization_id, 'pasivo', NULL);
  END IF;

  v_entry_id := public.post_journal_entry(
    p_organization_id,
    p_payment_date,
    'Pago factura proveedor ' || v_bill.bill_number,
    'supplier_bill_payment',
    v_bill.id,
    jsonb_build_array(
      jsonb_build_object('account_id', v_payable_acc, 'debit', v_bill.total_amount - v_bill.withholding_amount, 'credit', 0),
      jsonb_build_object('account_id', p_payment_method_account_id, 'debit', 0, 'credit', v_bill.total_amount - v_bill.withholding_amount)
    ),
    'FBP',
    NULL,
    v_bill.supplier_id
  );

  UPDATE public.supplier_bills
  SET status = 'pagada', updated_at = now()
  WHERE id = v_bill.id;

  RETURN v_entry_id;
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.pay_supplier_bill(uuid, uuid, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_supplier_bill(uuid, uuid, date, uuid) TO authenticated;

-- ============================================================
-- 5. void_supplier_bill
-- ============================================================
CREATE OR REPLACE FUNCTION public.void_supplier_bill(p_organization_id uuid, p_bill_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_bill supplier_bills%ROWTYPE;
  v_payable_acc uuid;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  SELECT * INTO v_bill
  FROM public.supplier_bills
  WHERE id = p_bill_id AND organization_id = p_organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La factura del proveedor no existe';
  END IF;
  IF v_bill.status = 'pagada' THEN
    RAISE EXCEPTION 'No se puede anular una factura pagada. Registre un asiento de reversión.';
  END IF;
  IF v_bill.status = 'anulada' THEN
    RAISE EXCEPTION 'La factura ya está anulada';
  END IF;

  IF public.is_period_closed(p_organization_id, v_bill.accounting_date) THEN
    RAISE EXCEPTION 'La factura pertenece a un periodo cerrado o en revisión. Reabra el periodo para anularla.';
  END IF;

  SELECT id INTO v_payable_acc
  FROM public.accounts
  WHERE organization_id = p_organization_id
    AND type = 'pasivo'
    AND (name ILIKE '%cuenta%pagar%' OR name ILIKE '%proveedor%' OR name ILIKE '%por pagar%')
  ORDER BY code
  LIMIT 1;
  IF v_payable_acc IS NULL THEN
    v_payable_acc := public.get_account_id(p_organization_id, 'pasivo', NULL);
  END IF;

  v_entry_id := public.post_journal_entry(
    p_organization_id,
    CURRENT_DATE,
    'Anulación factura proveedor ' || v_bill.bill_number,
    'supplier_bill_void',
    v_bill.id,
    jsonb_build_array(
      jsonb_build_object('account_id', v_payable_acc, 'debit', v_bill.total_amount - v_bill.withholding_amount, 'credit', 0),
      jsonb_build_object('account_id', v_bill.expense_account_id, 'debit', 0, 'credit', v_bill.base_amount)
    ),
    'FBR',
    NULL,
    v_bill.supplier_id
  );

  UPDATE public.supplier_bills
  SET status = 'anulada', updated_at = now()
  WHERE id = v_bill.id;

  RETURN v_entry_id;
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.void_supplier_bill(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill(uuid, uuid) TO authenticated;
