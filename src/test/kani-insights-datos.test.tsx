import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';

const mockState = {
  role: 'ADMIN' as 'ADMIN' | 'MANAGER' | 'BARBER',
  barber_id: null as string | null,
  selectedBarberId: 'ALL',
  setBarberId: vi.fn(),
  payments: [
    {
      id: 'p-1',
      barberId: 'b-lautaro',
      barberName: 'Lautaro',
      serviceName: 'Corte',
      paymentMethod: 'Tarjeta — Payway',
      collectedAmountArs: 5000,
      servicePriceArs: 28000,
      paymentDate: '2026-11-29',
      paymentTime: '11:00',
      appointmentId: 'a-1',
      origin: 'ONLINE_DEPOSIT',
    },
    {
      id: 'p-2',
      barberId: 'b-gonzalo',
      barberName: 'Gonzalo',
      serviceName: 'Corte',
      paymentMethod: 'Mercado Pago',
      collectedAmountArs: 5000,
      servicePriceArs: 28000,
      paymentDate: '2026-11-29',
      paymentTime: '12:00',
      appointmentId: 'a-2',
      origin: 'ONLINE_DEPOSIT',
    },
  ],
  appointments: [
    {
      id: 'a-1',
      barberId: 'b-lautaro',
      barber: 'Lautaro',
      date: '2026-11-29',
      time: '11:00',
      statusCode: 'CONFIRMED',
    },
    {
      id: 'a-2',
      barberId: 'b-gonzalo',
      barber: 'Gonzalo',
      date: '2026-11-29',
      time: '12:00',
      statusCode: 'CONFIRMED',
    },
  ],
};

vi.mock('@/lib/kani-mobile-appointments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/kani-mobile-appointments')>();
  return {
    ...actual,
    businessDateToday: () => '2026-11-29',
  };
});

vi.mock('@/lib/kani-admin-context', () => ({
  useAdminStaff: () => ({
    user: { id: 'u-1' },
    profile: {
      role: mockState.role,
      barber_id: mockState.barber_id,
      display_name: mockState.role,
      active: true,
    },
    barbers: [
      { id: 'b-lautaro', name: 'Lautaro', active: true },
      { id: 'b-gonzalo', name: 'Gonzalo', active: true },
    ],
  }),
  AdminStaffProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/kani/v2/data', () => ({
  useV2: () => ({
    appointments: mockState.appointments,
    payments: mockState.payments,
    starts: [],
    services: [],
    clients: [],
    memberships: [],
    membershipsError: null,
    depositSupported: true,
    loading: false,
    error: '',
    refresh: vi.fn(),
    refreshMemberships: vi.fn(),
    setClients: vi.fn(),
    barberId: mockState.selectedBarberId,
    setBarberId: mockState.setBarberId,
  }),
}));

import { V2Insights } from '@/components/kani/v2/insights';

describe('V2Insights — Datos', () => {
  beforeEach(() => {
    mockState.role = 'ADMIN';
    mockState.barber_id = null;
    mockState.selectedBarberId = 'ALL';
  });

  afterEach(() => {
    cleanup();
  });

  it('shows Payway and Mercado Pago (replacing Tarjeta — Payway) and allows ADMIN/MANAGER to see all barbers', () => {
    const { unmount } = render(<V2Insights />);

    expect(screen.getByText('Payway')).toBeInTheDocument();
    expect(screen.getByText('Mercado Pago')).toBeInTheDocument();
    expect(screen.queryByText('Tarjeta — Payway')).toBeNull();
    expect(screen.getByText(/Señas de Lautaro y Valentín/)).toBeInTheDocument();
    expect(screen.getByText(/Señas de Gonzalo/)).toBeInTheDocument();

    const select = screen.getByLabelText('Barbero') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['Todo Kani', 'Lautaro', 'Gonzalo']);
    unmount();

    mockState.role = 'MANAGER';
    render(<V2Insights />);
    const managerSelect = screen.getByLabelText('Barbero') as HTMLSelectElement;
    expect(managerSelect.disabled).toBe(false);
    expect(Array.from(managerSelect.options).map((o) => o.text)).toEqual(['Todo Kani', 'Lautaro', 'Gonzalo']);
  });

  it('scopes BARBER strictly to their own data and disables switching to other barbers', () => {
    mockState.role = 'BARBER';
    mockState.barber_id = 'b-gonzalo';

    render(<V2Insights />);

    const select = screen.getByLabelText('Tu agenda') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['Gonzalo']);
    expect(screen.getByText('1 turno en el período')).toBeInTheDocument();
  });
});
