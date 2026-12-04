import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  formatNumericQuickbarRange,
  formatQuickbarBarberCode,
  formatShortDateWithYear,
  getTurnosAvailableMonths,
  getTurnosAvailableYears,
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

describe("Turnos Quickbar Unificada — [📅] [Período] [↑↓ Estado] [Barberos?]", () => {
  it("cycles period, status by role, barbers (Barberos | Lauti | Gonza | Valen | Fran), and generates dynamic months/years from 2026-11-30", () => {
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
      "28 Nov - 03 Dic",
    );
    expect(quickbarPeriodLabel("CUSTOM", "2026-12-03", undefined, "2026-12-28", "2027-01-03")).toBe(
      "28 Dic 26 - 03 Ene 27",
    );
    expect(formatNumericQuickbarRange("2026-11-30", "2026-12-06")).toBe("30/11 - 06/12");
    expect(formatNumericQuickbarRange("2026-12-28", "2027-01-03")).toBe("28/12 - 03/01");
    expect(formatNumericQuickbarRange("2026-12-01", "2026-12-07")).toBeNull();
    expect(formatNumericQuickbarRange("2026-11-30", "2026-11-30")).toBeNull();
    expect(formatShortDateWithYear("2026-12-03")).toBe("03 Dic 2026");
    expect(formatShortDateWithYear("2026-12-12")).toBe("12 Dic 2026");

    // Dynamic months & years anchored to launch date 2026-11-30
    const decMonths = getTurnosAvailableMonths("2026-12-03");
    expect(decMonths.map((m) => m.label)).toEqual([
      "Noviembre 2026",
      "Diciembre 2026",
      "Enero 2027",
    ]);
    expect(decMonths[0]).toMatchObject({
      key: "2026-11",
      shortLabel: "Nov 26",
      start: "2026-11-01",
      end: "2026-11-30",
    });
    expect(decMonths[2]).toMatchObject({
      key: "2027-01",
      shortLabel: "Ene 27",
      start: "2027-01-01",
      end: "2027-01-31",
    });
    expect(getTurnosAvailableYears("2026-12-03")).toEqual([
      { year: 2026, label: "Año 2026", shortLabel: "2026", start: "2026-01-01", end: "2026-12-31" },
    ]);

    // In 2027, dynamic months & years grow automatically
    const feb2027Months = getTurnosAvailableMonths("2027-02-10");
    expect(feb2027Months.map((m) => m.label)).toEqual([
      "Noviembre 2026",
      "Diciembre 2026",
      "Enero 2027",
      "Febrero 2027",
      "Marzo 2027",
    ]);
    expect(getTurnosAvailableYears("2027-02-10").map((y) => y.label)).toEqual([
      "Año 2026",
      "Año 2027",
    ]);

    // Operator (ADMIN/MANAGER) includes Incompletos
    expect(nextQuickbarStatus("ALL", true)).toBe("CONFIRMED");
    expect(nextQuickbarStatus("CONFIRMED", true)).toBe("CANCELLED");
    expect(nextQuickbarStatus("CANCELLED", true)).toBe("COMPLETED");
    expect(nextQuickbarStatus("COMPLETED", true)).toBe("NO_SHOW");
    expect(nextQuickbarStatus("NO_SHOW", true)).toBe("INCOMPLETE");
    expect(nextQuickbarStatus("INCOMPLETE", true)).toBe("ALL");
    expect(nextQuickbarStatus("NO_SHOW", false)).toBe("ALL");

    expect(quickbarStatusLabel("ALL")).toBe("Todos");
    expect(quickbarStatusLabel("CONFIRMED")).toBe("Confirmados");
    expect(quickbarStatusLabel("CANCELLED")).toBe("Cancelados");
    expect(quickbarStatusLabel("COMPLETED")).toBe("Completados");
    expect(quickbarStatusLabel("NO_SHOW")).toBe("Ausentes");
    expect(quickbarStatusLabel("INCOMPLETE")).toBe("Incompletos");
    expect(statusLabels.NO_SHOW).toBe("Ausente");

    // Barber cycle Barberos -> Lauti -> Gonza -> Valen -> Fran (Franco only) -> fallback 5-char
    const bList = [
      ...mocks.barbers,
      { id: "b-fco", name: "Francisco" },
      { id: "b-seb", name: "Sebastián" },
    ];
    expect(formatQuickbarBarberCode("ALL", bList)).toEqual({
      shortLabel: "Barberos",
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
    // Francisco is NOT mapped to "Fran" — uses 5-char fallback "Franc"
    expect(formatQuickbarBarberCode("b-fco", bList)).toEqual({
      shortLabel: "Franc",
      fullName: "Francisco",
    });
    expect(formatQuickbarBarberCode("b-seb", bList)).toEqual({
      shortLabel: "Sebas",
      fullName: "Sebastián",
    });
    expect(nextQuickbarBarberId("b-seb", bList)).toBe("ALL");
  });

  it("renders 4 controls in order [📅] [Período] [↑↓ Estado] [Barberos] for ADMIN & MANAGER and 3 controls for BARBER", () => {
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

    for (const role of ["ADMIN", "MANAGER"] as const) {
      window.localStorage?.clear();
      mocks.role = role;
      mocks.staffBarberId = null;
      mocks.barberId = "ALL";
      const { container, unmount } = render(<V2Appointments />);

      // Classic desktop bar (shown >= 768px, hidden < 768px via CSS)
      const desktopBar = container.querySelector(".v2-admin-filter-collapsible.is-collapsed");
      expect(desktopBar).toBeInTheDocument();
      const desktopLabels = Array.from(
        desktopBar?.querySelectorAll(".v2-admin-filter-label") ?? [],
      ).map((el) => el.textContent?.trim());
      expect(desktopLabels).toEqual(["Período", "Fecha", "Barbero", "Estado"]);

      const desktopStatus = screen.getByLabelText("Estado") as HTMLSelectElement;
      expect(Array.from(desktopStatus.options).map((o) => o.text)).toEqual([
        "Todos",
        "Confirmados",
        "Completados",
        "Ausentes",
        "Cancelados",
        "Incompletos",
      ]);

      // Mobile compact quickbar (< 768px)
      const quickbar = container.querySelector(".v2-admin-filter-quickbar");
      const buttons = Array.from(quickbar?.querySelectorAll("button") ?? []);
      expect(buttons).toHaveLength(4);
      expect(buttons[0]).toHaveClass("v2-quickbar-date-btn");
      expect(buttons[1]).toHaveClass("v2-quickbar-period-toggle");
      expect(buttons[2]).toHaveClass("v2-quickbar-status-toggle");
      expect(buttons[3]).toHaveClass("v2-quickbar-barber-toggle");

      const periodBtn = screen.getByRole("button", { name: /Período: Hoy/i });
      expect(periodBtn).toHaveTextContent("Hoy");
      expect(periodBtn.querySelector(".lucide-calendar-days")).toBeNull();

      const noShowCard = container.querySelector('[data-appointment-id="apt-noshow"]');
      expect(noShowCard?.querySelector(".v2-status-no_show")).toHaveTextContent("Ausente");

      // Barber toggle starts at "Barberos" (no duplicate "Todos")
      const barberBtn = screen.getByRole("button", {
        name: "Filtrar por barbero: Todos los barberos",
      });
      expect(barberBtn).toHaveTextContent("Barberos");
      expect(barberBtn).toHaveAttribute("title", "Todos los barberos");
      fireEvent.click(barberBtn);
      expect(mocks.setBarberId).toHaveBeenCalledWith("b-lau");

      // Shared state sync between quickbar & desktop select
      const statusBtn = screen.getByRole("button", { name: /Estado: Todos/i });
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Confirmados");
      expect(desktopStatus.value).toBe("CONFIRMED");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Cancelados");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Completados");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Ausentes");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Incompletos");
      expect(screen.getByText("Cliente Incompleto")).toBeInTheDocument();
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Todos");
      expect(desktopStatus.value).toBe("ALL");

      // Changing desktop period select updates mobile quickbar label too
      const desktopPeriod = screen.getByLabelText("Período") as HTMLSelectElement;
      fireEvent.change(desktopPeriod, { target: { value: "THIS_WEEK" } });
      expect(screen.getByRole("button", { name: /Período: Semana/i })).toHaveTextContent("Semana");

      unmount();
    }

    mocks.role = "BARBER";
    mocks.staffBarberId = "b-lau";
    const { container } = render(<V2Appointments />);
    const barberPanel = container.querySelector(".v2-turnos-filter-panel");
    expect(barberPanel).toHaveClass("is-barber-only");
    const barberDesktopLabels = Array.from(
      container.querySelectorAll(".v2-admin-filter-collapsible .v2-admin-filter-label"),
    ).map((el) => el.textContent?.trim());
    expect(barberDesktopLabels).toEqual(["Período", "Rango", "Estado"]);
    expect(screen.queryByLabelText("Barbero")).toBeNull();

    const barberQuickbar = container.querySelector(".v2-admin-filter-quickbar");
    expect(barberQuickbar).toHaveClass("is-barber-only");
    const barberButtons = Array.from(barberQuickbar?.querySelectorAll("button") ?? []);
    expect(barberButtons).toHaveLength(3);
    expect(barberButtons[0]).toHaveClass("v2-quickbar-date-btn");
    expect(barberButtons[1]).toHaveClass("v2-quickbar-period-toggle");
    expect(barberButtons[2]).toHaveClass("v2-quickbar-status-toggle");
    expect(screen.queryByRole("button", { name: /Filtrar por barbero/i })).toBeNull();
    expect(screen.queryByText("Cliente Incompleto")).toBeNull();
  });

  it("renders 3-tab modal without auto-focus, supports Fecha / Rango / Período tabs, and applies compact labels", () => {
    const today = businessDateToday();
    const tomorrow = addCalendarDays(today, 1);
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
    fireEvent.click(dateBtn);

    const dialog = screen.getByRole("dialog");
    // No auto-focus inside modal on open
    expect(dialog.contains(document.activeElement)).toBe(false);

    // Desktop (>= 640px) renders 3 tabs: Fecha específica | Rango personalizado | Período
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Fecha específica",
      "Rango personalizado",
      "Período",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    // Tab 1: Fecha específica -> no redundant "Día puntual" visible subtitle, pick day + click Ver este día
    expect(within(dialog).queryByText("Día puntual")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Día puntual"), {
      target: { value: "2026-12-08" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ver este día" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Período: 08 Dic/i })).toHaveTextContent("08 Dic");
    expect(screen.getByText("Cliente En Rango")).toBeInTheDocument();

    // Tab 2: Rango personalizado -> no redundant subtitle inside panel, short dates with year + Aplicar rango
    fireEvent.click(dateBtn);
    const dialog2 = screen.getByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("tab", { name: "Rango personalizado" }));
    const rangePanel = dialog2.querySelector("#v2-turnos-panel-range") as HTMLElement;
    expect(within(rangePanel).queryByText("Rango personalizado")).toBeNull();
    fireEvent.change(within(dialog2).getByLabelText("Fecha desde"), {
      target: { value: "2026-12-04" },
    });
    fireEvent.change(within(dialog2).getByLabelText("Fecha hasta"), {
      target: { value: "2026-12-12" },
    });
    expect(within(dialog2).getByText("04 Dic 2026")).toBeInTheDocument();
    expect(within(dialog2).getByText("12 Dic 2026")).toBeInTheDocument();
    fireEvent.click(within(dialog2).getByRole("button", { name: "Aplicar rango" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Período: 04-12 Dic/i })).toHaveTextContent(
      "04-12 Dic",
    );

    // Tab 3: Período -> dynamic months & years select without closing until "Aplicar período"
    fireEvent.click(dateBtn);
    const dialog3 = screen.getByRole("dialog");
    fireEvent.click(within(dialog3).getByRole("tab", { name: "Período" }));
    const applyPeriodBtn = within(dialog3).getByRole("button", { name: "Aplicar período" });
    expect(applyPeriodBtn).toBeDisabled();
    const novBtn = within(dialog3).getByRole("button", { name: "Noviembre 2026" });
    expect(novBtn).toBeInTheDocument();
    expect(within(dialog3).getByRole("button", { name: "Año 2026" })).toBeInTheDocument();
    fireEvent.click(novBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(novBtn).toHaveAttribute("aria-pressed", "true");
    expect(applyPeriodBtn).not.toBeDisabled();
    fireEvent.click(applyPeriodBtn);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Período: Nov 26/i })).toHaveTextContent("Nov 26");

    // Reopening shows active month selected; picking Año 2026 + Aplicar período updates to "2026"
    fireEvent.click(dateBtn);
    const dialog4 = screen.getByRole("dialog");
    expect(within(dialog4).getByRole("button", { name: "Noviembre 2026" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const yearBtn = within(dialog4).getByRole("button", { name: "Año 2026" });
    fireEvent.click(yearBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(yearBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(dialog4).getByRole("button", { name: "Aplicar período" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Período: 2026/i })).toHaveTextContent("2026");

    // Closing with Escape works cleanly
    fireEvent.click(dateBtn);
    const dialog5 = screen.getByRole("dialog");
    fireEvent.keyDown(dialog5, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clears notification highlight on manual filter changes and scrolls at most once per focus event", () => {
    vi.useFakeTimers();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      const today = businessDateToday();
      mocks.appointments = [
        {
          id: "apt-focus",
          barberId: "b-lau",
          date: today,
          statusCode: "CONFIRMED",
          time: "10:00",
          name: "Cliente Notificado",
          phone: "+54 9 11 1111-1111",
          serviceName: "Corte",
          barber: "Lautaro",
        },
        {
          id: "apt-other",
          barberId: "b-lau",
          date: today,
          statusCode: "COMPLETED",
          time: "11:00",
          name: "Cliente Otro",
          phone: "+54 9 11 2222-2222",
          serviceName: "Barba",
          barber: "Lautaro",
        },
      ];

      const { container } = render(<V2Appointments />);

      // Simulate navigating from a notification
      act(() => {
        window.dispatchEvent(
          new CustomEvent("kani:focus-appointment", {
            detail: { appointmentId: "apt-focus", date: today },
          }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(100);
      });

      const focusedCard = container.querySelector('[data-appointment-id="apt-focus"]');
      expect(focusedCard).toHaveClass("v2-appointment--highlighted");
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // Manual quickbar interaction clears highlight and prevents future auto-scroll
      const statusBtn = screen.getByRole("button", { name: /Estado: Todos/i });
      fireEvent.click(statusBtn);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(container.querySelector('[data-appointment-id="apt-focus"]')).not.toHaveClass(
        "v2-appointment--highlighted",
      );
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // Cycling period and coming back must not trigger another scroll
      const periodBtn = screen.getByRole("button", { name: /Período:/i });
      fireEvent.click(periodBtn);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(scrollSpy).toHaveBeenCalledTimes(1);

      // A brand-new notification click focuses and scrolls once again
      act(() => {
        window.dispatchEvent(
          new CustomEvent("kani:focus-appointment", {
            detail: { appointmentId: "apt-focus", date: today },
          }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(container.querySelector('[data-appointment-id="apt-focus"]')).toHaveClass(
        "v2-appointment--highlighted",
      );
      expect(scrollSpy).toHaveBeenCalledTimes(2);
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      vi.useRealTimers();
    }
  });

  it("uses compact mobile tab labels (Fecha | Rango | Período) under 640px", () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 639px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      render(<V2Appointments />);
      fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
      const dialog = screen.getByRole("dialog");
      const tabs = within(dialog).getAllByRole("tab");
      expect(tabs.map((t) => t.textContent)).toEqual(["Fecha", "Rango", "Período"]);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("enforces Desktop classic bar (>=768px), Mobile-only quickbar/modal (<768px), translucent Liquid Glass Todos default, compact modal tabs, liquid-glass exclusions, and 50/50 BARBER proportion", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    const liquidGlassCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/experimental/liquid-glass.css"),
      "utf8",
    );
    expect(v2Css).toContain(
      '[role="dialog"].v2-turnos-date-dialog input[type="date"].v2-reschedule-date-native',
    );
    expect(v2Css).toContain(".v2-turnos-date-tabs");
    expect(v2Css).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    expect(v2Css).toContain("height: 34px !important;");
    expect(v2Css).toContain("border: 1px solid rgba(185, 154, 91, 0.55) !important;");
    expect(v2Css).toContain(".v2-turnos-date-dialog *:focus:not(:focus-visible)");
    // All 4 neutral quickbar buttons share translucent Liquid Glass default (no opaque white 0.72)
    expect(v2Css).toContain(
      "background: var(--lga-btn-secondary-bg, rgba(255, 255, 255, 0.24)) !important;",
    );
    expect(v2Css).toContain(
      "background: var(--lga-btn-secondary-bg, rgba(255, 255, 255, 0.06)) !important;",
    );
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-status-toggle.is-all,");
    // Desktop (>=768px) shows classic horizontal grid and hides mobile quickbar + modal
    expect(v2Css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.v2-turnos-filter-panel \.v2-admin-filter-quickbar[\s\S]*?display: none !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.v2-turnos-filter-panel \.v2-admin-filter-collapsible[\s\S]*?display: block !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.v2-turnos-filter-panel\.is-barber-only \.v2-admin-filter-grid[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\) !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\[role="dialog"\]\.v2-turnos-date-dialog[\s\S]*?display: none !important;/,
    );
    // Mobile (<768px) shows quickbar and hides classic collapsible grid
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-turnos-filter-panel \.v2-admin-filter-collapsible[\s\S]*?display: none !important;/,
    );
    // BARBER 50/50 split on mobile
    expect(v2Css).toContain(".v2-turnos-filter-panel.is-barber-only .v2-quickbar-period-toggle,");
    expect(v2Css).toContain(
      ".v2-turnos-filter-panel .v2-admin-filter-quickbar.is-barber-only .v2-quickbar-period-toggle",
    );
    expect(v2Css).toContain("max-width: none !important;");
    expect(v2Css).toContain("min-width: 72px !important;");
    expect(v2Css).toContain("min-width: 68px !important;");
    expect(v2Css).toContain("min-width: 76px !important;");
    expect(v2Css).toContain("padding: 0 9px !important;");
    expect(v2Css).toContain("padding: 14px 11px !important;");
    expect(v2Css).toContain("gap: 2px 3px !important;");
    expect(v2Css).toContain("color: #5b21b6;");
    expect(v2Css).toContain("color: #c4b5fd;");
    const liquidGlassAdminCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/experimental/liquid-glass-admin.css"),
      "utf8",
    );
    expect(liquidGlassAdminCss).toContain("color: #5b21b6 !important;");
    expect(liquidGlassAdminCss).toContain("color: #c4b5fd !important;");
    expect(liquidGlassAdminCss).toContain('content: "★"');
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-range-long,");
    expect(v2Css).toContain(".v2-turnos-filter-panel .v2-quickbar-range-short,");
    expect(v2Css).toContain("@media (max-width: 439px)");
    expect(v2Css).toContain(".v2-turnos-filter-panel:not(.is-barber-only) .v2-quickbar-range-short,");
    expect(liquidGlassCss).toContain(":not(.v2-turnos-date-tab):not(.v2-turnos-date-month-btn)");
  });

  it("renders both .v2-quickbar-range-long and .v2-quickbar-range-short spans for cross-month CUSTOM ranges", () => {
    const { container } = render(<V2Appointments />);

    // Open modal -> Rango personalizado tab -> cross-month 2026-11-30 to 2026-12-06
    fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("tab", { name: "Rango personalizado" }));
    fireEvent.change(within(dialog).getByLabelText("Fecha desde"), { target: { value: "2026-11-30" } });
    fireEvent.change(within(dialog).getByLabelText("Fecha hasta"), { target: { value: "2026-12-06" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar rango" }));

    const periodBtn = container.querySelector(".v2-quickbar-period-toggle") as HTMLButtonElement;
    expect(periodBtn).toHaveAttribute("aria-label", "Período: 30 Nov - 06 Dic. Tocar para cambiar");
    expect(periodBtn).toHaveAttribute("title", "Período: 30 Nov - 06 Dic (tocar para cambiar)");
    expect(periodBtn.querySelector(".v2-quickbar-range-long")).toHaveTextContent("30 Nov - 06 Dic");
    const shortSpan = periodBtn.querySelector(".v2-quickbar-range-short");
    expect(shortSpan).toHaveTextContent("30/11 - 06/12");
    expect(shortSpan).toHaveAttribute("aria-hidden", "true");
  });
});
