CREATE TABLE IF NOT EXISTS public.registration_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  event_title text NOT NULL,
  exported_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  row_count integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON public.registration_exports TO authenticated;
GRANT ALL ON public.registration_exports TO service_role;

ALTER TABLE public.registration_exports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage registration exports" ON public.registration_exports;
CREATE POLICY "Admins manage registration exports" ON public.registration_exports
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
