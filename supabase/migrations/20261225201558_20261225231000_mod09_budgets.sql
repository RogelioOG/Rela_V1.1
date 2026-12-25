/*
# MOD-09: Presupuesto (Budgeting) — annual/monthly budget by PH income and expense accounts

## 1. Plain-English summary
- Adds budgeting for Propiedad Horizontal organizations: a user can set a budget for each
  income (ingreso) and expense (gasto/costo/costo_ventas) account, per month and per year.
- A budget is per organization and per calendar year (one budget per year). Each budget line
  stores one row per account per month with the budgeted amount for that month; the annual
  budget for an account is the sum of its 12 months.
- The comparison view (client-side) adds up the real movements from journal_lines for the
  same accounts and months and shows budget vs. actual, variance in pesos and in percent,
  monthly and year-to-date (YTD), with CSV and print export.

## 2. New tables
- `budgets`: id, organization_id (fk organizations, cascade), year (integer, 2000–2100),
  name (text, default 'Presupuesto <year>'), created_at, updated_at.
  UNIQUE (organization_id, year) — one budget per organization per year.
- `budget_lines`: id, budget_id (fk budgets, cascade), organization_id (fk, cascade),
  account_id (fk accounts), month (1–12, CHECK), amount (numeric(14,2), CHECK >= 0),
  created_at, updated_at. UNIQUE (budget_id, account_id, month) — one row per account-month.
  Indexes on organization_id and budget_id for fast lookups.

## 3. Security
- RLS enabled on both tables with 4 org-scoped policies each (SELECT/INSERT/UPDATE/DELETE)
  TO authenticated, USING/WITH CHECK public.has_org_access(organization_id).
- GRANT SELECT, INSERT, UPDATE, DELETE on both tables to authenticated and service_role.

## 4. Important notes
- No posting/RPC changes: budgeting is read against journal_lines client-side, so the
  existing post_journal_entry signature and period guards are untouched.
- Months are stored as 1–12 integers; actuals are computed from journal entry dates.
- Deleting a budget cascades its lines; deleting an organization cascades both.
- Budgets are not accounting documents: they do not create journal entries and are not
  subject to period status control.
*/

-- ============================================================
-- 1. Tables
-- ============================================================
CREATE TABLE IF NOT EXISTS public.budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, year)
);

CREATE TABLE IF NOT EXISTS public.budget_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_id uuid NOT NULL REFERENCES public.budgets(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (budget_id, account_id, month)
);

CREATE INDEX IF NOT EXISTS idx_budgets_org ON public.budgets(organization_id);
CREATE INDEX IF NOT EXISTS idx_budget_lines_budget ON public.budget_lines(budget_id);
CREATE INDEX IF NOT EXISTS idx_budget_lines_org ON public.budget_lines(organization_id);

-- ============================================================
-- 2. RLS + grants
-- ============================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['budgets', 'budget_lines']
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
