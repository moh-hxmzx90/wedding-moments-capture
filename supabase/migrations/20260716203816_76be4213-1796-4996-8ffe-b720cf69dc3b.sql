
CREATE POLICY "Anon can upload to wedding-photos"
ON storage.objects FOR INSERT TO anon, authenticated
WITH CHECK (bucket_id = 'wedding-photos');

CREATE POLICY "Anon can read wedding-photos"
ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id = 'wedding-photos');
