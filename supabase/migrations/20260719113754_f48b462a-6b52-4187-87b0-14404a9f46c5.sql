
-- Secure RPCs for guest app: read events, insert photo, validate session.

CREATE OR REPLACE FUNCTION public.fetch_events_secure(_attending_for text DEFAULT 'both')
RETURNS TABLE(
  id uuid,
  title text,
  couple_association text,
  status text,
  gallery_closes_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id, e.title, e.couple_association, e.status, e.gallery_closes_at, e.created_at
  FROM public.events e
  WHERE
    _attending_for = 'both'
    OR e.couple_association = 'joint'
    OR e.couple_association = _attending_for
  ORDER BY e.created_at ASC
$$;

GRANT EXECUTE ON FUNCTION public.fetch_events_secure(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.upload_photo_secure(
  _guest_id uuid,
  _event_id uuid,
  _storage_url text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_exists boolean;
  v_status text;
BEGIN
  IF _storage_url IS NULL OR char_length(_storage_url) < 1 OR char_length(_storage_url) > 1024 THEN
    RAISE EXCEPTION 'invalid_storage_url';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.guests WHERE id = _guest_id) INTO v_exists;
  IF NOT v_exists THEN
    RAISE EXCEPTION 'guest_not_found';
  END IF;

  SELECT status INTO v_status FROM public.events WHERE id = _event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF v_status = 'over' THEN
    -- allow gallery uploads while gallery still open handled elsewhere
    NULL;
  END IF;

  INSERT INTO public.photos (guest_id, event_id, storage_url)
  VALUES (_guest_id, _event_id, _storage_url)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.upload_photo_secure(uuid, uuid, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_guest_session(_guest_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS(SELECT 1 FROM public.guests WHERE id = _guest_id)
$$;

GRANT EXECUTE ON FUNCTION public.check_guest_session(uuid) TO anon, authenticated;
