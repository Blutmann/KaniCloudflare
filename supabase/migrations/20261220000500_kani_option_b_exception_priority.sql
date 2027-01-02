-- ==============================================================================
-- KANI BARBER STUDIO — OPCIÓN B: EXCEPCIONES SIN ELIMINAR HORARIOS HABITUALES
-- ==============================================================================
-- 1. read_valid_availability_starts: prioriza los slots AVAILABLE explícitos
--    sobre franjas UNAVAILABLE superpuestas sin cita activa.
-- 2. create_availability_slots: permite crear un horario excepcional (ej. 17:00)
--    manteniendo la franja habitual (ej. 16:45) como Inactivo (UNAVAILABLE).
-- 3. update_availability_slot: al intentar reactivar una franja inactiva,
--    bloquea e informa si hay un turno reservado o un horario activo superpuesto.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. ACTUALIZAR public.read_valid_availability_starts
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.read_valid_availability_starts(
  p_barber_id uuid DEFAULT NULL::uuid,
  p_from_date date DEFAULT NULL::date,
  p_to_date date DEFAULT NULL::date
)
RETURNS TABLE(
  barber_id uuid,
  slot_date date,
  start_time time without time zone,
  is_exception boolean,
  compatible_services text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
#variable_conflict use_column
DECLARE
  v_from date := coalesce(p_from_date, (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::date);
  v_to date := coalesce(p_to_date, v_from + 21);
BEGIN
  IF v_from > v_to THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'DATE_RANGE_INVALID';
  END IF;

  RETURN QUERY
  WITH barber_base_schedule_defs AS (
    -- Lautaro: Lunes a Sábado (1..6), 10:00..19:00 cada 45m
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      gs::time AS start_time,
      (gs + interval '45 minutes')::time AS end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    WHERE b.name = 'Lautaro'
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) BETWEEN 1 AND 6
      AND (p_barber_id IS NULL OR b.id = p_barber_id)

    UNION ALL

    -- Gonzalo: Lunes, Miércoles, Viernes y Sábado (1, 3, 5, 6), 10:00..19:00 cada 45m
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      gs::time AS start_time,
      (gs + interval '45 minutes')::time AS end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    WHERE b.name = 'Gonzalo'
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) IN (1, 3, 5, 6)
      AND (p_barber_id IS NULL OR b.id = p_barber_id)

    UNION ALL

    -- Gonzalo: Martes y Jueves (2, 4), 11:00..19:15 cada 45m (termina 20:00)
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      gs::time AS start_time,
      (gs + interval '45 minutes')::time AS end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN generate_series(
      timestamp '2000-01-01 11:00:00',
      timestamp '2000-01-01 19:15:00',
      interval '45 minutes'
    ) AS gs
    WHERE b.name = 'Gonzalo'
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) IN (2, 4)
      AND (p_barber_id IS NULL OR b.id = p_barber_id)

    UNION ALL

    -- Valentín: Martes a Viernes (2..5), 12:00..19:30 cada 45m (Lunes = Franco sin slots base)
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      gs::time AS start_time,
      (gs + interval '45 minutes')::time AS end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN generate_series(
      timestamp '2000-01-01 12:00:00',
      timestamp '2000-01-01 19:30:00',
      interval '45 minutes'
    ) AS gs
    WHERE b.name IN ('Valentín', 'Valentin')
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) BETWEEN 2 AND 5
      AND (p_barber_id IS NULL OR b.id = p_barber_id)

    UNION ALL

    -- Valentín: Sábado (6), 10:00..19:00 cada 45m
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      gs::time AS start_time,
      (gs + interval '45 minutes')::time AS end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN generate_series(
      timestamp '2000-01-01 10:00:00',
      timestamp '2000-01-01 19:00:00',
      interval '45 minutes'
    ) AS gs
    WHERE b.name IN ('Valentín', 'Valentin')
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) = 6
      AND (p_barber_id IS NULL OR b.id = p_barber_id)

    UNION ALL

    -- Franco: Lunes a Sábado (1..6), 3 turnos base de 45m: 15:15, 16:45, 18:15
    SELECT
      b.id AS barber_id,
      b.name AS barber_name,
      d::date AS slot_date,
      slot_def.start_time,
      slot_def.end_time
    FROM public.barbers b
    CROSS JOIN generate_series(v_from, v_to, interval '1 day') AS d
    CROSS JOIN (
      VALUES
        (time '15:15:00', time '16:00:00'),
        (time '16:45:00', time '17:30:00'),
        (time '18:15:00', time '19:00:00')
    ) AS slot_def(start_time, end_time)
    WHERE b.name = 'Franco'
      AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
      AND extract(isodow from d) BETWEEN 1 AND 6
      AND (p_barber_id IS NULL OR b.id = p_barber_id)
  ), recurring_base_slots AS (
    SELECT
      def.barber_id,
      def.barber_name,
      def.slot_date,
      def.start_time,
      def.end_time,
      (def.slot_date + def.start_time)::timestamp AS slot_start_ts,
      ((def.slot_date + CASE WHEN def.end_time <= def.start_time THEN 1 ELSE 0 END) + def.end_time)::timestamp AS slot_end_ts
    FROM barber_base_schedule_defs def
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.barber_availability_slots blk
      WHERE blk.barber_id = def.barber_id
        AND blk.slot_date = def.slot_date
        AND blk.status = 'UNAVAILABLE'
        AND tsrange(
          def.slot_date + def.start_time,
          (def.slot_date + CASE WHEN def.end_time <= def.start_time THEN 1 ELSE 0 END) + def.end_time,
          '[)'
        ) && tsrange(
          blk.slot_date + blk.start_time,
          (blk.slot_date + CASE WHEN blk.end_time <= blk.start_time THEN 1 ELSE 0 END) + blk.end_time,
          '[)'
        )
    )
  ), dynamic_recurring_rule_slots AS (
    -- Reglas de disponibilidad recurrente configuradas por staff
    SELECT
      r.barber_id,
      occ_date AS slot_date,
      coalesce(exc.override_start_time, r.start_time) AS start_time,
      coalesce(exc.override_end_time, r.end_time) AS end_time,
      (occ_date + coalesce(exc.override_start_time, r.start_time))::timestamp AS slot_start_ts,
      ((occ_date + CASE WHEN coalesce(exc.override_end_time, r.end_time) <= coalesce(exc.override_start_time, r.start_time) THEN 1 ELSE 0 END) + coalesce(exc.override_end_time, r.end_time))::timestamp AS slot_end_ts
    FROM public.recurring_availability_rules r
    JOIN public.barbers b ON b.id = r.barber_id AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
    CROSS JOIN LATERAL public.generate_recurrence_dates(
      r.start_date,
      r.frequency_type,
      r.end_type,
      r.end_date,
      r.max_occurrences,
      v_from,
      v_to,
      r.excluded_dates
    ) AS occ_date
    LEFT JOIN public.recurring_availability_exceptions exc
      ON exc.rule_id = r.id AND exc.exception_date = occ_date
    WHERE r.active = true
      AND (p_barber_id IS NULL OR r.barber_id = p_barber_id)
      AND (exc.id IS NULL OR exc.exception_type = 'MODIFIED')
      AND NOT EXISTS (
        SELECT 1
        FROM public.barber_availability_slots blk
        WHERE blk.barber_id = r.barber_id
          AND blk.slot_date = occ_date
          AND blk.status = 'UNAVAILABLE'
          AND tsrange(
            occ_date + coalesce(exc.override_start_time, r.start_time),
            (occ_date + CASE WHEN coalesce(exc.override_end_time, r.end_time) <= coalesce(exc.override_start_time, r.start_time) THEN 1 ELSE 0 END) + coalesce(exc.override_end_time, r.end_time),
            '[)'
          ) && tsrange(
            blk.slot_date + blk.start_time,
            (blk.slot_date + CASE WHEN blk.end_time <= blk.start_time THEN 1 ELSE 0 END) + blk.end_time,
            '[)'
          )
      )
  ), stored_available_slots AS (
    -- Slots explícitos almacenados en BD (incluye manuales y extraordinarios)
    SELECT
      s.barber_id,
      s.slot_date,
      s.start_time,
      s.end_time,
      (s.slot_date + s.start_time)::timestamp AS slot_start_ts,
      ((s.slot_date + CASE WHEN s.end_time <= s.start_time THEN 1 ELSE 0 END) + s.end_time)::timestamp AS slot_end_ts
    FROM public.barber_availability_slots s
    JOIN public.barbers b ON b.id = s.barber_id AND b.active = true
      AND (b.public_booking_enabled OR coalesce((SELECT public.is_operator()), false) OR b.id = (SELECT public.current_staff_barber_id()))
    WHERE s.status = 'AVAILABLE'
      AND s.slot_date BETWEEN v_from AND v_to
      AND (p_barber_id IS NULL OR s.barber_id = p_barber_id)
      AND (s.end_time > s.start_time OR s.end_time = time '00:00:00')
  ), available_slots AS (
    SELECT s.barber_id, s.slot_date, s.start_time, s.end_time, s.slot_start_ts, s.slot_end_ts FROM stored_available_slots s
    UNION
    SELECT r.barber_id, r.slot_date, r.start_time, r.end_time, r.slot_start_ts, r.slot_end_ts FROM recurring_base_slots r
    UNION
    SELECT dr.barber_id, dr.slot_date, dr.start_time, dr.end_time, dr.slot_start_ts, dr.slot_end_ts FROM dynamic_recurring_rule_slots dr
  ), standard_candidates AS (
    -- Candidatos de la grilla oficial por barbero + día (sin desfasajes entre grillas :00, :15 y :30)
    SELECT DISTINCT
      r.barber_id,
      r.slot_date,
      r.slot_start_ts AS candidate_start,
      false AS is_exception
    FROM recurring_base_slots r
    WHERE r.barber_name <> 'Franco'
  ), franco_saturday_candidates AS (
    SELECT DISTINCT
      s.barber_id,
      s.slot_date,
      (s.slot_date + franco_time.t)::timestamp AS candidate_start,
      false AS is_exception
    FROM available_slots s
    JOIN public.barbers b ON b.id = s.barber_id AND b.name = 'Franco'
    CROSS JOIN (
      VALUES
        (time '15:15:00'),
        (time '16:45:00'),
        (time '18:15:00')
    ) AS franco_time(t)
    WHERE extract(isodow from s.slot_date) BETWEEN 1 AND 6
      AND (s.slot_date + franco_time.t)::timestamp >= s.slot_start_ts
      AND (s.slot_date + franco_time.t)::timestamp < s.slot_end_ts
  ), extended_candidates AS (
    -- Candidatos provenientes de horarios extraordinarios o reglas recurrentes cargadas por staff
    SELECT DISTINCT
      ext.barber_id,
      ext.slot_date,
      gs.candidate_start,
      true AS is_exception
    FROM (
      SELECT s.barber_id, s.slot_date, s.slot_start_ts, s.slot_end_ts FROM stored_available_slots s
      UNION
      SELECT dr.barber_id, dr.slot_date, dr.slot_start_ts, dr.slot_end_ts FROM dynamic_recurring_rule_slots dr
    ) ext
    CROSS JOIN LATERAL generate_series(
      ext.slot_start_ts,
      ext.slot_end_ts - interval '5 minutes',
      interval '45 minutes'
    ) AS gs(candidate_start)
    WHERE gs.candidate_start::date = ext.slot_date
  ), all_candidates AS (
    SELECT
      u.barber_id,
      u.slot_date,
      u.candidate_start,
      bool_and(u.is_exception) AS is_exception
    FROM (
      SELECT sc.barber_id, sc.slot_date, sc.candidate_start, sc.is_exception FROM standard_candidates sc
      UNION ALL
      SELECT fc.barber_id, fc.slot_date, fc.candidate_start, fc.is_exception FROM franco_saturday_candidates fc
      UNION ALL
      SELECT ec.barber_id, ec.slot_date, ec.candidate_start, ec.is_exception FROM extended_candidates ec
    ) u
    GROUP BY u.barber_id, u.slot_date, u.candidate_start
  )
  SELECT
    c.barber_id,
    c.slot_date,
    c.candidate_start::time AS start_time,
    c.is_exception,
    compatibility.compatible_services
  FROM all_candidates c
  CROSS JOIN LATERAL (
    SELECT coalesce(array_agg(svc.name ORDER BY svc.name), '{}'::text[]) AS compatible_services
    FROM public.services svc
    WHERE svc.active
      AND svc.duration_minutes > 0
      AND NOT EXISTS (
        SELECT 1
        FROM generate_series(
          0,
          ceil(svc.duration_minutes::numeric / 5)::integer - 1
        ) AS requested(segment_index)
        WHERE NOT EXISTS (
          SELECT 1
          FROM available_slots available
          WHERE available.barber_id = c.barber_id
            AND available.slot_date = c.slot_date
            AND tsrange(
              c.candidate_start + requested.segment_index * interval '5 minutes',
              c.candidate_start + (requested.segment_index + 1) * interval '5 minutes', '[)'
            ) <@ tsrange(
              available.slot_date + available.start_time,
              (available.slot_date + CASE WHEN available.end_time <= available.start_time THEN 1 ELSE 0 END) + available.end_time, '[)'
            )
            AND NOT EXISTS (
              SELECT 1
              FROM public.barber_availability_slots blocked
              WHERE blocked.barber_id = c.barber_id
                AND blocked.slot_date = c.slot_date
                AND blocked.status = 'UNAVAILABLE'
                AND tsrange(
                  c.candidate_start + requested.segment_index * interval '5 minutes',
                  c.candidate_start + (requested.segment_index + 1) * interval '5 minutes', '[)'
                ) && tsrange(
                  blocked.slot_date + blocked.start_time,
                  (blocked.slot_date + CASE WHEN blocked.end_time <= blocked.start_time THEN 1 ELSE 0 END) + blocked.end_time, '[)'
                )
                AND NOT EXISTS (
                  SELECT 1
                  FROM stored_available_slots sa
                  WHERE sa.barber_id = c.barber_id
                    AND sa.slot_date = c.slot_date
                    AND tsrange(
                      c.candidate_start + requested.segment_index * interval '5 minutes',
                      c.candidate_start + (requested.segment_index + 1) * interval '5 minutes', '[)'
                    ) <@ tsrange(sa.slot_start_ts, sa.slot_end_ts, '[)')
                )
            )
            AND NOT EXISTS (
              SELECT 1
              FROM public.appointments a
              WHERE a.barber_id = c.barber_id
                AND a.booking_date = c.slot_date
                AND a.status <> 'CANCELLED'
                AND tsrange(
                  c.candidate_start + requested.segment_index * interval '5 minutes',
                  c.candidate_start + (requested.segment_index + 1) * interval '5 minutes', '[)'
                ) && tsrange(
                  a.booking_date + a.start_time,
                  (a.booking_date + CASE WHEN a.end_time <= a.start_time THEN 1 ELSE 0 END) + a.end_time, '[)'
                )
            )
        )
      )
  ) compatibility
  WHERE cardinality(compatibility.compatible_services) > 0
  ORDER BY c.barber_id, c.slot_date, c.candidate_start;
END;
$function$;

REVOKE ALL ON FUNCTION public.read_valid_availability_starts(uuid, date, date) FROM public;
GRANT EXECUTE ON FUNCTION public.read_valid_availability_starts(uuid, date, date) TO anon, authenticated, service_role;


-- ==============================================================================
-- 2. ACTUALIZAR public.create_availability_slots (mantiene franjas UNAVAILABLE)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.create_availability_slots(
  p_barber_id uuid,
  p_slot_dates date[],
  p_start_time time without time zone,
  p_end_time time without time zone DEFAULT NULL::time without time zone
)
RETURNS SETOF public.barber_availability_slots
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_date date;
  v_today date := (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::date;
  v_is_admin boolean := public.is_operator();
  v_staff_barber_id uuid := public.current_staff_barber_id();
  v_end_time time;
  v_existing public.barber_availability_slots%ROWTYPE;
  v_slot public.barber_availability_slots%ROWTYPE;
  v_conflict_apt record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AUTH_REQUIRED';
  END IF;

  IF NOT v_is_admin AND (v_staff_barber_id IS NULL OR v_staff_barber_id IS DISTINCT FROM p_barber_id) THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AVAILABILITY_NOT_ALLOWED';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.barbers b WHERE b.id = p_barber_id AND b.active = true) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'BARBER_NOT_FOUND';
  END IF;

  IF p_slot_dates IS NULL OR cardinality(p_slot_dates) = 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'DATE_REQUIRED';
  END IF;

  IF p_start_time IS NULL
     OR extract(second from p_start_time) <> 0
     OR p_start_time < time '00:00'
     OR p_start_time > time '23:55'
     OR (extract(minute from p_start_time)::int % 5 <> 0 AND p_start_time <> time '00:00') THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'START_TIME_NOT_ALLOWED';
  END IF;

  IF p_end_time IS NOT NULL
     AND (extract(second from p_end_time) <> 0
       OR (extract(minute from p_end_time)::int % 5 <> 0)
       OR (p_end_time <= p_start_time AND p_end_time <> time '00:00:00')
       OR p_end_time > time '23:55') THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'END_TIME_INVALID';
  END IF;

  v_end_time := coalesce(
    p_end_time,
    (p_start_time + interval '45 minutes')::time
  );

  FOREACH v_date IN ARRAY p_slot_dates LOOP
    IF v_date IS NULL OR v_date < v_today THEN
      RAISE EXCEPTION USING errcode = '22023', message = 'AVAILABILITY_DATE_INVALID';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_barber_id::text || '|' || v_date::text, 0));

    SELECT s.* INTO v_existing
    FROM public.barber_availability_slots s
    WHERE s.barber_id = p_barber_id
      AND s.slot_date = v_date
      AND s.start_time = p_start_time
    LIMIT 1;

    SELECT a.start_time, a.end_time, b.name INTO v_conflict_apt
    FROM public.appointments a
    JOIN public.barbers b ON b.id = a.barber_id
    WHERE a.barber_id = p_barber_id
      AND a.booking_date = v_date
      AND a.status <> 'CANCELLED'
      AND tsrange(
        v_date + p_start_time,
        (v_date + CASE WHEN v_end_time <= p_start_time THEN 1 ELSE 0 END) + v_end_time,
        '[)'
      ) && tsrange(
        a.booking_date + a.start_time,
        (a.booking_date + CASE WHEN a.end_time <= a.start_time THEN 1 ELSE 0 END) + a.end_time,
        '[)'
      )
    ORDER BY a.start_time
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION USING errcode = '23P01',
        message = 'AVAILABILITY_APPOINTMENT_CONFLICT:' || v_conflict_apt.name || ':' || to_char(v_conflict_apt.start_time, 'HH24:MI') || ':' || to_char(v_conflict_apt.end_time, 'HH24:MI');
    END IF;

    IF v_existing.id IS NOT NULL THEN
      UPDATE public.barber_availability_slots
      SET end_time = v_end_time,
          status = 'AVAILABLE',
          updated_by = auth.uid(),
          updated_at = now()
      WHERE id = v_existing.id
      RETURNING * INTO v_slot;

      RETURN NEXT v_slot;
      CONTINUE;
    END IF;

    INSERT INTO public.barber_availability_slots (
      barber_id, slot_date, start_time, end_time, status, updated_by
    ) VALUES (
      p_barber_id, v_date, p_start_time, v_end_time, 'AVAILABLE', auth.uid()
    ) RETURNING * INTO v_slot;

    RETURN NEXT v_slot;
  END LOOP;
END;
$function$;

-- ==============================================================================
-- 3. ACTUALIZAR public.update_availability_slot (bloquea reactivación si hay cita o slot activo)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.update_availability_slot(
  p_slot_id uuid,
  p_status availability_status,
  p_internal_note text DEFAULT NULL::text
)
RETURNS SETOF public.barber_availability_slots
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_barber_id uuid;
  v_slot_date date;
  v_slot public.barber_availability_slots%ROWTYPE;
  v_conflict_apt record;
  v_conflict_slot record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AUTH_REQUIRED';
  END IF;

  IF p_internal_note IS NOT NULL AND length(p_internal_note) > 500 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'INTERNAL_NOTE_TOO_LONG';
  END IF;

  SELECT s.barber_id, s.slot_date INTO v_barber_id, v_slot_date
  FROM public.barber_availability_slots s
  WHERE s.id = p_slot_id
    AND (public.is_operator() OR s.barber_id = public.current_staff_barber_id());

  IF NOT found THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AVAILABILITY_NOT_ALLOWED';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_barber_id::text || '|' || v_slot_date::text, 0));

  SELECT s.* INTO v_slot
  FROM public.barber_availability_slots s
  WHERE s.id = p_slot_id
  FOR UPDATE;

  IF NOT found THEN
    RAISE EXCEPTION USING errcode = 'P0002', message = 'AVAILABILITY_NOT_FOUND';
  END IF;

  -- Comprobar conflicto con turno existente tanto al desactivar como al reactivar
  SELECT a.start_time, a.end_time, b.name INTO v_conflict_apt
  FROM public.appointments a
  JOIN public.barbers b ON b.id = a.barber_id
  WHERE a.barber_id = v_slot.barber_id
    AND a.booking_date = v_slot.slot_date
    AND a.status <> 'CANCELLED'
    AND tsrange(
      a.booking_date + a.start_time,
      (a.booking_date + CASE WHEN a.end_time <= a.start_time THEN 1 ELSE 0 END) + a.end_time,
      '[)'
    ) && tsrange(
      v_slot.slot_date + v_slot.start_time,
      (v_slot.slot_date + CASE WHEN v_slot.end_time <= v_slot.start_time THEN 1 ELSE 0 END) + v_slot.end_time,
      '[)'
    )
  ORDER BY a.start_time ASC
  LIMIT 1;

  IF found THEN
    RAISE EXCEPTION USING errcode = '23P01',
      message = 'AVAILABILITY_APPOINTMENT_CONFLICT:' || v_conflict_apt.name || ':' || to_char(v_conflict_apt.start_time, 'HH24:MI') || ':' || to_char(v_conflict_apt.end_time, 'HH24:MI');
  END IF;

  -- Al reactivar una franja inactiva, verificar si existe otro horario AVAILABLE superpuesto
  IF p_status = 'AVAILABLE' THEN
    SELECT s.start_time, s.end_time INTO v_conflict_slot
    FROM public.barber_availability_slots s
    WHERE s.barber_id = v_slot.barber_id
      AND s.slot_date = v_slot.slot_date
      AND s.id <> v_slot.id
      AND s.status = 'AVAILABLE'
      AND tsrange(
        s.slot_date + s.start_time,
        (s.slot_date + CASE WHEN s.end_time <= s.start_time THEN 1 ELSE 0 END) + s.end_time,
        '[)'
      ) && tsrange(
        v_slot.slot_date + v_slot.start_time,
        (v_slot.slot_date + CASE WHEN v_slot.end_time <= v_slot.start_time THEN 1 ELSE 0 END) + v_slot.end_time,
        '[)'
      )
    ORDER BY s.start_time ASC
    LIMIT 1;

    IF found THEN
      RAISE EXCEPTION USING errcode = '23P01',
        message = 'AVAILABILITY_AVAILABLE_OVERLAP:' || to_char(v_conflict_slot.start_time, 'HH24:MI') || ':' || to_char(v_conflict_slot.end_time, 'HH24:MI');
    END IF;
  END IF;

  UPDATE public.barber_availability_slots
  SET status = p_status,
      internal_note = nullif(trim(p_internal_note), ''),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = p_slot_id
  RETURNING * INTO v_slot;

  RETURN NEXT v_slot;
END;
$function$;

COMMIT;
