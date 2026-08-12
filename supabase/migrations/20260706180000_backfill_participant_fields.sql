-- Backfill participant columns from field_values when blank
UPDATE public.registrations
SET
  full_name = COALESCE(
    NULLIF(btrim(full_name), ''),
    NULLIF(btrim(field_values->>'full_name'), ''),
    NULLIF(btrim(field_values->>'name'), ''),
    NULLIF(btrim(field_values->>'participant_name'), '')
  ),
  email = COALESCE(
    NULLIF(btrim(email), ''),
    NULLIF(btrim(field_values->>'email'), '')
  ),
  mobile = COALESCE(
    NULLIF(btrim(mobile), ''),
    NULLIF(btrim(field_values->>'mobile'), ''),
    NULLIF(btrim(field_values->>'phone'), '')
  ),
  city = COALESCE(
    NULLIF(btrim(city), ''),
    NULLIF(btrim(field_values->>'city'), '')
  )
WHERE
  full_name IS NULL OR btrim(full_name) = ''
  OR email IS NULL OR btrim(email) = ''
  OR mobile IS NULL OR btrim(mobile) = ''
  OR city IS NULL OR btrim(city) = '';
