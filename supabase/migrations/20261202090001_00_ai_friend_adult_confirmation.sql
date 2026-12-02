-- Canonical forward-only migration: AI Friend adult self-attestation.
-- Historical 014/016 variants remain untouched in Git history.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS ai_friend_adult_confirmed_at TIMESTAMPTZ;

COMMENT ON COLUMN public.users.ai_friend_adult_confirmed_at IS
  'Timestamp when the user confirmed they are 18 or older during AI Friend registration.';
