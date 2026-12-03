import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, businessDateToday } from "@/lib/kani-mobile-appointments";

type TestAppointment = {
  id: string;
  barberId: string;
  date: string;
  statusCode: "PENDING" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
  cancellationReason?: string | null;
  depositPaid?: boolean;
  time: string;
  endTime?: string;
  name: string;
  phone: string;
  serviceName: string;
  barber: string;
};

const mocks = vi.hoisted(() => ({
  role: "ADMIN" as "ADMIN" | "MANAGER" | "BARBER",
  staffBarberId: null as string | null,
  appointments: [] as TestAppointment[],
  barberId: "ALL",
  setBarberId: vi.fn((next: string) => {
    mocks.barberId = next;
  }),
  refresh: vi.fn().mockResolvedValue(undefined),
  barbers: [
    { id: "b-lau", name: "Lautaro" },
    { id: "b-gon", name: "Gonzalo" },
    { id: "b-val", name: "Valentín" },
    { id: "b-fra", name: "Franco" },
  ],
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: {
      role: mocks.role,
      barber_id: mocks.staffBarberId,
      active: true,
      display_name: "Staff",
    },
    barbers: mocks.barbers,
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
  formatQuickbarBarberCode,
  nextQuickbarBarberId,
  nextQuickbarPeriod,
  nextQuickbarStatus,
  quickbarPeriodLabel,
  quickbarStatusLabel,
} from "@/components/kani/v2/agenda";
import { statusLabels } from "@/components/kani/v2/shared";

afterEach(() => {
  cleanup();
  window.localStorage?.clear();
  mocks.role = "ADMIN";
  mocks.staffBarberId = null;
  mocks.appointments = [];
  mocks.barberId = "ALL";
  vi.clearAllMocks();
});

describe("Turnos Quickbar Unificada — [Período] [📅] [↑↓ Estado] [Barbero?]", () => {
  it("cycles period, status by role, and barbers (3-letter codes) with compact date/month/range labels", () => {
    expect(nextQuickbarPeriod("TODAY")).toBe("TOMORROW");
    expect(nextQuickbarPeriod("TOMORROW")).toBe("THIS_WEEK");
    expect(nextQuickbarPeriod("THIS_WEEK")).toBe("NEXT_10_DAYS");
    expect(nextQuickbarPeriod("NEXT_10_DAYS")).toBe("TODAY");
    expect(nextQuickbarPeriod("PREVIOUS_MONTH")).toBe("TODAY");
    expect(nextQuickbarPeriod("DATE")).toBe("TODAY");
    expect(nextQuickbarPeriod("CUSTOM")).toBe("TODAY");

    expect(quickbarPeriodLabel("TODAY", "2026-12-03")).toBe("Hoy");
    expect(quickbarPeriodLabel("TOMORROW", "2026-12-03")).toBe("Mañana");
    expect(quickbarPeriodLabel("THIS_WEEK", "2026-12-03")).toBe("Semana");
    expect(quickbarPeriodLabel("NEXT_10_DAYS", "2026-12-03")).toBe("10 días");
    expect(quickbarPeriodLabel("THIS_MONTH", "2026-12-03")).toBe("Dic 26");
    expect(quickbarPeriodLabel("PREVIOUS_MONTH", "2026-12-03")).toBe("Nov 26");
    expect(quickbarPeriodLabel("DATE", "2026-12-03", "2026-12-05")).toBe("05 Dic");
    expect(quickbarPeriodLabel("CUSTOM", "2026-12-03", undefined, "2026-12-04", "2026-12-12")).toBe(
      "04-12 Dic",
    );
    expect(quickbarPeriodLabel("CUSTOM", "2026-12-03", undefined, "2026-11-28", "2026-12-03")).toBe(
      "28 Nov-03 Dic",
    );

    // Operator (ADMIN/MANAGER) includes Incompletos
    expect(nextQuickbarStatus("ALL", true)).toBe("CONFIRMED");
    expect(nextQuickbarStatus("CONFIRMED", true)).toBe("CANCELLED");
    expect(nextQuickbarStatus("CANCELLED", true)).toBe("COMPLETED");
    expect(nextQuickbarStatus("COMPLETED", true)).toBe("NO_SHOW");
    expect(nextQuickbarStatus("NO_SHOW", true)).toBe("INCOMPLETE");
    expect(nextQuickbarStatus("INCOMPLETE", true)).toBe("ALL");

    // BARBER omits Incompletos
    expect(nextQuickbarStatus("NO_SHOW", false)).toBe("ALL");

    expect(quickbarStatusLabel("ALL")).toBe("Todos");
    expect(quickbarStatusLabel("CONFIRMED")).toBe("Confirmados");
    expect(quickbarStatusLabel("CANCELLED")).toBe("Cancelados");
    expect(quickbarStatusLabel("COMPLETED")).toBe("Completados");
    expect(quickbarStatusLabel("NO_SHOW")).toBe("Ausentes");
    expect(quickbarStatusLabel("INCOMPLETE")).toBe("Incompletos");
    expect(statusLabels.NO_SHOW).toBe("Ausente");

    // Barber cycle Todos -> Lauti -> Gonza -> Valen -> Fran -> Todos (+ 5-char fallback)
    const bList = [...mocks.barbers, { id: "b-seb", name: "Sebastián" }];
    expect(formatQuickbarBarberCode("ALL", bList)).toEqual({
      shortLabel: "Todos",
      fullName: "Todos los barberos",
    });
    expect(nextQuickbarBarberId("ALL", bList)).toBe("b-lau");
    expect(formatQuickbarBarberCode("b-lau", bList)).toEqual({
      shortLabel: "Lauti",
      fullName: "Lautaro",
    });
    expect(formatQuickbarBarberCode("b-gon", bList)).toEqual({
      shortLabel: "Gonza",
      fullName: "Gonzalo",
    });
    expect(formatQuickbarBarberCode("b-val", bList)).toEqual({
      shortLabel: "Valen",
      fullName: "Valentín",
    });
    expect(formatQuickbarBarberCode("b-fra", bList)).toEqual({
      shortLabel: "Fran",
      fullName: "Franco",
    });
    expect(formatQuickbarBarberCode("b-seb", bList)).toEqual({
      shortLabel: "Sebas",
      fullName: "Sebastián",
    });
    expect(nextQuickbarBarberId("b-seb", bList)).toBe("ALL");
  });

  it("renders 4 controls in order [📅] [Período] [↑↓ Estado] [Barbero] for ADMIN & MANAGER and 3 controls [📅] [Período] [↑↓ Estado] for BARBER", () => {
    const today = businessDateToday();
    mocks.appointments = [
      {
        id: "apt-conf",
        barberId: "b-lau",
        date: today,
        statusCode: "CONFIRMED",
        time: "15:00",
        name: "Cliente Confirmado",
        phone: "+54 9 11 1111-1111",
        serviceName: "Corte",
        barber: "Lautaro",
      },
      {
        id: "apt-noshow",
        barberId: "b-lau",
        date: today,
        statusCode: "NO_SHOW",
        time: "13:00",
        name: "Cliente Ausente",
        phone: "+54 9 11 4444-4444",
        serviceName: "Corte",
        barber: "Lautaro",
      },
      {
        id: "apt-inc",
        barberId: "b-lau",
        date: today,
        statusCode: "CANCELLED",
        cancellationReason: "HOLD_ABANDONED",
        depositPaid: false,
        time: "14:00",
        name: "Cliente Incompleto",
        phone: "+54 9 11 5555-5555",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    // 1. ADMIN & MANAGER see 4 controls in exact order: [📅] [Período] [↑↓ Estado] [Barbero]
    for (const role of ["ADMIN", "MANAGER"] as const) {
      mocks.role = role;
      mocks.staffBarberId = null;
      mocks.barberId = "ALL";
      const { container, unmount } = render(<V2Appointments />);

      expect(container.querySelector(".v2-admin-filter-collapsible")).toBeNull();
      const quickbar = container.querySelector(".v2-admin-filter-quickbar");
      const buttons = Array.from(quickbar?.querySelectorAll("button") ?? []);
      expect(buttons).toHaveLength(4);
      expect(buttons[0]).toHaveClass("v2-quickbar-date-btn");
      expect(buttons[1]).toHaveClass("v2-quickbar-period-toggle");
      expect(buttons[2]).toHaveClass("v2-quickbar-status-toggle");
      expect(buttons[3]).toHaveClass("v2-quickbar-barber-toggle");

      // Period toggle has no calendar icon
      const periodBtn = screen.getByRole("button", { name: /Período: Hoy/i });
      expect(periodBtn).toHaveTextContent("Hoy");
      expect(periodBtn.querySelector(".lucide-calendar-days")).toBeNull();

      // Badge on NO_SHOW card uses singular "Ausente"
      const noShowCard = container.querySelector('[data-appointment-id="apt-noshow"]');
      expect(noShowCard?.querySelector(".v2-status-no_show")).toHaveTextContent("Ausente");

      // Barber toggle starts at Todos and cycles to Lauti
      const barberBtn = screen.getByRole("button", {
        name: "Filtrar por barbero: Todos los barberos",
      });
      expect(barberBtn).toHaveTextContent("Todos");
      expect(barberBtn).toHaveAttribute("title", "Todos los barberos");
      fireEvent.click(barberBtn);
      expect(mocks.setBarberId).toHaveBeenCalledWith("b-lau");

      // Status toggle cycles through all 6 operator states including Incompletos
      const statusBtn = screen.getByRole("button", { name: /Estado: Todos/i });
      expect(statusBtn).toHaveClass("is-all");
      expect(statusBtn.querySelector(".lucide-arrow-up-down")).toBeInTheDocument();

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Confirmados");
      expect(statusBtn).toHaveClass("is-confirmed");

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Cancelados");
      expect(statusBtn).toHaveClass("is-cancelled");

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Completados");
      expect(statusBtn).toHaveClass("is-completed");

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Ausentes");
      expect(statusBtn).toHaveClass("is-no-show");

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Incompletos");
      expect(statusBtn).toHaveClass("is-incomplete");
      expect(screen.getByText("Cliente Incompleto")).toBeInTheDocument();

      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Todos");
      expect(statusBtn).toHaveClass("is-all");

      unmount();
    }

    // 2. BARBER sees exactly 3 controls in order [📅] [Período] [↑↓ Estado] (no Barber, no Incompletos)
    mocks.role = "BARBER";
    mocks.staffBarberId = "b-lau";
    const { container } = render(<V2Appointments />);
    const barberQuickbar = container.querySelector(".v2-admin-filter-quickbar");
    const barberButtons = Array.from(barberQuickbar?.querySelectorAll("button") ?? []);
    expect(barberButtons).toHaveLength(3);
    expect(barberButtons[0]).toHaveClass("v2-quickbar-date-btn");
    expect(barberButtons[1]).toHaveClass("v2-quickbar-period-toggle");
    expect(barberButtons[2]).toHaveClass("v2-quickbar-status-toggle");
    expect(screen.queryByRole("button", { name: /Filtrar por barbero/i })).toBeNull();
    expect(screen.queryByText("Cliente Incompleto")).toBeNull();

    const barberStatusBtn = screen.getByRole("button", { name: /Estado: Todos/i });
    const labels: string[] = [];
    for (let i = 0; i < 6; i++) {
      labels.push(barberStatusBtn.textContent?.trim() ?? "");
      fireEvent.click(barberStatusBtn);
    }
    expect(labels).toEqual([
      "Todos",
      "Confirmados",
      "Cancelados",
      "Completados",
      "Ausentes",
      "Todos",
    ]);
  });

  it("opens 📅 modal for Día puntual, Mes, and Rango personalizado, closes with Esc or selection, and shows golden indicator dot", () => {
    const today = businessDateToday();
    const tomorrow = addCalendarDays(today, 1);
    const customStart = "2026-12-04";
    const customEnd = "2026-12-12";
    mocks.appointments = [
      {
        id: "apt-range",
        barberId: "b-lau",
        date: "2026-12-08",
        statusCode: "CONFIRMED",
        time: "16:00",
        name: "Cliente En Rango",
        phone: "+54 9 11 6666-6666",
        serviceName: "Corte",
        barber: "Lautaro",
      },
      {
        id: "apt-tmrw",
        barberId: "b-lau",
        date: tomorrow,
        statusCode: "CONFIRMED",
        time: "11:00",
        name: "Cliente Mañana",
        phone: "+54 9 11 7777-7777",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    render(<V2Appointments />);

    const dateBtn = screen.getByRole("button", { name: "Elegir fecha o rango" });
    expect(dateBtn).toHaveAttribute("aria-expanded", "false");
    expect(dateBtn.querySelector(".v2-quickbar-date-dot")).toBeNull();

    // Open and close with Escape
    fireEvent.click(dateBtn);
    expect(dateBtn).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Elegir fecha o rango")).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dateBtn).toHaveAttribute("aria-expanded", "false");

    // Open and select custom range (04-12 Dic)
    fireEvent.click(dateBtn);
    fireEvent.change(screen.getByLabelText("Fecha desde"), { target: { value: customStart } });
    fireEvent.change(screen.getByLabelText("Fecha hasta"), { target: { value: customEnd } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar rango" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dateBtn).toHaveClass("is-active");
    expect(dateBtn.querySelector(".v2-quickbar-date-dot")).toBeInTheDocument();
    const periodBtn = screen.getByRole("button", { name: /Período: 04-12 Dic/i });
    expect(periodBtn).toHaveTextContent("04-12 Dic");
    expect(screen.getByText("Cliente En Rango")).toBeInTheDocument();

    // Tapping Period toggle from custom range resets to Hoy and clears golden dot
    fireEvent.click(periodBtn);
    expect(periodBtn).toHaveTextContent("Hoy");
    expect(dateBtn.querySelector(".v2-quickbar-date-dot")).toBeNull();
  });

  it('shows actionable "Ver todos los turnos" button when filtered to Confirmados with 0 matches', () => {
    const today = businessDateToday();
    mocks.appointments = [
      {
        id: "apt-done",
        barberId: "b-lau",
        date: today,
        statusCode: "COMPLETED",
        time: "10:00",
        name: "Cliente Ya Cobrado",
        phone: "+54 9 11 8888-8888",
        serviceName: "Corte",
        barber: "Lautaro",
      },
    ];

    render(<V2Appointments />);
    expect(screen.getByText("Cliente Ya Cobrado")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Estado: Todos/i }));
    expect(screen.queryByText("Cliente Ya Cobrado")).toBeNull();

    const viewAllBtn = screen.getByRole("button", { name: "Ver todos los turnos" });
    fireEvent.click(viewAllBtn);
    expect(screen.getByRole("button", { name: /Estado: Todos/i })).toBeInTheDocument();
    expect(screen.getByText("Cliente Ya Cobrado")).toBeInTheDocument();
  });

  it("enforces squircle 10px controls, compact Period width, roomy Barber width, badge-identical tones, and invisible native date overlay in .v2-turnos-date-dialog", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    expect(v2Css).toContain("border-radius: 14px !important;");
    expect(v2Css).toContain("border-radius: 10px !important;");
    expect(v2Css).toContain(
      '[role="dialog"].v2-turnos-date-dialog input[type="date"].v2-reschedule-date-native',
    );
    expect(v2Css).toContain("min-width: 76px !important;");
    expect(v2Css).toContain("max-width: 88px !important;");
    expect(v2Css).toContain("min-width: 62px !important;");
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-date-btn");
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-barber-toggle");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-confirmed");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-completed");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-cancelled");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-no-show");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-incomplete");
    expect(v2Css).toContain(".v2-quickbar-status-toggle.is-all");
    expect(v2Css).toContain(".v2-turnos-date-dialog");
    expect(v2Css).toContain("aspect-ratio: 1 / 1 !important;");
  });
});
