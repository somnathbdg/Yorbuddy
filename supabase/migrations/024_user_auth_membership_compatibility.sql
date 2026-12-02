-- Migration 024: forward-only compatibility columns required by current
-- registration and Google OAuth code. No historical values are inferred.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS free_trial_used BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS google_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_google_id_unique_idx
  ON public.users (google_id)
  WHERE google_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_free_trial_used
  ON public.users (free_trial_used)
  WHERE free_trial_used = TRUE;

COMMENT ON COLUMN public.users.free_trial_used IS
  'Compatibility flag set when FREE_ACCESS_10D is assigned; not a payment or eligibility authority.';
COMMENT ON COLUMN public.users.google_id IS
  'Google OpenID Connect subject (sub) used for linking a YorBuddy account.';
