import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addCalendarDays, businessDateToday } from '@/lib/kani-mobile-appointments';

type MockAppointment = {
  id: string;
  barberId: string;
  date: string;
  statusCode: 'PENDING' | 'CONFIRMED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED';
  time: string;
  endTime?: string;
  name: string;
  phone: string;
  email?: string;
  serviceName: string;
  barber: string;
  servicePrice?: number;
  recurringRuleId?: string | null;
  requestNumber?: number;
};

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn().mockResolvedValue('CANCELLED'),
  refresh: vi.fn().mockResolvedValue(undefined),
  appointments: [] as MockAppointment[],
}));

vi.mock('@/lib/kani-admin-context', () => ({
  useAdminStaff: () => ({ barbers: [], profile: { role: 'ADMIN', barber_id: null } }),
}));
vi.mock('./data', () => ({
  useV2: () => ({
    barberId: 'ALL',
    setBarberId: vi.fn(),
    barbers: [],
    depositSupported: true,
    refresh: mocks.refresh,
    appointments: mocks.appointments,
  }),
}));
vi.mock('@/lib/kani-appointments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/kani-appointments')>();
  return {
    ...actual,
    updateRealAppointmentStatus: (...args: unknown[]) => mocks.updateStatus(...args),
    appointmentErrorMessage: String,
  };
});
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: any) => <a {...props}>{children}</a>,
}));

import { V2Appointments } from './agenda';

function makeAppt(overrides: Partial<MockAppointment> = {}): MockAppointment {
  return {
    id: 'a',
    barberId: 'b',
    date: addCalendarDays(businessDateToday(), 1),
    statusCode: 'CONFIRMED',
    time: '15:00',
    endTime: '15:45',
    name: 'Cliente Test',
    phone: '+54 9 11 2843-6014',
    email: 'cliente@example.com',
    serviceName: 'Corte',
    barber: 'Lautaro',
    servicePrice: 25000,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  mocks.updateStatus.mockReset().mockResolvedValue('CANCELLED');
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.appointments = [];
  window.localStorage?.clear();
});

describe('V2Appointments status lifecycle, filter & contextual modal', () => {
  it('shows cancellation with confirmation and direct WhatsApp link, without manual approval actions', () => {
    mocks.appointments = [makeAppt({ statusCode: 'PENDING', date: addCalendarDays(businessDateToday(), 1) })];
    render(<V2Appointments />);

    expect(screen.queryByRole('button', { name: 'Confirmar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rechazar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enviar correo' })).toBeNull();

    const waLink = screen.getByRole('link', { name: 'WhatsApp' });
    expect(waLink).toBeInTheDocument();
    expect(waLink).toHaveAttribute(
      'href',
      'https://api.whatsapp.com/send/?phone=5491128436014&text&type=phone_number&app_absent=0',
    );
    expect(waLink).toHaveAttribute('target', '_blank');

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cancelar turno' })).toBeInTheDocument();
    expect(mocks.updateStatus).not.toHaveBeenCalled();
  });

  it('does not offer cancellation for terminal states and explains when phone is missing', () => {
    mocks.appointments = [makeAppt({ statusCode: 'CANCELLED', phone: '' })];
    render(<V2Appointments />);

    expect(screen.queryByRole('button', { name: 'Cancelar turno' })).toBeNull();
    const waBtn = screen.getByRole('button', { name: 'WhatsApp' });
    expect(waBtn).toBeInTheDocument();
    fireEvent.click(waBtn);
    expect(screen.getByRole('heading', { name: 'Sin número de contacto' })).toBeInTheDocument();
  });

  it('exposes all 4 real statuses in the Estado filter and renders unified status labels', () => {
    const tomorrow = addCalendarDays(businessDateToday(), 1);
    mocks.appointments = [
      makeAppt({ id: 'c1', date: tomorrow, time: '10:00', name: 'Ana Confirmada', statusCode: 'CONFIRMED' }),
      makeAppt({ id: 'c2', date: tomorrow, time: '11:00', name: 'Beto Completado', statusCode: 'COMPLETED' }),
      makeAppt({ id: 'c3', date: tomorrow, time: '12:00', name: 'Carla Inasistencia', statusCode: 'NO_SHOW' }),
      makeAppt({ id: 'c4', date: tomorrow, time: '13:00', name: 'Diego Cancelado', statusCode: 'CANCELLED' }),
    ];

    render(<V2Appointments />);

    const statusSelect = screen.getByLabelText('Estado') as HTMLSelectElement;
    const optionTexts = Array.from(statusSelect.options).map((o) => o.textContent);
    expect(optionTexts).toEqual([
      'Todos',
      'Confirmado',
      'Completado',
      'Inasistencia',
      'Cancelado',
    ]);

    expect(screen.getByText('Ana Confirmada')).toBeInTheDocument();
    expect(screen.getByText('Beto Completado')).toBeInTheDocument();
    expect(screen.getByText('Carla Inasistencia')).toBeInTheDocument();
    expect(screen.getByText('Diego Cancelado')).toBeInTheDocument();

    fireEvent.change(statusSelect, { target: { value: 'COMPLETED' } });
    expect(screen.getByText('Beto Completado')).toBeInTheDocument();
    expect(screen.queryByText('Ana Confirmada')).toBeNull();
    expect(screen.queryByText('Carla Inasistencia')).toBeNull();
    expect(screen.queryByText('Diego Cancelado')).toBeNull();
    expect(document.querySelector('.v2-status-completed')).toHaveTextContent('Completado');

    fireEvent.change(statusSelect, { target: { value: 'NO_SHOW' } });
    expect(screen.getByText('Carla Inasistencia')).toBeInTheDocument();
    expect(screen.queryByText('Beto Completado')).toBeNull();
    expect(document.querySelector('.v2-status-no_show')).toHaveTextContent('Inasistencia');

    fireEvent.change(statusSelect, { target: { value: 'CANCELLED' } });
    expect(screen.getByText('Diego Cancelado')).toBeInTheDocument();
    expect(screen.queryByText('Carla Inasistencia')).toBeNull();
    expect(document.querySelector('.v2-status-cancelled')).toHaveTextContent('Cancelado');

    fireEvent.change(statusSelect, { target: { value: 'CONFIRMED' } });
    expect(screen.getByText('Ana Confirmada')).toBeInTheDocument();
    expect(screen.queryByText('Diego Cancelado')).toBeNull();
    expect(document.querySelector('.v2-status-confirmed')).toHaveTextContent('Confirmado');
  });

  it('opens Cancelar turno modal for future appointments and calls updateRealAppointmentStatus with CANCELLED', async () => {
    const tomorrow = addCalendarDays(businessDateToday(), 1);
    mocks.appointments = [makeAppt({ id: 'future-1', date: tomorrow, time: '16:00', statusCode: 'CONFIRMED' })];

    render(<V2Appointments />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cancelar turno' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Marcar inasistencia' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar turno' }));
    await waitFor(() => {
      expect(mocks.updateStatus).toHaveBeenCalledWith('future-1', 'CANCELLED');
    });
  });

  it('opens Cerrar turno pasado modal for past CONFIRMED appointments with Marcar inasistencia (NO_SHOW) and Cancelar turno (CANCELLED)', async () => {
    const yesterday = addCalendarDays(businessDateToday(), -1);
    mocks.appointments = [
      makeAppt({ id: 'past-1', date: yesterday, time: '10:00', endTime: '10:45', statusCode: 'CONFIRMED' }),
    ];

    render(<V2Appointments />);

    // Select yesterday via date input so the past appointment is visible
    const dateInput = screen.getByLabelText('Fecha');
    fireEvent.change(dateInput, { target: { value: yesterday } });

    expect(document.querySelector('.v2-past-badge')).toHaveTextContent('Finalizado');

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cerrar turno pasado' })).toBeInTheDocument();
    expect(within(dialog).getByText('¿El cliente no asistió o necesitás cancelarlo?')).toBeInTheDocument();

    const noShowBtn = within(dialog).getByRole('button', { name: 'Marcar inasistencia' });
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancelar turno' });
    expect(noShowBtn).toBeInTheDocument();
    expect(cancelBtn).toBeInTheDocument();

    // Primary action: Marcar inasistencia -> NO_SHOW
    fireEvent.click(noShowBtn);
    await waitFor(() => {
      expect(mocks.updateStatus).toHaveBeenCalledWith('past-1', 'NO_SHOW');
    });

    // Reopen and test secondary action: Cancelar turno -> CANCELLED
    mocks.updateStatus.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }));
    const dialog2 = screen.getByRole('dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Cancelar turno' }));
    await waitFor(() => {
      expect(mocks.updateStatus).toHaveBeenCalledWith('past-1', 'CANCELLED');
    });
  });

  it('hides Finalizado pill, Cobrar, and Cancelar turno when past appointment is COMPLETED or NO_SHOW while keeping WA and Mail', () => {
    const yesterday = addCalendarDays(businessDateToday(), -1);
    mocks.appointments = [
      makeAppt({
        id: 'past-completed',
        date: yesterday,
        time: '10:00',
        endTime: '10:45',
        name: 'Cliente Completado',
        statusCode: 'COMPLETED',
      }),
      makeAppt({
        id: 'past-noshow',
        date: yesterday,
        time: '11:00',
        endTime: '11:45',
        name: 'Cliente Ausente',
        statusCode: 'NO_SHOW',
      }),
    ];

    render(<V2Appointments />);

    const dateInput = screen.getByLabelText('Fecha');
    fireEvent.change(dateInput, { target: { value: yesterday } });

    expect(screen.getByText('Cliente Completado')).toBeInTheDocument();
    expect(screen.getByText('Cliente Ausente')).toBeInTheDocument();

    // No "Finalizado" badge for COMPLETED or NO_SHOW
    expect(document.querySelectorAll('.v2-past-badge')).toHaveLength(0);
    // No Cobrar link or Cancelar turno button
    expect(screen.queryByRole('link', { name: 'Cobrar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar turno' })).toBeNull();
    // WhatsApp and Mail contact links remain available for both cards
    expect(screen.getAllByRole('link', { name: 'WhatsApp' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Mail' })).toHaveLength(2);
  });
});

describe('V2Appointments desktop quick search', () => {
  it('renders desktop-only wrapper, toggles clear button, and only opens dropdown for 2+ trimmed chars', () => {
    mocks.appointments = [makeAppt({ id: 'q1', name: 'Valentina Pérez', requestNumber: 104 })];
    render(<V2Appointments />);

    const input = screen.getByLabelText('Buscar turno por nombre, celular o número');
    expect(input).toHaveAttribute('placeholder', 'Buscar por nombre, celular o #…');

    const wrap = input.closest('.quick-search-wrap');
    expect(wrap).toHaveClass('hidden', 'md:flex');

    expect(screen.queryByRole('button', { name: 'Limpiar búsqueda' })).toBeNull();
    expect(screen.queryByRole('listbox', { name: 'Turnos encontrados' })).toBeNull();

    fireEvent.change(input, { target: { value: 'v' } });
    expect(screen.getByRole('button', { name: 'Limpiar búsqueda' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox', { name: 'Turnos encontrados' })).toBeNull();

    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.queryByRole('listbox', { name: 'Turnos encontrados' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Limpiar búsqueda' })).toBeNull();
  });

  it('shows exact empty state when no appointments match', () => {
    mocks.appointments = [makeAppt({ id: 'q1', name: 'Valentina Pérez' })];
    render(<V2Appointments />);

    const input = screen.getByLabelText('Buscar turno por nombre, celular o número');
    fireEvent.change(input, { target: { value: '  zzz99  ' } });

    const listbox = screen.getByRole('listbox', { name: 'Turnos encontrados' });
    expect(within(listbox).getByText('No se encontraron turnos para "zzz99".')).toBeInTheDocument();
  });

  it('matches by name, phone digits, and request number (#), sorts upcoming asc then past desc, and caps at 8', () => {
    const today = businessDateToday();
    const dPlus1 = addCalendarDays(today, 1);
    const dPlus3 = addCalendarDays(today, 3);
    const dMinus1 = addCalendarDays(today, -1);
    const dMinus5 = addCalendarDays(today, -5);

    mocks.appointments = [
      makeAppt({ id: 'p-old', date: dMinus5, time: '09:00', name: 'Lucas Viejo', requestNumber: 12 }),
      makeAppt({ id: 'p-new', date: dMinus1, time: '14:00', name: 'Lucas Reciente', requestNumber: 22 }),
      makeAppt({ id: 'f-later', date: dPlus3, time: '10:00', name: 'Lucas Futuro 3', requestNumber: 32 }),
      makeAppt({ id: 'f-soon-2', date: dPlus1, time: '16:00', name: 'Lucas Mañana Tarde', requestNumber: 42 }),
      makeAppt({ id: 'f-soon-1', date: dPlus1, time: '09:00', name: 'Lucas Mañana Temprano', requestNumber: 52 }),
      makeAppt({ id: 'f-6', date: dPlus3, time: '11:00', name: 'Lucas Extra 6', requestNumber: 62 }),
      makeAppt({ id: 'f-7', date: dPlus3, time: '12:00', name: 'Lucas Extra 7', requestNumber: 72 }),
      makeAppt({ id: 'f-8', date: dPlus3, time: '13:00', name: 'Lucas Extra 8', requestNumber: 82 }),
      makeAppt({ id: 'f-9', date: dPlus3, time: '14:00', name: 'Lucas Extra 9', requestNumber: 92 }),
      makeAppt({ id: 'phone-hit', date: today, time: '18:00', name: 'María Celular', phone: '+54 9 11 5555-7890', requestNumber: 999 }),
    ];

    render(<V2Appointments />);
    const input = screen.getByLabelText('Buscar turno por nombre, celular o número');

    fireEvent.change(input, { target: { value: 'lucas' } });
    const options = within(screen.getByRole('listbox', { name: 'Turnos encontrados' })).getAllByRole('option');
    expect(options).toHaveLength(8);
    expect(options[0]).toHaveTextContent('Lucas Mañana Temprano');
    expect(options[1]).toHaveTextContent('Lucas Mañana Tarde');
    expect(options[2]).toHaveTextContent('Lucas Futuro 3');
    expect(options[7]).toHaveTextContent('Lucas Reciente');

    fireEvent.change(input, { target: { value: '55557890' } });
    const phoneOpts = within(screen.getByRole('listbox', { name: 'Turnos encontrados' })).getAllByRole('option');
    expect(phoneOpts).toHaveLength(1);
    expect(phoneOpts[0]).toHaveTextContent('María Celular');

    fireEvent.change(input, { target: { value: '#999' } });
    const numOpts = within(screen.getByRole('listbox', { name: 'Turnos encontrados' })).getAllByRole('option');
    expect(numOpts).toHaveLength(1);
    expect(numOpts[0]).toHaveTextContent('María Celular');
  });

  it('switches to DATE, clears search, and highlights selected appointment card', () => {
    const targetDate = addCalendarDays(businessDateToday(), 4);
    mocks.appointments = [
      makeAppt({ id: 'sel-1', date: targetDate, time: '11:30', name: 'Camila Seleccionada', requestNumber: 321, barber: 'Mateo' }),
    ];

    render(<V2Appointments />);
    const input = screen.getByLabelText('Buscar turno por nombre, celular o número');

    fireEvent.change(input, { target: { value: 'camila' } });
    const option = within(screen.getByRole('listbox', { name: 'Turnos encontrados' })).getByRole('option');
    expect(option).toHaveTextContent('11:30 hs · Mateo');
    fireEvent.click(option);

    expect(input).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: 'Turnos encontrados' })).toBeNull();
    const card = document.querySelector('[data-appointment-id="sel-1"]');
    expect(card).not.toBeNull();
    expect(card).toHaveClass('v2-appointment--highlighted');
  });
});

