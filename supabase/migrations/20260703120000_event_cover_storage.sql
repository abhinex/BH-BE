-- Public bucket for event cover images (JPEG / PNG)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'event-covers',
  'event-covers',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/jpg', 'image/png']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read event covers" ON storage.objects;
CREATE POLICY "Public read event covers" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'event-covers');
