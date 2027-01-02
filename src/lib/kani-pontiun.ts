import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_PONTIUN_TEMPLATE_NAME = "kani_barber_confirmacion_turno";
export const DEFAULT_PONTIUN_CLIENT_CONFIRMED_V2_TEMPLATE_NAME = "kani_cliente_turno_confirmado_v2";
export const DEFAULT_PONTIUN_BARBER_CONFIRMED_TEMPLATE_NAME = "kani_barbero_turno_confirmado";
export const DEFAULT_PONTIUN_CLIENT_CANCELLED_TEMPLATE_NAME = "kani_cliente_turno_cancelado";
export const DEFAULT_PONTIUN_BARBER_CANCELLED_TEMPLATE_NAME = "kani_barbero_turno_cancelado";
export const DEFAULT_PONTIUN_CLIENT_RESCHEDULED_TEMPLATE_NAME = "kani_cliente_turno_reprogramado";
export const DEFAULT_PONTIUN_BARBER_RESCHEDULED_TEMPLATE_NAME = "kani_barbero_turno_reprogramado";
export const DEFAULT_PONTIUN_CLIENT_RECURRING_CREATED_TEMPLATE_NAME = "kani_cliente_turno_fijo_creado";
export const DEFAULT_PONTIUN_BARBER_RECURRING_CREATED_TEMPLATE_NAME = "kani_barbero_turno_fijo_creado";
export const DEFAULT_PONTIUN_CLIENT_RECURRING_CANCELLED_TEMPLATE_NAME = "kani_cliente_turno_fijo_cancelado";
export const DEFAULT_PONTIUN_BARBER_RECURRING_CANCELLED_TEMPLATE_NAME = "kani_barbero_turno_fijo_cancelado";
export const DEFAULT_PONTIUN_CLIENT_REMINDER_TEMPLATE_NAME = "kani_cliente_recordatorio_turno_v2";
export const DEFAULT_PONTIUN_CLIENT_NO_SHOW_TEMPLATE_NAME = "kani_cliente_inasistencia_saldo_pendiente";
export const DEFAULT_PONTIUN_BARBER_PENDING_BALANCE_TEMPLATE_NAME = "kani_barbero_alerta_saldo_pendiente";
export const DEFAULT_PONTIUN_TEMPLATE_LANGUAGE = "es_AR";

export type PontiunAppointmentPayload = {
  appointmentId: string;
  clientName: string;
  clientPhone?: string | null;
  barberName?: string | null;
  serviceName?: string | null;
  bookingDate?: string | null;
  startTime?: string | null;
  idempotencySuffix?: string | null;
};

export type PontiunBarberConfirmationPayload = {
  appointmentId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  bookingDate?: string | null;
  startTime?: string | null;
  serviceName?: string | null;
  clientWhatsApp?: string | null;
  clientEmail?: string | null;
  totalPriceArs: number;
  accreditedAmountArs: number;
  accreditedPaymentMethod?: string | null;
  remainingBalanceArs: number;
  idempotencySuffix?: string | null;
};

export type PontiunClientCancellationPayload = {
  appointmentId: string;
  clientName: string;
  clientPhone?: string | null;
  barberName?: string | null;
  bookingDate?: string | null;
  startTime?: string | null;
  idempotencySuffix?: string | null;
};

export type PontiunBarberCancellationPayload = {
  appointmentId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  bookingDate?: string | null;
  startTime?: string | null;
  clientWhatsApp?: string | null;
  clientEmail?: string | null;
  idempotencySuffix?: string | null;
};

export type PontiunClientRescheduledPayload = {
  appointmentId: string;
  clientName: string;
  clientPhone?: string | null;
  previousBookingDate?: string | null;
  previousStartTime?: string | null;
  newBookingDate?: string | null;
  newStartTime?: string | null;
  serviceName?: string | null;
  barberName?: string | null;
  idempotencySuffix?: string | null;
};

export type PontiunBarberRescheduledPayload = {
  appointmentId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  previousBookingDate?: string | null;
  previousStartTime?: string | null;
  newBookingDate?: string | null;
  newStartTime?: string | null;
  serviceName?: string | null;
  clientWhatsApp?: string | null;
  clientEmail?: string | null;
  idempotencySuffix?: string | null;
};

export type PontiunRecurringSeriesClientPayload = {
  ruleId: string;
  clientName: string;
  clientPhone?: string | null;
  frequencyType: "WEEKLY" | "BIWEEKLY";
  startDate: string;
  startTime: string;
  lastAppointmentDate: string;
  barberName?: string | null;
  serviceName?: string | null;
  bookedDates: string[];
  idempotencySuffix?: string | null;
};

export type PontiunRecurringSeriesBarberPayload = {
  ruleId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  clientPhone?: string | null;
  frequencyType: "WEEKLY" | "BIWEEKLY";
  startDate: string;
  startTime: string;
  lastAppointmentDate: string;
  serviceName?: string | null;
  bookedDates: string[];
  idempotencySuffix?: string | null;
};

export type PontiunAppointmentReminderPayload = {
  appointmentId: string;
  clientName: string;
  clientPhone?: string | null;
  bookingDate: string;
  startTime: string;
  serviceName?: string | null;
  barberName?: string | null;
  amountArs?: number;
  cancellationUrl: string;
  idempotencySuffix?: string | null;
};

export type PontiunSendResult = {
  success: boolean;
  messageId?: string;
  metaMessageId?: string;
  error?: string;
  errorCode?: string;
  templatePendingOrUnapproved?: boolean;
  templateStatus?: string;
  skipped?: boolean;
  idempotentReplay?: boolean;
  retryable?: boolean;
  attempts?: number;
};

export type PontiunWebhookVerificationResult = {
  valid: boolean;
  reason?: string;
};

/**
 * Consulta de forma segura las variables de entorno disponibles en Cloudflare Workers,
 * globalThis.__KANI_RUNTIME_ENV o process.env.
 */
export function getPontiunRuntimeEnv(name: string): string | undefined {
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

/**
 * Normaliza un número telefónico al formato internacional numérico (sin '+', espacios ni guiones)
 * requerido por Pontiun y Meta Cloud API para WhatsApp.
 *
 * En Argentina (+54):
 * - Los números móviles de WhatsApp requieren el prefijo internacional '549' seguido del código de área sin el 0
 *   y del número de abonado sin el 15 (ej: +54 9 11 5561-6438 -> "5491155616438").
 * - Previene duplicaciones accidentales de '54', '9' o códigos de área.
 *
 * Para otros países:
 * - Conserva el código de país internacional y los dígitos restantes.
 *
 * Retorna null si el número no cuenta con la longitud o estructura mínima requerida (8 a 15 dígitos).
 */
export function normalizePhoneForPontiun(phone?: string | null): string | null {
  if (!phone || typeof phone !== "string") return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;

  const rawDigits = trimmed.replace(/\D/g, "");
  if (!rawDigits || rawDigits.length < 8) return null;

  // Caso 1: Ya comienza con '549'
  if (rawDigits.startsWith("549")) {
    let rest = rawDigits.slice(3);
    // Eliminar ceros iniciales o '15' residual o un 9 redundante accidental (ej: 549911...)
    if (rest.startsWith("9") && rest.length > 10) {
      rest = rest.slice(1);
    }
    if (rest.startsWith("0")) {
      rest = rest.replace(/^0+/, "");
    }
    if (rest.length === 10) {
      return `549${rest}`;
    }
    // Si tiene entre 10 y 11 dígitos, verificar si contiene '15' después del código de área
    if (rest.length === 12 && rest.slice(2, 4) === "15") {
      return `549${rest.slice(0, 2)}${rest.slice(4)}`;
    }
    return `549${rest}`;
  }

  // Caso 2: Comienza con '54' pero sin el '9'
  if (rawDigits.startsWith("54")) {
    let rest = rawDigits.slice(2).replace(/^0+/, "");
    // Si viene con un '15' móvil tradicional (ej: 54 11 15 55616438)
    if (rest.length === 12 && rest.slice(2, 4) === "15") {
      rest = `${rest.slice(0, 2)}${rest.slice(4)}`;
    }
    return `549${rest}`;
  }

  // Caso 3: Número local argentino que comienza con '0' (ej: 011 5561-6438 o 011 15 5561-6438)
  if (rawDigits.startsWith("0")) {
    let rest = rawDigits.replace(/^0+/, "");
    if (rest.length === 12 && rest.slice(2, 4) === "15") {
      rest = `${rest.slice(0, 2)}${rest.slice(4)}`;
    } else if (rest.length === 10 && rest.startsWith("15")) {
      // Falta código de área, se asume Buenos Aires AMBA (11)
      rest = `11${rest.slice(2)}`;
    }
    return `549${rest}`;
  }

  // Caso 4: Número móvil de 10 dígitos nacional sin código de país (ej: 1155616438 o 1555616438)
  if (rawDigits.length === 10 && /^[1-9]/.test(rawDigits)) {
    if (rawDigits.startsWith("15")) {
      return `54911${rawDigits.slice(2)}`;
    }
    return `549${rawDigits}`;
  }

  // Caso 5: Número con '+' inicial que pertenece a otro país (ej: +1, +598, +56, etc.)
  if (trimmed.startsWith("+")) {
    return rawDigits.length >= 8 && rawDigits.length <= 15 ? rawDigits : null;
  }

  // Caso 6: Dígitos internacionales estándar (8 a 15 dígitos)
  if (rawDigits.length >= 8 && rawDigits.length <= 15) {
    return rawDigits;
  }

  return null;
}

/**
 * Valida la firma criptográfica HMAC-SHA256 incluida en los webhooks de Pontiun.
 *
 * Especificación oficial de Pontiun (docs.pontiun.com):
 * - Cabecera resender-event-id: Identificador determinístico del evento (^evt_[0-9a-f]{32}$)
 * - Cabecera resender-timestamp: Timestamp Unix en segundos de la firma (^[0-9]+$)
 * - Cabecera resender-signature: Firma calculada con prefijo 'v1=' en hexadecimal
 *
 * Fórmula oficial:
 *   v1 = HMAC-SHA256(secret, "{eventId}.{timestamp}.{rawBody}")
 *
 * Mitigación de seguridad:
 * - Comparación segura en tiempo constante (timingSafeEqual).
 * - Protección contra ataques de repetición (timestamp dentro de la tolerancia de 300 segundos).
 */
export function verifyPontiunWebhookSignature({
  rawBody,
  eventId,
  timestamp,
  signature,
  secret,
  toleranceSeconds = 300,
}: {
  rawBody: string;
  eventId: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  secret: string | null | undefined;
  toleranceSeconds?: number;
}): PontiunWebhookVerificationResult {
  if (!secret || !secret.trim()) {
    return { valid: false, reason: "SECRET_MISSING" };
  }
  if (!eventId || !eventId.trim()) {
    return { valid: false, reason: "EVENT_ID_MISSING" };
  }
  if (!timestamp || !timestamp.trim()) {
    return { valid: false, reason: "TIMESTAMP_MISSING" };
  }
  if (!signature || !signature.trim()) {
    return { valid: false, reason: "SIGNATURE_MISSING" };
  }

  // Validar timestamp para mitigar replay attacks
  const tsNumber = parseInt(timestamp.trim(), 10);
  if (isNaN(tsNumber) || tsNumber <= 0) {
    return { valid: false, reason: "INVALID_TIMESTAMP_FORMAT" };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - tsNumber) > toleranceSeconds) {
    return { valid: false, reason: "TIMESTAMP_EXPIRED" };
  }

  // Extraer el hash hexadecimal (soporta formato con 'v1=' y formato directo)
  const trimmedSig = signature.trim();
  const hexSignature = trimmedSig.startsWith("v1=")
    ? trimmedSig.slice(3).trim()
    : trimmedSig;

  if (!/^[0-9a-fA-F]{64}$/.test(hexSignature)) {
    return { valid: false, reason: "INVALID_SIGNATURE_HEX" };
  }

  try {
    const manifest = `${eventId.trim()}.${timestamp.trim()}.${rawBody}`;
    const computedHmac = createHmac("sha256", secret.trim())
      .update(manifest)
      .digest("hex");

    const computedBuffer = Buffer.from(computedHmac, "hex");
    const receivedBuffer = Buffer.from(hexSignature, "hex");

    if (computedBuffer.length !== receivedBuffer.length) {
      return { valid: false, reason: "SIGNATURE_LENGTH_MISMATCH" };
    }

    const matches = timingSafeEqual(computedBuffer, receivedBuffer);
    if (!matches) {
      return { valid: false, reason: "SIGNATURE_MISMATCH" };
    }

    return { valid: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[Pontiun Webhook] Error al verificar firma:", message);
    return { valid: false, reason: `VERIFICATION_ERROR: ${message}` };
  }
}

/**
 * Cache en memoria para deduplicación idempotente de eventos recibidos por webhook.
 * Limita el tamaño a 1000 eventos para mantener bajo el uso de memoria en Worker.
 */
const processedWebhookEventIds = new Set<string>();
const MAX_PROCESSED_EVENTS = 1000;

export function clearProcessedWebhookEventsForTest(): void {
  processedWebhookEventIds.clear();
}

/**
 * Maneja solicitudes dirigidas a /api/webhook/pontiun.
 * Cumple con el contrato oficial de Pontiun:
 * - Valida firma si PONTIUN_WEBHOOK_SECRET está configurado.
 * - Registra eventos entrantes (mensajes de clientes) de forma segura y sin bucles.
 * - Responde rápidamente con 200 OK (< 5 segundos).
 */
export async function handlePontiunWebhookRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();

  // GET / HEAD: Comprobación de estado para pruebas y herramientas de verificación
  if (method === "GET" || method === "HEAD") {
    return new Response(
      JSON.stringify({
        service: "pontiun-webhook",
        endpoint: "/api/webhook/pontiun",
        status: "active",
        methodExpected: "POST",
        timestamp: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  if (method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method Not Allowed", expected: "POST" }),
      {
        status: 405,
        headers: { "Content-Type": "application/json", Allow: "POST, GET, HEAD" },
      },
    );
  }

  let rawBody = "";
  try {
    rawBody = await request.text();
  } catch {
    return new Response(JSON.stringify({ error: "BAD_REQUEST_BODY" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const eventId = request.headers.get("resender-event-id");
  const timestamp = request.headers.get("resender-timestamp");
  const signature = request.headers.get("resender-signature");

  const webhookSecret = getPontiunRuntimeEnv("PONTIUN_WEBHOOK_SECRET");

  // Validación estricta: los webhooks que actualizan estados DEBEN exigir firma válida
  if (!webhookSecret || !webhookSecret.trim()) {
    console.error(
      "[Pontiun Webhook] PONTIUN_WEBHOOK_SECRET no está configurado en el entorno. No se permiten actualizaciones de estado sin firma verificada.",
    );
    return new Response(
      JSON.stringify({
        error: "Webhook signature secret is not configured on the server",
        code: "WEBHOOK_SECRET_MISSING",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const verification = verifyPontiunWebhookSignature({
    rawBody,
    eventId,
    timestamp,
    signature,
    secret: webhookSecret,
  });

  if (!verification.valid) {
    console.warn("[Pontiun Webhook] Firma rechazada:", verification.reason);
    return new Response(
      JSON.stringify({
        error: "Invalid webhook signature",
        reason: verification.reason,
      }),
      {
        status: 401,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // Idempotencia: si ya procesamos este eventId, devolver 200 inmediatamente
  if (eventId) {
    if (processedWebhookEventIds.has(eventId)) {
      console.log(`[Pontiun Webhook] Evento duplicado ignorado (idempotente): ${eventId}`);
      return new Response(
        JSON.stringify({ received: true, eventId, idempotentReplay: true }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    if (processedWebhookEventIds.size >= MAX_PROCESSED_EVENTS) {
      const firstKey = processedWebhookEventIds.values().next().value;
      if (firstKey) processedWebhookEventIds.delete(firstKey);
    }
    processedWebhookEventIds.add(eventId);
  }

  // Parsear payload de evento de forma segura
  try {
    if (rawBody && rawBody.trim()) {
      const payload = JSON.parse(rawBody) as any;

      // Ecos Coexistence de la app nativa de WhatsApp Business: ignorar siempre para evitar bucles
      if (
        payload.type === "message" &&
        payload.message?.direction === "outbound" &&
        payload.message?.origin === "business_app"
      ) {
        console.log("[Pontiun Webhook] Eco outbound de WhatsApp Business ignorado:", {
          eventId: eventId ?? "none",
          channel: payload.page?.channel ?? "whatsapp",
          origin: payload.message?.origin,
        });
        return new Response(
          JSON.stringify({
            received: true,
            eventId: eventId ?? null,
            ignored: "outbound_business_app_echo",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      // Mensajes entrantes de clientes: registrar diagnóstico mínimo sin PII, sin disparar confirmaciones ni respuestas
      if (payload.type === "message" && payload.message?.direction === "inbound") {
        console.log("[Pontiun Webhook] Mensaje entrante recibido de cliente:", {
          eventId: eventId ?? "none",
          channel: payload.page?.channel ?? "whatsapp",
          conversationId: payload.conversation?.id ?? "none",
        });
      }

      // Extraer actualizaciones de estado de mensajes salientes únicamente
      const statusUpdates: Array<{
        providerMessageId?: string;
        metaMessageId?: string;
        status: string;
        errorCode?: string;
        errorDescription?: string;
      }> = [];

      // Formato 1: Callback explícito { type: "message.status" | "message_status", message: { id, status, error }, meta: { id } }
      if (payload.type === "message.status" || payload.type === "message_status") {
        const msg = payload.message || payload;
        const err = msg.error || payload.error;
        const statusValue = msg.deliveryStatus || msg.status || payload.status;
        if (statusValue) {
          statusUpdates.push({
            providerMessageId: msg.id || payload.id,
            metaMessageId: msg.metaMessageId || payload.meta?.id || payload.meta?.messages?.[0]?.id,
            status: statusValue,
            errorCode: err
              ? typeof err === "object"
                ? String(err.code || err.error_code || "")
                : String(err)
              : undefined,
            errorDescription: err
              ? typeof err === "object"
                ? String(err.message || err.description || JSON.stringify(err))
                : String(err)
              : undefined,
          });
        }
      }

      // Formato 2: Evento oficial Pontiun whatsappEvents { type: "message", message: { id, metaMessageId, direction: "outbound", status, deliveryStatus } }
      // Solo procesar salientes reales (nunca inbound "received" ni ecos business_app ya filtrados arriba).
      if (
        payload.type === "message" &&
        payload.message &&
        payload.message.direction === "outbound"
      ) {
        const msg = payload.message;
        const rawDelivery = typeof msg.deliveryStatus === "string" ? msg.deliveryStatus.toLowerCase() : undefined;
        const rawMsgStatus = typeof msg.status === "string" ? msg.status.toLowerCase() : undefined;
        const resolvedStatus =
          rawDelivery && ["sent", "delivered", "read", "failed"].includes(rawDelivery)
            ? rawDelivery
            : rawMsgStatus && ["sent", "delivered", "read", "failed"].includes(rawMsgStatus)
              ? rawMsgStatus
              : undefined;

        if (resolvedStatus) {
          const err = msg.error || payload.error;
          statusUpdates.push({
            providerMessageId: msg.id,
            metaMessageId: msg.metaMessageId || payload.meta?.id || payload.meta?.messages?.[0]?.id,
            status: resolvedStatus,
            errorCode: err
              ? typeof err === "object"
                ? String(err.code || err.error_code || "")
                : String(err)
              : undefined,
            errorDescription: err
              ? typeof err === "object"
                ? String(err.message || err.description || JSON.stringify(err))
                : String(err)
              : undefined,
          });
        }
      }

      // Formato 3: Meta Cloud API webhook estándar { entry: [ { changes: [ { value: { statuses: [...] } } ] } ] }
      if (Array.isArray(payload.entry)) {
        for (const ent of payload.entry) {
          for (const ch of ent.changes || []) {
            if (Array.isArray(ch.value?.statuses)) {
              for (const st of ch.value.statuses) {
                const firstErr =
                  Array.isArray(st.errors) && st.errors[0] ? st.errors[0] : undefined;
                statusUpdates.push({
                  providerMessageId: st.id,
                  metaMessageId: st.id,
                  status: st.status,
                  errorCode: firstErr ? String(firstErr.code) : undefined,
                  errorDescription: firstErr
                    ? String(firstErr.title || firstErr.message || "")
                    : undefined,
                });
              }
            }
          }
        }
      }

      // Formato 4: Direct array { statuses: [...] }
      if (Array.isArray(payload.statuses)) {
        for (const st of payload.statuses) {
          const firstErr =
            Array.isArray(st.errors) && st.errors[0] ? st.errors[0] : undefined;
          statusUpdates.push({
            providerMessageId: st.id,
            metaMessageId: st.id,
            status: st.status,
            errorCode: firstErr ? String(firstErr.code) : undefined,
            errorDescription: firstErr
              ? String(firstErr.title || firstErr.message || "")
              : undefined,
          });
        }
      }

      // Procesar actualizaciones de entrega en base de datos si existen
      if (statusUpdates.length > 0) {
        try {
          const { createClient } = await import("@supabase/supabase-js");
          const supabaseUrl =
            getPontiunRuntimeEnv("SUPABASE_URL") ?? getPontiunRuntimeEnv("VITE_SUPABASE_URL");
          const supabaseKey =
            getPontiunRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ??
            getPontiunRuntimeEnv("SUPABASE_ANON_KEY") ??
            getPontiunRuntimeEnv("SUPABASE_PUBLISHABLE_KEY") ??
            getPontiunRuntimeEnv("VITE_SUPABASE_ANON_KEY") ??
            getPontiunRuntimeEnv("VITE_SUPABASE_PUBLISHABLE_KEY");

          if (supabaseUrl && supabaseKey) {
            const supabase = createClient(supabaseUrl, supabaseKey, {
              auth: { persistSession: false, autoRefreshToken: false },
            });

            for (const update of statusUpdates) {
              if (update.providerMessageId || update.metaMessageId) {
                console.log("[Pontiun Webhook] Actualizando estado de entrega:", {
                  msgId: update.providerMessageId,
                  metaId: update.metaMessageId,
                  status: update.status,
                  errorCode: update.errorCode,
                });

                const { error: rpcErr } = await supabase.rpc(
                  "update_pontiun_webhook_message_status",
                  {
                    p_provider_message_id: update.providerMessageId ?? null,
                    p_meta_message_id: update.metaMessageId ?? null,
                    p_status: update.status,
                    p_error_code: update.errorCode ?? null,
                    p_error_description: update.errorDescription ?? null,
                  },
                );

                if (rpcErr) {
                  console.warn(
                    "[Pontiun Webhook] RPC update_pontiun_webhook_message_status error:",
                    rpcErr.message,
                  );
                }
              }
            }
          }
        } catch (dbErr) {
          console.warn(
            "[Pontiun Webhook] Error al conectar con Supabase para actualizar estado:",
            dbErr,
          );
        }
      }
    }
  } catch {
    // Si no es JSON estándar (ej: ping de prueba), ignorar error de parseo
  }

  return new Response(
    JSON.stringify({
      received: true,
      eventId: eventId ?? null,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

/**
 * Envia el WhatsApp de confirmación de turno a través de la API oficial de Pontiun:
 * POST https://pontiun.com/api/meta/whatsapp/templates/send
 *
 * Requisitos oficiales respetados:
 * - Utiliza plantilla aprobada de WhatsApp (bypassa la ventana de 24 horas para nuevos contactos).
 * - Cabecera Idempotency-Key obligatoria: `kani-appointment-${appointmentId}-confirmed`.
 * - Autenticación con API Key opaca del tenant (Bearer pk_live_...).
 * - template.language es un STRING ("es_AR"), acorde a la especificación OpenAPI 3.1 de Pontiun.
 * - 5 variables en orden estricto: [1: Cliente, 2: Fecha DD/MM/YYYY, 3: Horario HH:MM, 4: Servicio, 5: Barbero].
 * - Barbero obligatorio: si falta en la reserva, no inventa nombres y retorna BARBER_MISSING sin reintentar.
 * - Si Pontiun o las credenciales no están configuradas, se omite de forma segura sin romper la confirmación.
 * - Si Pontiun falla (5xx, timeout, template_not_approved), NUNCA compromete el estado CONFIRMED del turno.
 * - Reintento controlado con retroceso exponencial solo ante errores transitorios (red, 408, 429, 5xx).
 */
export function formatPontiunBookingDate(bookingDate: string | null | undefined): string {
  const raw = (bookingDate ?? "").trim();
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    try {
      return new Date(`${raw}T12:00:00Z`).toLocaleDateString("es-AR", {
        timeZone: "America/Argentina/Buenos_Aires",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
    } catch {
      return raw;
    }
  }
  return raw || "-";
}

export function formatPontiunStartTime(startTime: string | null | undefined): string {
  const raw = (startTime ?? "").trim();
  return raw ? raw.slice(0, 5) : "-";
}

export function normalizePontiunServiceName(serviceName: string | null | undefined): string {
  const raw = (serviceName ?? "").trim() || "Servicio Kani";
  const lower = raw.toLowerCase();
  if (lower === "corte + barba" || lower === "corte +barba") {
    return "Corte y barba";
  }
  if (lower === "corte") {
    return "Corte de cabello";
  }
  return raw;
}

export function formatPontiunArsAmount(amount: number | null | undefined): string {
  const safe = Number.isFinite(Number(amount)) ? Math.max(0, Math.round(Number(amount))) : 0;
  return `$${safe.toLocaleString("es-AR")}`;
}

function sanitizePontiunParam(value: string | null | undefined, fallback = "-"): string {
  const collapsed = (value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return collapsed || fallback;
}

async function sendPontiunTemplateMessage(options: {
  appointmentId: string;
  recipientPhone: string | null | undefined;
  templateName: string;
  templateLanguage?: string;
  parameters: string[];
  idempotencyKey: string;
  logContext: string;
}): Promise<PontiunSendResult> {
  const apiKey = getPontiunRuntimeEnv("PONTIUN_API_KEY");
  const phoneNumberId =
    getPontiunRuntimeEnv("PONTIUN_PHONE_NUMBER_ID") ??
    getPontiunRuntimeEnv("PONTIUN_WHATSAPP_PHONE_NUMBER_ID") ??
    getPontiunRuntimeEnv("PONTIUN_PAGE_ID");
  const templateLanguage =
    options.templateLanguage ??
    getPontiunRuntimeEnv("PONTIUN_TEMPLATE_LANGUAGE") ??
    getPontiunRuntimeEnv("PONTIUN_WHATSAPP_TEMPLATE_LANGUAGE") ??
    DEFAULT_PONTIUN_TEMPLATE_LANGUAGE;
  const apiBaseUrl =
    getPontiunRuntimeEnv("PONTIUN_API_BASE_URL") ?? "https://pontiun.com";

  if (!apiKey || !apiKey.trim()) {
    console.info(
      "[Pontiun WhatsApp] PONTIUN_API_KEY no configurado en Cloudflare Workers; omitiendo envío seguro hasta configurar el secret.",
    );
    return {
      success: false,
      skipped: true,
      error: "PONTIUN_API_KEY_NOT_CONFIGURED",
      retryable: false,
      attempts: 0,
    };
  }

  if (!phoneNumberId || !phoneNumberId.trim()) {
    console.info(
      "[Pontiun WhatsApp] PONTIUN_PHONE_NUMBER_ID no configurado; omitiendo envío seguro.",
    );
    return {
      success: false,
      skipped: true,
      error: "PONTIUN_PHONE_NUMBER_ID_NOT_CONFIGURED",
      retryable: false,
      attempts: 0,
    };
  }

  const recipientPhone = normalizePhoneForPontiun(options.recipientPhone);
  if (!recipientPhone) {
    console.warn(
      `[Pontiun WhatsApp] Teléfono inválido o ausente (${options.logContext}) para turno ${options.appointmentId}; no se pudo normalizar.`,
    );
    return {
      success: false,
      error: "INVALID_PHONE_NUMBER",
      retryable: false,
      attempts: 0,
    };
  }

  const normalizedTemplateName = options.templateName.trim();
  const normalizedIdempotencyKey = options.idempotencyKey.trim().slice(0, 200);
  const requestBody = {
    pageId: phoneNumberId.trim(),
    recipientId: recipientPhone,
    template: {
      name: normalizedTemplateName,
      language: templateLanguage.trim(), // string per Pontiun OpenAPI schema!
      components: [
        {
          type: "body",
          parameters: options.parameters.map((text) => ({
            type: "text",
            text: sanitizePontiunParam(text),
          })),
        },
      ],
    },
  };

  const endpoint = `${apiBaseUrl.replace(/\/$/, "")}/api/meta/whatsapp/templates/send`;
  const maskedPhone = `***${recipientPhone.slice(-4)}`;
  const maxAttempts = 3;
  let lastError = "UNKNOWN_ERROR";
  let lastRetryable = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      console.log(
        `[Pontiun WhatsApp] Enviando ${options.logContext} (plantilla ${normalizedTemplateName}, intento ${attempt}/${maxAttempts}) para turno ${options.appointmentId} al destinatario ${maskedPhone} con idempotencyKey ${normalizedIdempotencyKey}`,
      );

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
          "Idempotency-Key": normalizedIdempotencyKey,
        },
        body: JSON.stringify(requestBody),
      });

      const responseJson = (await response.json().catch(() => null)) as {
        message?: string | { id?: string; message?: string };
        id?: string;
        resender?: { messageId?: string; status?: string; idempotentReplay?: boolean };
        meta?: {
          messages?: Array<{ id: string; message_status?: string }>;
          error?: { message?: string; type?: string; code?: number };
        };
        error?: string | { message?: string; type?: string; code?: number };
        code?: string;
        templateStatus?: string;
      } | null;

      if (response.ok) {
        if (responseJson?.resender?.status === "failed" || Boolean(responseJson?.error)) {
          const rawErr = responseJson?.error ?? "RESENDER_FAILED";
          lastError = typeof rawErr === "object" && rawErr !== null ? (rawErr.message ?? JSON.stringify(rawErr)) : String(rawErr);
          lastRetryable = false;
          console.warn(
            `[Pontiun WhatsApp] Pontiun devolvió respuesta 200 pero estado de envío fallido: ${lastError}`,
          );
          return {
            success: false,
            error: lastError,
            retryable: false,
            attempts: attempt,
          };
        }

        const isReplay = Boolean(responseJson?.resender?.idempotentReplay);
        const metaMessageId = responseJson?.meta?.messages?.[0]?.id;
        const messageId =
          responseJson?.resender?.messageId ??
          metaMessageId ??
          (typeof responseJson?.message === "object" ? responseJson?.message?.id : undefined) ??
          responseJson?.id ??
          "sent";

        if (isReplay) {
          console.log(
            `[Pontiun WhatsApp] Reenvío idempotente detectado (${options.logContext}) para turno ${options.appointmentId} (messageId: ${messageId})`,
          );
        } else {
          console.log(
            `[Pontiun WhatsApp] ${options.logContext} aceptado por Pontiun para turno ${options.appointmentId} (messageId: ${messageId})`,
          );
        }

        return {
          success: true,
          messageId,
          metaMessageId,
          idempotentReplay: isReplay,
          attempts: attempt,
        };
      }

      const rawDetails = responseJson?.error ?? responseJson?.message ?? responseJson?.code;
      const errorDetails =
        typeof rawDetails === "object" && rawDetails !== null
          ? ((rawDetails as any).message ?? JSON.stringify(rawDetails))
          : String(rawDetails ?? `HTTP_${response.status}`);
      const metaErrorCode = responseJson?.meta?.error?.code;

      // Plantilla pendiente / no aprobada en Pontiun o Meta (sin reintentar en bucle)
      if (
        response.status === 409 &&
        (errorDetails === "template_not_approved" ||
          responseJson?.code === "template_not_approved" ||
          Boolean(responseJson?.templateStatus))
      ) {
        const tplStatus = responseJson?.templateStatus || "PENDING";
        console.warn(
          `[Pontiun WhatsApp] Plantilla '${normalizedTemplateName}' (${templateLanguage}) en estado ${tplStatus}, aún no aprobada en Pontiun / Meta (HTTP 409).`,
        );
        return {
          success: false,
          error: "TEMPLATE_NOT_APPROVED",
          errorCode: "TEMPLATE_NOT_APPROVED",
          templatePendingOrUnapproved: true,
          templateStatus: tplStatus,
          retryable: false,
          attempts: attempt,
        };
      }

      const lowerDetails = errorDetails.toLowerCase();
      const isMetaTemplateUnapproved =
        metaErrorCode === 132001 ||
        lowerDetails.includes("isn't approved yet") ||
        lowerDetails.includes("not approved") ||
        lowerDetails.includes("does not exist in the requested language") ||
        lowerDetails.includes("template name does not exist");

      if (isMetaTemplateUnapproved) {
        console.warn(
          `[Pontiun WhatsApp] Plantilla '${normalizedTemplateName}' (${templateLanguage}) reportada como pendiente/inexistente por Meta/Pontiun (HTTP ${response.status}): ${errorDetails}`,
        );
        return {
          success: false,
          error: `PONTIUN_${response.status}: ${errorDetails}`,
          errorCode: "TEMPLATE_NOT_APPROVED",
          templatePendingOrUnapproved: true,
          templateStatus: responseJson?.templateStatus || "PENDING",
          retryable: false,
          attempts: attempt,
        };
      }

      const isBilling131042 = metaErrorCode === 131042 || errorDetails.includes("131042");

      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        console.warn(
          `[Pontiun WhatsApp] Error permanente de cliente (HTTP ${response.status}): ${errorDetails}`,
        );
        return {
          success: false,
          error: `PONTIUN_${response.status}: ${errorDetails}`,
          errorCode: isBilling131042 ? "131042" : undefined,
          retryable: false,
          attempts: attempt,
        };
      }

      // Error transitorio (HTTP 408, 429, 5xx)
      lastError = `PONTIUN_${response.status}: ${errorDetails}`;
      lastRetryable = true;
      console.warn(
        `[Pontiun WhatsApp] Error transitorio en intento ${attempt}/${maxAttempts} (HTTP ${response.status}): ${errorDetails}`,
      );
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      lastError = errorMsg;
      lastRetryable = true;
      console.warn(
        `[Pontiun WhatsApp Exception en intento ${attempt}/${maxAttempts}]: ${errorMsg}`,
      );
    }

    // Si aún quedan intentos y es transitorio, esperar backoff
    if (attempt < maxAttempts && lastRetryable) {
      const backoffMs = attempt === 1 ? 500 : 1500;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }

  return {
    success: false,
    error: lastError,
    retryable: lastRetryable,
    attempts: maxAttempts,
  };
}

function resolveClientConfirmedTemplateName(): string {
  return (
    getPontiunRuntimeEnv("PONTIUN_CLIENT_CONFIRMED_TEMPLATE_NAME") ??
    getPontiunRuntimeEnv("PONTIUN_TEMPLATE_NAME") ??
    getPontiunRuntimeEnv("PONTIUN_WHATSAPP_CONFIRMATION_TEMPLATE") ??
    DEFAULT_PONTIUN_CLIENT_CONFIRMED_V2_TEMPLATE_NAME
  );
}

function buildPontiunIdempotencyKey(base: string, suffix?: string | null): string {
  const cleanSuffix = suffix?.trim();
  return (cleanSuffix ? `${base}-${cleanSuffix}` : base).slice(0, 200);
}

/**
 * Envía el WhatsApp de confirmación de turno al CLIENTE (5 parámetros).
 */
export async function sendPontiunAppointmentConfirmation(
  params: PontiunAppointmentPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    console.warn(
      `[Pontiun WhatsApp] Turno ${params.appointmentId} no tiene barbero asignado; no se inventa nombre y se cancela el envío.`,
    );
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.clientPhone,
    templateName: resolveClientConfirmedTemplateName(),
    parameters: [
      params.clientName?.trim() || "Cliente",
      formatPontiunBookingDate(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      normalizePontiunServiceName(params.serviceName),
      barberName,
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-confirmed`,
      params.idempotencySuffix,
    ),
    logContext: "confirmación al cliente",
  });
}

/**
 * Envía el WhatsApp de confirmación de turno al BARBERO asignado (11 parámetros).
 */
export async function sendPontiunBarberAppointmentConfirmation(
  params: PontiunBarberConfirmationPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_CONFIRMED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_CONFIRMED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.barberPhone,
    templateName,
    parameters: [
      barberName,
      params.clientName?.trim() || "Cliente",
      formatPontiunBookingDate(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      normalizePontiunServiceName(params.serviceName),
      params.clientWhatsApp?.trim() || "No informado",
      params.clientEmail?.trim() || "No informado",
      formatPontiunArsAmount(params.totalPriceArs),
      formatPontiunArsAmount(params.accreditedAmountArs),
      params.accreditedPaymentMethod?.trim() || "Sin seña acreditada",
      formatPontiunArsAmount(params.remainingBalanceArs),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-confirmed-barber`,
      params.idempotencySuffix,
    ),
    logContext: "confirmación al barbero",
  });
}

/**
 * Envía el WhatsApp de cancelación de turno al CLIENTE (4 parámetros).
 */
export async function sendPontiunClientAppointmentCancellation(
  params: PontiunClientCancellationPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_CANCELLED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_CANCELLED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      barberName,
      formatPontiunBookingDate(params.bookingDate),
      formatPontiunStartTime(params.startTime),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-cancelled-client`,
      params.idempotencySuffix,
    ),
    logContext: "cancelación al cliente",
  });
}

/**
 * Envía el WhatsApp de cancelación de turno al BARBERO asignado (6 parámetros).
 */
export async function sendPontiunBarberAppointmentCancellation(
  params: PontiunBarberCancellationPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_CANCELLED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_CANCELLED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.barberPhone,
    templateName,
    parameters: [
      barberName,
      params.clientName?.trim() || "Cliente",
      formatPontiunBookingDate(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      params.clientWhatsApp?.trim() || "No informado",
      params.clientEmail?.trim() || "No informado",
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-cancelled-barber`,
      params.idempotencySuffix,
    ),
    logContext: "cancelación al barbero",
  });
}

/**
 * Envía el WhatsApp de reprogramación de turno al CLIENTE (7 parámetros).
 * Plantilla por defecto: kani_cliente_turno_reprogramado (es_AR)
 * Orden de variables:
 *   1: Cliente, 2: Fecha anterior DD/MM/YYYY, 3: Horario anterior HH:MM,
 *   4: Nueva fecha DD/MM/YYYY, 5: Nuevo horario HH:MM,
 *   6: Servicio normalizado, 7: Barbero
 */
export async function sendPontiunClientAppointmentRescheduled(
  params: PontiunClientRescheduledPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_RESCHEDULED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_RESCHEDULED_TEMPLATE_NAME;

  const newDateKey = (params.newBookingDate ?? "").trim();
  const newTimeKey = formatPontiunStartTime(params.newStartTime).replace(":", "");

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.clientPhone,
    templateName,
    templateLanguage: DEFAULT_PONTIUN_TEMPLATE_LANGUAGE,
    parameters: [
      params.clientName?.trim() || "Cliente",
      formatPontiunBookingDate(params.previousBookingDate),
      formatPontiunStartTime(params.previousStartTime),
      formatPontiunBookingDate(params.newBookingDate),
      formatPontiunStartTime(params.newStartTime),
      normalizePontiunServiceName(params.serviceName),
      barberName,
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-rescheduled-${newDateKey}-${newTimeKey}-client`,
      params.idempotencySuffix,
    ),
    logContext: "reprogramación al cliente",
  });
}

/**
 * Envía el WhatsApp de reprogramación de turno al BARBERO asignado (9 parámetros).
 * Plantilla por defecto: kani_barbero_turno_reprogramado (es_AR)
 * Orden de variables:
 *   1: Barbero, 2: Cliente, 3: Fecha anterior DD/MM/YYYY, 4: Horario anterior HH:MM,
 *   5: Nueva fecha DD/MM/YYYY, 6: Nuevo horario HH:MM,
 *   7: Servicio normalizado, 8: WhatsApp cliente, 9: Email cliente
 */
export async function sendPontiunBarberAppointmentRescheduled(
  params: PontiunBarberRescheduledPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_RESCHEDULED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_RESCHEDULED_TEMPLATE_NAME;

  const newDateKey = (params.newBookingDate ?? "").trim();
  const newTimeKey = formatPontiunStartTime(params.newStartTime).replace(":", "");

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.barberPhone,
    templateName,
    templateLanguage: DEFAULT_PONTIUN_TEMPLATE_LANGUAGE,
    parameters: [
      barberName,
      params.clientName?.trim() || "Cliente",
      formatPontiunBookingDate(params.previousBookingDate),
      formatPontiunStartTime(params.previousStartTime),
      formatPontiunBookingDate(params.newBookingDate),
      formatPontiunStartTime(params.newStartTime),
      normalizePontiunServiceName(params.serviceName),
      params.clientWhatsApp?.trim() || "No informado",
      params.clientEmail?.trim() || "No informado",
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-rescheduled-${newDateKey}-${newTimeKey}-barber`,
      params.idempotencySuffix,
    ),
    logContext: "reprogramación al barbero",
  });
}

const PONTIUN_WEEKDAYS_CAPITALIZED = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
];

const PONTIUN_WEEKDAYS_LOWER = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
];

const PONTIUN_WEEKDAYS_PLURAL_LOWER = [
  "domingos",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábados",
];

function getYmdWeekdayIndex(ymd: string | null | undefined): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd ?? "").trim());
  if (!match) return -1;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
  return dt.getUTCDay();
}

export function formatPontiunFriendlyDateEs(ymd: string | null | undefined): string {
  const raw = (ymd ?? "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return raw || "-";
  const dayIdx = getYmdWeekdayIndex(raw);
  const weekday = PONTIUN_WEEKDAYS_CAPITALIZED[dayIdx] || "";
  return `${weekday} ${match[3]}/${match[2]}/${match[1]}`.trim();
}

export function formatPontiunRecurringDatesLine(dates: string[]): string {
  const formatted = [...dates]
    .sort()
    .map((ymd) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd ?? "").trim());
      return m ? `${m[3]}/${m[2]}` : (ymd ?? "").trim();
    })
    .filter(Boolean);
  return formatted.join(" · ") || "-";
}

export function formatPontiunRecurringFrequencySchedule(
  frequencyType: "WEEKLY" | "BIWEEKLY",
  startDate: string,
  startTime: string,
): string {
  const dayIdx = getYmdWeekdayIndex(startDate);
  const hhmm = formatPontiunStartTime(startTime);
  if (frequencyType === "BIWEEKLY") {
    const weekday = PONTIUN_WEEKDAYS_LOWER[dayIdx] || "día";
    return `Cada 2 semanas (${weekday}) a las ${hhmm} hs`;
  }
  const weekdayPlural = PONTIUN_WEEKDAYS_PLURAL_LOWER[dayIdx] || "días";
  return `Todos los ${weekdayPlural} a las ${hhmm} hs`;
}

export function formatPontiunSpacedArsAmount(amount: number | null | undefined): string {
  const safe = Number.isFinite(Number(amount)) ? Math.max(0, Math.round(Number(amount))) : 0;
  return `$ ${safe.toLocaleString("es-AR")}`;
}

/**
 * Envía el WhatsApp de creación de serie fija al CLIENTE (6 parámetros).
 * Plantilla: kani_cliente_turno_fijo_creado (es_AR)
 */
export async function sendPontiunRecurringSeriesClientConfirmation(
  params: PontiunRecurringSeriesClientPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_RECURRING_CREATED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_RECURRING_CREATED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: `series-${params.ruleId}`,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      formatPontiunRecurringFrequencySchedule(
        params.frequencyType,
        params.startDate,
        params.startTime,
      ),
      formatPontiunFriendlyDateEs(params.lastAppointmentDate),
      barberName,
      normalizePontiunServiceName(params.serviceName),
      formatPontiunRecurringDatesLine(params.bookedDates),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-recurring-series-${params.ruleId}-client`,
      params.idempotencySuffix,
    ),
    logContext: "serie fija al cliente",
  });
}

/**
 * Envía el WhatsApp de creación de serie fija al BARBERO (7 parámetros).
 * Plantilla: kani_barbero_turno_fijo_creado (es_AR)
 */
export async function sendPontiunRecurringSeriesBarberConfirmation(
  params: PontiunRecurringSeriesBarberPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_RECURRING_CREATED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_RECURRING_CREATED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: `series-${params.ruleId}`,
    recipientPhone: params.barberPhone,
    templateName,
    parameters: [
      barberName,
      params.clientName?.trim() || "Cliente",
      params.clientPhone?.trim() || "No informado",
      formatPontiunRecurringFrequencySchedule(
        params.frequencyType,
        params.startDate,
        params.startTime,
      ),
      formatPontiunFriendlyDateEs(params.lastAppointmentDate),
      normalizePontiunServiceName(params.serviceName),
      formatPontiunRecurringDatesLine(params.bookedDates),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-recurring-series-${params.ruleId}-barber`,
      params.idempotencySuffix,
    ),
    logContext: "serie fija al barbero",
  });
}

/**
 * Envía el WhatsApp de recordatorio al CLIENTE (6 parámetros).
 * Plantilla: kani_cliente_recordatorio_turno_v2 (o kani_cliente_recordatorio_turno_v3 vía PONTIUN_CLIENT_REMINDER_TEMPLATE_NAME).
 * {{1}} Nombre · {{2}} Fecha · {{3}} Horario · {{4}} Servicio · {{5}} Barbero · {{6}} URL cancelación
 */
export async function sendPontiunAppointmentReminder(
  params: PontiunAppointmentReminderPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_REMINDER_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_REMINDER_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      formatPontiunFriendlyDateEs(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      normalizePontiunServiceName(params.serviceName),
      barberName,
      params.cancellationUrl,
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-reminder-${params.bookingDate}`,
      params.idempotencySuffix,
    ),
    logContext: "recordatorio automático al cliente",
  });
}

export type PontiunClientNoShowPayload = {
  appointmentId: string;
  clientName: string;
  clientPhone?: string | null;
  bookingDate: string;
  startTime: string;
  serviceName?: string | null;
  pendingAmountArs: number;
  idempotencySuffix?: string | null;
};

/**
 * Envía el WhatsApp de aviso de inasistencia o cancelación tardía (<= 2 hs) con saldo pendiente al CLIENTE (6 parámetros).
 * Plantilla: kani_cliente_inasistencia_saldo_pendiente (es_AR) — activar cuando esté aprobada en Meta/Pontiun.
 */
export async function sendPontiunClientNoShowNotice(
  params: PontiunClientNoShowPayload,
): Promise<PontiunSendResult> {
  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_NO_SHOW_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_NO_SHOW_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      formatPontiunFriendlyDateEs(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      normalizePontiunServiceName(params.serviceName),
      formatPontiunSpacedArsAmount(params.pendingAmountArs),
      "https://www.kanibarber.com/terminos-y-condiciones#inasistencias",
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-no-show-${params.bookingDate}`,
      params.idempotencySuffix,
    ),
    logContext: "aviso de inasistencia y saldo pendiente al cliente",
  });
}

export type PontiunBarberPendingBalanceAlertPayload = {
  appointmentId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  bookingDate: string;
  startTime: string;
  serviceName?: string | null;
  pendingBalanceArs: number;
  idempotencySuffix?: string | null;
};

/**
 * Avisa internamente al BARBERO por WhatsApp cuando un cliente con saldo pendiente reserva un nuevo turno (7 parámetros).
 * Plantilla: kani_barbero_alerta_saldo_pendiente (es_AR)
 * {{1}} Barbero · {{2}} Cliente · {{3}} Fecha · {{4}} Horario · {{5}} Servicio · {{6}} Saldo pendiente · {{7}} URL panel
 */
export async function sendPontiunBarberPendingBalanceAlert(
  params: PontiunBarberPendingBalanceAlertPayload,
): Promise<PontiunSendResult> {
  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_PENDING_BALANCE_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_PENDING_BALANCE_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: params.appointmentId,
    recipientPhone: params.barberPhone,
    templateName,
    parameters: [
      params.barberName?.trim() || "Barbero",
      params.clientName?.trim() || "Cliente",
      formatPontiunFriendlyDateEs(params.bookingDate),
      formatPontiunStartTime(params.startTime),
      normalizePontiunServiceName(params.serviceName),
      formatPontiunSpacedArsAmount(params.pendingBalanceArs),
      "https://www.kanibarber.com/panel-administracion/clientes",
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-appointment-${params.appointmentId}-barber-pending-balance`,
      params.idempotencySuffix,
    ),
    logContext: "alerta de saldo pendiente al barbero",
  });
}

export type PontiunRecurringSeriesCancelledClientPayload = {
  ruleId: string;
  clientName: string;
  clientPhone?: string | null;
  barberName?: string | null;
  serviceName?: string | null;
  startTime: string;
  bookedDates: string[];
  idempotencySuffix?: string | null;
};

export type PontiunRecurringSeriesCancelledBarberPayload = {
  ruleId: string;
  barberName?: string | null;
  barberPhone?: string | null;
  clientName: string;
  clientPhone?: string | null;
  serviceName?: string | null;
  startTime: string;
  bookedDates: string[];
  idempotencySuffix?: string | null;
};

/**
 * Envía el WhatsApp de cancelación de serie fija al CLIENTE (5 parámetros).
 * Plantilla: kani_cliente_turno_fijo_cancelado (es_AR)
 */
export async function sendPontiunRecurringSeriesClientCancellation(
  params: PontiunRecurringSeriesCancelledClientPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_CLIENT_RECURRING_CANCELLED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_CLIENT_RECURRING_CANCELLED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: `series-${params.ruleId}`,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      barberName,
      normalizePontiunServiceName(params.serviceName),
      formatPontiunRecurringDatesLine(params.bookedDates),
      formatPontiunStartTime(params.startTime),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-recurring-series-${params.ruleId}-cancel-client`,
      params.idempotencySuffix,
    ),
    logContext: "cancelación de serie fija al cliente",
  });
}

/**
 * Envía el WhatsApp de cancelación de serie fija al BARBERO (6 parámetros).
 * Plantilla: kani_barbero_turno_fijo_cancelado (es_AR)
 */
export async function sendPontiunRecurringSeriesBarberCancellation(
  params: PontiunRecurringSeriesCancelledBarberPayload,
): Promise<PontiunSendResult> {
  const barberName = params.barberName?.trim();
  if (!barberName) {
    return {
      success: false,
      error: "BARBER_MISSING",
      retryable: false,
      attempts: 0,
    };
  }

  const templateName =
    getPontiunRuntimeEnv("PONTIUN_BARBER_RECURRING_CANCELLED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_BARBER_RECURRING_CANCELLED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: `series-${params.ruleId}`,
    recipientPhone: params.barberPhone,
    templateName,
    parameters: [
      barberName,
      params.clientName?.trim() || "Cliente",
      params.clientPhone?.trim() || "No informado",
      normalizePontiunServiceName(params.serviceName),
      formatPontiunStartTime(params.startTime),
      formatPontiunRecurringDatesLine(params.bookedDates),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-recurring-series-${params.ruleId}-cancel-barber`,
      params.idempotencySuffix,
    ),
    logContext: "cancelación de serie fija al barbero",
  });
}

export const DEFAULT_PONTIUN_MEMBERSHIP_ACTIVATED_TEMPLATE_NAME =
  "kani_membresia_activada";

export interface PontiunMembershipActivatedPayload {
  membershipId: string;
  clientName: string;
  clientPhone: string;
  packageLabel: string;
  barberName: string;
  expiresAtLabel: string;
  cardUrl: string;
  idempotencySuffix?: string;
}

/**
 * Envía el WhatsApp de bienvenida/activación de membresía Black Card al CLIENTE (5 parámetros).
 * Plantilla: kani_membresia_activada (es_AR)
 */
export async function sendPontiunMembershipActivatedWhatsApp(
  params: PontiunMembershipActivatedPayload,
): Promise<PontiunSendResult> {
  const templateName =
    getPontiunRuntimeEnv("PONTIUN_MEMBERSHIP_ACTIVATED_TEMPLATE_NAME") ??
    DEFAULT_PONTIUN_MEMBERSHIP_ACTIVATED_TEMPLATE_NAME;

  return sendPontiunTemplateMessage({
    appointmentId: `membership-${params.membershipId}`,
    recipientPhone: params.clientPhone,
    templateName,
    parameters: [
      params.clientName?.trim() || "Cliente",
      params.packageLabel?.trim() || "Black Card",
      params.barberName?.trim() || "KANI Barber Studio",
      params.expiresAtLabel?.trim() || "Sin vencimiento",
      params.cardUrl.trim(),
    ],
    idempotencyKey: buildPontiunIdempotencyKey(
      `kani-membership-activated-${params.membershipId}`,
      params.idempotencySuffix,
    ),
    logContext: "activación de membresía al cliente",
  });
}

