-- Staging security and duplicate-index reconciliation.
-- Forward-only. Keep API access through the trusted backend service_role.
-- No data is deleted or rewritten.

-- Remove only byte-for-byte equivalent duplicate indexes confirmed in staging.
DROP INDEX IF EXISTS public.idx_ai_friend_subscriptions_user_created;
DROP INDEX IF EXISTS public.idx_ai_friend_subscriptions_razorpay_order;

-- Harden trigger helper against caller-controlled search_path.
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$function$;

-- These tables are accessed through the backend's service-role client.
-- RLS remains enabled; browser roles must not hold direct table privileges.
REVOKE ALL PRIVILEGES ON TABLE
  public.users,
  public.memberships,
  public.bookings,
  public.payments,
  public.ai_friend_subscriptions,
  public.ai_friend_messages
FROM anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.users,
  public.memberships,
  public.bookings,
  public.payments,
  public.ai_friend_subscriptions,
  public.ai_friend_messages
TO service_role;

-- Sequence access required by trusted backend inserts where serial sequences exist.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
