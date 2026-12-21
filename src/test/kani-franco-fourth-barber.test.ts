import { describe, expect, it } from 'vitest';
import {
  barbers,
  barberInstagramHandles,
  barberInstagramUrls,
  getEffectiveServicePrice,
  initialAvailability,
  availableSlots,
  serviceFor,
  money,
  parseDate,
  type Barber,
} from '@/lib/kani-model';
import {
  availabilityStartTimesForServiceDate,
  isAllowedPublicBookingStart,
  type PublicAvailabilityStart,
} from '@/lib/kani-availability';

describe('KANI Barber Studio — Incorporación de Franco como cuarto barbero', () => {
  describe('1. Catálogo de barberos y perfil de Franco', () => {
    it('incluye a Franco en la cuarta posición en el orden oficial', () => {
      expect(barbers).toHaveLength(4);
      expect(barbers[0]).toBe('Lautaro');
      expect(barbers[1]).toBe('Gonzalo');
      expect(barbers[2]).toBe('Valentín');
      expect(barbers[3]).toBe('Franco');
    });

    it('registra el Instagram correcto de Franco y de los barberos existentes', () => {
      expect(barberInstagramHandles.Franco).toBe('@franbarber.24');
      expect(barberInstagramUrls.Franco).toBe('https://www.instagram.com/franbarber.24/');

      expect(barberInstagramHandles.Lautaro).toBe('@lautarodejesus_');
      expect(barberInstagramHandles.Gonzalo).toBe('@gonzalopierucci');
      expect(barberInstagramHandles['Valentín']).toBe('@valentincarrizo_');
    });
  });

  describe('2. Precios unificados de Franco y generales', () => {
    it('aplica los importes exactos para Franco: Corte $28.000, Corte y barba $33.000, Barba $15.000', () => {
      expect(getEffectiveServicePrice('corte', 'Franco')).toBe(28000);
      expect(getEffectiveServicePrice('Corte', 'Franco')).toBe(28000);

      expect(getEffectiveServicePrice('corte-barba', 'Franco')).toBe(33000);
      expect(getEffectiveServicePrice('Corte y barba', 'Franco')).toBe(33000);
      expect(getEffectiveServicePrice('Corte + barba', 'Franco')).toBe(33000);

      expect(getEffectiveServicePrice('barba', 'Franco')).toBe(15000);
      expect(getEffectiveServicePrice('Barba', 'Franco')).toBe(15000);
    });

    it('aplica los nuevos precios generales para Lautaro, Gonzalo y Valentín', () => {
      const existingBarbers: Barber[] = ['Lautaro', 'Gonzalo', 'Valentín'];
      for (const b of existingBarbers) {
        expect(getEffectiveServicePrice('corte', b)).toBe(28000);
        expect(getEffectiveServicePrice('corte-barba', b)).toBe(33000);
        expect(getEffectiveServicePrice('barba', b)).toBe(15000);
      }
    });

    it('calcula la seña unificada ($5.000) y los saldos exactos para Franco', () => {
      const deposit = 5000;

      // Corte Franco: Total $28.000, Seña $5.000, Saldo $23.000
      const corteTotal = getEffectiveServicePrice('corte', 'Franco');
      const corteSaldo = Math.max(0, corteTotal - deposit);
      expect(corteTotal).toBe(28000);
      expect(corteSaldo).toBe(23000);

      // Corte y barba Franco: Total $33.000, Seña $5.000, Saldo $28.000
      const cbTotal = getEffectiveServicePrice('corte-barba', 'Franco');
      const cbSaldo = Math.max(0, cbTotal - deposit);
      expect(cbTotal).toBe(33000);
      expect(cbSaldo).toBe(28000);

      // Barba Franco: Total $15.000, Seña $5.000, Saldo $10.000
      const barbaTotal = getEffectiveServicePrice('barba', 'Franco');
      const barbaSaldo = Math.max(0, barbaTotal - deposit);
      expect(barbaTotal).toBe(15000);
      expect(barbaSaldo).toBe(10000);
    });

    it('calcula los saldos correctos para los barberos tradicionales', () => {
      const deposit = 5000;
      expect(getEffectiveServicePrice('corte', 'Lautaro') - deposit).toBe(23000);
      expect(getEffectiveServicePrice('corte-barba', 'Lautaro') - deposit).toBe(28000);
      expect(getEffectiveServicePrice('barba', 'Lautaro') - deposit).toBe(10000);
    });
  });

  describe('3. Disponibilidad de Franco (lunes a sábados base: 15:15, 16:45, 18:15 + huecos manuales)', () => {
    const availability = initialAvailability();

    it('Franco tiene disponibilidad habilitada de lunes a sábado (días 1 a 6) de 15:15 a 20:00', () => {
      // 0 = Domingo cerrado
      expect(availability.Franco[0].enabled).toBe(false);
      for (let day = 1; day <= 6; day++) {
        expect(availability.Franco[day].enabled).toBe(true);
        expect(availability.Franco[day].start).toBe('15:15');
        expect(availability.Franco[day].end).toBe('20:00');
      }
    });

    it('los demás barberos conservan su disponibilidad habitual (lunes a sábado 10:00 a 20:00)', () => {
      const existingBarbers: Barber[] = ['Lautaro', 'Gonzalo', 'Valentín'];
      for (const b of existingBarbers) {
        expect(availability[b][0].enabled).toBe(false); // Domingo cerrado
        for (let day = 1; day <= 6; day++) {
          expect(availability[b][day].enabled).toBe(true);
          expect(availability[b][day].start).toBe('10:00');
          expect(availability[b][day].end).toBe('20:00');
        }
      }
    });

    it('permite los 3 turnos base de lunes a sábado (15:15, 16:45, 18:15) y no en domingos', () => {
      const saturdayDate = '2099-11-07'; // Sábado
      expect(parseDate(saturdayDate).getDay()).toBe(6);

      const slotsCorteSat = availableSlots('corte', 'Franco', saturdayDate, [], availability);
      expect(slotsCorteSat).toEqual(['15:15', '16:45', '18:15']);

      const mondayDate = '2099-11-02';
      expect(parseDate(mondayDate).getDay()).toBe(1);
      const slotsCorteMon = availableSlots('corte', 'Franco', mondayDate, [], availability);
      expect(slotsCorteMon).toEqual(['15:15', '16:45', '18:15']);

      // En domingos (ej. domingo 2099-11-08), no debe haber turnos para Franco
      const sundayDate = '2099-11-08';
      expect(parseDate(sundayDate).getDay()).toBe(0);
      expect(availableSlots('corte', 'Franco', sundayDate, [], availability)).toEqual([]);
    });

    it('cumple con el límite de cierre a las 20:00 según la duración del servicio', () => {
      const saturdayDate = '2099-11-07';

      const corteSlots = availableSlots('corte', 'Franco', saturdayDate, [], availability);
      expect(corteSlots).toEqual(['15:15', '16:45', '18:15']);

      const cbSlots = availableSlots('corte-barba', 'Franco', saturdayDate, [], availability);
      expect(cbSlots).toEqual(['15:15', '16:45', '18:15']);

      const barbaSlots = availableSlots('barba', 'Franco', saturdayDate, [], availability);
      expect(barbaSlots).toEqual(['15:15', '16:45', '18:15']);
    });

    it('isAllowedPublicBookingStart valida los inicios base y huecos manuales de 45m de Franco', () => {
      const saturdayDate = '2026-11-07';
      const mondayDate = '2026-11-02';
      expect(isAllowedPublicBookingStart(saturdayDate, '15:15:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(mondayDate, '15:15:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '16:00:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '16:45:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '17:30:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '18:15:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '19:00:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '19:15:00', false, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(mondayDate, '16:30:00', true, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(mondayDate, '17:45:00', true, 'Franco')).toBe(true);
      expect(isAllowedPublicBookingStart(saturdayDate, '15:00:00', false, 'Franco')).toBe(false);
      expect(isAllowedPublicBookingStart(saturdayDate, '19:30:00', false, 'Franco')).toBe(false);
    });

    it('availabilityStartTimesForServiceDate filtra correctamente servicios según compatibilidad', () => {
      const saturdayDate = '2026-11-07';
      const now = new Date('2026-11-01T12:00:00Z');

      const starts: PublicAvailabilityStart[] = [
        {
          barber_id: 'franco-id',
          barber_name: 'Franco',
          slot_date: saturdayDate,
          start_time: '15:15:00',
          is_exception: false,
          compatible_services: ['Corte', 'Corte y barba', 'Corte + barba', 'Barba'],
        },
        {
          barber_id: 'franco-id',
          barber_name: 'Franco',
          slot_date: saturdayDate,
          start_time: '18:15:00',
          is_exception: false,
          compatible_services: ['Corte', 'Corte y barba', 'Corte + barba', 'Barba'],
        },
        {
          barber_id: 'franco-id',
          barber_name: 'Franco',
          slot_date: saturdayDate,
          start_time: '19:15:00',
          is_exception: true,
          compatible_services: ['Corte', 'Barba'],
        },
      ];

      const corteStarts = availabilityStartTimesForServiceDate(starts, saturdayDate, 'Corte', now, 'Franco');
      expect(corteStarts).toEqual(['15:15', '18:15', '19:15']);

      const cbStarts = availabilityStartTimesForServiceDate(starts, saturdayDate, 'Corte y barba', now, 'Franco');
      expect(cbStarts).toEqual(['15:15', '18:15']);
    });
  });
});
