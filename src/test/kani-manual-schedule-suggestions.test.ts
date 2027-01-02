import { describe, expect, it } from 'vitest';
import { suggestManualScheduleTimes } from '@/components/kani/admin-schedule-manager';
import type { RealAppointment } from '@/lib/kani-appointments';
import type { AvailabilitySlot } from '@/lib/kani-availability';

function makeApt(barberId: string, date: string, time: string, duration = 45): RealAppointment {
  const [hh, mm] = time.split(':').map(Number);
  const total = (hh ?? 0) * 60 + (mm ?? 0) + duration;
  const endTime = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return {
    id: `apt-${time}`,
    barberId,
    barber: 'Lautaro',
    date,
    time,
    endTime,
    serviceDuration: duration,
    service: 'corte',
    serviceName: 'Corte',
    statusCode: 'CONFIRMED',
    status: 'Confirmado',
    clientName: 'Cliente Test',
    clientEmail: 'test@example.com',
    clientPhone: '1155550000',
    priceArs: 28000,
    depositArs: 5000,
    balanceArs: 23000,
    paymentStatus: 'PAID',
    createdAt: '2026-12-20T10:00:00Z',
  } as RealAppointment;
}

function makeSlot(barberId: string, date: string, start: string, end: string): AvailabilitySlot {
  return {
    id: `slot-${start}`,
    barber_id: barberId,
    slot_date: date,
    start_time: `${start}:00`,
    end_time: `${end}:00`,
    status: 'AVAILABLE',
    internal_note: null,
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-20T10:00:00Z',
    updated_by: null,
  };
}

describe('suggestManualScheduleTimes — sugerencias sin solaparse', () => {
  it('cuando Lautaro tiene turno a las 19:00, sugiere 19:45 | 20:00 | 20:15 | 20:30', () => {
    const suggestions = suggestManualScheduleTimes({
      barberId: 'lautaro-id',
      date: '2026-12-21',
      appointments: [makeApt('lautaro-id', '2026-12-21', '19:00')],
      existingSlots: [],
      selectedTime: '19:00',
      limit: 4,
    });
    expect(suggestions).toEqual(['19:45', '20:00', '20:15', '20:30']);
  });

  it('cuando tiene turno a las 20:00, excluye 20:00/20:15/20:30 y sugiere desde 20:45 (incluyendo 21:30)', () => {
    const suggestions = suggestManualScheduleTimes({
      barberId: 'lautaro-id',
      date: '2026-12-21',
      appointments: [makeApt('lautaro-id', '2026-12-21', '20:00')],
      existingSlots: [],
      selectedTime: '20:00',
      limit: 4,
    });
    expect(suggestions[0]).toBe('20:45');
    expect(suggestions).toContain('21:30');
    expect(suggestions).not.toContain('20:00');
    expect(suggestions).not.toContain('20:15');
    expect(suggestions).not.toContain('20:30');
  });

  it('para Franco con base 15:15 | 16:45 | 18:15, sugiere los huecos exactos 16:00 | 17:30 | 19:00 | 19:15', () => {
    const suggestions = suggestManualScheduleTimes({
      barberId: 'franco-id',
      date: '2026-12-21',
      appointments: [],
      existingSlots: [
        makeSlot('franco-id', '2026-12-21', '15:15', '16:00'),
        makeSlot('franco-id', '2026-12-21', '16:45', '17:30'),
        makeSlot('franco-id', '2026-12-21', '18:15', '19:00'),
      ],
      selectedTime: '15:15',
      limit: 4,
    });
    expect(suggestions).toEqual(['16:00', '17:30', '19:00', '19:15']);
  });
});
