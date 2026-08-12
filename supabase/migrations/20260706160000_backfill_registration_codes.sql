-- Backfill registration_code for any rows created before the feature migration
UPDATE public.registrations
SET registration_code = public.next_registration_code()
WHERE registration_code IS NULL;
