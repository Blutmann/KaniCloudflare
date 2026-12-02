import { render, screen, fireEvent, cleanup, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    const dateInput = screen.getByLabelText("Fecha");
    fireEvent.change(dateInput, { target: { value: yesterday } });

    fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));
    const dialog = screen.getByRole("dialog");

    expect(
      within(dialog).getByRole("heading", { name: "Cerrar turno pasado" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("¿Qué querés hacer con este turno?")).toBeInTheDocument();

    const noShowBtn = within(dialog).getByRole("button", { name: "Marcar inasistencia" });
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
    });

    // Automatically reloaded available slots and removed taken 16:00 slot
    await waitFor(() => {
      expect(mocks.readAvailabilityStartsForRange).toHaveBeenCalledTimes(2);
      expect(within(dialog).queryByRole("button", { name: "16:00" })).toBeNull();
      expect(within(dialog).getByRole("button", { name: "17:30" })).toBeInTheDocument();
    });
  });

  it('uses compact mobile labels ("No asistió" / "Reprogramar") in Cerrar turno pasado modal under 640px', () => {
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
      fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: yesterday } });
      fireEvent.click(screen.getByRole("button", { name: "Cancelar turno" }));

      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("heading", { name: "Cerrar turno pasado" }),
      ).toBeInTheDocument();
      expect(within(dialog).getByText("¿Qué querés hacer con este turno?")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "No asistió" })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Reprogramar" })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Cancelar turno" })).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
