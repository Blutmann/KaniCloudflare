import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatIncompleteCheckoutDetails,
  formatIncompleteCheckoutReason,
  isIncompleteCheckoutAppointment,
  type RealAppointment,
} from "@/lib/kani-appointments";
import {
  businessDateToday,
  filterMobileAppointments,
} from "@/lib/kani-mobile-appointments";

const mocks = vi.hoisted(() => ({
  appointments: [] as RealAppointment[],
  refresh: vi.fn().mockResolvedValue(undefined),
  readRealAppointments: vi.fn(),
  role: "ADMIN" as "ADMIN" | "MANAGER" | "BARBER",
  barberId: null as string | null,
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    user: { id: "staff-1", email: "staff@kanibarber.com" },
    barbers: [{ id: "barber-1", name: "Lautaro" }],
    profile: {
      role: mocks.role,
      barber_id: mocks.barberId,
      display_name: mocks.role === "ADMIN" ? "Admin" : mocks.role === "MANAGER" ? "Encargado" : "Lautaro",
      active: true,
    },
    setIsRefreshing: vi.fn(),
    setRefreshHandler: vi.fn(),
  }),
}));

vi.mock("@/components/kani/v2/data", () => ({
  useV2: () => ({
    barberId: "ALL",
    setBarberId: vi.fn(),
    barbers: [{ id: "barber-1", name: "Lautaro" }],
    depositSupported: true,
    refresh: mocks.refresh,
    appointments: mocks.appointments,
    payments: [],
    slots: [],
    spaces: [],
    starts: [],
  }),
}));

vi.mock("@/lib/kani-appointments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-appointments")>();
  return {
    ...actual,
    readRealAppointments: (...args: unknown[]) => mocks.readRealAppointments(...args),
    updateRealAppointmentStatus: vi.fn().mockResolvedValue("CANCELLED"),
    appointmentErrorMessage: String,
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => (
    <a {...props}>{children}</a>
  ),
}));

import { V2Appointments, V2Home } from "@/components/kani/v2/agenda";
import { AdminMobileAppointments } from "@/components/kani/admin-mobile-appointments";

function makeAppointment(overrides: Partial<RealAppointment> = {}): RealAppointment {
  const today = businessDateToday();
  return {
    id: "apt-1",
    requestNumber: 1,
    service: "corte",
    serviceName: "Corte",
    serviceDuration: 45,
    servicePrice: 28000,
    barber: "Lautaro",
    barberId: "barber-1",
    date: today,
    time: "14:00",
    endTime: "14:45",
    name: "Cliente Demo",
    email: "cliente@example.com",
    phone: "+54 9 11 5555-1234",
    status: "Cancelado",
    statusCode: "CANCELLED",
    notes: "",
    isManual: false,
    origin: "PUBLIC_WEB",
    depositRequired: true,
    depositPaid: false,
    cancellationReason: null,
    ...overrides,
  };
}

describe("Clasificación de estado Incompleto (kani-appointments & kani-mobile-appointments)", () => {
  it("clasifica CANCELLED + HOLD_ABANDONED + !deposit_paid + !is_manual como incompleto", () => {
    const apt = makeAppointment({
      statusCode: "CANCELLED",
      cancellationReason: "HOLD_ABANDONED",
      depositPaid: false,
      isManual: false,
    });
    expect(isIncompleteCheckoutAppointment(apt)).toBe(true);
    expect(formatIncompleteCheckoutReason(apt.cancellationReason)).toBe(
      "Abandonó antes de pagar la seña",
    );
  });

  it("clasifica CANCELLED + PAYMENT_EXPIRED + !deposit_paid + !is_manual como incompleto", () => {
    const apt = makeAppointment({
      statusCode: "CANCELLED",
      cancellationReason: "PAYMENT_EXPIRED",
      depositPaid: false,
      isManual: false,
    });
    expect(isIncompleteCheckoutAppointment(apt)).toBe(true);
    expect(formatIncompleteCheckoutReason(apt.cancellationReason)).toBe(
      "Sesión de pago vencida (7 min)",
    );
  });

  it("mantiene CANCELLED real para CLIENT_CANCELLED y turnos manuales cancelados", () => {
    const clientCancelled = makeAppointment({
      statusCode: "CANCELLED",
      cancellationReason: "CLIENT_CANCELLED",
      depositPaid: true,
      isManual: false,
    });
    const manualCancelled = makeAppointment({
      statusCode: "CANCELLED",
      cancellationReason: "HOLD_ABANDONED",
      depositPaid: false,
      isManual: true,
      origin: "MANUAL",
    });

    expect(isIncompleteCheckoutAppointment(clientCancelled)).toBe(false);
    expect(isIncompleteCheckoutAppointment(manualCancelled)).toBe(false);
  });

  it("no clasifica como incompleto si depositPaid es true aunque cancellationReason sea PAYMENT_EXPIRED", () => {
    const paidLate = makeAppointment({
      statusCode: "CANCELLED",
      cancellationReason: "PAYMENT_EXPIRED",
      depositPaid: true,
      isManual: false,
    });
    expect(isIncompleteCheckoutAppointment(paidLate)).toBe(false);
  });

  it("filterMobileAppointments separa CANCELLED e INCOMPLETE correctamente", () => {
    const today = businessDateToday();
    const list = [
      makeAppointment({ id: "inc-1", cancellationReason: "HOLD_ABANDONED", depositPaid: false }),
      makeAppointment({ id: "inc-2", cancellationReason: "PAYMENT_EXPIRED", depositPaid: false }),
      makeAppointment({ id: "can-1", cancellationReason: "CLIENT_CANCELLED", depositPaid: true }),
      makeAppointment({ id: "conf-1", statusCode: "CONFIRMED", depositPaid: true }),
    ];
    const baseOpts = {
      dateRange: { start: today, end: today },
      barberFilter: "Todos",
      role: "ADMIN" as const,
      profileBarberId: null,
      permittedBarberIds: new Set(["barber-1"]),
    };

    const onlyIncomplete = filterMobileAppointments(list, { ...baseOpts, statusFilter: "INCOMPLETE" });
    expect(onlyIncomplete.map((a) => a.id)).toEqual(["inc-1", "inc-2"]);

    const onlyCancelled = filterMobileAppointments(list, { ...baseOpts, statusFilter: "CANCELLED" });
    expect(onlyCancelled.map((a) => a.id)).toEqual(["can-1"]);
  });
});

describe("Agenda Desktop V2 (agenda.tsx): Incompleto vs Cancelado, contacto ADMIN y ocultamiento por rol", () => {
  beforeEach(() => {
    window.localStorage?.clear?.();
    mocks.role = "ADMIN";
    mocks.barberId = null;
    mocks.appointments = [];
    mocks.refresh.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ADMIN ve badge Incompleto con motivo, celular y email, oculta pastillas Pendiente y separa filtros Cancelado vs Incompletos", () => {
    const today = businessDateToday();
    const abandoned = makeAppointment({
      id: "apt-abandoned",
      name: "Lucas Abandono",
      phone: "+54 9 11 5555-1234",
      email: "lucas.abandono@example.com",
      time: "10:00",
      date: today,
      statusCode: "CANCELLED",
      cancellationReason: "HOLD_ABANDONED",
      depositPaid: false,
      isManual: false,
    });
    const expired = makeAppointment({
      id: "apt-expired",
      name: "Sofía Expirada",
      phone: "+54 9 11 4444-9876",
      email: "sofia.expirada@example.com",
      time: "11:00",
      date: today,
      statusCode: "CANCELLED",
      cancellationReason: "PAYMENT_EXPIRED",
      depositPaid: false,
      isManual: false,
    });
    const realCancelled = makeAppointment({
      id: "apt-cancelled",
      name: "Diego Cancelado",
      time: "12:00",
      date: today,
      statusCode: "CANCELLED",
      cancellationReason: "CLIENT_CANCELLED",
      depositPaid: true,
      isManual: false,
    });
    const confirmed = makeAppointment({
      id: "apt-confirmed",
      name: "Ana Confirmada",
      time: "13:00",
      date: today,
      statusCode: "CONFIRMED",
      depositPaid: true,
      isManual: false,
    });

    mocks.appointments = [abandoned, expired, realCancelled, confirmed];

    render(<V2Appointments />);

    // Tarjeta HOLD_ABANDONED
    const abandonedCard = document.querySelector('[data-appointment-id="apt-abandoned"]') as HTMLElement;
    expect(abandonedCard).not.toBeNull();
    expect(abandonedCard.querySelector(".v2-status-incomplete")).toHaveTextContent("Incompleto");
    expect(abandonedCard.querySelector(".v2-status-cancelled")).toBeNull();
    expect(within(abandonedCard).getByText("Abandonó antes de pagar la seña")).toBeInTheDocument();
    expect(within(abandonedCard).getByText("Sin notificaciones: no llegó a reservar")).toBeInTheDocument();
    expect(abandonedCard.querySelector(".v2-notif-pill")).toBeNull();
    expect(within(abandonedCard).queryByRole("button", { name: /Cancelar turno/i })).toBeNull();

    // Contacto visible (celular con link WhatsApp + email mailto)
    const waLink = within(abandonedCard).getByRole("link", { name: /5555[\s-]1234/i });
    expect(waLink).toHaveAttribute("href", expect.stringContaining("5491155551234"));
    const mailLink = within(abandonedCard).getByRole("link", { name: "lucas.abandono@example.com" });
    expect(mailLink).toHaveAttribute("href", "mailto:lucas.abandono@example.com");

    // Tarjeta PAYMENT_EXPIRED
    const expiredCard = document.querySelector('[data-appointment-id="apt-expired"]') as HTMLElement;
    expect(expiredCard).not.toBeNull();
    expect(expiredCard.querySelector(".v2-status-incomplete")).toHaveTextContent("Incompleto");
    expect(within(expiredCard).getByText("Sesión de pago vencida (7 min)")).toBeInTheDocument();
    expect(within(expiredCard).getByRole("link", { name: "sofia.expirada@example.com" })).toBeInTheDocument();

    // Tarjeta Cancelado real mantiene badge Cancelado
    const cancelledCard = document.querySelector('[data-appointment-id="apt-cancelled"]') as HTMLElement;
    expect(cancelledCard).not.toBeNull();
    expect(cancelledCard.querySelector(".v2-status-cancelled")).toHaveTextContent("Cancelado");

    // Filtro Cancelados excluye Incompletos (ciclando vía conmutador Estado: Todos -> Confirmados -> Cancelados)
    const statusToggle = screen.getByRole("button", { name: /Estado: Todos/i });
    fireEvent.click(statusToggle); // Confirmados
    fireEvent.click(statusToggle); // Cancelados
    expect(statusToggle).toHaveTextContent("Cancelados");
    expect(document.querySelector('[data-appointment-id="apt-cancelled"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-abandoned"]')).toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-expired"]')).toBeNull();

    // Filtro Incompletos muestra solo incompletos (Cancelados -> Completados -> Ausentes -> Incompletos)
    fireEvent.click(statusToggle); // Completados
    fireEvent.click(statusToggle); // Ausentes
    fireEvent.click(statusToggle); // Incompletos
    expect(statusToggle).toHaveTextContent("Incompletos");
    expect(document.querySelector('[data-appointment-id="apt-abandoned"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-expired"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-cancelled"]')).toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-confirmed"]')).toBeNull();
  });

  it("ADMIN ve celular y email en la tarjeta mobile (isMobileCard) de V2Appointments para registros Incompleto", () => {
    const today = businessDateToday();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width: 639px"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    mocks.appointments = [
      makeAppointment({
        id: "apt-mob-inc",
        name: "Valentín Mobile",
        phone: "+54 9 11 3333-7777",
        email: "valentin@example.com",
        date: today,
        time: "15:00",
        statusCode: "CANCELLED",
        cancellationReason: "HOLD_ABANDONED",
        depositPaid: false,
      }),
    ];

    render(<V2Appointments />);

    const card = document.querySelector('[data-appointment-id="apt-mob-inc"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.className).toContain("v2-appointment--clean-mobile");
    expect(card.querySelector(".v2-status-incomplete")).toHaveTextContent("Incompleto");
    expect(within(card).getByRole("link", { name: /3333[\s-]7777/i })).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "valentin@example.com" })).toBeInTheDocument();
    expect(within(card).getByText("Sin notificaciones: no llegó a reservar")).toBeInTheDocument();
  });

  it("BARBER no ve registros Incompleto ni el estado Incompletos en V2Appointments, mientras MANAGER y ADMIN sí", () => {
    const today = businessDateToday();
    const incompleteApt = makeAppointment({
      id: "apt-inc-hidden",
      name: "Oculto Incompleto",
      date: today,
      time: "10:00",
      statusCode: "CANCELLED",
      cancellationReason: "HOLD_ABANDONED",
      depositPaid: false,
    });
    const confirmedApt = makeAppointment({
      id: "apt-conf-visible",
      name: "Visible Confirmado",
      date: today,
      time: "11:00",
      statusCode: "CONFIRMED",
      depositPaid: true,
    });

    // BARBER: oculta Incompletos y el ciclo vuelve a Todos después de Ausentes
    mocks.role = "BARBER";
    mocks.barberId = "barber-1";
    mocks.appointments = [incompleteApt, confirmedApt];

    const barberRender = render(<V2Appointments />);
    expect(document.querySelector('[data-appointment-id="apt-conf-visible"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-inc-hidden"]')).toBeNull();
    const barberStatusBtn = screen.getByRole("button", { name: /Estado: Todos/i });
    const seenBarberLabels: string[] = [];
    for (let i = 0; i < 6; i++) {
      seenBarberLabels.push(barberStatusBtn.textContent?.trim() ?? "");
      fireEvent.click(barberStatusBtn);
    }
    expect(seenBarberLabels).not.toContain("Incompletos");
    barberRender.unmount();

    // MANAGER: ve Incompletos en V2Appointments
    mocks.role = "MANAGER";
    mocks.barberId = null;
    mocks.appointments = [incompleteApt, confirmedApt];

    const managerRender = render(<V2Appointments />);
    expect(document.querySelector('[data-appointment-id="apt-conf-visible"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-inc-hidden"]')).not.toBeNull();
    managerRender.unmount();

    const homeRender = render(<V2Home />);
    const turnosMetric = screen.getByText("Turnos").closest("article");
    expect(turnosMetric).toHaveTextContent("1");
    homeRender.unmount();
  });

  it("V2Home excluye intentos incompletos del contador Turnos del día para ADMIN", () => {
    const today = businessDateToday();
    mocks.role = "ADMIN";
    mocks.barberId = null;
    mocks.appointments = [
      makeAppointment({ id: "inc-1", date: today, statusCode: "CANCELLED", cancellationReason: "HOLD_ABANDONED", depositPaid: false }),
      makeAppointment({ id: "conf-1", date: today, statusCode: "CONFIRMED", depositPaid: true }),
    ];

    render(<V2Home />);

    const turnosMetric = screen.getByText("Turnos").closest("article");
    expect(turnosMetric).toHaveTextContent("1");
  });
});

describe("Agenda Mobile (admin-mobile-appointments.tsx): ADMIN-only Incompleto, contacto, KPIs y filtros", () => {
  beforeEach(() => {
    mocks.role = "ADMIN";
    mocks.barberId = null;
    mocks.readRealAppointments.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("ADMIN: excluye Incompletos de Todos/Cancelados, muestra celular y email, filtra por Incompletos y oculta envío de mail", async () => {
    const today = businessDateToday();
    mocks.readRealAppointments.mockResolvedValue([
      makeAppointment({
        id: "m-inc",
        name: "Tomás Incompleto",
        phone: "+54 9 11 6666-1111",
        email: "tomas.incompleto@example.com",
        date: today,
        time: "10:00",
        statusCode: "CANCELLED",
        cancellationReason: "HOLD_ABANDONED",
        depositPaid: false,
      }),
      makeAppointment({
        id: "m-can",
        name: "Carla Cancelada",
        date: today,
        time: "11:00",
        statusCode: "CANCELLED",
        cancellationReason: "CLIENT_CANCELLED",
        depositPaid: true,
      }),
      makeAppointment({
        id: "m-conf",
        name: "Mateo Confirmado",
        date: today,
        time: "12:00",
        statusCode: "CONFIRMED",
        depositPaid: true,
      }),
    ]);

    render(<AdminMobileAppointments />);

    await waitFor(() => {
      expect(screen.getByText("Tomás Incompleto")).toBeInTheDocument();
    });

    // KPI Todos = 2 (excluye incompleto), Cancelados = 1 (excluye incompleto)
    const summarySection = screen.getByLabelText("Resumen de turnos");
    const allCard = within(summarySection).getByRole("button", { name: /Todos/i });
    const cancelledCard = within(summarySection).getByRole("button", { name: /Cancelados/i });
    expect(allCard).toHaveTextContent("2");
    expect(cancelledCard).toHaveTextContent("1");

    // Tarjeta Incompleto tiene badge Incompleto, motivo, celular, email y sin botón Enviar mail
    const incArticle = screen.getByText("Tomás Incompleto").closest("article") as HTMLElement;
    expect(within(incArticle).getByText("Incompleto")).toBeInTheDocument();
    expect(within(incArticle).getByText("Abandonó antes de pagar la seña")).toBeInTheDocument();
    expect(within(incArticle).getByRole("link", { name: /6666-1111/i })).toBeInTheDocument();
    expect(within(incArticle).getByRole("link", { name: "tomas.incompleto@example.com" })).toBeInTheDocument();
    expect(within(incArticle).getByText("Sin notificaciones: no llegó a reservar")).toBeInTheDocument();
    expect(within(incArticle).queryByRole("button", { name: /Enviar/i })).toBeNull();

    // Filtrar por Cancelados excluye Incompleto
    fireEvent.click(cancelledCard);
    expect(screen.getByText("Carla Cancelada")).toBeInTheDocument();
    expect(screen.queryByText("Tomás Incompleto")).toBeNull();

    // Filtrar por Incompletos en el select muestra solo Tomás Incompleto
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    expect(within(statusSelect).getByRole("option", { name: "Incompletos" })).toBeInTheDocument();
    fireEvent.change(statusSelect, { target: { value: "INCOMPLETE" } });
    expect(screen.getByText("Tomás Incompleto")).toBeInTheDocument();
    expect(screen.queryByText("Carla Cancelada")).toBeNull();
    expect(screen.queryByText("Mateo Confirmado")).toBeNull();
  });

  it("BARBER y MANAGER no ven Incompletos, ni la opción Incompletos ni el subtítulo de incompletos en AdminMobileAppointments", async () => {
    const today = businessDateToday();
    const list = [
      makeAppointment({
        id: "m-inc-hidden",
        name: "Incompleto Oculto",
        date: today,
        time: "10:00",
        statusCode: "CANCELLED",
        cancellationReason: "PAYMENT_EXPIRED",
        depositPaid: false,
      }),
      makeAppointment({
        id: "m-conf-visible",
        name: "Confirmado Visible",
        date: today,
        time: "11:00",
        statusCode: "CONFIRMED",
        depositPaid: true,
      }),
    ];

    for (const roleCase of [
      { role: "BARBER" as const, barberId: "barber-1" },
      { role: "MANAGER" as const, barberId: null },
    ]) {
      mocks.role = roleCase.role;
      mocks.barberId = roleCase.barberId;
      mocks.readRealAppointments.mockResolvedValue(list);

      const { unmount } = render(<AdminMobileAppointments />);

      await waitFor(() => {
        expect(screen.getByText("Confirmado Visible")).toBeInTheDocument();
      });

      expect(screen.queryByText("Incompleto Oculto")).toBeNull();
      expect(screen.queryByText(/incompleto/i)).toBeNull();
      const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
      expect(within(statusSelect).queryByRole("option", { name: "Incompletos" })).toBeNull();
      unmount();
    }
  });
});

describe("notificaciones dentro de Turnos y detalle de intento en Incompletos", () => {
  beforeEach(() => {
    mocks.role = "ADMIN";
    mocks.barberId = null;
    mocks.appointments = [];
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("formatea el horario del intento en AR y traduce el último código de Payway", () => {
    const today = businessDateToday();
    const details = formatIncompleteCheckoutDetails({
      date: today,
      createdAt: `${today}T15:20:00.000Z`, // 12:20 hs en America/Argentina/Buenos_Aires (UTC-3)
      cancellationReason: "PAYMENT_EXPIRED",
      latestPaymentAttempt: {
        state: "REJECTED",
        provider: "PAYWAY",
        providerStatus: "rejected",
        providerCode: "57",
        createdAt: `${today}T15:22:00.000Z`,
      },
    });

    expect(details.reasonText).toBe("Sesión de pago vencida (7 min)");
    expect(details.attemptTimeText).toBe("Intento: 12:22 hs");
    expect(details.paywaySummaryText).toBe(
      "Payway: Tu banco o billetera no habilitó esta operación. (Cód: 57)",
    );
  });

  it("formatea intentos de Talo (talo_expired) con etiqueta Talo y no como tarjeta vencida de Payway", () => {
    const today = businessDateToday();
    const details = formatIncompleteCheckoutDetails({
      date: today,
      createdAt: `${today}T11:45:00.000Z`,
      cancellationReason: "PAYMENT_EXPIRED",
      latestPaymentAttempt: {
        state: "REJECTED",
        provider: "TALO",
        providerStatus: "expired",
        providerCode: "talo_expired",
        createdAt: `${today}T11:46:00.000Z`,
      },
    });

    expect(details.reasonText).toBe("Sesión de pago vencida (7 min)");
    expect(details.attemptTimeText).toBe("Intento: 08:46 hs");
    expect(details.paywaySummaryText).toBe(
      "Talo: La transferencia venció sin acreditarse. (Cód: talo_expired)",
    );
  });

  it("muestra horario del intento y motivo Payway en la tarjeta de incompletos de V2Appointments", async () => {
    const today = businessDateToday();
    mocks.appointments = [
      makeAppointment({
        id: "apt-inc-pw",
        name: "Marcos Prepaga",
        date: today,
        time: "18:00",
        statusCode: "CANCELLED",
        cancellationReason: "PAYMENT_EXPIRED",
        depositPaid: false,
        createdAt: `${today}T15:15:00.000Z`,
        latestPaymentAttempt: {
          state: "REJECTED",
          provider: "PAYWAY",
          providerCode: "57",
          createdAt: `${today}T15:20:00.000Z`,
        },
      }),
    ];

    render(<V2Appointments />);

    expect(await screen.findByText("Marcos Prepaga")).toBeInTheDocument();
    expect(screen.getByText(/Intento: 12:20 hs/)).toBeInTheDocument();
    expect(
      screen.getByText("Payway: Tu banco o billetera no habilitó esta operación. (Cód: 57)"),
    ).toBeInTheDocument();
  });

  it("reacciona a kani:focus-appointment estando ya montado en Turnos (cambia fecha, limpia estado y hace scroll)", async () => {
    const today = businessDateToday();
    const targetDay = "2026-12-15";
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    mocks.appointments = [
      makeAppointment({
        id: "apt-today",
        name: "Turno Hoy",
        date: today,
        time: "10:00",
        statusCode: "CONFIRMED",
      }),
      makeAppointment({
        id: "apt-notif-target",
        name: "Turno Notificado",
        date: targetDay,
        time: "16:30",
        statusCode: "CANCELLED",
      }),
    ];

    render(<V2Appointments />);

    // Cambiar filtro de estado a CONFIRMED para simular que el turno destino estaría oculto
    fireEvent.click(screen.getByRole("button", { name: /Estado: Todos/i }));
    expect(screen.queryByText("Turno Notificado")).toBeNull();

    // Disparar click de notificación estando ya dentro de Turnos
    window.dispatchEvent(
      new CustomEvent("kani:focus-appointment", {
        detail: { appointmentId: "apt-notif-target", date: targetDay },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("Turno Notificado")).toBeInTheDocument();
    });

    const card = document.querySelector('[data-appointment-id="apt-notif-target"]');
    expect(card?.className).toContain("v2-appointment--highlighted");

    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });
  });
});

