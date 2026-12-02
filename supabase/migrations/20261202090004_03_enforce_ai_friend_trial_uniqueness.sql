-- Canonical trial uniqueness: one trial ever per account AND phone identity.
-- This matches the entitlement service, which treats any existing trial row
-- (created, success, failed, or expired) as consumed. Never delete/rewrite rows.
DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.ai_friend_subscriptions
    WHERE plan_id='FREE_TRIAL_1D'
    GROUP BY user_id HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Multiple AI Friend trial records exist for one user; reconcile manually before applying this migration.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ai_friend_subscriptions
    WHERE plan_id='FREE_TRIAL_1D'
    GROUP BY phone_hash HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Multiple AI Friend trial records exist for one phone identity; reconcile manually before applying this migration.';
  END IF;
END
$preflight$;

-- Intentionally independent of status: failed/expired trials cannot be retried.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_one_trial_per_user
  ON public.ai_friend_subscriptions(user_id)
  WHERE plan_id='FREE_TRIAL_1D';
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_one_trial_per_identity
  ON public.ai_friend_subscriptions(phone_hash)
  WHERE plan_id='FREE_TRIAL_1D';
