
-- =========================================================================
-- 1. Helpers
-- =========================================================================

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- =========================================================================
-- 2. Site settings
-- =========================================================================

CREATE TABLE public.site_settings (
  key text PRIMARY KEY,
  value text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.site_settings TO anon, authenticated;
GRANT ALL ON public.site_settings TO service_role;

ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can read settings" ON public.site_settings
  FOR SELECT TO anon, authenticated USING (true);

INSERT INTO public.site_settings (key, value) VALUES
  ('contact_phone', '+91 0000000000'),
  ('contact_whatsapp', '+91 0000000000'),
  ('contact_email', 'hello@backheadclub.com'),
  ('contact_instagram', '@backheadclub'),
  ('contact_instagram_url', 'https://instagram.com/backheadclub'),
  ('contact_location', 'India');

-- =========================================================================
-- 3. Roles
-- =========================================================================

DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('admin', 'user');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);

GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  )
$$;

DROP POLICY IF EXISTS "Users view own roles" ON public.user_roles;
CREATE POLICY "Users view own roles" ON public.user_roles
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Admins view all roles" ON public.user_roles;
CREATE POLICY "Admins view all roles" ON public.user_roles
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Admins manage roles" ON public.user_roles;
CREATE POLICY "Admins manage roles" ON public.user_roles
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- =========================================================================
-- 3. Profiles
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users view own profile" ON public.profiles;
CREATE POLICY "Users view own profile" ON public.profiles
  FOR SELECT TO authenticated USING (id = auth.uid());

DROP POLICY IF EXISTS "Admins view all profiles" ON public.profiles;
CREATE POLICY "Admins view all profiles" ON public.profiles
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users update own profile" ON public.profiles
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

DROP TRIGGER IF EXISTS profiles_updated_at ON public.profiles;
CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email),
    NEW.email
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- =========================================================================
-- 4. Events
-- =========================================================================

DO $$ BEGIN
  CREATE TYPE public.event_status AS ENUM ('draft', 'published', 'closed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  tagline text,
  description text,
  cover_image_url text,
  event_date timestamptz,
  venue text,
  city text,
  status public.event_status NOT NULL DEFAULT 'draft',
  is_paid boolean NOT NULL DEFAULT false,
  base_fee integer NOT NULL DEFAULT 0, -- paise
  currency text NOT NULL DEFAULT 'INR',
  capacity integer,
  registration_opens_at timestamptz,
  registration_closes_at timestamptz,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.events TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.events TO authenticated;
GRANT ALL ON public.events TO service_role;

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public reads published events" ON public.events;
CREATE POLICY "Public reads published events" ON public.events
  FOR SELECT TO anon, authenticated
  USING (status = 'published');

DROP POLICY IF EXISTS "Admins read all events" ON public.events;
CREATE POLICY "Admins read all events" ON public.events
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Admins manage events" ON public.events;
CREATE POLICY "Admins manage events" ON public.events
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS events_updated_at ON public.events;
CREATE TRIGGER events_updated_at BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 5. Event fields (dynamic registration form)
-- =========================================================================

DO $$ BEGIN
  CREATE TYPE public.field_type AS ENUM ('text','email','tel','number','date','select','radio','checkbox','textarea');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.event_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  key text NOT NULL,
  label text NOT NULL,
  field_type public.field_type NOT NULL DEFAULT 'text',
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  required boolean NOT NULL DEFAULT false,
  placeholder text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, key)
);

GRANT SELECT ON public.event_fields TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.event_fields TO authenticated;
GRANT ALL ON public.event_fields TO service_role;

ALTER TABLE public.event_fields ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public reads fields for published events" ON public.event_fields;
CREATE POLICY "Public reads fields for published events" ON public.event_fields
  FOR SELECT TO anon, authenticated
  USING (EXISTS (SELECT 1 FROM public.events e WHERE e.id = event_id AND e.status = 'published'));

DROP POLICY IF EXISTS "Admins manage event fields" ON public.event_fields;
CREATE POLICY "Admins manage event fields" ON public.event_fields
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS event_fields_updated_at ON public.event_fields;
CREATE TRIGGER event_fields_updated_at BEFORE UPDATE ON public.event_fields
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 6. Event add-ons
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.event_addons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  price integer NOT NULL DEFAULT 0, -- paise, 0 = free
  is_enabled boolean NOT NULL DEFAULT true,
  max_per_registration integer NOT NULL DEFAULT 1,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.event_addons TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.event_addons TO authenticated;
GRANT ALL ON public.event_addons TO service_role;

ALTER TABLE public.event_addons ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public reads enabled addons for published events" ON public.event_addons;
CREATE POLICY "Public reads enabled addons for published events" ON public.event_addons
  FOR SELECT TO anon, authenticated
  USING (is_enabled AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = event_id AND e.status = 'published'));

DROP POLICY IF EXISTS "Admins manage addons" ON public.event_addons;
CREATE POLICY "Admins manage addons" ON public.event_addons
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS event_addons_updated_at ON public.event_addons;
CREATE TRIGGER event_addons_updated_at BEFORE UPDATE ON public.event_addons
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 7. Coupons
-- =========================================================================

DO $$ BEGIN
  CREATE TYPE public.discount_type AS ENUM ('flat','percent');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.event_coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid REFERENCES public.events(id) ON DELETE CASCADE,
  code text NOT NULL,
  discount_type public.discount_type NOT NULL DEFAULT 'flat',
  discount_value integer NOT NULL DEFAULT 0,
  max_uses integer,
  used_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, code)
);

GRANT INSERT, UPDATE, DELETE, SELECT ON public.event_coupons TO authenticated;
GRANT ALL ON public.event_coupons TO service_role;

ALTER TABLE public.event_coupons ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage coupons" ON public.event_coupons;
CREATE POLICY "Admins manage coupons" ON public.event_coupons
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS event_coupons_updated_at ON public.event_coupons;
CREATE TRIGGER event_coupons_updated_at BEFORE UPDATE ON public.event_coupons
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 8. Registrations
-- =========================================================================

CREATE TABLE public.registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid REFERENCES public.events(id) ON DELETE SET NULL,
  full_name text,
  email text,
  mobile text,
  city text,
  field_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  addon_selections jsonb NOT NULL DEFAULT '[]'::jsonb,
  coupon_code text,
  subtotal integer NOT NULL DEFAULT 0,
  discount integer NOT NULL DEFAULT 0,
  total integer NOT NULL DEFAULT 0,
  amount_paid integer NOT NULL DEFAULT 0,
  payment_status text NOT NULL DEFAULT 'not_required',
  payment_provider text,
  payment_order_id text,
  payment_id text,
  status text NOT NULL DEFAULT 'confirmed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_registrations_event_id ON public.registrations(event_id);
CREATE INDEX idx_registrations_created_at ON public.registrations(created_at DESC);

GRANT SELECT, UPDATE, DELETE ON public.registrations TO authenticated;
GRANT ALL ON public.registrations TO service_role;

ALTER TABLE public.registrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins read registrations" ON public.registrations
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins update registrations" ON public.registrations
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins delete registrations" ON public.registrations
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER registrations_updated_at BEFORE UPDATE ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 9. Payments
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES public.registrations(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'razorpay',
  order_id text,
  payment_id text,
  signature text,
  amount integer NOT NULL,
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'pending',
  raw jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.payments TO authenticated;
GRANT ALL ON public.payments TO service_role;

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read payments" ON public.payments;
CREATE POLICY "Admins read payments" ON public.payments
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

DROP TRIGGER IF EXISTS payments_updated_at ON public.payments;
CREATE TRIGGER payments_updated_at BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =========================================================================
-- 10. Registration RPC (server-validated, security definer)
-- =========================================================================

CREATE OR REPLACE FUNCTION public.register_for_event(
  _event_slug text,
  _field_values jsonb,
  _addon_selections jsonb DEFAULT '[]'::jsonb,
  _coupon_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _event public.events%ROWTYPE;
  _field RECORD;
  _subtotal integer := 0;
  _discount integer := 0;
  _total integer;
  _registered_count integer;
  _addon RECORD;
  _addon_item jsonb;
  _selected_addons jsonb := '[]'::jsonb;
  _coupon public.event_coupons%ROWTYPE;
  _full_name text;
  _email text;
  _mobile text;
  _city text;
  _new_id uuid;
  _payment_status text;
  _status text;
BEGIN
  SELECT * INTO _event FROM public.events WHERE slug = _event_slug FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
  IF _event.status <> 'published' THEN RAISE EXCEPTION 'Event is not open for registration'; END IF;
  IF _event.registration_opens_at IS NOT NULL AND now() < _event.registration_opens_at THEN
    RAISE EXCEPTION 'Registration has not opened yet';
  END IF;
  IF _event.registration_closes_at IS NOT NULL AND now() > _event.registration_closes_at THEN
    RAISE EXCEPTION 'Registration has closed';
  END IF;

  IF _event.capacity IS NOT NULL THEN
    SELECT count(*) INTO _registered_count FROM public.registrations
      WHERE event_id = _event.id AND status IN ('confirmed','pending');
    IF _registered_count >= _event.capacity THEN
      RAISE EXCEPTION 'Event is full';
    END IF;
  END IF;

  -- validate required dynamic fields
  FOR _field IN SELECT * FROM public.event_fields WHERE event_id = _event.id LOOP
    IF _field.required AND (
      NOT (_field_values ? _field.key)
      OR _field_values->>_field.key IS NULL
      OR length(btrim(_field_values->>_field.key)) = 0
    ) THEN
      RAISE EXCEPTION 'Missing required field: %', _field.label;
    END IF;
  END LOOP;

  -- compute subtotal
  _subtotal := _event.base_fee;
  IF jsonb_typeof(_addon_selections) = 'array' THEN
    FOR _addon_item IN SELECT * FROM jsonb_array_elements(_addon_selections) LOOP
      SELECT * INTO _addon FROM public.event_addons
        WHERE id = (_addon_item->>'addon_id')::uuid
          AND event_id = _event.id
          AND is_enabled = true;
      IF FOUND THEN
        DECLARE qty integer := COALESCE((_addon_item->>'quantity')::int, 1);
        BEGIN
          IF qty < 1 THEN qty := 1; END IF;
          IF qty > _addon.max_per_registration THEN qty := _addon.max_per_registration; END IF;
          _subtotal := _subtotal + _addon.price * qty;
          _selected_addons := _selected_addons || jsonb_build_object(
            'addon_id', _addon.id,
            'name', _addon.name,
            'unit_price', _addon.price,
            'quantity', qty
          );
        END;
      END IF;
    END LOOP;
  END IF;

  -- apply coupon
  IF _coupon_code IS NOT NULL AND length(btrim(_coupon_code)) > 0 THEN
    SELECT * INTO _coupon FROM public.event_coupons
      WHERE upper(code) = upper(btrim(_coupon_code))
        AND is_active = true
        AND (event_id IS NULL OR event_id = _event.id)
        AND (expires_at IS NULL OR expires_at > now())
        AND (max_uses IS NULL OR used_count < max_uses)
      LIMIT 1;
    IF FOUND THEN
      IF _coupon.discount_type = 'flat' THEN
        _discount := LEAST(_coupon.discount_value, _subtotal);
      ELSE
        _discount := LEAST((_subtotal * _coupon.discount_value) / 100, _subtotal);
      END IF;
      UPDATE public.event_coupons SET used_count = used_count + 1 WHERE id = _coupon.id;
    ELSE
      RAISE EXCEPTION 'Invalid or expired coupon';
    END IF;
  END IF;

  _total := GREATEST(_subtotal - _discount, 0);

  IF NOT _event.is_paid OR _total = 0 THEN
    _payment_status := 'not_required';
    _status := 'confirmed';
  ELSE
    _payment_status := 'pending';
    _status := 'pending';
  END IF;

  -- pull standard fields out of payload if present (for legacy columns)
  _full_name := COALESCE(_field_values->>'full_name', _field_values->>'name');
  _email := COALESCE(_field_values->>'email', '');
  _mobile := COALESCE(_field_values->>'mobile', _field_values->>'phone', '');
  _city := COALESCE(_field_values->>'city', '');

  INSERT INTO public.registrations (
    event_id, full_name, email, mobile, city,
    field_values, addon_selections, coupon_code,
    subtotal, discount, total, payment_status, status
  ) VALUES (
    _event.id, _full_name, _email, _mobile, _city,
    _field_values, _selected_addons, _coupon_code,
    _subtotal, _discount, _total, _payment_status, _status
  ) RETURNING id INTO _new_id;

  RETURN jsonb_build_object(
    'registration_id', _new_id,
    'event_id', _event.id,
    'subtotal', _subtotal,
    'discount', _discount,
    'total', _total,
    'currency', _event.currency,
    'requires_payment', (_payment_status = 'pending'),
    'status', _status
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.register_for_event(text, jsonb, jsonb, text) TO anon, authenticated;

-- =========================================================================
-- 11. Seed sample event
-- =========================================================================

DO $$
DECLARE
  _sample_id uuid;
BEGIN
  INSERT INTO public.events (
    slug, title, tagline, description, status, is_paid, base_fee, currency,
    event_date, venue, city, registration_opens_at, registration_closes_at, sort_order
  )
  VALUES (
    'sample-event',
    'Sample Community Run',
    'Edit me from the admin panel',
    'This is a sample event so you can explore the platform. Edit, duplicate, or delete it anytime.',
    'published', false, 0, 'INR',
    now() + interval '60 days',
    'To be announced', 'Surat',
    now(), now() + interval '50 days', 10
  )
  RETURNING id INTO _sample_id;

  INSERT INTO public.event_fields (event_id, key, label, field_type, required, sort_order, options) VALUES
    (_sample_id, 'full_name',         'Full Name',                 'text',     true,  10, '[]'::jsonb),
    (_sample_id, 'mobile',            'Mobile Number',             'tel',      true,  20, '[]'::jsonb),
    (_sample_id, 'email',             'Email Address',             'email',    true,  30, '[]'::jsonb),
    (_sample_id, 'date_of_birth',     'Date of Birth',             'date',     true,  40, '[]'::jsonb),
    (_sample_id, 'gender',            'Gender',                    'select',   true,  50, '["Male","Female","Other","Prefer not to say"]'::jsonb),
    (_sample_id, 'city',              'City',                      'text',     true,  60, '[]'::jsonb),
    (_sample_id, 'emergency_contact', 'Emergency Contact Number',  'tel',      true,  70, '[]'::jsonb);
END $$;
