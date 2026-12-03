import { authenticateStaffRequest } from "./kani-staff-request.server";
import {
  createNotificationSupabaseClient,
  createRequestSupabaseClient,
} from "./kani-notifications.server";
import { enqueueRescheduledAppointmentCalendarSync } from "./kani-google-calendar-sync";
import { recordAppointmentRescheduledActivity } from "./kani-admin-activity";
import { slotCanStillBeBooked } from "./kani-availability";
import { checkRescheduleEligibility, type RescheduleAppointmentResponse } from "./kani-reschedule";

export type StaffRescheduleRequestInput = {
  appointmentId: string;
  newBookingDate: string;
  newStartTime: string;
  token?: string;
};

export type StaffRescheduleErrorResponse = {
  ok: false;
  status: number;
  code: string;
  error: string;
};

export type StaffRescheduleResult = RescheduleAppointmentResponse | StaffRescheduleErrorResponse;

export type StaffRescheduleDbClient = {
  rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  from?: (table: string) => {
    select: (cols: string) => {
      eq: (
        col: string,
        val: unknown,
      ) => {
        maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      };
    };
  };
};

export type StaffRescheduleDeps = {
  authClient?: unknown;
  staffDbClient?: StaffRescheduleDbClient;
  serviceDbClient?: unknown;
  now?: Date;
  enqueueCalendarSync?: typeof enqueueRescheduledAppointmentCalendarSync;
  dispatchNotification?: (params: {
    appointmentId: string;
    claimToken: string;
    clientPhone?: string | null;
  }) => Promise<{ sent: boolean; status: string; errorCode?: string }>;
  recordActivity?: typeof recordAppointmentRescheduledActivity;
};

function normalizeTimeParam(raw: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) return `${trimmed}:00`;
  if (/^\d{2}:\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

function classifyRpcError(error: unknown): { status: number; code: string; message: string } {
  const errObj =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : null;
  const msg =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : errObj
          ? String(errObj["message"] || errObj["details"] || errObj["error"] || "")
          : "";

  if (msg.includes("AUTH_REQUIRED") || msg.includes("SESSION_INVALID")) {
    return { status: 401, code: "AUTH_REQUIRED", message: msg };
  }
  if (
    msg.includes("STAFF_REQUIRED") ||
    msg.includes("APPOINTMENT_NOT_ALLOWED") ||
    msg.includes("FORBIDDEN")
  ) {
    return { status: 403, code: "APPOINTMENT_NOT_ALLOWED", message: msg };
  }
  if (msg.includes("APPOINTMENT_NOT_FOUND")) {
    return { status: 404, code: "APPOINTMENT_NOT_FOUND", message: msg };
  }
  if (msg.includes("RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED")) {
    return { status: 400, code: "RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED", message: msg };
  }
  if (msg.includes("RESCHEDULE_ONLY_CONFIRMED_ALLOWED")) {
    return { status: 400, code: "RESCHEDULE_ONLY_CONFIRMED_ALLOWED", message: msg };
  }
  if (msg.includes("RESCHEDULE_PAST_SLOT_NOT_ALLOWED")) {
    return { status: 400, code: "RESCHEDULE_PAST_SLOT_NOT_ALLOWED", message: msg };
  }
  if (msg.includes("RESCHEDULE_SAME_SLOT")) {
    return { status: 400, code: "RESCHEDULE_SAME_SLOT", message: msg };
  }
  if (
    msg.includes("SLOT_ALREADY_BOOKED") ||
    msg.includes("OVERLAP_CONFLICT") ||
    msg.includes("23P01")
  ) {
    return { status: 409, code: "SLOT_ALREADY_BOOKED", message: msg || "SLOT_ALREADY_BOOKED" };
  }
  if (msg.includes("SLOT_UNAVAILABLE")) {
    return { status: 409, code: "SLOT_UNAVAILABLE", message: msg || "SLOT_UNAVAILABLE" };
  }
  const pgCode = errObj && typeof errObj["code"] === "string" ? errObj["code"].trim() : "";
  const pgDetails =
    errObj && typeof errObj["details"] === "string" && errObj["details"].trim() !== msg.trim()
      ? errObj["details"].trim()
      : "";
  const detailedMessage = [pgCode ? `[${pgCode}]` : "", msg.trim(), pgDetails]
    .filter(Boolean)
    .join(" ");
  return { status: 400, code: "RESCHEDULE_FAILED", message: detailedMessage || "RESCHEDULE_FAILED" };
}

/**
 * Orquesta de forma segura y server-side la reprogramación de un turno desde la Agenda:
 *  1. Autentica al staff con `authenticateStaffRequest` (nunca confía en claims/IDs del cliente).
 *  2. Valida formato y elegibilidad básica (estado CONFIRMED, no recurrente, slot futuro, alcance de barbero).
 *  3. Ejecuta el RPC transaccional `reschedule_appointment_by_staff` en PostgreSQL con el JWT del staff.
 *  4. Encola/procesa Google Calendar (`UPSERT` preservando `google_event_id`) de forma no bloqueante.
 *  5. Despacha notificaciones `RESCHEDULED` (WhatsApp Pontiun + Email Resend para cliente y barbero)
 *     de forma no bloqueante ante `TEMPLATE_NOT_APPROVED` u otros errores parciales.
 */
export async function executeStaffReschedule(
  request: Request,
  input: StaffRescheduleRequestInput,
  deps: StaffRescheduleDeps = {},
): Promise<StaffRescheduleResult> {
  // 1. Autenticación server-side obligatoria contra Supabase Auth + staff_profiles
  const auth = await authenticateStaffRequest(request, deps.authClient);
  if (!auth.ok) {
    return {
      ok: false,
      status: auth.status,
      code: auth.error,
      error: auth.error,
    };
  }

  // 2. Validación de parámetros de entrada
  const appointmentId = (input.appointmentId ?? "").trim();
  const newBookingDate = (input.newBookingDate ?? "").trim();
  const normalizedTime = normalizeTimeParam(input.newStartTime);

  if (!appointmentId) {
    return {
      ok: false,
      status: 400,
      code: "APPOINTMENT_NOT_FOUND",
      error: "APPOINTMENT_NOT_FOUND",
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newBookingDate)) {
    return { ok: false, status: 400, code: "DATE_REQUIRED", error: "DATE_REQUIRED" };
  }
  if (!normalizedTime) {
    return {
      ok: false,
      status: 400,
      code: "START_TIME_NOT_ALLOWED",
      error: "START_TIME_NOT_ALLOWED",
    };
  }

  const now = deps.now ?? new Date();
  if (!slotCanStillBeBooked(newBookingDate, normalizedTime.slice(0, 5), now)) {
    return {
      ok: false,
      status: 400,
      code: "RESCHEDULE_PAST_SLOT_NOT_ALLOWED",
      error: "RESCHEDULE_PAST_SLOT_NOT_ALLOWED",
    };
  }

  const staffDb = deps.staffDbClient ?? (await createRequestSupabaseClient(auth.token));

  // Pre-verificación server-side (defensa en profundidad antes de llamar al RPC)
  if (typeof staffDb?.from === "function") {
    const { data: preAppt, error: preErr } = await staffDb
      .from("appointments")
      .select("id, barber_id, status, recurring_rule_id, booking_date, start_time")
      .eq("id", appointmentId)
      .maybeSingle();

    if (!preErr && preAppt) {
      const eligibility = checkRescheduleEligibility(auth.profile, {
        barberId: String(preAppt["barber_id"] ?? ""),
        statusCode: String(preAppt["status"] ?? ""),
        recurringRuleId:
          typeof preAppt["recurring_rule_id"] === "string" ? preAppt["recurring_rule_id"] : null,
      });

      if (!eligibility.allowed) {
        if (eligibility.reason === "FORBIDDEN") {
          return {
            ok: false,
            status: 403,
            code: "APPOINTMENT_NOT_ALLOWED",
            error: "APPOINTMENT_NOT_ALLOWED",
          };
        }
        if (eligibility.reason === "RECURRING_NOT_ALLOWED") {
          return {
            ok: false,
            status: 400,
            code: "RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED",
            error: "RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED",
          };
        }
        return {
          ok: false,
          status: 400,
          code: "RESCHEDULE_ONLY_CONFIRMED_ALLOWED",
          error: "RESCHEDULE_ONLY_CONFIRMED_ALLOWED",
        };
      }
    }
  }

  // 3. Ejecutar RPC transaccional en PostgreSQL con el contexto del staff autenticado
  const { data: rpcRows, error: rpcError } = await staffDb.rpc("reschedule_appointment_by_staff", {
    p_appointment_id: appointmentId,
    p_new_booking_date: newBookingDate,
    p_new_start_time: normalizedTime,
  });

  if (rpcError) {
    console.error("[KANI reschedule] RPC reschedule_appointment_by_staff error:", {
      appointmentId,
      newBookingDate,
      newStartTime: normalizedTime,
      rpcError,
    });
    const classified = classifyRpcError(rpcError);
    return {
      ok: false,
      status: classified.status,
      code: classified.code,
      error: classified.message,
    };
  }

  type RescheduleRpcRow = {
    appointment_id?: string;
    barber_id: string;
    barber_name: string;
    client_name: string;
    client_phone?: string | null;
    previous_booking_date: string;
    previous_start_time?: string | null;
    booking_date?: string;
    start_time?: string | null;
    end_time?: string | null;
    reschedule_count?: number;
    rescheduled_at?: string;
    notification_claim_token?: string | null;
  };
  const rawRow = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  const row = rawRow && typeof rawRow === "object" ? (rawRow as RescheduleRpcRow) : null;
  if (!row) {
    return {
      ok: false,
      status: 500,
      code: "RESCHEDULE_EMPTY_RESULT",
      error: "RESCHEDULE_EMPTY_RESULT",
    };
  }

  const warnings: string[] = [];
  const serviceDb = deps.serviceDbClient ?? (await createNotificationSupabaseClient(auth.token));

  // 4. Garantizar registro de actividad idempotente (el RPC ya lo inserta; safety net en caso de mocks/fallback)
  try {
    const recordActivityFn = deps.recordActivity ?? recordAppointmentRescheduledActivity;
    await recordActivityFn(serviceDb, {
      appointmentId: row.appointment_id ?? appointmentId,
      barberId: row.barber_id,
      barberName: row.barber_name,
      clientName: row.client_name,
      actorUserId: auth.user.id,
      actorDisplayName: auth.profile.display_name ?? null,
      previousDate: row.previous_booking_date,
      previousTime: String(row.previous_start_time ?? "").slice(0, 5),
      newDate: row.booking_date ?? newBookingDate,
      newTime: String(row.start_time ?? normalizedTime).slice(0, 5),
      rescheduleCount: Number(row.reschedule_count ?? 1),
    });
  } catch (activityErr) {
    console.warn(
      "[KANI reschedule] Aviso no bloqueante al asegurar registro de actividad:",
      activityErr,
    );
  }

  // 5. Google Calendar: encolar UPSERT (preservando google_event_id) y procesar cola de forma no bloqueante
  let calendarSyncStatus: string | undefined;
  try {
    const enqueueSync = deps.enqueueCalendarSync ?? enqueueRescheduledAppointmentCalendarSync;
    const calOutcome = await enqueueSync(
      {
        appointmentId: row.appointment_id ?? appointmentId,
        barberId: row.barber_id,
        barberName: row.barber_name,
      },
      { supabaseClient: serviceDb, limit: 10 },
    );
    calendarSyncStatus = calOutcome.queueResult.status;
  } catch (calErr) {
    console.warn("[KANI reschedule] Error no bloqueante al sincronizar Google Calendar:", calErr);
    calendarSyncStatus = "QUEUED";
    warnings.push("Google Calendar quedó pendiente de sincronización en segundo plano");
  }

  // 6. Notificaciones (Pontiun WhatsApp + Resend Email): totalmente no bloqueante ante TEMPLATE_NOT_APPROVED
  let notificationStatus: string | undefined;
  if (row.notification_claim_token) {
    try {
      const dispatchFn =
        deps.dispatchNotification ??
        (async (params: {
          appointmentId: string;
          claimToken: string;
          clientPhone?: string | null;
        }) => {
          const { dispatchAppointmentNotification } =
            await import("./kani-notifications.functions");
          return dispatchAppointmentNotification(params);
        });

      const notifRes = await dispatchFn({
        appointmentId: row.appointment_id ?? appointmentId,
        claimToken: row.notification_claim_token,
        clientPhone: row.client_phone ?? null,
      });

      notificationStatus = notifRes.status;
      if (notifRes.errorCode?.includes("TEMPLATE_NOT_APPROVED")) {
        warnings.push(
          "Plantilla de WhatsApp pendiente de aprobación en Meta; podés reintentarla desde el panel",
        );
      } else if (notifRes.status === "FAILED") {
        warnings.push("Alguna notificación automática falló y puede reintentarse desde el panel");
      }
    } catch (notifErr) {
      console.warn(
        "[KANI reschedule] Error no bloqueante al despachar notificaciones de reprogramación:",
        notifErr,
      );
      notificationStatus = "FAILED";
      warnings.push("No se pudo despachar alguna notificación automática");
    }
  }

  return {
    ok: true,
    appointmentId: row.appointment_id ?? appointmentId,
    barberId: row.barber_id,
    barberName: row.barber_name,
    previousBookingDate: row.previous_booking_date,
    previousStartTime: String(row.previous_start_time ?? "").slice(0, 5),
    newBookingDate: row.booking_date ?? newBookingDate,
    newStartTime: String(row.start_time ?? normalizedTime).slice(0, 5),
    newEndTime: String(row.end_time ?? "").slice(0, 5),
    rescheduleCount: Number(row.reschedule_count ?? 1),
    rescheduledAt: row.rescheduled_at ?? new Date().toISOString(),
    calendarSyncStatus,
    notificationStatus,
    warnings,
  };
}
