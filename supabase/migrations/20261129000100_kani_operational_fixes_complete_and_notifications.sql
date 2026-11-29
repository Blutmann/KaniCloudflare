-- Migration: 20261129000100_kani_operational_fixes_complete_and_notifications.sql
-- Kani Barber Studio — Correcciones operativas:
-- 1. complete_appointment permite operadores (ADMIN y MANAGER) además del barbero asignado.
-- 2. create_appointment_notification_event sanitiza email/teléfono/duración/precio para evitar fallas en turnos manuales sin email o servicio "Otro".

CREATE OR REPLACE FUNCTION public.complete_appointment(
  p_appointment_id uuid,
  p_balance_paid boolean DEFAULT true
)
RETURNS TABLE (
  appointment_id uuid,
  appointment_status public.appointment_status,
  balance_paid boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_barber_id uuid;
  v_staff_barber_id uuid;
  v_is_operator boolean;
  v_curr_status public.appointment_status;
BEGIN
  v_is_operator := coalesce(public.is_operator(), false);
  v_staff_barber_id := public.current_staff_barber_id();

  SELECT barber_id, status INTO v_barber_id, v_curr_status
  FROM public.appointments
  WHERE id = p_appointment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPOINTMENT_NOT_FOUND';
  END IF;

  IF NOT v_is_operator AND (v_staff_barber_id IS NULL OR v_staff_barber_id IS DISTINCT FROM v_barber_id) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF v_curr_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'CANNOT_COMPLETE_CANCELLED_APPOINTMENT';
  END IF;

  UPDATE public.appointments
  SET status = 'COMPLETED',
      balance_paid = coalesce(p_balance_paid, true),
      updated_at = clock_timestamp()
  WHERE id = p_appointment_id;

  RETURN QUERY SELECT p_appointment_id, 'COMPLETED'::public.appointment_status, coalesce(p_balance_paid, true);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_appointment(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.complete_appointment(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_appointment_notification_event(
  p_appointment_id uuid,
  p_notification_type notification_type
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $function$
DECLARE
  v_token text := gen_random_uuid()::text;
  v_recipient_email text;
  v_recipient_phone text;
  v_client_name text;
  v_barber_name text;
  v_service_name text;
  v_booking_date date;
  v_start_time time;
  v_end_time time;
  v_client_notes text;
  v_service_price_ars integer;
  v_service_duration_minutes integer;
  v_down_payment_ars integer;
  v_transfer_alias text;
  v_transfer_cuit text;
  v_transfer_holder_name text;
BEGIN
  SELECT
    CASE
      WHEN nullif(trim(c.email), '') IS NOT NULL AND position('@' IN trim(c.email)) > 1
        THEN trim(c.email)
      ELSE NULL
    END,
    nullif(trim(c.phone), ''),
    coalesce(nullif(trim(a.booking_client_name), ''), nullif(trim(c.name), ''), 'Cliente'),
    b.name,
    coalesce(nullif(trim(a.custom_service_name), ''), s.name, 'Servicio especial'),
    a.booking_date,
    a.start_time,
    a.end_time,
    a.notes,
    greatest(coalesce(a.service_price_ars, s.price_ars, 0), 0),
    greatest(
      coalesce(round(extract(epoch FROM (a.end_time - a.start_time)) / 60)::integer, s.duration_minutes, 30),
      1
    ),
    coalesce(nullif(td.down_payment_ars, 10000), 5000),
    td.alias,
    td.cuit,
    td.holder_name
  INTO
    v_recipient_email,
    v_recipient_phone,
    v_client_name,
    v_barber_name,
    v_service_name,
    v_booking_date,
    v_start_time,
    v_end_time,
    v_client_notes,
    v_service_price_ars,
    v_service_duration_minutes,
    v_down_payment_ars,
    v_transfer_alias,
    v_transfer_cuit,
    v_transfer_holder_name
  FROM public.appointments a
  JOIN public.clients c ON c.id = a.client_id
  JOIN public.barbers b ON b.id = a.barber_id
  LEFT JOIN public.services s ON s.id = a.service_id
  LEFT JOIN public.barber_transfer_details td
    ON td.barber_id = a.barber_id
    AND td.active = true
  WHERE a.id = p_appointment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'APPOINTMENT_NOT_FOUND';
  END IF;

  INSERT INTO public.appointment_notification_events (
    appointment_id, notification_type, recipient_email, recipient_phone, client_name, barber_name,
    service_name, booking_date, start_time, end_time, client_notes,
    service_price_ars, service_duration_minutes, down_payment_ars,
    transfer_alias, transfer_cuit, transfer_holder_name, claim_token_digest
  ) VALUES (
    p_appointment_id, p_notification_type, v_recipient_email, v_recipient_phone, v_client_name,
    v_barber_name, v_service_name, v_booking_date, v_start_time, v_end_time,
    v_client_notes, v_service_price_ars, v_service_duration_minutes,
    coalesce(v_down_payment_ars, 5000), v_transfer_alias, v_transfer_cuit, v_transfer_holder_name,
    encode(digest(v_token, 'sha256'), 'hex')
  )
  ON CONFLICT (appointment_id, notification_type) DO NOTHING;

  IF FOUND THEN
    RETURN v_token;
  END IF;
  RETURN NULL;
END;
$function$;
