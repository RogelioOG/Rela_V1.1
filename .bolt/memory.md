# Project memory

## Product intent & audience

- Property management app (portfolio, units "Inmuebles", third parties "Terceros", invoicing, treasury/receipts, allocation engine, accounting) with reporting features like "Cartera Morosa" (delinquency report).
- Accounting module targets Propiedad Horizontal (PH) accounting events plus portfolio/cartera, not retail/commerce.
- Mapeo de Cuentas is being narrowed to PH-only mapping sections; Cartera/Recaudos mappings were removed (collection posting is managed by its own DB flow, not user mappings).

## Brand personality & voice

- Spanish-language UI labels (e.g., "Correo", "Teléfono", "Terceros", "Inmuebles", "Cartera de Copropietarios"); keep user-facing copy in Spanish.

## Visual design & UX direction

- Reports offer toggles controlling column visibility; columns may be conditionally hidden when empty (e.g., Correo hidden unless ≥1 row has a valid email).
- Empty-state table rows must use a correct `colSpan` matching visible column count across table/CSV/print variants.

## Decisions, constraints & rationale

- Mapeo de Cuentas now shows four PH sections: Egresos/Proveedores (debit expense/payable, credit bank/cash), Fondo de Imprevistos (reserve + funding account), Retenciones/Impuestos, Ajustes/Cierres. Cartera/Recaudos section removed; Caja cash-income rows replaced by PH egress mapping.
- Egress mappings reuse the old cash-egress storage keys, so previously saved values persist; section labels removed when unused.
- Fondo de Imprevistos and Retenciones/Ajustes mappings are configuration-only: DB posting logic doesn't yet post those events automatically; DB-side posting logic must come first for them to take effect.
- Retained cartera DB receipt-posting behavior via `venta_credito_cartera` remains (posting handled DB-side).
- `units` table has an `email` column; unit create/edit form and Excel bulk import persist the first owner's email into the unit. Third parties store email.
- `extractOwnerDetails` email resolution order: unit record → linked third party → each co-owner (and their linked third party) → fallback name match against third parties.
- Cartera Morosa's Correo column (table, CSV, print) gated on `showDelinquencyContact` AND ≥1 row with valid email.
- `Due` type fields used by the allocation engine (e.g., `invoice_id`, `concept_id`) are loosely typed (nullable/optional) with defensive guards.
- Known pre-existing type errors in two invoicing files are out of scope; build passes otherwise. Expect type drift/reconciliation in treasury/invoicing files after unrelated changes (concurrency note).

## Open questions & assumptions

- Whether the user wants automatic posting for Fondo de Imprevistos, Retenciones/Impuestos, and Ajustes/Cierres (requires new DB posting logic and which events should post) — mapping UI exists; posting flows unconfirmed.
- Existing units show dashes in reports until an email is saved once per unit; no backfill migration requested.
- Assumed only the first co-owner's email is persisted at unit level; multi-owner email surfacing relies on co-owner/third-party records.