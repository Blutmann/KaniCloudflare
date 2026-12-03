-- Migration: 20261203120000_kani_drop_truncated_notification_events_unique_constraint.sql
-- Kani Barber Studio — Limpieza de constraint único truncado a 63 bytes en appointment_notification_events
-- Migración local (NO ejecutar sobre Supabase remoto/producción sin autorización explícita).
--
-- Contexto:
--   PostgreSQL trunca identificadores > 63 bytes, por lo que el constraint original
--   UNIQUE (appointment_id, notification_type) en public.appointment_notification_events
--   quedó creado en producción con el nombre truncado:
--     appointment_notification_even_appointment_id_notification_t_key
--   Al intentar reprogramar un mismo turno más de una vez (notification_type = 'RESCHEDULED'),
--   ese constraint global dispara 23505 (duplicate key value violates unique constraint).
--
-- Esta migración es 100% idempotente:
--   1. Elimina el constraint truncado (y el nombre completo por si existiera).
--   2. Garantiza que solo quede activo el índice único parcial
--      appointment_notification_events_appointment_type_unique para
--      NEW_REQUEST / CONFIRMED / CANCELLED, permitiendo múltiples eventos RESCHEDULED.

ALTER TABLE public.appointment_notification_events
  DROP CONSTRAINT IF EXISTS appointment_notification_even_appointment_id_notification_t_key;

ALTER TABLE public.appointment_notification_events
  DROP CONSTRAINT IF EXISTS appointment_notification_events_appointment_id_notification_type_key;

CREATE UNIQUE INDEX IF NOT EXISTS appointment_notification_events_appointment_type_unique
  ON public.appointment_notification_events (appointment_id, notification_type)
  WHERE notification_type IN (
    'NEW_REQUEST'::public.notification_type,
    'CONFIRMED'::public.notification_type,
    'CANCELLED'::public.notification_type
  );
