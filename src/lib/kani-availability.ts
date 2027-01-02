import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';
import { barbers, publicBarbers, isPublicBookingBarber, bookingStartTimes, minutes, parseDate, services, type Barber } from '@/lib/kani-model';
import { BUSINESS_TIME_ZONE, businessDateToday } from '@/lib/kani-mobile-appointments';

export type AvailabilitySlot = Tables<'barber_availability_slots'>;
export type PublicAvailabilitySlot = Omit<Tables<'available_barber_slots'>, 'status'> & {
  status: AvailabilitySlot['status'];
  barber_name: Barber;
};
export type ConfiguredService = Omit<(typeof services)[number], 'price' | 'duration'> & {
  dbId?: string;
  price: number;
  duration: number;
};
export type PublicAvailabilityStart = {
  barber_id: string;
  slot_date: string;
  start_time: string;
  is_exception: boolean;
  compatible_services: string[];
  barber_name: Barber;
};

const AVAILABILITY_STEP_MINUTES = 5;

export const FIXED_BOOKING_START_TIMES = bookingStartTimes;

export const GONZALO_TUE_THU_START_TIMES = [
  '11:00', '11:45', '12:30', '13:15', '14:00', '14:45',
  '15:30', '16:15', '17:00', '17:45', '18:30', '19:15',
];

export const VALENTIN_TUE_FRI_START_TIMES = [
  '12:00', '12:45', '13:30', '14:15', '15:00', '15:45',
  '16:30', '17:15', '18:00', '18:45', '19:30',
];

export const FRANCO_ALLOWED_START_TIMES = [
  '15:15', '16:00', '16:45', '17:30', '18:15', '19:00', '19:15',
];

export const FRANCO_SATURDAY_START_TIMES = FRANCO_ALLOWED_START_TIMES;

export function isFixedBookingStart(value: string) {
  return FIXED_BOOKING_START_TIMES.includes(value.slice(0, 5));
}

function normalizeBarberScheduleKey(barber?: Barber | string | null): string {
  return (barber ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Returns the official base start times for a given barber and calendar date:
 * - Lautaro: Mon–Sat 10:00..19:00
 * - Gonzalo: Mon/Wed/Fri/Sat 10:00..19:00; Tue/Thu 11:00..19:15
 * - Valentín: Mon off ([]); Tue–Fri 12:00..19:30; Sat 10:00..19:00
 * - Franco: Mon–Sat base 15:15, 16:45, 18:15 (manual 45m gaps 16:00, 17:30, 19:00, 19:15 allowed)
 * - Sunday: []
 */
export function baseBookingStartTimesForBarberDate(
  slotDate: string,
  barber?: Barber | string | null,
): string[] {
  const day = parseDate(slotDate).getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  if (day === 0) return [];

  const key = normalizeBarberScheduleKey(barber);
  if (key === 'franco') {
    return FRANCO_ALLOWED_START_TIMES;
  }
  if (key === 'gonzalo') {
    return day === 2 || day === 4 ? GONZALO_TUE_THU_START_TIMES : FIXED_BOOKING_START_TIMES;
  }
  if (key === 'valentin') {
    if (day === 1) return [];
    if (day === 6) return FIXED_BOOKING_START_TIMES;
    return VALENTIN_TUE_FRI_START_TIMES;
  }
  return FIXED_BOOKING_START_TIMES;
}

function isExtraordinaryBookingStart(
  slotDate: string,
  startTime: string,
  barber?: Barber | string | null,
): boolean {
  const day = parseDate(slotDate).getDay();
  if (day === 0) return true;

  const baseStarts = barber
    ? baseBookingStartTimesForBarberDate(slotDate, barber)
    : FIXED_BOOKING_START_TIMES;

  if (baseStarts.length === 0) return true;

  const startMinutes = minutes(startTime.slice(0, 5));
  const firstBaseMinutes = minutes(baseStarts[0]!);
  const lastBaseEndMinutes = minutes(baseStarts[baseStarts.length - 1]!) + 45;
  return startMinutes < firstBaseMinutes || startMinutes >= lastBaseEndMinutes;
}

export function isAllowedPublicBookingStart(
  slotDate: string,
  startTime: string,
  isException = false,
  barber?: Barber | null,
) {
  const shortTime = startTime.slice(0, 5);
  if (isException && (minutes(shortTime) % 15 === 0 || isExtraordinaryBookingStart(slotDate, shortTime, barber))) {
    return true;
  }

  const day = parseDate(slotDate).getDay();
  if (day === 0) return false;

  if (barber) {
    return baseBookingStartTimesForBarberDate(slotDate, barber).includes(shortTime);
  }

  // Without a specific barber, allow any start belonging to at least one barber's base schedule for that day
  return (
    baseBookingStartTimesForBarberDate(slotDate, 'Lautaro').includes(shortTime) ||
    baseBookingStartTimesForBarberDate(slotDate, 'Gonzalo').includes(shortTime) ||
    baseBookingStartTimesForBarberDate(slotDate, 'Valentín').includes(shortTime) ||
    FRANCO_ALLOWED_START_TIMES.includes(shortTime)
  );
}

const EFFECTIVE_SERVICE_DURATION_SECONDS: Record<number, number> = {
  30: 30 * 60,
  45: 45 * 60,
  60: 60 * 60,
};

export function effectiveServiceDurationSeconds(duration: number) {
  return EFFECTIVE_SERVICE_DURATION_SECONDS[duration] ?? duration * 60;
}

function requiredAvailabilitySegments(duration: number) {
  return Math.ceil(effectiveServiceDurationSeconds(duration) / (AVAILABILITY_STEP_MINUTES * 60));
}

export function isManageableScheduleDate(slotDate: string, today = businessDateToday(), allowSunday = true) {
  return slotDate >= today && (allowSunday || parseDate(slotDate).getDay() !== 0);
}

export function defaultSlotEndTime(startTime: string) {
  const [hours = 10, mins = 0] = startTime.split(':').map(Number);
  const totalMinutes = hours * 60 + mins;
  const endMinutes = Math.min(23 * 60 + 55, totalMinutes + 45);
  return `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
}

const slotFields = 'id, barber_id, slot_date, start_time, end_time, status, internal_note, created_at, updated_at, updated_by';
const publicSlotFields = 'id, barber_id, slot_date, start_time, end_time, status';

let cachedServices: { data: ConfiguredService[]; timestamp: number } | null = null;
const SERVICES_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes

export function clearServicesCache() {
  cachedServices = null;
}

export async function readConfiguredServices(options: { bypassCache?: boolean } = {}): Promise<ConfiguredService[]> {
  const now = Date.now();
  if (!options.bypassCache && cachedServices && now - cachedServices.timestamp < SERVICES_CACHE_TTL_MS) {
    return cachedServices.data;
  }
  const { data, error } = await supabase
    .from('services')
    .select('id, name, duration_minutes, price_ars')
    .eq('active', true)
    .order('name', { ascending: true });
  if (error) throw error;
  const byName = new Map((data ?? []).map(row => [row.name, row]));
  const result = services.flatMap(service => {
    const configured = byName.get(service.name)
      ?? (service.id === 'corte-barba' ? (byName.get('Corte + barba') ?? byName.get('Corte y barba')) : undefined)
      ?? (service.id === 'corte' ? (byName.get('Corte') ?? byName.get('Corte de cabello')) : undefined);
    return configured ? [{ ...service, dbId: configured.id, price: configured.price_ars, duration: configured.duration_minutes }] : [];
  });
  cachedServices = { data: result, timestamp: now };
  return result;
}

export async function readPublicBookingBarbers(): Promise<{ id: string; name: Barber }[]> {
  const { data, error } = await supabase.rpc('read_public_booking_barbers');
  if (error) throw error;
  // Staff sessions can also read hidden barbers, so filter the response explicitly.
  // Keep the established display order and the separate internal roster.
  return barbers.flatMap(name => (data ?? [])
    .filter(row => row.name === name && (row as any).public_booking_enabled === true)
    .map(row => ({ id: row.id, name: name as Barber })));
}

export async function readPublicAvailabilityStarts(barber: Barber | null, fromDate: string, toDate: string) {
  const allBarbers = await readPublicBookingBarbers();
  const barberRows = barber ? allBarbers.filter(b => b.name === barber) : allBarbers;
  if (!barberRows.length) return [] as PublicAvailabilityStart[];
  const barberById = new Map(barberRows.map(row => [row.id, row.name as Barber]));
  const { data, error } = await supabase.rpc('read_valid_availability_starts', {
    p_barber_id: barber ? barberRows[0]?.id ?? null : null,
    p_from_date: fromDate,
    p_to_date: toDate,
  });
  if (error) throw error;
  return (data ?? []).flatMap(row => {
    const barberName = barberById.get(row.barber_id);
    return barberName ? [{ ...row, barber_name: barberName }] : [];
  }) as PublicAvailabilityStart[];
}

export function availabilityStartTimesForServiceDate(
  starts: PublicAvailabilityStart[],
  date: string,
  serviceName: string,
  now: Date,
  barber?: Barber | null,
) {
  return [...new Set(starts
    .filter(start => start.slot_date === date)
    .filter(start => !barber || start.barber_name === barber)
    .filter(start => isAllowedPublicBookingStart(start.slot_date, start.start_time, start.is_exception, start.barber_name))
    .filter(start => start.compatible_services.includes(serviceName) || ((serviceName === 'Corte y barba' || serviceName === 'Corte + barba') && (start.compatible_services.includes('Corte + barba') || start.compatible_services.includes('Corte y barba'))) || ((serviceName === 'Corte de cabello' || serviceName === 'Corte') && (start.compatible_services.includes('Corte de cabello') || start.compatible_services.includes('Corte'))))
    .filter(start => slotCanStillBeBooked(start.slot_date, start.start_time, now))
    .map(start => start.start_time.slice(0, 5)))].sort();
}

export function eligibleBarbersForAvailabilityStart(
  starts: PublicAvailabilityStart[],
  date: string,
  time: string,
  serviceName: string,
  now: Date,
) {
  const eligible = new Set(starts
    .filter(start => start.slot_date === date && start.start_time.slice(0, 5) === time)
    .filter(start => isAllowedPublicBookingStart(start.slot_date, start.start_time, start.is_exception, start.barber_name))
    .filter(start => start.compatible_services.includes(serviceName) || ((serviceName === 'Corte y barba' || serviceName === 'Corte + barba') && (start.compatible_services.includes('Corte + barba') || start.compatible_services.includes('Corte y barba'))) || ((serviceName === 'Corte de cabello' || serviceName === 'Corte') && (start.compatible_services.includes('Corte de cabello') || start.compatible_services.includes('Corte'))))
    .filter(start => slotCanStillBeBooked(start.slot_date, start.start_time, now))
    .map(start => start.barber_name));

  return (publicBarbers as readonly Barber[]).filter(b => eligible.has(b));
}

function businessClockMinutes(now: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find(part => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find(part => part.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

export function slotCanStillBeBooked(slotDate: string, startTime: string, now: Date) {
  const today = businessDateToday(now);
  return slotDate !== today || minutes(startTime.slice(0, 5)) > businessClockMinutes(now);
}

function availableSegmentStarts(
  slots: PublicAvailabilitySlot[],
  date: string,
  barber?: Barber | null,
) {
  const starts = new Set<number>();
  const blockedStarts = new Set<number>();
  slots
    .filter(slot => slot.slot_date === date && slot.status === 'AVAILABLE')
    .filter(slot => !barber || slot.barber_name === barber)
    .forEach(slot => {
      const start = minutes(slot.start_time.slice(0, 5));
      const end = minutes(slot.end_time.slice(0, 5));
      for (let value = start; value < end; value += AVAILABILITY_STEP_MINUTES) {
        starts.add(value);
      }
    });
  slots
    .filter(slot => slot.slot_date === date && slot.status === 'UNAVAILABLE')
    .filter(slot => !barber || slot.barber_name === barber)
    .forEach(slot => {
      const start = minutes(slot.start_time.slice(0, 5));
      const end = minutes(slot.end_time.slice(0, 5));
      for (let value = start; value < end; value += AVAILABILITY_STEP_MINUTES) {
        blockedStarts.add(value);
      }
    });
  blockedStarts.forEach(value => starts.delete(value));
  return starts;
}

export function availableTimesForServiceDate(
  slots: PublicAvailabilitySlot[],
  date: string,
  duration: number,
  now: Date,
  barber?: Barber | null,
): string[] {
  if (duration <= 0 || duration % AVAILABILITY_STEP_MINUTES !== 0) return [];
  if (!barber) {
    const barbersInSlots = [...new Set(slots.filter(s => s.slot_date === date).map(s => s.barber_name))];
    return [...new Set(barbersInSlots.flatMap(b => availableTimesForServiceDate(slots, date, duration, now, b)))].sort();
  }
  const segmentStarts = availableSegmentStarts(slots, date, barber);
  const baseStarts = baseBookingStartTimesForBarberDate(date, barber);
  const baseSet = new Set(baseStarts);
  const extraordinaryStarts = slots
    .filter(slot => slot.slot_date === date && slot.status === 'AVAILABLE')
    .filter(slot => !barber || slot.barber_name === barber)
    .map(slot => slot.start_time.slice(0, 5))
    .filter(startTime => !baseSet.has(startTime) && (minutes(startTime) % 15 === 0 || isExtraordinaryBookingStart(date, startTime, barber)));
  const candidateStarts = [...new Set([...baseStarts, ...extraordinaryStarts])].sort();
  const times: string[] = [];
  for (const startTime of candidateStarts) {
    const start = minutes(startTime);
    if (!slotCanStillBeBooked(date, startTime, now)) continue;
    const complete = Array.from(
      { length: requiredAvailabilitySegments(duration) },
      (_, index) => start + index * AVAILABILITY_STEP_MINUTES,
    ).every(segment => segmentStarts.has(segment));
    if (complete) times.push(startTime);
  }
  return times;
}

export function eligibleBarbersForServiceSlot(
  slots: PublicAvailabilitySlot[],
  date: string,
  time: string,
  duration: number,
  now: Date,
) {
  return [...new Set(slots
    .map(slot => slot.barber_name)
    .filter(barber => availableTimesForServiceDate(slots, date, duration, now, barber).includes(time)))];
}

export async function readAvailabilitySlots(barberId: string, slotDate: string) {
  return readAvailabilitySlotsForRange(barberId, { start: slotDate, end: slotDate });
}

export async function readAvailabilitySlotsForRange(
  barberId: string,
  range: { start?: string; end?: string } | null = null,
) {
  let query = supabase
    .from('barber_availability_slots')
    .select(slotFields)
    .eq('barber_id', barberId);
  if (range?.start) query = query.gte('slot_date', range.start);
  if (range?.end) query = query.lte('slot_date', range.end);
  const { data: rangedData, error: rangedError } = await query
    .order('slot_date', { ascending: true })
    .order('start_time', { ascending: true });
  if (rangedError) throw rangedError;
  return rangedData as AvailabilitySlot[];
}

export async function readAvailabilityStartsForRange(
  barberId: string,
  range: { start?: string; end?: string } | null = null,
) {
  const { data, error } = await supabase.rpc('read_valid_availability_starts', {
    p_barber_id: barberId,
    p_from_date: range?.start ?? null,
    p_to_date: range?.end ?? null,
  });
  if (error) throw error;
  return (data ?? []) as Array<{
    barber_id: string;
    slot_date: string;
    start_time: string;
    is_exception: boolean;
    compatible_services: string[];
  }>;
}

export async function updateAvailabilitySlot({
  id,
  barberId,
  status,
  internalNote,
}: {
  id: string;
  barberId: string;
  status: AvailabilitySlot['status'];
  internalNote: string | null;
}) {
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw userError ?? new Error('Sesión no disponible');
  const { data, error } = await supabase.rpc('update_availability_slot', {
    p_slot_id: id,
    p_status: status,
    p_internal_note: internalNote?.trim() || null,
  });
  if (error) throw error;
  const updated = data?.[0];
  if (!updated || updated.barber_id !== barberId) throw new Error('El slot no pertenece al barbero autorizado.');
  return updated as AvailabilitySlot;
}

export function validateAvailabilityRange(startTime: string, endTime?: string | null) {
  const parseTime = (value: string) => {
    const [hoursText, minutesText] = value.split(':');
    return { hours: Number(hoursText), minutesValue: Number(minutesText) };
  };
  const start = parseTime(startTime);
  const validTime = (value: { hours: number; minutesValue: number }, isEnd = false) =>
    Number.isInteger(value.hours)
    && Number.isInteger(value.minutesValue)
    && value.hours >= 0
    && value.hours <= 23
    && value.minutesValue >= 0
    && value.minutesValue <= 59
    && (value.minutesValue % AVAILABILITY_STEP_MINUTES === 0 || (isEnd && value.hours === 23 && value.minutesValue === 59));

  if (!validTime(start)) {
    throw new Error('La hora de inicio debe ser válida entre 00:00 y 23:59.');
  }

  const normalizedStart = `${String(start.hours).padStart(2, '0')}:${String(start.minutesValue).padStart(2, '0')}`;
  let normalizedEnd: string | null = null;
  if (endTime) {
    const end = parseTime(endTime);
    if (!validTime(end, true)) {
      throw new Error('La hora de fin debe ser válida entre 00:00 y 23:59.');
    }
    normalizedEnd = `${String(end.hours).padStart(2, '0')}:${String(end.minutesValue).padStart(2, '0')}:00`;
    const isMidnightCrossing = normalizedEnd === '00:00:00' && normalizedStart !== '00:00';
    if (normalizedEnd <= `${normalizedStart}:00` && !isMidnightCrossing) {
      throw new Error('La hora de fin debe ser posterior a la hora de inicio.');
    }
  }

  return {
    normalizedStart: `${normalizedStart}:00`,
    normalizedEnd,
  };
}

export async function createAvailabilitySlots({
  barberId,
  dates,
  startTime,
  endTime,
}: {
  barberId: string;
  dates: string[];
  startTime: string;
  endTime?: string | null;
}) {
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw userError ?? new Error('Sesión no disponible');

  const { normalizedStart, normalizedEnd } = validateAvailabilityRange(startTime, endTime);

  const businessToday = businessDateToday();
  const validDates = dates.filter(slotDate => isManageableScheduleDate(slotDate, businessToday, true));
  if (validDates.length !== dates.filter(Boolean).length) throw new Error(`La fecha debe ser a partir de ${businessToday}.`);
  if (validDates.length === 0) throw new Error('Elegí al menos una fecha.');
  const { data, error } = await supabase.rpc('create_availability_slots', {
    p_barber_id: barberId,
    p_slot_dates: validDates,
    p_start_time: normalizedStart,
    p_end_time: normalizedEnd,
  });
  if (error) throw error;
  return (data ?? []) as AvailabilitySlot[];
}

export type DashboardAvailabilitySlot = Pick<AvailabilitySlot, 'id' | 'barber_id' | 'slot_date' | 'start_time' | 'end_time' | 'status'>;
export async function readDashboardAvailabilitySlots(fromDate: string, toDate: string) {
  const { data, error } = await supabase
    .from('barber_availability_slots')
    .select('id, barber_id, slot_date, start_time, end_time, status')
    .gte('slot_date', fromDate)
    .lte('slot_date', toDate)
    .order('slot_date', { ascending: true })
    .order('start_time', { ascending: true });
  if (error) throw error;
  return (data ?? []) as DashboardAvailabilitySlot[];
}
