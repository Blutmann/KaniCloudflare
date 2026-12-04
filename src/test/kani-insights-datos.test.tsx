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
    expect(screen.getByText('Valen/Lauti (Bco. Prov. Lauti) · 1 · 50%')).toBeInTheDocument();
    expect(screen.getByText(/Señas de Gonzalo/)).toBeInTheDocument();

    const select = screen.getByLabelText('Barbero') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['Todo Kani', 'Lautaro', 'Gonzalo']);
    unmount();

    mockState.role = 'MANAGER';
    mockState.selectedBarberId = 'b-lautaro';
    render(<V2Insights />);
    const managerSelect = screen.getByLabelText('Barbero') as HTMLSelectElement;
    expect(managerSelect.disabled).toBe(false);
    expect(Array.from(managerSelect.options).map((o) => o.text)).toEqual(['Todo Kani', 'Lautaro', 'Gonzalo']);
    expect(screen.getByText(/Señas online \(Bco\. Prov\. Lauti\)/)).toBeInTheDocument();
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
      screen.getByText('Señas imputadas al día del turno · No altera Pagos.'),
    ).toBeInTheDocument();

    // Change range to 2026-12-21..2026-12-21: Por fecha de turno shows $28.000
    fireEvent.change(screen.getByLabelText('Fecha desde'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-21' } });
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$28.000');

    // Switch back to Por fecha de cobro on 21/12: shows $23.000 and hides micro-banner
    fireEvent.change(basisSelect, { target: { value: 'payment_date' } });
    expect(cobradoCard()?.querySelector('strong')).toHaveTextContent('$23.000');
    expect(
      screen.queryByText(/Señas imputadas al día del turno/),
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
      screen.getByText('Señas imputadas al día del turno · No altera Pagos.'),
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

  it('normalizes "Seña — Corte de cabello" + "Corte", counts unique appointments in Por fecha de turno with real collected total, shows CONFIRMED pending deposits, and computes discounts/extras only on COMPLETED', () => {
    mockState.appointments = [
      {
        id: 'apt-comp-discount',
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: '10:00',
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      },
      {
        id: 'apt-comp-extra',
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-11-29',
        time: '11:00',
        statusCode: 'COMPLETED',
        servicePrice: 20000,
      },
      {
        id: 'apt-confirmed-open',
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: '12:00',
        statusCode: 'CONFIRMED',
        servicePrice: 28000,
      },
    ];
    mockState.payments = [
      {
        id: 'p-dep-1',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
        paymentMethod: 'Tarjeta — Payway',
        collectedAmountArs: 5000,
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-11-27',
        appointmentId: 'apt-comp-discount',
        isDepositMovement: true,
        serviceOrigin: 'online_deposit',
      },
      {
        id: 'p-bal-1',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 18000,
        servicePriceArs: 28000,
        finalAmountArs: 23000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-11-29',
        appointmentId: 'apt-comp-discount',
        isDepositMovement: false,
      },
      {
        id: 'p-extra-2',
        barberId: 'b-gonzalo',
        barberName: 'Gonzalo',
        serviceName: 'Barba',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 22000,
        servicePriceArs: 20000,
        finalAmountArs: 22000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-11-29',
        appointmentId: 'apt-comp-extra',
        isDepositMovement: false,
      },
      {
        id: 'p-dep-confirmed',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
        paymentMethod: 'Tarjeta — Payway',
        collectedAmountArs: 5000,
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-11-29',
        appointmentId: 'apt-confirmed-open',
        isDepositMovement: true,
        serviceOrigin: 'online_deposit',
      },
    ];

    render(<V2Insights />);

    // Default: Por fecha de cobro — no "Seña — " prefix shown; Corte unifies all 3 Corte movements
    expect(screen.queryByText(/Seña —/)).toBeNull();
    const servicesPanel = screen.getByText('Qué eligen tus clientes').closest('section') as HTMLElement;
    expect(servicesPanel).toHaveTextContent('Cobros del período por servicio');
    expect(servicesPanel.querySelector('.v2-insights-services-pill')).toHaveTextContent('2 servicios');
    expect(servicesPanel).toHaveTextContent('Corte3 · 75%$28.000');
    expect(servicesPanel).toHaveTextContent('Barba1 · 25%$22.000');

    // Ticket footer in Por cobro: discounts, extras, and dashed pending CONFIRMED deposits
    expect(servicesPanel).toHaveTextContent('Descuentos en completados-$5.000');
    expect(servicesPanel).toHaveTextContent('Extras / propinas+$2.000');
    expect(servicesPanel).toHaveTextContent('Señas sin cerrar (1 turno)$5.000');

    // Switch to Por fecha de turno: production view over COMPLETED appointments only (CONFIRMED excluded from executed rows)
    // COMPLETED: 1 Corte (list $28.000, paid $23.000 -> -$5.000 discount) + 1 Barba (list $20.000, paid $22.000 -> +$2.000 extra)
    fireEvent.change(screen.getByLabelText('Criterio'), { target: { value: 'appointment_date' } });
    expect(servicesPanel).toHaveTextContent('Turnos completados (precio de lista y cierre real)');
    expect(servicesPanel).toHaveTextContent('Corte1 · 50%$28.000');
    expect(servicesPanel).toHaveTextContent('Barba1 · 50%$20.000');
    const panelText = servicesPanel?.textContent ?? '';
    expect(panelText).toContain('Subtotal (precio de lista)$48.000');
    expect(panelText.indexOf('Subtotal (precio de lista)')).toBeLessThan(panelText.indexOf('Descuentos'));
    expect(servicesPanel).toHaveTextContent('Descuentos-$5.000');
    expect(servicesPanel).toHaveTextContent('Extras / propinas+$2.000');
    expect(servicesPanel).toHaveTextContent('Total producido$45.000');
    expect(servicesPanel).toHaveTextContent('Señas sin cerrar (1 turno)$5.000');
  });

  it('Por fecha de turno — caso Gonza: 10 cortes de $28.000 (2 a $25.000, 3 con seña previa de $5.000) -> $280.000 / -$6.000 / $274.000 y seña confirmada aparte', () => {
    const gonzaAppointments: Partial<RealAppointment>[] = [];
    const gonzaPayments: Partial<ServicePayment>[] = [];

    // 3 completed cortes with prior $5.000 deposit on 2026-12-04 + $23.000 balance on 2026-12-21
    for (let i = 1; i <= 3; i++) {
      const aptId = `gonza-dep-${i}`;
      gonzaAppointments.push({
        id: aptId,
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-12-21',
        time: `10:0${i}`,
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      });
      gonzaPayments.push(
        {
          id: `p-dep-${i}`,
          barberId: 'b-gonzalo',
          barberName: 'Gonzalo',
          serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
          paymentMethod: 'Mercado Pago',
          collectedAmountArs: 5000,
          servicePriceArs: 28000,
          finalAmountArs: 28000,
          onlineDepositAmountArs: 5000,
          paymentDate: '2026-12-04',
          appointmentId: aptId,
          isDepositMovement: true,
          serviceOrigin: 'online_deposit',
        },
        {
          id: `p-bal-${i}`,
          barberId: 'b-gonzalo',
          barberName: 'Gonzalo',
          serviceName: 'Corte',
          paymentMethod: 'Efectivo',
          collectedAmountArs: 23000,
          servicePriceArs: 28000,
          finalAmountArs: 28000,
          onlineDepositAmountArs: 5000,
          paymentDate: '2026-12-21',
          appointmentId: aptId,
          isDepositMovement: false,
        },
      );
    }

    // 5 completed cortes paid in full ($28.000) on 2026-12-21
    for (let i = 1; i <= 5; i++) {
      const aptId = `gonza-full-${i}`;
      gonzaAppointments.push({
        id: aptId,
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-12-21',
        time: `11:0${i}`,
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      });
      gonzaPayments.push({
        id: `p-full-${i}`,
        barberId: 'b-gonzalo',
        barberName: 'Gonzalo',
        serviceName: 'Corte de cabello',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 28000,
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-12-21',
        appointmentId: aptId,
        isDepositMovement: false,
      });
    }

    // 2 completed cortes discounted to $25.000 (-$3.000 each -> -$6.000)
    for (let i = 1; i <= 2; i++) {
      const aptId = `gonza-disc-${i}`;
      gonzaAppointments.push({
        id: aptId,
        barberId: 'b-gonzalo',
        barber: 'Gonzalo',
        date: '2026-12-21',
        time: `12:0${i}`,
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      });
      gonzaPayments.push({
        id: `p-disc-${i}`,
        barberId: 'b-gonzalo',
        barberName: 'Gonzalo',
        serviceName: 'Corte',
        paymentMethod: 'Transferencia',
        collectedAmountArs: 25000,
        servicePriceArs: 28000,
        finalAmountArs: 25000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-12-21',
        appointmentId: aptId,
        isDepositMovement: false,
      });
    }

    // 1 open CONFIRMED appointment with $5.000 deposit on 2026-12-21 (kept separate)
    gonzaAppointments.push({
      id: 'gonza-open-1',
      barberId: 'b-gonzalo',
      barber: 'Gonzalo',
      date: '2026-12-21',
      time: '18:00',
      statusCode: 'CONFIRMED',
      servicePrice: 28000,
    });
    gonzaPayments.push({
      id: 'p-open-1',
      barberId: 'b-gonzalo',
      barberName: 'Gonzalo',
      serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
      paymentMethod: 'Mercado Pago',
      collectedAmountArs: 5000,
      servicePriceArs: 28000,
      finalAmountArs: 28000,
      onlineDepositAmountArs: 5000,
      paymentDate: '2026-12-19',
      appointmentId: 'gonza-open-1',
      isDepositMovement: true,
      serviceOrigin: 'online_deposit',
    });

    mockState.appointments = gonzaAppointments;
    mockState.payments = gonzaPayments;

    render(<V2Insights />);

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'CUSTOM' } });
    fireEvent.change(screen.getByLabelText('Fecha desde'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Fecha hasta'), { target: { value: '2026-12-21' } });
    fireEvent.change(screen.getByLabelText('Criterio'), { target: { value: 'appointment_date' } });

    const servicesPanel = screen.getByText('Qué eligen tus clientes').closest('section') as HTMLElement;
    expect(servicesPanel.querySelector('.v2-insights-services-pill')).toHaveTextContent('10 servicios');
    expect(servicesPanel).toHaveTextContent('Corte10 · 100%$280.000');
    expect(servicesPanel).toHaveTextContent('Subtotal (precio de lista)$280.000');
    expect(servicesPanel).toHaveTextContent('Descuentos-$6.000');
    expect(servicesPanel).not.toHaveTextContent('Extras / propinas');
    expect(servicesPanel).toHaveTextContent('Total producido$274.000');
    expect(servicesPanel).toHaveTextContent('Señas sin cerrar (1 turno)$5.000');
  });

  it('Servicios KPI, Ritmo de servicios y Promedio por servicio cuentan 8 servicios reales (y no 12 ni 18) con 8 COMPLETED (4 con seña+saldo) + 6 señas CONFIRMED', () => {
    const appts: Partial<RealAppointment>[] = [];
    const pays: Partial<ServicePayment>[] = [];

    // 4 COMPLETED with deposit ($5.000) + balance ($23.000) = 8 movements
    for (let i = 1; i <= 4; i++) {
      const id = `svc-dep-${i}`;
      appts.push({
        id,
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: `10:0${i}`,
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      });
      pays.push(
        {
          id: `p-svc-dep-${i}`,
          barberId: 'b-lautaro',
          barberName: 'Lautaro',
          serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
          paymentMethod: 'Tarjeta — Payway',
          collectedAmountArs: 5000,
          servicePriceArs: 28000,
          finalAmountArs: 28000,
          onlineDepositAmountArs: 5000,
          paymentDate: '2026-11-29',
          appointmentId: id,
          isDepositMovement: true,
          serviceOrigin: 'online_deposit',
        },
        {
          id: `p-svc-bal-${i}`,
          barberId: 'b-lautaro',
          barberName: 'Lautaro',
          serviceName: 'Corte',
          paymentMethod: 'Efectivo',
          collectedAmountArs: 23000,
          servicePriceArs: 28000,
          finalAmountArs: 28000,
          onlineDepositAmountArs: 5000,
          paymentDate: '2026-11-29',
          appointmentId: id,
          isDepositMovement: false,
        },
      );
    }

    // 4 COMPLETED paid in full ($28.000) = 4 movements (12 movements for 8 COMPLETED)
    for (let i = 1; i <= 4; i++) {
      const id = `svc-full-${i}`;
      appts.push({
        id,
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: `11:0${i}`,
        statusCode: 'COMPLETED',
        servicePrice: 28000,
      });
      pays.push({
        id: `p-svc-full-${i}`,
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        paymentMethod: 'Efectivo',
        collectedAmountArs: 28000,
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        onlineDepositAmountArs: 0,
        paymentDate: '2026-11-29',
        appointmentId: id,
        isDepositMovement: false,
      });
    }

    // 6 CONFIRMED deposits ($5.000 each, finalAmountArs $5.000) = 6 movements (18 total movements)
    for (let i = 1; i <= 6; i++) {
      const id = `svc-conf-${i}`;
      appts.push({
        id,
        barberId: 'b-lautaro',
        barber: 'Lautaro',
        date: '2026-11-29',
        time: `12:0${i}`,
        statusCode: 'CONFIRMED',
        servicePrice: 28000,
      });
      pays.push({
        id: `p-svc-conf-${i}`,
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Seña — Corte de cabello' as ServicePayment['serviceName'],
        paymentMethod: 'Tarjeta — Payway',
        collectedAmountArs: 5000,
        servicePriceArs: 28000,
        finalAmountArs: 5000,
        onlineDepositAmountArs: 5000,
        paymentDate: '2026-11-29',
        appointmentId: id,
        isDepositMovement: true,
        serviceOrigin: 'online_deposit',
      });
    }

    mockState.appointments = appts;
    mockState.payments = pays;

    render(<V2Insights />);

    // Select HOY (2026-11-29)
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'HOY' } });

    // KPI Servicios = 8 real services + "18 cobros en caja" under Por fecha de cobro
    const serviciosCard = screen.getByText('Servicios').closest('article');
    expect(serviciosCard?.querySelector('strong')).toHaveTextContent('8');
    expect(serviciosCard).toHaveTextContent('18 cobros en caja');

    // Valor total = 8 * $28.000 + 6 * $5.000 = $254.000 -> Prom. $31.750 / servicio
    const valorTotalCard = screen.getByText('Valor total').closest('article');
    expect(valorTotalCard).toHaveTextContent('$254.000');
    expect(valorTotalCard).toHaveTextContent('Prom. $31.750 / servicio');

    // Ritmo de servicios bar chart shows 8 services for 2026-11-29 (NOT 12 or 18)
    const chart = screen.getByRole('img', { name: /Servicios por día:/ });
    expect(chart).toHaveAttribute('aria-label', 'Servicios por día: 2026-11-29: 8');

    // Switch to Por fecha de turno: KPI Servicios remains 8 and hides "18 cobros en caja"
    fireEvent.change(screen.getByLabelText('Criterio'), { target: { value: 'appointment_date' } });
    expect(serviciosCard?.querySelector('strong')).toHaveTextContent('8');
    expect(serviciosCard).not.toHaveTextContent('cobros en caja');
    expect(chart).toHaveAttribute('aria-label', 'Servicios por día: 2026-11-29: 8');
  });

  it('oculta el aviso de Cobros anulados cuando voidedCount es 0 y lo muestra cuando es mayor a 0', () => {
    mockState.appointments = [];
    mockState.payments = [
      {
        id: 'p-valid',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        servicePriceArs: 28000,
        discountArs: 0,
        finalAmountArs: 28000,
        collectedAmountArs: 28000,
        paymentDate: '2026-11-29',
        paymentTime: '11:00',
        paymentMethod: 'Efectivo',
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
        serviceOrigin: 'walk_in',
      },
    ];

    const { unmount } = render(<V2Insights />);
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'HOY' } });
    expect(screen.queryByText(/Cobros anulados:/i)).toBeNull();
    unmount();

    mockState.payments = [
      ...mockState.payments,
      {
        id: 'p-voided',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Anulado',
        servicePriceArs: 0,
        discountArs: 0,
        finalAmountArs: 0,
        collectedAmountArs: 0,
        paymentDate: '2026-11-29',
        paymentTime: '11:30',
        paymentMethod: 'Efectivo',
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
        serviceOrigin: 'walk_in',
      },
    ];

    render(<V2Insights />);
    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'HOY' } });
    expect(
      screen.getByText('Cobros anulados: 1 · Excluidos de la facturación.'),
    ).toBeInTheDocument();
  });

  it('muestra "N sin cobrar" en la card Cobrado solo para turnos CONFIRMED finalizados y "0 sin cobrar" cuando no hay pendientes', () => {
    vi.useFakeTimers();
    try {
      // 2026-11-29 14:00 Argentina (UTC-3 = 17:00Z)
      vi.setSystemTime(new Date('2026-11-29T17:00:00Z'));

      mockState.payments = [];
      mockState.appointments = [
        // 1) Finished CONFIRMED (11:00 -> ended at 11:45 < 14:00) => counts
        {
          id: 'apt-fin-1',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '11:00',
          duration: 45,
          statusCode: 'CONFIRMED',
        },
        // 2) Finished CONFIRMED (12:00 -> ended at 12:45 < 14:00) => counts
        {
          id: 'apt-fin-2',
          barberId: 'b-gonzalo',
          barber: 'Gonzalo',
          date: '2026-11-29',
          time: '12:00',
          duration: 45,
          statusCode: 'CONFIRMED',
        },
        // 3) Future CONFIRMED (16:00 > 14:00) => does NOT count
        {
          id: 'apt-future',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '16:00',
          duration: 45,
          statusCode: 'CONFIRMED',
        },
        // 4) Already COMPLETED => does NOT count
        {
          id: 'apt-completed',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '10:00',
          duration: 45,
          statusCode: 'COMPLETED',
        },
        // 5) CANCELLED => does NOT count
        {
          id: 'apt-cancelled',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '09:00',
          duration: 45,
          statusCode: 'CANCELLED',
        },
        // 6) Incomplete checkout (PENDING_PAYMENT) => does NOT count
        {
          id: 'apt-incomplete',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '09:30',
          duration: 45,
          statusCode: 'PENDING',
          paymentStatus: 'PENDING_PAYMENT',
        },
      ];

      const { unmount } = render(<V2Insights />);
      fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'HOY' } });

      const cobradoCard = screen.getByText('Cobrado').closest('.v2-metric') as HTMLElement;
      const pendingNode = cobradoCard.querySelector('.v2-insights-pending-charges');
      expect(pendingNode).not.toBeNull();
      expect(pendingNode).toHaveTextContent('2 sin cobrar');
      unmount();

      // Now with 0 finished CONFIRMED appointments
      mockState.appointments = [
        {
          id: 'apt-completed-only',
          barberId: 'b-lautaro',
          barber: 'Lautaro',
          date: '2026-11-29',
          time: '10:00',
          duration: 45,
          statusCode: 'COMPLETED',
        },
      ];

      render(<V2Insights />);
      fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'HOY' } });

      const cobradoCardZero = screen.getByText('Cobrado').closest('.v2-metric') as HTMLElement;
      expect(cobradoCardZero.querySelector('.v2-insights-pending-charges')).toBeNull();
      expect(cobradoCardZero).toHaveTextContent('0 sin cobrar');
    } finally {
      vi.useRealTimers();
    }
  });

  it('usa el mes concreto y año corto ("Octubre 26" / "Septiembre 26") en la comparación mensual', () => {
    // businessDateToday() is mocked to '2026-11-29'
    // ESTE_MES = Nov 2026 -> compares vs Octubre 26
    // MES_ANTERIOR = Oct 2026 -> compares vs Septiembre 26
    mockState.appointments = [];
    mockState.payments = [
      {
        id: 'p-nov',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        collectedAmountArs: 28000,
        paymentDate: '2026-11-15',
        paymentMethod: 'Efectivo',
        serviceOrigin: 'walk_in',
      },
      {
        id: 'p-oct',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        collectedAmountArs: 14000,
        paymentDate: '2026-10-15',
        paymentMethod: 'Efectivo',
        serviceOrigin: 'walk_in',
      },
      {
        id: 'p-sep',
        barberId: 'b-lautaro',
        barberName: 'Lautaro',
        serviceName: 'Corte',
        servicePriceArs: 28000,
        finalAmountArs: 28000,
        collectedAmountArs: 7000,
        paymentDate: '2026-09-15',
        paymentMethod: 'Efectivo',
        serviceOrigin: 'walk_in',
      },
    ];

    render(<V2Insights />);

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'ESTE_MES' } });
    const cobradoCard = screen.getByText('Cobrado').closest('.v2-metric') as HTMLElement;
    expect(cobradoCard).toHaveTextContent('+100% vs Octubre 26');

    fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'MES_ANTERIOR' } });
    expect(cobradoCard).toHaveTextContent('+100% vs Septiembre 26');
  });
});

