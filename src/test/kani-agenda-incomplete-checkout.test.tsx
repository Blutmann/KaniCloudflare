import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    user: { id: "admin-1", email: "admin@kanibarber.com" },
    barbers: [{ id: "barber-1", name: "Lautaro" }],
    profile: { role: "ADMIN", barber_id: null, display_name: "Admin", active: true },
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

describe("Agenda Desktop V2 (agenda.tsx): Incompleto vs Cancelado, filtros, notificaciones y KPI", () => {
  beforeEach(() => {
    window.localStorage?.clear?.();
    mocks.appointments = [];
    mocks.refresh.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it("muestra badge Incompleto con motivo legible, oculta pastillas WhatsApp/Email Pendiente y separa filtros Cancelado vs Incompletos", () => {
    const today = businessDateToday();
    const abandoned = makeAppointment({
      id: "apt-abandoned",
      name: "Lucas Abandono",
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

    // Tarjeta PAYMENT_EXPIRED
    const expiredCard = document.querySelector('[data-appointment-id="apt-expired"]') as HTMLElement;
    expect(expiredCard).not.toBeNull();
    expect(expiredCard.querySelector(".v2-status-incomplete")).toHaveTextContent("Incompleto");
    expect(within(expiredCard).getByText("Sesión de pago vencida (7 min)")).toBeInTheDocument();

    // Tarjeta Cancelado real mantiene badge Cancelado
    const cancelledCard = document.querySelector('[data-appointment-id="apt-cancelled"]') as HTMLElement;
    expect(cancelledCard).not.toBeNull();
    expect(cancelledCard.querySelector(".v2-status-cancelled")).toHaveTextContent("Cancelado");

    // Filtro Cancelado excluye Incompletos
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    fireEvent.change(statusSelect, { target: { value: "CANCELLED" } });
    expect(document.querySelector('[data-appointment-id="apt-cancelled"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-abandoned"]')).toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-expired"]')).toBeNull();

    // Filtro Incompletos muestra solo incompletos
    fireEvent.change(statusSelect, { target: { value: "INCOMPLETE" } });
    expect(document.querySelector('[data-appointment-id="apt-abandoned"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-expired"]')).not.toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-cancelled"]')).toBeNull();
    expect(document.querySelector('[data-appointment-id="apt-confirmed"]')).toBeNull();
  });

  it("V2Home excluye intentos incompletos del contador Turnos del día", () => {
    const today = businessDateToday();
    mocks.appointments = [
      makeAppointment({ id: "inc-1", date: today, statusCode: "CANCELLED", cancellationReason: "HOLD_ABANDONED", depositPaid: false }),
      makeAppointment({ id: "conf-1", date: today, statusCode: "CONFIRMED", depositPaid: true }),
    ];

    render(<V2Home />);

    const turnosMetric = screen.getByText("Turnos").closest("article");
    expect(turnosMetric).toHaveTextContent("1");
  });
});

describe("Agenda Mobile (admin-mobile-appointments.tsx): Incompleto, KPIs y filtros", () => {
  beforeEach(() => {
    mocks.readRealAppointments.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("excluye Incompletos de los contadores Todos/Cancelados, filtra por Incompletos y oculta acciones de envío de mail", async () => {
    const today = businessDateToday();
    mocks.readRealAppointments.mockResolvedValue([
      makeAppointment({
        id: "m-inc",
        name: "Tomás Incompleto",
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

    // Tarjeta Incompleto tiene badge Incompleto, motivo y sin botón Enviar mail
    const incArticle = screen.getByText("Tomás Incompleto").closest("article") as HTMLElement;
    expect(within(incArticle).getByText("Incompleto")).toBeInTheDocument();
    expect(within(incArticle).getByText("Abandonó antes de pagar la seña")).toBeInTheDocument();
    expect(within(incArticle).getByText("Sin notificaciones: no llegó a reservar")).toBeInTheDocument();
    expect(within(incArticle).queryByRole("button", { name: /Enviar/i })).toBeNull();

    // Filtrar por Cancelados excluye Incompleto
    fireEvent.click(cancelledCard);
    expect(screen.getByText("Carla Cancelada")).toBeInTheDocument();
    expect(screen.queryByText("Tomás Incompleto")).toBeNull();

    // Filtrar por Incompletos en el select muestra solo Tomás Incompleto
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    fireEvent.change(statusSelect, { target: { value: "INCOMPLETE" } });
    expect(screen.getByText("Tomás Incompleto")).toBeInTheDocument();
    expect(screen.queryByText("Carla Cancelada")).toBeNull();
    expect(screen.queryByText("Mateo Confirmado")).toBeNull();
  });
});
