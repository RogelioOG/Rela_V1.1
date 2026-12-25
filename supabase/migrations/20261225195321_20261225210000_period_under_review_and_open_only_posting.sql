/*
# Accounting period status "En Revisión" + posting only inside open periods

1. Plain-English summary
- Adds a third accounting period status, "en_revision" (Under Review), between Open and Closed.
  An under-review period behaves like a closed one for posting: no new journal entries can be
  created or edited with dates inside it, and its existing entries cannot be modified. Only an
  explicitly "open" period accepts postings.
- Blocks posting on dates that fall outside any open period. Previously the system only checked
  whether a date was inside a *closed* period, so a date in a month with no period created at
  all was silently allowed. Now the entry date must fall inside a period whose status is
  exactly 'open'.
- The receipt flow (save_receipt) and the manual journal screen share these guards, so both
  reject dates outside open periods with a Spanish error message.

2. Modified tables
- `accounting_periods`: the status CHECK constraint now allows 'open' | 'en_revision' | 'closed'.
  Existing rows keep their current status.

3. Modified functions
- `is_period_outside_open(p_org_id, p_date)` (NEW): returns true when the date does not fall
  inside a period with status 'open'. Replaces the old closed-only check for posting rules.
- `is_period_closed(p_org_id, p_date)` (KEPT, unchanged behaviour): still reports whether the
  date is inside a closed period; now also treats 'en_revision' as closed so existing
  closed-period guards (edit/delete locks, receipt RPC) automatically cover under-review
  periods too.
- `fn_guard_journal_entry_period`: before insert/update, rejects dates outside open periods;
  on update/delete, keeps blocking entries whose date is inside a closed or under-review period.
- `fn_validate_journal_entry_doc`: unchanged.

4. Security
- No new tables, no RLS changes, no grant changes.

5. Important notes
- Under-review periods can be reopened (back to 'open') or closed from "Gestionar Periodos".
- The UI period badge and actions are updated in the app code to show the new status.
*/

-- 1. Allow the new status value
ALTER TABLE public.accounting_periods DROP CONSTRAINT accounting_periods_status_check;
ALTER TABLE public.accounting_periods
  ADD CONSTRAINT accounting_periods_status_check
  CHECK (status IN ('open', 'en_revision', 'closed'));

-- 2. is_period_closed: closed OR under review blocks modifications
CREATE OR REPLACE FUNCTION public.is_period_closed(p_org_id uuid, p_date date)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.accounting_periods
    WHERE organization_id = p_org_id
      AND status IN ('closed', 'en_revision')
      AND p_date >= start_date
      AND p_date <= end_date
  );
$$;

-- 3. New helper: date must fall inside an OPEN period to allow posting
CREATE OR REPLACE FUNCTION public.is_period_outside_open(p_org_id uuid, p_date date)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.accounting_periods
    WHERE organization_id = p_org_id
      AND status = 'open'
      AND p_date >= start_date
      AND p_date <= end_date
  );
$$;

-- 4. Entry guard: posting only inside open periods; edit/delete locked for closed/under-review
CREATE OR REPLACE FUNCTION public.fn_guard_journal_entry_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.is_period_closed(OLD.organization_id, OLD.date) THEN
      RAISE EXCEPTION 'No se puede eliminar el asiento: pertenece a un periodo contable cerrado o en revisión. Reabra el periodo o registre un asiento de reversión.';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF public.is_period_outside_open(NEW.organization_id, NEW.date) THEN
      RAISE EXCEPTION 'La fecha % está fuera de los periodos abiertos. No se puede registrar el asiento.', NEW.date;
    END IF;
  ELSE -- UPDATE
    IF public.is_period_closed(OLD.organization_id, OLD.date) THEN
      RAISE EXCEPTION 'No se puede editar el asiento: pertenece a un periodo contable cerrado o en revisión. Reabra el periodo o registre un asiento de reversión.';
    END IF;
    IF NEW.date <> OLD.date AND public.is_period_outside_open(NEW.organization_id, NEW.date) THEN
      RAISE EXCEPTION 'La fecha % está fuera de los periodos abiertos. No se puede mover el asiento.', NEW.date;
    END IF;
  END IF;

  RETURN NEW;
END $$;
