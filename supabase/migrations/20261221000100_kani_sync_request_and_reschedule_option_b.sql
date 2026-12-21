-- KANI: Sincronizar request_appointment y reschedule_appointment_by_staff con Opción B y Franco 15:15|16:45|18:15
BEGIN;
-- ==============================================================================
-- 2. ACTUALIZAR public.request_appointment
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.request_appointment(
  p_barber_name text,
  p_service_name text,
  p_booking_date date,
  p_start_time time without time zone,
  p_client_name text,
  p_client_phone text,
  p_client_email text,
  p_notes text DEFAULT NULL::text
)
RETURNS TABLE(
  appointment_id uuid,
  appointment_status appointment_status,
  booking_date date,
  start_time time without time zone,
  end_time time without time zone,
  request_number bigint,
  notification_claim_token text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
#variable_conflict use_column
DECLARE
  v_barber public.barbers%ROWTYPE;
  v_service public.services%ROWTYPE;
  v_client_id uuid;
  v_clean_name text := trim(coalesce(p_client_name, ''));
  v_clean_phone text := trim(coalesce(p_client_phone, ''));
  v_clean_email text := lower(trim(coalesce(p_client_email, '')));
  v_duration interval;
  v_start_at timestamp;
  v_end_at timestamp;
  v_last_segment integer;
  v_effective_price integer;
  v_isodow integer;
BEGIN
  IF p_barber_name IS NULL OR length(trim(p_barber_name)) = 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'BARBER_REQUIRED';
  END IF;
  IF p_service_name IS NULL OR length(trim(p_service_name)) = 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'SERVICE_REQUIRED';
  END IF;
  IF length(v_clean_name) < 2 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'CLIENT_NAME_INVALID';
  END IF;
  IF length(regexp_replace(v_clean_phone, '[^0-9]', '', 'g')) < 6 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'CLIENT_PHONE_INVALID';
  END IF;
  IF v_clean_email IS NULL OR position('@' in v_clean_email) <= 1 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'CLIENT_EMAIL_INVALID';
  END IF;
  IF p_booking_date < (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::date
     OR p_booking_date > (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::date + 21 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'BOOKING_DATE_OUT_OF_RANGE';
  END IF;
  IF p_start_time IS NULL
     OR extract(second from p_start_time) <> 0
     OR extract(minute from p_start_time)::int % 5 <> 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'START_TIME_NOT_ALLOWED';
  END IF;

  SELECT b.* INTO STRICT v_barber
  FROM public.barbers b
  WHERE b.name = trim(p_barber_name)
    AND b.active = true;

  IF auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM public.staff_profiles WHERE user_id=auth.uid() AND role='BARBER')
   AND v_barber.id IS DISTINCT FROM public.current_staff_barber_id() THEN
   RAISE EXCEPTION USING errcode='42501',message='APPOINTMENT_NOT_ALLOWED';
  END IF;

  SELECT s.* INTO STRICT v_service
  FROM public.services s
  WHERE s.active = true
    AND (
      s.name = trim(p_service_name)
      OR (trim(p_service_name) IN ('Corte', 'Corte de cabello') AND s.name IN ('Corte', 'Corte de cabello'))
      OR (trim(p_service_name) IN ('Corte y barba', 'Corte + barba') AND s.name IN ('Corte y barba', 'Corte + barba'))
    )
  LIMIT 1;

  v_duration := v_service.duration_minutes * interval '1 minute';
  v_start_at := (p_booking_date + p_start_time)::timestamp;
  v_end_at := v_start_at + v_duration;
  v_isodow := extract(isodow from p_booking_date)::int;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_barber.id::text || '|' || p_booking_date::text, 0));

  -- Garantizar atómicamente los slots base por barbero + día en public.barber_availability_slots
  IF v_barber.name = 'Franco' AND v_isodow BETWEEN 1 AND 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    VALUES
      (v_barber.id, p_booking_date, time '15:15:00', time '16:00:00', 'AVAILABLE'),
      (v_barber.id, p_booking_date, time '16:45:00', time '17:30:00', 'AVAILABLE'),
      (v_barber.id, p_booking_date, time '18:15:00', time '19:00:00', 'AVAILABLE')
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;

  ELSIF v_barber.name = 'Lautaro' AND v_isodow BETWEEN 1 AND 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    SELECT
      v_barber.id,
      p_booking_date,
      gs::time AS slot_start,
      (gs + interval '45 minutes')::time AS slot_end,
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
      p_booking_date,
      gs::time AS slot_start,
      (gs + interval '45 minutes')::time AS slot_end,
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
      p_booking_date,
      gs::time AS slot_start,
      (gs + interval '45 minutes')::time AS slot_end,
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
      p_booking_date,
      gs::time AS slot_start,
      (gs + interval '45 minutes')::time AS slot_end,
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
      p_booking_date,
      gs::time AS slot_start,
      (gs + interval '45 minutes')::time AS slot_end,
      'AVAILABLE'::public.availability_status
    FROM generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    ON CONFLICT (barber_id, slot_date, start_time) DO NOTHING;
  END IF;
  -- Nota: Valentín los lunes (isodow = 1) no auto-materializa slots base (Franco).
  -- Si el staff agrega un horario extraordinario o regla recurrente el lunes, existirá
  -- en barber_availability_slots y será validado normalmente abajo.

  v_last_segment := ceil(extract(epoch from v_duration) / 300)::integer - 1;

  IF EXISTS (
    SELECT 1
    FROM generate_series(0, v_last_segment) AS requested(segment_index)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.barber_availability_slots slot
      WHERE slot.barber_id = v_barber.id
        AND slot.slot_date = p_booking_date
        AND slot.status = 'AVAILABLE'
        AND tsrange(
          v_start_at + requested.segment_index * interval '5 minutes',
          v_start_at + (requested.segment_index + 1) * interval '5 minutes',
          '[)'
        ) <@ tsrange(
          (slot.slot_date + slot.start_time)::timestamp,
          ((slot.slot_date + CASE WHEN slot.end_time <= slot.start_time THEN 1 ELSE 0 END) + slot.end_time)::timestamp,
          '[)'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.barber_availability_slots blocked
          WHERE blocked.barber_id = v_barber.id
            AND blocked.slot_date = p_booking_date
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
            AND NOT EXISTS (
              SELECT 1
              FROM public.barber_availability_slots sa
              WHERE sa.barber_id = v_barber.id
                AND sa.slot_date = p_booking_date
                AND sa.status = 'AVAILABLE'
                AND tsrange(
                  v_start_at + requested.segment_index * interval '5 minutes',
                  v_start_at + (requested.segment_index + 1) * interval '5 minutes',
                  '[)'
                ) <@ tsrange(
                  (sa.slot_date + sa.start_time)::timestamp,
                  ((sa.slot_date + CASE WHEN sa.end_time <= sa.start_time THEN 1 ELSE 0 END) + sa.end_time)::timestamp,
                  '[)'
                )
            )
        )
    )
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'SLOT_UNAVAILABLE';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.appointments a
    WHERE a.barber_id = v_barber.id
      AND a.booking_date = p_booking_date
      AND a.status <> 'CANCELLED'
      AND tsrange(
        (a.booking_date + a.start_time)::timestamp,
        ((a.booking_date + CASE WHEN a.end_time <= a.start_time THEN 1 ELSE 0 END) + a.end_time)::timestamp,
        '[)'
      ) && tsrange(v_start_at, v_end_at, '[)')
  ) THEN
    RAISE EXCEPTION USING errcode = '23P01', message = 'SLOT_ALREADY_BOOKED';
  END IF;

  -- Serialize contact reuse across public and staff flows after taking the agenda lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('client-phone:'||regexp_replace(v_clean_phone,'[^0-9]','','g'),0));
  SELECT c.id INTO v_client_id
  FROM public.clients c
  WHERE (c.email is null or lower(trim(coalesce(c.email,'')))=v_clean_email)
    AND regexp_replace(c.phone,'[^0-9]','','g')=regexp_replace(v_clean_phone,'[^0-9]','','g')
  ORDER BY c.deleted_at NULLS FIRST, c.created_at ASC
  LIMIT 1;

  IF v_client_id IS NULL THEN
    INSERT INTO public.clients (name, phone, email)
    VALUES (v_clean_name, v_clean_phone, v_clean_email)
    RETURNING id INTO v_client_id;
  ELSE
    UPDATE public.clients
    SET name = v_clean_name,
        phone = v_clean_phone,
        email = v_clean_email,
        deleted_at = NULL,
        updated_at = now()
    WHERE id = v_client_id;
  END IF;

  SELECT coalesce(
    (SELECT bsp.price_ars FROM public.barber_service_prices bsp WHERE bsp.barber_id = v_barber.id AND bsp.service_id = v_service.id AND bsp.active = true LIMIT 1),
    v_service.price_ars
  ) INTO v_effective_price;

  INSERT INTO public.appointments AS inserted (
    client_id,
    barber_id,
    service_id,
    booking_date,
    start_time,
    end_time,
    status,
    notes,
    booking_client_name,
    service_price_ars,
    deposit_amount_ars
  ) VALUES (
    v_client_id,
    v_barber.id,
    v_service.id,
    p_booking_date,
    p_start_time,
    v_end_at::time,
    'PENDING',
    nullif(trim(coalesce(p_notes, '')), ''),
    v_clean_name,
    v_effective_price,
    5000
  )
  RETURNING inserted.id,
            inserted.status,
            inserted.booking_date,
            inserted.start_time,
            inserted.end_time,
            inserted.request_number
  INTO appointment_id,
       appointment_status,
       booking_date,
       start_time,
       end_time,
       request_number;

  notification_claim_token := NULL;
  RETURN NEXT;
EXCEPTION
  WHEN no_data_found THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'BARBER_OR_SERVICE_NOT_FOUND';
END;
$function$;

REVOKE ALL ON FUNCTION public.request_appointment(text, text, date, time, text, text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.request_appointment(text, text, date, time, text, text, text, text) TO anon, authenticated, service_role;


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
  IF v_barber.name = 'Franco' AND v_isodow BETWEEN 1 AND 6 THEN
    INSERT INTO public.barber_availability_slots (barber_id, slot_date, start_time, end_time, status)
    VALUES
      (v_barber.id, p_new_booking_date, time '15:15:00', time '16:00:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '16:45:00', time '17:30:00', 'AVAILABLE'),
      (v_barber.id, p_new_booking_date, time '18:15:00', time '19:00:00', 'AVAILABLE')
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
          AND NOT EXISTS (
            SELECT 1
            FROM public.barber_availability_slots sa
            WHERE sa.barber_id = v_barber.id
              AND sa.slot_date = p_new_booking_date
              AND sa.status = 'AVAILABLE'
              AND tsrange(
                v_start_at + requested.segment_index * interval '5 minutes',
                v_start_at + (requested.segment_index + 1) * interval '5 minutes',
                '[)'
              ) <@ tsrange(
                (sa.slot_date + sa.start_time)::timestamp,
                ((sa.slot_date + CASE WHEN sa.end_time <= sa.start_time THEN 1 ELSE 0 END) + sa.end_time)::timestamp,
                '[)'
              )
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

COMMIT;
