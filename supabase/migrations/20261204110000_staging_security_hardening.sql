-- YorBuddy staging-only security hardening.
-- Application data access is through the trusted backend Supabase service-role client.
-- No row data is changed or deleted.

DO $preflight$
BEGIN
  IF to_regclass('public.spatial_ref_sys') IS NULL THEN
    RAISE EXCEPTION 'Expected PostGIS table public.spatial_ref_sys is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls) THEN
    RAISE EXCEPTION 'service_role BYPASSRLS precondition failed; aborting';
  END IF;
  IF to_regprocedure('public.st_estimatedextent(text,text)') IS NULL
     OR to_regprocedure('public.st_estimatedextent(text,text,text)') IS NULL
     OR to_regprocedure('public.st_estimatedextent(text,text,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Expected PostGIS st_estimatedextent overloads are missing';
  END IF;
END
$preflight$;

-- Prevent direct browser-role access to PostGIS reference metadata.
ALTER TABLE public.spatial_ref_sys ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.spatial_ref_sys FROM anon, authenticated;
GRANT SELECT ON TABLE public.spatial_ref_sys TO service_role;

-- These PostGIS SECURITY DEFINER RPCs are not used by the YorBuddy app.
-- Remove inherited PUBLIC and explicit browser-role execution; retain backend access.
REVOKE EXECUTE ON FUNCTION public.st_estimatedextent(text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.st_estimatedextent(text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.st_estimatedextent(text,text,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.st_estimatedextent(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.st_estimatedextent(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.st_estimatedextent(text,text,text,boolean) TO service_role;

-- Pin search_path for application functions to trusted schemas.
ALTER FUNCTION public.update_updated_at_column() SET search_path = pg_catalog, public;
ALTER FUNCTION public.yorbuddy_normalize_indian_phone(text) SET search_path = pg_catalog, public;
