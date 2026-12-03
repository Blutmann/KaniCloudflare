import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, businessDateToday } from "@/lib/kani-mobile-appointments";

type TestAppointment = {
  id: string;
  barberId: string;
  date: string;
  statusCode: "PENDING" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
  time: string;
  endTime?: string;
  name: string;
  phone: string;
  serviceName: string;
  barber: string;
};

const mocks = vi.hoisted(() => ({
  appointments: [] as TestAppointment[],
  barberId: "ALL",
  setBarberId: vi.fn(),
  refresh: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: { role: "ADMIN", barber_id: null, active: true, display_name: "Admin" },
    barbers: [
      { id: "b1", name: "Lautaro" },
      { id: "b2", name: "Gonzalo" },
    ],
  }),
}));

vi.mock("@/components/kani/v2/data", () => ({
  useV2: () => ({
    barberId: mocks.barberId,
    setBarberId: mocks.setBarberId,
    barbers: [],
    depositSupported: true,
    refresh: mocks.refresh,
    appointments: mocks.appointments,
  }),
}));

vi.mock("@/lib/kani-appointments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-appointments")>();
  return {
    ...actual,
    updateRealAppointmentStatus: vi.fn(),
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

import {
  V2Appointments,
  nextQuickbarPeriod,
  nextQuickbarStatus,
  quickbarPeriodLabel,
  quickbarStatusLabel,
} from "@/components/kani/v2/agenda";

afterEach(() => {
  cleanup();
  window.localStorage?.clear();
  mocks.appointments = [];
  mocks.barberId = "ALL";
  vi.clearAllMocks();
});

describe("Turnos Quickbar V2 — 3 controles ([Período] [Estado] [Filtros])", () => {
  it("cycles period and status helpers cleanly and returns custom selections to cycle start", () => {
    expect(nextQuickbarPeriod("TODAY")).toBe("TOMORROW");
    expect(nextQuickbarPeriod("TOMORROW")).toBe("THIS_WEEK");
    expect(nextQuickbarPeriod("THIS_WEEK")).toBe("TODAY");
    expect(nextQuickbarPeriod("NEXT_10_DAYS")).toBe("TODAY");
    expect(nextQuickbarPeriod("PREVIOUS_MONTH")).toBe("TODAY");
    expect(nextQuickbarPeriod("DATE")).toBe("TODAY");
    expect(nextQuickbarPeriod("CUSTOM")).toBe("TODAY");

    expect(quickbarPeriodLabel("TODAY", "2026-12-03")).toBe("Hoy");
    expect(quickbarPeriodLabel("TOMORROW", "2026-12-03")).toBe("Mañana");
    expect(quickbarPeriodLabel("THIS_WEEK", "2026-12-03")).toBe("Semana");
    expect(quickbarPeriodLabel("NEXT_10_DAYS", "2026-12-03")).toBe("10 días");
    expect(quickbarPeriodLabel("PREVIOUS_MONTH", "2026-12-03")).toBe("Noviembre 2026");
    expect(quickbarPeriodLabel("DATE", "2026-12-03")).toBe("Fecha exacta");
    expect(quickbarPeriodLabel("CUSTOM", "2026-12-03")).toBe("Rango personalizado");

    expect(nextQuickbarStatus("CONFIRMED")).toBe("CANCELLED");
    expect(nextQuickbarStatus("CANCELLED")).toBe("ALL");
    expect(nextQuickbarStatus("ALL")).toBe("CONFIRMED");
    expect(nextQuickbarStatus("COMPLETED")).toBe("CONFIRMED");
    expect(nextQuickbarStatus("NO_SHOW")).toBe("CONFIRMED");
    expect(nextQuickbarStatus("INCOMPLETE")).toBe("CONFIRMED");

    expect(quickbarStatusLabel("CONFIRMED")).toBe("Confirmados");
    expect(quickbarStatusLabel("CANCELLED")).toBe("Cancelados");
    expect(quickbarStatusLabel("ALL")).toBe("Todos");
    expect(quickbarStatusLabel("COMPLETED")).toBe("Completados");
    expect(quickbarStatusLabel("NO_SHOW")).toBe("Ausentes");
    expect(quickbarStatusLabel("INCOMPLETE")).toBe("Incompletos");
  });

  it("unifies Estado select labels in plural (Todos, Confirmados, Completados, Ausentes, Cancelados, Incompletos)", () => {
    render(<V2Appointments />);
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    const optionTexts = Array.from(statusSelect.options).map((o) => o.text);
    expect(optionTexts).toEqual([
      "Todos",
      "Confirmados",
      "Completados",
      "Ausentes",
      "Cancelados",
      "Incompletos",
    ]);
  });

  it("defaults to Confirmados, cycles Confirmados -> Cancelados -> Todos -> Confirmados, and filters rows accordingly", () => {
    const today = businessDateToday();
    mocks.appointments = [
      {
        id: "apt-conf",
        barberId: "b1",
        date: today,
        statusCode: "CONFIRMED",
        time: "15:00",
        name: "Cliente Confirmado",
        phone: "+54 9 11 1111-1111",
        serviceName: "Corte",
        barber: "Lautaro",
      },
      {
        id: "apt-comp",
        barberId: "b1",
        date: today,
        statusCode: "COMPLETED",
        time: "11:00",
        name: "Cliente Completado",
        phone: "+54 9 11 2222-2222",
        serviceName: "Barba",
        barber: "Lautaro",
      },
      {
        id: "apt-canc",
        barberId: "b1",
        date: today,
        statusCode: "CANCELLED",
        time: "12:00",
        name: "Cliente Cancelado",
        phone: "+54 9 11 3333-3333",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    render(<V2Appointments />);

    // Default status is CONFIRMED (shows only Confirmados, hides Completados/Cancelados)
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    expect(statusSelect.value).toBe("CONFIRMED");

    const statusToggle = screen.getByRole("button", { name: /Estado: Confirmados/i });
    expect(statusToggle).toHaveTextContent("Confirmados");
    expect(statusToggle).toHaveClass(
      "v2-quickbar-toggle",
      "v2-quickbar-status-toggle",
      "is-confirmed",
    );
    expect(screen.getByText("Cliente Confirmado")).toBeInTheDocument();
    expect(screen.queryByText("Cliente Completado")).toBeNull();
    expect(screen.queryByText("Cliente Cancelado")).toBeNull();

    // 1st click: Confirmados -> Cancelados
    fireEvent.click(statusToggle);
    expect(statusSelect.value).toBe("CANCELLED");
    expect(statusToggle).toHaveTextContent("Cancelados");
    expect(statusToggle).toHaveClass("is-cancelled");
    expect(screen.getByText("Cliente Cancelado")).toBeInTheDocument();
    expect(screen.queryByText("Cliente Confirmado")).toBeNull();

    // 2nd click: Cancelados -> Todos
    fireEvent.click(statusToggle);
    expect(statusSelect.value).toBe("ALL");
    expect(statusToggle).toHaveTextContent("Todos");
    expect(statusToggle).toHaveClass("is-all");
    expect(screen.getByText("Cliente Confirmado")).toBeInTheDocument();
    expect(screen.getByText("Cliente Completado")).toBeInTheDocument();
    expect(screen.getByText("Cliente Cancelado")).toBeInTheDocument();

    // 3rd click: Todos -> Confirmados
    fireEvent.click(statusToggle);
    expect(statusSelect.value).toBe("CONFIRMED");
    expect(statusToggle).toHaveTextContent("Confirmados");
    expect(statusToggle).toHaveClass("is-confirmed");
  });

  it("syncs bidirectionally with Filtros -> Estado and Filtros -> Período dropdowns", () => {
    const today = businessDateToday();
    mocks.appointments = [
      {
        id: "apt-comp",
        barberId: "b1",
        date: today,
        statusCode: "COMPLETED",
        time: "10:00",
        name: "Turno Cobrado",
        phone: "+54 9 11 4444-4444",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    render(<V2Appointments />);
    const statusSelect = screen.getByLabelText("Estado") as HTMLSelectElement;
    const statusToggle = screen.getByRole("button", { name: /Estado:/i });
    const periodSelect = screen.getByLabelText("Período") as HTMLSelectElement;
    const periodToggle = screen.getByRole("button", { name: /Período:/i });

    // Status sync: Completed -> Ausentes -> tap returns to Confirmados
    fireEvent.change(statusSelect, { target: { value: "COMPLETED" } });
    expect(statusToggle).toHaveTextContent("Completados");
    expect(statusToggle).toHaveClass("is-custom");
    expect(screen.getByText("Turno Cobrado")).toBeInTheDocument();

    fireEvent.change(statusSelect, { target: { value: "NO_SHOW" } });
    expect(statusToggle).toHaveTextContent("Ausentes");
    expect(statusToggle).toHaveClass("is-custom");

    fireEvent.click(statusToggle);
    expect(statusSelect.value).toBe("CONFIRMED");
    expect(statusToggle).toHaveTextContent("Confirmados");
    expect(statusToggle).toHaveClass("is-confirmed");

    // Period sync: Custom range / Previous month -> reflects label -> tap returns to Hoy
    fireEvent.change(periodSelect, { target: { value: "CUSTOM" } });
    expect(periodToggle).toHaveTextContent("Rango personalizado");
    expect(periodToggle).toHaveClass("is-custom");

    fireEvent.change(periodSelect, { target: { value: "DATE" } });
    expect(periodToggle).toHaveTextContent("Fecha exacta");
    expect(periodToggle).toHaveClass("is-custom");

    fireEvent.click(periodToggle);
    expect(periodSelect.value).toBe("TODAY");
    expect(periodToggle).toHaveTextContent("Hoy");
    expect(periodToggle).toHaveClass("is-cycle");
  });

  it("renders exactly 3 controls in quickbar (Period toggle, Status toggle, icon-only Filtros) and cycles Hoy -> Mañana -> Semana -> Hoy", () => {
    const today = businessDateToday();
    const tomorrow = addCalendarDays(today, 1);
    mocks.appointments = [
      {
        id: "apt-tmrw",
        barberId: "b1",
        date: tomorrow,
        statusCode: "CONFIRMED",
        time: "16:00",
        name: "Cliente Mañana",
        phone: "+54 9 11 5555-5555",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    const { container } = render(<V2Appointments />);

    const quickbar = container.querySelector(".v2-admin-filter-quickbar");
    expect(quickbar).toBeInTheDocument();
    expect(quickbar?.querySelectorAll("button")).toHaveLength(3);

    const periodToggle = screen.getByRole("button", { name: /Período:/i });
    const filtrosBtn = screen.getByRole("button", { name: "Filtros" });
    expect(filtrosBtn).toHaveClass("v2-filter-toggle-icon-only");
    expect(filtrosBtn.textContent?.trim()).toBe("");
    expect(filtrosBtn).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".v2-admin-filter-collapsible")).toHaveClass("is-collapsed");

    // Default NEXT_10_DAYS -> tap enters cycle at Hoy -> Mañana -> Semana -> Hoy
    expect(periodToggle).toHaveTextContent("10 días");
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent("Hoy");
    expect((screen.getByLabelText("Período") as HTMLSelectElement).value).toBe("TODAY");

    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent("Mañana");
    expect((screen.getByLabelText("Período") as HTMLSelectElement).value).toBe("TOMORROW");
    expect((screen.getByLabelText("Fecha") as HTMLInputElement).value).toBe(tomorrow);
    expect(screen.getByText("Cliente Mañana")).toBeInTheDocument();

    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent("Semana");
    expect((screen.getByLabelText("Período") as HTMLSelectElement).value).toBe("THIS_WEEK");

    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent("Hoy");
    expect((screen.getByLabelText("Período") as HTMLSelectElement).value).toBe("TODAY");

    // Clicking Filtros toggles expanded panel
    fireEvent.click(filtrosBtn);
    expect(filtrosBtn).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".v2-admin-filter-collapsible")).not.toHaveClass("is-collapsed");
  });

  it('shows actionable "Ver todos los turnos" button in empty state when Confirmados = 0 and switches to Todos in 1 tap', () => {
    const today = businessDateToday();
    mocks.appointments = [
      {
        id: "apt-done",
        barberId: "b1",
        date: today,
        statusCode: "COMPLETED",
        time: "10:00",
        name: "Cliente Ya Cobrado",
        phone: "+54 9 11 6666-6666",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    render(<V2Appointments />);

    // Default Confirmados has 0 rows -> actionable empty state appears
    expect(screen.queryByText("Cliente Ya Cobrado")).toBeNull();
    const viewAllBtn = screen.getByRole("button", { name: "Ver todos los turnos" });
    expect(viewAllBtn).toBeInTheDocument();

    // Clicking switches status to ALL and reveals the completed appointment
    fireEvent.click(viewAllBtn);
    expect((screen.getByLabelText("Estado") as HTMLSelectElement).value).toBe("ALL");
    expect(screen.getByText("Cliente Ya Cobrado")).toBeInTheDocument();
  });

  it("enforces balanced 3-control quickbar, comfortable touch height, semantic tones, and 1:1 icon-only Filtros button in v2.css", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-toggle");
    expect(v2Css).toContain("flex: 1 1 0 !important;");
    expect(v2Css).toContain("min-height: 40px !important;");
    expect(v2Css).toContain("min-height: 38px !important;");
    expect(v2Css).toContain(".v2-quickbar-period-toggle.is-cycle");
    expect(v2Css).toContain(".v2-quickbar-period-toggle.is-custom");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-confirmed");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-cancelled");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-all");
    expect(v2Css).toContain(".v2-filter-toggle-btn.v2-filter-toggle-icon-only");
    expect(v2Css).toContain("aspect-ratio: 1 / 1 !important;");
  });
});
