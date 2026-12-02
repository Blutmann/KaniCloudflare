-- Migration: 20261202120000_kani_staff_appointment_reschedule.sql
-- Kani Barber Studio — Reprogramación de turnos por staff (ADMIN, MANAGER, BARBER)
-- Migración local (NO ejecutar sobre Supabase remoto/producción sin autorización explícita).
--
-- Incluye:
--   1. Columnas de trazabilidad en public.appointments:
--      rescheduled_at, previous_booking_date, previous_start_time, reschedule_count.
--   2. Valores de enum 'RESCHEDULED' (notification_type) y 'APPOINTMENT_RESCHEDULED' (admin_activity_event_type).
--   3. Columnas previous_booking_date / previous_start_time en appointment_notification_events
--      y soporte multi-reprogramación (índice único parcial excluyendo RESCHEDULED).
--   4. Columnas previous_event_date / previous_event_time en admin_activity_notifications
--      y actualización de los RPCs de actividad para incluir APPOINTMENT_RESCHEDULED.
--   5. RPC transaccional public.reschedule_appointment_by_staff(...) con:
--      - Validación estricta de rol y alcance (ADMIN/MANAGER cualquier turno; BARBER solo su barber_id).
--      - Validación de estado CONFIRMED (incluyendo turnos pasados pendientes de cierre).
--      - Exclusión estricta de turnos fijos/recurrentes (recurring_rule_id IS NOT NULL).
--      - Validación de fecha/hora futura en zona horaria America/Argentina/Buenos_Aires.
--      - Verificación real de disponibilidad del mismo barbero y duración del servicio
--        con lock transaccional anti double-booking.
--      - Preservación intacta de señas, payment_attempts y códigos de beneficio.
--      - Registro atómico de actividad (admin_activity_notifications), cola de Google Calendar
--        (UPSERT preservando google_event_id) y evento de notificación RESCHEDULED.

-- ==============================================================================
-- 1. ENUMS (fuera de bloque transaccional explícito)
-- ==============================================================================

ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'RESCHEDULED';
ALTER TYPE public.admin_activity_event_type ADD VALUE IF NOT EXISTS 'APPOINTMENT_RESCHEDULED';

-- ==============================================================================
-- 2. COLUMNAS DE TRAZABILIDAD EN public.appointments
-- ==============================================================================

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS rescheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS previous_booking_date date,
  ADD COLUMN IF NOT EXISTS previous_start_time time without time zone,
  ADD COLUMN IF NOT EXISTS reschedule_count integer NOT NULL DEFAULT 0;

-- ==============================================================================
-- 3. SOPORTE RESCHEDULED EN appointment_notification_events
-- ==============================================================================

ALTER TABLE public.appointment_notification_events
  ADD COLUMN IF NOT EXISTS previous_booking_date date,
  ADD COLUMN IF NOT EXISTS previous_start_time time without time zone;

-- Reemplazar unicidad estricta (appointment_id, notification_type) por índice único parcial
-- que preserva la unicidad de NEW_REQUEST / CONFIRMED / CANCELLED y permite múltiples
-- eventos RESCHEDULED históricos por turno.
ALTER TABLE public.appointment_notification_events
  DROP CONSTRAINT IF EXISTS appointment_notification_events_appointment_id_notification_type_key;

DROP INDEX IF EXISTS public.appointment_notification_events_appointment_type_unique;

CREATE UNIQUE INDEX IF NOT EXISTS appointment_notification_events_appointment_type_unique
  ON public.appointment_notification_events (appointment_id, notification_type)
  WHERE notification_type IN (
    'NEW_REQUEST'::public.notification_type,
    'CONFIRMED'::public.notification_type,
    'CANCELLED'::public.notification_type
  );

CREATE OR REPLACE FUNCTION public.create_appointment_notification_event(
  p_appointment_id uuid,
  p_notification_type public.notification_type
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
  v_previous_booking_date date;
  v_previous_start_time time;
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
    a.previous_booking_date,
    a.previous_start_time,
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
    v_previous_booking_date,
    v_previous_start_time,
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

  IF p_notification_type::text = 'RESCHEDULED' THEN
    INSERT INTO public.appointment_notification_events (
      appointment_id, notification_type, recipient_email, recipient_phone, client_name, barber_name,
      service_name, booking_date, start_time, end_time, previous_booking_date, previous_start_time,
      client_notes, service_price_ars, service_duration_minutes, down_payment_ars,
      transfer_alias, transfer_cuit, transfer_holder_name, claim_token_digest
    ) VALUES (
      p_appointment_id, p_notification_type, v_recipient_email, v_recipient_phone, v_client_name,
      v_barber_name, v_service_name, v_booking_date, v_start_time, v_end_time,
      v_previous_booking_date, v_previous_start_time,
      v_client_notes, v_service_price_ars, v_service_duration_minutes,
      coalesce(v_down_payment_ars, 5000), v_transfer_alias, v_transfer_cuit, v_transfer_holder_name,
      encode(digest(v_token, 'sha256'), 'hex')
    );
    RETURN v_token;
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
  ON CONFLICT (appointment_id, notification_type)
  WHERE (
    notification_type IN (
      'NEW_REQUEST'::public.notification_type,
      'CONFIRMED'::public.notification_type,
      'CANCELLED'::public.notification_type
    )
  )
  DO NOTHING;

  IF FOUND THEN
    RETURN v_token;
  END IF;
  RETURN NULL;
END;
$function$;

DROP FUNCTION IF EXISTS public.claim_appointment_notification(uuid, text);

CREATE FUNCTION public.claim_appointment_notification(
  p_appointment_id uuid,
  p_claim_token text
)
RETURNS TABLE (
  notification_id uuid,
  notification_type public.notification_type,
  recipient_email text,
  recipient_phone text,
  client_name text,
  barber_name text,
  service_name text,
  booking_date date,
  start_time time without time zone,
  end_time time without time zone,
  client_notes text,
  service_price_ars integer,
  service_duration_minutes integer,
  down_payment_ars integer,
  transfer_alias text,
  transfer_cuit text,
  transfer_holder_name text,
  dispatch_status text,
  attempt integer,
  previous_booking_date date,
  previous_start_time time without time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'pg_catalog', 'extensions'
AS $$
DECLARE
  v_event public.appointment_notification_events%rowtype;
BEGIN
  IF p_claim_token IS NULL OR length(trim(p_claim_token)) < 20 THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'NOTIFICATION_CLAIM_INVALID';
  END IF;

  SELECT e.* INTO v_event
  FROM public.appointment_notification_events e
  WHERE e.appointment_id = p_appointment_id
    AND e.claim_token_digest = encode(digest(p_claim_token, 'sha256'), 'hex')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'NOTIFICATION_CLAIM_INVALID';
  END IF;

  IF v_event.status = 'SENT' THEN
    RETURN QUERY
    SELECT v_event.id, v_event.notification_type, v_event.recipient_email,
           v_event.recipient_phone, v_event.client_name, v_event.barber_name,
           v_event.service_name, v_event.booking_date, v_event.start_time,
           v_event.end_time, v_event.client_notes, v_event.service_price_ars,
           v_event.service_duration_minutes, v_event.down_payment_ars,
           v_event.transfer_alias, v_event.transfer_cuit,
           v_event.transfer_holder_name, 'ALREADY_SENT'::text, v_event.attempts,
           v_event.previous_booking_date, v_event.previous_start_time;
    RETURN;
  END IF;

  IF v_event.status = 'SENDING' AND v_event.updated_at > now() - interval '10 minutes' THEN
    RETURN QUERY
    SELECT v_event.id, v_event.notification_type, v_event.recipient_email,
           v_event.recipient_phone, v_event.client_name, v_event.barber_name,
           v_event.service_name, v_event.booking_date, v_event.start_time,
           v_event.end_time, v_event.client_notes, v_event.service_price_ars,
           v_event.service_duration_minutes, v_event.down_payment_ars,
           v_event.transfer_alias, v_event.transfer_cuit,
           v_event.transfer_holder_name, 'IN_PROGRESS'::text, v_event.attempts,
           v_event.previous_booking_date, v_event.previous_start_time;
    RETURN;
  END IF;

  UPDATE public.appointment_notification_events AS updated
  SET status = 'SENDING', attempts = updated.attempts + 1,
      last_error = null, updated_at = now()
  WHERE updated.id = v_event.id;

  RETURN QUERY
  SELECT v_event.id, v_event.notification_type, v_event.recipient_email,
         v_event.recipient_phone, v_event.client_name, v_event.barber_name,
         v_event.service_name, v_event.booking_date, v_event.start_time,
         v_event.end_time, v_event.client_notes, v_event.service_price_ars,
         v_event.service_duration_minutes, v_event.down_payment_ars,
         v_event.transfer_alias, v_event.transfer_cuit,
         v_event.transfer_holder_name, 'READY'::text, v_event.attempts + 1,
         v_event.previous_booking_date, v_event.previous_start_time;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_appointment_notification(uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION public.claim_appointment_notification(uuid, text) TO anon, authenticated, service_role;

-- ==============================================================================
-- 4. ACTIVIDAD DE STAFF (admin_activity_notifications) CON APPOINTMENT_RESCHEDULED
-- ==============================================================================

ALTER TABLE public.admin_activity_notifications
  ADD COLUMN IF NOT EXISTS previous_event_date date,
  ADD COLUMN IF NOT EXISTS previous_event_time time without time zone;

DROP POLICY IF EXISTS notification_visible_rescheduled ON public.admin_activity_notifications;
CREATE POLICY notification_visible_rescheduled
  ON public.admin_activity_notifications
  FOR SELECT TO authenticated
  USING (
    event_key IS NOT NULL
    AND deleted_at IS NULL
    AND event_type::text = 'APPOINTMENT_RESCHEDULED'
    AND (
      public.is_operator()
      OR (
        public.current_staff_barber_id() IS NOT NULL
        AND barber_id = public.current_staff_barber_id()
      )
    )
  );

CREATE OR REPLACE FUNCTION kani_private.staff_can_access_activity_notification(
  p_notification_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_activity_notifications n
    JOIN public.appointments a
      ON a.id = n.appointment_id
    WHERE n.id = p_notification_id
      AND n.event_key IS NOT NULL
      AND n.deleted_at IS NULL
      AND n.event_type::text IN (
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_CANCELLED',
        'APPOINTMENT_RESCHEDULED'
      )
      AND (
        public.is_operator()
        OR (
          public.current_staff_barber_id() IS NOT NULL
          AND a.barber_id = public.current_staff_barber_id()
        )
      )
  );
$$;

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
  LIMIT 80;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_staff_activity_notification_read(
  p_notification_id uuid,
  p_read_at timestamptz DEFAULT now()
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para actualizar notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.admin_activity_notifications n
    JOIN public.appointments a
      ON a.id = n.appointment_id
    WHERE n.id = p_notification_id
      AND n.event_key IS NOT NULL
      AND n.deleted_at IS NULL
      AND n.event_type::text IN (
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_CANCELLED',
        'APPOINTMENT_RESCHEDULED'
      )
      AND (
        v_is_operator
        OR (v_barber_id IS NOT NULL AND a.barber_id = v_barber_id)
      )
  ) THEN
    RAISE EXCEPTION 'Notificación no encontrada o fuera de alcance para este usuario.' USING errcode = '42501';
  END IF;

  INSERT INTO public.admin_activity_user_state (
    notification_id,
    user_id,
    read_at,
    created_at,
    updated_at
  )
  VALUES (
    p_notification_id,
    v_uid,
    p_read_at,
    now(),
    now()
  )
  ON CONFLICT (notification_id, user_id) DO UPDATE
    SET read_at = excluded.read_at,
        updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_all_staff_activity_notifications_read(
  p_before timestamptz DEFAULT null
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para actualizar notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT v_is_operator AND v_barber_id IS NULL THEN
    RAISE EXCEPTION 'Solo personal autorizado puede actualizar notificaciones.' USING errcode = '42501';
  END IF;

  INSERT INTO public.admin_activity_user_state (
    notification_id,
    user_id,
    read_at,
    created_at,
    updated_at
  )
  SELECT
    n.id,
    v_uid,
    v_now,
    v_now,
    v_now
  FROM public.admin_activity_notifications n
  JOIN public.appointments a
    ON a.id = n.appointment_id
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
    AND (p_before IS NULL OR n.created_at <= p_before)
    AND NOT EXISTS (
      SELECT 1
      FROM public.admin_activity_user_state us_d
      WHERE us_d.notification_id = n.id
        AND us_d.user_id = v_uid
        AND us_d.dismissed_at IS NOT NULL
    )
  ON CONFLICT (notification_id, user_id) DO UPDATE
    SET read_at = coalesce(public.admin_activity_user_state.read_at, excluded.read_at),
        updated_at = v_now
    WHERE public.admin_activity_user_state.dismissed_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_all_staff_activity_notifications_unread()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para actualizar notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT v_is_operator AND v_barber_id IS NULL THEN
    RAISE EXCEPTION 'Solo personal autorizado puede actualizar notificaciones.' USING errcode = '42501';
  END IF;

  UPDATE public.admin_activity_user_state us
     SET read_at = null,
         updated_at = now()
   WHERE us.user_id = v_uid
     AND us.dismissed_at IS NULL
     AND us.read_at IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.admin_activity_notifications n
       JOIN public.appointments a
         ON a.id = n.appointment_id
       WHERE n.id = us.notification_id
         AND n.event_key IS NOT NULL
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
     );
END;
$$;

CREATE OR REPLACE FUNCTION public.dismiss_staff_activity_notification_personal(
  p_notification_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para eliminar notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.admin_activity_notifications n
    JOIN public.appointments a
      ON a.id = n.appointment_id
    WHERE n.id = p_notification_id
      AND n.event_key IS NOT NULL
      AND n.deleted_at IS NULL
      AND n.event_type::text IN (
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_CANCELLED',
        'APPOINTMENT_RESCHEDULED'
      )
      AND (
        v_is_operator
        OR (v_barber_id IS NOT NULL AND a.barber_id = v_barber_id)
      )
  ) THEN
    RAISE EXCEPTION 'Notificación no encontrada o fuera de alcance para este usuario.' USING errcode = '42501';
  END IF;

  INSERT INTO public.admin_activity_user_state (
    notification_id,
    user_id,
    dismissed_at,
    created_at,
    updated_at
  )
  VALUES (
    p_notification_id,
    v_uid,
    now(),
    now(),
    now()
  )
  ON CONFLICT (notification_id, user_id) DO UPDATE
    SET dismissed_at = excluded.dismissed_at,
        updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.dismiss_all_staff_activity_notifications_personal(
  p_before timestamptz DEFAULT null
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean := coalesce(public.is_operator(), false);
  v_barber_id uuid := public.current_staff_barber_id();
  v_count integer := 0;
  v_now timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión requerida para eliminar notificaciones.' USING errcode = '42501';
  END IF;

  IF NOT v_is_operator AND v_barber_id IS NULL THEN
    RAISE EXCEPTION 'Solo personal autorizado puede eliminar notificaciones.' USING errcode = '42501';
  END IF;

  WITH upserted AS (
    INSERT INTO public.admin_activity_user_state (
      notification_id,
      user_id,
      dismissed_at,
      created_at,
      updated_at
    )
    SELECT
      n.id,
      v_uid,
      v_now,
      v_now,
      v_now
    FROM public.admin_activity_notifications n
    JOIN public.appointments a
      ON a.id = n.appointment_id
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
      AND (p_before IS NULL OR n.created_at <= p_before)
      AND NOT EXISTS (
        SELECT 1
        FROM public.admin_activity_user_state us_d
        WHERE us_d.notification_id = n.id
          AND us_d.user_id = v_uid
          AND us_d.dismissed_at IS NOT NULL
      )
    ON CONFLICT (notification_id, user_id) DO UPDATE
      SET dismissed_at = coalesce(public.admin_activity_user_state.dismissed_at, excluded.dismissed_at),
          updated_at = v_now
      WHERE public.admin_activity_user_state.dismissed_at IS NULL
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM upserted;

  RETURN v_count;
END;
$$;

-- ==============================================================================
-- 5. RPC TRANSACCIONAL: public.reschedule_appointment_by_staff
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.reschedule_appointment_by_staff(
  p_appointment_id uuid,
  p_new_booking_date date,
  p_new_start_time time without time zone
)
RETURNS TABLE (
  appointment_id uuid,
  barber_id uuid,
  barber_name text,
  client_name text,
  client_phone text,
  client_email text,
  service_name text,
  service_duration_minutes integer,
  previous_booking_date date,
  previous_start_time time without time zone,
  booking_date date,
  start_time time without time zone,
  end_time time without time zone,
  reschedule_count integer,
  rescheduled_at timestamptz,
  notification_claim_token text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
#variable_conflict use_column
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_operator boolean;
  v_staff_barber_id uuid;
  v_actor_display_name text;
  v_appt public.appointments%ROWTYPE;
  v_barber public.barbers%ROWTYPE;
  v_service public.services%ROWTYPE;
  v_client_name text;
  v_client_phone text;
  v_client_email text;
  v_service_name text;
  v_duration_min integer;
  v_duration interval;
  v_now_ar timestamp;
  v_start_at timestamp;
  v_end_at timestamp;
  v_new_end_time time;
  v_isodow integer;
  v_last_segment integer;
  v_prev_booking_date date;
  v_prev_start_time time;
  v_new_reschedule_count integer;
  v_rescheduled_at timestamptz;
  v_claim_token text;
  v_cal_id text;
BEGIN
  -- 1. Autenticación y rol/permisos de staff
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AUTH_REQUIRED';
  END IF;

  v_is_operator := coalesce(public.is_operator(), false);
  v_staff_barber_id := public.current_staff_barber_id();

  IF NOT v_is_operator AND v_staff_barber_id IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'STAFF_REQUIRED';
  END IF;

  IF p_appointment_id IS NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'APPOINTMENT_NOT_FOUND';
  END IF;
  IF p_new_booking_date IS NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'DATE_REQUIRED';
  END IF;
  IF p_new_start_time IS NULL
     OR extract(second FROM p_new_start_time) <> 0
     OR extract(minute FROM p_new_start_time)::int % 5 <> 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'START_TIME_NOT_ALLOWED';
  END IF;

  -- Lectura inicial para determinar barbero y fecha previa antes de tomar los advisory locks
  SELECT a.* INTO v_appt
  FROM public.appointments a
  WHERE a.id = p_appointment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'APPOINTMENT_NOT_FOUND';
  END IF;

  IF NOT v_is_operator AND v_appt.barber_id IS DISTINCT FROM v_staff_barber_id THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'APPOINTMENT_NOT_ALLOWED';
  END IF;

  -- 2. Lock transaccional anti double-booking (en orden determinista para evitar deadlocks)
  IF v_appt.booking_date = p_new_booking_date THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || p_new_booking_date::text, 0));
  ELSIF v_appt.booking_date < p_new_booking_date THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || v_appt.booking_date::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || p_new_booking_date::text, 0));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || p_new_booking_date::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || v_appt.booking_date::text, 0));
  END IF;

  -- Releer con bloqueo de fila bajo advisory lock
  SELECT a.* INTO STRICT v_appt
  FROM public.appointments a
  WHERE a.id = p_appointment_id
  FOR UPDATE;

  IF NOT v_is_operator AND v_appt.barber_id IS DISTINCT FROM v_staff_barber_id THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'APPOINTMENT_NOT_ALLOWED';
  END IF;

  -- 3. Validaciones de elegibilidad del turno (solo CONFIRMED, incluidos pasados; excluidos fijos/recurrentes)
  IF v_appt.status::text <> 'CONFIRMED' THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'RESCHEDULE_ONLY_CONFIRMED_ALLOWED';
  END IF;

  IF v_appt.recurring_rule_id IS NOT NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED';
  END IF;

  IF p_new_booking_date = v_appt.booking_date AND p_new_start_time = v_appt.start_time THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'RESCHEDULE_SAME_SLOT';
  END IF;

  -- La nueva fecha y horario deben ser futuros (hora Argentina)
  v_now_ar := timezone('America/Argentina/Buenos_Aires', clock_timestamp());
  v_start_at := (p_new_booking_date + p_new_start_time)::timestamp;
  IF v_start_at <= v_now_ar THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'RESCHEDULE_PAST_SLOT_NOT_ALLOWED';
  END IF;

  -- 4. Resolver mismo barbero y duración del mismo servicio (sin alterar precios, señas ni descuentos)
  SELECT b.* INTO STRICT v_barber
  FROM public.barbers b
  WHERE b.id = v_appt.barber_id
    AND b.active = true;

  IF v_appt.service_id IS NOT NULL THEN
    SELECT s.* INTO v_service
    FROM public.services s
    WHERE s.id = v_appt.service_id;
  END IF;

  v_service_name := coalesce(nullif(trim(v_appt.custom_service_name), ''), v_service.name, 'Servicio');
  v_duration_min := coalesce(
    v_service.duration_minutes,
    CASE
      WHEN v_appt.end_time > v_appt.start_time
        THEN round(extract(epoch FROM (v_appt.end_time - v_appt.start_time)) / 60)::integer
      ELSE round(extract(epoch FROM ((v_appt.end_time + interval '24 hours') - v_appt.start_time)) / 60)::integer
    END,
    45
  );
  IF v_duration_min IS NULL OR v_duration_min < 15 THEN
    v_duration_min := 45;
  END IF;

  v_duration := v_duration_min * interval '1 minute';
  v_end_at := v_start_at + v_duration;
  v_new_end_time := v_end_at::time;
  v_isodow := extract(isodow FROM p_new_booking_date)::int;

  -- 5. Garantizar atómicamente los slots base del mismo barbero para la nueva fecha
  IF v_barber.name = 'Franco' AND v_isodow = 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    VALUES
      (v_barber.id, p_new_booking_date, time '15:00:00', time '15:45:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '15:45:00', time '16:30:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '16:30:00', time '17:15:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '17:15:00', time '18:00:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '18:00:00', time '18:45:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '18:45:00', time '19:30:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '19:30:00', time '20:00:00', 'AVAILABLE')
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name = 'Lautaro' AND v_isodow BETWEEN 1 AND 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_new_booking_date,
      gs::time,
      (gs + interval '45 minutes')::time,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name = 'Gonzalo' AND v_isodow IN (1, 3, 5, 6) THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_new_booking_date,
      gs::time,
      (gs + interval '45 minutes')::time,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name = 'Gonzalo' AND v_isodow IN (2, 4) THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_new_booking_date,
      gs::time,
      (gs + interval '45 minutes')::time,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 11:00:00',
      timestamp '2000-01-01 19:15:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name IN ('Valentín', 'Valentin') AND v_isodow BETWEEN 2 AND 5 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_new_booking_date,
      gs::time,
      (gs + interval '45 minutes')::time,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 12:00:00',
      timestamp '2000-01-01 19:30:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name IN ('Valentín', 'Valentin') AND v_isodow = 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_new_booking_date,
      gs::time,
      (gs + interval '45 minutes')::time,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;
  END IF;

  -- 6. Verificar cobertura de disponibilidad real (slots explícitos/base o reglas recurrentes) sin bloqueos UNAVAILABLE
  v_last_segment := ceil(extract(epoch FROM v_duration) / 300)::integer - 1;

  IF EXISTS (
    SELECT 1
    FROM generate_series(0, v_last_segment) AS requested(segment_index)
    WHERE NOT EXISTS (
      SELECT 1
      FROM (
        SELECT
          slot.slot_date,
          slot.start_time,
          slot.end_time
        FROM public.barber_availability_slots slot
        WHERE slot.barber_id = v_barber.id
          AND slot.slot_date = p_new_booking_date
          AND slot.status = 'AVAILABLE'
        UNION ALL
        SELECT
          occ_date AS slot_date,
          coalesce(exc.override_start_time, r.start_time) AS start_time,
          coalesce(exc.override_end_time, r.end_time) AS end_time
        FROM public.recurring_availability_rules r
        CROSS JOIN LATERAL public.generate_recurrence_dates(
          r.start_date,
          r.frequency_type,
          r.end_type,
          r.end_date,
          r.max_occurrences,
          p_new_booking_date,
          p_new_booking_date,
          r.excluded_dates
        ) AS occ_date
        LEFT JOIN public.recurring_availability_exceptions exc
          ON exc.rule_id = r.id AND exc.exception_date = occ_date
        WHERE r.barber_id = v_barber.id
          AND r.active = true
          AND (exc.id IS NULL OR exc.exception_type = 'MODIFIED')
      ) avail
      WHERE tsrange(
        v_start_at + requested.segment_index * interval '5 minutes',
        v_start_at + (requested.segment_index + 1) * interval '5 minutes',
        '[)'
      ) <@ tsrange(
        (avail.slot_date + avail.start_time)::timestamp,
        ((avail.slot_date + CASE WHEN avail.end_time <= avail.start_time THEN 1 ELSE 0 END) + avail.end_time)::timestamp,
        '[)'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.barber_availability_slots blocked
        WHERE blocked.barber_id = v_barber.id
          AND blocked.slot_date = p_new_booking_date
          AND blocked.status = 'UNAVAILABLE'
          AND tsrange(
            v_start_at + requested.segment_index * interval '5 minutes',
            v_start_at + (requested.segment_index + 1) * interval '5 minutes',
            '[)'
          ) && tsrange(
            (blocked.slot_date + blocked.start_time)::timestamp,
            ((blocked.slot_date + CASE WHEN blocked.end_time <= blocked.start_time THEN 1 ELSE 0 END) + blocked.end_time)::timestamp,
            '[)'
          )
      )
    )
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'SLOT_UNAVAILABLE';
  END IF;

  -- 7. Verificar que no exista solapamiento con otro turno activo (excluyendo el propio turno y holds vencidos > 7 min)
  IF EXISTS (
    SELECT 1
    FROM public.appointments existing
    WHERE existing.barber_id = v_barber.id
      AND existing.booking_date = p_new_booking_date
      AND existing.id <> p_appointment_id
      AND existing.status::text IN ('CONFIRMED', 'COMPLETED', 'PENDING')
      AND (
        existing.status::text <> 'PENDING'
        OR existing.created_at + interval '7 minutes' > clock_timestamp()
      )
      AND tsrange(
        (existing.booking_date + existing.start_time)::timestamp,
        ((existing.booking_date + CASE WHEN existing.end_time <= existing.start_time THEN 1 ELSE 0 END) + existing.end_time)::timestamp,
        '[)'
      ) && tsrange(v_start_at, v_end_at, '[)')
  ) THEN
    RAISE EXCEPTION USING errcode = '23P01', message = 'SLOT_ALREADY_BOOKED';
  END IF;

  -- 8. Actualizar fecha/hora y columnas de trazabilidad (preservando intactos pagos, señas y códigos de beneficio)
  v_prev_booking_date := v_appt.booking_date;
  v_prev_start_time := v_appt.start_time;

  UPDATE public.appointments AS a
  SET previous_booking_date = v_prev_booking_date,
      previous_start_time = v_prev_start_time,
      booking_date = p_new_booking_date,
      start_time = p_new_start_time,
      end_time = v_new_end_time,
      rescheduled_at = clock_timestamp(),
      reschedule_count = coalesce(a.reschedule_count, 0) + 1,
      updated_at = clock_timestamp()
  WHERE a.id = p_appointment_id
  RETURNING a.reschedule_count, a.rescheduled_at
  INTO v_new_reschedule_count, v_rescheduled_at;

  -- Garantizar explícitamente cola de Google Calendar en UPSERT / PENDING preservando google_event_id
  SELECT calendar_id INTO v_cal_id
  FROM public.barber_google_calendars
  WHERE barber_id = v_barber.id;

  INSERT INTO public.appointment_calendar_sync (
    appointment_id,
    barber_id,
    calendar_id,
    sync_action,
    sync_status,
    payload_checksum
  ) VALUES (
    p_appointment_id,
    v_barber.id,
    v_cal_id,
    'UPSERT',
    'PENDING',
    NULL
  )
  ON CONFLICT (appointment_id) DO UPDATE
  SET barber_id = EXCLUDED.barber_id,
      calendar_id = coalesce(EXCLUDED.calendar_id, public.appointment_calendar_sync.calendar_id),
      sync_action = 'UPSERT',
      sync_status = 'PENDING',
      payload_checksum = NULL,
      updated_at = clock_timestamp();

  -- 9. Datos del cliente y actor para actividad y notificaciones
  SELECT
    coalesce(nullif(trim(v_appt.booking_client_name), ''), nullif(trim(c.name), ''), 'Cliente'),
    nullif(trim(c.phone), ''),
    CASE
      WHEN nullif(trim(c.email), '') IS NOT NULL AND position('@' IN trim(c.email)) > 1
        THEN trim(c.email)
      ELSE NULL
    END
  INTO v_client_name, v_client_phone, v_client_email
  FROM public.clients c
  WHERE c.id = v_appt.client_id;

  SELECT sp.display_name
  INTO v_actor_display_name
  FROM public.staff_profiles sp
  WHERE sp.user_id = v_uid
    AND sp.active = true
  LIMIT 1;

  -- Registrar en actividad del panel (campanita / feed)
  INSERT INTO public.admin_activity_notifications (
    event_type,
    actor_user_id,
    actor_display_name,
    barber_id,
    appointment_id,
    barber_name,
    client_name,
    event_date,
    event_time,
    previous_event_date,
    previous_event_time,
    event_key
  ) VALUES (
    'APPOINTMENT_RESCHEDULED'::public.admin_activity_event_type,
    v_uid,
    coalesce(nullif(trim(v_actor_display_name), ''), 'Personal KANI'),
    v_barber.id,
    p_appointment_id,
    v_barber.name,
    coalesce(v_client_name, 'Cliente'),
    p_new_booking_date,
    p_new_start_time,
    v_prev_booking_date,
    v_prev_start_time,
    'APPOINTMENT_RESCHEDULED:' || p_appointment_id::text || ':' || v_new_reschedule_count::text
  );

  -- 10. Crear evento transaccional de notificación RESCHEDULED
  v_claim_token := public.create_appointment_notification_event(
    p_appointment_id,
    'RESCHEDULED'::public.notification_type
  );

  RETURN QUERY SELECT
    p_appointment_id,
    v_barber.id,
    v_barber.name,
    coalesce(v_client_name, 'Cliente'),
    v_client_phone,
    v_client_email,
    v_service_name,
    v_duration_min,
    v_prev_booking_date,
    v_prev_start_time,
    p_new_booking_date,
    p_new_start_time,
    v_new_end_time,
    v_new_reschedule_count,
    v_rescheduled_at,
    v_claim_token;
END;
$function$;

REVOKE ALL ON FUNCTION public.reschedule_appointment_by_staff(uuid, date, time without time zone) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment_by_staff(uuid, date, time without time zone) TO authenticated;

NOTIFY pgrst, 'reload schema';
