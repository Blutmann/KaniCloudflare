-- Migration: 20261204120000_kani_notifications_remove_80_limit.sql
-- KANI Barber Studio — Elimina el tope de 80 notificaciones en read_staff_activity_notifications()
-- Basada en la definición vigente (20261116000100 + 20261202120000 con 19 columnas y APPOINTMENT_RESCHEDULED).
-- Conserva íntegramente los filtros de roles (v_is_operator / v_barber_id), deleted_at IS NULL y dismissed_at IS NULL.

CREATE OR REPLACE FUNCTION public.read_staff_activity_notifications()
RETURNS SETOF public.admin_activity_notifications
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para leer notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT v_is_operator AND v_barber_id IS NULL THEN
    RAISE EXCEPTION 'Solo personal autorizado puede consultar notificaciones.' USING errcode = '42501';
  END IF;

  RETURN QUERY
  SELECT
    n.id,
    n.event_type,
    n.actor_user_id,
    n.actor_display_name,
    n.barber_id,
    n.appointment_id,
    n.availability_slot_id,
    n.barber_name,
    coalesce(nullif(a.booking_client_name, ''), c.name, n.client_name) AS client_name,
    CASE
      WHEN n.event_type::text = 'APPOINTMENT_RESCHEDULED' THEN n.event_date
      ELSE coalesce(a.booking_date, n.event_date)
    END AS event_date,
    CASE
      WHEN n.event_type::text = 'APPOINTMENT_RESCHEDULED' THEN n.event_time
      ELSE coalesce(a.start_time, n.event_time)
    END AS event_time,
    n.created_at,
    us.read_at AS read_at,
    n.event_key,
    n.feed_sequence,
    n.deleted_at,
    n.deleted_by,
    coalesce(n.previous_event_date, a.previous_booking_date) AS previous_event_date,
    coalesce(n.previous_event_time, a.previous_start_time) AS previous_event_time
  FROM public.admin_activity_notifications n
  JOIN public.appointments a
    ON a.id = n.appointment_id
  LEFT JOIN public.clients c
    ON c.id = a.client_id
  LEFT JOIN public.admin_activity_user_state us
    ON us.notification_id = n.id
   AND us.user_id = v_uid
  WHERE n.event_key IS NOT NULL
    AND n.deleted_at IS NULL
    AND n.event_type::text IN (
      'APPOINTMENT_CONFIRMED',
      'APPOINTMENT_CANCELLED',
      'APPOINTMENT_RESCHEDULED'
    )
    AND (
      v_is_operator
      OR a.barber_id = v_barber_id
    )
    AND us.dismissed_at IS NULL
  ORDER BY n.feed_sequence DESC, n.created_at DESC
  LIMIT 1000;
END;
$$;

REVOKE ALL ON FUNCTION public.read_staff_activity_notifications() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.read_staff_activity_notifications() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
