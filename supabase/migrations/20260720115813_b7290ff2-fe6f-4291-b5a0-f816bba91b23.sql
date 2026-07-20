GRANT EXECUTE ON FUNCTION public.upload_photo_secure(uuid, uuid, text) TO anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'Guests can upload wedding photos'
  ) THEN
    CREATE POLICY "Guests can upload wedding photos"
    ON storage.objects
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (bucket_id = 'wedding-photos');
  ELSE
    ALTER POLICY "Guests can upload wedding photos"
    ON storage.objects
    TO anon, authenticated
    WITH CHECK (bucket_id = 'wedding-photos');
  END IF;
END $$;