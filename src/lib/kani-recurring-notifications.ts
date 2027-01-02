import { createServerFn } from "@tanstack/react-start";
import { buildCancellationUrl } from "./kani-cancellation-token";
import { confirmationEmailLogo } from "./kani-confirmation-email-brand";
import {
  KANI_MAPS_URL,
  KANI_PUBLIC_WHATSAPP_URL,
  KANI_STUDIO_FULL_ADDRESS,
} from "./kani-constants";
import { notificationSubject } from "./kani-email-environment";
import { addCalendarDays, businessDateToday } from "./kani-mobile-appointments";
import { formatServiceNameForEmail } from "./kani-model";
import { getRuntimeEnv } from "./kani-notifications.server";
import {
  formatPontiunRecurringFrequencySchedule,
  sendPontiunAppointmentReminder,
  sendPontiunBarberAppointmentCancellation,
  sendPontiunBarberAppointmentConfirmation,
  sendPontiunClientAppointmentCancellation,
  sendPontiunRecurringSeriesBarberCancellation,
  sendPontiunRecurringSeriesBarberConfirmation,
  sendPontiunRecurringSeriesClientCancellation,
  sendPontiunRecurringSeriesClientConfirmation,
} from "./kani-pontiun";
import { resolveBarberContact } from "./kani-barber-contacts";
import { formatStoredPhone } from "./kani-phone";

export interface GroupedSeriesAppointmentItem {
  id: string;
  bookingDate: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime?: string; // HH:MM
  serviceName: string;
  barberName: string;
  servicePriceArs?: number | null;
}

export interface GroupedSeriesEmailPayload {
  clientName: string;
  recipientEmail: string;
  barberName: string;
  serviceName: string;
  frequencyLabel: string;
  appointments: GroupedSeriesAppointmentItem[];
  membershipPlanName?: string | null;
  appUrl?: string;
}

export interface ReminderEmailPayload {
  appointmentId: string;
  clientName: string;
  recipientEmail: string;
  barberName: string;
  serviceName: string;
  bookingDate: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime?: string; // HH:MM
  appUrl?: string;
}

const WEEKDAY_NAMES_ES = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
];

function escapeHtml(value: string): string {
  return (value || "").replace(
    /[&<>'"]/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&#39;",
        '"': "&quot;",
      })[ch] ?? ch,
  );
}

function maskEmail(email?: string | null): string {
  if (!email || !email.includes("@")) return "anonymized";
  const [local, domain] = email.split("@");
  const visible = local.length > 2 ? local.slice(0, 2) + "***" : "***";
  return `${visible}@${domain}`;
}

export function formatFriendlyDateEs(ymd: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd || "").trim());
  if (!match) return ymd;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const weekday = WEEKDAY_NAMES_ES[dt.getUTCDay()] || "";
  return `${weekday} ${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
}

/**
 * Construye el correo agrupado de confirmación de turnos recurrentes (FASE 10):
 * Asunto oficial: «[KANI] Tus próximos turnos»
 * Incluye la lista de fechas y horarios generados y el link individual de cancelación para cada ocurrencia.
 */
function sanitizeEmailAppUrl(rawUrl?: string): string {
  const fallback = "https://www.kanibarber.com";
  if (!rawUrl || typeof rawUrl !== "string") return fallback;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isTrusted =
      host === "kanibarber.com" ||
      host === "www.kanibarber.com" ||
      host.endsWith(".kanibarber.workers.dev");
    if (parsed.protocol !== "https:" || !isTrusted) return fallback;
    return parsed.origin;
  } catch {
    return fallback;
  }
}

export function buildRecurringSeriesGroupedEmail(payload: GroupedSeriesEmailPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = "[KANI] Tus próximos turnos";
  const safeAppUrl = sanitizeEmailAppUrl(payload.appUrl);
  const logoUrl = escapeHtml(confirmationEmailLogo(safeAppUrl));
  const safeClient = escapeHtml(payload.clientName || "Cliente");
  const safeBarber = escapeHtml(payload.barberName || "Kani Barber Studio");
  const safeService = escapeHtml(formatServiceNameForEmail(payload.serviceName || "Corte"));
  const safeFreq = escapeHtml(payload.frequencyLabel || "Recurrente");
  const safeMembership = payload.membershipPlanName ? escapeHtml(payload.membershipPlanName) : null;

  const sortedAppointments = [...payload.appointments].sort((a, b) =>
    `${a.bookingDate}T${a.startTime}`.localeCompare(`${b.bookingDate}T${b.startTime}`),
  );

  const rowsHtml = sortedAppointments
    .map((apt) => {
      const cancelUrl = escapeHtml(buildCancellationUrl(apt.id, safeAppUrl));
      const dateStr = escapeHtml(formatFriendlyDateEs(apt.bookingDate));
      const timeStr = escapeHtml((apt.startTime || "").slice(0, 5));
      return `
        <tr>
          <td style="padding: 12px 14px; border-bottom: 1px solid #2A2A2A; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #F5F5F5;">
            <strong>${dateStr}</strong> — ${timeStr} hs
          </td>
          <td align="right" style="padding: 12px 14px; border-bottom: 1px solid #2A2A2A; font-family: 'Inter', Arial, sans-serif; font-size: 13px;">
            <a href="${cancelUrl}" target="_blank" rel="noopener noreferrer" style="color: #E07A7A; text-decoration: underline; font-weight: 600;">
              Cancelar este turno
            </a>
          </td>
        </tr>`;
    })
    .join("");

  const rowsText = sortedAppointments
    .map((apt) => {
      const cancelUrl = buildCancellationUrl(apt.id, safeAppUrl);
      const dateStr = formatFriendlyDateEs(apt.bookingDate);
      const timeStr = (apt.startTime || "").slice(0, 5);
      return `• ${dateStr} — ${timeStr} hs\n  Cancelar este turno: ${cancelUrl}`;
    })
    .join("\n\n");

  const membershipHtml = safeMembership
    ? `<p style="margin: 12px 0 0; font-size: 13px; color: #C8A96B;"><strong>Cobertura:</strong> ${safeMembership}</p>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0D0D0D; color: #F5F5F5; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #0D0D0D; padding: 24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; background-color: #161616; border: 1px solid #2A2A2A; border-radius: 16px; overflow: hidden;">
          <tr>
            <td align="center" style="padding: 28px 24px 16px;">
              <img src="${logoUrl}" alt="Kani Barber Studio" width="84" style="display: block; width: 84px; height: auto; margin: 0 auto 16px;" />
              <span style="display: inline-block; padding: 5px 12px; border-radius: 999px; background-color: rgba(200, 169, 107, 0.16); color: #C8A96B; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;">
                Turnos programados
              </span>
              <h1 style="margin: 14px 0 8px; font-size: 24px; line-height: 1.25; color: #FFFFFF;">
                Tus próximos turnos en KANI Barber Studio
              </h1>
              <p style="margin: 0; font-size: 14px; line-height: 1.55; color: #B8B8B8;">
                Hola ${safeClient}, agendamos tu serie de turnos con <strong>${safeBarber}</strong> (${safeService} · ${safeFreq}).
              </p>
              ${membershipHtml}
            </td>
          </tr>
          <tr>
            <td style="padding: 16px 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #1E1E1E; border: 1px solid #2E2E2E; border-radius: 12px; overflow: hidden;">
                <thead>
                  <tr style="background-color: #242424;">
                    <th align="left" style="padding: 10px 14px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #A0A0A0;">Fecha y hora</th>
                    <th align="right" style="padding: 10px 14px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #A0A0A0;">Gestión individual</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHtml}
                </tbody>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding: 8px 24px 20px;">
              <div style="padding: 14px 16px; border-radius: 10px; background-color: rgba(200, 169, 107, 0.08); border-left: 3px solid #C8A96B; font-size: 13px; line-height: 1.5; color: #D4D4D4;">
                Se establece una tolerancia de 10 minutos a partir del horario reservado. Transcurrido ese plazo, el turno podrá ser cancelado para respetar la atención de los siguientes clientes.<br /><br />
                Recordá avisar con al menos <strong>2 horas de anticipación</strong> si no podés asistir. Cancelaciones con 2 hs o menos o inasistencias generan saldo pendiente por el total del servicio (descontando la seña), abonable por transferencia o en tu próxima visita.
              </div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 8px 24px 28px; font-size: 12px; color: #8C8C8C;">
              <p style="margin: 0 0 6px; color: #F5F5F5; font-weight: 600;">Kani Barber Studio</p>
              <p style="margin: 0 0 10px;">${KANI_STUDIO_FULL_ADDRESS}</p>
              <a href="${KANI_MAPS_URL}" style="color: #C8A96B; text-decoration: underline; margin-right: 12px;">Cómo llegar</a>
              <a href="${KANI_PUBLIC_WHATSAPP_URL}" style="color: #C8A96B; text-decoration: underline;">Contactar por WhatsApp</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `${subject}

Hola ${payload.clientName || "Cliente"}, agendamos tus próximos turnos en KANI Barber Studio:

Servicio: ${formatServiceNameForEmail(payload.serviceName || "Corte")}
Barbero: ${payload.barberName}
Frecuencia: ${payload.frequencyLabel}${payload.membershipPlanName ? `\nCobertura: ${payload.membershipPlanName}` : ""}

PRÓXIMAS FECHAS:
${rowsText}

IMPORTANTE:
Se establece una tolerancia de 10 minutos a partir del horario reservado. Transcurrido ese plazo, el turno podrá ser cancelado para respetar la atención de los siguientes clientes.
Recordá avisar con al menos 2 horas de anticipación si no podés asistir. Cancelaciones con 2 hs o menos o inasistencias generan saldo pendiente por el total del servicio (descontando la seña), abonable por transferencia o en tu próxima visita.

Dirección: ${KANI_STUDIO_FULL_ADDRESS}
Ubicación: ${KANI_MAPS_URL}
WhatsApp: ${KANI_PUBLIC_WHATSAPP_URL}`;

  return { subject, html, text };
}

/**
 * Construye el correo de recordatorio automático enviado el día anterior al turno (FASE 10).
 */
export function buildAppointmentReminderEmail(payload: ReminderEmailPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const isToday = payload.bookingDate === businessDateToday();
  const whenLabel = isToday ? "hoy" : "mañana";
  const subject = `[KANI] Recordatorio de tu turno de ${whenLabel}`;
  const safeAppUrl = sanitizeEmailAppUrl(payload.appUrl);
  const logoUrl = escapeHtml(confirmationEmailLogo(safeAppUrl));
  const cancelUrl = escapeHtml(buildCancellationUrl(payload.appointmentId, safeAppUrl));
  const safeClient = escapeHtml(payload.clientName || "Cliente");
  const safeBarber = escapeHtml(payload.barberName || "Kani Barber Studio");
  const safeService = escapeHtml(formatServiceNameForEmail(payload.serviceName || "Corte"));
  const safeDate = escapeHtml(formatFriendlyDateEs(payload.bookingDate));
  const safeTime = escapeHtml((payload.startTime || "").slice(0, 5));

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0D0D0D; color: #F5F5F5; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #0D0D0D; padding: 24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; background-color: #161616; border: 1px solid #2A2A2A; border-radius: 16px; overflow: hidden;">
          <tr>
            <td align="center" style="padding: 28px 24px 16px;">
              <img src="${logoUrl}" alt="Kani Barber Studio" width="84" style="display: block; width: 84px; height: auto; margin: 0 auto 16px;" />
              <span style="display: inline-block; padding: 5px 12px; border-radius: 999px; background-color: rgba(200, 169, 107, 0.16); color: #C8A96B; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;">
                Recordatorio de turno
              </span>
              <h1 style="margin: 14px 0 8px; font-size: 24px; line-height: 1.25; color: #FFFFFF;">
                ¡Te esperamos ${whenLabel} en KANI!
              </h1>
              <p style="margin: 0; font-size: 14px; line-height: 1.55; color: #B8B8B8;">
                Hola ${safeClient}, te recordamos los datos de tu turno reservado para ${whenLabel}:
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding: 16px 24px;">
              <div style="background-color: #1E1E1E; border: 1px solid #2E2E2E; border-radius: 12px; padding: 18px;">
                <p style="margin: 0 0 8px; font-size: 15px; color: #FFFFFF;"><strong>Fecha:</strong> ${safeDate}</p>
                <p style="margin: 0 0 8px; font-size: 15px; color: #FFFFFF;"><strong>Hora:</strong> ${safeTime} hs</p>
                <p style="margin: 0 0 8px; font-size: 15px; color: #FFFFFF;"><strong>Servicio:</strong> ${safeService}</p>
                <p style="margin: 0; font-size: 15px; color: #FFFFFF;"><strong>Barbero:</strong> ${safeBarber}</p>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding: 4px 24px 20px;">
              <div style="padding: 14px 16px; border-radius: 10px; background-color: rgba(200, 169, 107, 0.08); border-left: 3px solid #C8A96B; font-size: 13px; line-height: 1.5; color: #D4D4D4;">
                Se establece una tolerancia de 10 minutos a partir del horario reservado. Transcurrido ese plazo, el turno podrá ser cancelado para respetar la atención de los siguientes clientes.<br /><br />
                Recordá avisar con al menos <strong>2 horas de anticipación</strong> si no podés asistir. Cancelaciones con 2 hs o menos o inasistencias generan saldo pendiente por el total del servicio (descontando la seña), abonable por transferencia o en tu próxima visita.
              </div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 0 24px 24px;">
              <a href="${cancelUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 11px 18px; border-radius: 8px; border: 1px solid #6E3434; color: #F29B9B; text-decoration: none; font-size: 13px; font-weight: 600;">
                ¿No podés asistir? Cancelar turno
              </a>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 8px 24px 28px; font-size: 12px; color: #8C8C8C;">
              <p style="margin: 0 0 6px; color: #F5F5F5; font-weight: 600;">Kani Barber Studio</p>
              <p style="margin: 0;">${KANI_STUDIO_FULL_ADDRESS}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `${subject}

Hola ${payload.clientName || "Cliente"}, te recordamos los datos de tu turno de ${whenLabel} en KANI Barber Studio:

Fecha: ${formatFriendlyDateEs(payload.bookingDate)}
Hora: ${(payload.startTime || "").slice(0, 5)} hs
Servicio: ${formatServiceNameForEmail(payload.serviceName || "Corte")}
Barbero: ${payload.barberName}

Se establece una tolerancia de 10 minutos a partir del horario reservado. Transcurrido ese plazo, el turno podrá ser cancelado para respetar la atención de los siguientes clientes.
Recordá avisar con al menos 2 horas de anticipación si no podés asistir. Cancelaciones con 2 hs o menos o inasistencias generan saldo pendiente por el total del servicio (descontando la seña), abonable por transferencia o en tu próxima visita.

Cancelar turno: ${cancelUrl}
Dirección: ${KANI_STUDIO_FULL_ADDRESS}`;

  return { subject, html, text };
}

export async function sendRecurringSeriesGroupedEmailOnServer(
  payload: GroupedSeriesEmailPayload & { ruleId?: string },
): Promise<{ sent: boolean; messageId?: string; skippedReason?: string }> {
  if (!payload.recipientEmail || !payload.recipientEmail.includes("@")) {
    return { sent: false, skippedReason: "NO_RECIPIENT_EMAIL" };
  }
  if (!payload.appointments || payload.appointments.length === 0) {
    return { sent: false, skippedReason: "NO_APPOINTMENTS_TO_NOTIFY" };
  }

  const apiKey = getRuntimeEnv("RESEND_API_KEY")?.trim();
  const rawFrom = getRuntimeEnv("RESEND_FROM_EMAIL")?.trim();
  const fromEmail = (rawFrom && !rawFrom.includes("noresponder"))
    ? rawFrom
    : "Kani Barber <turnos@kanibarber.com>";
  if (!apiKey || !fromEmail) {
    return { sent: false, skippedReason: "RESEND_NOT_CONFIGURED" };
  }

  let db: any = null;
  const ids = payload.appointments.map((a) => a.id);
  const leaseCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const claimTimestamp = new Date().toISOString();

  // Reclamo atómico previo al envío con lease de 10 min para impedir duplicados concurrentes y evitar bloqueos permanentes
  try {
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    db = await createPaymentSupabaseClient();
    const { data: claimedRows, error: claimErr } = await db
      .from("appointments")
      .update({ grouped_notification_claim_at: claimTimestamp })
      .in("id", ids)
      .is("grouped_notification_sent_at", null)
      .or(`grouped_notification_claim_at.is.null,grouped_notification_claim_at.lt.${leaseCutoff}`)
      .select("id");

    if (!claimErr && Array.isArray(claimedRows) && claimedRows.length === 0) {
      return { sent: false, skippedReason: "ALREADY_NOTIFIED_OR_CLAIMED" };
    }
  } catch {
    // Si estamos en entorno de test sin DB real, continuamos hacia Resend
  }

  const email = buildRecurringSeriesGroupedEmail(payload);
  const subject = notificationSubject(
    email.subject,
    getRuntimeEnv("KANI_ENVIRONMENT"),
    getRuntimeEnv("SUPABASE_URL") ?? getRuntimeEnv("VITE_SUPABASE_URL"),
  );

  const idempotencyKey = `recurring-series-${payload.ruleId || "manual"}-${payload.appointments[0]!.id}-${payload.appointments.length}`;

  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [payload.recipientEmail.trim()],
        subject,
        html: email.html,
        text: email.text,
      }),
    });
  } catch (err) {
    if (db) {
      await db
        .from("appointments")
        .update({ grouped_notification_claim_at: null })
        .in("id", ids)
        .eq("grouped_notification_claim_at", claimTimestamp)
        .catch(() => null);
    }
    console.warn(`[KANI grouped email] Error al despachar a ${maskEmail(payload.recipientEmail)}:`, err instanceof Error ? err.message : "NETWORK_ERROR");
    return { sent: false, skippedReason: err instanceof Error ? err.message : "NETWORK_ERROR" };
  }

  const result = (await response.json().catch(() => null)) as { id?: string; message?: string } | null;
  if (!response.ok || !result?.id) {
    if (db) {
      await db
        .from("appointments")
        .update({ grouped_notification_claim_at: null })
        .in("id", ids)
        .eq("grouped_notification_claim_at", claimTimestamp)
        .catch(() => null);
    }
    console.warn(`[KANI grouped email] Error HTTP (${response.status}) de Resend para ${maskEmail(payload.recipientEmail)}`);
    return { sent: false, skippedReason: result?.message || `HTTP_${response.status}` };
  }

  if (db) {
    await db
      .from("appointments")
      .update({
        grouped_notification_sent_at: new Date().toISOString(),
        grouped_notification_claim_at: null,
      })
      .in("id", ids)
      .catch(() => null);
  }

  return { sent: true, messageId: result.id };
}

export const sendRecurringSeriesGroupedEmailServerFn = createServerFn({ method: "POST" })
  .validator((data: GroupedSeriesEmailPayload & { ruleId?: string; token?: string }) => data)
  .handler(async ({ data }) => {
    const staff = await authenticateRecurringStaffRequest(data.token);
    const { isStaffOperator } = await import("./kani-permissions");
    if (!isStaffOperator(staff.profile.role)) {
      throw new Error("FORBIDDEN");
    }
    return sendRecurringSeriesGroupedEmailOnServer({
      ...data,
      appUrl: sanitizeEmailAppUrl(data.appUrl),
    });
  });

export interface RecurringSeriesCreatedNotificationPayload {
  ruleId: string;
  barberId: string;
  barberName: string;
  barberPhone?: string | null;
  clientName: string;
  clientPhone?: string | null;
  clientEmail?: string | null;
  serviceName: string;
  frequencyType: "WEEKLY" | "BIWEEKLY";
  startDate: string;
  startTime: string;
  appointments: GroupedSeriesAppointmentItem[];
  appUrl?: string;
  token?: string;
}

export async function sendRecurringSeriesCreatedNotificationsOnServer(
  payload: RecurringSeriesCreatedNotificationPayload,
): Promise<{
  clientWhatsappSent: boolean;
  barberWhatsappSent: boolean;
  emailSent: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  if (!payload.appointments || payload.appointments.length === 0) {
    return { clientWhatsappSent: false, barberWhatsappSent: false, emailSent: false, warnings };
  }

  const sorted = [...payload.appointments].sort((a, b) =>
    `${a.bookingDate}T${a.startTime}`.localeCompare(`${b.bookingDate}T${b.startTime}`),
  );
  const bookedDates = sorted.map((a) => a.bookingDate);
  const lastAppointmentDate = bookedDates[bookedDates.length - 1] || payload.startDate;
  const frequencyLabel = formatPontiunRecurringFrequencySchedule(
    payload.frequencyType,
    payload.startDate,
    payload.startTime,
  );

  let db: any = null;
  try {
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    db = await createPaymentSupabaseClient();
  } catch {
    db = null;
  }

  let dbBarberPhone: string | null = payload.barberPhone ?? null;
  let dbBarberEmail: string | null = null;
  if (db && payload.barberId) {
    try {
      const { data: barberRow } = await db
        .from("barbers")
        .select("phone, email")
        .eq("id", payload.barberId)
        .maybeSingle();
      if (!dbBarberPhone && barberRow?.phone) {
        dbBarberPhone = barberRow.phone;
      }
      if (barberRow?.email) {
        dbBarberEmail = barberRow.email;
      }
    } catch {
      // Non-fatal fallback
    }
  }
  const resolvedBarberContact = resolveBarberContact({
    barberId: payload.barberId,
    barberName: payload.barberName,
    dbWhatsapp: dbBarberPhone,
    dbEmail: dbBarberEmail,
  });
  const barberPhone = resolvedBarberContact.whatsapp ?? dbBarberPhone ?? null;

  let clientWhatsappSent = false;
  let clientWhatsappStatus = "SKIPPED";
  let clientWhatsappError: string | null = null;
  let clientWhatsappMessageId: string | null = null;

  if (payload.clientPhone?.trim()) {
    try {
      const clientWa = await sendPontiunRecurringSeriesClientConfirmation({
        ruleId: payload.ruleId,
        clientName: payload.clientName,
        clientPhone: payload.clientPhone,
        frequencyType: payload.frequencyType,
        startDate: payload.startDate,
        startTime: payload.startTime,
        lastAppointmentDate,
        barberName: payload.barberName,
        serviceName: payload.serviceName,
        bookedDates,
      });
      clientWhatsappSent = clientWa.success;
      clientWhatsappMessageId = clientWa.messageId ?? null;
      if (clientWa.success) {
        clientWhatsappStatus = "SENT";
      } else {
        const reason = clientWa.templatePendingOrUnapproved
          ? "TEMPLATE_NOT_APPROVED (cliente)"
          : clientWa.error || "CLIENT_WA_FAILED";
        clientWhatsappStatus = clientWa.skipped ? "SKIPPED" : "FAILED";
        clientWhatsappError = reason;
        console.warn(`[KANI recurring notify] WhatsApp cliente omitido (${reason})`);
        warnings.push(reason);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CLIENT_WA_ERROR";
      clientWhatsappStatus = "FAILED";
      clientWhatsappError = msg;
      console.warn(`[KANI recurring notify] Error WhatsApp cliente:`, msg);
      warnings.push(msg);
    }
  } else {
    clientWhatsappError = "Cliente sin teléfono registrado";
  }

  let barberWhatsappSent = false;
  let barberWhatsappStatus = "SKIPPED";
  let barberWhatsappError: string | null = null;
  let barberWhatsappMessageId: string | null = null;

  if (barberPhone?.trim()) {
    try {
      let barberWa = await sendPontiunRecurringSeriesBarberConfirmation({
        ruleId: payload.ruleId,
        barberName: payload.barberName,
        barberPhone,
        clientName: payload.clientName,
        clientPhone: payload.clientPhone,
        frequencyType: payload.frequencyType,
        startDate: payload.startDate,
        startTime: payload.startTime,
        lastAppointmentDate,
        serviceName: payload.serviceName,
        bookedDates,
      });
      // Si kani_barbero_turno_fijo_creado no está aprobada/creada aún en Meta/Pontiun,
      // usar kani_barbero_turno_confirmado como fallback para no dejar al barbero sin aviso.
      if (!barberWa.success && barberWa.templatePendingOrUnapproved && sorted[0]) {
        const firstApt = sorted[0];
        barberWa = await sendPontiunBarberAppointmentConfirmation({
          appointmentId: firstApt.id,
          barberName: payload.barberName,
          barberPhone,
          clientName: payload.clientName,
          clientPhone: payload.clientPhone,
          bookingDate: firstApt.bookingDate,
          startTime: firstApt.startTime,
          serviceName: payload.serviceName,
          idempotencySuffix: `recurring-${payload.ruleId}`,
        });
      }
      barberWhatsappSent = barberWa.success;
      barberWhatsappMessageId = barberWa.messageId ?? null;
      if (barberWa.success) {
        barberWhatsappStatus = "SENT";
      } else {
        const reason = barberWa.templatePendingOrUnapproved
          ? "TEMPLATE_NOT_APPROVED (barbero)"
          : barberWa.error || "BARBER_WA_FAILED";
        barberWhatsappStatus = barberWa.skipped ? "SKIPPED" : "FAILED";
        barberWhatsappError = reason;
        console.warn(`[KANI recurring notify] WhatsApp barbero omitido (${reason})`);
        warnings.push(reason);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "BARBER_WA_ERROR";
      barberWhatsappStatus = "FAILED";
      barberWhatsappError = msg;
      console.warn(`[KANI recurring notify] Error WhatsApp barbero:`, msg);
      warnings.push(msg);
    }
  } else {
    barberWhatsappError = "Barbero sin teléfono configurado";
    warnings.push("Barbero sin teléfono configurado");
  }

  let emailSent = false;
  let clientEmailStatus = "SKIPPED";
  let clientEmailError: string | null = null;
  let clientEmailMessageId: string | null = null;

  const cleanEmail = payload.clientEmail?.trim() || "";
  if (
    cleanEmail &&
    cleanEmail.includes("@") &&
    !cleanEmail.includes("@cliente.kanibarber.internal")
  ) {
    const emailRes = await sendRecurringSeriesGroupedEmailOnServer({
      ruleId: payload.ruleId,
      clientName: payload.clientName,
      recipientEmail: cleanEmail,
      barberName: payload.barberName,
      serviceName: payload.serviceName,
      frequencyLabel,
      appointments: sorted,
      appUrl: payload.appUrl,
    });
    emailSent = emailRes.sent;
    clientEmailMessageId = emailRes.messageId ?? null;
    if (emailRes.sent) {
      clientEmailStatus = "SENT";
    } else {
      clientEmailStatus = "FAILED";
      clientEmailError = emailRes.skippedReason || "EMAIL_SEND_FAILED";
      if (emailRes.skippedReason) {
        warnings.push(emailRes.skippedReason);
      }
    }
  } else {
    clientEmailError = "Cliente sin correo registrado";
  }

  if (db) {
    for (const apt of sorted) {
      await recordRecurringChannelDispatches(db, {
        appointmentId: apt.id,
        clientPhone: payload.clientPhone ?? null,
        clientWhatsappStatus,
        clientWhatsappMessageId,
        clientWhatsappError,
        barberPhone,
        barberWhatsappStatus,
        barberWhatsappMessageId,
        barberWhatsappError,
        clientEmail: cleanEmail || null,
        clientEmailStatus,
        clientEmailMessageId,
        clientEmailError,
      });
    }
  }

  return { clientWhatsappSent, barberWhatsappSent, emailSent, warnings };
}

async function recordRecurringChannelDispatches(
  db: any,
  params: {
    appointmentId: string;
    clientPhone: string | null;
    clientWhatsappStatus: string;
    clientWhatsappMessageId: string | null;
    clientWhatsappError: string | null;
    barberPhone: string | null;
    barberWhatsappStatus: string;
    barberWhatsappMessageId: string | null;
    barberWhatsappError: string | null;
    clientEmail: string | null;
    clientEmailStatus: string;
    clientEmailMessageId: string | null;
    clientEmailError: string | null;
    barberEmail?: string | null;
    barberEmailStatus?: string;
    barberEmailMessageId?: string | null;
    barberEmailError?: string | null;
  },
) {
  const entries: Array<{
    recipientRole: "CLIENT" | "BARBER";
    channel: "WHATSAPP" | "EMAIL";
    provider: "PONTIUN" | "RESEND";
    recipient: string | null;
    status: string;
    providerMessageId: string | null;
    errorDescription: string | null;
  }> = [
    {
      recipientRole: "CLIENT",
      channel: "WHATSAPP",
      provider: "PONTIUN",
      recipient: params.clientPhone,
      status: params.clientWhatsappStatus,
      providerMessageId: params.clientWhatsappMessageId,
      errorDescription: params.clientWhatsappError,
    },
    {
      recipientRole: "BARBER",
      channel: "WHATSAPP",
      provider: "PONTIUN",
      recipient: params.barberPhone,
      status: params.barberWhatsappStatus,
      providerMessageId: params.barberWhatsappMessageId,
      errorDescription: params.barberWhatsappError,
    },
    {
      recipientRole: "CLIENT",
      channel: "EMAIL",
      provider: "RESEND",
      recipient: params.clientEmail,
      status: params.clientEmailStatus,
      providerMessageId: params.clientEmailMessageId,
      errorDescription: params.clientEmailError,
    },
  ];

  if (params.barberEmailStatus) {
    entries.push({
      recipientRole: "BARBER",
      channel: "EMAIL",
      provider: "RESEND",
      recipient: params.barberEmail ?? null,
      status: params.barberEmailStatus,
      providerMessageId: params.barberEmailMessageId ?? null,
      errorDescription: params.barberEmailError ?? null,
    });
  }

  for (const entry of entries) {
    try {
      await db.rpc("record_channel_dispatch_status", {
        p_appointment_id: params.appointmentId,
        p_notification_event_id: null,
        p_channel: entry.channel,
        p_provider: entry.provider,
        p_recipient: entry.recipient,
        p_provider_message_id: entry.providerMessageId,
        p_status: entry.status,
        p_error_code: entry.status === "FAILED" ? "RECURRING_NOTIFY_FAILED" : null,
        p_error_description: entry.errorDescription,
        p_increment_attempt: entry.status === "SENT" || entry.status === "FAILED",
        p_recipient_role: entry.recipientRole,
      });
    } catch {
      // Non-fatal dispatch status logging
    }
  }
}

async function authenticateRecurringStaffRequest(token?: string) {
  const { authenticateStaffRequest } = await import("./kani-staff-request.server");
  let incomingReq: Request | null = null;
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    incomingReq = getRequest();
  } catch {
    incomingReq = null;
  }
  const authRequest = token
    ? new Request("https://kani.internal/staff-rpc", {
        headers: { authorization: `Bearer ${token}` },
      })
    : incomingReq ?? new Request("https://kani.internal/staff-rpc");
  const staff = await authenticateStaffRequest(authRequest);
  if (!staff.ok) {
    throw new Error(staff.error);
  }
  return staff;
}

export const sendRecurringSeriesCreatedNotificationsServerFn = createServerFn({ method: "POST" })
  .validator((data: RecurringSeriesCreatedNotificationPayload) => data)
  .handler(async ({ data }) => {
    const staff = await authenticateRecurringStaffRequest(data.token);
    const { isStaffOperator } = await import("./kani-permissions");
    if (!isStaffOperator(staff.profile.role) && staff.profile.barber_id !== data.barberId) {
      throw new Error("FORBIDDEN");
    }
    return sendRecurringSeriesCreatedNotificationsOnServer(data);
  });

export interface RecurringSeriesCancelledNotificationPayload {
  ruleId?: string | null;
  appointmentIds: string[];
  token?: string;
}

export async function sendRecurringSeriesCancelledNotificationsOnServer(
  payload: RecurringSeriesCancelledNotificationPayload,
  scopedBarberId?: string | null,
): Promise<{
  clientWhatsappSent: boolean;
  barberWhatsappSent: boolean;
  emailSent: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const ids = Array.from(new Set((payload.appointmentIds ?? []).filter(Boolean)));
  if (ids.length === 0) {
    return { clientWhatsappSent: false, barberWhatsappSent: false, emailSent: false, warnings };
  }

  const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
  const db = await createPaymentSupabaseClient();
  let query = (db as any)
    .from("appointments")
    .select(
      "id, booking_date, start_time, end_time, custom_service_name, booking_client_name, client_id, barber_id, service_id",
    )
    .in("id", ids);
  if (scopedBarberId) {
    query = query.eq("barber_id", scopedBarberId);
  }
  const { data: apts, error: aptsError } = await query;

  if (aptsError || !Array.isArray(apts) || apts.length === 0) {
    if (scopedBarberId) {
      throw new Error("FORBIDDEN");
    }
    return { clientWhatsappSent: false, barberWhatsappSent: false, emailSent: false, warnings };
  }
  if (scopedBarberId && apts.some((a: any) => a.barber_id !== scopedBarberId)) {
    throw new Error("FORBIDDEN");
  }

  const sorted = [...apts].sort((a, b) =>
    `${a.booking_date}T${a.start_time}`.localeCompare(`${b.booking_date}T${b.start_time}`),
  );
  const first = sorted[0];

  const [{ data: client }, { data: barber }, { data: service }] = await Promise.all([
    db.from("clients").select("name, email, phone").eq("id", first.client_id).maybeSingle(),
    db.from("barbers").select("name, email, phone").eq("id", first.barber_id).maybeSingle(),
    first.service_id
      ? db.from("services").select("name").eq("id", first.service_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const clientName = first.booking_client_name?.trim() || client?.name?.trim() || "Cliente";
  const clientPhone = client?.phone?.trim() || null;
  const rawEmail = client?.email?.trim() || null;
  const clientEmail =
    rawEmail && rawEmail.includes("@") && !rawEmail.includes("@cliente.kanibarber.internal")
      ? rawEmail
      : null;

  const barberName = barber?.name?.trim() || "Kani Barber Studio";
  const resolvedBarber = resolveBarberContact({
    barberId: first.barber_id,
    barberName,
    dbWhatsapp: barber?.phone ?? null,
    dbEmail: barber?.email ?? null,
  });
  const barberPhone = resolvedBarber.whatsapp ?? null;
  const barberEmail = resolvedBarber.email ?? null;
  const serviceName = first.custom_service_name?.trim() || service?.name?.trim() || "Servicio";
  const firstStartTime = String(first.start_time || "").slice(0, 5);
  const cancelSuffix = `series-cancel-${payload.ruleId || first.id}`;

  const bookedDates = sorted.map((a) => String(a.booking_date));
  const cancelRuleId = payload.ruleId || first.id;

  let clientWhatsappSent = false;
  let clientWhatsappStatus = "SKIPPED";
  let clientWhatsappMessageId: string | null = null;
  let clientWhatsappError: string | null = null;

  if (clientPhone) {
    try {
      let waRes = await sendPontiunRecurringSeriesClientCancellation({
        ruleId: cancelRuleId,
        clientName,
        clientPhone,
        barberName,
        serviceName,
        startTime: firstStartTime,
        bookedDates,
        idempotencySuffix: cancelSuffix,
      });
      if (!waRes.success && waRes.templatePendingOrUnapproved) {
        waRes = await sendPontiunClientAppointmentCancellation({
          appointmentId: first.id,
          clientName,
          clientPhone,
          barberName,
          bookingDate: first.booking_date,
          startTime: firstStartTime,
          idempotencySuffix: cancelSuffix,
        });
      }
      clientWhatsappSent = waRes.success;
      clientWhatsappMessageId = waRes.messageId ?? null;
      if (waRes.success) {
        clientWhatsappStatus = "SENT";
      } else {
        clientWhatsappStatus = waRes.skipped ? "SKIPPED" : "FAILED";
        clientWhatsappError = waRes.error || "CLIENT_WA_CANCEL_FAILED";
        warnings.push(clientWhatsappError);
      }
    } catch (err) {
      clientWhatsappStatus = "FAILED";
      clientWhatsappError = err instanceof Error ? err.message : "CLIENT_WA_CANCEL_ERROR";
      warnings.push(clientWhatsappError);
    }
  } else {
    clientWhatsappError = "Cliente sin teléfono registrado";
  }

  let barberWhatsappSent = false;
  let barberWhatsappStatus = "SKIPPED";
  let barberWhatsappMessageId: string | null = null;
  let barberWhatsappError: string | null = null;

  if (barberPhone) {
    try {
      let waRes = await sendPontiunRecurringSeriesBarberCancellation({
        ruleId: cancelRuleId,
        barberName,
        barberPhone,
        clientName,
        clientPhone: clientPhone ? formatStoredPhone(clientPhone) : null,
        serviceName,
        startTime: firstStartTime,
        bookedDates,
        idempotencySuffix: cancelSuffix,
      });
      if (!waRes.success && waRes.templatePendingOrUnapproved) {
        waRes = await sendPontiunBarberAppointmentCancellation({
          appointmentId: first.id,
          barberName,
          barberPhone,
          clientName,
          clientPhone,
          bookingDate: first.booking_date,
          startTime: firstStartTime,
          serviceName,
          idempotencySuffix: cancelSuffix,
        });
      }
      barberWhatsappSent = waRes.success;
      barberWhatsappMessageId = waRes.messageId ?? null;
      if (waRes.success) {
        barberWhatsappStatus = "SENT";
      } else {
        barberWhatsappStatus = waRes.skipped ? "SKIPPED" : "FAILED";
        barberWhatsappError = waRes.error || "BARBER_WA_CANCEL_FAILED";
        warnings.push(barberWhatsappError);
      }
    } catch (err) {
      barberWhatsappStatus = "FAILED";
      barberWhatsappError = err instanceof Error ? err.message : "BARBER_WA_CANCEL_ERROR";
      warnings.push(barberWhatsappError);
    }
  } else {
    barberWhatsappError = "Barbero sin teléfono configurado";
  }

  const apiKey = getRuntimeEnv("RESEND_API_KEY")?.trim();
  const rawFrom = getRuntimeEnv("RESEND_FROM_EMAIL")?.trim();
  const fromEmail =
    rawFrom && !rawFrom.includes("noresponder") ? rawFrom : "Kani Barber <turnos@kanibarber.com>";

  const datesListHtml = sorted
    .map(
      (a) =>
        `<li style="padding:4px 0;color:#D6D3CE;">${escapeHtml(formatFriendlyDateEs(a.booking_date))} — ${escapeHtml(String(a.start_time || "").slice(0, 5))} hs</li>`,
    )
    .join("");
  const datesListText = sorted
    .map((a) => `- ${formatFriendlyDateEs(a.booking_date)} a las ${String(a.start_time || "").slice(0, 5)} hs`)
    .join("\n");

  let emailSent = false;
  let clientEmailStatus = "SKIPPED";
  let clientEmailMessageId: string | null = null;
  let clientEmailError: string | null = null;

  if (clientEmail && apiKey && fromEmail) {
    try {
      const subject = notificationSubject(
        "[KANI] Turno fijo cancelado",
        getRuntimeEnv("KANI_ENVIRONMENT"),
        getRuntimeEnv("SUPABASE_URL") ?? getRuntimeEnv("VITE_SUPABASE_URL"),
      );
      const html = `<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#0F0F10;color:#F5F3EE;font-family:Arial,sans-serif;"><div style="max-width:560px;margin:0 auto;background:#161618;border:1px solid #2A2927;border-radius:14px;padding:24px;"><h2 style="margin:0 0 12px;color:#F5F3EE;">Tu serie de turnos fijos fue cancelada</h2><p style="margin:0 0 12px;color:#D6D3CE;">Hola <strong>${escapeHtml(clientName)}</strong>, se cancelaron los siguientes turnos con <strong>${escapeHtml(barberName)}</strong> (${escapeHtml(formatServiceNameForEmail(serviceName))}):</p><ul style="margin:0 0 16px;padding-left:18px;">${datesListHtml}</ul><p style="margin:0;color:#A19D96;font-size:13px;">Si querés volver a reservar, podés hacerlo desde <a href="https://www.kanibarber.com" style="color:#C8A96A;">kanibarber.com</a>.</p></div></body></html>`;
      const text = `Hola ${clientName}, se canceló tu serie de turnos fijos con ${barberName} (${serviceName}). Fechas canceladas:\n${datesListText}`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: fromEmail, to: [clientEmail], subject, html, text }),
      });
      const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (res.ok && json?.id) {
        emailSent = true;
        clientEmailStatus = "SENT";
        clientEmailMessageId = json.id;
      } else {
        clientEmailStatus = "FAILED";
        clientEmailError = json?.message || `HTTP_${res.status}`;
        warnings.push(clientEmailError);
      }
    } catch (err) {
      clientEmailStatus = "FAILED";
      clientEmailError = err instanceof Error ? err.message : "EMAIL_CANCEL_ERROR";
      warnings.push(clientEmailError);
    }
  } else if (!clientEmail) {
    clientEmailError = "Cliente sin correo registrado";
  } else {
    clientEmailError = "Resend no configurado";
  }

  let barberEmailStatus = "SKIPPED";
  let barberEmailMessageId: string | null = null;
  let barberEmailError: string | null = null;

  if (barberEmail && apiKey && fromEmail) {
    try {
      const subject = notificationSubject(
        `[KANI] Serie fija cancelada · ${clientName}`,
        getRuntimeEnv("KANI_ENVIRONMENT"),
        getRuntimeEnv("SUPABASE_URL") ?? getRuntimeEnv("VITE_SUPABASE_URL"),
      );
      const html = `<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#0F0F10;color:#F5F3EE;font-family:Arial,sans-serif;"><div style="max-width:560px;margin:0 auto;background:#161618;border:1px solid #2A2927;border-radius:14px;padding:24px;"><h2 style="margin:0 0 12px;color:#F5F3EE;">Serie fija cancelada</h2><p style="margin:0 0 12px;color:#D6D3CE;">Hola <strong>${escapeHtml(barberName)}</strong>, se canceló la serie de turnos fijos de <strong>${escapeHtml(clientName)}</strong> (${escapeHtml(formatServiceNameForEmail(serviceName))}):</p><ul style="margin:0 0 16px;padding-left:18px;">${datesListHtml}</ul></div></body></html>`;
      const text = `Hola ${barberName}, se canceló la serie de turnos fijos de ${clientName} (${serviceName}):\n${datesListText}`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: fromEmail, to: [barberEmail], subject, html, text }),
      });
      const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (res.ok && json?.id) {
        barberEmailStatus = "SENT";
        barberEmailMessageId = json.id;
      } else {
        barberEmailStatus = "FAILED";
        barberEmailError = json?.message || `HTTP_${res.status}`;
      }
    } catch (err) {
      barberEmailStatus = "FAILED";
      barberEmailError = err instanceof Error ? err.message : "BARBER_EMAIL_CANCEL_ERROR";
    }
  } else {
    barberEmailError = barberEmail ? "Resend no configurado" : "Barbero sin correo configurado";
  }

  for (const apt of sorted) {
    await recordRecurringChannelDispatches(db, {
      appointmentId: apt.id,
      clientPhone,
      clientWhatsappStatus,
      clientWhatsappMessageId,
      clientWhatsappError,
      barberPhone,
      barberWhatsappStatus,
      barberWhatsappMessageId,
      barberWhatsappError,
      clientEmail,
      clientEmailStatus,
      clientEmailMessageId,
      clientEmailError,
      barberEmail,
      barberEmailStatus,
      barberEmailMessageId,
      barberEmailError,
    });
  }

  return { clientWhatsappSent, barberWhatsappSent, emailSent, warnings };
}

export const sendRecurringSeriesCancelledNotificationsServerFn = createServerFn({ method: "POST" })
  .validator((data: RecurringSeriesCancelledNotificationPayload) => data)
  .handler(async ({ data }) => {
    const staff = await authenticateRecurringStaffRequest(data.token);
    const { isStaffOperator } = await import("./kani-permissions");
    const operator = isStaffOperator(staff.profile.role);
    if (!operator && !staff.profile.barber_id) {
      throw new Error("FORBIDDEN");
    }
    return sendRecurringSeriesCancelledNotificationsOnServer(
      data,
      operator ? null : staff.profile.barber_id,
    );
  });

export const APPOINTMENT_REMINDER_LEAD_HOURS = 6;
export const APPOINTMENT_REMINDER_MIN_CREATION_ADVANCE_HOURS = 8;
export const APPOINTMENT_REMINDER_WINDOW_START_MINUTES = 8 * 60 + 30; // 08:30 hs (America/Argentina/Buenos_Aires)
export const APPOINTMENT_REMINDER_WINDOW_END_MINUTES = 21 * 60; // 21:00 hs (America/Argentina/Buenos_Aires)

export type AppointmentReminderEligibilityReason =
  | "ELIGIBLE"
  | "OUTSIDE_QUIET_HOURS"
  | "INVALID_DATE_OR_TIME"
  | "ALREADY_STARTED"
  | "TOO_EARLY"
  | "CREATED_TOO_CLOSE_TO_APPOINTMENT";

export interface AppointmentReminderEligibilityResult {
  eligible: boolean;
  reason: AppointmentReminderEligibilityReason;
  appointmentStartIso?: string;
}

function getBuenosAiresClockMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);

  const rawHour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

/**
 * Evalúa si un turno confirmado debe recibir su recordatorio automático ahora:
 * - Ventana de envío permitida: 08:30 a 21:00 hs (America/Argentina/Buenos_Aires).
 * - Anticipación del disparo: <= 6 horas antes del inicio del turno.
 * - Anti-solapamiento: el turno debe haberse creado al menos 8 horas antes de la cita
 *   (si reservó sobre la hora, ya recibió la confirmación recién).
 */
export function evaluateAppointmentReminderEligibility(params: {
  bookingDate: string;
  startTime: string;
  createdAt?: string | null;
  now?: Date;
}): AppointmentReminderEligibilityResult {
  const now = params.now ?? new Date();
  const localMinutes = getBuenosAiresClockMinutes(now);

  if (
    localMinutes < APPOINTMENT_REMINDER_WINDOW_START_MINUTES ||
    localMinutes > APPOINTMENT_REMINDER_WINDOW_END_MINUTES
  ) {
    return { eligible: false, reason: "OUTSIDE_QUIET_HOURS" };
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((params.bookingDate || "").trim());
  const timeMatch = /^(\d{2}):(\d{2})/.exec((params.startTime || "").trim());
  if (!dateMatch || !timeMatch) {
    return { eligible: false, reason: "INVALID_DATE_OR_TIME" };
  }

  const hhmm = `${timeMatch[1]}:${timeMatch[2]}`;
  const appointmentStartMs = Date.parse(`${dateMatch[0]}T${hhmm}:00-03:00`);
  if (!Number.isFinite(appointmentStartMs)) {
    return { eligible: false, reason: "INVALID_DATE_OR_TIME" };
  }

  const nowMs = now.getTime();
  if (appointmentStartMs <= nowMs) {
    return { eligible: false, reason: "ALREADY_STARTED" };
  }

  const msUntilStart = appointmentStartMs - nowMs;
  if (msUntilStart > APPOINTMENT_REMINDER_LEAD_HOURS * 60 * 60 * 1000) {
    return { eligible: false, reason: "TOO_EARLY" };
  }

  if (params.createdAt) {
    const createdAtMs = Date.parse(params.createdAt);
    if (
      Number.isFinite(createdAtMs) &&
      appointmentStartMs - createdAtMs < APPOINTMENT_REMINDER_MIN_CREATION_ADVANCE_HOURS * 60 * 60 * 1000
    ) {
      return { eligible: false, reason: "CREATED_TOO_CLOSE_TO_APPOINTMENT" };
    }
  }

  return {
    eligible: true,
    reason: "ELIGIBLE",
    appointmentStartIso: new Date(appointmentStartMs).toISOString(),
  };
}

/**
 * Tarea programada (cron):
 * 1. Sincroniza la ventana móvil de 90 días para todas las reglas activas de turnos recurrentes
 *    y envía confirmación agrupada para las nuevas ocurrencias generadas.
 * 2. Envía el recordatorio automático 6 hs antes de cada turno confirmado (en franja 08:30-21:00 hs BA,
 *    sin duplicar ni enviar a cancelados ni a reservas hechas con < 8 hs de anticipación).
 */
export async function runScheduledRecurrencesAndReminders(): Promise<{
  syncedRules: number;
  generatedOccurrences: number;
  groupedEmailsSent: number;
  remindersSent: number;
}> {
  let syncedRules = 0;
  let generatedOccurrences = 0;
  let groupedEmailsSent = 0;
  let remindersSent = 0;

  try {
    const { createPaymentSupabaseClient } = await import("./kani-payment-db.server");
    const db = await createPaymentSupabaseClient();

    // 1. Sincronizar ventana móvil de 90 días
    const { data: syncRows, error: syncErr } = await (db as any).rpc(
      "sync_recurring_appointment_rules",
      { p_horizon_days: 90, p_rule_id: null },
    );

    if (!syncErr && Array.isArray(syncRows)) {
      syncedRules = syncRows.length;
      for (const row of syncRows) {
        const count = Number(row.generated_appointments ?? 0);
        generatedOccurrences += count;
        const createdIds = (row.created_appointment_ids ?? []) as string[];
        if (count > 0 && createdIds.length > 0) {
          const { data: apts } = await (db as any)
            .from("appointments")
            .select("id, booking_date, start_time, end_time, service_price_ars, client_id, barber_id, service_id, custom_service_name, grouped_notification_sent_at")
            .in("id", createdIds)
            .is("grouped_notification_sent_at", null);

          if (apts && apts.length > 0) {
            const first = apts[0];
            const [{ data: client }, { data: barber }, { data: service }] = await Promise.all([
              db.from("clients").select("name, email").eq("id", first.client_id).maybeSingle(),
              db.from("barbers").select("name").eq("id", first.barber_id).maybeSingle(),
              first.service_id
                ? db.from("services").select("name").eq("id", first.service_id).maybeSingle()
                : Promise.resolve({ data: null }),
            ]);

            if (client?.email) {
              const serviceName = first.custom_service_name || service?.name || "Corte";
              const barberName = barber?.name || "Kani Barber Studio";
              const res = await sendRecurringSeriesGroupedEmailOnServer({
                ruleId: row.rule_id,
                clientName: client.name || "Cliente",
                recipientEmail: client.email,
                barberName,
                serviceName,
                frequencyLabel: "Renovación automática de agenda (ventana de 90 días)",
                appointments: apts.map((a: any) => ({
                  id: a.id,
                  bookingDate: a.booking_date,
                  startTime: (a.start_time || "").slice(0, 5),
                  endTime: (a.end_time || "").slice(0, 5),
                  serviceName,
                  barberName,
                  servicePriceArs: a.service_price_ars,
                })),
              });
              if (res.sent) groupedEmailsSent++;
            }
          }
        }
      }
    }

    // 2. Despachar recordatorios automáticos (6 hs antes, en franja 08:30-21:00 hs BA)
    const today = businessDateToday();
    const tomorrow = addCalendarDays(today, 1);
    const reminderLeaseCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const { data: candidateAppointments } = await (db as any)
      .from("appointments")
      .select("id, client_id, barber_id, service_id, custom_service_name, service_price_ars, booking_date, start_time, end_time, status, created_at, reminder_sent_at, reminder_claim_at, booking_client_name")
      .in("booking_date", [today, tomorrow])
      .eq("status", "CONFIRMED")
      .is("reminder_sent_at", null)
      .or(`reminder_claim_at.is.null,reminder_claim_at.lt.${reminderLeaseCutoff}`)
      .limit(50);

    const apiKey = getRuntimeEnv("RESEND_API_KEY")?.trim();
    const rawFrom = getRuntimeEnv("RESEND_FROM_EMAIL")?.trim();
    const fromEmail = (rawFrom && !rawFrom.includes("noresponder"))
      ? rawFrom
      : "Kani Barber <turnos@kanibarber.com>";

    if (candidateAppointments && candidateAppointments.length > 0) {
      const now = new Date();
      for (const apt of candidateAppointments) {
        if (apt.status !== "CONFIRMED" || apt.reminder_sent_at) continue;

        const eligibility = evaluateAppointmentReminderEligibility({
          bookingDate: apt.booking_date,
          startTime: (apt.start_time || "").slice(0, 5),
          createdAt: apt.created_at ?? null,
          now,
        });
        if (!eligibility.eligible) continue;

        const [{ data: client }, { data: barber }, { data: service }] = await Promise.all([
          db.from("clients").select("name, email, phone").eq("id", apt.client_id).maybeSingle(),
          db.from("barbers").select("name").eq("id", apt.barber_id).maybeSingle(),
          apt.service_id
            ? db.from("services").select("name, price_ars").eq("id", apt.service_id).maybeSingle()
            : Promise.resolve({ data: null }),
        ]);

        const hasValidEmail = Boolean(
          client?.email &&
            client.email.includes("@") &&
            !client.email.includes("@cliente.kanibarber.internal") &&
            apiKey &&
            fromEmail,
        );
        const hasPhone = Boolean(client?.phone && client.phone.trim());
        if (!hasValidEmail && !hasPhone) continue;

        // Reclamo atómico con lease de 10 min para evitar duplicados concurrentes y bloqueos permanentes tras crash
        const claimTimestamp = new Date().toISOString();
        const { data: claimedRows, error: claimErr } = await (db as any)
          .from("appointments")
          .update({ reminder_claim_at: claimTimestamp })
          .eq("id", apt.id)
          .eq("status", "CONFIRMED")
          .is("reminder_sent_at", null)
          .or(`reminder_claim_at.is.null,reminder_claim_at.lt.${reminderLeaseCutoff}`)
          .select("id");

        if (!claimErr && Array.isArray(claimedRows) && claimedRows.length === 0) {
          continue;
        }

        const resolvedClientName = apt.booking_client_name || client?.name || "Cliente";
        const resolvedBarberName = barber?.name || "Kani Barber Studio";
        const resolvedServiceName = apt.custom_service_name || service?.name || "Corte";
        const resolvedAmountArs = Number(apt.service_price_ars ?? service?.price_ars ?? 0);
        const resolvedStartTime = (apt.start_time || "").slice(0, 5);

        let waDispatched = false;
        if (hasPhone) {
          try {
            const waRes = await sendPontiunAppointmentReminder({
              appointmentId: apt.id,
              clientName: resolvedClientName,
              clientPhone: client.phone,
              bookingDate: apt.booking_date,
              startTime: resolvedStartTime,
              serviceName: resolvedServiceName,
              barberName: resolvedBarberName,
              amountArs: resolvedAmountArs,
              cancellationUrl: buildCancellationUrl(apt.id),
            });
            waDispatched = waRes.success;
            if (!waRes.success && waRes.templatePendingOrUnapproved) {
              console.warn(`[KANI reminder] Plantilla Pontiun pendiente/no aprobada para turno ${apt.id}`);
            }
          } catch (waErr) {
            console.warn(
              `[KANI reminder] Error WhatsApp Pontiun para turno ${apt.id}:`,
              waErr instanceof Error ? waErr.message : "UNKNOWN_ERROR",
            );
          }
        }

        let emailDispatched = false;
        if (hasValidEmail) {
          const reminder = buildAppointmentReminderEmail({
            appointmentId: apt.id,
            clientName: resolvedClientName,
            recipientEmail: client.email,
            barberName: resolvedBarberName,
            serviceName: resolvedServiceName,
            bookingDate: apt.booking_date,
            startTime: resolvedStartTime,
            endTime: (apt.end_time || "").slice(0, 5),
          });

          const subject = notificationSubject(
            reminder.subject,
            getRuntimeEnv("KANI_ENVIRONMENT"),
            getRuntimeEnv("SUPABASE_URL") ?? getRuntimeEnv("VITE_SUPABASE_URL"),
          );

          try {
            const response = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                "Idempotency-Key": `reminder-${apt.id}-${apt.booking_date}`,
              },
              body: JSON.stringify({
                from: fromEmail,
                to: [client.email.trim()],
                subject,
                html: reminder.html,
                text: reminder.text,
              }),
            });

            if (response.ok) {
              emailDispatched = true;
            } else {
              console.warn(`[KANI reminder] Error HTTP (${response.status}) de Resend para cliente ${maskEmail(client.email)}`);
            }
          } catch (dispatchErr) {
            console.warn(`[KANI reminder] Error de red hacia Resend para cliente ${maskEmail(client.email)}:`, dispatchErr instanceof Error ? dispatchErr.message : "NETWORK_ERROR");
          }
        }

        if (waDispatched || emailDispatched) {
          await (db as any)
            .from("appointments")
            .update({
              reminder_sent_at: new Date().toISOString(),
              reminder_claim_at: null,
            })
            .eq("id", apt.id);
          remindersSent++;
        } else {
          // Revertir marca de reclamo para permitir reintento en la próxima ejecución del cron
          await (db as any)
            .from("appointments")
            .update({ reminder_claim_at: null })
            .eq("id", apt.id)
            .eq("reminder_claim_at", claimTimestamp);
        }
      }
    }
  } catch (err) {
    console.warn("[KANI recurrences cron] Error en tarea programada:", err instanceof Error ? err.message : "UNKNOWN_ERROR");
  }

  return { syncedRules, generatedOccurrences, groupedEmailsSent, remindersSent };
}
