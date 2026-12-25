/*
# MOD-11: Cierre contable — DIAN exógena concept mappings

## 1. Plain-English summary
- Adds the mapping table needed to build Colombian DIAN exogenous report files
  (formatos 1001/1007/1008/1009). Each mapping links a DIAN concept code to one or more
  PUC accounts of the organization, so the export builders can aggregate journal movements
  by concept and third party.
- The audit validator and closing checklist use existing accounting data (journal entries,
  accounts, accounting periods) — no additional tables.

## 2. New tables
- `dian_concept_mappings`: id, organization_id (fk organizations, cascade), format_code
  ('1001'|'1007'), concept_code (text, e.g. '5010'), concept_name (text), account_id
  (fk accounts), created_at, updated_at.
  UNIQUE (organization_id, format_code, concept_code, account_id) — the same concept can
  map several accounts; the same account should not repeat within a concept.

## 3. Security
- RLS enabled with 4 org-scoped policies (SELECT/INSERT/UPDATE/DELETE) TO authenticated,
  USING/WITH CHECK public.has_org_access(organization_id).
- GRANT SELECT, INSERT, UPDATE, DELETE to authenticated and service_role.

## 4. Important notes
- Formats 1008 and 1009 are derived from 1007/1001 data at export time; they need no mappings.
- Concept codes/names are user-editable defaults; the client seeds common concepts
  (salaries, honorarios, services, leases for 1001; leases, administration fees for 1007)
  on demand — verify codes with the organization's accountant before filing.
*/

CREATE TABLE IF NOT EXISTS public.dian_concept_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  format_code text NOT NULL CHECK (format_code IN ('1001', '1007')),
  concept_code text NOT NULL,
  concept_name text NOT NULL DEFAULT '',
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, format_code, concept_code, account_id)
);

CREATE INDEX IF NOT EXISTS idx_dian_maps_org ON public.dian_concept_mappings(organization_id);

ALTER TABLE public.dian_concept_mappings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_select" ON public.dian_concept_mappings;
CREATE POLICY "org_select" ON public.dian_concept_mappings FOR SELECT
  TO authenticated USING (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_insert" ON public.dian_concept_mappings;
CREATE POLICY "org_insert" ON public.dian_concept_mappings FOR INSERT
  TO authenticated WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_update" ON public.dian_concept_mappings;
CREATE POLICY "org_update" ON public.dian_concept_mappings FOR UPDATE
  TO authenticated
  USING (public.has_org_access(organization_id))
  WITH CHECK (public.has_org_access(organization_id));

DROP POLICY IF EXISTS "org_delete" ON public.dian_concept_mappings;
CREATE POLICY "org_delete" ON public.dian_concept_mappings FOR DELETE
  TO authenticated USING (public.has_org_access(organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.dian_concept_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dian_concept_mappings TO service_role;
