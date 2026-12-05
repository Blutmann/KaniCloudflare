-- Agrega soporte para crear membresías gratuitas activas ($0) sin generar movimiento de caja.

DROP FUNCTION IF EXISTS public.create_client_membership(uuid, uuid, integer, jsonb, boolean, text, date, text);

CREATE OR REPLACE FUNCTION public.create_client_membership(
  p_client_id uuid,
  p_barber_id uuid,
  p_package_size integer, -- 4 o 10
  p_items jsonb, -- [{"service_name": "Corte", "quantity": 4, "unit_price_ars": 28000}]
  p_payment_now boolean DEFAULT false,
  p_payment_method text DEFAULT 'Efectivo',
  p_expires_at date DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_is_free boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_op boolean := coalesce(public.is_operator(), false);
  v_staff_barber_id uuid := public.current_staff_barber_id();
  v_actor_name text;
  v_client public.clients%ROWTYPE;
  v_discount_percent integer;
  v_plan_name text;
  v_item jsonb;
  v_srv_name text;
  v_qty integer;
  v_unit_price integer;
  v_service_id uuid;
  v_sum_qty integer := 0;
  v_subtotal_ars integer := 0;
  v_discount_ars integer := 0;
  v_total_ars integer := 0;
  v_membership public.client_memberships%ROWTYPE;
  v_payment_id uuid := NULL;
  v_target_barber_id uuid;
  v_is_free boolean := coalesce(p_is_free, false);
  v_effective_payment_now boolean := (NOT coalesce(p_is_free, false)) AND coalesce(p_payment_now, false);
  v_method text := CASE
    WHEN coalesce(p_is_free, false) THEN 'Gratis'
    ELSE coalesce(nullif(trim(p_payment_method), ''), 'Efectivo')
  END;
  v_today date := (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::date;
  v_now_time time := (timezone('America/Argentina/Buenos_Aires', clock_timestamp()))::time;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'AUTH_REQUIRED';
  END IF;

  v_target_barber_id := coalesce(p_barber_id, v_staff_barber_id);
  IF NOT v_is_op AND (v_staff_barber_id IS NULL OR v_target_barber_id IS DISTINCT FROM v_staff_barber_id) THEN
    RAISE EXCEPTION USING errcode = '42501', message = 'MEMBERSHIP_FORBIDDEN_BARBER_SCOPE';
  END IF;

  IF v_effective_payment_now AND v_method NOT IN (
    'Efectivo',
    'Transferencia',
    'Tarjeta — Payway',
    'Tarjeta de crédito',
    'Tarjeta de débito',
    'Payway',
    'Mercado Pago'
  ) THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'INVALID_PAYMENT_METHOD';
  END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = p_client_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0002', message = 'CLIENT_NOT_FOUND';
  END IF;

  IF p_package_size = 4 THEN
    v_discount_percent := 15;
    v_plan_name := 'Membresía 4 servicios';
  ELSIF p_package_size = 10 THEN
    v_discount_percent := 30;
    v_plan_name := 'Membresía 10 servicios';
  ELSE
    RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_PACKAGE_SIZE_INVALID';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_ITEMS_REQUIRED';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_srv_name := trim(coalesce(v_item->>'service_name', ''));
    IF v_srv_name IN ('Corte + barba', 'Corte + Barba') THEN
      v_srv_name := 'Corte y barba';
    ELSIF v_srv_name = 'Corte de cabello' THEN
      v_srv_name := 'Corte';
    END IF;

    IF v_srv_name NOT IN ('Corte', 'Barba', 'Corte y barba') THEN
      RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_SERVICE_NOT_ALLOWED';
    END IF;

    v_qty := coalesce((v_item->>'quantity')::integer, 0);
    IF v_qty < 0 THEN
      RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_QUANTITY_INVALID';
    END IF;

    IF v_qty > 0 THEN
      IF v_is_free THEN
        v_unit_price := 0;
      ELSE
        SELECT s.id, coalesce((v_item->>'unit_price_ars')::integer, s.price_ars)
        INTO v_service_id, v_unit_price
        FROM public.services s
        WHERE s.name IN (
          v_srv_name,
          CASE WHEN v_srv_name = 'Corte y barba' THEN 'Corte + barba' WHEN v_srv_name = 'Corte' THEN 'Corte de cabello' ELSE v_srv_name END
        )
        ORDER BY s.active DESC
        LIMIT 1;

        v_unit_price := coalesce(v_unit_price, (v_item->>'unit_price_ars')::integer, 25000);
        IF v_unit_price <= 0 THEN
          RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_UNIT_PRICE_INVALID';
        END IF;
      END IF;
      v_sum_qty := v_sum_qty + v_qty;
      v_subtotal_ars := v_subtotal_ars + (v_unit_price * v_qty);
    END IF;
  END LOOP;

  IF v_sum_qty <> p_package_size THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'MEMBERSHIP_COMPOSITION_SUM_MISMATCH';
  END IF;

  IF v_is_free THEN
    v_subtotal_ars := 0;
    v_discount_ars := 0;
    v_total_ars := 0;
  ELSE
    v_discount_ars := round((v_subtotal_ars::numeric * v_discount_percent::numeric) / 100.0)::integer;
    v_total_ars := GREATEST(0, v_subtotal_ars - v_discount_ars);
  END IF;

  SELECT sp.display_name INTO v_actor_name
  FROM public.staff_profiles sp
  WHERE sp.user_id = v_uid AND sp.active = true
  LIMIT 1;
  v_actor_name := coalesce(v_actor_name, 'Staff');

  IF v_effective_payment_now THEN
    IF v_target_barber_id IS NULL THEN
      SELECT id INTO v_target_barber_id FROM public.barbers WHERE active = true ORDER BY name LIMIT 1;
    END IF;

    INSERT INTO public.service_payments (
      barber_id,
      service_id,
      service_name,
      service_other_detail,
      service_price_ars,
      discount_ars,
      discount_kind,
      discount_value,
      final_amount_ars,
      payment_date,
      payment_time,
      payment_method,
      online_deposit_paid,
      online_deposit_amount_ars,
      collected_amount_ars,
      client_id,
      client_name,
      client_contact,
      appointment_id,
      service_origin,
      created_by_user_id,
      created_by_display_name
    ) VALUES (
      v_target_barber_id,
      NULL,
      'Otros',
      v_plan_name,
      v_subtotal_ars,
      v_discount_ars,
      'PERCENT',
      v_discount_percent,
      v_total_ars,
      v_today,
      v_now_time,
      v_method,
      false,
      0,
      v_total_ars,
      v_client.id,
      v_client.name,
      v_client.phone,
      NULL,
      'walk_in',
      v_uid,
      v_actor_name
    )
    RETURNING id INTO v_payment_id;
  END IF;

  INSERT INTO public.client_memberships (
    client_id,
    barber_id,
    plan_name,
    package_size,
    discount_percent,
    subtotal_ars,
    discount_amount_ars,
    total_price_ars,
    total_sessions,
    consumed_sessions,
    status,
    payment_method,
    payment_id,
    paid_at,
    expires_at,
    expires_updated_by,
    expires_updated_at,
    notes,
    created_by_user_id,
    created_by_display_name
  ) VALUES (
    v_client.id,
    v_target_barber_id,
    v_plan_name,
    p_package_size,
    v_discount_percent,
    v_subtotal_ars,
    v_discount_ars,
    v_total_ars,
    p_package_size,
    0,
    CASE WHEN v_is_free OR v_effective_payment_now THEN 'ACTIVE' ELSE 'PENDING_PAYMENT' END,
    CASE
      WHEN v_is_free THEN 'Gratis'
      WHEN v_effective_payment_now THEN v_method
      ELSE NULL
    END,
    v_payment_id,
    CASE WHEN v_effective_payment_now THEN now() ELSE NULL END,
    p_expires_at,
    CASE WHEN p_expires_at IS NOT NULL THEN v_uid ELSE NULL END,
    CASE WHEN p_expires_at IS NOT NULL THEN now() ELSE NULL END,
    nullif(trim(coalesce(p_notes, '')), ''),
    v_uid,
    v_actor_name
  )
  RETURNING * INTO v_membership;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_srv_name := trim(coalesce(v_item->>'service_name', ''));
    IF v_srv_name IN ('Corte + barba', 'Corte + Barba') THEN
      v_srv_name := 'Corte y barba';
    ELSIF v_srv_name = 'Corte de cabello' THEN
      v_srv_name := 'Corte';
    END IF;
    v_qty := coalesce((v_item->>'quantity')::integer, 0);
    IF v_qty > 0 THEN
      SELECT s.id, coalesce((v_item->>'unit_price_ars')::integer, s.price_ars)
      INTO v_service_id, v_unit_price
      FROM public.services s
      WHERE s.name IN (
        v_srv_name,
        CASE WHEN v_srv_name = 'Corte y barba' THEN 'Corte + barba' WHEN v_srv_name = 'Corte' THEN 'Corte de cabello' ELSE v_srv_name END
      )
      ORDER BY s.active DESC
      LIMIT 1;

      IF v_is_free THEN
        v_unit_price := 0;
      ELSE
        v_unit_price := coalesce(v_unit_price, (v_item->>'unit_price_ars')::integer, 25000);
      END IF;

      INSERT INTO public.client_membership_items (
        membership_id,
        service_id,
        service_name,
        unit_price_snapshot_ars,
        total_quantity,
        consumed_quantity
      ) VALUES (
        v_membership.id,
        v_service_id,
        v_srv_name,
        v_unit_price,
        v_qty,
        0
      )
      ON CONFLICT (membership_id, service_name) DO UPDATE
      SET total_quantity = public.client_membership_items.total_quantity + EXCLUDED.total_quantity;
    END IF;
  END LOOP;

  INSERT INTO public.client_membership_events (
    membership_id, event_type, description, metadata, actor_user_id, actor_display_name
  ) VALUES (
    v_membership.id,
    'CREATED',
    CASE
      WHEN v_is_free THEN format('%s creada y activada de forma gratuita ($0).', v_plan_name)
      WHEN v_effective_payment_now THEN format('%s creada y activada (%s).', v_plan_name, v_method)
      ELSE format('%s creada en estado Pendiente de pago.', v_plan_name)
    END,
    jsonb_build_object(
      'package_size', p_package_size,
      'subtotal_ars', v_subtotal_ars,
      'discount_amount_ars', v_discount_ars,
      'total_price_ars', v_total_ars,
      'payment_id', v_payment_id,
      'is_free', v_is_free
    ),
    v_uid,
    v_actor_name
  );

  RETURN to_jsonb(v_membership);
END;
$$;

REVOKE ALL ON FUNCTION public.create_client_membership(uuid, uuid, integer, jsonb, boolean, text, date, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_client_membership(uuid, uuid, integer, jsonb, boolean, text, date, text, boolean) TO authenticated;
