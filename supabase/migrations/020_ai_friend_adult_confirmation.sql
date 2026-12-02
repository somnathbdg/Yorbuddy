-- Migration 020: AI Friend adult self-attestation.
-- Forward-only replacement for the historical branch-local 014 variants.
-- Preserves existing user rows; this timestamp remains NULL until explicit consent.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS ai_friend_adult_confirmed_at TIMESTAMPTZ;

COMMENT ON COLUMN public.users.ai_friend_adult_confirmed_at IS
  'Timestamp when the user confirmed they are 18 or older during AI Friend registration.';
