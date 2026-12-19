import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminScheduleManager } from '@/components/kani/admin-schedule-manager';
import { formatAdminScheduleDate, formatAdminV2Date } from '@/lib/kani-model';
import * as availabilityModule from '@/lib/kani-availability';
import * as appointmentsModule from '@/lib/kani-appointments';

const testToday = '2026-12-19';

const mocks = vi.hoisted(() => ({
  slots: [] as Array<{
    id: string;
    barber_id: string;
    slot_date: string;
    start_time: string;
    end_time: string;
    status: 'AVAILABLE' | 'UNAVAILABLE';
    internal_note?: string | null;
  }>,
  appointments: [] as Array<{
    id: string;
    barberId: string;
    barber: string;
    date: string;
    time: string;
    endTime?: string;
    statusCode: 'PENDING' | 'CONFIRMED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED';
    name: string;
    phone: string;
    serviceName: string;
  }>,
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children?: React.ReactNode;
    to: string;
    className?: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/kani-admin-context', () => ({
  useAdminStaff: () => ({
    profile: { id: 'admin-1', role: 'ADMIN', barber_id: null, full_name: 'Admin' },
    barbers: [
      { id: 'b1', name: 'Lautaro' },
      { id: 'b2', name: 'Gonzalo' },
    ],
    refreshCount: 0,
    setIsRefreshing: vi.fn(),
  }),
}));

vi.mock('@/lib/kani-mobile-appointments', async () => {
  const actual = await vi.importActual<typeof import('@/lib/kani-mobile-appointments')>(
    '@/lib/kani-mobile-appointments',
  );
  return {
    ...actual,
    businessDateToday: () => testToday,
  };
});

vi.mock('@/lib/kani-availability', async () => {
  const actual = await vi.importActual<typeof import('@/lib/kani-availability')>(
    '@/lib/kani-availability',
  );
  return {
    ...actual,
    readAvailabilitySlotsForRange: vi.fn(async (barberId: string) =>
      mocks.slots.filter((s) => s.barber_id === barberId),
    ),
    readAvailabilityStartsForRange: vi.fn(async () => []),
    createAvailabilitySlots: vi.fn(async () => []),
    updateAvailabilitySlot: vi.fn(async ({ id, barberId, status, internalNote }) => {
      const target = mocks.slots.find((s) => s.id === id);
      if (target) {
        target.status = status;
      }
      return {
        id,
        barber_id: barberId,
        slot_date: target?.slot_date ?? testToday,
        start_time: target?.start_time ?? '10:00:00',
        end_time: target?.end_time ?? '10:45:00',
        status,
        internal_note: internalNote ?? null,
      };
    }),
  };
});

vi.mock('@/lib/kani-appointments', async () => {
  const actual = await vi.importActual<typeof import('@/lib/kani-appointments')>(
    '@/lib/kani-appointments',
  );
  return {
    ...actual,
    readRealAppointments: vi.fn(async () => mocks.appointments),
  };
});

describe('AdminScheduleManager — Formato de fecha completo y Toggle activar/desactivar día', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.slots = [
      {
        id: 's1',
        barber_id: 'b1',
        slot_date: testToday,
        start_time: '10:00:00',
        end_time: '10:45:00',
        status: 'AVAILABLE',
      },
      {
        id: 's2',
        barber_id: 'b1',
        slot_date: testToday,
        start_time: '10:45:00',
        end_time: '11:30:00',
        status: 'AVAILABLE',
      },
      {
        id: 's3',
        barber_id: 'b1',
        slot_date: testToday,
        start_time: '11:30:00',
        end_time: '12:15:00',
        status: 'UNAVAILABLE',
      },
    ];
    mocks.appointments = [];
  });

  afterEach(() => {
    cleanup();
  });

  it('formatea la fecha completa como "Sábado 19 de Diciembre del 2026" en toolbar desktop y header móvil', async () => {
    expect(formatAdminScheduleDate('2026-12-19')).toBe('Sábado 19 de Diciembre del 2026');
    expect(formatAdminScheduleDate('2026-10-28')).toBe('Miércoles 28 de Octubre del 2026');
    expect(formatAdminV2Date('2026-12-19')).toBe('Sábado 19 de Diciembre del 2026');

    const { container } = render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    const toolbarDate = container.querySelector('.v2-section-toolbar .v2-toolbar-date');
    const mobileHeaderDate = container.querySelector('.v2-schedule-cards-card-header .v2-schedule-cards-date-title');

    expect(toolbarDate).toHaveTextContent('Sábado 19 de Diciembre del 2026');
    expect(mobileHeaderDate).toHaveTextContent('Sábado 19 de Diciembre del 2026');

    const switches = screen.getAllByRole('switch');
    expect(switches.length).toBeGreaterThanOrEqual(2);
    expect(switches[0]).toHaveAttribute('aria-checked', 'true');
  });

  it('pide confirmación y desactiva el día completo cuando no hay turnos activos', async () => {
    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    const [daySwitch] = screen.getAllByRole('switch');
    fireEvent.click(daySwitch!);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Desactivar el día completo')).toBeInTheDocument();
    expect(within(dialog).getByText(/Lautaro/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Sábado 19 de Diciembre del 2026/)).toBeInTheDocument();
    expect(availabilityModule.updateAvailabilitySlot).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Desactivar día' }));

    await waitFor(() => {
      expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledTimes(2);
    });
    expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', status: 'UNAVAILABLE' }),
    );
    expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's2', status: 'UNAVAILABLE' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getAllByRole('switch')[0]).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('pide confirmación y activa el día completo cuando todos los horarios están inactivos', async () => {
    mocks.slots = mocks.slots.map((s) => ({ ...s, status: 'UNAVAILABLE' as const }));

    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    const [daySwitch] = screen.getAllByRole('switch');
    expect(daySwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(daySwitch!);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Activar el día completo')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Activar día' }));

    await waitFor(() => {
      expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledTimes(3);
    });
    expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', status: 'AVAILABLE' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getAllByRole('switch')[0]).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('si el día está desactivado y se toca un horario puntual, solo ese horario pasa a Disponible sin afectar al resto', async () => {
    mocks.slots = mocks.slots.map((s) => ({ ...s, status: 'UNAVAILABLE' as const }));

    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    expect(screen.getAllByRole('switch')[0]).toHaveAttribute('aria-checked', 'false');

    const slot1045 = screen.getByRole('button', { name: /10:45/i });
    fireEvent.click(slot1045);

    await waitFor(() => {
      expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledTimes(1);
    });
    expect(availabilityModule.updateAvailabilitySlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's2', status: 'AVAILABLE' }),
    );
    expect(screen.getByRole('button', { name: /10:00/i })).toHaveTextContent('No disponible');
    expect(screen.getByRole('button', { name: /10:45/i })).toHaveTextContent('Disponible');
    expect(screen.getByRole('button', { name: /11:30/i })).toHaveTextContent('No disponible');
  });

  it('cita el turno único e informa que debe cancelarse antes de poder bloquear el día', async () => {
    mocks.appointments = [
      {
        id: 'apt-1',
        barberId: 'b1',
        barber: 'Lautaro',
        date: testToday,
        time: '10:00',
        endTime: '10:45',
        statusCode: 'CONFIRMED',
        name: 'Matías Zárate',
        phone: '+5491122334455',
        serviceName: 'Corte de cabello',
      },
    ];

    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    fireEvent.click(screen.getAllByRole('switch')[0]!);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No se puede desactivar el día')).toBeInTheDocument();
    expect(within(dialog).getByText(/tiene un turno activo/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/10:00 hs – 10:45 hs/)).toBeInTheDocument();
    expect(within(dialog).getByText('Matías Zárate')).toBeInTheDocument();
    expect(within(dialog).getByText('Corte de cabello')).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Una vez que este turno se encuentre cancelado, podrás bloquear el día/i),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Desactivar día' })).toBeNull();
    expect(availabilityModule.updateAvailabilitySlot).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('informa cuando hay múltiples turnos activos y no permite bloquear hasta cancelarlos', async () => {
    mocks.appointments = [
      {
        id: 'apt-1',
        barberId: 'b1',
        barber: 'Lautaro',
        date: testToday,
        time: '10:00',
        endTime: '10:45',
        statusCode: 'CONFIRMED',
        name: 'Juan Pérez',
        phone: '+5491122334455',
        serviceName: 'Corte',
      },
      {
        id: 'apt-2',
        barberId: 'b1',
        barber: 'Lautaro',
        date: testToday,
        time: '10:45',
        endTime: '11:30',
        statusCode: 'PENDING',
        name: 'Lucas Gómez',
        phone: '+5491166778899',
        serviceName: 'Corte + barba',
      },
    ];

    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    fireEvent.click(screen.getAllByRole('switch')[0]!);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No se puede desactivar el día')).toBeInTheDocument();
    expect(within(dialog).getByText(/2 turnos activos/i)).toBeInTheDocument();
    expect(within(dialog).getByText('Juan Pérez')).toBeInTheDocument();
    expect(within(dialog).getByText('Lucas Gómez')).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Una vez que estos turnos se encuentren cancelados, podrás bloquear el día/i),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Desactivar día' })).toBeNull();
    expect(availabilityModule.updateAvailabilitySlot).not.toHaveBeenCalled();
  });

  it('permite bloquear el día si los turnos existentes ya están cancelados', async () => {
    mocks.appointments = [
      {
        id: 'apt-cancelled',
        barberId: 'b1',
        barber: 'Lautaro',
        date: testToday,
        time: '10:00',
        endTime: '10:45',
        statusCode: 'CANCELLED',
        name: 'Cliente Cancelado',
        phone: '+5491122334455',
        serviceName: 'Corte',
      },
    ];

    render(<AdminScheduleManager />);
    await waitFor(() => {
      expect(screen.queryByText('Cargando horarios…')).toBeNull();
    });

    fireEvent.click(screen.getAllByRole('switch')[0]!);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Desactivar el día completo')).toBeInTheDocument();
    expect(appointmentsModule.readRealAppointments).toHaveBeenCalled();
  });
});
