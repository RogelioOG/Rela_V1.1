/*
# Add owner email to units

1. Plain-English summary
- Units now store the owner's email directly, so delinquency reports can show contact emails without a join.

2. Changed objects
- `units`: new nullable text column `email` (denormalized copy of the primary owner's email, kept in sync by the units form).

3. Security
- No privilege changes; existing table grants cover the new column.
*/

ALTER TABLE public.units ADD COLUMN IF NOT EXISTS email text;
