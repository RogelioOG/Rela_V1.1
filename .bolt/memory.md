# Project memory

## Product intent & audience

- Property management app (portfolio, units "Inmuebles", third parties "Terceros", invoicing, treasury/receipts, allocation engine, accounting) with reporting like "Cartera Morosa".
- Accounting module targets Propiedad Horizontal (PH) accounting events plus portfolio/cartera, not retail/commerce.
- Mapeo de Cuentas is PH-only mapping sections; Cartera/Recaudos mappings were removed (collection posting is DB-side, not user mappings).
- MOD-08 "Facturas de Proveedores" (supplier bills/payables) built end-to-end under Contabilidad: bills with VAT mode toggle, withholding, PDF support viewer, OCR extraction hook.

## Brand personality & voice

- Spanish-language UI labels (e.g., "Correo", "Teléfono", "Terceros", "Inmuebles", "Asientos Contables", "En Revisión", "Facturas de Proveedores"); keep user-facing copy in Spanish.

## Visual design & UX direction

- Reports offer toggles controlling column visibility; columns may be conditionally hidden when empty (e.g., Correo hidden unless ≥1 row has a valid email).
- Empty-state table rows must use a correct `colSpan` matching visible column count across table/CSV/print variants.
- Protected-state affordances: edit/void/delete buttons hidden for entries in non-open periods; guard refusals also surface a visible message in UI handlers (don't rely on DB errors alone).
- Period statuses as badges: "En Revisión" uses a blue badge; "Gestionar Periodos" actions include "En Revisión" and "Cerrar" (each with confirmation) plus reopen with confirmation hint.
- Entry form warns when a date falls outside an open period.
- Asientos list loads all entries immediately on open; document type, period, date range, and search act as optional filters, not prerequisites.
- Supplier bills UI: paperclip icon for linked support PDF in list, embedded PDF viewer in detail with "open in new tab"; OCR fill button "Extraer datos del soporte" pre-fills fields for review before saving.
- Badge component supports the variants used (incl. yellow) — verified.

## Decisions, constraints & rationale

- DB-side journal entry enforcement: balanced double-entry (debits = credits within one peso) for all entries; third-party/NIT required on lines of **manual** entries only (system flows post balanced lines without third parties).
- Balance trigger skips DELETE: edit flow deletes+reinserts lines and entry delete cascades line deletes (zero totals would trip the check).
- Period control: Open / "En Revisión" / Closed. Posting journal entries and cash receipts (`save_receipt` uses open-only check) refused outside **open** periods, including months with no period row. Entries in under-review/closed periods can't be edited, voided, or deleted (DB triggers + UI handlers). Correction: reopen period or reversal entry in current period.
- Document numbering: atomic consecutive, never repeats or goes below last recorded sequence even if config edited downward. Document type must exist for the org; prefixes validated. Supplier bills use FB- prefix; payments FBP.
- `post_journal_entry` RPC (with third-party parameter) is the posting path for system flows; migrations must preserve its signature.
- MOD-08: VAT mode toggle per bill — "IVA en el gasto (mayor valor)" folds VAT into expense; "IVA como impuesto desagregado" posts base to expense account and VAT to a separate recoverable-tax account. Retention percentage credits the retentions account; payable is net of withholding. Payment posts against bank/cash and marks bill paid; void blocked if paid and posts a reversal entry mirroring the original voucher (VAT/withholding legs) with an explicit date.
- OCR via a deployed edge function (CORS headers inlined — no shared CORS module exists) reading support PDF text; fails clearly on scanned/no-text documents. Server-side recalculation ensures bad extractions can't post unbalanced entries.
- Mapeo de Cuentas: four PH sections (Egresos/Proveedores, Fondo de Imprevistos, Retenciones/Impuestos, Ajustes/Cierres). Egress mappings reuse old cash-egress storage keys. MOD-08 integrates: IVA desagregado and retenciones accounts fall back to sensible defaults if unmapped.
- Retained cartera DB receipt-posting behavior via `venta_credito_cartera`.
- `units` table has an `email` column; unit create/edit form and Excel bulk import persist the first owner's email. `extractOwnerDetails` resolution order: unit → linked third party → co-owners (and their third parties) → fallback name match.
- `Due` type fields in the allocation engine are loosely typed with defensive guards.
- Known pre-existing type errors in two invoicing files are out of scope; expect type drift in treasury/invoicing files after unrelated changes (concurrency note).

## Open questions & assumptions

- Automatic posting for Fondo de Imprevistos, Retenciones/Impuestos, Ajustes/Cierres: mapping UI exists; DB posting flows unconfirmed.
- Existing units show dashes in reports until an email is saved once per unit; no backfill migration requested.
- Assumed only the first co-owner's email is persisted at unit level; multi-owner email surfacing relies on co-owner/third-party records.
- Whether "En Revisión" should gate additional actions beyond posting/editing is unconfirmed.
- OCR accuracy/coverage across real supplier invoice formats untested beyond basic cases; scanned-image handling shows a clear message rather than extracting.