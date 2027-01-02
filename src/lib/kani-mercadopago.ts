import { createHmac, timingSafeEqual, createHash } from "node:crypto";

export type MercadoPagoOrderPayer = {
  email: string;
  name?: string;
  phone?: string;
};

export type MercadoPagoOrderItem = {
  title: string;
  description?: string;
  unit_price: string;
  quantity: number;
  picture_url?: string;
  category_id?: string;
  external_code?: string;
};

export type CreateMercadoPagoOrderInput = {
  externalReference: string;
  title: string;
  description: string;
  amount: number;
  currencyId?: string;
  payer: MercadoPagoOrderPayer;
  notificationUrl?: string;
  expirationMinutes?: number;
  returnUrl?: string;
  returnUrls?: {
    successUrl: string;
    failureUrl: string;
    pendingUrl: string;
  };
};

export type MercadoPagoOrderResponse = {
  id: string;
  type?: string;
  processing_mode?: string;
  total_amount?: string | number;
  external_reference?: string;
  status: string;
  init_point?: string;
  checkout_url?: string;
  sandbox_init_point?: string;
  redirect_url?: string;
  expires?: boolean;
  expiration_date_from?: string;
  expiration_date_to?: string;
};

export type MercadoPagoPaymentSummary = {
  id: string | number;
  status: string;
  status_detail?: string;
  transaction_amount?: number;
  currency_id?: string;
  date_approved?: string;
};

export type MercadoPagoOrderDetails = {
  id: string;
  status: string;
  type?: string;
  total_amount?: number | string;
  total_paid_amount?: number | string;
  currency?: string;
  status_detail?: string;
  transactions?: { payments?: Array<{ id?: string; reference_id?: string; status?: string; status_detail?: string; amount?: string; paid_amount?: string; refunded_amount?: string }> };
  currency_id?: string;
  external_reference?: string;
  payments?: MercadoPagoPaymentSummary[];
  created_at?: string;
  updated_at?: string;
};

export type CreateOrderResult = {
  success: boolean;
  orderId?: string;
  initPoint?: string;
  checkoutUrl?: string;
  error?: string;
};

export type GetOrderResult = {
  success: boolean;
  order?: MercadoPagoOrderDetails;
  error?: string;
};

/**
 * Valida la firma criptográfica HMAC-SHA256 incluida en el encabezado `x-signature`
 * de las notificaciones Webhook de Mercado Pago.
 *
 * Formato del encabezado x-signature:
 *   ts=1742505638683,v1=ced36ab6d33566bb1e16c125819b8d840d6b8ef136b0b9127c76064466f5229b
 *
 * Plantilla del manifiesto según especificación oficial:
 *   id:{data.id};request-id:{x-request-id};ts:{ts};
 */
export function verifyMercadoPagoWebhookSignature({
  xSignature,
  xRequestId,
  dataId,
  secret,
  toleranceSeconds,
}: {
  xSignature: string | null | undefined;
  xRequestId: string | null | undefined;
  dataId: string | null | undefined;
  secret: string | null | undefined;
  toleranceSeconds?: number;
}): boolean {
  if (!xSignature || !xRequestId || !dataId || !secret) {
    return false;
  }

  // Parsear ts y v1 del header x-signature
  const parts = xSignature.split(",");
  let ts: string | undefined;
  let v1: string | undefined;

  for (const part of parts) {
    const [key, ...valueParts] = part.split("=");
    const trimmedKey = key?.trim();
    const val = valueParts.join("=").trim();
    if (trimmedKey === "ts") ts = val;
    if (trimmedKey === "v1") v1 = val;
  }

  if (!ts || !/^\d+$/.test(ts) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) {
    return false;
  }

  if (toleranceSeconds !== undefined && Math.abs(Date.now() / 1000 - Number(ts)) > toleranceSeconds) return false;

  // Construir el manifest exactamente según la especificación oficial de Mercado Pago:
  // id:{data.id en minúsculas si es alfanumérico};request-id:{x-request-id};ts:{ts};
  const manifest = `id:${dataId.toLowerCase()};request-id:${xRequestId};ts:${ts};`;

  try {
    const computedHmac = createHmac("sha256", secret.trim())
      .update(manifest)
      .digest("hex");

    const computedBuffer = Buffer.from(computedHmac, "hex");
    const receivedBuffer = Buffer.from(v1, "hex");

    if (computedBuffer.length !== receivedBuffer.length) {
      return false;
    }

    return timingSafeEqual(computedBuffer, receivedBuffer);
  } catch (err) {
    console.error("[Mercado Pago] Error al verificar firma:", err);
    return false;
  }
}

export function toValidUuid(input?: string): string {
  if (input && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input)) {
    return input.toLowerCase();
  }
  if (input) {
    const match = input.match(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
    if (match) return match[0].toLowerCase();

    // Deterministic UUID for any string input, ensuring retries with the same ID produce the identical idempotency key
    try {
      const hash = createHash("sha256").update(input).digest("hex");
      return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    } catch {
      // fallback
    }
  }
  return crypto.randomUUID();
}

/**
 * Crea una orden de pago en Mercado Pago mediante la Orders API oficial (POST /v1/orders).
 * Diseñado para ser invocado de forma segura en el servidor, utilizando idempotencia
 * y vencimiento configurable (por defecto 10 minutos).
 */
export async function createMercadoPagoOrder({
  input,
  accessToken,
  idempotencyKey,
  apiBaseUrl = "https://api.mercadopago.com",
}: {
  input: CreateMercadoPagoOrderInput;
  accessToken: string | undefined;
  idempotencyKey: string;
  apiBaseUrl?: string;
}): Promise<CreateOrderResult> {
  if (!accessToken || !accessToken.trim()) {
    return {
      success: false,
      error: "MERCADOPAGO_ACCESS_TOKEN_NOT_CONFIGURED",
    };
  }

  const sanitizedAmount = Number(input.amount.toFixed(2));
  const amountStr = sanitizedAmount.toFixed(2);

  // Orders uses ISO 8601 durations, not Preferences expiration_date_to.
  const expirationMinutes = input.expirationMinutes ?? 7;

  const bodyPayload: Record<string, unknown> = {
    type: "online",
    processing_mode: "manual",
    total_amount: amountStr,
    currency: input.currencyId ?? "ARS",
    expiration_time: `PT${expirationMinutes}M`,
    external_reference: input.externalReference,
    payer: {
      email: input.payer.email,
    },
    items: [
      {
        title: input.title,
        description: input.description,
        unit_price: amountStr,
        quantity: 1,
      },
    ],
  };

  const successUrl = input.returnUrls?.successUrl ?? input.returnUrl;
  const failureUrl = input.returnUrls?.failureUrl ?? input.returnUrl;
  const pendingUrl = input.returnUrls?.pendingUrl ?? input.returnUrl;

  if (successUrl || failureUrl || pendingUrl) {
    bodyPayload.config = {
      online: {
        callback_url: input.notificationUrl,
        success_url: successUrl ?? pendingUrl ?? failureUrl,
        failure_url: failureUrl ?? successUrl ?? pendingUrl,
        pending_url: pendingUrl ?? successUrl ?? failureUrl,
        auto_return: "all",
      },
    };
  }

  const validIdempotencyKey = toValidUuid(idempotencyKey);

  console.log("[Mercado Pago Orders API Request]", {
    endpoint: `${apiBaseUrl}/v1/orders`,
    externalReference: input.externalReference,
    totalAmount: bodyPayload.total_amount,
    idempotencyKey: validIdempotencyKey,
    hasNotificationUrl: Boolean(input.notificationUrl),
    hasReturnUrl: Boolean(successUrl || failureUrl || pendingUrl),
    autoReturn: (bodyPayload.config as any)?.online?.auto_return,
  });

  try {
    const response = await fetch(`${apiBaseUrl}/v1/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        "X-Idempotency-Key": validIdempotencyKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyPayload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let errorDetail = `HTTP ${response.status}`;
      try {
        const errorJson = JSON.parse(errorText) as {
          message?: string;
          error?: string;
          cause?: Array<{ description?: string; code?: string | number }>;
          errors?: Array<{ code?: string; message?: string; details?: string[] }>;
        };
        const causeDescriptions = Array.isArray(errorJson.cause)
          ? errorJson.cause.map((c) => c.description).filter(Boolean).join("; ")
          : "";
        const errorsDescriptions = Array.isArray(errorJson.errors)
          ? errorJson.errors
              .map((e) => (e.details && e.details.length ? e.details.join("; ") : e.message))
              .filter(Boolean)
              .join("; ")
          : "";
        errorDetail = causeDescriptions || errorsDescriptions || errorJson.message || errorJson.error || errorText;
      } catch {
        errorDetail = errorText;
      }
      console.error(`[Mercado Pago Orders API Error] (${response.status}):`, errorDetail);
      return {
        success: false,
        error: errorDetail,
      };
    }

    const data = (await response.json()) as MercadoPagoOrderResponse & Record<string, unknown>;
    const orderId = typeof data.id === "string" ? data.id : String(data.id ?? "");
    const checkoutUrl =
      (typeof data.checkout_url === "string" && data.checkout_url) ||
      (typeof data.init_point === "string" && data.init_point) ||
      (typeof data.sandbox_init_point === "string" && data.sandbox_init_point) ||
      (typeof data.redirect_url === "string" && data.redirect_url) ||
      undefined;

    if (!checkoutUrl) {
      console.error("[Mercado Pago] No se obtuvo checkout_url ni init_point en la respuesta:", data);
      return {
        success: false,
        error: "NO_CHECKOUT_URL",
      };
    }

    console.log("[Mercado Pago Orders API Success]", {
      orderId,
      hasCheckoutUrl: Boolean(checkoutUrl),
    });

    return {
      success: true,
      orderId,
      initPoint: checkoutUrl,
      checkoutUrl,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("[Mercado Pago Orders API Exception]:", errorMsg);
    return {
      success: false,
      error: errorMsg,
    };
  }
}

/**
 * Consulta el estado real y verificado de una orden en Mercado Pago (GET /v1/orders/{id}).
 * Esencial para verificar si una orden está aprobada tras recibir el webhook, sin confiar
 * únicamente en los datos provistos en la carga útil de la notificación.
 */
export async function getMercadoPagoOrder({
  orderId,
  accessToken,
  apiBaseUrl = "https://api.mercadopago.com",
}: {
  orderId: string;
  accessToken: string | undefined;
  apiBaseUrl?: string;
}): Promise<GetOrderResult> {
  if (!accessToken || !accessToken.trim()) {
    return {
      success: false,
      error: "MERCADOPAGO_ACCESS_TOKEN_NOT_CONFIGURED",
    };
  }

  try {
    const response = await fetch(`${apiBaseUrl}/v1/orders/${encodeURIComponent(orderId)}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[Mercado Pago Get Order Error] (${response.status}):`, errorText);
      return {
        success: false,
        error: `HTTP ${response.status}: ${errorText}`,
      };
    }

    const data = (await response.json()) as MercadoPagoOrderDetails;
    return {
      success: true,
      order: data,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("[Mercado Pago Get Order Exception]:", errorMsg);
    return {
      success: false,
      error: errorMsg,
    };
  }
}

export type MercadoPagoPaymentDetails = {
  id: string | number;
  status: string;
  status_detail?: string;
  transaction_amount?: number;
  currency_id?: string;
  external_reference?: string;
  order?: { id?: string | number; type?: string };
  date_approved?: string;
};

export type GetPaymentResult = {
  success: boolean;
  payment?: MercadoPagoPaymentDetails;
  error?: string;
};

/**
 * Consulta un pago individual en Mercado Pago (GET /v1/payments/{id}).
 * Útil para notificaciones de tipo 'payment' o verificación cruzada.
 */
export async function getMercadoPagoPayment({
  paymentId,
  accessToken,
  apiBaseUrl = "https://api.mercadopago.com",
}: {
  paymentId: string;
  accessToken: string | undefined;
  apiBaseUrl?: string;
}): Promise<GetPaymentResult> {
  if (!accessToken || !accessToken.trim()) {
    return {
      success: false,
      error: "MERCADOPAGO_ACCESS_TOKEN_NOT_CONFIGURED",
    };
  }

  try {
    const response = await fetch(`${apiBaseUrl}/v1/payments/${encodeURIComponent(paymentId)}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[Mercado Pago Get Payment Error] (${response.status}):`, errorText);
      return {
        success: false,
        error: `HTTP ${response.status}: ${errorText}`,
      };
    }

    const data = (await response.json()) as MercadoPagoPaymentDetails;
    return {
      success: true,
      payment: data,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("[Mercado Pago Get Payment Exception]:", errorMsg);
    return {
      success: false,
      error: errorMsg,
    };
  }
}

/**
 * Evalúa si una orden de Mercado Pago se encuentra efectivamente aprobada y pagada en su totalidad.
 */
export function isOrderFullyApproved(order: MercadoPagoOrderDetails, expectedAmount = 5000): boolean {
  // Match the current Orders representation. Missing/NaN evidence fails closed.
  if (!order || order.type !== "online" || order.status !== "processed" ||
      order.status_detail !== "accredited" || order.currency !== "ARS") return false;
  const cents = (value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return NaN;
    if (typeof value === "string" && !/^\d+(?:\.\d{1,2})?$/.test(value)) return NaN;
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 100) : NaN;
  };
  const expected = cents(expectedAmount);
  const totalPaid = cents(order.total_paid_amount);
  if (expected <= 0 || !Number.isFinite(expected) || cents(order.total_amount) !== expected ||
      !Number.isFinite(totalPaid) || totalPaid < expected) return false;
  const payments = order.transactions?.payments;
  if (!payments?.length) return false;
  let paid = 0;
  for (const payment of payments) {
    if (payment.status !== "processed" || payment.status_detail !== "accredited") continue;
    const amount = cents(payment.paid_amount);
    const refunded = payment.refunded_amount === undefined ? 0 : cents(payment.refunded_amount);
    if (!Number.isFinite(amount) || amount <= 0 || refunded !== 0) return false;
    paid += amount;
  }
  return paid >= expected && paid === totalPaid;
}

export { getDynamicDownPayment } from "./kani-down-payment";

export type ConfirmAppointmentPaymentInput = {
  appointmentId: string;
  orderId: string;
  totalAmount?: number;
};

export type ConfirmAppointmentPaymentResult = {
  success: boolean;
  appointmentStatus?: string;
  resultCode:
    | "CONFIRMED"
    | "ALREADY_CONFIRMED"
    | "SLOT_COLLISION_LATE_PAYMENT"
    | "APPOINTMENT_CANCELLED"
    | "APPOINTMENT_NOT_FOUND"
    | "FAILED";
  error?: string;
};

/**
 * Confirma atómicamente el turno en Supabase respetando el bloqueo de concurrencia
 * pg_advisory_xact_lock, idempotencia ante webhooks repetidos, y evitando colisiones
 * si el pago llegó fuera de tiempo y el turno fue cancelado o reasignado.
 */
export async function confirmAppointmentPayment({
  appointmentId,
  orderId,
  totalAmount,
}: ConfirmAppointmentPaymentInput): Promise<ConfirmAppointmentPaymentResult> {
  try {
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    const supabase = await createPaymentSupabaseClient();

    const validPaidAmount =
      typeof totalAmount === "number" && Number.isFinite(totalAmount) && totalAmount > 0
        ? Math.round(totalAmount)
        : null;

    const { data, error } = await supabase.rpc("confirm_appointment_from_payment", {
      p_appointment_id: appointmentId,
      p_order_id: orderId,
      p_paid_amount: validPaidAmount,
    });

    if (error) {
      console.error("[Mercado Pago] Error en confirm_appointment_from_payment RPC:", error);
      return {
        success: false,
        resultCode: "FAILED",
        error: error.message,
      };
    }

    const row = data?.[0];
    if (!row) {
      return {
        success: false,
        resultCode: "FAILED",
        error: "NO_DATA_RETURNED",
      };
    }

    const resultCode = (row.result_code || "FAILED") as ConfirmAppointmentPaymentResult["resultCode"];
    const appointmentStatus = row.appointment_status ?? undefined;

    // Idempotencia: si ya estaba confirmada, no duplicamos notificaciones
    if (resultCode === "ALREADY_CONFIRMED") {
      console.log(`[Mercado Pago] Turno ${appointmentId} ya se encontraba CONFIRMED (idempotente).`);
      return {
        success: true,
        appointmentStatus: "CONFIRMED",
        resultCode: "ALREADY_CONFIRMED",
      };
    }

    // Si el turno fue cancelado o el horario ya fue ocupado por otro turno
    if (resultCode === "SLOT_COLLISION_LATE_PAYMENT") {
      console.warn(
        `[Mercado Pago] Pago tardío para turno ${appointmentId}: el horario ya fue ocupado por otra reserva confirmada. No se sobreescribe.`,
      );
      return {
        success: false,
        appointmentStatus,
        resultCode: "SLOT_COLLISION_LATE_PAYMENT",
        error: "SLOT_COLLISION_LATE_PAYMENT",
      };
    }

    // Confirmación exitosa: consumir código de beneficio si aplica y disparar notificaciones si se generó un claim token
    if (resultCode === "CONFIRMED") {
      console.log(`[Mercado Pago] Turno ${appointmentId} confirmado exitosamente tras pago.`);
      if (typeof (supabase as any).from === "function") {
        try {
          const benefitLookup = (supabase as any)
            .from("appointments")
            .select("benefit_code_id, benefit_code")
            .eq("id", appointmentId);
          if (typeof benefitLookup?.maybeSingle === "function") {
            const { data: apptBenefit } = await benefitLookup.maybeSingle();
            if (apptBenefit?.benefit_code_id || apptBenefit?.benefit_code) {
              const { consumeBenefitCodeForPaymentAttempt } = await import("./kani-benefit-codes-payment.server");
              await consumeBenefitCodeForPaymentAttempt(supabase, appointmentId, appointmentId);
            }
          }
        } catch (benefitErr) {
          console.warn(
            `[Mercado Pago] Advertencia al consumir código de beneficio para ${appointmentId}:`,
            benefitErr,
          );
        }
      }
      if (row.notification_claim_token) {
        try {
          const { dispatchAppointmentNotification } = await import("./kani-notifications.functions");
          await dispatchAppointmentNotification({ appointmentId, claimToken: row.notification_claim_token });
          console.log(`[Mercado Pago] Notificación de confirmación despachada para turno ${appointmentId}.`);
        } catch (notifErr) {
          console.error(
            `[Mercado Pago] Error al despachar notificación de confirmación para ${appointmentId}:`,
            notifErr,
          );
        }
      }

      return {
        success: true,
        appointmentStatus: "CONFIRMED",
        resultCode: "CONFIRMED",
      };
    }

    return {
      success: false,
      appointmentStatus,
      resultCode,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("[Mercado Pago] Excepción al confirmar turno:", errorMsg);
    return {
      success: false,
      resultCode: "FAILED",
      error: errorMsg,
    };
  }
}

