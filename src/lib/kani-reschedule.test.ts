import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PONTIUN_BARBER_RESCHEDULED_TEMPLATE_NAME,
  DEFAULT_PONTIUN_CLIENT_RESCHEDULED_TEMPLATE_NAME,
  sendPontiunBarberAppointmentRescheduled,
  sendPontiunClientAppointmentRescheduled,
} from "./kani-pontiun";
import {
  buildBarberRescheduledEmail,
  buildGoogleCalendarUrl,
  buildRescheduledEmail,
} from "./kani-notifications.functions";
import { formatAdminActivityMessage } from "./kani-admin-activity";
import { checkRescheduleEligibility, filterRescheduleAvailableTimes } from "./kani-reschedule";
import { executeStaffReschedule } from "./kani-reschedule.server";
import { enqueueRescheduledAppointmentCalendarSync } from "./kani-google-calendar-sync";

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

afterEach(() => {
  process.env = { ...originalEnv };
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function makeAuthMock(
  profile: {
    user_id: string;
    role: string;
    barber_id: string | null;
    active: boolean;
    display_name: string;
  } | null,
) {
  return {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue(
          profile
            ? { data: { user: { id: profile.user_id } }, error: null }
            : { data: { user: null }, error: { message: "invalid token" } },
        ),
    },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: profile, error: null }),
        }),
      }),
    }),
  };
}

function makeStaffDbMock(options: {
  preAppt?: {
    id: string;
    barber_id: string;
    status: string;
    recurring_rule_id: string | null;
    booking_date: string;
    start_time: string;
  } | null;
  rpcData?: unknown;
  rpcError?: { code?: string; message?: string } | null;
}) {
  const rpc = vi.fn().mockResolvedValue({
    data: options.rpcData ?? null,
    error: options.rpcError ?? null,
  });
  const from = vi.fn().mockReturnValue({
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        maybeSingle: vi.fn().mockResolvedValue({
          data: options.preAppt ?? null,
          error: null,
        }),
      }),
    }),
  });
  return { rpc, from };
}

describe("Staff appointment reschedule — permissions & business rules", () => {
  it("enforces role permissions: ADMIN/MANAGER any barber, BARBER own barber only, excludes recurring & non-CONFIRMED", () => {
    const admin = { role: "ADMIN", barber_id: null, active: true };
    const manager = { role: "MANAGER", barber_id: null, active: true };
    const barberA = { role: "BARBER", barber_id: "barber-a", active: true };

    const confirmedA = { barberId: "barber-a", statusCode: "CONFIRMED", recurringRuleId: null };
    const confirmedB = { barberId: "barber-b", statusCode: "CONFIRMED", recurringRuleId: null };
    const recurringA = { barberId: "barber-a", statusCode: "CONFIRMED", recurringRuleId: "rule-1" };
    const pendingA = { barberId: "barber-a", statusCode: "PENDING", recurringRuleId: null };
    const cancelledA = { barberId: "barber-a", statusCode: "CANCELLED", recurringRuleId: null };

    expect(checkRescheduleEligibility(admin, confirmedA)).toEqual({ allowed: true });
    expect(checkRescheduleEligibility(admin, confirmedB)).toEqual({ allowed: true });
    expect(checkRescheduleEligibility(manager, confirmedB)).toEqual({ allowed: true });
    expect(checkRescheduleEligibility(barberA, confirmedA)).toEqual({ allowed: true });
    expect(checkRescheduleEligibility(barberA, confirmedB)).toEqual({
      allowed: false,
      reason: "FORBIDDEN",
    });
    expect(checkRescheduleEligibility(admin, recurringA)).toEqual({
      allowed: false,
      reason: "RECURRING_NOT_ALLOWED",
    });
    expect(checkRescheduleEligibility(admin, pendingA)).toEqual({
      allowed: false,
      reason: "NOT_CONFIRMED",
    });
    expect(checkRescheduleEligibility(admin, cancelledA)).toEqual({
      allowed: false,
      reason: "NOT_CONFIRMED",
    });
  });

  it("rejects unauthenticated requests via authenticateStaffRequest", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
    });
    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-1",
        newBookingDate: "2026-12-10",
        newStartTime: "15:00",
      },
      { now: new Date("2026-12-02T14:00:00Z") },
    );

    expect(result).toEqual({
      ok: false,
      status: 401,
      code: "AUTH_REQUIRED",
      error: "AUTH_REQUIRED",
    });
  });

  it("blocks BARBER from rescheduling another barber appointment server-side", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer barber-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-barber-1",
      role: "BARBER",
      barber_id: "barber-1",
      active: true,
      display_name: "Lautaro",
    });
    const staffDb = makeStaffDbMock({
      preAppt: {
        id: "apt-other",
        barber_id: "barber-2",
        status: "CONFIRMED",
        recurring_rule_id: null,
        booking_date: "2026-12-05",
        start_time: "11:00:00",
      },
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-other",
        newBookingDate: "2026-12-10",
        newStartTime: "15:00",
      },
      {
        authClient,
        staffDbClient: staffDb,
        now: new Date("2026-12-02T14:00:00Z"),
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.code).toBe("APPOINTMENT_NOT_ALLOWED");
    }
    expect(staffDb.rpc).not.toHaveBeenCalled();
  });

  it("rejects rescheduling recurring/fixed appointments", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer admin-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-admin",
      role: "ADMIN",
      barber_id: null,
      active: true,
      display_name: "Admin Kani",
    });
    const staffDb = makeStaffDbMock({
      preAppt: {
        id: "apt-rec",
        barber_id: "barber-1",
        status: "CONFIRMED",
        recurring_rule_id: "rec-rule-99",
        booking_date: "2026-12-05",
        start_time: "11:00:00",
      },
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-rec",
        newBookingDate: "2026-12-10",
        newStartTime: "15:00",
      },
      {
        authClient,
        staffDbClient: staffDb,
        now: new Date("2026-12-02T14:00:00Z"),
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED");
    }
    expect(staffDb.rpc).not.toHaveBeenCalled();
  });

  it("allows rescheduling a past CONFIRMED appointment to a future date, triggers Calendar UPSERT, and handles TEMPLATE_NOT_APPROVED non-blockingly", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer manager-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-manager",
      role: "MANAGER",
      barber_id: null,
      active: true,
      display_name: "Encargado Kani",
    });
    const staffDb = makeStaffDbMock({
      preAppt: {
        id: "apt-past-1",
        barber_id: "barber-1",
        status: "CONFIRMED",
        recurring_rule_id: null,
        booking_date: "2026-11-28", // past date relative to now
        start_time: "10:00:00",
      },
      rpcData: [
        {
          appointment_id: "apt-past-1",
          barber_id: "barber-1",
          barber_name: "Lautaro",
          client_name: "Juan Pérez",
          client_phone: "+54 9 11 5555-1234",
          client_email: "juan@example.com",
          service_name: "Corte + Barba",
          service_duration_minutes: 45,
          previous_booking_date: "2026-11-28",
          previous_start_time: "10:00:00",
          booking_date: "2026-12-10",
          start_time: "16:00:00",
          end_time: "16:45:00",
          reschedule_count: 1,
          rescheduled_at: "2026-12-02T15:00:00Z",
          notification_claim_token: "claim-token-rescheduled-1234567890",
        },
      ],
    });

    const enqueueCalendarSync = vi.fn().mockResolvedValue({
      enqueued: true,
      queueResult: { status: "SUCCESS", processed: 1, synced: 1, failed: 0, skipped: 0, items: [] },
    });
    const dispatchNotification = vi.fn().mockResolvedValue({
      sent: false,
      status: "FAILED",
      errorCode: "PARTIAL_DISPATCH_FAILURE: Cliente WhatsApp: TEMPLATE_NOT_APPROVED",
    });
    const recordActivity = vi.fn().mockResolvedValue({
      recorded: true,
      eventKey: "APPOINTMENT_RESCHEDULED:apt-past-1:1",
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-past-1",
        newBookingDate: "2026-12-10",
        newStartTime: "16:00",
      },
      {
        authClient,
        staffDbClient: staffDb,
        serviceDbClient: {},
        now: new Date("2026-12-02T14:00:00Z"),
        enqueueCalendarSync,
        dispatchNotification,
        recordActivity,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.previousBookingDate).toBe("2026-11-28");
      expect(result.previousStartTime).toBe("10:00");
      expect(result.newBookingDate).toBe("2026-12-10");
      expect(result.newStartTime).toBe("16:00");
      expect(result.newEndTime).toBe("16:45");
      expect(result.rescheduleCount).toBe(1);
      expect(result.calendarSyncStatus).toBe("SUCCESS");
      expect(result.warnings.some((w) => w.includes("WhatsApp pendiente"))).toBe(true);
    }

    expect(staffDb.rpc).toHaveBeenCalledWith("reschedule_appointment_by_staff", {
      p_appointment_id: "apt-past-1",
      p_new_booking_date: "2026-12-10",
      p_new_start_time: "16:00:00",
    });
    expect(enqueueCalendarSync).toHaveBeenCalledWith(
      { appointmentId: "apt-past-1", barberId: "barber-1", barberName: "Lautaro" },
      expect.objectContaining({ limit: 10 }),
    );
    expect(dispatchNotification).toHaveBeenCalledWith({
      appointmentId: "apt-past-1",
      claimToken: "claim-token-rescheduled-1234567890",
      clientPhone: "+54 9 11 5555-1234",
    });
  });

  it("rejects rescheduling to an occupied slot (SLOT_ALREADY_BOOKED -> 409)", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer admin-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-admin",
      role: "ADMIN",
      barber_id: null,
      active: true,
      display_name: "Admin",
    });
    const staffDb = makeStaffDbMock({
      preAppt: {
        id: "apt-1",
        barber_id: "barber-1",
        status: "CONFIRMED",
        recurring_rule_id: null,
        booking_date: "2026-12-05",
        start_time: "11:00:00",
      },
      rpcError: { code: "23P01", message: "SLOT_ALREADY_BOOKED" },
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-1",
        newBookingDate: "2026-12-10",
        newStartTime: "16:00",
      },
      {
        authClient,
        staffDbClient: staffDb,
        now: new Date("2026-12-02T14:00:00Z"),
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
      expect(result.code).toBe("SLOT_ALREADY_BOOKED");
    }
  });

  it("rejects rescheduling to a past target date/time", async () => {
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer admin-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-admin",
      role: "ADMIN",
      barber_id: null,
      active: true,
      display_name: "Admin",
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-1",
        newBookingDate: "2026-12-02",
        newStartTime: "09:00",
      },
      {
        authClient,
        now: new Date("2026-12-02T14:00:00Z"), // 11:00 AM ART -> 09:00 is past
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("RESCHEDULE_PAST_SLOT_NOT_ALLOWED");
    }
  });

  it("logs and propagates real PostgreSQL error details when RPC fails with RESCHEDULE_FAILED (e.g. 23505)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const req = new Request("https://www.kanibarber.com/api/staff/reschedule", {
      method: "POST",
      headers: { authorization: "Bearer admin-jwt" },
    });
    const authClient = makeAuthMock({
      user_id: "u-admin",
      role: "ADMIN",
      barber_id: null,
      active: true,
      display_name: "Admin",
    });
    const staffDb = makeStaffDbMock({
      preAppt: {
        id: "apt-1",
        barber_id: "barber-1",
        status: "CONFIRMED",
        recurring_rule_id: null,
        booking_date: "2026-12-05",
        start_time: "11:00:00",
      },
      rpcError: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "appointment_notification_even_appointment_id_notification_t_key"',
        details: "Key (appointment_id, notification_type)=(apt-1, RESCHEDULED) already exists.",
      },
    });

    const result = await executeStaffReschedule(
      req,
      {
        appointmentId: "apt-1",
        newBookingDate: "2026-12-10",
        newStartTime: "16:00",
      },
      {
        authClient,
        staffDbClient: staffDb,
        now: new Date("2026-12-02T14:00:00Z"),
      },
    );

    expect(errorSpy).toHaveBeenCalledWith(
      "[KANI reschedule] RPC reschedule_appointment_by_staff error:",
      expect.objectContaining({
        appointmentId: "apt-1",
        rpcError: expect.objectContaining({ code: "23505" }),
      }),
    );
    errorSpy.mockRestore();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.code).toBe("RESCHEDULE_FAILED");
      expect(result.error).toContain("[23505]");
      expect(result.error).toContain(
        "appointment_notification_even_appointment_id_notification_t_key",
      );
      expect(result.error).toContain("already exists");
    }
  });
});

interface PontiunTemplateBody {
  template: {
    name: string;
    language: string;
    components: Array<{
      parameters: Array<{ text: string }>;
    }>;
  };
}

function parseFetchJsonBody(fetchMock: ReturnType<typeof vi.fn>): PontiunTemplateBody {
  const firstCall = fetchMock.mock.calls[0] as [string, { body?: string }] | undefined;
  const rawBody = firstCall?.[1]?.body ?? "{}";
  return JSON.parse(rawBody) as PontiunTemplateBody;
}

describe("Pontiun WhatsApp reschedule templates", () => {
  it('builds exact 9-variable payload for kani_barbero_turno_reprogramado and normalizes "Corte + Barba" -> "Corte y barba"', async () => {
    process.env["PONTIUN_API_KEY"] = "pk_live_test";
    process.env["PONTIUN_PHONE_NUMBER_ID"] = "page_test_123";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ resender: { messageId: "msg-barber-1", status: "accepted" } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await sendPontiunBarberAppointmentRescheduled({
      appointmentId: "apt-900",
      barberName: "Lautaro",
      barberPhone: "+54 9 11 5555-9999",
      clientName: "Tomás Blutmann",
      previousBookingDate: "2026-12-03",
      previousStartTime: "15:00:00",
      newBookingDate: "2026-12-05",
      newStartTime: "18:30:00",
      serviceName: "Corte + Barba",
      clientWhatsApp: "+54 9 11 2222-3333",
      clientEmail: "tomas@example.com",
    });

    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = parseFetchJsonBody(fetchMock);
    expect(body.template.name).toBe(DEFAULT_PONTIUN_BARBER_RESCHEDULED_TEMPLATE_NAME);
    expect(body.template.name).toBe("kani_barbero_turno_reprogramado");
    expect(body.template.language).toBe("es_AR");
    expect(body.template.components[0]?.parameters.map((p) => p.text)).toEqual([
      "Lautaro",
      "Tomás Blutmann",
      "03/12/2026",
      "15:00",
      "05/12/2026",
      "18:30",
      "Corte y barba",
      "+54 9 11 2222-3333",
      "tomas@example.com",
    ]);
  });

  it('builds exact 7-variable payload for kani_cliente_turno_reprogramado and normalizes "Corte + Barba" -> "Corte y barba"', async () => {
    process.env["PONTIUN_API_KEY"] = "pk_live_test";
    process.env["PONTIUN_PHONE_NUMBER_ID"] = "page_test_123";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ resender: { messageId: "msg-client-1", status: "accepted" } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await sendPontiunClientAppointmentRescheduled({
      appointmentId: "apt-900",
      clientName: "Tomás Blutmann",
      clientPhone: "+54 9 11 2222-3333",
      previousBookingDate: "2026-12-03",
      previousStartTime: "15:00:00",
      newBookingDate: "2026-12-05",
      newStartTime: "18:30:00",
      serviceName: "Corte + Barba",
      barberName: "Lautaro",
    });

    expect(res.success).toBe(true);
    const body = parseFetchJsonBody(fetchMock);
    expect(body.template.name).toBe(DEFAULT_PONTIUN_CLIENT_RESCHEDULED_TEMPLATE_NAME);
    expect(body.template.name).toBe("kani_cliente_turno_reprogramado");
    expect(body.template.language).toBe("es_AR");
    expect(body.template.components[0]?.parameters.map((p) => p.text)).toEqual([
      "Tomás Blutmann",
      "03/12/2026",
      "15:00",
      "05/12/2026",
      "18:30",
      "Corte y barba",
      "Lautaro",
    ]);
  });

  it("handles TEMPLATE_NOT_APPROVED (HTTP 409) gracefully without throwing or retrying", async () => {
    process.env["PONTIUN_API_KEY"] = "pk_live_test";
    process.env["PONTIUN_PHONE_NUMBER_ID"] = "page_test_123";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ code: "template_not_approved", templateStatus: "PENDING" }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await sendPontiunClientAppointmentRescheduled({
      appointmentId: "apt-901",
      clientName: "Tomás",
      clientPhone: "+54 9 11 2222-3333",
      previousBookingDate: "2026-12-03",
      previousStartTime: "15:00",
      newBookingDate: "2026-12-05",
      newStartTime: "18:30",
      serviceName: "Corte",
      barberName: "Lautaro",
    });

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe("TEMPLATE_NOT_APPROVED");
    expect(res.templatePendingOrUnapproved).toBe(true);
    expect(res.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Resend Email builders for RESCHEDULED", () => {
  const basePayload = {
    notificationId: "notif-1",
    appointmentId: "apt-123",
    notificationType: "RESCHEDULED" as const,
    recipientEmail: "cliente@example.com",
    recipientPhone: "+54 9 11 2222-3333",
    clientName: "Martín López",
    barberName: "Gonzalo",
    serviceName: "Corte + barba",
    bookingDate: "2026-12-08",
    startTime: "17:00:00",
    endTime: "17:45:00",
    previousBookingDate: "2026-12-04",
    previousStartTime: "11:00:00",
    clientNotes: null,
    servicePriceArs: 33000,
    serviceDurationMinutes: 45,
    downPaymentArs: 5000,
    depositAmountArs: 5000,
    transferAlias: null,
    transferCuit: null,
    transferHolderName: null,
  };

  it('buildRescheduledEmail shows "Tu seña sigue aplicada" ONLY when deposit_amount > 0, plus updated Google Calendar URL and cancellation link', () => {
    const withDeposit = buildRescheduledEmail(basePayload);
    expect(withDeposit.subject).toContain("reprogramado");
    expect(withDeposit.html).toContain("Tu seña sigue aplicada");
    expect(withDeposit.html).toContain("$5.000");
    expect(withDeposit.text).toContain("Tu seña sigue aplicada");
    expect(withDeposit.html).toContain("HORARIO ANTERIOR");
    expect(withDeposit.html).toContain("NUEVO HORARIO");
    expect(withDeposit.html).toContain("11:00 hs");
    expect(withDeposit.html).toContain("17:00 hs");

    const expectedCalUrl = buildGoogleCalendarUrl({
      bookingDate: "2026-12-08",
      startTime: "17:00:00",
      endTime: "17:45:00",
      serviceDurationMinutes: 45,
      serviceName: "Corte + barba",
      barberName: "Gonzalo",
    });
    expect(withDeposit.html).toContain(expectedCalUrl);
    expect(withDeposit.html).toContain("/cancelar-turno?id=apt-123&token=");

    const withoutDeposit = buildRescheduledEmail({
      ...basePayload,
      depositAmountArs: 0,
      downPaymentArs: 0,
    });
    expect(withoutDeposit.html).not.toContain("Tu seña sigue aplicada");
    expect(withoutDeposit.text).not.toContain("Tu seña sigue aplicada");
    expect(withoutDeposit.html).toContain(expectedCalUrl);
    expect(withoutDeposit.html).toContain("/cancelar-turno?id=apt-123&token=");
  });

  it("buildBarberRescheduledEmail includes old -> new schedule comparison and client details", () => {
    const barberEmail = buildBarberRescheduledEmail(basePayload);
    expect(barberEmail.subject).toContain("Turno reprogramado");
    expect(barberEmail.subject).toContain("Martín López");
    expect(barberEmail.html).toContain("Horario anterior");
    expect(barberEmail.html).toContain("Nuevo horario");
    expect(barberEmail.html).toContain("11:00 hs");
    expect(barberEmail.html).toContain("17:00 hs");
    expect(barberEmail.html).toContain("Corte y barba");
    expect(barberEmail.html).toContain("+54 9 11 2222-3333");
    expect(barberEmail.html).toContain("cliente@example.com");
  });
});

describe("Activity formatting, Calendar UPSERT & slot filtering", () => {
  it("formats APPOINTMENT_RESCHEDULED activity message with previous -> new schedule", () => {
    const msg = formatAdminActivityMessage({
      id: "act-1",
      event_type: "APPOINTMENT_RESCHEDULED",
      actor_user_id: "u-1",
      actor_display_name: "Lautaro",
      barber_id: "b-1",
      appointment_id: "apt-1",
      availability_slot_id: null,
      barber_name: "Lautaro",
      client_name: "Carlos Gómez",
      event_date: "2026-12-10",
      event_time: "16:30:00",
      previous_event_date: "2026-12-03",
      previous_event_time: "11:00:00",
      created_at: "2026-12-02T15:00:00Z",
      read_at: null,
    });
    expect(msg).toBe(
      "Lautaro reprogramó el turno de Carlos Gómez: 03/12 11:00 hs → 10/12 16:30 hs.",
    );
  });

  it("enqueues UPSERT preserving existing google_event_id and processes calendar sync queue via PATCH", async () => {
    const updatePayloads: Array<Record<string, unknown>> = [];
    const mockDb = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({
              data: { id: "sync-1", calendar_id: "cal-lautaro", google_event_id: "g-evt-existing" },
              error: null,
            }),
          }),
        }),
        update: vi.fn((payload: Record<string, unknown>) => {
          updatePayloads.push(payload);
          return { eq: vi.fn().mockResolvedValue({ error: null }) };
        }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    };

    const res = await enqueueRescheduledAppointmentCalendarSync(
      { appointmentId: "apt-1", barberId: "b-1", barberName: "Lautaro" },
      { supabaseClient: mockDb, force: true },
    );

    expect(res.enqueued).toBe(true);
    expect(updatePayloads[0]).toMatchObject({
      sync_action: "UPSERT",
      sync_status: "PENDING",
      payload_checksum: null,
    });
    // Must NEVER wipe google_event_id
    expect(updatePayloads[0]).not.toHaveProperty("google_event_id");
  });

  it("filters available reschedule slots for same barber, service, future only, excluding current slot", () => {
    const starts = [
      {
        barber_id: "b-1",
        slot_date: "2026-12-02",
        start_time: "10:00:00",
        is_exception: false,
        compatible_services: ["Corte de cabello", "Corte y barba"],
      },
      {
        barber_id: "b-1",
        slot_date: "2026-12-02",
        start_time: "15:00:00",
        is_exception: false,
        compatible_services: ["Corte de cabello", "Corte y barba"],
      },
      {
        barber_id: "b-1",
        slot_date: "2026-12-02",
        start_time: "16:30:00",
        is_exception: false,
        compatible_services: ["Barba"],
      },
      {
        barber_id: "b-1",
        slot_date: "2026-12-02",
        start_time: "17:15:00",
        is_exception: false,
        compatible_services: ["Corte de cabello", "Corte y barba"],
      },
      {
        barber_id: "b-2",
        slot_date: "2026-12-02",
        start_time: "18:00:00",
        is_exception: false,
        compatible_services: ["Corte de cabello"],
      },
    ];

    const times = filterRescheduleAvailableTimes(starts, {
      barberId: "b-1",
      targetDate: "2026-12-02",
      serviceName: "Corte",
      serviceDuration: 45,
      currentBookingDate: "2026-12-02",
      currentStartTime: "15:00",
      now: new Date("2026-12-02T14:00:00Z"), // 11:00 AM ART
    });

    // 10:00 is past, 15:00 is current slot, 16:30 only supports Barba, b-2 is another barber
    expect(times).toEqual(["17:15"]);
  });

  it("migration defines transactional reschedule_appointment_by_staff RPC and traceability columns", () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/20261202120000_kani_staff_appointment_reschedule.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS rescheduled_at timestamptz");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS previous_booking_date date");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS previous_start_time time");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS reschedule_count integer");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.reschedule_appointment_by_staff");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED");
    expect(sql).toContain("RESCHEDULE_ONLY_CONFIRMED_ALLOWED");
    expect(sql).toContain("SLOT_ALREADY_BOOKED");
    expect(sql).toContain("APPOINTMENT_RESCHEDULED");
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'RESCHEDULED'");
  });
});
