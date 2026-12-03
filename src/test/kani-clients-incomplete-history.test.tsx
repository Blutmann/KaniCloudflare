import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const { mockStaff } = vi.hoisted(() => ({
  mockStaff: { role: "ADMIN" as "ADMIN" | "MANAGER" | "BARBER", barber_id: null as string | null },
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: {
      user_id: "u-1",
      role: mockStaff.role,
      barber_id: mockStaff.barber_id,
      display_name: mockStaff.role,
      active: true,
    },
    barbers: [{ id: "lautaro", name: "Lautaro" }],
  }),
}));

vi.mock("@/lib/kani-clients-export.functions", () => ({
  staffExportClientsFn: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: vi.fn() },
    rpc: vi.fn().mockResolvedValue({ error: null }),
  },
}));

vi.mock("@/components/kani/v2/data", () => ({
  useV2: () => ({
    loading: false,
    error: "",
    refresh: vi.fn(),
    clients: [
      {
        id: "cli-1",
        name: "Juan Pérez",
        phone: "+54 9 11 5555-1234",
        email: "juan@example.com",
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-11-29T12:00:00Z",
      },
    ],
    appointments: [
      {
        id: "apt-completed",
        clientId: "cli-1",
        name: "Juan Pérez",
        serviceName: "Corte",
        barber: "Lautaro",
        barberId: "lautaro",
        date: "2026-11-20",
        time: "15:00",
        statusCode: "COMPLETED",
      },
      {
        id: "apt-real-cancel",
        clientId: "cli-1",
        name: "Juan Pérez",
        serviceName: "Barba",
        barber: "Lautaro",
        barberId: "lautaro",
        date: "2026-11-25",
        time: "16:00",
        statusCode: "CANCELLED",
        depositPaid: true,
        cancellationReason: "CLIENT_CANCELLED",
      },
      {
        id: "apt-incomplete",
        clientId: "cli-1",
        name: "Juan Pérez",
        serviceName: "Corte y barba",
        barber: "Lautaro",
        barberId: "lautaro",
        date: "2026-11-28",
        time: "17:00",
        statusCode: "CANCELLED",
        depositPaid: false,
        isManual: false,
        origin: "ONLINE",
        cancellationReason: "HOLD_ABANDONED",
      },
    ],
    payments: [],
    memberships: [],
  }),
}));

import { V2Clients } from "@/components/kani/v2/clients";

afterEach(() => {
  cleanup();
  mockStaff.role = "ADMIN";
  mockStaff.barber_id = null;
});

describe("V2Clients — Cancelaciones e historial de intentos Incompletos", () => {
  it("ADMIN: excluye Incompletos del KPI Cancelaciones y los etiqueta como Incompleto en el historial", () => {
    render(<V2Clients />);

    fireEvent.click(screen.getByRole("button", { name: "Ver detalles" }));
    const dialog = screen.getByRole("dialog");

    // KPI Cancelaciones debe contar solo la cancelación real (1), no el intento incompleto
    const cancellationsKpi = within(dialog).getByText("Cancelaciones").closest(".v2-client-kpi");
    expect(cancellationsKpi).not.toBeNull();
    expect(cancellationsKpi?.querySelector("strong")).toHaveTextContent("1");

    // En el historial, el intento incompleto aparece como Incompleto (no Cancelado) y la cancelación real como Cancelado
    expect(within(dialog).getByText("Incompleto")).toBeInTheDocument();
    expect(within(dialog).getAllByText("Cancelado")).toHaveLength(1);
    expect(within(dialog).getByText("Completado")).toBeInTheDocument();
  });

  it("BARBER: oculta intentos Incompletos del historial del cliente y mantiene Cancelaciones = 1", () => {
    mockStaff.role = "BARBER";
    mockStaff.barber_id = "lautaro";

    render(<V2Clients />);

    fireEvent.click(screen.getByRole("button", { name: "Ver detalles" }));
    const dialog = screen.getByRole("dialog");

    const cancellationsKpi = within(dialog).getByText("Cancelaciones").closest(".v2-client-kpi");
    expect(cancellationsKpi?.querySelector("strong")).toHaveTextContent("1");

    expect(within(dialog).queryByText("Incompleto")).toBeNull();
    expect(within(dialog).queryByText(/Corte y barba/)).toBeNull();
    expect(within(dialog).getAllByText("Cancelado")).toHaveLength(1);
  });
});
