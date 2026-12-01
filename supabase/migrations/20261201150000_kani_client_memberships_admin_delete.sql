-- ==============================================================================
-- KANI · Eliminación definitiva de membresías (ADMIN-only) + pago asociado opcional
-- ==============================================================================
-- En 20261108000100_kani_recurrences_memberships_and_discounts.sql:
--   - public.client_memberships solo otorgó SELECT, INSERT, UPDATE a authenticated
--     (sin DELETE), y la política staff_manage_client_memberships era FOR ALL
--     (permitiendo también MANAGER/BARBER si se otorgara DELETE).
-- Esta migración:
--   1. Reemplaza staff_manage_client_memberships (FOR ALL) por políticas explícitas
--      de INSERT y UPDATE para staff autorizado, más una política DELETE estricta
--      exclusiva para ADMIN (public.check_is_admin_user()).
--   2. Otorga GRANT DELETE ON TABLE public.client_memberships TO authenticated
--      (protegido por RLS ADMIN-only).
--   3. Provee la RPC atómica SECURITY DEFINER:
--        public.admin_delete_client_membership(p_membership_id uuid, p_delete_payment boolean DEFAULT false)
--      que valida public.check_is_admin_user(), elimina la membresía y, si
--      p_delete_payment = true y tiene payment_id asociado, elimina también el
--      movimiento correspondiente en public.service_payments dentro de la misma
--      transacción.
-- ==============================================================================

GRANT DELETE ON TABLE public.client_memberships TO authenticated;

DROP POLICY IF EXISTS "staff_manage_client_memberships" ON public.client_memberships;
DROP POLICY IF EXISTS "staff_insert_client_memberships" ON public.client_memberships;
DROP POLICY IF EXISTS "staff_update_client_memberships" ON public.client_memberships;
DROP POLICY IF EXISTS "admin_delete_client_memberships" ON public.client_memberships;

CREATE POLICY "staff_insert_client_memberships"
  ON public.client_memberships
  FOR INSERT
  TO authenticated
  WITH CHECK (
    coalesce(public.is_operator(), false)
    OR barber_id = public.current_staff_barber_id()
  );

CREATE POLICY "staff_update_client_memberships"
  ON public.client_memberships
  FOR UPDATE
  TO authenticated
  USING (
    coalesce(public.is_operator(), false)
    OR barber_id = public.current_staff_barber_id()
  )
  WITH CHECK (
    coalesce(public.is_operator(), false)
    OR barber_id = public.current_staff_barber_id()
  );

CREATE POLICY "admin_delete_client_memberships"
  ON public.client_memberships
  FOR DELETE
  TO authenticated
  USING (public.check_is_admin_user());

DROP FUNCTION IF EXISTS public.admin_delete_client_membership(uuid);

CREATE OR REPLACE FUNCTION public.admin_delete_client_membership(
  p_membership_id uuid,
  p_delete_payment boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_payment_id uuid;
  v_deleted_id uuid;
  v_payment_deleted boolean := false;
BEGIN
  IF NOT public.check_is_admin_user() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Solo un administrador puede eliminar membresías.'
      USING ERRCODE = '42501';
  END IF;

  IF p_membership_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: ID de membresía inválido.'
      USING ERRCODE = '22023';
  END IF;

  SELECT id, payment_id
  INTO v_deleted_id, v_payment_id
  FROM public.client_memberships
  WHERE id = p_membership_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'MEMBERSHIP_NOT_FOUND: No se encontró la membresía.'
      USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.client_memberships
  WHERE id = p_membership_id;

  IF coalesce(p_delete_payment, false) AND v_payment_id IS NOT NULL THEN
    DELETE FROM public.service_payments
    WHERE id = v_payment_id;
    v_payment_deleted := FOUND;
  END IF;

  RETURN jsonb_build_object(
    'deleted', true,
    'success', true,
    'deleted_id', v_deleted_id,
    'payment_deleted', v_payment_deleted
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_delete_client_membership(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_client_membership(uuid, boolean) TO authenticated, service_role;
