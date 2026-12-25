# Project memory

## Product intent & audience

- Property management app (portfolio, units "Inmuebles", third parties "Terceros", invoicing, treasury/receipts, allocation engine) with reporting features like Portfolio Reports including "Cartera Morosa" (delinquency report).
- Users manage units with owners/co-owners (third parties), track dues/invoices, and export/print reports (table, CSV, print views).

## Brand personality & voice

- Spanish-language UI labels (e.g., "Correo", "Teléfono", "Terceros", "Inmuebles"); keep user-facing copy in Spanish.

## Visual design & UX direction

- Reports offer toggles controlling column visibility; columns may be conditionally hidden when empty (e.g., Correo hidden unless a valid email exists in at least one row).
- Empty-state table rows must use a correct `colSpan` matching visible column count across table/CSV/print variants.

## Decisions, constraints & rationale

- `units` table has an `email` column (migration added); unit create/edit form and Excel bulk import persist the first owner's email into the unit. Third parties already stored email.
- `extractOwnerDetails` email resolution order: unit record → linked third party → each co-owner (and their linked third party) → fallback matching owners by name against third parties.
- Cartera Morosa's Correo column (table, CSV, print) is gated on `showDelinquencyContact` AND ≥1 row with a valid email.
- `Due` type fields used by the allocation engine (e.g., `invoice_id`, `concept_id`) are typed loosely (nullable/optional) with defensive guards in the engine, since dues/invoices load loosely.
- Some long-standing type errors exist in two invoicing files; considered out of scope and left untouched. Build passes otherwise.
- Concurrency note: edits between turns can introduce drift in treasury/invoicing files; expect to reconcile types there after unrelated changes.

## Open questions & assumptions

- Existing units show dashes in the report until an email is saved once per unit; no backfill migration was requested.
- Assumed only the first co-owner's email is persisted at the unit level (per current design); full multi-owner email surfacing relies on co-owner/third-party records.