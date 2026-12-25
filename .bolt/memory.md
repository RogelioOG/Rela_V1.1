# Project memory

## Product intent & audience

- Property management app (portfolio, units "Inmuebles", third parties "Terceros", invoicing, treasury/receipts, allocation engine, accounting) with reporting features like "Cartera Morosa" (delinquency report).
- Accounting module includes an account mapping screen; users want it scoped to Propiedad Horizontal (PH) accounting events plus portfolio/cartera, not retail/commerce.

## Brand personality & voice

- Spanish-language UI labels (e.g., "Correo", "Teléfono", "Terceros", "Inmuebles", "Cartera de Copropietarios"); keep user-facing copy in Spanish.

## Visual design & UX direction

- Reports offer toggles controlling column visibility; columns may be conditionally hidden when empty (e.g., Correo hidden unless a valid email exists in at least one row).
- Empty-state table rows must use a correct `colSpan` matching visible column count across table/CSV/print variants.

## Decisions, constraints & rationale

- Accounting account mapping cleaned of retail/commerce groups (cash sales, credit sales income, sales VAT, sales discounts, COGS, inventory). Kept: cartera mappings (Recaudo de Cuotas Caja/Ingreso, Cartera de Copropietarios — used by the DB receipt-posting function via `venta_credito_cartera`), and the Caja group (cash income/expense; where expenses and supplier bills post).
- PH-specific posting rules (Fondo de Imprevistos, provisions, adjustments, period close) do not exist as mappings or DB posting logic yet; adding them requires DB-side posting logic first.
- `units` table has an `email` column; unit create/edit form and Excel bulk import persist the first owner's email into the unit. Third parties already store email.
- `extractOwnerDetails` email resolution order: unit record → linked third party → each co-owner (and their linked third party) → fallback matching owners by name against third parties.
- Cartera Morosa's Correo column (table, CSV, print) is gated on `showDelinquencyContact` AND ≥1 row with a valid email.
- `Due` type fields used by the allocation engine (e.g., `invoice_id`, `concept_id`) are loosely typed (nullable/optional) with defensive guards, since dues/invoices load loosely.
- Known pre-existing type errors in two invoicing files are out of scope; build passes otherwise.
- Concurrency note: edits between turns can introduce drift in treasury/invoicing files; expect to reconcile types there after unrelated changes.

## Open questions & assumptions

- Existing units show dashes in the report until an email is saved once per unit; no backfill migration was requested.
- Assumed only the first co-owner's email is persisted at the unit level; full multi-owner email surfacing relies on co-owner/third-party records.
- Whether the user wants configurable mappings for Fondo de Imprevistos, provisions, adjustments, and period close (would require new DB posting logic) — offered but unconfirmed.