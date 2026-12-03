import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { RealAppointment } from '@/lib/kani-appointments';
import type { ServicePayment } from '@/lib/kani-payments';

const defaultPayments: Partial<ServicePayment>[] = [
  {
    id: 'p-1',
    barberId: 'b-lautaro',
    barberName: 'Lautaro',
    serviceName: 'Corte',
    paymentMethod: 'Tarjeta — Payway',
    collectedAmountArs: 5000,
    finalAmountArs: 28000,
    onlineDepositAmountArs: 5000,
    paymentDate: '2026-11-29',
    appointmentId: 'a-1',
    isDepositMovement: true,
    serviceOrigin: 'online_deposit',
  },
  {
    id: 'p-2',
    barberId: 'b-gonzalo',
    barberName: 'Gonzalo',
    serviceName: 'Corte',
    paymentMethod: 'Mercado Pago',
    collectedAmountArs: 5000,
    finalAmountArs: 28000,
    onlineDepositAmountArs: 5000,
    paymentDate: '2026-11-29',
    appointmentId: 'a-2',
    isDepositMovement: true,
    serviceOrigin: 'online_deposit',
  },
];

const mockState = {
  role: 'ADMIN' as 'ADMIN' | 'MANAGER' | 'BARBER',
  barber_id: null as string | null,
  selectedBarberId: 'ALL',
  setBarberId: vi.fn(),
  payments: [...defaultPayments] as Partial<ServicePayment>[],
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
  ] as Partial<RealAppointment>[],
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

const defaultAppointments: Partial<RealAppointment>[] = [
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
];

describe('V2Insights — Datos', () => {
  beforeEach(() => {
    mockState.role = 'ADMIN';
    mockState.barber_id = null;
    mockState.selectedBarberId = 'ALL';
    mockState.payments = [...defaultPayments];
    mockState.appointments = [...defaultAppointments];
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

  it('excludes incomplete checkout attempts from Cancelaciones, % de la agenda, and total appointments while counting real cancellations', () => {
    mockState.appointments = [
      ...defaultAppointments,
      {
        id: 'a-real-cancel',
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: '13:00',
        statusCode: 'CANCELLED',
        depositPaid: true,
        cancellationReason: 'CLIENT_CANCELLED',
      },
      {
        id: 'a-inc-abandoned',
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: '14:00',
        statusCode: 'CANCELLED',
        depositPaid: false,
        isManual: false,
        origin: 'ONLINE',
        cancellationReason: 'HOLD_ABANDONED',
      },
      {
        id: 'a-inc-expired',
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-11-29',
        time: '15:00',
        statusCode: 'CANCELLED',
        depositPaid: false,
        isManual: false,
        origin: 'ONLINE',
        cancellationReason: 'PAYMENT_EXPIRED',
      },
      {
        id: 'a-inc-flag',
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-11-29',
        time: '16:00',
        statusCode: 'CANCELLED',
        isIncompleteCheckout: true,
      },
    ];

    render(<V2Insights />);

    // 2 confirmed + 1 real cancellation = 3 real appointments (3 incomplete excluded)
    expect(screen.getByText('3 turnos en el período')).toBeInTheDocument();

    const cancellationsCard = screen.getByText('Cancelaciones').closest('article');
    expect(cancellationsCard).not.toBeNull();
    expect(cancellationsCard?.querySelector('strong')).toHaveTextContent('1');
    expect(cancellationsCard).toHaveTextContent('33% de la agenda');
  });

  it('switches between Por fecha de cobro (default) and Por fecha de turno for deposit + balance and shows explanatory note', () => {
    mockState.appointments = [
      {
        id: 'apt-21',
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-12-21',
        time: '15:00',
        statusCode: 'COMPLETED',
      },
    ];
    mockState.payments = [
      {
        id: 'pay-dep-04',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        paymentMethod: 'Tarjeta — Payway',
        collectedAmountArs: 5000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-12-04',
        appointmentId: 'apt-21',
        isDepositMovement: true,
        serviceOrigin: 'online_deposit',
      },
      {
        id: 'pay-bal-21',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 23000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-12-21',
        appointmentId: 'apt-21',
        isDepositMovement: false,
      },
    ];

    render(<V2Insights />);

    // Default criterion is Por fecha de cobro and micro-banner is hidden
    const basisSelect = screen.getByLabelText('Criterio') as HTMLSelectElement;
    expect(basisSelect.value).toBe('payment_date');
    expect(
      screen.queryByText(/Vista por fecha de turno: las señas se imputan al día del turno/),
    ).toBeNull();

    // Select custom range 2026-12-04..2026-12-04
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'CUSTOM' } });
    fireEvent.change(screen.getByLabelText('Fecha desde'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-04' } });

    const cobradoCard = () => screen.getByText('Cobrado').closest('article');
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$5.000');

    // Switch to Por fecha de turno: 04/12 becomes $0 and micro-banner appears
    fireEvent.change(basisSelect, { target: { value: 'appointment_date' } });
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$0');
    expect(
      screen.getByText(
        'Vista por fecha de turno: las señas se imputan al día del turno. Los registros de Pagos no se modifican.',
      ),
    ).toBeInTheDocument();

    // Change range to 2026-12-21..2026-12-21: Por fecha de turno shows $28.000
    fireEvent.change(screen.getByLabelText('Fecha desde'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-21' } });
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$28.000');

    // Switch back to Por fecha de cobro on 21/12: shows $23.000 and hides micro-banner
    fireEvent.change(basisSelect, { target: { value: 'payment_date' } });
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$23.000');
    expect(
      screen.queryByText(/Vista por fecha de turno: las señas se imputan al día del turno/),
    ).toBeNull();
  });

  it('keeps paymentDate for payments without appointmentId or with missing appointment under Por fecha de turno', () => {
    mockState.appointments = [];
    mockState.payments = [
      {
        id: 'pay-walkin',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 12000,
        finalAmountArs: 12000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-12-04',
        appointmentId: null,
        isDepositMovement: false,
      },
      {
        id: 'pay-orphan',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Barba',
        paymentMethod: 'Transferencia',
        collectedAmountArs: 7000,
        finalAmountArs: 7000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-12-04',
        appointmentId: 'apt-missing',
        isDepositMovement: false,
      },
    ];

    render(<V2Insights />);

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'CUSTOM' } });
    fireEvent.change(screen.getByLabelText('Fecha desde'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('Criterio'), { target: { value: 'appointment_date' } });

    const cobradoCard = screen.getByText('Cobrado').closest('article');
    expect(cobradoCard?.querySelector('strong')).toHaveTextContent('$19.000');
  });

  it('Mobile Quickbar (ADMIN): renders [📅][Período][↑↓ Criterio][Barberos], cycles period/criterio/barber in sync with Desktop selects', () => {
    mockState.setBarberId.mockClear();
    const { container } = render(<V2Insights />);

    const panel = container.querySelector('.v2-insights-filter-panel');
    expect(panel).not.toBeNull();
    expect(panel).toHaveClass('v2-turnos-filter-panel');
    expect(panel).not.toHaveClass('is-barber-only');

    const quickbar = container.querySelector('.v2-admin-filter-quickbar');
    expect(quickbar).not.toBeNull();
    expect(quickbar?.querySelectorAll('button')).toHaveLength(4);

    // Desktop 3 selects remain intact inside collapsible container
    const collapsible = container.querySelector('.v2-admin-filter-collapsible');
    expect(collapsible?.querySelector('#v2-insights-period')).not.toBeNull();
    expect(collapsible?.querySelector('#v2-insights-barber')).not.toBeNull();
    expect(collapsible?.querySelector('#v2-insights-basis')).not.toBeNull();

    // Period quickbar cycle: default 7 días -> Este mes -> 30 días -> Hoy -> 7 días
    const periodBtn = quickbar!.querySelector('.v2-quickbar-period-toggle') as HTMLButtonElement;
    expect(periodBtn).toHaveTextContent('7 días');
    expect(periodBtn).toHaveClass('is-cycle');

    fireEvent.click(periodBtn);
    expect(periodBtn).toHaveTextContent('Este mes');
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('ESTE_MES');

    fireEvent.click(periodBtn);
    expect(periodBtn).toHaveTextContent('30 días');
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('ULTIMOS_30');

    fireEvent.click(periodBtn);
    expect(periodBtn).toHaveTextContent('Hoy');
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('HOY');

    fireEvent.click(periodBtn);
    expect(periodBtn).toHaveTextContent('7 días');

    // Criterio quickbar toggle: Por cobro (is-all) <-> Por turno (is-completed) synced with Desktop select
    const basisBtn = quickbar!.querySelector('.v2-quickbar-status-toggle') as HTMLButtonElement;
    expect(basisBtn).toHaveTextContent('Por cobro');
    expect(basisBtn).toHaveClass('is-all');
    expect(basisBtn).toHaveAttribute('data-basis-value', 'payment_date');

    fireEvent.click(basisBtn);
    expect(basisBtn).toHaveTextContent('Por turno');
    expect(basisBtn).toHaveClass('is-completed');
    expect(basisBtn).toHaveAttribute('data-basis-value', 'appointment_date');
    expect((screen.getByLabelText('Criterio') as HTMLSelectElement).value).toBe('appointment_date');
    expect(
      screen.getByText(
        'Vista por fecha de turno: las señas se imputan al día del turno. Los registros de Pagos no se modifican.',
      ),
    ).toBeInTheDocument();

    fireEvent.click(basisBtn);
    expect(basisBtn).toHaveTextContent('Por cobro');
    expect(basisBtn).toHaveClass('is-all');
    expect((screen.getByLabelText('Criterio') as HTMLSelectElement).value).toBe('payment_date');

    // Barber quickbar button cycles ALL -> b-lautaro
    const barberBtn = quickbar!.querySelector('.v2-quickbar-barber-toggle') as HTMLButtonElement;
    expect(barberBtn).toHaveTextContent('Barberos');
    fireEvent.click(barberBtn);
    expect(mockState.setBarberId).toHaveBeenCalledWith('b-lautaro');
  });

  it('Mobile Quickbar (BARBER): hides Barber button and applies 50/50 is-barber-only symmetry', () => {
    mockState.role = 'BARBER';
    mockState.barber_id = 'b-gonzalo';

    const { container } = render(<V2Insights />);

    const panel = container.querySelector('.v2-insights-filter-panel');
    expect(panel).toHaveClass('is-barber-only');

    const quickbar = container.querySelector('.v2-admin-filter-quickbar');
    expect(quickbar).toHaveClass('is-barber-only');
    expect(quickbar?.querySelectorAll('button')).toHaveLength(3);
    expect(quickbar?.querySelector('.v2-quickbar-barber-toggle')).toBeNull();
    expect(quickbar?.querySelector('.v2-quickbar-period-toggle')).toHaveTextContent('7 días');
    expect(quickbar?.querySelector('.v2-quickbar-status-toggle')).toHaveTextContent('Por cobro');
  });

  it('Mobile Quickbar 📅 modal: switches between Fecha (CUSTOM) and Período tabs and updates quickbar state', () => {
    const { container } = render(<V2Insights />);

    const dateBtn = container.querySelector('.v2-quickbar-date-btn') as HTMLButtonElement;
    expect(dateBtn).not.toHaveClass('is-active');

    fireEvent.click(dateBtn);
    expect(screen.getByRole('dialog')).toHaveClass('v2-turnos-date-dialog');

    // Switch to Período tab and apply Ayer
    fireEvent.click(screen.getByRole('tab', { name: 'Período' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ayer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }));

    const periodBtn = container.querySelector('.v2-quickbar-period-toggle') as HTMLButtonElement;
    expect(periodBtn).toHaveTextContent('Ayer');
    expect(periodBtn).toHaveClass('is-custom');
    expect(dateBtn).toHaveClass('is-active');
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('AYER');

    // Re-open modal, switch to Fecha tab, apply 2026-12-04..2026-12-04
    fireEvent.click(dateBtn);
    fireEvent.click(screen.getByRole('tab', { name: 'Fecha' }));
    fireEvent.change(screen.getByLabelText('Fecha desde (modal)'), {
      target: { value: '2026-12-04' },
    });
    fireEvent.change(screen.getByLabelText('Fecha hasta (modal)'), {
      target: { value: '2026-12-04' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar fecha' }));

    expect(periodBtn).toHaveTextContent('04 Dic');
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('CUSTOM');
  });
});
