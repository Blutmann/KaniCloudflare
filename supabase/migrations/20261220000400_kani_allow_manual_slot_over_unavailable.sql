-- ==============================================================================
-- KANI BARBER STUDIO — PERMITIR AGREGAR HORARIO MANUAL SOBRE BLOQUEOS INACTIVOS
-- ==============================================================================
-- Cuando un barbero o operador agrega un horario manual (ej. 17:00 a 17:45)
-- que se superpone con una franja previamente desactivada (status = 'UNAVAILABLE',
-- sin cita activa), en lugar de lanzar AVAILABILITY_BLOCKED_START, limpia esa
-- franja inactiva superpuesta y crea/habilita el nuevo horario solicitado.
-- Mantiene intacta la protección contra citas activas (AVAILABILITY_APPOINTMENT_CONFLICT).
-- ==============================================================================

BEGIN;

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
    -- Permitir cualquier fecha vigente o futura, incluyendo domingos (para ADMIN y BARBER propio)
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

    -- Si hay franjas desactivadas (UNAVAILABLE) que se superponen con el nuevo horario manual
    -- (por ejemplo, al agregar 17:00 cuando 16:45 estaba desactivado), las removemos para
    -- permitir habilitar la nueva franja sin que quede bloqueada en read_valid_availability_starts.
    DELETE FROM public.barber_availability_slots s
    WHERE s.barber_id = p_barber_id
      AND s.slot_date = v_date
      AND s.status = 'UNAVAILABLE'
      AND s.start_time <> p_start_time
      AND tsrange(
        v_date + p_start_time,
        (v_date + CASE WHEN v_end_time <= p_start_time THEN 1 ELSE 0 END) + v_end_time,
        '[)'
      ) && tsrange(
        s.slot_date + s.start_time,
        (s.slot_date + CASE WHEN s.end_time <= s.start_time THEN 1 ELSE 0 END) + s.end_time,
        '[)'
      );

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

COMMIT;
