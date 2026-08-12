-- Event features: rules, visibility toggles, field visibility, checkboxes, registration codes

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS rules_conditions text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_live boolean NOT NULL DEFAULT false;

ALTER TABLE public.event_fields
  ADD COLUMN IF NOT EXISTS is_visible boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.event_checkboxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  label text NOT NULL,
  required boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.event_checkboxes TO anon, authenticated;
GRANT ALL ON public.event_checkboxes TO service_role;

ALTER TABLE public.event_checkboxes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public reads checkboxes for published events" ON public.event_checkboxes;
CREATE POLICY "Public reads checkboxes for published events" ON public.event_checkboxes
  FOR SELECT TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.events e
    WHERE e.id = event_id AND e.status = 'published' AND e.is_active = true
  ));

DROP POLICY IF EXISTS "Admins manage event checkboxes" ON public.event_checkboxes;
CREATE POLICY "Admins manage event checkboxes" ON public.event_checkboxes
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

ALTER TABLE public.registrations
  ADD COLUMN IF NOT EXISTS registration_code text UNIQUE,
  ADD COLUMN IF NOT EXISTS checkbox_values jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE SEQUENCE IF NOT EXISTS public.registration_code_seq START 1;

CREATE OR REPLACE FUNCTION public.next_registration_code()
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  n bigint;
BEGIN
  n := nextval('public.registration_code_seq');
  RETURN 'BHC-' || lpad(n::text, 4, '0');
END;
$$;

-- Replace registration RPC with visibility + checkbox + code support
CREATE OR REPLACE FUNCTION public.register_for_event(
  _event_slug text,
  _field_values jsonb,
  _addon_selections jsonb DEFAULT '[]'::jsonb,
  _coupon_code text DEFAULT NULL,
  _checkbox_values jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _event public.events%ROWTYPE;
  _field RECORD;
  _cb RECORD;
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
  _reg_code text;
  _payment_status text;
  _status text;
BEGIN
  SELECT * INTO _event FROM public.events WHERE slug = _event_slug FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
  IF NOT _event.is_active THEN RAISE EXCEPTION 'Event is not active'; END IF;
  IF NOT _event.is_live THEN RAISE EXCEPTION 'Event is not live'; END IF;
  IF _event.status <> 'published' THEN RAISE EXCEPTION 'Event is not open for registration'; END IF;
  IF _event.event_date IS NOT NULL AND _event.event_date < now() THEN
    RAISE EXCEPTION 'This event has already ended';
  END IF;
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

  FOR _field IN
    SELECT * FROM public.event_fields
    WHERE event_id = _event.id AND is_visible = true
  LOOP
    IF _field.required AND (
      NOT (_field_values ? _field.key)
      OR _field_values->>_field.key IS NULL
      OR length(btrim(_field_values->>_field.key)) = 0
    ) THEN
      RAISE EXCEPTION 'Missing required field: %', _field.label;
    END IF;
  END LOOP;

  FOR _cb IN SELECT * FROM public.event_checkboxes WHERE event_id = _event.id LOOP
    IF _cb.required AND (
      NOT (_checkbox_values ? _cb.id::text)
      OR (_checkbox_values->>_cb.id::text)::boolean IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'Please accept: %', _cb.label;
    END IF;
  END LOOP;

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

  _full_name := COALESCE(_field_values->>'full_name', _field_values->>'name');
  _email := COALESCE(_field_values->>'email', '');
  _mobile := COALESCE(_field_values->>'mobile', _field_values->>'phone', '');
  _city := COALESCE(_field_values->>'city', '');
  _reg_code := public.next_registration_code();

  INSERT INTO public.registrations (
    event_id, full_name, email, mobile, city,
    field_values, addon_selections, coupon_code, checkbox_values,
    subtotal, discount, total, payment_status, status, registration_code
  ) VALUES (
    _event.id, _full_name, _email, _mobile, _city,
    _field_values, _selected_addons, _coupon_code, _checkbox_values,
    _subtotal, _discount, _total, _payment_status, _status, _reg_code
  ) RETURNING id INTO _new_id;

  RETURN jsonb_build_object(
    'registration_id', _new_id,
    'registration_code', _reg_code,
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

GRANT EXECUTE ON FUNCTION public.register_for_event(text, jsonb, jsonb, text, jsonb) TO service_role;

-- Existing published events should remain visible on the public site
UPDATE public.events SET is_live = true WHERE status = 'published' AND is_live = false;
