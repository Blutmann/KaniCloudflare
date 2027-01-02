-- Talo Bank Transfer (CVU/Alias) payment provider support for Lautaro, Valentín, and Franco.

-- 1. Allow 'TALO' in payment_attempts.provider and add provider_metadata jsonb
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT c.conname INTO v_constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'payment_attempts'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%provider%PAYWAY%MERCADO_PAGO%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.payment_attempts DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

ALTER TABLE public.payment_attempts
  DROP CONSTRAINT IF EXISTS payment_attempts_provider_check;

ALTER TABLE public.payment_attempts
  ADD CONSTRAINT payment_attempts_provider_check
  CHECK (provider IN ('PAYWAY', 'MERCADO_PAGO', 'TALO'));

ALTER TABLE public.payment_attempts
  ADD COLUMN IF NOT EXISTS provider_metadata jsonb;

-- 2. prepare_talo_attempt(): creates or reuses a PENDING appointment (7m hold) and a TALO payment_attempt.
--    If an uncharged CREATED PAYWAY attempt exists on the same appointment, cancels it so the client can switch to Talo.
CREATE OR REPLACE FUNCTION public.prepare_talo_attempt(
  p_attempt_id uuid,
  p_barber_name text,
  p_service_name text,
  p_booking_date date,
  p_start_time time,
  p_client_name text,
  p_client_phone text,
  p_client_email text,
  p_notes text DEFAULT NULL,
  p_existing_appointment_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_appt public.appointments%ROWTYPE;
  v_attempt public.payment_attempts%ROWTYPE;
  v_barber text;
  v_price integer;
  v_deposit numeric;
BEGIN
  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'PAYMENT_CONFIGURATION_INVALID';
  END IF;

  IF p_existing_appointment_id IS NULL THEN
    SELECT r.appointment_id INTO v_id
    FROM public.request_appointment(
      p_barber_name,
      p_service_name,
      p_booking_date,
      p_start_time,
      p_client_name,
      p_client_phone,
      p_client_email,
      p_notes
    ) r;
  ELSE
    v_id := p_existing_appointment_id;
  END IF;

  SELECT * INTO STRICT v_appt FROM public.appointments WHERE id = v_id;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || v_appt.booking_date::text, 0));
  SELECT * INTO STRICT v_appt FROM public.appointments WHERE id = v_id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1
    FROM public.appointments a
    JOIN public.barbers b ON b.id = a.barber_id
    JOIN public.services s ON s.id = a.service_id
    JOIN public.clients c ON c.id = a.client_id
    WHERE a.id = v_id
      AND b.name = trim(p_barber_name)
      AND s.name = trim(p_service_name)
      AND a.booking_date = p_booking_date
      AND a.start_time = p_start_time
      AND c.name = trim(p_client_name)
      AND lower(c.email) = lower(trim(p_client_email))
      AND c.phone = trim(p_client_phone)
      AND coalesce(a.notes, '') = trim(coalesce(p_notes, ''))
  ) THEN
    RAISE EXCEPTION 'CHECKOUT_RESERVATION_CHANGED';
  END IF;

  IF v_appt.status <> 'PENDING' OR v_appt.deposit_paid OR v_appt.created_at + interval '7 minutes' <= clock_timestamp() THEN
    RAISE EXCEPTION 'APPOINTMENT_NOT_PAYABLE';
  END IF;

  IF EXISTS (SELECT 1 FROM public.appointment_payment_orders WHERE appointment_id = v_id) THEN
    RAISE EXCEPTION 'PAYMENT_PROVIDER_CONFLICT';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_attempts
  WHERE appointment_id = v_id
    AND state IN ('CREATED', 'PROCESSING', 'APPROVED', 'UNKNOWN')
  FOR UPDATE;

  IF FOUND THEN
    IF v_attempt.provider = 'TALO' AND v_attempt.state IN ('CREATED', 'PROCESSING') AND v_attempt.expires_at > clock_timestamp() THEN
      RETURN to_jsonb(v_attempt);
    ELSIF v_attempt.provider = 'PAYWAY' AND v_attempt.state = 'CREATED' AND v_attempt.expires_at > clock_timestamp() THEN
      UPDATE public.payment_attempts
      SET state = 'CANCELLED',
          provider_status = 'cancelled',
          provider_code = 'switched_to_talo'
      WHERE id = v_attempt.id;
    ELSE
      RAISE EXCEPTION 'PAYMENT_REVIEW_REQUIRED';
    END IF;
  END IF;

  SELECT b.name, s.price_ars INTO v_barber, v_price
  FROM public.barbers b
  JOIN public.services s ON s.id = v_appt.service_id
  WHERE b.id = v_appt.barber_id;

  v_deposit := public.read_public_deposit_amount(v_barber);
  IF v_deposit IS NULL OR v_deposit <= 0 OR v_deposit > v_price THEN
    RAISE EXCEPTION 'DEPOSIT_CONFIGURATION_INVALID';
  END IF;

  INSERT INTO public.payment_attempts(
    id,
    appointment_id,
    provider,
    site_transaction_id,
    provider_site_id,
    amount_ars,
    amount_minor_units,
    expires_at
  )
  VALUES (
    p_attempt_id,
    v_id,
    'TALO',
    'TAL' || replace(p_attempt_id::text, '-', ''),
    NULL,
    v_deposit,
    (v_deposit * 100)::bigint,
    v_appt.created_at + interval '7 minutes'
  )
  RETURNING * INTO v_attempt;

  RETURN to_jsonb(v_attempt);
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_talo_attempt(uuid, text, text, date, time, text, text, text, text, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_talo_attempt(uuid, text, text, date, time, text, text, text, text, uuid) TO service_role;

-- 3. mark_talo_attempt_processing(): records Talo payment_id & CVU/alias metadata
CREATE OR REPLACE FUNCTION public.mark_talo_attempt_processing(
  p_attempt_id uuid,
  p_provider_transaction_id text,
  p_provider_status text DEFAULT 'pending',
  p_provider_code text DEFAULT 'transfer_created',
  p_metadata jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt public.payment_attempts%ROWTYPE;
BEGIN
  SELECT * INTO STRICT v_attempt
  FROM public.payment_attempts
  WHERE id = p_attempt_id AND provider = 'TALO'
  FOR UPDATE;

  IF v_attempt.state = 'PROCESSING' AND v_attempt.provider_transaction_id = p_provider_transaction_id THEN
    RETURN to_jsonb(v_attempt);
  END IF;

  IF v_attempt.state <> 'CREATED' THEN
    RAISE EXCEPTION 'PAYMENT_TRANSITION_INVALID';
  END IF;

  UPDATE public.payment_attempts
  SET state = 'PROCESSING',
      provider_transaction_id = p_provider_transaction_id,
      provider_status = p_provider_status,
      provider_code = p_provider_code,
      provider_metadata = coalesce(p_metadata, provider_metadata),
      processing_started_at = clock_timestamp()
  WHERE id = p_attempt_id
  RETURNING * INTO v_attempt;

  RETURN to_jsonb(v_attempt);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_talo_attempt_processing(uuid, text, text, text, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_talo_attempt_processing(uuid, text, text, text, jsonb) TO service_role;

-- 4. settle_talo_attempt(): settles a TALO attempt as APPROVED / REJECTED / UNKNOWN
CREATE OR REPLACE FUNCTION public.settle_talo_attempt(
  p_attempt_id uuid,
  p_state text,
  p_provider_id text DEFAULT NULL,
  p_provider_status text DEFAULT NULL,
  p_provider_code text DEFAULT NULL,
  p_metadata jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt public.payment_attempts%ROWTYPE;
BEGIN
  IF p_state NOT IN ('APPROVED', 'REJECTED', 'UNKNOWN') THEN
    RAISE EXCEPTION 'PAYMENT_TRANSITION_INVALID';
  END IF;

  SELECT * INTO STRICT v_attempt
  FROM public.payment_attempts
  WHERE id = p_attempt_id AND provider = 'TALO'
  FOR UPDATE;

  IF v_attempt.state = 'APPROVED' THEN
    RETURN to_jsonb(v_attempt);
  END IF;

  UPDATE public.payment_attempts
  SET state = p_state,
      provider_transaction_id = coalesce(provider_transaction_id, p_provider_id),
      provider_status = coalesce(p_provider_status, provider_status),
      provider_code = coalesce(p_provider_code, provider_code),
      provider_metadata = CASE
        WHEN p_metadata IS NULL THEN provider_metadata
        WHEN provider_metadata IS NULL THEN p_metadata
        ELSE provider_metadata || p_metadata
      END
  WHERE id = p_attempt_id
  RETURNING * INTO v_attempt;

  RETURN to_jsonb(v_attempt);
END;
$$;

REVOKE ALL ON FUNCTION public.settle_talo_attempt(uuid, text, text, text, text, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_talo_attempt(uuid, text, text, text, text, jsonb) TO service_role;

-- 5. confirm_verified_appointment_payment(): support 'TALO' alongside 'PAYWAY' and 'MERCADO_PAGO'
CREATE OR REPLACE FUNCTION public.confirm_verified_appointment_payment(
  p_appointment_id uuid,
  p_provider text,
  p_reference text,
  p_paid_amount numeric
)
RETURNS TABLE(appointment_status public.appointment_status, result_code text, notification_claim_token text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_appt public.appointments%ROWTYPE;
  v_order public.appointment_payment_orders%ROWTYPE;
  v_attempt public.payment_attempts%ROWTYPE;
  v_token text;
  v_resolution text;
  v_collision boolean;
  v_past boolean;
BEGIN
  SELECT * INTO v_appt FROM public.appointments WHERE id = p_appointment_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT null::public.appointment_status, 'APPOINTMENT_NOT_FOUND'::text, null::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_appt.barber_id::text || '|' || v_appt.booking_date::text, 0));
  SELECT * INTO v_appt FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;

  IF p_provider = 'MERCADO_PAGO' THEN
    SELECT * INTO v_order FROM public.appointment_payment_orders WHERE appointment_id = p_appointment_id FOR UPDATE;
    IF NOT FOUND OR p_reference IS NULL OR v_order.order_id IS DISTINCT FROM p_reference OR p_paid_amount IS DISTINCT FROM v_order.expected_amount_ars::numeric THEN
      RETURN QUERY SELECT v_appt.status, 'PAYMENT_MISMATCH'::text, null::text;
      RETURN;
    END IF;
    UPDATE public.appointment_payment_orders
    SET paid_amount_ars = p_paid_amount::integer, updated_at = now()
    WHERE appointment_id = p_appointment_id;
  ELSIF p_provider IN ('PAYWAY', 'TALO') THEN
    SELECT * INTO v_attempt
    FROM public.payment_attempts
    WHERE id = p_reference::uuid
      AND appointment_id = p_appointment_id
      AND provider = p_provider
    FOR UPDATE;
    IF NOT FOUND OR v_attempt.state <> 'APPROVED' OR v_attempt.provider_transaction_id IS NULL OR p_paid_amount IS DISTINCT FROM v_attempt.amount_ars THEN
      RETURN QUERY SELECT v_appt.status, 'PAYMENT_MISMATCH'::text, null::text;
      RETURN;
    END IF;
  ELSE
    RETURN QUERY SELECT v_appt.status, 'PAYMENT_MISMATCH'::text, null::text;
    RETURN;
  END IF;

  IF v_appt.status IN ('CONFIRMED', 'COMPLETED') THEN
    IF NOT v_appt.deposit_paid THEN
      UPDATE public.appointments
      SET deposit_paid = true,
          deposit_amount_ars = p_paid_amount::integer,
          balance_paid = CASE WHEN coalesce(service_price_ars, 0) <= p_paid_amount::integer THEN true ELSE balance_paid END,
          updated_at = now()
      WHERE id = p_appointment_id;
    END IF;
    IF p_provider IN ('PAYWAY', 'TALO') THEN
      UPDATE public.payment_attempts SET confirmation_status = 'ALREADY_CONFIRMED' WHERE id = v_attempt.id;
    END IF;
    RETURN QUERY SELECT v_appt.status, 'ALREADY_CONFIRMED'::text, null::text;
    RETURN;
  END IF;

  v_collision := EXISTS (
    SELECT 1 FROM public.appointments other
    WHERE other.barber_id = v_appt.barber_id
      AND other.booking_date = v_appt.booking_date
      AND other.id <> v_appt.id
      AND other.status IN ('PENDING', 'CONFIRMED', 'COMPLETED')
      AND other.start_time < v_appt.end_time
      AND other.end_time > v_appt.start_time
  );
  v_past := (v_appt.booking_date + v_appt.start_time <= timezone('America/Argentina/Buenos_Aires', now()));

  IF v_appt.status = 'CANCELLED' AND coalesce(v_appt.cancellation_reason, '') NOT IN ('PAYMENT_EXPIRED', 'HOLD_ABANDONED') THEN
    v_resolution := 'PAID_CANCELLED_REVIEW';
  ELSIF v_collision OR v_past THEN
    v_resolution := 'PAID_LATE_REVIEW';
  END IF;

  IF v_resolution IS NOT NULL THEN
    IF p_provider = 'MERCADO_PAGO' THEN
      UPDATE public.appointment_payment_orders SET reconciliation_status = v_resolution, updated_at = now() WHERE appointment_id = p_appointment_id;
    ELSE
      UPDATE public.payment_attempts SET confirmation_status = v_resolution WHERE id = v_attempt.id;
    END IF;
    RETURN QUERY SELECT v_appt.status, CASE WHEN v_resolution = 'PAID_CANCELLED_REVIEW' THEN 'APPOINTMENT_CANCELLED' ELSE 'SLOT_COLLISION_LATE_PAYMENT' END, null::text;
    RETURN;
  END IF;

  PERFORM set_config('kani.verified_payment_appointment', p_appointment_id::text, true);
  UPDATE public.appointments
  SET status = 'CONFIRMED',
      deposit_paid = true,
      deposit_amount_ars = p_paid_amount::integer,
      balance_paid = CASE WHEN coalesce(service_price_ars, 0) <= p_paid_amount::integer THEN true ELSE balance_paid END,
      cancellation_reason = null,
      cancelled_at = null,
      cancelled_by = null,
      updated_at = now()
  WHERE id = p_appointment_id;
  PERFORM set_config('kani.verified_payment_appointment', '', true);

  IF p_provider = 'MERCADO_PAGO' THEN
    UPDATE public.appointment_payment_orders SET reconciliation_status = 'CONFIRMED', updated_at = now() WHERE appointment_id = p_appointment_id;
  ELSE
    UPDATE public.payment_attempts SET confirmation_status = 'CONFIRMED' WHERE id = v_attempt.id;
  END IF;

  v_token := public.create_appointment_notification_event(p_appointment_id, 'CONFIRMED');
  RETURN QUERY SELECT 'CONFIRMED'::public.appointment_status, 'CONFIRMED'::text, v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_verified_appointment_payment(uuid, text, text, numeric) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_verified_appointment_payment(uuid, text, text, numeric) TO service_role;
