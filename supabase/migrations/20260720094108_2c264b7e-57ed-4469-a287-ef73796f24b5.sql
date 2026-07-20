
-- 1) Revoke EXECUTE from PUBLIC on all public SECURITY DEFINER functions, then re-grant only where needed.

-- Admin-only / internal functions: revoke from anon & authenticated
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_active_event(uuid) FROM PUBLIC, anon;
-- set_active_event still needs authenticated (admin is an authenticated user); the function itself checks is_admin()
GRANT EXECUTE ON FUNCTION public.set_active_event(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.list_active_events() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_public_events() FROM PUBLIC, anon, authenticated;

-- Guest-app RPC surface: revoke PUBLIC, keep anon + authenticated (intentional guest-app API)
REVOKE ALL ON FUNCTION public.register_or_fetch_guest(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_or_fetch_guest(text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.update_guest_attending(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_guest_attending(uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.fetch_events_secure(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fetch_events_secure(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.upload_photo_secure(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upload_photo_secure(uuid, uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.list_event_photos(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_event_photos(uuid, integer, integer, integer) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_photo_signed_url(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_photo_signed_url(uuid, integer) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.check_guest_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_guest_session(uuid) TO anon, authenticated;

-- 2) Remove guests from realtime publication (had no SELECT policy so nothing could subscribe).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'guests'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime DROP TABLE public.guests';
  END IF;
END $$;
