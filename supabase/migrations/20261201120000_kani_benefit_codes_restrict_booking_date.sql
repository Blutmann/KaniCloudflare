-- Migration: 20261201120000_kani_benefit_codes_restrict_booking_date.sql
-- Kani Barber Studio — Vigencia opcional por fecha del turno (restrict_to_booking_date)
-- 1. Agrega columna public.benefit_codes.restrict_to_booking_date (DEFAULT false para preservar códigos históricos).
-- 2. Actualiza RPCs administrativas (admin_create_benefit_code, admin_update_benefit_code_validity, admin_list_benefit_codes).
-- 3. Actualiza validación server-side en validate_and_quote_benefit_code y confirm_zero_deposit_appointment
--    comparando booking_date contra valid_from/valid_until en zona horaria America/Argentina/Buenos_Aires (inclusive).

-- ==============================================================================
-- 1. COLUMNA EN public.benefit_codes
-- ==============================================================================

ALTER TABLE public.benefit_codes
  ADD COLUMN IF NOT EXISTS restrict_to_booking_date boolean NOT NULL DEFAULT false;

-- ==============================================================================
-- 2. RPCS ADMINISTRATIVAS
-- ==============================================================================

DROP FUNCTION IF EXISTS public.admin_create_benefit_code(text, text, text, text, text, timestamptz, timestamptz, integer, text, integer);
DROP FUNCTION IF EXISTS public.admin_create_benefit_code(text, text, text, text, text, timestamptz, timestamptz, integer, text, integer, boolean);
CREATE OR REPLACE FUNCTION public.admin_create_benefit_code(
  p_type text,
  p_internal_note text DEFAULT NULL,
  p_code text DEFAULT NULL,
  p_usage_mode text DEFAULT 'SINGLE_USE',
  p_validity_type text DEFAULT 'NO_EXPIRATION',
  p_valid_from timestamptz DEFAULT clock_timestamp(),
  p_valid_until timestamptz DEFAULT NULL,
  p_duration_value integer DEFAULT NULL,
  p_duration_unit text DEFAULT NULL,
  p_max_uses integer DEFAULT NULL,
  p_restrict_to_booking_date boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_code text;
  v_creator_name text := 'Administrador';
  v_max_uses integer;
  v_restrict boolean;
  v_new_row public.benefit_codes%ROWTYPE;
BEGIN
  IF NOT public.check_is_admin_user() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_ADMIN_ONLY';
  END IF;

  IF p_type NOT IN ('NO_DEPOSIT', 'FREE_SERVICE', 'PERCENT_10', 'PERCENT_50') THEN
    RAISE EXCEPTION 'INVALID_BENEFIT_TYPE';
  END IF;

  IF p_usage_mode NOT IN ('SINGLE_USE', 'LIMITED_USE', 'REUSABLE') THEN
    RAISE EXCEPTION 'INVALID_USAGE_MODE';
  END IF;

  IF p_validity_type NOT IN ('NO_EXPIRATION', 'ONE_WEEK', 'ONE_MONTH', 'CUSTOM_DURATION', 'DATE_RANGE') THEN
    RAISE EXCEPTION 'INVALID_VALIDITY_TYPE';
  END IF;

  IF p_usage_mode = 'LIMITED_USE' THEN
    v_max_uses := COALESCE(NULLIF(p_max_uses, 0), 10);
    IF v_max_uses < 1 THEN
      RAISE EXCEPTION 'INVALID_MAX_USES';
    END IF;
  ELSIF p_usage_mode = 'SINGLE_USE' THEN
    v_max_uses := 1;
  ELSE
    v_max_uses := NULL;
  END IF;

  IF p_validity_type = 'NO_EXPIRATION' THEN
    v_restrict := false;
  ELSE
    v_restrict := COALESCE(p_restrict_to_booking_date, true);
  END IF;

  SELECT display_name INTO v_creator_name
  FROM public.staff_profiles
  WHERE user_id = auth.uid();

  IF p_code IS NOT NULL AND trim(p_code) <> '' THEN
    v_code := upper(regexp_replace(trim(p_code), '\s+', '-', 'g'));
  ELSE
    v_code := 'KANI-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4)) || '-' ||
              upper(substr(md5(random()::text || clock_timestamp()::text), 5, 4));
  END IF;

  IF EXISTS (SELECT 1 FROM public.benefit_codes WHERE code = v_code) THEN
    RAISE EXCEPTION 'BENEFIT_CODE_ALREADY_EXISTS: El código ya existe o fue utilizado previamente. Los códigos eliminados no pueden reutilizarse.';
  END IF;

  INSERT INTO public.benefit_codes (
    code,
    type,
    internal_note,
    status,
    usage_mode,
    max_uses,
    validity_type,
    valid_from,
    valid_until,
    validity_duration_value,
    validity_duration_unit,
    restrict_to_booking_date,
    created_by_user_id,
    created_by_display_name
  )
  VALUES (
    v_code,
    p_type,
    nullif(trim(p_internal_note), ''),
    'ACTIVE',
    p_usage_mode,
    v_max_uses,
    p_validity_type,
    COALESCE(p_valid_from, clock_timestamp()),
    p_valid_until,
    p_duration_value,
    p_duration_unit,
    v_restrict,
    auth.uid(),
    coalesce(v_creator_name, 'Administrador')
  )
  RETURNING * INTO v_new_row;

  RETURN to_jsonb(v_new_row);
END;
$$;

DROP FUNCTION IF EXISTS public.admin_update_benefit_code_validity(uuid, text, timestamptz, timestamptz, integer, text);
DROP FUNCTION IF EXISTS public.admin_update_benefit_code_validity(uuid, text, timestamptz, timestamptz, integer, text, boolean);
CREATE OR REPLACE FUNCTION public.admin_update_benefit_code_validity(
  p_code_id uuid,
  p_validity_type text,
  p_valid_from timestamptz,
  p_valid_until timestamptz DEFAULT NULL,
  p_duration_value integer DEFAULT NULL,
  p_duration_unit text DEFAULT NULL,
  p_restrict_to_booking_date boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_editor_name text := 'Administrador';
  v_restrict boolean;
  v_updated_row public.benefit_codes%ROWTYPE;
BEGIN
  IF NOT public.check_is_admin_user() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_ADMIN_ONLY';
  END IF;

  IF p_validity_type NOT IN ('NO_EXPIRATION', 'ONE_WEEK', 'ONE_MONTH', 'CUSTOM_DURATION', 'DATE_RANGE') THEN
    RAISE EXCEPTION 'INVALID_VALIDITY_TYPE';
  END IF;

  IF p_validity_type = 'NO_EXPIRATION' THEN
    v_restrict := false;
  ELSE
    v_restrict := COALESCE(p_restrict_to_booking_date, true);
  END IF;

  SELECT display_name INTO v_editor_name
  FROM public.staff_profiles
  WHERE user_id = auth.uid();

  UPDATE public.benefit_codes
  SET validity_type = p_validity_type,
      valid_from = COALESCE(p_valid_from, valid_from),
      valid_until = p_valid_until,
      validity_duration_value = p_duration_value,
      validity_duration_unit = p_duration_unit,
      restrict_to_booking_date = v_restrict,
      last_edited_at = clock_timestamp(),
      last_edited_by_user_id = auth.uid(),
      last_edited_by_display_name = coalesce(v_editor_name, 'Administrador'),
      updated_at = clock_timestamp()
  WHERE id = p_code_id
    AND deleted_at IS NULL
  RETURNING * INTO v_updated_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BENEFIT_CODE_NOT_FOUND_OR_DELETED';
  END IF;

  RETURN to_jsonb(v_updated_row);
END;
$$;

DROP FUNCTION IF EXISTS public.admin_list_benefit_codes();
DROP FUNCTION IF EXISTS public.admin_list_benefit_codes(boolean);
CREATE OR REPLACE FUNCTION public.admin_list_benefit_codes(
  p_include_deleted boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.check_is_admin_user() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_ADMIN_ONLY';
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'code', b.code,
      'type', b.type,
      'usageMode', b.usage_mode,
      'maxUses', CASE
        WHEN b.usage_mode = 'LIMITED_USE' THEN COALESCE(b.max_uses, 10)
        WHEN b.usage_mode = 'SINGLE_USE' THEN 1
        ELSE NULL
      END,
      'validityType', b.validity_type,
      'validFrom', b.valid_from,
      'validUntil', b.valid_until,
      'validityDurationValue', b.validity_duration_value,
      'validityDurationUnit', b.validity_duration_unit,
      'restrictToBookingDate', CASE
        WHEN b.validity_type = 'NO_EXPIRATION' THEN false
        ELSE COALESCE(b.restrict_to_booking_date, false)
      END,
      'timesUsed', b.times_used,
      'internalNote', b.internal_note,
      'rawStatus', b.status,
      'status', CASE
        WHEN b.deleted_at IS NOT NULL THEN 'DELETED'
        WHEN b.status = 'DISABLED' THEN 'DISABLED'
        WHEN b.usage_mode = 'SINGLE_USE' AND (b.status = 'CONSUMED' OR b.times_used > 0) THEN 'CONSUMED'
        WHEN b.usage_mode = 'LIMITED_USE' AND (b.status = 'CONSUMED' OR b.times_used >= COALESCE(b.max_uses, 10)) THEN 'CONSUMED'
        WHEN b.valid_until IS NOT NULL AND b.valid_until < clock_timestamp() THEN 'EXPIRED'
        WHEN b.valid_from IS NOT NULL AND b.valid_from > clock_timestamp() THEN 'SCHEDULED'
        ELSE 'ACTIVE'
      END,
      'isLockedInCheckout', (b.status = 'LOCKED' AND b.locked_expires_at > clock_timestamp()),
      'createdByUserId', b.created_by_user_id,
      'createdByDisplayName', b.created_by_display_name,
      'createdAt', b.created_at,
      'updatedAt', b.updated_at,
      'lastEditedAt', b.last_edited_at,
      'lastEditedByUserId', b.last_edited_by_user_id,
      'lastEditedByDisplayName', b.last_edited_by_display_name,
      'deletedAt', b.deleted_at,
      'deletedByUserId', b.deleted_by_user_id,
      'deletedByDisplayName', b.deleted_by_display_name,
      'consumedAt', b.consumed_at,
      'consumedAppointmentId', b.consumed_appointment_id,
      'consumedClientId', b.consumed_client_id,
      'clientName', c.name,
      'clientPhone', c.phone,
      'clientEmail', c.email,
      'appointmentRequestNumber', a.request_number,
      'appointmentDate', a.booking_date,
      'appointmentTime', to_char(a.start_time, 'HH24:MI'),
      'appointmentStatus', a.status,
      'appointmentService', s.name,
      'appointmentBarber', barb.name,
      'originalPriceArs', coalesce(a.benefit_original_price_ars, b.original_price_ars),
      'discountAmountArs', coalesce(a.benefit_discount_amount_ars, b.discount_amount_ars),
      'finalPriceArs', coalesce(a.benefit_final_price_ars, b.final_price_ars),
      'onlineDepositArs', coalesce(a.benefit_online_deposit_ars, b.online_deposit_ars),
      'inPersonBalanceArs', coalesce(a.benefit_in_person_balance_ars, b.in_person_balance_ars),
      'isAppointmentCancelled', (a.status = 'CANCELLED'),
      'usages', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', u.id,
            'appointmentId', u.appointment_id,
            'requestNumber', ua.request_number,
            'bookingDate', ua.booking_date,
            'bookingTime', to_char(ua.start_time, 'HH24:MI'),
            'appointmentStatus', ua.status,
            'serviceName', us.name,
            'barberName', ubarb.name,
            'clientId', u.client_id,
            'clientName', uc.name,
            'clientPhone', uc.phone,
            'clientEmail', uc.email,
            'usedAt', u.used_at,
            'originalPriceArs', coalesce(u.original_price_ars, ua.benefit_original_price_ars),
            'discountAmountArs', coalesce(u.discount_amount_ars, ua.benefit_discount_amount_ars),
            'finalPriceArs', coalesce(u.final_price_ars, ua.benefit_final_price_ars),
            'onlineDepositArs', coalesce(u.online_deposit_ars, ua.benefit_online_deposit_ars),
            'inPersonBalanceArs', coalesce(u.in_person_balance_ars, ua.benefit_in_person_balance_ars),
            'isAppointmentCancelled', (ua.status = 'CANCELLED')
          ) ORDER BY u.used_at DESC
        )
        FROM public.benefit_code_usages u
        LEFT JOIN public.appointments ua ON ua.id = u.appointment_id
        LEFT JOIN public.clients uc ON uc.id = coalesce(u.client_id, ua.client_id)
        LEFT JOIN public.services us ON us.id = ua.service_id
        LEFT JOIN public.barbers ubarb ON ubarb.id = ua.barber_id
        WHERE u.benefit_code_id = b.id
      ), '[]'::jsonb)
    ) ORDER BY b.created_at DESC
  ), '[]'::jsonb)
  INTO v_result
  FROM public.benefit_codes b
  LEFT JOIN public.appointments a ON a.id = b.consumed_appointment_id
  LEFT JOIN public.clients c ON c.id = COALESCE(b.consumed_client_id, a.client_id)
  LEFT JOIN public.services s ON s.id = a.service_id
  LEFT JOIN public.barbers barb ON barb.id = a.barber_id
  WHERE (p_include_deleted OR b.deleted_at IS NULL);

  RETURN v_result;
END;
$$;

-- ==============================================================================
-- 3. VALIDACIÓN DE VENTANA POR FECHA DE TURNO (HORA ARGENTINA)
-- ==============================================================================

DROP FUNCTION IF EXISTS public.validate_and_quote_benefit_code(text, text, text);
DROP FUNCTION IF EXISTS public.validate_and_quote_benefit_code(text, text, text, date);
CREATE OR REPLACE FUNCTION public.validate_and_quote_benefit_code(
  p_code text,
  p_service_name text,
  p_barber_name text,
  p_booking_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_norm text;
  v_benefit public.benefit_codes%ROWTYPE;
  v_max_uses integer;
  v_active_locks integer := 0;
  v_price integer;
  v_deposit numeric;
  v_discount integer := 0;
  v_final integer := 0;
  v_online_deposit integer := 0;
  v_balance integer := 0;
  v_skip boolean := false;
  v_label text := '';
  v_start_fmt text;
  v_end_fmt text;
  v_valid_from_ba date;
  v_valid_until_ba date;
BEGIN
  IF p_code IS NULL OR trim(p_code) = '' THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Ingresá un código de beneficio.');
  END IF;

  v_norm := upper(regexp_replace(trim(p_code), '\s+', '-', 'g'));

  SELECT * INTO v_benefit
  FROM public.benefit_codes
  WHERE code = v_norm;

  IF NOT FOUND OR v_benefit.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('valid', false, 'error', 'El código de beneficio no existe o es inválido.');
  END IF;

  IF v_benefit.status = 'DISABLED' THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Este código ha sido desactivado.');
  END IF;

  IF v_benefit.usage_mode = 'SINGLE_USE' AND (v_benefit.status = 'CONSUMED' OR v_benefit.times_used > 0) THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Este código ya fue utilizado en otra reserva.');
  END IF;

  IF v_benefit.usage_mode = 'LIMITED_USE' THEN
    v_max_uses := COALESCE(v_benefit.max_uses, 10);
    IF v_benefit.status = 'CONSUMED' OR v_benefit.times_used >= v_max_uses THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Este código alcanzó el límite máximo de usos disponibles.');
    END IF;
    SELECT count(*)::integer INTO v_active_locks
    FROM public.benefit_code_attempt_locks
    WHERE benefit_code_id = v_benefit.id
      AND expires_at > clock_timestamp();
    IF (v_benefit.times_used + v_active_locks) >= v_max_uses THEN
      RETURN jsonb_build_object('valid', false, 'error', 'Los últimos usos de este código se encuentran en proceso de reserva. Intentá nuevamente en unos minutos.');
    END IF;
  END IF;

  IF v_benefit.valid_from IS NOT NULL AND v_benefit.valid_from > clock_timestamp() THEN
    v_start_fmt := to_char(timezone('America/Argentina/Buenos_Aires', v_benefit.valid_from), 'DD/MM/YYYY');
    RETURN jsonb_build_object('valid', false, 'error', 'Este código de beneficio aún no está vigente (inicia el ' || v_start_fmt || ').');
  END IF;

  IF v_benefit.valid_until IS NOT NULL AND v_benefit.valid_until < clock_timestamp() THEN
    v_end_fmt := to_char(timezone('America/Argentina/Buenos_Aires', v_benefit.valid_until), 'DD/MM/YYYY');
    RETURN jsonb_build_object('valid', false, 'error', 'Este código de beneficio ha vencido (venció el ' || v_end_fmt || ').');
  END IF;

  IF COALESCE(v_benefit.restrict_to_booking_date, false)
     AND v_benefit.validity_type <> 'NO_EXPIRATION'
     AND p_booking_date IS NOT NULL THEN
    v_valid_from_ba := CASE WHEN v_benefit.valid_from IS NOT NULL THEN (timezone('America/Argentina/Buenos_Aires', v_benefit.valid_from))::date ELSE NULL END;
    v_valid_until_ba := CASE WHEN v_benefit.valid_until IS NOT NULL THEN (timezone('America/Argentina/Buenos_Aires', v_benefit.valid_until))::date ELSE NULL END;
    IF (v_valid_until_ba IS NOT NULL AND p_booking_date > v_valid_until_ba)
       OR (v_valid_from_ba IS NOT NULL AND p_booking_date < v_valid_from_ba) THEN
      v_end_fmt := to_char(timezone('America/Argentina/Buenos_Aires', COALESCE(v_benefit.valid_until, v_benefit.valid_from)), 'DD/MM/YYYY');
      RETURN jsonb_build_object(
        'valid', false,
        'error', 'BENEFIT_CODE_OUT_OF_BOOKING_WINDOW',
        'message', 'Este código solo aplica a turnos hasta el ' || v_end_fmt || '. Elegí una fecha dentro de esa vigencia o continuá sin descuento.'
      );
    END IF;
  END IF;

  IF v_benefit.usage_mode = 'SINGLE_USE' AND v_benefit.status = 'LOCKED' AND v_benefit.locked_expires_at > clock_timestamp() THEN
    RETURN jsonb_build_object('valid', false, 'error', 'El código se encuentra en uso en otro intento de reserva. Si no se completa, se liberará en unos minutos.');
  END IF;

  SELECT price_ars INTO v_price
  FROM public.services
  WHERE name = trim(p_service_name);

  IF v_price IS NULL THEN
    v_price := 25000;
  END IF;

  v_deposit := public.read_public_deposit_amount(trim(p_barber_name));
  IF v_deposit IS NULL OR v_deposit <= 0 THEN
    v_deposit := 5000;
  END IF;

  IF v_benefit.type = 'NO_DEPOSIT' THEN
    v_discount := 0;
    v_final := v_price;
    v_online_deposit := 0;
    v_balance := v_final;
    v_skip := true;
    v_label := 'Reserva sin seña';
  ELSIF v_benefit.type = 'FREE_SERVICE' THEN
    v_discount := v_price;
    v_final := 0;
    v_online_deposit := 0;
    v_balance := 0;
    v_skip := true;
    v_label := 'Servicio gratuito (100% bonificado)';
  ELSIF v_benefit.type = 'PERCENT_10' THEN
    v_discount := round(v_price * 0.10);
    v_final := greatest(0, v_price - v_discount);
    v_online_deposit := least(v_deposit::integer, v_final);
    v_balance := greatest(0, v_final - v_online_deposit);
    v_skip := (v_online_deposit = 0);
    v_label := 'Descuento del 10 %';
  ELSIF v_benefit.type = 'PERCENT_50' THEN
    v_discount := round(v_price * 0.50);
    v_final := greatest(0, v_price - v_discount);
    v_online_deposit := least(v_deposit::integer, v_final);
    v_balance := greatest(0, v_final - v_online_deposit);
    v_skip := (v_online_deposit = 0);
    v_label := 'Descuento del 50 %';
  ELSE
    RETURN jsonb_build_object('valid', false, 'error', 'Tipo de beneficio no reconocido.');
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'code', v_benefit.code,
    'benefitType', v_benefit.type,
    'usageMode', v_benefit.usage_mode,
    'restrictToBookingDate', CASE
      WHEN v_benefit.validity_type = 'NO_EXPIRATION' THEN false
      ELSE COALESCE(v_benefit.restrict_to_booking_date, false)
    END,
    'maxUses', CASE
      WHEN v_benefit.usage_mode = 'LIMITED_USE' THEN COALESCE(v_benefit.max_uses, 10)
      WHEN v_benefit.usage_mode = 'SINGLE_USE' THEN 1
      ELSE NULL
    END,
    'timesUsed', v_benefit.times_used,
    'benefitLabel', v_label,
    'originalPriceArs', v_price,
    'discountAmountArs', v_discount,
    'finalPriceArs', v_final,
    'onlineDepositArs', v_online_deposit,
    'inPersonBalanceArs', v_balance,
    'skipOnlinePayment', v_skip,
    'buttonLabel', case when v_skip then 'Reservar turno' else 'Pagar seña con tarjeta' end
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_zero_deposit_appointment(
  p_barber_name text,
  p_service_name text,
  p_booking_date date,
  p_start_time time,
  p_client_name text,
  p_client_phone text,
  p_client_email text,
  p_benefit_code text,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_norm text;
  v_benefit public.benefit_codes%ROWTYPE;
  v_max_uses integer;
  v_next_times_used integer;
  v_next_status text;
  v_appt_id uuid;
  v_req_num bigint;
  v_notif_token text;
  v_appt public.appointments%ROWTYPE;
  v_price integer;
  v_discount integer := 0;
  v_final integer := 0;
  v_balance integer := 0;
  v_client_id uuid;
  v_valid_from_ba date;
  v_valid_until_ba date;
  v_end_fmt text;
BEGIN
  IF p_benefit_code IS NULL OR trim(p_benefit_code) = '' THEN
    RAISE EXCEPTION 'BENEFIT_CODE_REQUIRED';
  END IF;

  v_norm := upper(regexp_replace(trim(p_benefit_code), '\s+', '-', 'g'));

  SELECT * INTO v_benefit
  FROM public.benefit_codes
  WHERE code = v_norm
  FOR UPDATE;

  IF NOT FOUND OR v_benefit.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'BENEFIT_CODE_NOT_FOUND';
  END IF;

  IF v_benefit.status = 'DISABLED' THEN
    RAISE EXCEPTION 'BENEFIT_CODE_DISABLED';
  END IF;

  IF v_benefit.usage_mode = 'SINGLE_USE' AND (v_benefit.status = 'CONSUMED' OR v_benefit.times_used > 0) THEN
    RAISE EXCEPTION 'BENEFIT_CODE_ALREADY_CONSUMED';
  END IF;

  IF v_benefit.usage_mode = 'LIMITED_USE' THEN
    v_max_uses := COALESCE(v_benefit.max_uses, 10);
    IF v_benefit.status = 'CONSUMED' OR v_benefit.times_used >= v_max_uses THEN
      RAISE EXCEPTION 'BENEFIT_CODE_EXHAUSTED';
    END IF;
  END IF;

  IF v_benefit.valid_from IS NOT NULL AND v_benefit.valid_from > clock_timestamp() THEN
    RAISE EXCEPTION 'BENEFIT_CODE_NOT_YET_VALID';
  END IF;

  IF v_benefit.valid_until IS NOT NULL AND v_benefit.valid_until < clock_timestamp() THEN
    RAISE EXCEPTION 'BENEFIT_CODE_EXPIRED';
  END IF;

  IF COALESCE(v_benefit.restrict_to_booking_date, false)
     AND v_benefit.validity_type <> 'NO_EXPIRATION'
     AND p_booking_date IS NOT NULL THEN
    v_valid_from_ba := CASE WHEN v_benefit.valid_from IS NOT NULL THEN (timezone('America/Argentina/Buenos_Aires', v_benefit.valid_from))::date ELSE NULL END;
    v_valid_until_ba := CASE WHEN v_benefit.valid_until IS NOT NULL THEN (timezone('America/Argentina/Buenos_Aires', v_benefit.valid_until))::date ELSE NULL END;
    IF (v_valid_until_ba IS NOT NULL AND p_booking_date > v_valid_until_ba)
       OR (v_valid_from_ba IS NOT NULL AND p_booking_date < v_valid_from_ba) THEN
      v_end_fmt := to_char(timezone('America/Argentina/Buenos_Aires', COALESCE(v_benefit.valid_until, v_benefit.valid_from)), 'DD/MM/YYYY');
      RAISE EXCEPTION 'BENEFIT_CODE_OUT_OF_BOOKING_WINDOW: Este código solo aplica a turnos hasta el %. Elegí una fecha dentro de esa vigencia o continuá sin descuento.', v_end_fmt;
    END IF;
  END IF;

  IF v_benefit.usage_mode = 'SINGLE_USE' AND v_benefit.status = 'LOCKED' THEN
    IF v_benefit.locked_expires_at IS NOT NULL AND v_benefit.locked_expires_at <= clock_timestamp() THEN
      UPDATE public.benefit_codes
      SET status = 'ACTIVE',
          locked_at = NULL,
          locked_expires_at = NULL,
          locked_attempt_id = NULL,
          updated_at = clock_timestamp()
      WHERE id = v_benefit.id;
    ELSE
      RAISE EXCEPTION 'BENEFIT_CODE_LOCKED';
    END IF;
  END IF;

  IF v_benefit.type NOT IN ('NO_DEPOSIT', 'FREE_SERVICE') THEN
    RAISE EXCEPTION 'BENEFIT_REQUIRES_ONLINE_PAYMENT';
  END IF;

  SELECT appointment_id, request_number, notification_claim_token
  INTO v_appt_id, v_req_num, v_notif_token
  FROM public.request_appointment(
    p_barber_name,
    p_service_name,
    p_booking_date,
    p_start_time,
    p_client_name,
    p_client_phone,
    p_client_email,
    p_notes
  );

  SELECT * INTO strict v_appt FROM public.appointments WHERE id = v_appt_id FOR UPDATE;
  v_client_id := v_appt.client_id;

  SELECT price_ars INTO v_price FROM public.services WHERE id = v_appt.service_id;
  IF v_price IS NULL THEN v_price := 25000; END IF;

  IF v_benefit.type = 'NO_DEPOSIT' THEN
    v_discount := 0;
    v_final := v_price;
    v_balance := v_final;
  ELSIF v_benefit.type = 'FREE_SERVICE' THEN
    v_discount := v_price;
    v_final := 0;
    v_balance := 0;
  END IF;

  PERFORM set_config('kani.verified_payment_appointment', v_appt_id::text, true);

  UPDATE public.appointments
  SET status = 'CONFIRMED',
      deposit_paid = false,
      deposit_amount_ars = 0,
      balance_paid = (v_benefit.type = 'FREE_SERVICE'),
      benefit_code_id = v_benefit.id,
      benefit_code = v_benefit.code,
      benefit_type = v_benefit.type,
      benefit_usage_mode = v_benefit.usage_mode,
      benefit_original_price_ars = v_price,
      benefit_discount_amount_ars = v_discount,
      benefit_final_price_ars = v_final,
      benefit_online_deposit_ars = 0,
      benefit_in_person_balance_ars = v_balance,
      updated_at = clock_timestamp()
  WHERE id = v_appt_id;

  PERFORM set_config('kani.verified_payment_appointment', '', true);

  INSERT INTO public.benefit_code_usages (
    benefit_code_id,
    appointment_id,
    client_id,
    used_at,
    original_price_ars,
    discount_amount_ars,
    final_price_ars,
    online_deposit_ars,
    in_person_balance_ars
  ) VALUES (
    v_benefit.id,
    v_appt_id,
    v_client_id,
    clock_timestamp(),
    v_price,
    v_discount,
    v_final,
    0,
    v_balance
  );

  v_next_times_used := v_benefit.times_used + 1;
  IF v_benefit.usage_mode = 'SINGLE_USE' THEN
    v_next_status := 'CONSUMED';
  ELSIF v_benefit.usage_mode = 'LIMITED_USE' AND v_next_times_used >= COALESCE(v_benefit.max_uses, 10) THEN
    v_next_status := 'CONSUMED';
  ELSE
    v_next_status := 'ACTIVE';
  END IF;

  UPDATE public.benefit_codes
  SET status = v_next_status,
      times_used = v_next_times_used,
      consumed_at = clock_timestamp(),
      consumed_appointment_id = v_appt_id,
      consumed_client_id = v_client_id,
      original_price_ars = v_price,
      discount_amount_ars = v_discount,
      final_price_ars = v_final,
      online_deposit_ars = 0,
      in_person_balance_ars = v_balance,
      locked_at = NULL,
      locked_expires_at = NULL,
      locked_attempt_id = NULL,
      updated_at = clock_timestamp()
  WHERE id = v_benefit.id;

  v_notif_token := public.create_appointment_notification_event(v_appt_id, 'CONFIRMED');

  RETURN jsonb_build_object(
    'confirmed', true,
    'appointmentId', v_appt_id,
    'requestNumber', v_req_num,
    'notificationClaimToken', v_notif_token,
    'benefitType', v_benefit.type,
    'usageMode', v_benefit.usage_mode,
    'timesUsed', v_next_times_used,
    'maxUses', CASE
      WHEN v_benefit.usage_mode = 'LIMITED_USE' THEN COALESCE(v_benefit.max_uses, 10)
      WHEN v_benefit.usage_mode = 'SINGLE_USE' THEN 1
      ELSE NULL
    END,
    'originalPriceArs', v_price,
    'discountAmountArs', v_discount,
    'finalPriceArs', v_final,
    'onlineDepositArs', 0,
    'inPersonBalanceArs', v_balance
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_create_benefit_code(text, text, text, text, text, timestamptz, timestamptz, integer, text, integer, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_benefit_code_validity(uuid, text, timestamptz, timestamptz, integer, text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_benefit_codes(boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.validate_and_quote_benefit_code(text, text, text, date) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_zero_deposit_appointment(text, text, date, time, text, text, text, text, text) TO public, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
