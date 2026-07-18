DROP FUNCTION IF EXISTS public.register_or_fetch_guest(text, text);

CREATE OR REPLACE FUNCTION public.register_or_fetch_guest(
  _name text,
  _mobile text
)
RETURNS TABLE(id uuid, name text, mobile text, attending_for text, is_new boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name    text := btrim(_name);
  v_mobile  text := btrim(_mobile);
  v_row     public.guests%ROWTYPE;
  v_is_new  boolean := false;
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
    v_is_new := true;
  END IF;

  id := v_row.id;
  name := v_row.name;
  mobile := v_row.mobile;
  attending_for := v_row.attending_for;
  is_new := v_is_new;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_fetch_guest(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_or_fetch_guest(text, text) TO anon, authenticated;