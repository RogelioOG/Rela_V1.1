/*
# Journal entry integrity guards (double entry, third parties, periods, numbering)

1. Plain-English summary
- Makes the database itself enforce accounting invariants for journal vouchers, so no screen or
  integration can save broken accounting records:
  - Manual journal entries (created/edited from Asientos Contables) must be balanced
    (total debits = total credits) and every line must have a third party (NIT) assigned.
  - Entries that belong to a CLOSED accounting period can no longer be edited or deleted, and
    their lines cannot be modified either. To fix a closed-period entry the user must reopen the
    period (Gestionar Periodos) or post a reversal entry in the current period.
  - Every new entry must use a document prefix configured for the organization, and its
    consecutive number can never be equal to or lower than the last recorded number for that
    prefix, preventing duplicate or back-dated numbering.
- Automated flows (invoices, receipts, cash entries) already post balanced vouchers and are
  numbered atomically, so they are not affected by the manual-entry balance/third-party rules.

2. New trigger functions and triggers
- `fn_validate_manual_entry_line` + row trigger on `journal_lines` (INSERT/UPDATE):
  rejects lines of manual entries without third party, with zero value, or with both debit and
  credit filled.
- `fn_validate_manual_entry_balance` + deferred constraint trigger on `journal_lines`
  (INSERT/UPDATE/DELETE): after each change, re-checks the whole manual entry so totals match
  within one centavo and the entry actually moves value.
- `fn_guard_journal_entry_period` + trigger on `journal_entries` (BEFORE UPDATE/DELETE):
  blocks editing or deleting an entry dated inside a closed period, and blocks moving an entry
  into a closed period. Raises Spanish error messages.
- `fn_guard_journal_line_period` + trigger on `journal_lines` (BEFORE UPDATE/DELETE):
  blocks direct line edits/deletes when the parent entry's period is closed.
- `fn_validate_journal_entry_doc` + trigger on `journal_entries` (BEFORE INSERT):
  validates the document prefix exists in `accounting_documents` and that the new
  `document_number` is strictly greater than the last recorded number for that prefix.

3. Modified functions
- `get_next_document_number`: now returns the greatest of the configured next_consecutive and
  (last used number + 1), so numbering can never go backwards even if the configuration was
  edited down or two screens held stale values.

4. Security
- No new tables, no RLS changes. Trigger functions are SECURITY DEFINER with a fixed
  search_path and are only invoked by the triggers (not callable as RPCs).

5. Important notes
- Existing entries are not re-validated; the guards apply to new changes only.
- If a save is rejected, the UI shows the Spanish error message raised by these guards.
*/

-- ============================================================
-- 1. Manual entry line validation (third party + single side + non-zero)
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_validate_manual_entry_line()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entry_id uuid;
  v_is_manual boolean;
BEGIN
  v_entry_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.journal_entry_id ELSE NEW.journal_entry_id END;
  SELECT is_manual INTO v_is_manual FROM public.journal_entries WHERE id = v_entry_id;
  IF COALESCE(v_is_manual, false) THEN
    IF NEW.third_party_id IS NULL THEN
      RAISE EXCEPTION 'Cada línea del asiento manual debe tener un tercero (NIT) asignado';
    END IF;
    IF COALESCE(NEW.debit, 0) = 0 AND COALESCE(NEW.credit, 0) = 0 THEN
      RAISE EXCEPTION 'Cada línea del asiento manual debe tener un valor en débito o en crédito';
    END IF;
    IF COALESCE(NEW.debit, 0) > 0 AND COALESCE(NEW.credit, 0) > 0 THEN
      RAISE EXCEPTION 'Una línea no puede tener débito y crédito al mismo tiempo';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_manual_entry_line_validation ON public.journal_lines;
CREATE TRIGGER trg_manual_entry_line_validation
BEFORE INSERT OR UPDATE ON public.journal_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_manual_entry_line();

-- ============================================================
-- 2. Manual entry balance (deferred, validates the entry as a whole)
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_validate_manual_entry_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entry_id uuid;
  v_is_manual boolean;
  v_debit numeric;
  v_credit numeric;
  v_missing_tp integer;
BEGIN
  v_entry_id := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
  SELECT is_manual INTO v_is_manual FROM public.journal_entries WHERE id = v_entry_id;
  IF NOT COALESCE(v_is_manual, false) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
  INTO v_debit, v_credit
  FROM public.journal_lines
  WHERE journal_entry_id = v_entry_id;

  IF ABS(v_debit - v_credit) > 0.01 THEN
    RAISE EXCEPTION 'El asiento manual no está balanceado: débitos % ≠ créditos %', v_debit, v_credit;
  END IF;

  IF v_debit = 0 THEN
    RAISE EXCEPTION 'El asiento manual debe mover valor: los totales de débito y crédito deben ser mayores que cero';
  END IF;

  SELECT COUNT(*) INTO v_missing_tp
  FROM public.journal_lines
  WHERE journal_entry_id = v_entry_id AND third_party_id IS NULL;

  IF v_missing_tp > 0 THEN
    RAISE EXCEPTION 'Todas las líneas del asiento manual deben tener un tercero asignado';
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;

CREATE CONSTRAINT TRIGGER trg_manual_entry_balance
AFTER INSERT OR UPDATE OR DELETE ON public.journal_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_manual_entry_balance();

-- ============================================================
-- 3. Closed-period guards on entries
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_guard_journal_entry_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.is_period_closed(OLD.organization_id, OLD.date) THEN
      RAISE EXCEPTION 'No se puede eliminar el asiento: pertenece a un periodo contable cerrado. Reabra el periodo o registre un asiento de reversión.';
    END IF;
    RETURN OLD;
  END IF;

  IF public.is_period_closed(OLD.organization_id, OLD.date) THEN
    RAISE EXCEPTION 'No se puede editar el asiento: pertenece a un periodo contable cerrado. Reabra el periodo o registre un asiento de reversión.';
  END IF;

  IF NEW.date <> OLD.date AND public.is_period_closed(NEW.organization_id, NEW.date) THEN
    RAISE EXCEPTION 'No se puede mover el asiento a un periodo contable cerrado.';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_journal_entry_period_guard ON public.journal_entries;
CREATE TRIGGER trg_journal_entry_period_guard
BEFORE UPDATE OR DELETE ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_journal_entry_period();

-- ============================================================
-- 4. Closed-period guards on lines
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_guard_journal_line_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_date date;
BEGIN
  SELECT organization_id, date INTO v_org_id, v_date
  FROM public.journal_entries
  WHERE id = COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);

  IF v_org_id IS NOT NULL AND public.is_period_closed(v_org_id, v_date) THEN
    RAISE EXCEPTION 'No se puede modificar una línea de un asiento con periodo contable cerrado.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END $$;

DROP TRIGGER IF EXISTS trg_journal_line_period_guard ON public.journal_lines;
CREATE TRIGGER trg_journal_line_period_guard
BEFORE UPDATE OR DELETE ON public.journal_lines
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_journal_line_period();

-- ============================================================
-- 5. Document prefix + sequence validation on insert
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_validate_journal_entry_doc()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc_type text;
  v_last integer;
BEGIN
  v_doc_type := COALESCE(NULLIF(trim(NEW.document_type), ''), 'NT');

  IF NOT EXISTS (
    SELECT 1 FROM public.accounting_documents
    WHERE organization_id = NEW.organization_id AND prefix = v_doc_type
  ) THEN
    RAISE EXCEPTION 'El prefijo de documento % no está configurado para la organización', v_doc_type;
  END IF;

  IF NEW.document_number IS NOT NULL THEN
    SELECT COALESCE(MAX(document_number), 0) INTO v_last
    FROM public.journal_entries
    WHERE organization_id = NEW.organization_id
      AND document_type = v_doc_type
      AND document_number IS NOT NULL;

    IF NEW.document_number <= v_last THEN
      RAISE EXCEPTION 'El consecutivo % del documento % no es válido: debe ser mayor al último registrado (%)',
        NEW.document_number, v_doc_type, v_last;
    END IF;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_journal_entry_doc_validation ON public.journal_entries;
CREATE TRIGGER trg_journal_entry_doc_validation
BEFORE INSERT ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.fn_validate_journal_entry_doc();

-- ============================================================
-- 6. get_next_document_number never returns a number at or below the last used one
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_next_document_number(p_org_id uuid, p_prefix text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  v_doc RECORD;
  v_number integer;
BEGIN
  SELECT id, next_consecutive INTO v_doc
  FROM public.accounting_documents
  WHERE organization_id = p_org_id AND prefix = p_prefix
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.accounting_documents (organization_id, prefix, label, next_consecutive)
    VALUES (p_org_id, p_prefix, p_prefix, 2)
    ON CONFLICT (organization_id, prefix) DO UPDATE SET next_consecutive = accounting_documents.next_consecutive
    RETURNING next_consecutive - 1 INTO v_number;
    RETURN v_number;
  END IF;

  SELECT GREATEST(
    v_doc.next_consecutive,
    COALESCE((
      SELECT MAX(document_number)
      FROM public.journal_entries
      WHERE organization_id = p_org_id
        AND document_type = p_prefix
        AND document_number IS NOT NULL
    ), 0) + 1
  )
  INTO v_number;

  UPDATE public.accounting_documents
  SET next_consecutive = v_number + 1, updated_at = now()
  WHERE id = v_doc.id;

  RETURN v_number;
END $func$;
