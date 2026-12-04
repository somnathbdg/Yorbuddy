-- YorBuddy staging-only application function hardening.
-- Applied to staging project iecqqwqpqfubjpssokvc.
-- Backend accesses Supabase with the service-role client; no row data is changed.
--
-- PostGIS-owned objects (public.spatial_ref_sys and st_estimatedextent overloads)
-- are owned by supabase_admin, not postgres. The migration role cannot alter
-- their RLS or ACLs. Those changes are intentionally excluded and require a
-- Supabase-supported elevated-owner procedure after compatibility review.

ALTER FUNCTION public.update_updated_at_column() SET search_path = pg_catalog, public;
ALTER FUNCTION public.yorbuddy_normalize_indian_phone(text) SET search_path = pg_catalog, public;
