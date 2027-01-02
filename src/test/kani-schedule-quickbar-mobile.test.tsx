import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, businessDateToday } from "@/lib/kani-mobile-appointments";
import { formatQuickbarBarberCode } from "@/lib/kani-quickbar-format";

const mocks = vi.hoisted(() => ({
  role: "ADMIN" as "ADMIN" | "MANAGER" | "BARBER",
  staffBarberId: null as string | null,
  barbers: [
    { id: "b-lau", name: "Lautaro" },
    { id: "b-gon", name: "Gonzalo" },
    { id: "b-val", name: "Valentín" },
    { id: "b-fra", name: "Franco" },
  ],
  slots: [] as Array<{
    id: string;
    barber_id: string;
    slot_date: string;
    start_time: string;
    end_time: string;
    status: "AVAILABLE" | "UNAVAILABLE";
    is_manual?: boolean;
    internal_note?: string | null;
  }>,
  appointments: [] as Array<{
    id: string;
    barberId: string;
    barber: string;
    date: string;
    time: string;
    endTime?: string;
    statusCode: "PENDING" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
    name: string;
    phone: string;
    serviceName: string;
  }>,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...rest }: { children?: React.ReactNode; [k: string]: unknown }) => (
    <a {...rest}>{children}</a>
  ),
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: {
      id: "staff-1",
      role: mocks.role,
      barber_id: mocks.staffBarberId,
      full_name: "Staff Test",
    },
    barbers: mocks.barbers,
    refreshCount: 0,
    setIsRefreshing: vi.fn(),
  }),
}));

vi.mock("@/lib/kani-availability", () => ({
  readAvailabilitySlotsForRange: vi.fn(async (barberId: string) =>
    mocks.slots.filter((s) => s.barber_id === barberId),
  ),
  readAvailabilityStartsForRange: vi.fn(async () => []),
  createAvailabilitySlots: vi.fn(async () => []),
  updateAvailabilitySlot: vi.fn(async () => ({})),
}));

vi.mock("@/lib/kani-appointments", () => ({
  readRealAppointments: vi.fn(async () => mocks.appointments),
}));

import {
  AdminScheduleManager,
  nextScheduleQuickbarBarberName,
  nextScheduleQuickbarPeriod,
  nextScheduleQuickbarStatus,
  scheduleQuickbarPeriodLabel,
  scheduleQuickbarPeriodTone,
  scheduleQuickbarStatusLabel,
  scheduleQuickbarStatusTone,
} from "@/components/kani/admin-schedule-manager";

afterEach(() => {
  cleanup();
  mocks.role = "ADMIN";
  mocks.staffBarberId = null;
  mocks.slots = [];
  mocks.appointments = [];
  vi.clearAllMocks();
});

describe("Horarios Mobile Quickbar (<768px), 2-tab Date Modal, and intact Desktop bar (>=768px)", () => {
  it("cycles Horarios periods (Hoy -> Mañana -> Semana -> 14 días -> Hoy) and formats custom presets", () => {
    expect(nextScheduleQuickbarPeriod("TODAY")).toBe("TOMORROW");
    expect(nextScheduleQuickbarPeriod("TOMORROW")).toBe("THIS_WEEK");
    expect(nextScheduleQuickbarPeriod("THIS_WEEK")).toBe("NEXT_14_DAYS");
    expect(nextScheduleQuickbarPeriod("NEXT_14_DAYS")).toBe("TODAY");
    expect(nextScheduleQuickbarPeriod("NEXT_7_DAYS")).toBe("TODAY");
    expect(nextScheduleQuickbarPeriod("NEXT_21_DAYS")).toBe("TODAY");
    expect(nextScheduleQuickbarPeriod("THIS_MONTH")).toBe("TODAY");
    expect(nextScheduleQuickbarPeriod("SPECIFIC")).toBe("TODAY");

    expect(scheduleQuickbarPeriodLabel("TODAY", "2026-12-03", "2026-12-03")).toBe("Hoy");
    expect(scheduleQuickbarPeriodLabel("TOMORROW", "2026-12-03", "2026-12-04")).toBe("Mañana");
    expect(scheduleQuickbarPeriodLabel("THIS_WEEK", "2026-12-03", "2026-12-03")).toBe("Semana");
    expect(scheduleQuickbarPeriodLabel("NEXT_7_DAYS", "2026-12-03", "2026-12-03")).toBe("7 días");
    expect(scheduleQuickbarPeriodLabel("NEXT_14_DAYS", "2026-12-03", "2026-12-03")).toBe("14 días");
    expect(scheduleQuickbarPeriodLabel("NEXT_21_DAYS", "2026-12-03", "2026-12-03")).toBe("21 días");
    expect(scheduleQuickbarPeriodLabel("THIS_MONTH", "2026-12-03", "2026-12-03")).toBe("Este mes");
    expect(scheduleQuickbarPeriodLabel("SPECIFIC", "2026-12-03", "2026-12-05")).toBe("05 Dic");
    expect(scheduleQuickbarPeriodLabel("SPECIFIC", "2026-12-03", "2027-01-05")).toBe("05 Ene 27");

    expect(scheduleQuickbarPeriodTone("TODAY")).toBe("is-cycle");
    expect(scheduleQuickbarPeriodTone("NEXT_14_DAYS")).toBe("is-cycle");
    expect(scheduleQuickbarPeriodTone("NEXT_7_DAYS")).toBe("is-custom");
    expect(scheduleQuickbarPeriodTone("THIS_MONTH")).toBe("is-custom");
    expect(scheduleQuickbarPeriodTone("SPECIFIC")).toBe("is-custom");
  });

  it("cycles Horarios statuses (Todos -> Disponibles -> Reservados -> Bloqueados -> Todos) with semantic tones", () => {
    expect(scheduleQuickbarStatusLabel("ALL")).toBe("Todos");
    expect(scheduleQuickbarStatusLabel("AVAILABLE")).toBe("Disponibles");
    expect(scheduleQuickbarStatusLabel("RESERVED")).toBe("Reservados");
    expect(scheduleQuickbarStatusLabel("UNAVAILABLE")).toBe("Bloqueados");

    expect(scheduleQuickbarStatusTone("ALL")).toBe("is-all");
    expect(scheduleQuickbarStatusTone("AVAILABLE")).toBe("is-confirmed");
    expect(scheduleQuickbarStatusTone("RESERVED")).toBe("is-no-show");
    expect(scheduleQuickbarStatusTone("UNAVAILABLE")).toBe("is-cancelled");

    expect(nextScheduleQuickbarStatus("ALL")).toBe("AVAILABLE");
    expect(nextScheduleQuickbarStatus("AVAILABLE")).toBe("RESERVED");
    expect(nextScheduleQuickbarStatus("RESERVED")).toBe("UNAVAILABLE");
    expect(nextScheduleQuickbarStatus("UNAVAILABLE")).toBe("ALL");
  });

  it("cycles individual barbers (Lauti -> Gonza -> Valen -> Fran -> Lauti) without 'Barberos'", () => {
    const names = ["Lautaro", "Gonzalo", "Valentín", "Franco"];
    expect(nextScheduleQuickbarBarberName("Lautaro", names)).toBe("Gonzalo");
    expect(nextScheduleQuickbarBarberName("Gonzalo", names)).toBe("Valentín");
    expect(nextScheduleQuickbarBarberName("Valentín", names)).toBe("Franco");
    expect(nextScheduleQuickbarBarberName("Franco", names)).toBe("Lautaro");

    expect(formatQuickbarBarberCode("b-lau", mocks.barbers).shortLabel).toBe("Lauti");
    expect(formatQuickbarBarberCode("b-gon", mocks.barbers).shortLabel).toBe("Gonza");
    expect(formatQuickbarBarberCode("b-val", mocks.barbers).shortLabel).toBe("Valen");
    expect(formatQuickbarBarberCode("b-fra", mocks.barbers).shortLabel).toBe("Fran");
  });

  it("renders 4 controls [📅] [Período] [↑↓ Estado] [Barbero] for ADMIN/MANAGER and 3 symmetric controls for BARBER while preserving Desktop 4-col bar", async () => {
    const today = businessDateToday();
    mocks.slots = [
      {
        id: "slot-avail",
        barber_id: "b-lau",
        slot_date: today,
        start_time: "10:00:00",
        end_time: "10:45:00",
        status: "AVAILABLE",
      },
      {
        id: "slot-res",
        barber_id: "b-lau",
        slot_date: today,
        start_time: "11:00:00",
        end_time: "11:45:00",
        status: "AVAILABLE",
      },
      {
        id: "slot-block",
        barber_id: "b-lau",
        slot_date: today,
        start_time: "12:00:00",
        end_time: "12:45:00",
        status: "UNAVAILABLE",
      },
    ];
    mocks.appointments = [
      {
        id: "apt-1",
        barberId: "b-lau",
        barber: "Lautaro",
        date: today,
        time: "11:00",
        endTime: "11:45",
        statusCode: "CONFIRMED",
        name: "Cliente Reservado",
        phone: "+54 9 11 1111-1111",
        serviceName: "Corte",
      },
    ];

    for (const role of ["ADMIN", "MANAGER"] as const) {
      mocks.role = role;
      mocks.staffBarberId = null;
      const { container, unmount } = render(<AdminScheduleManager />);

      await waitFor(() => {
        expect(screen.queryByText("Cargando horarios…")).toBeNull();
      });

      // Desktop classic 4-column bar stays intact inside .v2-admin-filter-collapsible
      const desktopBar = container.querySelector(".v2-admin-filter-collapsible.is-collapsed");
      expect(desktopBar).toBeInTheDocument();
      const desktopLabels = Array.from(
        desktopBar?.querySelectorAll(".v2-admin-filter-label") ?? [],
      ).map((el) => el.textContent?.trim());
      expect(desktopLabels).toEqual(["Período", "Fecha", "Barbero", "Estado"]);

      // Mobile quickbar has 4 controls: [📅] [Período] [↑↓ Estado] [Barbero]
      const quickbar = container.querySelector(".v2-admin-filter-quickbar");
      expect(quickbar).not.toHaveClass("is-barber-only");
      const buttons = Array.from(quickbar?.querySelectorAll("button") ?? []);
      expect(buttons).toHaveLength(4);
      expect(buttons[0]).toHaveClass("v2-quickbar-date-btn");
      expect(buttons[1]).toHaveClass("v2-quickbar-period-toggle", "is-cycle");
      expect(buttons[2]).toHaveClass("v2-quickbar-status-toggle", "is-all");
      expect(buttons[3]).toHaveClass("v2-quickbar-barber-toggle");

      // Period cycle synced with desktop select
      const periodBtn = buttons[1];
      const desktopPeriod = container.querySelector("#schedule-date-preset") as HTMLSelectElement;
      expect(periodBtn).toHaveTextContent("Hoy");
      expect(desktopPeriod.value).toBe("TODAY");
      fireEvent.click(periodBtn);
      expect(periodBtn).toHaveTextContent("Mañana");
      expect(desktopPeriod.value).toBe("TOMORROW");
      fireEvent.click(periodBtn);
      expect(periodBtn).toHaveTextContent("Semana");
      expect(desktopPeriod.value).toBe("THIS_WEEK");
      fireEvent.click(periodBtn);
      expect(periodBtn).toHaveTextContent("14 días");
      expect(desktopPeriod.value).toBe("NEXT_14_DAYS");
      fireEvent.click(periodBtn);
      expect(periodBtn).toHaveTextContent("Hoy");
      expect(desktopPeriod.value).toBe("TODAY");

      // Status cycle synced with desktop select + semantic tones
      const statusBtn = buttons[2];
      const desktopStatus = container.querySelector("#schedule-status-filter") as HTMLSelectElement;
      expect(statusBtn).toHaveTextContent("Todos");
      expect(statusBtn).toHaveClass("is-all");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Disponibles");
      expect(statusBtn).toHaveClass("is-confirmed");
      expect(desktopStatus.value).toBe("AVAILABLE");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Reservados");
      expect(statusBtn).toHaveClass("is-no-show");
      expect(desktopStatus.value).toBe("RESERVED");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Bloqueados");
      expect(statusBtn).toHaveClass("is-cancelled");
      expect(desktopStatus.value).toBe("UNAVAILABLE");
      fireEvent.click(statusBtn);
      expect(statusBtn).toHaveTextContent("Todos");
      expect(statusBtn).toHaveClass("is-all");
      expect(desktopStatus.value).toBe("ALL");

      // Barber cycle synced with desktop select (Lauti -> Gonza -> Valen -> Fran -> Lauti)
      const barberBtn = buttons[3];
      const desktopBarber = container.querySelector("#schedule-barber-filter") as HTMLSelectElement;
      expect(barberBtn).toHaveTextContent("Lauti");
      expect(desktopBarber.value).toBe("Lautaro");
      fireEvent.click(barberBtn);
      expect(barberBtn).toHaveTextContent("Gonza");
      expect(desktopBarber.value).toBe("Gonzalo");
      fireEvent.click(barberBtn);
      expect(barberBtn).toHaveTextContent("Valen");
      expect(desktopBarber.value).toBe("Valentín");
      fireEvent.click(barberBtn);
      expect(barberBtn).toHaveTextContent("Fran");
      expect(desktopBarber.value).toBe("Franco");
      fireEvent.click(barberBtn);
      expect(barberBtn).toHaveTextContent("Lauti");
      expect(desktopBarber.value).toBe("Lautaro");

      unmount();
    }

    // BARBER role: Desktop keeps 4-col bar with <output>, Mobile uses 3-control 50/50 quickbar
    mocks.role = "BARBER";
    mocks.staffBarberId = "b-lau";
    const { container } = render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText("Cargando horarios…")).toBeNull();
    });

    const panel = container.querySelector(".v2-horarios-filter-panel");
    expect(panel).not.toHaveClass("is-barber-only");
    expect(container.querySelector("output#schedule-barber-filter")).toHaveTextContent("Lautaro");

    const barberQuickbar = container.querySelector(".v2-admin-filter-quickbar");
    expect(barberQuickbar).toHaveClass("is-barber-only");
    const barberButtons = Array.from(barberQuickbar?.querySelectorAll("button") ?? []);
    expect(barberButtons).toHaveLength(3);
    expect(barberButtons[0]).toHaveClass("v2-quickbar-date-btn");
    expect(barberButtons[1]).toHaveClass("v2-quickbar-period-toggle");
    expect(barberButtons[2]).toHaveClass("v2-quickbar-status-toggle");
    expect(container.querySelector(".v2-quickbar-barber-toggle")).toBeNull();
  });

  it("opens 3-tab Fecha | Rango | Período modal without auto-focus, enforces min=businessToday, and applies date, range or preset", async () => {
    const today = businessDateToday();
    const pastDate = addCalendarDays(today, -2);
    const futureDate = addCalendarDays(today, 5);
    const rangeEnd = addCalendarDays(today, 9);

    const { container } = render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText("Cargando horarios…")).toBeNull();
    });

    const dateBtn = screen.getByRole("button", { name: "Elegir fecha o período" });
    fireEvent.click(dateBtn);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("v2-turnos-date-dialog", "v2-horarios-date-dialog");
    expect(dialog.contains(document.activeElement)).toBe(false);

    // 3 tabs: Fecha | Rango | Período
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Fecha", "Rango", "Período"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    // Past date disables "Ver este día"
    const dateInput = within(dialog).getByLabelText("Día puntual") as HTMLInputElement;
    expect(dateInput.min).toBe(today);
    fireEvent.change(dateInput, { target: { value: pastDate } });
    expect(within(dialog).getByRole("button", { name: "Ver este día" })).toBeDisabled();

    // Valid future date applies SPECIFIC preset
    fireEvent.change(dateInput, { target: { value: futureDate } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ver este día" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dateBtn).toHaveClass("is-active");
    expect(dateBtn.querySelector(".v2-quickbar-date-dot")).toBeInTheDocument();
    expect((container.querySelector("#schedule-date-preset") as HTMLSelectElement).value).toBe(
      "SPECIFIC",
    );

    // Tab Rango: invalid range shows alert and disables button; valid range applies CUSTOM preset
    fireEvent.click(dateBtn);
    const dialogRange = screen.getByRole("dialog");
    fireEvent.click(within(dialogRange).getByRole("tab", { name: "Rango" }));
    const startInput = within(dialogRange).getByLabelText("Fecha desde") as HTMLInputElement;
    const endInput = within(dialogRange).getByLabelText("Fecha hasta") as HTMLInputElement;
    const applyRangeBtn = within(dialogRange).getByRole("button", { name: "Aplicar rango" });
    expect(startInput.min).toBe(today);

    fireEvent.change(startInput, { target: { value: rangeEnd } });
    fireEvent.change(endInput, { target: { value: futureDate } });
    expect(within(dialogRange).getByRole("alert")).toHaveTextContent(
      /Fecha hasta.*Fecha desde/i,
    );
    expect(applyRangeBtn).toBeDisabled();

    fireEvent.change(startInput, { target: { value: pastDate } });
    fireEvent.change(endInput, { target: { value: rangeEnd } });
    expect(applyRangeBtn).toBeDisabled();

    fireEvent.change(startInput, { target: { value: futureDate } });
    fireEvent.change(endInput, { target: { value: rangeEnd } });
    expect(within(dialogRange).queryByRole("alert")).toBeNull();
    expect(applyRangeBtn).not.toBeDisabled();
    fireEvent.click(applyRangeBtn);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((container.querySelector("#schedule-date-preset") as HTMLSelectElement).value).toBe(
      "CUSTOM",
    );

    // Tab Período: select Próximos 7 días + Aplicar período
    fireEvent.click(dateBtn);
    const dialog2 = screen.getByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("tab", { name: "Período" }));
    const applyPeriodBtn = within(dialog2).getByRole("button", { name: "Aplicar período" });
    expect(applyPeriodBtn).toBeDisabled();

    const sevenDaysBtn = within(dialog2).getByRole("button", { name: "Próximos 7 días" });
    expect(within(dialog2).getByRole("button", { name: "Próximos 14 días" })).toBeInTheDocument();
    expect(within(dialog2).getByRole("button", { name: "Próximos 21 días" })).toBeInTheDocument();
    expect(within(dialog2).getByRole("button", { name: "Este mes" })).toBeInTheDocument();

    fireEvent.click(sevenDaysBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(sevenDaysBtn).toHaveAttribute("aria-pressed", "true");
    expect(applyPeriodBtn).not.toBeDisabled();

    fireEvent.click(applyPeriodBtn);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /Período: 7 días/i })).toHaveTextContent("7 días");
    expect((container.querySelector("#schedule-date-preset") as HTMLSelectElement).value).toBe(
      "NEXT_7_DAYS",
    );
  });

  it("shares translucent Liquid Glass CSS and 2-tab grid support in v2.css", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    expect(v2Css).toContain(".v2-turnos-date-tabs.is-two-cols");
    expect(v2Css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(v2Css).toContain(
      ".v2-turnos-filter-panel .v2-admin-filter-quickbar.is-barber-only .v2-quickbar-period-toggle",
    );
    expect(v2Css).toContain(
      "background: var(--lga-btn-secondary-bg, rgba(255, 255, 255, 0.24)) !important;",
    );
  });
});
