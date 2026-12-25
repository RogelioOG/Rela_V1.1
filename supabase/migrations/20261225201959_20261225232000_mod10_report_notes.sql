/*
# MOD-10: Financial report notes (Notas a los estados financieros)

## 1. Plain-English summary
- Adds persistent notes for financial reports: the user can write explanatory notes
  (notas a los estados financieros) for a given fiscal year in the new "Comparativo y Notas"
  tab of financial reports. Notes are shown alongside the comparative report and in print.

## 2. New tables
- `financial_report_notes`: id, organization_id (fk organizations, cascade), year (integer,
  2000–2100), note_key (text, currently 'comparativo'), content (text), created_at, updated_at.
  UNIQUE (organization_id, note_key, year) — one note per report section per year, so the
  client can upsert safely.

## 3. Security
- RLS enabled with 4 org-scoped policies (SELECT/INSERT/UPDATE/DELETE) TO authenticated,
  USING/WITH CHECK public.has_org_access(organization_id).
- GRANT SELECT, INSERT, UPDATE, DELETE to authenticated and service_role.

## 4. Important notes
- Notes are informational only: they do not affect any computation or posting.
- The upsert from the client relies on the unique constraint (organization_id, note_key, year).
*/

CREATE TABLE IF NOT EXISTS public.financial_report_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  note_key text NOT NULL DEFAULT 'comparativo',
  content text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, note_key, year)
);

ALTER TABLE public.financial_report_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_select" ON public.financial_report_notes;
CREATE POLICY "org_select" ON public.financial_report_notes FOR SELECT
  TO authenticated USING (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_insert" ON public.financial_report_notes;
CREATE POLICY "org_insert" ON public.financial_report_notes FOR INSERT
  TO authenticated WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_update" ON public.financial_report_notes;
CREATE POLICY "org_update" ON public.financial_report_notes FOR UPDATE
  TO authenticated
  USING (public.has_org_access(organization_id))
  WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_delete" ON public.financial_report_notes;
CREATE POLICY "org_delete" ON public.financial_report_notes FOR DELETE
  TO authenticated USING (public.has_org_access(organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.financial_report_notes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.financial_report_notes TO service_role;
