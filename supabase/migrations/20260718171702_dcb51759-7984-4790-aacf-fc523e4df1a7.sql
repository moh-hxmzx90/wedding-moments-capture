-- =====================================================
-- 1. EVENTS: remove public write access; keep public read
-- =====================================================
DROP POLICY IF EXISTS "Event admin inserts with valid values" ON public.events;
DROP POLICY IF EXISTS "Event admin updates with valid status" ON public.events;
DROP POLICY IF EXISTS "Event deletion for existing rows" ON public.events;

-- =====================================================
-- 2. GUESTS: revoke direct access; expose secure RPCs
-- =====================================================
DROP POLICY IF EXISTS "Public read guests" ON public.guests;
DROP POLICY IF EXISTS "Guests self-register with valid contact" ON public.guests;
-- RLS remains enabled with no policies -> no direct access from anon/authenticated

REVOKE SELECT, INSERT, UPDATE, DELETE ON public.guests FROM anon, authenticated;
GRANT ALL ON public.guests TO service_role;

CREATE OR REPLACE FUNCTION public.register_or_fetch_guest(
  _name text,
  _mobile text
)
RETURNS TABLE(id uuid, name text, mobile text, attending_for text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name   text := btrim(_name);
  v_mobile text := btrim(_mobile);
  v_row    public.guests%ROWTYPE;
BEGIN
  IF char_length(v_name) < 1 OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'invalid_name';
  END IF;
  IF char_length(v_mobile) < 5 OR char_length(v_mobile) > 20 THEN
    RAISE EXCEPTION 'invalid_mobile';
  END IF;

  SELECT * INTO v_row FROM public.guests g WHERE g.mobile = v_mobile LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.guests (name, mobile, attending_for)
    VALUES (v_name, v_mobile, 'both')
    RETURNING * INTO v_row;
  END IF;

  id := v_row.id;
  name := v_row.name;
  mobile := v_row.mobile;
  attending_for := v_row.attending_for;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_fetch_guest(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_or_fetch_guest(text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_guest_attending(
  _guest_id uuid,
  _attending_for text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _attending_for NOT IN ('sohail_bushra','ashu_shayma','both') THEN
    RAISE EXCEPTION 'invalid_attending_for';
  END IF;
  UPDATE public.guests
     SET attending_for = _attending_for
   WHERE id = _guest_id;
END;
$$;

REVOKE ALL ON FUNCTION public.update_guest_attending(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_guest_attending(uuid, text) TO anon, authenticated;

-- =====================================================
-- 3. PHOTOS: block public read + delete; keep insert
-- =====================================================
DROP POLICY IF EXISTS "Public read photos" ON public.photos;
DROP POLICY IF EXISTS "Photo deletion for existing rows" ON public.photos;
-- Existing "Photo uploads for open ceremonies" INSERT policy is retained.

-- =====================================================
-- 4. STORAGE (wedding-photos bucket): block public read/delete
-- =====================================================
DROP POLICY IF EXISTS "Anon can read wedding-photos" ON storage.objects;
DROP POLICY IF EXISTS "Public read wedding-photos" ON storage.objects;
DROP POLICY IF EXISTS "Public delete wedding-photos" ON storage.objects;
-- "Anon can upload to wedding-photos" INSERT policy is retained so guests can upload.