-- KANI Security Hardening Migration
-- Locks down overly permissive RPC grants and enables RLS on benefit code auxiliary tables.
-- Safe and idempotent: only restricts unnecessary anon/public/authenticated access; all
-- server-side workers and RPCs continue to operate via service_role or properly scoped staff JWTs.

-- 1. Remove destructive test-data reset RPC that lacked an ADMIN check
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'admin_reset_test_data'
  ) THEN
    REVOKE ALL ON FUNCTION public.admin_reset_test_data() FROM PUBLIC, anon, authenticated;
    DROP FUNCTION public.admin_reset_test_data();
  END IF;
END
$$;

-- 2. Restrict server-only benefit code locking/consumption RPCs to service_role
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'admin_consume_benefit_code_for_attempt'
  ) THEN
    REVOKE ALL ON FUNCTION public.admin_consume_benefit_code_for_attempt(uuid, text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.admin_consume_benefit_code_for_attempt(uuid, text) TO service_role;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'lock_benefit_code_attempt'
  ) THEN
    REVOKE ALL ON FUNCTION public.lock_benefit_code_attempt(text, text, integer) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.lock_benefit_code_attempt(text, text, integer) TO service_role;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'release_benefit_code_attempt'
  ) THEN
    REVOKE ALL ON FUNCTION public.release_benefit_code_attempt(text, text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.release_benefit_code_attempt(text, text) TO service_role;
  END IF;
END
$$;

-- 3. Revoke direct anon/public execution of client consolidation helper
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'find_or_create_consolidated_client'
  ) THEN
    REVOKE ALL ON FUNCTION public.find_or_create_consolidated_client(text, text, text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.find_or_create_consolidated_client(text, text, text) TO authenticated, service_role;
  END IF;
END
$$;

-- 4. Enable RLS on public.benefit_code_attempt_locks (internal checkout lock table, service_role only)
DO $$
BEGIN
  IF to_regclass('public.benefit_code_attempt_locks') IS NOT NULL THEN
    ALTER TABLE public.benefit_code_attempt_locks ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.benefit_code_attempt_locks FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.benefit_code_attempt_locks TO service_role;
  END IF;
END
$$;

-- 5. Enable RLS on public.benefit_code_usages with strict role/barber scoping
DO $$
BEGIN
  IF to_regclass('public.benefit_code_usages') IS NOT NULL THEN
    ALTER TABLE public.benefit_code_usages ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.benefit_code_usages FROM PUBLIC, anon;
    GRANT SELECT ON TABLE public.benefit_code_usages TO authenticated;
    GRANT ALL ON TABLE public.benefit_code_usages TO service_role;

    DROP POLICY IF EXISTS benefit_code_usages_staff_scoped_select ON public.benefit_code_usages;
    CREATE POLICY benefit_code_usages_staff_scoped_select
      ON public.benefit_code_usages
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1
          FROM public.staff_profiles sp
          WHERE sp.user_id = auth.uid()
            AND sp.active = true
            AND (
              sp.role IN ('ADMIN', 'MANAGER')
              OR (
                sp.role = 'BARBER'
                AND sp.barber_id IS NOT NULL
                AND EXISTS (
                  SELECT 1
                  FROM public.appointments a
                  WHERE a.id = benefit_code_usages.appointment_id
                    AND a.barber_id = sp.barber_id
                )
              )
            )
        )
      );
  END IF;
END
$$;
