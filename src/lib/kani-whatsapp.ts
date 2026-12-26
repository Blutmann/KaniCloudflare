export type WhatsAppMessagePayload = {
  toPhone: string;
  clientName: string;
  serviceName: string;
  barberName: string;
  bookingDate: string;
  startTime: string;
};

export type WhatsAppSendResult = {
  success: boolean;
  messageId?: string;
  error?: string;
};

/**
 * Normaliza un número telefónico al formato numérico requerido por WhatsApp Cloud API.
 * WhatsApp espera el número de teléfono con código de país sin '+', espacios ni guiones (ej: "54911xxxxxxxx").
 */
export function formatPhoneForWhatsApp(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits;
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * Valida la firma HMAC-SHA256 (`X-Hub-Signature-256`) de los webhooks POST de Meta/WhatsApp.
 */
export async function verifyWhatsAppWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  appSecret: string | null | undefined,
): Promise<boolean> {
  if (!appSecret?.trim() || !signatureHeader?.trim()) return false;
  const normalized = signatureHeader.trim();
  if (!normalized.toLowerCase().startsWith("sha256=")) return false;
  const providedHex = normalized.slice(7).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(appSecret.trim()),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
    const expectedHex = Array.from(new Uint8Array(mac))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return constantTimeEqualStrings(providedHex, expectedHex);
  } catch {
    return false;
  }
}

/**
 * Valida la llamada GET de verificación de Webhook de Meta/Facebook Developers.
 * Retorna un Response con el challenge en texto plano si es válido, o null si no corresponde.
 */
export function handleWhatsAppWebhookVerification(
  url: URL,
  verifyToken: string | undefined,
): Response | null {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (
    mode === "subscribe" &&
    token &&
    verifyToken &&
    constantTimeEqualStrings(token.trim(), verifyToken.trim())
  ) {
    console.log("[WhatsApp Webhook] Verificación exitosa de Meta/Facebook");
    return new Response(challenge ?? "", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  if (mode || token || challenge) {
    console.warn("[WhatsApp Webhook] Intento de verificación fallido o token inválido");
    return new Response("Forbidden: Invalid verification token", { status: 403 });
  }

  return null;
}

/**
 * Envía una notificación de turno a través de la API oficial de WhatsApp Cloud (Meta Graph API).
 * Utiliza una plantilla (template) aprobada por WhatsApp.
 */
export async function sendWhatsAppNotification({
  payload,
  phoneNumberId,
  accessToken,
  templateName = "kani_barber_confirmacion_turno",
  templateLanguage = "es_AR",
}: {
  payload: WhatsAppMessagePayload;
  phoneNumberId: string;
  accessToken: string;
  templateName?: string;
  templateLanguage?: string;
}): Promise<WhatsAppSendResult> {
  const to = formatPhoneForWhatsApp(payload.toPhone);
  if (!to || to.length < 8) {
    return { success: false, error: "INVALID_PHONE_NUMBER" };
  }

  const endpoint = `https://graph.facebook.com/v21.0/${phoneNumberId.trim()}/messages`;

  const requestBody = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: templateName.trim(),
      language: {
        code: templateLanguage.trim(),
      },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: payload.clientName },
            { type: "text", text: payload.serviceName },
            { type: "text", text: payload.barberName },
            { type: "text", text: payload.bookingDate },
            { type: "text", text: payload.startTime },
          ],
        },
      ],
    },
  };

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(5000),
    });

    const data = (await response.json().catch(() => null)) as {
      messages?: Array<{ id: string }>;
      error?: { message: string; code: number; error_subcode?: number };
    } | null;

    if (!response.ok) {
      const rawError = data?.error?.message ?? `HTTP_${response.status}`;
      const safeError = sanitizeWhatsAppError(rawError);
      console.warn(`[WhatsApp API Error] (${response.status}): ${safeError}`);
      return { success: false, error: safeError };
    }

    const messageId = data?.messages?.[0]?.id;
    console.log(`[WhatsApp API] Mensaje enviado con éxito`);
    return { success: true, messageId };
  } catch (error) {
    const rawError = error instanceof Error ? error.message : String(error);
    const safeError = sanitizeWhatsAppError(rawError);
    console.warn(`[WhatsApp API Exception]: ${safeError}`);
    return { success: false, error: safeError };
  }
}

function sanitizeWhatsAppError(message: string): string {
  return message
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
    .replace(/[a-zA-Z0-9_\-]{20,}/g, "[redacted_token]")
    .slice(0, 300);
}
