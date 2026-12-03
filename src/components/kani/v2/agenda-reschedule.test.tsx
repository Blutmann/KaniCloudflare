import fs from "node:fs";
import path from "node:path";
import { render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, businessDateToday } from "@/lib/kani-mobile-appointments";

type MockAppointment = {
  id: string;
  barberId: string;
  date: string;
  statusCode: "PENDING" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
  time: string;
  endTime?: string;
  name: string;
  phone: string;
  email?: string;
  serviceName: string;
  serviceDuration?: number;
  barber: string;
  servicePrice?: number;
  recurringRuleId?: string | null;
};

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn().mockResolvedValue("CANCELLED"),
  rescheduleAppointment: vi.fn(),
  readAvailabilityStartsForRange: vi.fn(),
  refresh: vi.fn().mockResolvedValue(undefined),
  appointments: [] as MockAppointment[],
  profile: { role: "ADMIN", barber_id: null as string | null, active: true },
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({ barbers: [], profile: mocks.profile }),
}));

vi.mock("./data", () => ({
  useV2: () => ({
    barberId: "ALL",
    setBarberId: vi.fn(),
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
    updateRealAppointmentStatus: (...args: unknown[]) => mocks.updateStatus(...args),
    rescheduleRealAppointment: (...args: unknown[]) => mocks.rescheduleAppointment(...args),
  };
});

vi.mock("@/lib/kani-availability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-availability")>();
  return {
    ...actual,
    readAvailabilityStartsForRange: (...args: unknown[]) =>
      mocks.readAvailabilityStartsForRange(...args),
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

import { V2Appointments } from "./agenda";

function makeAppt(overrides: Partial<MockAppointment> = {}): MockAppointment {
  return {
    id: "apt-1",
    barberId: "barber-lautaro",
    date: addCalendarDays(businessDateToday(), 1),
    statusCode: "CONFIRMED",
    time: "15:00",
    endTime: "15:45",
    name: "Cliente Demo",
    phone: "+54 9 11 2843-6014",
    email: "cliente@example.com",
    serviceName: "Corte",
    serviceDuration: 45,
    barber: "Lautaro",
    servicePrice: 28000,
    recurringRuleId: null,
    ...overrides,
  };
}

function nextWeekdayAfter(baseDate: string, days = 2): string {
  let candidate = addCalendarDays(baseDate, days);
  // Avoid Sunday (0)
  while (new Date(`${candidate}T12:00:00`).getDay() === 0) {
    candidate = addCalendarDays(candidate, 1);
  }
  return candidate;
}

beforeEach(() => {
  window.localStorage?.setItem("kani_admin_turnos_period_v1", "NEXT_10_DAYS");
});

afterEach(() => {
  cleanup();
  mocks.updateStatus.mockReset().mockResolvedValue("CANCELLED");
  mocks.rescheduleAppointment.mockReset();
  mocks.readAvailabilityStartsForRange.mockReset();
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.appointments = [];
  mocks.profile = { role: "ADMIN", barber_id: null, active: true };
  window.localStorage?.clear();
});

describe("V2Appointments — Reschedule modals & in-place flow", () => {
  it('renders "Gestionar turno" modal for future CONFIRMED appointments and completes in-place reschedule', async () => {
    const futureDate = nextWeekdayAfter(businessDateToday(), 1);
    const targetDate = nextWeekdayAfter(businessDateToday(), 3);
    mocks.appointments = [makeAppt({ id: "apt-future", date: futureDate, time: "15:00" })];

    mocks.readAvailabilityStartsForRange.mockResolvedValue([
      {
        barber_id: "barber-lautaro",
        slot_date: futureDate,
        start_time: "17:30:00",
        is_exception: false,
        compatible_services: ["Corte de cabello", "Corte y barba"],
      },
      {
        barber_id: "barber-lautaro",
        slot_date: targetDate,
        start_time: "16:45:00",
        is_exception: false,
        compatible_services: ["Corte de cabello", "Corte y barba"],
      },
    ]);

    mocks.rescheduleAppointment.mockResolvedValue({
      ok: true,
      appointmentId: "apt-future",
      barberId: "barber-lautaro",
      barberName: "Lautaro",
      previousBookingDate: futureDate,
      previousStartTime: "15:00",
      newBookingDate: targetDate,
      newStartTime: "16:45",
      newEndTime: "17:30",
      rescheduleCount: 1,
      rescheduledAt: new Date().toISOString(),
      warnings: [],
    });

    render(<V2Appointments />);

    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByRole("heading", { name: "Gestionar turno" })).toBeInTheDocument();
    expect(within(dialog).getByText("¿Querés reprogramarlo o cancelarlo?")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Reprogramar turno" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancelar turno" })).toBeInTheDocument();

    // Enter in-place reschedule step
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprogramar turno" }));
    expect(within(dialog).getByRole("heading", { name: "Reprogramar turno" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Volver" })).toBeInTheDocument();

    // Confirm button starts disabled until a slot is selected
    const confirmBtn = within(dialog).getByRole("button", { name: "Confirmar reprogramación" });
    expect(confirmBtn).toBeDisabled();

    // Pick new date
    const dateInput = within(dialog).getByLabelText("Nueva fecha");
    fireEvent.change(dateInput, { target: { value: targetDate } });

    const slotBtn = await within(dialog).findByRole("button", { name: "16:45" });
    fireEvent.click(slotBtn);
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(mocks.rescheduleAppointment).toHaveBeenCalledWith({
        appointmentId: "apt-future",
        newBookingDate: targetDate,
        newStartTime: "16:45",
      });
    });
    expect(mocks.refresh).toHaveBeenCalledWith({ silent: true });
  });

  it('renders "Cerrar turno pasado" modal with 50/50 row 1 (No asistió / Reprogramar) and rescues past CONFIRMED appointment', async () => {
    const yesterday = addCalendarDays(businessDateToday(), -1);
    const futureDate = nextWeekdayAfter(businessDateToday(), 2);
    mocks.appointments = [
      makeAppt({
        id: "apt-past",
        date: yesterday,
        time: "10:00",
        endTime: "10:45",
        statusCode: "CONFIRMED",
      }),
    ];

    mocks.readAvailabilityStartsForRange.mockResolvedValue([
      {
        barber_id: "barber-lautaro",
        slot_date: futureDate,
        start_time: "18:15:00",
        is_exception: false,
        compatible_services: ["Corte de cabello"],
      },
    ]);

    render(<V2Appointments />);

    // Open filters to navigate to yesterday
    fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
    fireEvent.change(screen.getByLabelText("Día puntual"), { target: { value: yesterday } });
    fireEvent.click(screen.getByRole("button", { name: "Ver este día" }));

    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    expect(
      within(dialog).getByRole("heading", { name: "Cerrar turno pasado" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("¿Qué querés hacer con este turno?")).toBeInTheDocument();

    const noShowBtn = within(dialog).getByRole("button", { name: "Marcar ausente" });
    const rescheduleBtn = within(dialog).getByRole("button", { name: "Reprogramar turno" });
    const cancelBtn = within(dialog).getByRole("button", { name: "Cancelar turno" });
    expect(noShowBtn).toBeInTheDocument();
    expect(rescheduleBtn).toBeEnabled();
    expect(cancelBtn).toBeInTheDocument();

    // Row 1 uses 50/50 2-column grid
    expect(noShowBtn.parentElement).toHaveClass("v2-reschedule-row-pair");
    expect(rescheduleBtn.parentElement).toHaveClass("v2-reschedule-row-pair");

    fireEvent.click(rescheduleBtn);
    expect(within(dialog).getByRole("heading", { name: "Reprogramar turno" })).toBeInTheDocument();

    // Go back with ← Volver
    fireEvent.click(within(dialog).getByRole("button", { name: "Volver" }));
    expect(
      within(dialog).getByRole("heading", { name: "Cerrar turno pasado" }),
    ).toBeInTheDocument();
  });

  it("disables rescheduling for recurring/fixed appointments with a clear notice", () => {
    const futureDate = nextWeekdayAfter(businessDateToday(), 1);
    mocks.appointments = [
      makeAppt({
        id: "apt-fixed",
        date: futureDate,
        time: "15:00",
        recurringRuleId: "rule-fixed-1",
      }),
    ];

    render(<V2Appointments />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    const rescheduleBtn = within(dialog).getByRole("button", { name: "Reprogramar turno" });
    expect(rescheduleBtn).toBeDisabled();
    expect(
      within(dialog).getByText("Los turnos fijos no se pueden reprogramar en esta versión."),
    ).toBeInTheDocument();
  });

  it("shows aria-live slot_conflict error and automatically reloads available slots when slot is taken", async () => {
    const futureDate = nextWeekdayAfter(businessDateToday(), 2);
    mocks.appointments = [makeAppt({ id: "apt-conflict", date: futureDate, time: "11:00" })];

    mocks.readAvailabilityStartsForRange
      .mockResolvedValueOnce([
        {
          barber_id: "barber-lautaro",
          slot_date: futureDate,
          start_time: "16:00:00",
          is_exception: false,
          compatible_services: ["Corte de cabello"],
        },
        {
          barber_id: "barber-lautaro",
          slot_date: futureDate,
          start_time: "17:30:00",
          is_exception: false,
          compatible_services: ["Corte de cabello"],
        },
      ])
      .mockResolvedValueOnce([
        {
          barber_id: "barber-lautaro",
          slot_date: futureDate,
          start_time: "17:30:00",
          is_exception: false,
          compatible_services: ["Corte de cabello"],
        },
      ]);

    const conflictErr = new Error("SLOT_ALREADY_BOOKED");
    mocks.rescheduleAppointment.mockRejectedValueOnce(conflictErr);

    render(<V2Appointments />);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Reprogramar turno" }));

    const slot16 = await within(dialog).findByRole("button", { name: "16:00" });
    fireEvent.click(slot16);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar reprogramación" }));

    await waitFor(() => {
      const liveRegion = dialog.querySelector('[aria-live="polite"]');
      expect(liveRegion).toHaveTextContent("Ese horario ya no está disponible");
      const alertNode = within(dialog).getByRole("alert");
      expect(alertNode).toHaveTextContent("Ese horario ya no está disponible");
    });

    // Automatically reloaded available slots and removed taken 16:00 slot
    await waitFor(() => {
      expect(mocks.readAvailabilityStartsForRange).toHaveBeenCalledTimes(2);
      expect(within(dialog).queryByRole("button", { name: "16:00" })).toBeNull();
      expect(within(dialog).getByRole("button", { name: "17:30" })).toBeInTheDocument();
    });
  });

  it('uses unified "Marcar ausente" / "Reprogramar" labels in Cerrar turno pasado modal under 640px', () => {
    const originalMatchMedia = window.matchMedia;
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
      const yesterday = addCalendarDays(businessDateToday(), -1);
      mocks.appointments = [
        makeAppt({
          id: "apt-past-mob",
          date: yesterday,
          time: "10:00",
          endTime: "10:45",
          statusCode: "CONFIRMED",
        }),
      ];

      render(<V2Appointments />);
      fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
      fireEvent.change(screen.getByLabelText("Día puntual"), { target: { value: yesterday } });
      fireEvent.click(screen.getByRole("button", { name: "Ver este día" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));

      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("heading", { name: "Cerrar turno pasado" }),
      ).toBeInTheDocument();
      expect(within(dialog).getByText("¿Qué querés hacer con este turno?")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Marcar ausente" })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Reprogramar" })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Cancelar turno" })).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("renders polished anatomy: pinned header/footer, scrollable body, clean summary, unified date trigger, aria-pressed, and logical tab order", async () => {
    const futureDate = "2026-12-09";
    mocks.appointments = [
      makeAppt({
        id: "apt-polish",
        date: futureDate,
        time: "15:00",
        name: "Sebastián Alejandro Domínguez Villalobos",
        serviceName: "Corte + barba",
        barber: "Lautaro",
      }),
    ];

    // 20 slots to verify many_slots scrolls inside the central body
    const manySlots = Array.from({ length: 20 }, (_, idx) => {
      const totalMinutes = 9 * 60 + idx * 30;
      const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
      const mm = String(totalMinutes % 60).padStart(2, "0");
      return {
        barber_id: "barber-lautaro",
        slot_date: futureDate,
        start_time: `${hh}:${mm}:00`,
        is_exception: false,
        compatible_services: ["Corte y barba"],
      };
    });
    mocks.readAvailabilityStartsForRange.mockResolvedValue(manySlots);

    render(<V2Appointments />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
    fireEvent.change(screen.getByLabelText("Día puntual"), { target: { value: futureDate } });
    fireEvent.click(screen.getByRole("button", { name: "Ver este día" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));

    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprogramar turno" }));

    // Pinned flex modal container
    expect(dialog).toHaveClass("v2-reschedule-dialog", "flex", "flex-col", "overflow-hidden");

    // Fixed header with icon-only ghost Volver and Cerrar
    const backBtn = within(dialog).getByRole("button", { name: "Volver" });
    const closeBtn = within(dialog).getByRole("button", { name: "Cerrar" });
    expect(backBtn).toHaveClass("v2-reschedule-icon-btn");
    expect(backBtn.textContent?.trim()).toBe("");
    expect(closeBtn).toHaveClass("v2-reschedule-icon-btn");
    expect(backBtn.closest(".v2-reschedule-header")).toHaveClass("shrink-0");

    // Clean summary without inner box, with compact previous schedule and non-wrapping hs
    const scrollBody = within(dialog).getByTestId("reschedule-scroll-body");
    expect(scrollBody).toHaveClass("overflow-y-auto", "min-h-0", "flex-1");
    expect(dialog.querySelector(".v2-cancel-appointment-summary")).toBeNull();
    expect(
      within(scrollBody).getByText("Sebastián Alejandro Domínguez Villalobos"),
    ).toBeInTheDocument();
    expect(within(scrollBody).getByText("Corte y barba · Lautaro")).toBeInTheDocument();
    expect(within(scrollBody).getByText(/Anterior: Mié 9 de dic ·/)).toBeInTheDocument();
    const hsSpan = within(scrollBody).getByText("15:00 hs");
    expect(hsSpan).toHaveClass("whitespace-nowrap");

    // Unified date field showing long readable date with no duplicated date label below
    expect(within(scrollBody).getByText("9 de diciembre de 2026")).toBeInTheDocument();
    expect(within(scrollBody).getByText("Horarios disponibles · Lautaro")).toBeInTheDocument();

    // Many slots rendered inside scrollable body with responsive 3/4-col grid
    const firstSlot = await within(scrollBody).findByRole("button", { name: "09:00" });
    const secondSlot = within(scrollBody).getByRole("button", { name: "09:30" });
    const slotsGrid = firstSlot.parentElement;
    expect(slotsGrid).toHaveClass("grid-cols-3", "sm:grid-cols-4", "gap-2");
    expect(within(scrollBody).getAllByRole("button").length).toBeGreaterThanOrEqual(19);

    // aria-pressed toggling
    expect(firstSlot).toHaveAttribute("aria-pressed", "false");
    expect(secondSlot).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(firstSlot);
    expect(firstSlot).toHaveAttribute("aria-pressed", "true");
    expect(secondSlot).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(secondSlot);
    expect(firstSlot).toHaveAttribute("aria-pressed", "false");
    expect(secondSlot).toHaveAttribute("aria-pressed", "true");

    // Pinned footer with CTA outside scroll body
    const confirmBtn = within(dialog).getByRole("button", { name: "Confirmar reprogramación" });
    expect(scrollBody.contains(confirmBtn)).toBe(false);
    expect(confirmBtn.closest(".v2-reschedule-footer")).toHaveClass("shrink-0");

    // Logical Tab order: Volver -> Cerrar -> Nueva fecha -> Horarios -> Confirmar
    const tabbables = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])"),
    );
    const backIdx = tabbables.indexOf(backBtn);
    const closeIdx = tabbables.indexOf(closeBtn);
    const dateIdx = tabbables.indexOf(within(dialog).getByLabelText("Nueva fecha"));
    const slotIdx = tabbables.indexOf(firstSlot);
    const confirmIdx = tabbables.indexOf(confirmBtn);
    expect(backIdx).toBeGreaterThanOrEqual(0);
    expect(backIdx).toBeLessThan(closeIdx);
    expect(closeIdx).toBeLessThan(dateIdx);
    expect(dateIdx).toBeLessThan(slotIdx);
    expect(slotIdx).toBeLessThan(confirmIdx);
  });

  it("shows empty_slots state when a date has no available times and locks controls during submitting", async () => {
    const futureDate = nextWeekdayAfter(businessDateToday(), 2);
    const emptyDate = nextWeekdayAfter(businessDateToday(), 4);
    mocks.appointments = [makeAppt({ id: "apt-states", date: futureDate, time: "11:00" })];

    mocks.readAvailabilityStartsForRange
      .mockResolvedValueOnce([]) // initial empty
      .mockResolvedValueOnce([
        {
          barber_id: "barber-lautaro",
          slot_date: emptyDate,
          start_time: "16:30:00",
          is_exception: false,
          compatible_services: ["Corte de cabello"],
        },
      ]);

    let resolveSubmit: ((val: unknown) => void) | undefined;
    mocks.rescheduleAppointment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    render(<V2Appointments />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir fecha o rango" }));
    fireEvent.change(screen.getByLabelText("Día puntual"), { target: { value: futureDate } });
    fireEvent.click(screen.getByRole("button", { name: "Ver este día" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Reprogramar turno" }));

    // Empty state
    const emptyBox = await within(dialog).findByTestId("reschedule-slots-empty");
    expect(emptyBox).toHaveTextContent("No hay horarios disponibles para esta fecha");
    expect(within(dialog).getByRole("button", { name: "Confirmar reprogramación" })).toBeDisabled();

    // Switch to date with available slot and submit
    fireEvent.change(within(dialog).getByLabelText("Nueva fecha"), {
      target: { value: emptyDate },
    });
    const slotBtn = await within(dialog).findByRole("button", { name: "16:30" });
    fireEvent.click(slotBtn);

    const confirmBtn = within(dialog).getByRole("button", { name: "Confirmar reprogramación" });
    fireEvent.click(confirmBtn);

    // Submitting state locks CTA, Volver, Cerrar and prevents double submit
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Reprogramando…" })).toBeDisabled();
    });
    expect(within(dialog).getByRole("button", { name: "Volver" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cerrar" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprogramando…" }));
    expect(mocks.rescheduleAppointment).toHaveBeenCalledTimes(1);

    resolveSubmit?.({
      ok: true,
      appointmentId: "apt-states",
      barberId: "barber-lautaro",
      barberName: "Lautaro",
      previousBookingDate: futureDate,
      previousStartTime: "11:00",
      newBookingDate: emptyDate,
      newStartTime: "16:30",
      newEndTime: "17:15",
      rescheduleCount: 1,
      rescheduledAt: new Date().toISOString(),
      warnings: [],
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("enforces CSS fixes against Liquid Glass overrides (invisible date overlay, 36x36 1:1 ghost icons, transparent footer, gold selected slot)", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    const liquidGlassCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/experimental/liquid-glass.css"),
      "utf8",
    );

    // 0. Roomier pinned modal max-height for full days
    expect(v2Css).toContain("max-height: min(88dvh, 700px) !important;");

    // 1. Invisible native date input overlay including WebKit/Safari pseudo-elements
    expect(v2Css).toContain('input[type="date"].v2-reschedule-date-native');
    expect(v2Css).toContain("::-webkit-date-and-time-value");
    expect(v2Css).toContain("opacity: 0 !important");

    // 2. Strict 36x36 1:1 ghost icon buttons excluded from global 46px dialog button rule
    expect(liquidGlassCss).toContain(":not(.v2-reschedule-icon-btn):not(.v2-reschedule-slot-btn)");
    expect(v2Css).toContain("width: 36px !important;");
    expect(v2Css).toContain("height: 36px !important;");
    expect(v2Css).toContain("aspect-ratio: 1 / 1 !important;");

    // 3. Transparent Liquid Glass footer without solid white box
    expect(v2Css).toMatch(/\.v2-reschedule-footer\s*\{[^}]*background:\s*transparent !important/s);
    expect(v2Css).toContain("border-top: 1px solid rgba(28, 25, 23, 0.08);");

    // 4. High-specificity gold gradient active slot pill
    expect(v2Css).toContain("linear-gradient(135deg, #F3E5C3 0%, #DFC996 100%) !important");
    expect(v2Css).toContain("border: 1.5px solid #9A7B3E !important;");
    expect(v2Css).toContain("color: #1C1917 !important;");
  });
});
