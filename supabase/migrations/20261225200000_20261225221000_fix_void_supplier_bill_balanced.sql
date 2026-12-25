/*
# Fix void_supplier_bill: balanced reversal + explicit date

1. Plain-English summary
- The reversal voucher for a supplier bill now mirrors the original posting exactly, so it is
  always balanced:
  - Incluido mode: debit payable (total - withholding), debit withholding account (if any),
    credit expense account for the full total (base + VAT).
  - Desagregado mode: debit payable (total - withholding), debit withholding account (if any),
    credit expense account for the base and the VAT recoverable account for the VAT.
- Takes an explicit reversal date (must fall inside an open accounting period, enforced by the
  entry guard), instead of always using today.

2. Modified functions
- `void_supplier_bill`: new parameter p_date; balanced reversal lines per VAT mode.

3. Security
- No changes to tables, RLS, or grants beyond the function EXECUTE grant (re-granted).
*/

CREATE OR REPLACE FUNCTION public.void_supplier_bill(p_organization_id uuid, p_bill_id uuid, p_date date DEFAULT CURRENT_DATE)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_bill supplier_bills%ROWTYPE;
  v_payable_acc uuid;
  v_wh_acc uuid;
  v_vat_acc uuid;
  v_lines jsonb;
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

  IF public.is_period_outside_open(p_organization_id, p_date) THEN
    RAISE EXCEPTION 'La fecha de anulación % está fuera de los periodos abiertos.', p_date;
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

  v_lines := jsonb_build_array(
    jsonb_build_object('account_id', v_payable_acc, 'debit', v_bill.total_amount - v_bill.withholding_amount, 'credit', 0)
  );

  IF v_bill.withholding_amount > 0 THEN
    v_wh_acc := public.get_mapping_account_id(p_organization_id, 'retencion_impuestos');
    IF v_wh_acc IS NULL THEN
      RAISE EXCEPTION 'Configure la cuenta de retenciones en el mapeo de cuentas';
    END IF;
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account_id', v_wh_acc, 'debit', v_bill.withholding_amount, 'credit', 0)
    );
  END IF;

  IF v_bill.vat_mode = 'desagregado' THEN
    v_vat_acc := public.get_mapping_account_id(p_organization_id, 'iva_desagregado');
    IF v_vat_acc IS NULL THEN
      RAISE EXCEPTION 'Configure la cuenta de IVA desagregado en el mapeo de cuentas';
    END IF;
    v_lines := v_lines
      || jsonb_build_array(jsonb_build_object('account_id', v_bill.expense_account_id, 'debit', 0, 'credit', v_bill.base_amount))
      || jsonb_build_array(jsonb_build_object('account_id', v_vat_acc, 'debit', 0, 'credit', v_bill.vat_amount));
  ELSE
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account_id', v_bill.expense_account_id, 'debit', 0, 'credit', v_bill.total_amount)
    );
  END IF;

  v_entry_id := public.post_journal_entry(
    p_organization_id,
    p_date,
    'Anulación factura proveedor ' || v_bill.bill_number,
    'supplier_bill_void',
    v_bill.id,
    v_lines,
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

REVOKE EXECUTE ON FUNCTION public.void_supplier_bill(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill(uuid, uuid, date) TO authenticated;
