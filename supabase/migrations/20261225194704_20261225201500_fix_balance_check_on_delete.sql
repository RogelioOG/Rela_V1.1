/*
# Fix: skip manual-entry balance check on line DELETE

1. Plain-English summary
- The balance validator added for manual journal entries incorrectly fired when lines were
  deleted (entry edit flow deletes all lines before re-inserting; deleting an entry cascades to
  its lines). At that moment the entry temporarily has no lines and the validator rejected the
  operation. Deletions now skip the balance check; inserts and updates still validate that the
  entry is balanced, moves value, and every line has a third party.

2. Modified functions
- `fn_validate_manual_entry_balance`: returns early for DELETE operations.

3. Security
- No changes to tables, RLS, or grants.
*/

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
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  v_entry_id := NEW.journal_entry_id;
  SELECT is_manual INTO v_is_manual FROM public.journal_entries WHERE id = v_entry_id;
  IF NOT COALESCE(v_is_manual, false) THEN
    RETURN NEW;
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

  RETURN NEW;
END $$;
