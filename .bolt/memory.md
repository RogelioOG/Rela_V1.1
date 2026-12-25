# Project memory

## Product intent & audience

- Property management app (portfolio, units "Inmuebles", third parties "Terceros", invoicing, treasury/receipts, allocation engine, accounting) with reporting features like "Cartera Morosa" (delinquency report).
- Accounting module targets Propiedad Horizontal (PH) accounting events plus portfolio/cartera, not retail/commerce.
- Mapeo de Cuentas is PH-only mapping sections; Cartera/Recaudos mappings were removed (collection posting is DB-side, not user mappings).

## Brand personality & voice

- Spanish-language UI labels (e.g., "Correo", "Teléfono", "Terceros", "Inmuebles", "Asientos Contables", "En Revisión"); keep user-facing copy in Spanish.

## Visual design & UX direction

- Reports offer toggles controlling column visibility; columns may be conditionally hidden when empty (e.g., Correo hidden unless ≥1 row has a valid email).
- Empty-state table rows must use a correct `colSpan` matching visible column count across table/CSV/print variants.
- Protected-state affordances: edit/void/delete buttons are hidden for entries in non-open periods; guard refusals also surface a visible message in UI handlers (don't rely on DB errors alone).
- Period statuses shown as badges: "En Revisión" uses a blue badge; actions in "Gestionar Periodos" include "En Revisión" and "Cerrar" (each with confirmation) plus reopen with confirmation hint.
- Entry form warns when a date falls outside an open period.
- Asientos list loads all entries immediately on open; document type, period, date range, and search act as optional filters, not prerequisites.

## Decisions, constraints & rationale

- Accounting journal entries enforce DB-side: balanced double-entry (debits = credits within one peso) and third-party/NIT required on lines of **manual** entries only. Balance guard applies to all entries; third-party rule skips system flows (receipts, invoices, cash movements) which post balanced lines without third parties.
- Balance trigger skips DELETE operations: edit flow deletes+reinserts lines and entry delete cascades line deletes, which would trip the balance check at zero totals.
- Period control: three statuses — Open, "En Revisión" (Under Review), Closed. Posting of journal entries and cash receipts (`save_receipt` switched from `is_period_closed` to the open-only check) is refused for dates outside **open** periods, catching dates in months with no period row. Entries in under-review or closed periods can't be edited, voided, or deleted (DB triggers + UI handlers). Correction path: reopen the period from "Manage Periods" or record a reversal entry in the current period.
- Document numbering: atomic consecutive numbering that never repeats and never goes below the last recorded sequence, even if a document config is edited downward. A document type must exist for the org before use. Document prefixes are validated.
- `post_journal_entry` RPC (with third-party parameter) is the posting path for system flows; migrations must preserve its signature.
- Mapeo de Cuentas shows four PH sections: Egresos/Proveedores, Fondo de Imprevistos, Retenciones/Impuestos, Ajustes/Cierres. Egress mappings reuse old cash-egress storage keys (saved values persist). Fondo de Imprevistos and Retenciones/Ajustes are config-only until DB posting logic exists.
- Retained cartera DB receipt-posting behavior via `venta_credito_cartera`.
- `units` table has an `email` column; unit create/edit form and Excel bulk import persist the first owner's email. `extractOwnerDetails` resolution order: unit → linked third party → co-owners (and their third parties) → fallback name match.
- `Due` type fields in the allocation engine are loosely typed with defensive guards.
- Known pre-existing type errors in two invoicing files are out of scope; expect type drift in treasury/invoicing files after unrelated changes (concurrency note).

## Open questions & assumptions

- Automatic posting for Fondo de Imprevistos, Retenciones/Impuestos, Ajustes/Cierres: mapping UI exists; DB posting flows unconfirmed.
- Existing units show dashes in reports until an email is saved once per unit; no backfill migration requested.
- Assumed only the first co-owner's email is persisted at unit level; multi-owner email surfacing relies on co-owner/third-party records.
- Whether "En Revisión" should eventually gate additional actions beyond posting/editing (e.g., partial review tooling) is unconfirmed.