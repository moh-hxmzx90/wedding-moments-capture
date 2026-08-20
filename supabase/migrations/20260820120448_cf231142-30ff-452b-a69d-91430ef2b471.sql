ALTER TABLE public.photos ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'photo';

ALTER TABLE public.photos DROP CONSTRAINT IF EXISTS photos_media_type_check;
ALTER TABLE public.photos ADD CONSTRAINT photos_media_type_check CHECK (media_type IN ('photo','video'));

DROP FUNCTION IF EXISTS public.upload_photo_secure(uuid, uuid, text);

CREATE OR REPLACE FUNCTION public.upload_photo_secure(_guest_id uuid, _event_id uuid, _storage_url text, _media_type text DEFAULT 'photo')
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id uuid;
  v_exists boolean;
  v_status text;
  v_type text := COALESCE(NULLIF(btrim(_media_type), ''), 'photo');
BEGIN
  IF _storage_url IS NULL OR char_length(_storage_url) < 1 OR char_length(_storage_url) > 1024 THEN
    RAISE EXCEPTION 'invalid_storage_url';
  END IF;

  IF v_type NOT IN ('photo','video') THEN
    RAISE EXCEPTION 'invalid_media_type';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.guests WHERE id = _guest_id) INTO v_exists;
  IF NOT v_exists THEN
    RAISE EXCEPTION 'guest_not_found';
  END IF;

  SELECT status INTO v_status FROM public.events WHERE id = _event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  INSERT INTO public.photos (guest_id, event_id, storage_url, media_type)
  VALUES (_guest_id, _event_id, _storage_url, v_type)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.upload_photo_secure(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upload_photo_secure(uuid, uuid, text, text) TO anon, authenticated;