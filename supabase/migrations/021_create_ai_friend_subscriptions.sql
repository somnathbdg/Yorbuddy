-- Migration 021: canonical AI Friend subscriptions.
-- Forward-only replacement for conflicting historical 015 definitions.
-- Does not drop tables, columns, indexes, or existing subscription records.
CREATE TABLE IF NOT EXISTS public.ai_friend_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  plan_id VARCHAR(30) NOT NULL
    CHECK (plan_id IN ('FREE_TRIAL_1D', 'DAY_1', 'WEEK_1', 'MONTH_1')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  phone_hash VARCHAR(64) NOT NULL,
  razorpay_order_id VARCHAR(100),
  razorpay_payment_id VARCHAR(100),
  razorpay_signature TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'success', 'failed', 'cancelled')),
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Existing installations may have the older table shape. Add compatible
-- nullable columns first; do not fabricate values for historical rows.
ALTER TABLE public.ai_friend_subscriptions
  ADD COLUMN IF NOT EXISTS amount_paise INTEGER,
  ADD COLUMN IF NOT EXISTS currency VARCHAR(3) DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS phone_hash VARCHAR(64),
  ADD COLUMN IF NOT EXISTS razorpay_order_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS razorpay_payment_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS razorpay_signature TEXT,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.ai_friend_subscriptions
    WHERE user_id IS NULL OR plan_id IS NULL OR amount_paise IS NULL
       OR currency IS NULL OR phone_hash IS NULL OR status IS NULL
       OR created_at IS NULL OR updated_at IS NULL
  ) THEN
    RAISE EXCEPTION
      'Migration 021 stopped: existing AI Friend subscription rows need reviewed backfill before required fields can be enforced.';
  END IF;
END
$preflight$;

ALTER TABLE public.ai_friend_subscriptions
  ALTER COLUMN amount_paise SET NOT NULL,
  ALTER COLUMN currency SET NOT NULL,
  ALTER COLUMN phone_hash SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.ai_friend_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_user_created
  ON public.ai_friend_subscriptions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_phone_trial
  ON public.ai_friend_subscriptions(phone_hash, plan_id)
  WHERE plan_id = 'FREE_TRIAL_1D';
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_razorpay_order
  ON public.ai_friend_subscriptions(razorpay_order_id)
  WHERE razorpay_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_friend_subscriptions_razorpay_payment
  ON public.ai_friend_subscriptions(razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;

DROP TRIGGER IF EXISTS update_ai_friend_subscriptions_updated_at
  ON public.ai_friend_subscriptions;
CREATE TRIGGER update_ai_friend_subscriptions_updated_at
  BEFORE UPDATE ON public.ai_friend_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

COMMENT ON TABLE public.ai_friend_subscriptions IS
  'AI Friend trial and paid subscription entitlements; accessed by trusted backend service role.';
