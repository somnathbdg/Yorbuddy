-- Canonical one-successful-trial-per-account and identity constraints.
-- Stops without modifying data if historical duplicates exist.
DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.ai_friend_subscriptions
    WHERE plan_id='FREE_TRIAL_1D' AND status='success'
    GROUP BY user_id HAVING COUNT(*) > 1
  ) THEN RAISE EXCEPTION 'Duplicate successful AI Friend trials per user; manual reconciliation required.'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.ai_friend_subscriptions
    WHERE plan_id='FREE_TRIAL_1D' AND status='success'
    GROUP BY phone_hash HAVING COUNT(*) > 1
  ) THEN RAISE EXCEPTION 'Duplicate successful AI Friend trials per phone identity; manual reconciliation required.'; END IF;
END
$preflight$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_one_trial_per_user
  ON public.ai_friend_subscriptions(user_id)
  WHERE plan_id='FREE_TRIAL_1D' AND status='success';
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_one_trial_per_identity
  ON public.ai_friend_subscriptions(phone_hash)
  WHERE plan_id='FREE_TRIAL_1D' AND status='success';
