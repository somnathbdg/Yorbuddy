-- Public profile photos are intentionally separate from private KYC documents.
-- Uploads are performed only by the authenticated API using the server-side
-- Supabase service key; clients never receive that key.
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'profile-photos',
  'profile-photos',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

-- No anon/authenticated INSERT policy is added: all writes go through the
-- authenticated API endpoint, which validates file signatures and ownership.
-- Public bucket URLs are readable by design for public user profile avatars.
