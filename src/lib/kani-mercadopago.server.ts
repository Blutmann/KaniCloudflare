import { getDynamicDownPayment } from "./kani-down-payment";
import type {
  CreateBookingOrderInput,
  CreateBookingOrderResult,
  AppointmentPaymentStatusInput,
  AppointmentPaymentStatusResult,
} from "./kani-mercadopago.functions";

export function getRuntimeEnv(name: string): string | undefined {
  const globalObj = globalThis as typeof globalThis & {
    __env__?: Record<string, unknown>;
    __KANI_RUNTIME_ENV?: Record<string, string>;
  };
  const runtimeValue =
    globalObj.__env__?.[name] ??
    globalObj.__KANI_RUNTIME_ENV?.[name] ??
    (typeof process !== "undefined" ? process.env[name] : undefined);
  return typeof runtimeValue === "string" && runtimeValue.trim()
    ? runtimeValue.trim()
    : undefined;
}

export async function handleCreateBookingOrder(data: CreateBookingOrderInput): Promise<CreateBookingOrderResult> {
  try {
    const accessToken = getRuntimeEnv("MERCADOPAGO_ACCESS_TOKEN");
    const canonicalHost = getRuntimeEnv("KANI_CANONICAL_HOST");
    const appBaseUrl =
      getRuntimeEnv("KANI_APP_URL") ??
      getRuntimeEnv("APP_URL") ??
      getRuntimeEnv("PUBLIC_URL") ??
      (canonicalHost ? `https://${canonicalHost}` : "https://kanibarberstudio-cloudflare.kanibarber.workers.dev");
    const cleanBaseUrl = appBaseUrl.replace(/\/$/, "");

    const notificationUrl =
      getRuntimeEnv("MERCADOPAGO_NOTIFICATION_URL") ??
      `${cleanBaseUrl}/api/webhook/mercadopago`;

    const successUrl = `${cleanBaseUrl}/pago/exito?appointment_id=${encodeURIComponent(data.appointmentId)}`;
    const failureUrl = `${cleanBaseUrl}/pago/error?appointment_id=${encodeURIComponent(data.appointmentId)}`;
    const pendingUrl = `${cleanBaseUrl}/pago/pendiente?appointment_id=${encodeURIComponent(data.appointmentId)}`;

    const tokenType = accessToken
      ? accessToken.startsWith("TEST-")
        ? "SANDBOX"
        : accessToken.startsWith("APP_USR-")
          ? "PRODUCTION"
          : "CUSTOM"
      : "MISSING";

    const envSource = (globalThis as any).__env__?.MERCADOPAGO_ACCESS_TOKEN
      ? "__env__"
      : (globalThis as any).__KANI_RUNTIME_ENV?.MERCADOPAGO_ACCESS_TOKEN
        ? "__KANI_RUNTIME_ENV"
        : typeof process !== "undefined" && process.env?.MERCADOPAGO_ACCESS_TOKEN
          ? "process.env"
          : "none";

    console.log("[Mercado Pago Order Init Diagnostics]", {
      hasAccessToken: Boolean(accessToken),
      tokenType,
      tokenLength: accessToken ? accessToken.length : 0,
      envSource,
      hasNotificationUrl: Boolean(notificationUrl),
      appointmentId: data.appointmentId,
      serviceName: data.serviceName,
      barberName: data.barberName,
      successUrl,
      failureUrl,
      pendingUrl,
    });

    if (!accessToken) {
      console.error(
        "[Mercado Pago Order Error] MERCADOPAGO_ACCESS_TOKEN no configurado en variables de entorno (revisado: __env__, __KANI_RUNTIME_ENV, process.env).",
      );
      return {
        success: false,
        error: "MERCADOPAGO_NOT_CONFIGURED",
      };
    }

    if (!getRuntimeEnv("MERCADOPAGO_WEBHOOK_SECRET")) return { success: false, error: "PAYMENT_WEBHOOK_NOT_CONFIGURED" };

    // Resolve all commercial data from the saved appointment, never caller prices/names.
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    const db = await createPaymentSupabaseClient();
    const { data: saved, error: savedError } = await db.rpc("get_appointment_payment_details", { p_appointment_id: data.appointmentId });
    const appointment = saved?.[0];
    if (savedError || !appointment || appointment.appointment_status !== "PENDING") {
      return { success: false, error: "APPOINTMENT_NOT_PAYABLE" };
    }

    const servicePriceArs = Math.round(Number(appointment.service_price_ars));
    if (!Number.isFinite(servicePriceArs) || servicePriceArs <= 0) {
      return { success: false, error: "DEPOSIT_CONFIGURATION_MISMATCH" };
    }

    // Read persisted benefit columns from appointments if available
    let savedBenefitRow: {
      benefit_code_id?: string | null;
      benefit_code?: string | null;
      benefit_type?: string | null;
      benefit_online_deposit_ars?: number | null;
    } | null = null;
    if (typeof db.from === "function") {
      try {
        const benefitQuery = db
          .from("appointments")
          .select("benefit_code_id, benefit_code, benefit_type, benefit_online_deposit_ars")
          .eq("id", data.appointmentId);
        if (typeof benefitQuery?.maybeSingle === "function") {
          const { data: row } = await benefitQuery.maybeSingle();
          savedBenefitRow = row ?? null;
        }
      } catch {
        savedBenefitRow = null;
      }
    }

    // Calculate authoritative deposit amount server-side:
    // 1. Persisted benefit_online_deposit_ars on the appointment
    // 2. Caller-provided benefitCode validated & locked server-side
    // 3. Dynamic down payment for the appointment's barber
    const dynamicDeposit = await getDynamicDownPayment(appointment.barber_name);
    let depositAmount: number;

    if (
      savedBenefitRow &&
      savedBenefitRow.benefit_online_deposit_ars !== null &&
      savedBenefitRow.benefit_online_deposit_ars !== undefined &&
      Number.isFinite(Number(savedBenefitRow.benefit_online_deposit_ars))
    ) {
      depositAmount = Math.round(Number(savedBenefitRow.benefit_online_deposit_ars));
    } else if (data.benefitCode && data.benefitCode.trim()) {
      const { prepareBenefitCodeForPaymentAttempt } = await import("./kani-benefit-codes-payment.server");
      const { calculateBenefitAmounts, normalizeBenefitCode } = await import("./kani-benefit-codes");
      const normalizedCode = normalizeBenefitCode(data.benefitCode);
      const prepared = await prepareBenefitCodeForPaymentAttempt(
        db,
        normalizedCode,
        data.appointmentId,
        600,
        appointment.booking_date ?? undefined,
      );
      let codeRow: { id: string; code: string; type: "NO_DEPOSIT" | "FREE_SERVICE" | "PERCENT_10" | "PERCENT_50" } | null = null;
      if (typeof db.from === "function") {
        const codeQuery = prepared.codeId
          ? db.from("benefit_codes").select("id, code, type").eq("id", prepared.codeId)
          : db.from("benefit_codes").select("id, code, type").eq("code", prepared.code);
        if (typeof codeQuery?.maybeSingle === "function") {
          const { data: row } = await codeQuery.maybeSingle();
          codeRow = row ?? null;
        }
      }
      if (!codeRow) {
        return { success: false, error: "BENEFIT_CODE_NOT_FOUND" };
      }
      const calc = calculateBenefitAmounts(servicePriceArs, dynamicDeposit, codeRow.type, codeRow.code);
      depositAmount = Math.round(calc.onlineDepositArs);
      if (typeof db.from === "function") {
        try {
          await db
            .from("appointments")
            .update({
              benefit_code_id: codeRow.id,
              benefit_code: codeRow.code,
              benefit_type: codeRow.type,
              benefit_original_price_ars: calc.originalPriceArs,
              benefit_discount_amount_ars: calc.discountAmountArs,
              benefit_final_price_ars: calc.finalPriceArs,
              benefit_online_deposit_ars: calc.onlineDepositArs,
              benefit_in_person_balance_ars: calc.inPersonBalanceArs,
            })
            .eq("id", data.appointmentId);
        } catch {
          /* best effort snapshot persistence */
        }
      }
    } else {
      depositAmount = Math.round(Number(dynamicDeposit));
    }

    if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
      return { success: false, error: "ZERO_DEPOSIT_NOT_PAYABLE_ONLINE" };
    }
    if (depositAmount > servicePriceArs) {
      return { success: false, error: "DEPOSIT_CONFIGURATION_MISMATCH" };
    }

    // Persist before calling MP: simultaneous requests/retries reuse the same operation.
    const { error: intentError } = await db.from("appointment_payment_orders").upsert({
      appointment_id: data.appointmentId, expected_amount_ars: depositAmount,
    }, { onConflict: "appointment_id", ignoreDuplicates: true });
    if (intentError) return { success: false, error: "PAYMENT_REGISTRY_NOT_READY" };
    const { data: intent, error: intentReadError } = await db.from("appointment_payment_orders")
      .select("idempotency_key, order_id, expected_amount_ars").eq("appointment_id", data.appointmentId).single();
    if (intentReadError || !intent) return { success: false, error: "PAYMENT_REGISTRY_NOT_READY" };

    const persistedAmount = Number(intent.expected_amount_ars ?? depositAmount);
    if (!Number.isFinite(persistedAmount) || persistedAmount <= 0 || persistedAmount > servicePriceArs) {
      return { success: false, error: "DEPOSIT_CONFIGURATION_MISMATCH" };
    }
    const effectiveDepositAmount = Math.round(persistedAmount);

    const { createMercadoPagoOrder } = await import("./kani-mercadopago");
    const orderResult = await createMercadoPagoOrder({
      input: {
        externalReference: data.appointmentId,
        title: `Seña - ${appointment.service_name} (${appointment.barber_name})`,
        description: `Seña para reserva en Kani Barber Studio - ${appointment.service_name} con ${appointment.barber_name}`,
        amount: effectiveDepositAmount,
        currencyId: "ARS",
        payer: {
          email: appointment.client_email.trim(),
          name: appointment.client_name.trim(),
          phone: appointment.client_phone.trim(),
        },
        notificationUrl,
        returnUrls: {
          successUrl,
          failureUrl,
          pendingUrl,
        },
        returnUrl: successUrl,
        expirationMinutes: 7,
      },
      accessToken,
      idempotencyKey: intent.idempotency_key,
    });

    if (!orderResult.success) {
      console.error("[Mercado Pago Order Failed]", {
        appointmentId: data.appointmentId,
        error: orderResult.error ?? "ORDER_CREATION_FAILED",
      });
      return {
        success: false,
        error: orderResult.error ?? "ORDER_CREATION_FAILED",
      };
    }

    if (!orderResult.orderId) return { success: false, error: "ORDER_ID_MISSING" };
    if (intent.order_id && intent.order_id !== orderResult.orderId) return { success: false, error: "ORDER_BINDING_MISMATCH" };
    const { error: bindError } = await db.from("appointment_payment_orders")
      .update({ order_id: orderResult.orderId }).eq("appointment_id", data.appointmentId).is("order_id", null);
    if (bindError) return { success: false, error: "ORDER_BINDING_FAILED" };
    const { data: bound } = await db.from("appointment_payment_orders").select("order_id")
      .eq("appointment_id", data.appointmentId).single();
    if (bound?.order_id !== orderResult.orderId) return { success: false, error: "ORDER_BINDING_MISMATCH" };
    const checkoutUrl = orderResult.checkoutUrl || orderResult.initPoint;

    return {
      success: true,
      orderId: orderResult.orderId,
      initPoint: checkoutUrl,
      checkoutUrl,
      depositAmount: effectiveDepositAmount,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') ? error.message : String(error);
    console.error("[Mercado Pago] Error en handleCreateBookingOrder:", errorMsg);
    const safeError =
      errorMsg.startsWith("BENEFIT_CODE_") ||
      errorMsg === "BARBER_NOT_PUBLICLY_BOOKABLE" ||
      errorMsg === "BOOKING_ORDER_INPUT_INVALID"
        ? errorMsg
        : "ORDER_CREATION_FAILED";
    return {
      success: false,
      error: safeError,
    };
  }
}

/**
 * Consulta segura del estado del pago y turno desde el backend.
 * Resuelve la race condition en la que el usuario es redirigido antes de que el webhook
 * complete su procesamiento, y previene cualquier manipulación fraudulenta por query params.
 */
export async function handleGetAppointmentPaymentStatus(data: AppointmentPaymentStatusInput): Promise<AppointmentPaymentStatusResult> {
  try {
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    const supabase = await createPaymentSupabaseClient();

    // Consultar el turno en Supabase
    const { data: appt, error: apptError } = await supabase
      .from("appointments")
      .select(`
        id,
        request_number,
        status,
        booking_date,
        start_time,
        end_time,
        barber_id,
        service_id,
        client_id,
        deposit_amount_ars,
        cancellation_reason,
        benefit_code,
        benefit_type,
        benefit_original_price_ars,
        benefit_discount_amount_ars,
        benefit_final_price_ars,
        benefit_online_deposit_ars,
        benefit_in_person_balance_ars
      `)
      .eq("id", data.appointmentId)
      .maybeSingle();

    if (apptError || !appt) {
      console.warn(`[handleGetAppointmentPaymentStatus] Turno no encontrado: ${data.appointmentId}`, apptError);
      return {
        success: false,
        isConfirmed: false,
        error: "APPOINTMENT_NOT_FOUND",
      };
    }

    // Cargar información descriptiva mínima del turno para la UI (sin exponer PII sensible como email/teléfono)
    const [barberRes, serviceRes, clientRes] = await Promise.all([
      supabase.from("barbers").select("name").eq("id", appt.barber_id).maybeSingle(),
      supabase.from("services").select("name, price_ars").eq("id", appt.service_id).maybeSingle(),
      appt.client_id ? supabase.from("clients").select("name").eq("id", appt.client_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);

    const servicePriceArs = serviceRes.data?.price_ars ? Number(serviceRes.data.price_ars) : 28000;

    const rawDepositAmount = (appt as any).deposit_amount_ars;
    const appointmentDetails = {
      id: appt.id,
      requestNumber: appt.request_number,
      serviceName: serviceRes.data?.name ?? "Servicio Kani",
      barberName: barberRes.data?.name ?? "Barbero Kani",
      date: appt.booking_date,
      time: appt.start_time,
      clientName: clientRes.data?.name ?? "",
      depositAmountArs: typeof rawDepositAmount === 'number' ? rawDepositAmount : ((appt as any).benefit_online_deposit_ars ?? 5000),
      servicePriceArs,
      benefitType: (appt as any).benefit_type ?? null,
      benefitCode: (appt as any).benefit_code ?? null,
      originalPriceArs: (appt as any).benefit_original_price_ars ?? null,
      discountAmountArs: (appt as any).benefit_discount_amount_ars ?? null,
      finalPriceArs: (appt as any).benefit_final_price_ars ?? null,
      onlineDepositArs: (appt as any).benefit_online_deposit_ars ?? null,
      inPersonBalanceArs: (appt as any).benefit_in_person_balance_ars ?? null,
    };

    // 1. Si el turno ya está confirmado o completado en la base de datos
    if (appt.status === "CONFIRMED" || appt.status === "COMPLETED") {
      return {
        success: true,
        isConfirmed: true,
        appointmentStatus: appt.status,
        appointment: appointmentDetails,
      };
    }

    const accessToken = getRuntimeEnv("MERCADOPAGO_ACCESS_TOKEN");
    const orderIdToVerify = data.orderId?.trim();
    const paymentIdToVerify = data.paymentId?.trim();

    // 2. Si el turno fue cancelado
    if (appt.status === "CANCELLED") {
      const cancellationReason = (appt as any).cancellation_reason as string | null | undefined;
      const isRecoverableExpiration =
        cancellationReason === "PAYMENT_EXPIRED" || cancellationReason === "HOLD_ABANDONED";
      if (isRecoverableExpiration && accessToken && (orderIdToVerify || paymentIdToVerify)) {
        const recovery = await verifyAndConfirmAppointmentPayment(data);
        if (recovery.success) {
          const confirmedDeposit =
            typeof rawDepositAmount === "number"
              ? rawDepositAmount
              : (recovery.paidAmountArs ?? appointmentDetails.depositAmountArs);
          return {
            success: true,
            isConfirmed: true,
            appointmentStatus: "CONFIRMED",
            appointment: {
              ...appointmentDetails,
              depositAmountArs: confirmedDeposit,
            },
          };
        }
        if (recovery.resultCode === "SLOT_COLLISION_LATE_PAYMENT") {
          return {
            success: true,
            isConfirmed: false,
            appointmentStatus: "CANCELLED",
            appointment: appointmentDetails,
            message: "Recibimos tu pago, pero el horario ya fue ocupado. Contactanos para reasignar tu turno.",
          };
        }
      }
      return {
        success: true,
        isConfirmed: false,
        appointmentStatus: "CANCELLED",
        appointment: appointmentDetails,
        message: "El turno fue cancelado.",
      };
    }

    // 3. Si el turno está PENDING y tenemos credenciales de Mercado Pago:
    // Resolver la race condition verificando directamente con la API de Mercado Pago
    if (accessToken && (orderIdToVerify || paymentIdToVerify)) {
      const confirmation = await verifyAndConfirmAppointmentPayment(data);
      if (confirmation.success) {
        const confirmedDeposit =
          typeof rawDepositAmount === "number"
            ? rawDepositAmount
            : (confirmation.paidAmountArs ?? appointmentDetails.depositAmountArs);
        return {
          success: true,
          isConfirmed: true,
          appointmentStatus: "CONFIRMED",
          appointment: {
            ...appointmentDetails,
            depositAmountArs: confirmedDeposit,
          },
        };
      }
    }

    // Si aún no está confirmado, retornar PENDING con datos del turno
    return {
      success: true,
      isConfirmed: false,
      appointmentStatus: "PENDING",
      appointment: appointmentDetails,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("[handleGetAppointmentPaymentStatus Error]:", errorMsg);
    return {
      success: false,
      isConfirmed: false,
      error: "PAYMENT_STATUS_UNAVAILABLE",
    };
  }
}

/** Shared trust boundary for return routes and Webhooks. Query/payload statuses are ignored. */
export async function verifyAndConfirmAppointmentPayment(data: AppointmentPaymentStatusInput) {
  const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
  const db = await createPaymentSupabaseClient();
  const { data: intent, error } = await db.from("appointment_payment_orders")
    .select("order_id, expected_amount_ars").eq("appointment_id", data.appointmentId).single();
  const expectedAmountArs = Number(intent?.expected_amount_ars);
  if (error || !intent?.order_id || !Number.isFinite(expectedAmountArs) || expectedAmountArs <= 0) {
    console.warn("[Mercado Pago] Intent lookup failed or invalid", {
      appointmentId: data.appointmentId,
      hasOrderId: Boolean(intent?.order_id),
      expectedAmountArs: intent?.expected_amount_ars ?? null,
      error: error?.message ?? null,
    });
    return { success: false, resultCode: "FAILED" as const };
  }
  const { getMercadoPagoOrder, getMercadoPagoPayment, isOrderFullyApproved, confirmAppointmentPayment } =
    await import("./kani-mercadopago");
  const accessToken = getRuntimeEnv("MERCADOPAGO_ACCESS_TOKEN");
  if (data.orderId && data.orderId !== intent.order_id) {
    console.warn("[Mercado Pago] Order ID mismatch", {
      appointmentId: data.appointmentId,
      expectedOrderId: intent.order_id,
      receivedOrderId: data.orderId,
    });
    return { success: false, resultCode: "ID_MISMATCH" as const };
  }
  let verifiedPaymentId: string | undefined;
  if (data.paymentId) {
    const { payment } = await getMercadoPagoPayment({ paymentId: data.paymentId, accessToken });
    const paidCents = Math.round(Number(payment?.transaction_amount) * 100);
    const expectedCents = Math.round(expectedAmountArs * 100);
    if (!payment || String(payment.id) !== data.paymentId || payment.external_reference !== data.appointmentId ||
        payment.status !== "approved" ||
        payment.currency_id !== "ARS" || !Number.isFinite(paidCents) || paidCents < expectedCents) {
      console.warn("[Mercado Pago] Payment not approved or mismatched", {
        appointmentId: data.appointmentId,
        orderId: intent.order_id,
        paymentId: data.paymentId,
        status: payment?.status ?? null,
        statusDetail: payment?.status_detail ?? null,
        currencyId: payment?.currency_id ?? null,
        transactionAmount: payment?.transaction_amount ?? null,
        expectedAmountArs,
        externalReferenceMatches: payment?.external_reference === data.appointmentId,
      });
      return { success: false, resultCode: "PAYMENT_NOT_APPROVED" as const };
    }
    verifiedPaymentId = String(payment.id);
  }
  const { order, success, error: orderFetchError } = await getMercadoPagoOrder({ orderId: intent.order_id, accessToken });
  if (!success) {
    console.warn("[Mercado Pago] Order fetch failed", {
      appointmentId: data.appointmentId,
      orderId: intent.order_id,
      error: orderFetchError ?? null,
    });
    return { success: false, resultCode: "FAILED" as const };
  }
  if (!order || String(order.id) !== intent.order_id || order.external_reference !== data.appointmentId ||
      !isOrderFullyApproved(order, expectedAmountArs)) {
    console.warn("[Mercado Pago] Order not approved or mismatched", {
      appointmentId: data.appointmentId,
      orderId: intent.order_id,
      receivedOrderId: order?.id ?? null,
      externalReferenceMatches: order?.external_reference === data.appointmentId,
      orderType: order?.type ?? null,
      orderStatus: order?.status ?? null,
      orderStatusDetail: order?.status_detail ?? null,
      currency: order?.currency ?? null,
      totalAmount: order?.total_amount ?? null,
      totalPaidAmount: order?.total_paid_amount ?? null,
      expectedAmountArs,
      payments: (order?.transactions?.payments ?? []).map((p) => ({
        status: p.status ?? null,
        statusDetail: p.status_detail ?? null,
        paidAmount: p.paid_amount ?? null,
        refundedAmount: p.refunded_amount ?? null,
        hasReferenceId: Boolean(p.reference_id),
      })),
    });
    return { success: false, resultCode: "ORDER_NOT_APPROVED" as const };
  }
  // Legacy /v1/payments.order.id identifies a Merchant Order, not a /v1/orders ID.
  // The actual Checkout Pro association is the Orders transaction's reference_id.
  if (verifiedPaymentId && !order.transactions?.payments?.some(payment =>
    payment.reference_id === verifiedPaymentId && payment.status === "processed" && payment.status_detail === "accredited"
  )) {
    console.warn("[Mercado Pago] Payment reference_id not found in order transactions", {
      appointmentId: data.appointmentId,
      orderId: intent.order_id,
      paymentId: verifiedPaymentId,
    });
    return { success: false, resultCode: "ID_MISMATCH" as const };
  }
  const confirmed = await confirmAppointmentPayment({
    appointmentId: data.appointmentId,
    orderId: intent.order_id,
    totalAmount: Math.round(expectedAmountArs),
  });
  return {
    ...confirmed,
    paidAmountArs: Math.round(expectedAmountArs),
  };
}


export async function handleGetConfirmedPaymentOrders(request?: Request) {
  try {
    if (!request) {
      throw new Error("AUTH_REQUIRED");
    }
    const { authenticateStaffRequest } = await import("./kani-staff-request.server");
    const { isStaffOperator } = await import("./kani-permissions");
    const auth = await authenticateStaffRequest(request);
    if (!auth.ok) {
      throw new Error(auth.error);
    }

    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    const db = await createPaymentSupabaseClient();

    let allowedAppointmentIds: Set<string> | null = null;
    if (!isStaffOperator(auth.profile.role)) {
      if (!auth.profile.barber_id) return [];
      const { data: ownApts, error: ownAptsError } = await db
        .from("appointments")
        .select("id")
        .eq("barber_id", auth.profile.barber_id);
      if (ownAptsError || !ownApts) return [];
      allowedAppointmentIds = new Set(ownApts.map((row: { id: string }) => row.id));
      if (allowedAppointmentIds.size === 0) return [];
    }

    const { data, error } = await db
      .from("appointment_payment_orders")
      .select("appointment_id, order_id, expected_amount_ars, paid_amount_ars, reconciliation_status, created_at")
      .eq("reconciliation_status", "CONFIRMED")
      .order("created_at", { ascending: false });

    if (error || !data) {
      console.warn("[handleGetConfirmedPaymentOrders] Error al consultar appointment_payment_orders:", error);
      return [];
    }

    const scoped = allowedAppointmentIds
      ? data.filter((r) => allowedAppointmentIds.has(r.appointment_id))
      : data;

    return scoped.map((r) => ({
      appointmentId: r.appointment_id,
      orderId: r.order_id,
      expectedAmountArs: r.expected_amount_ars,
      paidAmountArs: r.paid_amount_ars,
      reconciliationStatus: r.reconciliation_status,
      createdAt: r.created_at,
    }));
  } catch (err) {
    if (err instanceof Error && (err.message === "AUTH_REQUIRED" || err.message === "SESSION_INVALID" || err.message === "STAFF_REQUIRED")) {
      throw err;
    }
    console.error("[handleGetConfirmedPaymentOrders Error]:", err);
    return [];
  }
}
