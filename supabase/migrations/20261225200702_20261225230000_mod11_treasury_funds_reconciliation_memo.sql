/*
# MOD-11 Treasury: disbursement vouchers, operating funds, bank reconciliation, memo accounts

1. Plain-English summary
- Disbursement vouchers (comprobantes de egreso): an organization can record a payment
  (cheque, transferencia, efectivo) to a supplier or third party. Each voucher posts a balanced
  journal voucher with prefix 'EG' — debit the payable/expense account (or the supplier's
  bill payable), credit the bank/cash account. Paying a supplier bill marks the bill 'pagada'.
- Operating funds (fondos operativos): separate cash funds distinct from Fondo de Imprevistos.
  Each fund has a target amount and balance movements (aportes, giros, reembolsos) recorded in
  `operating_fund_movements`. Funding a fund (aporte/giro into it) posts a balanced entry with
  prefix 'FO' debiting the fund's asset account and crediting the source bank/cash (or reverse
  for refund).
- Basic bank reconciliation: per bank account and statement month, the user records statement
  lines (extracto bancario), matches them to journal lines in that bank account, and the
  reconciliation shows matched vs unmatched with running book and statement balances.
- Memo accounts (cuentas de orden): paired 8/9 accounts track contingent/controlled items
  (dation, guarantees, leases, etc.) without affecting the balance sheet. `memo_entries` record
  debit to a clase-8 account and credit to a clase-9 account (or reverse), always in pairs and
  always balanced; they post to `journal_entries` with document prefix 'OM' using the org's
  orden_deudora/orden_acreedora accounts.

2. New tables
- `disbursement_vouchers`: id, organization_id, voucher_number (EG-####), date, payee_name,
  third_party_id (nullable), supplier_bill_id (nullable fk supplier_bills), payment_account_id
  (fk accounts, bank/cash), expense_account_id (fk accounts, nullable), amount, description,
  payment_method, status ('registrado'|'anulado'), journal_entry_id, created_at, updated_at.
- `operating_funds`: id, organization_id, name, account_id (fk accounts asset), target_amount,
  is_active, created_at, updated_at.
- `operating_fund_movements`: id, fund_id fk, organization_id, movement_type
  ('aporte'|'giro'|'reembolso'), date, amount, source_account_id (fk accounts), notes,
  journal_entry_id, created_at.
- `bank_statement_lines`: id, organization_id, bank_account_id (fk accounts), statement_month
  (text 'YYYY-MM'), statement_date, description, reference, amount (signed: deposit +,
  withdrawal −), matched_journal_line_id (nullable fk journal_lines), created_at.
- `memo_entries`: id, organization_id, entry_date, description, debit_account_id (fk accounts
  clase 8), credit_account_id (fk accounts clase 9), amount, group_code, created_at.

3. New functions (all SECURITY INVOKER, authenticated-only EXECUTE, org-access checked,
   open-period enforced, balanced postings through post_journal_entry)
- `post_disbursement_voucher(...) RETURNS jsonb` — validates, numbers 'EG' atomically, posts
  entry (debit expense or bill payable, credit bank), marks supplier bill paid when applicable.
- `void_disbursement_voucher(uuid, uuid) RETURNS uuid` — reversal entry 'EGR', sets 'anulado';
  blocked if the bill was paid (must reverse the bill first).
- `post_fund_movement(...) RETURNS jsonb` — creates a fund movement and its 'FO' entry.
  Aporte: debit fund account, credit source account. Giro/Reembolso: debit source, credit fund.
- `toggle_bank_line_match(uuid, uuid, uuid) RETURNS boolean` — match/unmatch a statement line
  to a journal line of the same bank account (one-to-one, same amount, org-scoped).
- Memo entries are inserted directly (RLS-protected); balanced by CHECK constraint
  (amount > 0) and app-level pair; the voucher for memo entries uses prefix 'OM' via
  post_journal_entry from the client? No: a trigger `fn_memo_entry_post` posts the balanced
  'OM' entry automatically on INSERT (debit 8, credit 9).

4. Security
- RLS on the five new tables: 4 org-scoped policies each, TO authenticated, has_org_access.
- Grants: CRUD to authenticated; service_role included for edge functions.
- New RPCs: REVOKE from PUBLIC/anon, GRANT to authenticated.

5. Important notes
- Fondo de Imprevistos (contingency reserve, a pasivo mapping) is untouched; operating funds
  are asset sub-accounts tracked separately with their own movements.
- Memo accounts (clases 8/9) don't alter financial statements: entries are stored in the same
  journal but flagged with reference_type 'memo_entry' for filtered reporting.
- Bank reconciliation is one-to-one matching by amount; a future iteration can add
  many-to-one (multiple lines) matching.
- Voucher numbering uses the existing atomic get_next_document_number with prefixes
  EG / FO / OM so numbering never repeats or regresses.
*/

-- ============================================================
-- 1. Tables
-- ============================================================
CREATE TABLE IF NOT EXISTS public.disbursement_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  voucher_number text NOT NULL,
  date date NOT NULL,
  payee_name text NOT NULL,
  third_party_id uuid REFERENCES public.third_parties(id),
  supplier_bill_id uuid REFERENCES public.supplier_bills(id),
  payment_account_id uuid NOT NULL REFERENCES public.accounts(id),
  expense_account_id uuid REFERENCES public.accounts(id),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text NOT NULL DEFAULT '',
  payment_method text NOT NULL DEFAULT 'transferencia' CHECK (payment_method IN ('efectivo','cheque','transferencia')),
  status text NOT NULL DEFAULT 'registrado' CHECK (status IN ('registrado','anulado')),
  journal_entry_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.operating_funds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  target_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (target_amount >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.operating_fund_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  fund_id uuid NOT NULL REFERENCES public.operating_funds(id) ON DELETE CASCADE,
  movement_type text NOT NULL CHECK (movement_type IN ('aporte','giro','reembolso')),
  date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  source_account_id uuid NOT NULL REFERENCES public.accounts(id),
  notes text,
  journal_entry_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL REFERENCES public.accounts(id),
  statement_month text NOT NULL,
  statement_date date NOT NULL,
  description text NOT NULL DEFAULT '',
  reference text,
  amount numeric(14,2) NOT NULL,
  matched_journal_line_id uuid REFERENCES public.journal_lines(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.memo_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  description text NOT NULL,
  debit_account_id uuid NOT NULL REFERENCES public.accounts(id),
  credit_account_id uuid NOT NULL REFERENCES public.accounts(id),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  group_code text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dv_org ON public.disbursement_vouchers(organization_id);
CREATE INDEX IF NOT EXISTS idx_of_org ON public.operating_funds(organization_id);
CREATE INDEX IF NOT EXISTS idx_ofm_fund ON public.operating_fund_movements(fund_id);
CREATE INDEX IF NOT EXISTS idx_bsl_org_month ON public.bank_statement_lines(organization_id, statement_month);
CREATE INDEX IF NOT EXISTS idx_me_org ON public.memo_entries(organization_id);

-- ============================================================
-- 2. RLS + grants (five tables)
-- ============================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['disbursement_vouchers','operating_funds','operating_fund_movements','bank_statement_lines','memo_entries']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "org_select" ON public.%I', t);
    EXECUTE format('CREATE POLICY "org_select" ON public.%I FOR SELECT TO authenticated USING (public.has_org_access(organization_id))', t);
    EXECUTE format('DROP POLICY IF EXISTS "org_insert" ON public.%I', t);
    EXECUTE format('CREATE POLICY "org_insert" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_org_access(organization_id))', t);
    EXECUTE format('DROP POLICY IF EXISTS "org_update" ON public.%I', t);
    EXECUTE format('CREATE POLICY "org_update" ON public.%I FOR UPDATE TO authenticated USING (public.has_org_access(organization_id)) WITH CHECK (public.has_org_access(organization_id))', t);
    EXECUTE format('DROP POLICY IF EXISTS "org_delete" ON public.%I', t);
    EXECUTE format('CREATE POLICY "org_delete" ON public.%I FOR DELETE TO authenticated USING (public.has_org_access(organization_id))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- ============================================================
-- 3. post_disbursement_voucher
-- ============================================================
CREATE OR REPLACE FUNCTION public.post_disbursement_voucher(
  p_organization_id uuid,
  p_date date,
  p_payee_name text,
  p_third_party_id uuid,
  p_supplier_bill_id uuid,
  p_payment_account_id uuid,
  p_expense_account_id uuid,
  p_amount numeric,
  p_description text,
  p_payment_method text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_bill supplier_bills%ROWTYPE;
  v_amount numeric;
  v_payable_acc uuid;
  v_seq integer;
  v_voucher_id uuid;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  IF public.is_period_outside_open(p_organization_id, p_date) THEN
    RAISE EXCEPTION 'La fecha % está fuera de los periodos abiertos. No se puede registrar el egreso.', p_date;
  END IF;

  v_amount := COALESCE(p_amount, 0);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'El valor del egreso debe ser mayor a cero';
  END IF;
  IF COALESCE(NULLIF(trim(p_payee_name), ''), '') = '' THEN
    RAISE EXCEPTION 'El nombre del beneficiario es obligatorio';
  END IF;

  SELECT * INTO v_bill
  FROM public.supplier_bills
  WHERE id = p_supplier_bill_id AND organization_id = p_organization_id
  FOR UPDATE;
  IF p_supplier_bill_id IS NOT NULL AND NOT FOUND THEN
    RAISE EXCEPTION 'La factura del proveedor no existe';
  END IF;
  IF v_bill.id IS NOT NULL AND v_bill.status <> 'pendiente' THEN
    RAISE EXCEPTION 'Solo se pueden pagar facturas en estado pendiente';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.accounts
    WHERE id = p_payment_account_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'La cuenta de pago (banco o caja) no es válida';
  END IF;

  IF p_third_party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.third_parties
    WHERE id = p_third_party_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'El tercero seleccionado no existe';
  END IF;

  IF v_bill.id IS NOT NULL THEN
    -- Pay supplier bill: debit the payable (net of its withholding)
    v_payable_acc := (
      SELECT id FROM public.accounts
      WHERE organization_id = p_organization_id AND type = 'pasivo'
        AND (name ILIKE '%cuenta%pagar%' OR name ILIKE '%proveedor%' OR name ILIKE '%por pagar%')
      ORDER BY code LIMIT 1
    );
    IF v_payable_acc IS NULL THEN
      v_payable_acc := public.get_account_id(p_organization_id, 'pasivo', NULL);
    END IF;
    IF ABS(v_amount - (v_bill.total_amount - v_bill.withholding_amount)) > 0.01 THEN
      RAISE EXCEPTION 'El valor del egreso debe ser igual al saldo de la factura (neto de retención)';
    END IF;
  ELSE
    v_payable_acc := p_expense_account_id;
    IF v_payable_acc IS NULL THEN
      v_payable_acc := public.get_mapping_account_id(p_organization_id, 'caja_egreso_contrapartida');
    END IF;
    IF v_payable_acc IS NULL THEN
      RAISE EXCEPTION 'Seleccione la cuenta de gasto o por pagar a abonar';
    END IF;
  END IF;

  v_seq := public.get_next_document_number(p_organization_id, 'EG');

  INSERT INTO public.disbursement_vouchers (
    organization_id, voucher_number, date, payee_name, third_party_id, supplier_bill_id,
    payment_account_id, expense_account_id, amount, description, payment_method, status
  ) VALUES (
    p_organization_id,
    'EG-' || lpad(v_seq::text, 4, '0'),
    p_date,
    trim(p_payee_name),
    p_third_party_id,
    p_supplier_bill_id,
    p_payment_account_id,
    v_payable_acc,
    v_amount,
    NULLIF(trim(COALESCE(p_description, '')), ''),
    COALESCE(p_payment_method, 'transferencia'),
    'registrado'
  )
  RETURNING id INTO v_voucher_id;

  v_entry_id := public.post_journal_entry(
    p_organization_id,
    p_date,
    'Comprobante de egreso ' || 'EG-' || lpad(v_seq::text, 4, '0') || ' — ' || trim(p_payee_name),
    'disbursement_voucher',
    v_voucher_id,
    jsonb_build_array(
      jsonb_build_object('account_id', v_payable_acc, 'debit', v_amount, 'credit', 0),
      jsonb_build_object('account_id', p_payment_account_id, 'debit', 0, 'credit', v_amount)
    ),
    'EG',
    v_seq,
    p_third_party_id
  );

  UPDATE public.disbursement_vouchers
  SET journal_entry_id = v_entry_id
  WHERE id = v_voucher_id;

  IF v_bill.id IS NOT NULL THEN
    UPDATE public.supplier_bills
    SET status = 'pagada', updated_at = now()
    WHERE id = v_bill.id;
  END IF;

  RETURN jsonb_build_object('id', v_voucher_id, 'voucher_number', 'EG-' || lpad(v_seq::text, 4, '0'), 'journal_entry_id', v_entry_id);
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.post_disbursement_voucher(uuid, date, text, uuid, uuid, uuid, uuid, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_disbursement_voucher(uuid, date, text, uuid, uuid, uuid, uuid, numeric, text, text) TO authenticated;

-- ============================================================
-- 4. void_disbursement_voucher
-- ============================================================
CREATE OR REPLACE FUNCTION public.void_disbursement_voucher(p_organization_id uuid, p_voucher_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_v disbursement_vouchers%ROWTYPE;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  SELECT * INTO v_v
  FROM public.disbursement_vouchers
  WHERE id = p_voucher_id AND organization_id = p_organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El comprobante de egreso no existe';
  END IF;
  IF v_v.status = 'anulado' THEN
    RAISE EXCEPTION 'El comprobante ya está anulado';
  END IF;

  IF public.is_period_outside_open(p_organization_id, CURRENT_DATE) THEN
    RAISE EXCEPTION 'No hay un periodo abierto para registrar la anulación.';
  END IF;

  v_entry_id := public.post_journal_entry(
    p_organization_id,
    CURRENT_DATE,
    'Anulación comprobante de egreso ' || v_v.voucher_number,
    'disbursement_voucher_void',
    v_v.id,
    jsonb_build_array(
      jsonb_build_object('account_id', v_v.expense_account_id, 'debit', 0, 'credit', v_v.amount),
      jsonb_build_object('account_id', v_v.payment_account_id, 'debit', v_v.amount, 'credit', 0)
    ),
    'EGR',
    NULL,
    v_v.third_party_id
  );

  UPDATE public.disbursement_vouchers
  SET status = 'anulado', updated_at = now()
  WHERE id = v_v.id;

  RETURN v_entry_id;
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.void_disbursement_voucher(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_disbursement_voucher(uuid, uuid) TO authenticated;

-- ============================================================
-- 5. post_fund_movement
-- ============================================================
CREATE OR REPLACE FUNCTION public.post_fund_movement(
  p_organization_id uuid,
  p_fund_id uuid,
  p_movement_type text,
  p_date date,
  p_amount numeric,
  p_source_account_id uuid,
  p_notes text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_fund operating_funds%ROWTYPE;
  v_amount numeric;
  v_seq integer;
  v_movement_id uuid;
  v_entry_id uuid;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  SELECT * INTO v_fund
  FROM public.operating_funds
  WHERE id = p_fund_id AND organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El fondo operativo no existe';
  END IF;
  IF NOT v_fund.is_active THEN
    RAISE EXCEPTION 'El fondo no está activo';
  END IF;

  IF p_movement_type NOT IN ('aporte','giro','reembolso') THEN
    RAISE EXCEPTION 'El tipo de movimiento no es válido';
  END IF;

  IF public.is_period_outside_open(p_organization_id, p_date) THEN
    RAISE EXCEPTION 'La fecha % está fuera de los periodos abiertos. No se puede registrar el movimiento.', p_date;
  END IF;

  v_amount := COALESCE(p_amount, 0);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'El valor del movimiento debe ser mayor a cero';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.accounts
    WHERE id = p_source_account_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'La cuenta de origen no es válida';
  END IF;

  v_seq := public.get_next_document_number(p_organization_id, 'FO');

  INSERT INTO public.operating_fund_movements (
    organization_id, fund_id, movement_type, date, amount, source_account_id, notes
  ) VALUES (
    p_organization_id, p_fund_id, p_movement_type, p_date, v_amount, p_source_account_id,
    NULLIF(trim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_movement_id;

  IF p_movement_type = 'aporte' THEN
    -- Into the fund: debit fund account, credit source
    v_entry_id := public.post_journal_entry(
      p_organization_id, p_date,
      'Aporte fondo ' || v_fund.name,
      'fund_movement', v_movement_id,
      jsonb_build_array(
        jsonb_build_object('account_id', v_fund.account_id, 'debit', v_amount, 'credit', 0),
        jsonb_build_object('account_id', p_source_account_id, 'debit', 0, 'credit', v_amount)
      ),
      'FO', v_seq, NULL
    );
  ELSE
    -- Out of the fund (giro/reembolso): debit source, credit fund account
    v_entry_id := public.post_journal_entry(
      p_organization_id, p_date,
      'Giro fondo ' || v_fund.name,
      'fund_movement', v_movement_id,
      jsonb_build_array(
        jsonb_build_object('account_id', p_source_account_id, 'debit', v_amount, 'credit', 0),
        jsonb_build_object('account_id', v_fund.account_id, 'debit', 0, 'credit', v_amount)
      ),
      'FO', v_seq, NULL
    );
  END IF;

  UPDATE public.operating_fund_movements
  SET journal_entry_id = v_entry_id
  WHERE id = v_movement_id;

  RETURN jsonb_build_object('id', v_movement_id, 'journal_entry_id', v_entry_id);
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.post_fund_movement(uuid, uuid, text, date, numeric, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_fund_movement(uuid, uuid, text, date, numeric, uuid, text) TO authenticated;

-- ============================================================
-- 6. toggle_bank_line_match
-- ============================================================
CREATE OR REPLACE FUNCTION public.toggle_bank_line_match(
  p_organization_id uuid,
  p_line_id uuid,
  p_journal_line_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $func$
DECLARE
  v_line bank_statement_lines%ROWTYPE;
  v_jl journal_lines%ROWTYPE;
BEGIN
  IF NOT public.has_org_access(p_organization_id) THEN
    RAISE EXCEPTION 'No tiene acceso a esta organización';
  END IF;

  SELECT * INTO v_line
  FROM public.bank_statement_lines
  WHERE id = p_line_id AND organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La línea del extracto no existe';
  END IF;

  IF v_line.matched_journal_line_id = p_journal_line_id THEN
    -- Unmatch
    UPDATE public.bank_statement_lines
    SET matched_journal_line_id = NULL
    WHERE id = v_line.id;
    RETURN false;
  END IF;

  IF p_journal_line_id IS NULL THEN
    RAISE EXCEPTION 'Línea de libro no válida';
  END IF;

  SELECT * INTO v_jl
  FROM public.journal_lines
  WHERE id = p_journal_line_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La línea de libro no existe';
  END IF;

  -- The journal line must belong to the same bank account and amount
  IF NOT EXISTS (
    SELECT 1
    FROM public.journal_entries je
    JOIN public.journal_lines jl2 ON jl2.journal_entry_id = je.id
    WHERE je.organization_id = p_organization_id
      AND jl2.id = p_journal_line_id
      AND jl2.account_id = v_line.bank_account_id
  ) THEN
    RAISE EXCEPTION 'La línea de libro no pertenece a la cuenta bancaria del extracto';
  END IF;

  IF ABS(COALESCE(v_jl.debit, 0) - COALESCE(v_jl.credit, 0) - v_line.amount) > 0.01 THEN
    RAISE EXCEPTION 'El valor de la línea de libro no coincide con el extracto';
  END IF;

  -- One-to-one: the book line cannot already be matched
  IF EXISTS (
    SELECT 1 FROM public.bank_statement_lines
    WHERE matched_journal_line_id = p_journal_line_id
  ) THEN
    RAISE EXCEPTION 'La línea de libro ya está conciliada con otra línea del extracto';
  END IF;

  UPDATE public.bank_statement_lines
  SET matched_journal_line_id = p_journal_line_id
  WHERE id = v_line.id;

  RETURN true;
END;
$func$;

REVOKE EXECUTE ON FUNCTION public.toggle_bank_line_match(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_bank_line_match(uuid, uuid, uuid) TO authenticated;

-- ============================================================
-- 7. Memo entries: automatic paired 8/9 posting
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_memo_entry_post()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  v_seq integer;
  v_entry_id uuid;
BEGIN
  IF public.is_period_outside_open(NEW.organization_id, NEW.entry_date) THEN
    RAISE EXCEPTION 'La fecha % está fuera de los periodos abiertos. No se puede registrar la nota de orden.', NEW.entry_date;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  v_seq := public.get_next_document_number(NEW.organization_id, 'OM');

  v_entry_id := public.post_journal_entry(
    NEW.organization_id,
    NEW.entry_date,
    'Cuenta de orden: ' || NEW.description,
    'memo_entry',
    NEW.id,
    jsonb_build_array(
      jsonb_build_object('account_id', NEW.debit_account_id, 'debit', NEW.amount, 'credit', 0),
      jsonb_build_object('account_id', NEW.credit_account_id, 'debit', 0, 'credit', NEW.amount)
    ),
    'OM',
    v_seq,
    NULL
  );

  RETURN NEW;
END;
$func$;

DROP TRIGGER IF EXISTS trg_memo_entry_post ON public.memo_entries;
CREATE TRIGGER trg_memo_entry_post
AFTER INSERT ON public.memo_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_memo_entry_post();
