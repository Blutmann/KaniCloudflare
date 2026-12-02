import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addCalendarDays,
  businessDateToday,
  dateRangeForSchedulePreset,
  dateRangeForV2AgendaPeriod,
  formatAdminFilterDateOrRange,
  formatAdminFilterSingleDate,
  isAdminFilterDateRange,
} from "@/lib/kani-mobile-appointments";

const mocks = vi.hoisted(() => ({
  barberId: "ALL",
  setBarberId: vi.fn(),
  refresh: vi.fn().mockResolvedValue(undefined),
  setIsRefreshing: vi.fn(),
  readAvailabilitySlotsForRange: vi.fn().mockResolvedValue([]),
  readAvailabilityStartsForRange: vi.fn().mockResolvedValue([]),
  readRealAppointments: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: { role: "ADMIN", barber_id: null, active: true, display_name: "Admin" },
    barbers: [{ id: "barber-lautaro", name: "Lautaro" }],
    refreshCount: 0,
    setIsRefreshing: mocks.setIsRefreshing,
  }),
}));

vi.mock("@/components/kani/v2/data", () => ({
  useV2: () => ({
    barberId: mocks.barberId,
    setBarberId: mocks.setBarberId,
    barbers: [{ id: "barber-lautaro", name: "Lautaro" }],
    depositSupported: true,
    refresh: mocks.refresh,
    appointments: [],
  }),
}));

vi.mock("@/lib/kani-availability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-availability")>();
  return {
    ...actual,
    readAvailabilitySlotsForRange: (...args: unknown[]) =>
      mocks.readAvailabilitySlotsForRange(...args),
    readAvailabilityStartsForRange: (...args: unknown[]) =>
      mocks.readAvailabilityStartsForRange(...args),
  };
});

vi.mock("@/lib/kani-appointments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-appointments")>();
  return {
    ...actual,
    readRealAppointments: (...args: unknown[]) => mocks.readRealAppointments(...args),
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

import { V2Appointments } from "@/components/kani/v2/agenda";
import { AdminScheduleManager } from "@/components/kani/admin-schedule-manager";

afterEach(() => {
  cleanup();
  window.localStorage?.clear();
  vi.clearAllMocks();
});

describe("formatAdminFilterDateOrRange — unit tests", () => {
  it("formats a single date as DD Mon YYYY", () => {
    expect(formatAdminFilterSingleDate("2026-12-02")).toBe("02 Dic 2026");
    expect(formatAdminFilterDateOrRange("2026-12-02", "2026-12-02")).toBe("02 Dic 2026");
    expect(formatAdminFilterDateOrRange("2026-01-09")).toBe("09 Ene 2026");
    expect(isAdminFilterDateRange("2026-12-02", "2026-12-02")).toBe(false);
  });

  it("formats same-month, same-year range compactly as DD - DD Mon YY", () => {
    expect(formatAdminFilterDateOrRange("2026-11-01", "2026-11-30")).toBe("01 - 30 Nov 26");
    expect(formatAdminFilterDateOrRange("2026-12-02", "2026-12-15")).toBe("02 - 15 Dic 26");
    expect(isAdminFilterDateRange("2026-11-01", "2026-11-30")).toBe(true);
  });

  it("formats cross-month, same-year range as DD Mon - DD Mon YY", () => {
    expect(formatAdminFilterDateOrRange("2026-11-30", "2026-12-06")).toBe("30 Nov - 06 Dic 26");
    expect(formatAdminFilterDateOrRange("2026-01-01", "2026-12-31")).toBe("01 Ene - 31 Dic 26");
  });

  it("formats cross-year range as DD Mon YY - DD Mon YY", () => {
    expect(formatAdminFilterDateOrRange("2026-12-28", "2027-01-03")).toBe("28 Dic 26 - 03 Ene 27");
  });
});

describe("Admin Period / Fecha / Rango filter display", () => {
  it("Turnos (V2Appointments): switches between Rango and Fecha according to Período and picking a date switches to Fecha exacta", () => {
    const today = businessDateToday();
    const { container } = render(<V2Appointments />);

    const periodSelect = screen.getByLabelText("Período") as HTMLSelectElement;
    expect(periodSelect.value).toBe("NEXT_10_DAYS");

    // Default NEXT_10_DAYS -> label "Rango" + compact range string
    const tenDayRange = dateRangeForV2AgendaPeriod("NEXT_10_DAYS", today);
    const expectedTenDays = formatAdminFilterDateOrRange(tenDayRange.start, tenDayRange.end);
    const rangeInput = screen.getByLabelText("Rango") as HTMLInputElement;
    expect(rangeInput.id).toBe("v2-appointments-date");
    expect(rangeInput).toHaveClass("v2-admin-date-trigger-native");
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      expectedTenDays,
    );

    // Switch to THIS_WEEK -> label "Rango" + week range
    fireEvent.change(periodSelect, { target: { value: "THIS_WEEK" } });
    const weekRange = dateRangeForV2AgendaPeriod("THIS_WEEK", today);
    expect(screen.getByLabelText("Rango")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterDateOrRange(weekRange.start, weekRange.end),
    );

    // Switch to PREVIOUS_MONTH -> label "Rango" + previous month range
    fireEvent.change(periodSelect, { target: { value: "PREVIOUS_MONTH" } });
    const prevMonthRange = dateRangeForV2AgendaPeriod("PREVIOUS_MONTH", today);
    expect(screen.getByLabelText("Rango")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterDateOrRange(prevMonthRange.start, prevMonthRange.end),
    );

    // Switch to TODAY -> label "Fecha" + single date
    fireEvent.change(periodSelect, { target: { value: "TODAY" } });
    expect(screen.getByLabelText("Fecha")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterSingleDate(today),
    );

    // Switch back to range and tap overlaid native date input to pick a specific date
    fireEvent.change(periodSelect, { target: { value: "THIS_WEEK" } });
    const specificDate = addCalendarDays(today, 4);
    fireEvent.change(screen.getByLabelText("Rango"), { target: { value: specificDate } });
    expect(periodSelect.value).toBe("DATE");
    expect(screen.getByLabelText("Fecha")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterSingleDate(specificDate),
    );
  });

  it("Horarios (AdminScheduleManager): renders Fecha for 1-day presets, Rango for multi-day presets, and switches to Fecha específica on date pick", async () => {
    const today = businessDateToday();
    const { container } = render(<AdminScheduleManager />);

    await waitFor(() => {
      expect(screen.getByLabelText("Período")).toBeInTheDocument();
    });

    const periodSelect = screen.getByLabelText("Período") as HTMLSelectElement;
    expect(periodSelect.value).toBe("TODAY");

    // Default TODAY -> label "Fecha" + today formatted
    expect(screen.getByLabelText("Fecha")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterSingleDate(today),
    );

    // TOMORROW -> still 1 day -> label "Fecha" + tomorrow formatted
    fireEvent.change(periodSelect, { target: { value: "TOMORROW" } });
    const tomorrow = addCalendarDays(today, 1);
    expect(screen.getByLabelText("Fecha")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterSingleDate(tomorrow),
    );

    // NEXT_14_DAYS -> range -> label "Rango" + 14-day range
    fireEvent.change(periodSelect, { target: { value: "NEXT_14_DAYS" } });
    const range14 = dateRangeForSchedulePreset("NEXT_14_DAYS", today);
    expect(range14).not.toBeNull();
    expect(screen.getByLabelText("Rango")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterDateOrRange(range14!.start, range14!.end),
    );

    // THIS_WEEK -> range -> label "Rango"
    fireEvent.change(periodSelect, { target: { value: "THIS_WEEK" } });
    const weekRange = dateRangeForSchedulePreset("THIS_WEEK", today);
    expect(screen.getByLabelText("Rango")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterDateOrRange(weekRange!.start, weekRange!.end),
    );

    // Picking a specific date from the overlaid input switches Período to SPECIFIC and label to Fecha
    const futureDay = addCalendarDays(today, 5);
    fireEvent.change(screen.getByLabelText("Rango"), { target: { value: futureDay } });
    expect(periodSelect.value).toBe("SPECIFIC");
    expect(screen.getByLabelText("Fecha")).toBeInTheDocument();
    expect(container.querySelector(".v2-admin-date-trigger-text")?.textContent).toBe(
      formatAdminFilterSingleDate(futureDay),
    );
  });

  it("v2.css hides the overlaid native date input (including Safari/WebKit pseudo-elements) and defines mobile (< 768px) filter order for Turnos & Horarios", async () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    expect(v2Css).toContain('input[type="date"].v2-admin-date-trigger-native');
    expect(v2Css).toContain("v2-admin-date-trigger-native::-webkit-date-and-time-value");
    expect(v2Css).toContain("v2-admin-date-trigger-native::-webkit-calendar-picker-indicator");
    expect(v2Css).toContain("opacity: 0 !important");

    // Mobile (< 768px) responsive ordering:
    // Row 1: Período (1) | Barbero (2)
    // Row 2: Fecha/Rango/Fecha desde (3) | Fecha hasta (4) or Estado (5)
    // Row 3 (CUSTOM): Estado (5, grid-column: 1 / -1)
    expect(v2Css).toContain(
      ":is(.v2-turnos-filter-panel, .v2-horarios-filter-panel) .v2-filter-cell-period",
    );
    expect(v2Css).toContain("order: 1 !important;");
    expect(v2Css).toContain(
      ":is(.v2-turnos-filter-panel, .v2-horarios-filter-panel) .v2-filter-cell-barber",
    );
    expect(v2Css).toContain("order: 2 !important;");
    expect(v2Css).toContain(
      ":is(.v2-turnos-filter-panel, .v2-horarios-filter-panel) .v2-filter-cell-date",
    );
    expect(v2Css).toContain("order: 3 !important;");
    expect(v2Css).toContain(
      ":is(.v2-turnos-filter-panel, .v2-horarios-filter-panel) .v2-filter-cell-date-end",
    );
    expect(v2Css).toContain("order: 4 !important;");
    expect(v2Css).toContain(
      ":is(.v2-turnos-filter-panel, .v2-horarios-filter-panel) .v2-filter-cell-status",
    );
    expect(v2Css).toContain("order: 5 !important;");
    expect(v2Css).toContain(".v2-turnos-filter-panel.is-custom-range .v2-filter-cell-status");

    // Verify Turnos attaches all semantic classes in 4-filter and 5-filter (CUSTOM) modes
    const turnosRender = render(<V2Appointments />);
    expect(turnosRender.container.querySelector(".v2-turnos-filter-panel")).not.toBeNull();
    expect(turnosRender.container.querySelector(".v2-filter-cell-period")).not.toBeNull();
    expect(turnosRender.container.querySelector(".v2-filter-cell-barber")).not.toBeNull();
    expect(turnosRender.container.querySelector(".v2-filter-cell-date")).not.toBeNull();
    expect(turnosRender.container.querySelector(".v2-filter-cell-status")).not.toBeNull();

    fireEvent.change(screen.getByLabelText("Período"), { target: { value: "CUSTOM" } });
    expect(
      turnosRender.container.querySelector(".v2-turnos-filter-panel.is-custom-range"),
    ).not.toBeNull();
    expect(turnosRender.container.querySelector(".v2-filter-cell-date-end")).not.toBeNull();
    expect(
      turnosRender.container.querySelector(".v2-filter-cell-status.v2-turnos-status-full"),
    ).not.toBeNull();
    turnosRender.unmount();

    // Verify Horarios attaches v2-horarios-filter-panel and all 4 semantic cell classes
    const horariosRender = render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(horariosRender.container.querySelector(".v2-horarios-filter-panel")).not.toBeNull();
    });
    expect(horariosRender.container.querySelector(".v2-filter-cell-period")).not.toBeNull();
    expect(horariosRender.container.querySelector(".v2-filter-cell-barber")).not.toBeNull();
    expect(horariosRender.container.querySelector(".v2-filter-cell-date")).not.toBeNull();
    expect(horariosRender.container.querySelector(".v2-filter-cell-status")).not.toBeNull();
  });
});
