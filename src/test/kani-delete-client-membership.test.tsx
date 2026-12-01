import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedStaff } from "@/lib/kani-auth";

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  delete: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  rpc: vi.fn(),
  notifyActivityChanged: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (...args: unknown[]) => mockSupabase.from(...args),
    rpc: (...args: unknown[]) => mockSupabase.rpc(...args),
    auth: {
      getSession: async () => ({ data: { session: { access_token: "test-token" } } }),
    },
  },
}));

vi.mock("@/lib/kani-admin-activity", () => ({
  notifyActivityChanged: () => mockSupabase.notifyActivityChanged(),
}));

import {
  createClientMembership,
  deleteClientMembership,
  resetFallbackStoresForTesting,
  type ClientMembershipRecord,
} from "@/lib/kani-recurrences-memberships";
import { EditMembershipModal } from "@/components/kani/v2/MembershipCard";

const adminStaff: AuthenticatedStaff = {
  user: { id: "staff-admin-1", email: "admin@kanibarber.com" },
  profile: {
    role: "ADMIN",
    barber_id: null,
    display_name: "KANI Admin",
    active: true,
  },
  barbers: [{ id: "lautaro", name: "Lautaro" }],
};

const managerStaff: AuthenticatedStaff = {
  user: { id: "staff-manager-1", email: "manager@kanibarber.com" },
  profile: {
    role: "MANAGER",
    barber_id: null,
    display_name: "Encargado",
    active: true,
  },
  barbers: [{ id: "lautaro", name: "Lautaro" }],
};

const barberStaff: AuthenticatedStaff = {
  user: { id: "staff-barber-1", email: "lautaro@kanibarber.com" },
  profile: {
    role: "BARBER",
    barber_id: "lautaro",
    display_name: "Lautaro",
    active: true,
  },
  barbers: [{ id: "lautaro", name: "Lautaro" }],
};

function makeMembership(overrides: Partial<ClientMembershipRecord> = {}): ClientMembershipRecord {
  return {
    id: "mem-123",
    clientId: "client-1",
    clientName: "Martín Gómez",
    clientPhone: "+54 9 11 5555-1234",
    clientEmail: "martin@example.com",
    barberId: "lautaro",
    barberName: "Lautaro",
    planName: "Membresía 4 servicios",
    packageSize: 4,
    discountPercent: 15,
    subtotalArs: 112000,
    discountAmountArs: 16800,
    totalPriceArs: 95200,
    totalSessions: 4,
    consumedSessions: 0,
    remainingSessions: 4,
    status: "ACTIVE",
    paymentMethod: "Efectivo",
    paymentId: "pay-999",
    paidAt: "2026-12-01T14:00:00.000Z",
    expiresAt: "2027-03-01",
    expiresUpdatedBy: null,
    expiresUpdatedAt: null,
    notes: null,
    publicToken: "abc123token4567890",
    publicTokenCreatedAt: "2026-12-01T14:00:00.000Z",
    publicTokenRevokedAt: null,
    createdByUserId: "staff-admin-1",
    createdByDisplayName: "KANI Admin",
    createdAt: "2026-12-01T14:00:00.000Z",
    updatedAt: "2026-12-01T14:00:00.000Z",
    items: [
      {
        id: "item-1",
        membershipId: "mem-123",
        serviceId: "corte",
        serviceName: "Corte",
        unitPriceSnapshotArs: 28000,
        totalQuantity: 4,
        consumedQuantity: 0,
        remainingQuantity: 4,
      },
    ],
    consumptions: [],
    events: [],
    ...overrides,
  };
}

describe("deleteClientMembership (lógica y RPC atómica)", () => {
  beforeEach(() => {
    resetFallbackStoresForTesting();
    mockSupabase.from.mockReset();
    mockSupabase.delete.mockReset();
    mockSupabase.eq.mockReset();
    mockSupabase.select.mockReset();
    mockSupabase.rpc.mockReset();
    mockSupabase.notifyActivityChanged.mockReset();

    mockSupabase.select.mockResolvedValue({
      data: [{ id: "mem-123", payment_id: "pay-999" }],
      error: null,
    });
    mockSupabase.eq.mockImplementation(() => ({ select: mockSupabase.select }));
    mockSupabase.delete.mockImplementation(() => ({ eq: mockSupabase.eq }));
    mockSupabase.from.mockImplementation(() => ({ delete: mockSupabase.delete }));
  });

  it("rechaza roles no ADMIN (MANAGER y BARBER) sin invocar Supabase", async () => {
    await expect(deleteClientMembership("mem-123", managerStaff)).rejects.toThrow(
      "Solo un administrador puede eliminar membresías.",
    );
    await expect(deleteClientMembership("mem-123", barberStaff)).rejects.toThrow(
      "Solo un administrador puede eliminar membresías.",
    );
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
    expect(mockSupabase.from).not.toHaveBeenCalled();
    expect(mockSupabase.notifyActivityChanged).not.toHaveBeenCalled();
  });

  it("rechaza ID vacío o con espacios sin invocar Supabase", async () => {
    await expect(deleteClientMembership("   ", adminStaff)).rejects.toThrow(
      "ID de membresía inválido.",
    );
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("envía p_delete_payment: false por defecto a la RPC admin_delete_client_membership", async () => {
    mockSupabase.rpc.mockResolvedValueOnce({
      data: { deleted: true, success: true, deleted_id: "mem-123", payment_deleted: false },
      error: null,
    });

    const result = await deleteClientMembership("  mem-123  ", adminStaff);

    expect(result).toEqual({ success: true, deleted: true, paymentDeleted: false });
    expect(mockSupabase.rpc).toHaveBeenCalledWith("admin_delete_client_membership", {
      p_membership_id: "mem-123",
      p_delete_payment: false,
    });
    expect(mockSupabase.from).not.toHaveBeenCalled();
    expect(mockSupabase.notifyActivityChanged).toHaveBeenCalledTimes(1);
  });

  it("envía p_delete_payment: true a la RPC admin_delete_client_membership cuando se solicita borrar el pago", async () => {
    mockSupabase.rpc.mockResolvedValueOnce({
      data: { deleted: true, success: true, deleted_id: "mem-123", payment_deleted: true },
      error: null,
    });

    const result = await deleteClientMembership("mem-123", adminStaff, { deletePayment: true });

    expect(result).toEqual({ success: true, deleted: true, paymentDeleted: true });
    expect(mockSupabase.rpc).toHaveBeenCalledWith("admin_delete_client_membership", {
      p_membership_id: "mem-123",
      p_delete_payment: true,
    });
    expect(mockSupabase.notifyActivityChanged).toHaveBeenCalledTimes(1);
  });

  it("propaga el error real de la RPC sin ReferenceError", async () => {
    mockSupabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "MEMBERSHIP_NOT_FOUND: No se encontró la membresía." },
    });

    await expect(deleteClientMembership("mem-123", adminStaff)).rejects.toThrow(
      "MEMBERSHIP_NOT_FOUND: No se encontró la membresía.",
    );
    expect(mockSupabase.notifyActivityChanged).not.toHaveBeenCalled();
  });

  it("hace fallback a supabase.from('client_memberships').delete().eq('id', cleanId) ante PGRST202 y protege contra 0 filas por RLS", async () => {
    mockSupabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST202", message: "Could not find function admin_delete_client_membership" },
    });

    const okRes = await deleteClientMembership("mem-123", adminStaff, { deletePayment: false });
    expect(okRes).toEqual({ success: true, deleted: true, paymentDeleted: false });
    expect(mockSupabase.from).toHaveBeenCalledWith("client_memberships");
    expect(mockSupabase.eq).toHaveBeenCalledWith("id", "mem-123");

    // 0 filas eliminadas -> error explícito, no fallo silencioso
    mockSupabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST202", message: "Could not find function admin_delete_client_membership" },
    });
    mockSupabase.select.mockResolvedValueOnce({ data: [], error: null });

    await expect(deleteClientMembership("mem-inexistente", adminStaff)).rejects.toThrow(
      "No se encontró la membresía o no tenés permisos para eliminarla.",
    );
  });

  it("elimina del fallbackMembershipsStore en modo test/offline cuando la membresía existe localmente", async () => {
    mockSupabase.rpc.mockRejectedValue(new Error("PGRST202"));
    const created = await createClientMembership(
      {
        clientId: "client-1",
        clientName: "Cliente Test",
        barberId: "lautaro",
        barberName: "Lautaro",
        packageSize: 4,
        items: [{ serviceName: "Corte", quantity: 4 }],
      },
      adminStaff,
    );

    mockSupabase.notifyActivityChanged.mockClear();
    mockSupabase.select.mockResolvedValueOnce({
      data: null,
      error: { message: "offline-test-fallback" },
    });

    const result = await deleteClientMembership(created.id, adminStaff, { deletePayment: false });
    expect(result).toEqual({ success: true, deleted: true, paymentDeleted: false });
    expect(mockSupabase.notifyActivityChanged).toHaveBeenCalledTimes(1);
  });
});

describe("EditMembershipModal — Modal Eliminar membresía con checkbox de pago asociado", () => {
  afterEach(() => {
    cleanup();
  });

  function renderModal(
    membership: ClientMembershipRecord,
    onDeleteMembership = vi.fn().mockResolvedValue(undefined),
  ) {
    render(
      <EditMembershipModal
        membership={membership}
        appointments={[]}
        isOperator={true}
        busy={false}
        isRegenerating={false}
        copied={false}
        onClose={vi.fn()}
        onCopyLink={vi.fn()}
        onRegenerateToken={vi.fn().mockResolvedValue(undefined)}
        onRegisterPayment={vi.fn().mockResolvedValue(undefined)}
        onConsumeSession={vi.fn().mockResolvedValue(undefined)}
        onRefundSession={vi.fn().mockResolvedValue(undefined)}
        onUpdateDetails={vi.fn().mockResolvedValue(undefined)}
        onRenew={vi.fn()}
        canDelete={true}
        onDeleteMembership={onDeleteMembership}
      />,
    );
    return { onDeleteMembership };
  }

  it("con paymentId y consumedSessions === 0: muestra checkbox marcado por defecto, monto/método, helper dinámico y envía { deletePayment: true }", async () => {
    const membership = makeMembership({
      paymentId: "pay-999",
      paymentMethod: "Efectivo",
      totalPriceArs: 95200,
      consumedSessions: 0,
      remainingSessions: 4,
    });
    const { onDeleteMembership } = renderModal(membership);

    fireEvent.click(screen.getByRole("button", { name: /Eliminar membresía/i }));

    const confirmHeading = await screen.findByRole("heading", { name: /^Eliminar membresía$/i });
    const confirmDialog = confirmHeading.closest('[role="dialog"]') as HTMLElement;
    expect(confirmDialog).not.toBeNull();

    const checkbox = within(confirmDialog).getByRole("checkbox", {
      name: /Eliminar también el pago registrado/i,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(within(confirmDialog).getByText(/\$95\.200 · Efectivo/)).toBeInTheDocument();
    expect(
      within(confirmDialog).getByText("Se eliminará también el movimiento de caja asociado."),
    ).toBeInTheDocument();

    // Destildar -> cambia helper
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(
      within(confirmDialog).getByText("El pago seguirá figurando en el historial de caja."),
    ).toBeInTheDocument();

    // Cerrar y volver a abrir -> resetea a true por defecto
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /^Cancelar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Eliminar membresía/i }));
    const reopenedHeading = await screen.findByRole("heading", { name: /^Eliminar membresía$/i });
    const reopenedDialog = reopenedHeading.closest('[role="dialog"]') as HTMLElement;
    const reopenedCheckbox = within(reopenedDialog).getByRole("checkbox", {
      name: /Eliminar también el pago registrado/i,
    }) as HTMLInputElement;
    expect(reopenedCheckbox.checked).toBe(true);

    // Confirmar -> pasa { deletePayment: true }
    fireEvent.click(within(reopenedDialog).getByRole("button", { name: /^Eliminar$/i }));
    await waitFor(() => {
      expect(onDeleteMembership).toHaveBeenCalledWith(membership, { deletePayment: true });
    });
  });

  it("con paymentId y consumedSessions > 0: muestra checkbox desmarcado por defecto con nota de sesiones consumidas y envía { deletePayment: false }", async () => {
    const membership = makeMembership({
      paymentId: "pay-999",
      paymentMethod: "Transferencia",
      totalPriceArs: 95200,
      consumedSessions: 2,
      remainingSessions: 2,
    });
    const { onDeleteMembership } = renderModal(membership);

    fireEvent.click(screen.getByRole("button", { name: /Eliminar membresía/i }));

    const confirmHeading = await screen.findByRole("heading", { name: /^Eliminar membresía$/i });
    const confirmDialog = confirmHeading.closest('[role="dialog"]') as HTMLElement;

    const checkbox = within(confirmDialog).getByRole("checkbox", {
      name: /Eliminar también el pago registrado/i,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(
      within(confirmDialog).getByText("El pago seguirá figurando en el historial de caja."),
    ).toBeInTheDocument();
    expect(within(confirmDialog).getByText(/Ya tiene 2 sesiones consumidas\./)).toBeInTheDocument();

    fireEvent.click(within(confirmDialog).getByRole("button", { name: /^Eliminar$/i }));
    await waitFor(() => {
      expect(onDeleteMembership).toHaveBeenCalledWith(membership, { deletePayment: false });
    });
  });

  it("sin paymentId (PENDING_PAYMENT): no muestra el checkbox y envía { deletePayment: false }", async () => {
    const membership = makeMembership({
      status: "PENDING_PAYMENT",
      paymentId: null,
      paymentMethod: null,
      paidAt: null,
      consumedSessions: 0,
      remainingSessions: 4,
    });
    const { onDeleteMembership } = renderModal(membership);

    fireEvent.click(screen.getByRole("button", { name: /Eliminar membresía/i }));

    const confirmHeading = await screen.findByRole("heading", { name: /^Eliminar membresía$/i });
    const confirmDialog = confirmHeading.closest('[role="dialog"]') as HTMLElement;

    expect(
      within(confirmDialog).queryByRole("checkbox", {
        name: /Eliminar también el pago registrado/i,
      }),
    ).toBeNull();

    fireEvent.click(within(confirmDialog).getByRole("button", { name: /^Eliminar$/i }));
    await waitFor(() => {
      expect(onDeleteMembership).toHaveBeenCalledWith(membership, { deletePayment: false });
    });
  });
});
