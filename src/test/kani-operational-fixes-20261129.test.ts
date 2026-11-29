import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  rpcMock,
  fromMock,
  getSessionMock,
  sendAppointmentNotificationMock,
  pontiunClientRecurringMock,
  pontiunBarberRecurringMock,
  pontiunBarberConfirmMock,
  pontiunClientCancelMock,
  pontiunBarberCancelMock,
  pontiunClientRecurringCancelMock,
  pontiunBarberRecurringCancelMock,
  resolveBarberContactMock,
  createPaymentSupabaseClientMock,
} = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  getSessionMock: vi.fn(),
  sendAppointmentNotificationMock: vi.fn(),
  pontiunClientRecurringMock: vi.fn(),
  pontiunBarberRecurringMock: vi.fn(),
  pontiunBarberConfirmMock: vi.fn(),
  pontiunClientCancelMock: vi.fn(),
  pontiunBarberCancelMock: vi.fn(),
  pontiunClientRecurringCancelMock: vi.fn(),
  pontiunBarberRecurringCancelMock: vi.fn(),
  resolveBarberContactMock: vi.fn(),
  createPaymentSupabaseClientMock: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
    auth: {
      getSession: getSessionMock,
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } }, error: null }),
    },
  },
}));

vi.mock("@/lib/kani-notifications.functions", () => ({
  sendAppointmentNotification: sendAppointmentNotificationMock,
  retryNotificationChannelServerFn: vi.fn(),
}));

vi.mock("@/lib/kani-pontiun", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-pontiun")>();
  return {
    ...actual,
    sendPontiunRecurringSeriesClientConfirmation: pontiunClientRecurringMock,
    sendPontiunRecurringSeriesBarberConfirmation: pontiunBarberRecurringMock,
    sendPontiunBarberAppointmentConfirmation: pontiunBarberConfirmMock,
    sendPontiunClientAppointmentCancellation: pontiunClientCancelMock,
    sendPontiunBarberAppointmentCancellation: pontiunBarberCancelMock,
    sendPontiunRecurringSeriesClientCancellation: pontiunClientRecurringCancelMock,
    sendPontiunRecurringSeriesBarberCancellation: pontiunBarberRecurringCancelMock,
  };
});

vi.mock("@/lib/kani-barber-contacts", () => ({
  resolveBarberContact: resolveBarberContactMock,
}));

vi.mock("@/lib/kani-payment-db.server", () => ({
  createPaymentSupabaseClient: createPaymentSupabaseClientMock,
}));

vi.mock("@/lib/kani-notifications.server", () => ({
  getRuntimeEnv: (key: string) => {
    if (key === "RESEND_API_KEY") return "re_test_key";
    if (key === "RESEND_FROM_EMAIL") return "Kani Barber <turnos@kanibarber.com>";
    return undefined;
  },
}));

describe("Operational fixes (2026-11-29)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: "token-123" } },
      error: null,
    });
  });

  it("1. updateRealAppointmentStatus completes cancellation even if notification dispatch throws", async () => {
    rpcMock.mockResolvedValueOnce({
      data: [
        {
          appointment_id: "apt-manual-1",
          appointment_status: "CANCELLED",
          notification_claim_token: "claim-123",
        },
      ],
      error: null,
    });
    sendAppointmentNotificationMock.mockRejectedValueOnce(new Error("EMAIL_MISSING"));

    const { updateRealAppointmentStatus } = await import("@/lib/kani-appointments");
    const status = await updateRealAppointmentStatus("apt-manual-1", "CANCELLED");

    expect(status).toBe("CANCELLED");
    expect(rpcMock).toHaveBeenCalledWith("update_appointment_status", {
      p_appointment_id: "apt-manual-1",
      p_status: "CANCELLED",
    });

    const migrationSql = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261129000100_kani_operational_fixes_complete_and_notifications.sql",
      ),
      "utf8",
    );
    expect(migrationSql).toContain("nullif(trim(c.email), '')");
    expect(migrationSql).toContain("position('@' IN trim(c.email)) > 1");
    expect(migrationSql).toContain("nullif(trim(c.phone), '')");
  });

  it("2. recordServicePayment for confirmed appointment calls complete_appointment RPC instead of direct table update", async () => {
    const appointmentsUpdateSpy = vi.fn();

    fromMock.mockImplementation((table: string) => {
      if (table === "appointments") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "apt-confirmed-1",
                  status: "CONFIRMED",
                  deposit_paid: false,
                  payment_status: "PENDING",
                  barber_id: "barber-1",
                  service_id: "svc-1",
                  custom_service_name: null,
                  service_price_ars: 15000,
                  clients: { name: "Lucas", email: null, phone: "1122334455" },
                  barbers: { name: "Lautaro" },
                  services: { name: "Corte", price_ars: 15000 },
                },
                error: null,
              }),
            }),
          }),
          update: appointmentsUpdateSpy,
        };
      }
      if (table === "service_payments") {
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: {
                  id: "pay-1",
                  appointment_id: "apt-confirmed-1",
                  barber_id: "barber-1",
                  barber_name: "Lautaro",
                  client_name: "Lucas",
                  service_name: "Corte",
                  service_price_ars: 15000,
                  discount_ars: 0,
                  final_amount_ars: 15000,
                  payment_method: "Efectivo",
                  payment_date: "2026-11-29",
                  payment_time: "15:00:00",
                  notes: null,
                  service_origin: "appointment",
                  online_deposit_paid: false,
                  online_deposit_amount_ars: 0,
                  remaining_collected_ars: 15000,
                  created_by_user_id: "user-1",
                  created_at: "2026-11-29T18:00:00Z",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    });

    rpcMock.mockResolvedValue({
      data: [{ appointment_id: "apt-confirmed-1", appointment_status: "COMPLETED", balance_paid: true }],
      error: null,
    });

    const { recordServicePayment } = await import("@/lib/kani-payments");
    await recordServicePayment(
      {
        appointmentId: "apt-confirmed-1",
        barberId: "barber-1",
        clientName: "Lucas",
        serviceName: "Corte",
        servicePriceArs: 15000,
        paymentMethod: "Efectivo",
        serviceOrigin: "appointment",
      },
      {
        user: { id: "user-1" } as unknown as import("@supabase/supabase-js").User,
        profile: {
          user_id: "user-1",
          role: "BARBER",
          barber_id: "barber-1",
          display_name: "Lautaro",
          email: "lautaro@kanibarber.com",
          active: true,
        },
        barbers: [{ id: "barber-1", name: "Lautaro" } as unknown as import("@/lib/kani-admin-context").BarberRow],
      },
    );

    expect(appointmentsUpdateSpy).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("complete_appointment", {
      p_appointment_id: "apt-confirmed-1",
      p_balance_paid: true,
    });

    const migrationSql = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261129000100_kani_operational_fixes_complete_and_notifications.sql",
      ),
      "utf8",
    );
    expect(migrationSql).toContain("v_is_operator := coalesce(public.is_operator(), false)");

    const v2PaymentsSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/v2/payments.tsx"),
      "utf8",
    );
    expect(v2PaymentsSrc).toContain('"complete_appointment"');
  });

  it("3a. sendRecurringSeriesCreatedNotificationsOnServer notifies client + barber (with kani_barbero_turno_confirmado fallback) and records dispatches", async () => {
    const dbRpcSpy = vi.fn().mockResolvedValue({ data: null, error: null });
    const dbFromSpy = vi.fn((table: string) => {
      if (table === "barbers") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { phone: null, email: null }, error: null }),
            }),
          }),
        };
      }
      return {
        update: () => ({
          in: () => ({
            is: () => ({
              or: () => ({
                select: async () => ({ data: [{ id: "apt-rec-1" }], error: null }),
              }),
            }),
            eq: async () => ({ data: null, error: null }),
            catch: () => Promise.resolve(null),
          }),
        }),
      };
    });
    createPaymentSupabaseClientMock.mockResolvedValue({
      from: dbFromSpy,
      rpc: dbRpcSpy,
    });
    resolveBarberContactMock.mockReturnValue({
      phone: "5491155550000",
      email: "lautaro@kanibarber.com",
    });

    pontiunClientRecurringMock.mockResolvedValueOnce({
      success: true,
      messageId: "wa-client-1",
      retryable: false,
      attempts: 1,
    });
    pontiunBarberRecurringMock.mockResolvedValueOnce({
      success: false,
      templatePendingOrUnapproved: true,
      error: "TEMPLATE_NOT_APPROVED",
      retryable: false,
      attempts: 1,
    });
    pontiunBarberConfirmMock.mockResolvedValueOnce({
      success: true,
      messageId: "wa-barber-fallback-1",
      retryable: false,
      attempts: 1,
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "resend-1" }), { status: 200 }),
      );

    const { sendRecurringSeriesCreatedNotificationsOnServer } = await import(
      "@/lib/kani-recurring-notifications"
    );
    const result = await sendRecurringSeriesCreatedNotificationsOnServer({
      ruleId: "rule-1",
      barberId: "barber-1",
      barberName: "Lautaro",
      clientName: "Carlos",
      clientPhone: "5491144443333",
      clientEmail: "carlos@example.com",
      serviceName: "Corte",
      frequencyType: "WEEKLY",
      startDate: "2026-12-01",
      startTime: "15:00",
      appointments: [
        {
          id: "apt-rec-1",
          bookingDate: "2026-12-01",
          startTime: "15:00",
          endTime: "15:45",
          serviceName: "Corte",
          barberName: "Lautaro",
          servicePriceArs: 15000,
        },
      ],
    });

    fetchSpy.mockRestore();

    expect(result.clientWhatsappSent).toBe(true);
    expect(result.barberWhatsappSent).toBe(true);
    expect(result.emailSent).toBe(true);
    expect(pontiunBarberConfirmMock).toHaveBeenCalledTimes(1);
    expect(dbRpcSpy).toHaveBeenCalledWith(
      "record_channel_dispatch_status",
      expect.objectContaining({
        p_appointment_id: "apt-rec-1",
        p_channel: "WHATSAPP",
        p_recipient_role: "BARBER",
        p_status: "SENT",
      }),
    );
  });

  it("3b. sendRecurringSeriesCancelledNotificationsOnServer dispatches WhatsApp + Email and agenda.tsx invokes it", async () => {
    const dbRpcSpy = vi.fn().mockResolvedValue({ data: null, error: null });
    const dbFromSpy = vi.fn((table: string) => {
      if (table === "appointments") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: "apt-rec-1",
                  booking_date: "2026-12-01",
                  start_time: "15:00:00",
                  end_time: "15:45:00",
                  custom_service_name: null,
                  booking_client_name: "Carlos",
                  client_id: "client-1",
                  barber_id: "barber-1",
                  service_id: "svc-1",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "clients") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { name: "Carlos", email: "carlos@example.com", phone: "5491144443333" },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "barbers") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { name: "Lautaro", email: "lautaro@kanibarber.com", phone: "5491155550000" },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { name: "Corte" }, error: null }),
          }),
        }),
      };
    });
    createPaymentSupabaseClientMock.mockResolvedValue({
      from: dbFromSpy,
      rpc: dbRpcSpy,
    });
    resolveBarberContactMock.mockReturnValue({
      phone: "5491155550000",
      email: "lautaro@kanibarber.com",
    });
    pontiunClientRecurringCancelMock.mockResolvedValueOnce({
      success: true,
      messageId: "wa-cancel-series-client",
      retryable: false,
      attempts: 1,
    });
    pontiunBarberRecurringCancelMock.mockResolvedValueOnce({
      success: false,
      templatePendingOrUnapproved: true,
      error: "TEMPLATE_NOT_APPROVED",
      retryable: false,
      attempts: 1,
    });
    pontiunBarberCancelMock.mockResolvedValueOnce({
      success: true,
      messageId: "wa-cancel-barber-fallback",
      retryable: false,
      attempts: 1,
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ id: "resend-cancel-1" }), { status: 200 }),
      );

    const { sendRecurringSeriesCancelledNotificationsOnServer } = await import(
      "@/lib/kani-recurring-notifications"
    );
    const result = await sendRecurringSeriesCancelledNotificationsOnServer({
      ruleId: "rule-1",
      appointmentIds: ["apt-rec-1"],
    });

    fetchSpy.mockRestore();

    expect(result.clientWhatsappSent).toBe(true);
    expect(result.barberWhatsappSent).toBe(true);
    expect(result.emailSent).toBe(true);
    expect(dbRpcSpy).toHaveBeenCalledWith(
      "record_channel_dispatch_status",
      expect.objectContaining({
        p_appointment_id: "apt-rec-1",
        p_channel: "WHATSAPP",
        p_recipient_role: "CLIENT",
        p_status: "SENT",
      }),
    );

    const agendaSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/v2/agenda.tsx"),
      "utf8",
    );
    expect(agendaSrc).toContain("sendRecurringSeriesCancelledNotificationsServerFn");
  });

  it("4. MANAGER (Jefe) has full operator access across Horarios, Turnos, Pagos and Estadísticas", async () => {
    const { isStaffOperator } = await import("@/lib/kani-permissions");
    const { permittedBarberNames } = await import("@/lib/kani-role-scope");

    expect(isStaffOperator("MANAGER")).toBe(true);
    expect(
      permittedBarberNames(
        { role: "MANAGER", barber_id: null },
        [
          { id: "b1", name: "Lautaro" } as unknown as import("@/lib/kani-admin-context").BarberRow,
          { id: "b2", name: "Franco" } as unknown as import("@/lib/kani-admin-context").BarberRow,
        ],
      ),
    ).toEqual(["Lautaro", "Franco"]);

    const scheduleSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/admin-schedule-manager.tsx"),
      "utf8",
    );
    const mobileAppointmentsSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/admin-mobile-appointments.tsx"),
      "utf8",
    );
    const paymentsSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/admin-payments.tsx"),
      "utf8",
    );
    const statsSrc = readFileSync(
      resolve(process.cwd(), "src/components/kani/admin-statistics.tsx"),
      "utf8",
    );

    expect(scheduleSrc).not.toContain('profile.role === "ADMIN"');
    expect(mobileAppointmentsSrc).not.toContain("profile.role === 'ADMIN'");
    expect(paymentsSrc).toContain("isStaffOperator(staff.profile.role)");
    expect(statsSrc).toContain("profile.role === 'MANAGER'");
  });
});
