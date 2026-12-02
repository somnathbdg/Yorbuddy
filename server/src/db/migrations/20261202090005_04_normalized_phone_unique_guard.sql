-- Canonical normalized Indian phone uniqueness guard.
-- Deliberately does NOT rewrite users.phone; normalization conflicts stop safely.
CREATE OR REPLACE FUNCTION public.yorbuddy_normalize_indian_phone(value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $function$
  SELECT CASE
    WHEN length(digits)=12 AND left(digits,2)='91' THEN right(digits,10)
    WHEN length(digits)=11 AND left(digits,1)='0' THEN right(digits,10)
    WHEN length(digits)=10 THEN digits
    ELSE NULL
  END
  FROM (SELECT regexp_replace(coalesce(value,''),'[^0-9]','','g') AS digits) normalized;
$function$;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE phone IS NOT NULL
      AND public.yorbuddy_normalize_indian_phone(phone) IS NOT NULL
    GROUP BY public.yorbuddy_normalize_indian_phone(phone)
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Normalized phone collision detected; resolve duplicate accounts before applying unique index.';
  END IF;
END
$preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_normalized_unique_idx
  ON public.users(public.yorbuddy_normalize_indian_phone(phone))
  WHERE phone IS NOT NULL
    AND public.yorbuddy_normalize_indian_phone(phone) IS NOT NULL;
