import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessDateToday, addCalendarDays, startOfBusinessWeek } from '@/lib/kani-mobile-appointments';
import { formatRangeLabel, dateLabel, formatAdminV2Date, formatAdminV2Range } from '@/lib/kani-model';

const today = businessDateToday();
const mondayOfWeek = startOfBusinessWeek(today);
const sundayOfWeek = addCalendarDays(mondayOfWeek, 6);
const tenDaysEnd = addCalendarDays(today, 9);
const pastDate = '2026-08-15';
const pastDateAugustStart = '2026-08-01';
const pastDateAugustEnd = '2026-08-31';

const sampleAppointments = [
  {
    id: 'apt-today',
    barberId: 'b1',
    date: today,
    statusCode: 'CONFIRMED' as const,
    time: '10:00',
    name: 'Cliente Hoy',
    phone: '+54 9 11 1111-1111',
    serviceName: 'Corte',
    barber: 'Lautaro',
  },
  {
    id: 'apt-week',
    barberId: 'b1',
    date: mondayOfWeek,
    statusCode: 'CONFIRMED' as const,
    time: '11:00',
    name: 'Cliente Esta Semana',
    phone: '+54 9 11 2222-2222',
    serviceName: 'Barba',
    barber: 'Lautaro',
  },
  {
    id: 'apt-ten-days',
    barberId: 'b1',
    date: tenDaysEnd,
    statusCode: 'CONFIRMED' as const,
    time: '14:00',
    name: 'Cliente Próximos 10 Días',
    phone: '+54 9 11 3333-3333',
    serviceName: 'Corte',
    barber: 'Lautaro',
  },
  {
    id: 'apt-past',
    barberId: 'b1',
    date: pastDate,
    statusCode: 'CONFIRMED' as const,
    time: '16:00',
    name: 'Cliente Pasado Histórico',
    phone: '+54 9 11 4444-4444',
    serviceName: 'Corte y barba',
    barber: 'Gonzalo',
  },
];

vi.mock('@/lib/kani-admin-context', () => ({
  useAdminStaff: () => ({
    barbers: [
      { id: 'b1', name: 'Lautaro' },
      { id: 'b2', name: 'Gonzalo' },
    ],
    profile: { role: 'ADMIN', barber_id: null },
  }),
}));

vi.mock('@/components/kani/v2/data', () => ({
  useV2: () => ({
    barberId: 'ALL',
    setBarberId: vi.fn(),
    barbers: [],
    depositSupported: true,
    refresh: vi.fn(),
    appointments: sampleAppointments,
  }),
}));

vi.mock('@/lib/kani-appointments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/kani-appointments')>();
  return {
    ...actual,
    updateRealAppointmentStatus: vi.fn(),
    appointmentErrorMessage: String,
  };
});

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: any) => <a>{children}</a>,
}));

import { V2Appointments } from '@/components/kani/v2/agenda';

afterEach(() => {
  cleanup();
});

describe('formatRangeLabel helper', () => {
  it('formats single day as dateLabel', () => {
    expect(formatRangeLabel('2026-10-27', '2026-10-27')).toBe(dateLabel('2026-10-27'));
  });

  it('formats Esta semana correctly (e.g. 26 oct. – 1 nov.)', () => {
    const formatted = formatRangeLabel('2026-10-26', '2026-11-01');
    expect(formatted).toMatch(/26 oct\. – 1 nov\./);
  });

  it('formats Próximos 10 días correctly (e.g. 27 oct. – 5 nov.)', () => {
    const formatted = formatRangeLabel('2026-10-27', '2026-11-05');
    expect(formatted).toMatch(/27 oct\. – 5 nov\./);
  });

  it('formats Personalizado with year (e.g. 1 ago. – 31 ago. 2026)', () => {
    const formatted = formatRangeLabel('2026-08-01', '2026-08-31', true);
    expect(formatted).toMatch(/1 ago\. – 31 ago\. 2026/);
  });

  it('formats cross-year range with both years', () => {
    const formatted = formatRangeLabel('2025-12-15', '2026-01-15', true);
    expect(formatted).toMatch(/15 dic\. 2025 – 15 ene\. 2026/);
  });
});

import { formatV2AgendaPeriodLabel } from '@/lib/kani-mobile-appointments';

describe('V2Appointments periods and historical queries', () => {
  it('renders default Hoy view with classic desktop filter bar and mobile single-row quickbar sharing state', () => {
    window.localStorage?.clear();
    const { container } = render(<V2Appointments />);

    const toolbar = container.querySelector('.v2-section-toolbar');
    expect(toolbar).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(formatAdminV2Date(today));

    // Classic desktop bar exists in collapsible container (shown >=768px, hidden <768px via CSS)
    const desktopCollapsible = container.querySelector('.v2-admin-filter-collapsible.is-collapsed');
    expect(desktopCollapsible).toBeInTheDocument();
    expect((screen.getByLabelText('Período') as HTMLSelectElement).value).toBe('TODAY');
    expect((screen.getByLabelText('Estado') as HTMLSelectElement).value).toBe('ALL');

    // Mobile quickbar mirrors shared state
    const periodToggle = screen.getByRole('button', { name: /Período: Hoy/i });
    expect(periodToggle).toHaveTextContent('Hoy');
    expect(periodToggle.querySelector('.lucide-calendar-days')).toBeNull();
    expect(screen.getByText('Cliente Hoy')).toBeInTheDocument();
  });

  it('cycles Hoy -> Mañana -> Semana -> 10 días -> Hoy via Period toggle and filters appointments accordingly', () => {
    window.localStorage?.clear();
    render(<V2Appointments />);

    const periodToggle = screen.getByRole('button', { name: /Período: Hoy/i });

    // Hoy -> Mañana
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent('Mañana');

    // Mañana -> Semana
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent('Semana');
    const expectedWeekHeader = formatAdminV2Range(mondayOfWeek, sundayOfWeek);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(expectedWeekHeader);
    expect(screen.getByText('Cliente Esta Semana')).toBeInTheDocument();

    // Semana -> 10 días
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent('10 días');
    const expected10DaysHeader = formatAdminV2Range(today, tenDaysEnd);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(expected10DaysHeader);
    expect(screen.getByText('Cliente Próximos 10 Días')).toBeInTheDocument();

    // 10 días -> Hoy
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent('Hoy');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(formatAdminV2Date(today));
  });

  it('allows querying custom range in the past (historical queries) via 📅 modal Rango personalizado (Fecha desde + Fecha hasta)', () => {
    window.localStorage?.clear();
    render(<V2Appointments />);

    fireEvent.click(screen.getByRole('button', { name: 'Elegir fecha o rango' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Rango personalizado' }));

    const fechaInput = screen.getByLabelText('Fecha desde');
    const hastaInput = screen.getByLabelText('Fecha hasta');
    expect(fechaInput).toBeInTheDocument();
    expect(hastaInput).toBeInTheDocument();

    // Query August 2026
    fireEvent.change(fechaInput, { target: { value: pastDateAugustStart } });
    fireEvent.change(hastaInput, { target: { value: pastDateAugustEnd } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar rango' }));

    // Modal closes and header updates to historical range with year
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      formatAdminV2Range(pastDateAugustStart, pastDateAugustEnd),
    );
    expect(screen.getByRole('button', { name: /Período: 01-31 Ago/i })).toHaveTextContent('01-31 Ago');
    expect(screen.getByText('Cliente Pasado Histórico')).toBeInTheDocument();
  });

  it('validates Fecha desde <= Fecha hasta inside 📅 modal and disables Aplicar rango when invalid', () => {
    window.localStorage?.clear();
    render(<V2Appointments />);

    fireEvent.click(screen.getByRole('button', { name: 'Elegir fecha o rango' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Rango personalizado' }));

    const fechaInput = screen.getByLabelText('Fecha desde');
    const hastaInput = screen.getByLabelText('Fecha hasta');

    fireEvent.change(fechaInput, { target: { value: '2026-09-01' } });
    fireEvent.change(hastaInput, { target: { value: '2026-08-01' } });

    expect(screen.getByRole('alert')).toHaveTextContent(
      "La fecha 'Fecha hasta' debe ser igual o posterior a 'Fecha desde'.",
    );
    expect(screen.getByRole('button', { name: 'Aplicar rango' })).toBeDisabled();
  });

  it('switches to specific date via 📅 modal Fecha tab + Ver este día and returns to Hoy when tapping Period toggle', () => {
    window.localStorage?.clear();
    render(<V2Appointments />);

    fireEvent.click(screen.getByRole('button', { name: 'Elegir fecha o rango' }));
    fireEvent.change(screen.getByLabelText('Día puntual'), { target: { value: pastDate } });
    fireEvent.click(screen.getByRole('button', { name: 'Ver este día' }));

    // Modal closes, header reflects concrete date, and period toggle shows compact date
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(formatAdminV2Date(pastDate));
    expect(screen.getByText('Cliente Pasado Histórico')).toBeInTheDocument();

    const periodToggle = screen.getByRole('button', { name: /Período: 15 Ago/i });
    expect(periodToggle).toHaveTextContent('15 Ago');

    // Tapping Period toggle returns to Hoy cleanly
    fireEvent.click(periodToggle);
    expect(periodToggle).toHaveTextContent('Hoy');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(formatAdminV2Date(today));
  });

  it('selects dynamic Mes and Año via 📅 modal Período tab and shows compact label', () => {
    window.localStorage?.clear();
    render(<V2Appointments />);

    const dateBtn = screen.getByRole('button', { name: 'Elegir fecha o rango' });
    fireEvent.click(dateBtn);
    fireEvent.click(screen.getByRole('tab', { name: 'Período' }));

    const novBtn = screen.getByRole('button', { name: 'Noviembre 2026' });
    fireEvent.click(novBtn);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(novBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dateBtn).toHaveClass('is-active');
    expect(dateBtn.querySelector('.v2-quickbar-date-dot')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Período: Nov 26/i })).toHaveTextContent('Nov 26');

    fireEvent.click(dateBtn);
    expect(screen.getByRole('button', { name: 'Noviembre 2026' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const yearBtn = screen.getByRole('button', { name: 'Año 2026' });
    fireEvent.click(yearBtn);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(yearBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /Período: 2026/i })).toHaveTextContent('2026');
  });
});
