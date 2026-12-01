-- Migration: 20261201000100_kani_corte_barba_45m.sql
-- Unifica la duración de "Corte y barba" / "Corte + barba" a 45 minutos
-- y ajusta turnos existentes que habían quedado con 60 minutos.

BEGIN;

UPDATE public.services
SET duration_minutes = 45
WHERE name IN ('Corte y barba', 'Corte + barba', 'Corte + Barba');

UPDATE public.appointments a
SET end_time = (a.start_time + interval '45 minutes')::time,
    updated_at = now()
FROM public.services s
WHERE a.service_id = s.id
  AND s.name IN ('Corte y barba', 'Corte + barba', 'Corte + Barba')
  AND a.status IN ('PENDING', 'CONFIRMED', 'COMPLETED')
  AND (a.end_time - a.start_time) = interval '60 minutes';

COMMIT;
