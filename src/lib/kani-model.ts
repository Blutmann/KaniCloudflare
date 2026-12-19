export const services = [
  { id: 'corte', name: 'Corte', price: 28000, duration: 45, description: 'Tu estilo, con precisión.', number: '01' },
  { id: 'corte-barba', name: 'Corte y barba', price: 33000, duration: 45, description: 'Una experiencia completa.', number: '02' },
  { id: 'barba', name: 'Barba', price: 15000, duration: 30, description: 'Los detalles hacen la diferencia.', number: '03' },
] as const;
export const barbers = ['Lautaro', 'Gonzalo', 'Valentín', 'Franco'] as const;
export type Barber = typeof barbers[number];

export const publicBarbers = ['Lautaro', 'Gonzalo', 'Valentín'] as const;
export type PublicBarber = (typeof publicBarbers)[number];

export function isPublicBookingBarber(name?: string | null): name is PublicBarber {
  return typeof name === 'string' && (publicBarbers as readonly string[]).includes(name);
}

export const barberInstagramHandles: Record<Barber, string> = {
  Lautaro: '@lautarodejesus_',
  Gonzalo: '@gonzalopierucci',
  'Valentín': '@valentincarrizo_',
  Franco: '@franbarber.24',
};

export const barberInstagramUrls: Record<Barber, string> = {
  Lautaro: 'https://www.instagram.com/lautarodejesus_/',
  Gonzalo: 'https://www.instagram.com/gonzalopierucci/',
  'Valentín': 'https://www.instagram.com/valentincarrizo_/',
  Franco: 'https://www.instagram.com/franbarber.24/',
};

export const FRANCO_SPECIAL_PRICES: Record<string, number> = {
  corte: 28000,
  'corte-barba': 33000,
  barba: 15000,
  Corte: 28000,
  'Corte de cabello': 28000,
  'Corte y barba': 33000,
  'Corte + barba': 33000,
  Barba: 15000,
};

export type ChannelPresentation = 'web' | 'email' | 'whatsapp' | 'calendar';

export function formatServiceNameForChannel(
  name?: string | null,
  channel: ChannelPresentation = 'web'
): string {
  if (!name) return '';
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();

  if (channel === 'email') {
    if (lower === 'corte' || lower === 'corte de cabello') {
      return 'Corte de cabello';
    }
    if (lower === 'corte + barba' || lower === 'corte +barba') {
      return 'Corte y barba';
    }
    return trimmed;
  }

  if (channel === 'whatsapp' || channel === 'calendar') {
    if (lower === 'corte' || lower === 'corte de cabello') {
      return 'Corte de cabello';
    }
    if (lower === 'corte + barba' || lower === 'corte +barba') {
      return 'Corte y barba';
    }
    return trimmed;
  }

  // Web pública y panel administrativo (channel === 'web')
  if (lower === 'corte de cabello' || lower === 'corte') {
    return 'Corte';
  }
  if (lower === 'corte + barba' || lower === 'corte +barba') {
    return 'Corte y barba';
  }
  return trimmed;
}

export function formatServiceName(name?: string | null): string {
  return formatServiceNameForChannel(name, 'web');
}

export function formatServiceNameForEmail(name?: string | null): string {
  return formatServiceNameForChannel(name, 'email');
}

export function getEffectiveServicePrice(serviceIdOrName: ServiceId | string, barber?: Barber | string | null): number {
  const standard = services.find(s => s.id === serviceIdOrName || s.name === serviceIdOrName || (s.id === 'corte' && (serviceIdOrName === 'Corte' || serviceIdOrName === 'Corte de cabello')))?.price ?? 28000;
  if (barber === 'Franco') {
    return FRANCO_SPECIAL_PRICES[serviceIdOrName] ?? standard;
  }
  return standard;
}
export type ServiceId = typeof services[number]['id'];
export type Status = 'Pendiente' | 'Confirmado' | 'Cancelado' | 'Ejecutado' | 'Inasistencia';
export type Appointment = { id: string; requestNumber?: number; service: ServiceId; barber: Barber; date: string; time: string; name: string; email: string; phone: string; notes?: string; status: Status };
export type DayHours = { enabled: boolean; start: string; end: string };
export type Availability = Record<Barber, DayHours[]>;
export type SlotOverride = { available: boolean; note: string };
export type SlotOverrides = Record<string, SlotOverride>;
export const money = (value: number) => '$' + value.toLocaleString('es-AR');
export const serviceFor = (id: ServiceId) => services.find(s => s.id === id) ?? services[0];
export const minutes = (time: string) => { const [h = 0, m = 0] = time.split(':').map(Number); return h * 60 + m; };
export const timeFor = (value: number) => `${Math.floor(value / 60).toString().padStart(2, '0')}:${(value % 60).toString().padStart(2, '0')}`;
export const bookingStartTimes = Array.from({ length: 13 }, (_, index) => timeFor(10 * 60 + index * 45)) as string[];
export const parseDate = (date: string) => new Date(date + 'T12:00:00');
export const dateLabel = (date: string) => parseDate(date).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
export function formatRangeLabel(startIso: string, endIso: string, includeYearAlways = false): string {
  if (startIso === endIso) {
    return dateLabel(startIso);
  }
  const start = parseDate(startIso);
  const end = parseDate(endIso);
  const startDay = start.getDate();
  const endDay = end.getDate();
  const cleanMonth = (d: Date) =>
    d.toLocaleDateString('es-AR', { month: 'short' }).replace(/\./g, '') + '.';
  const startMonth = cleanMonth(start);
  const endMonth = cleanMonth(end);
  const startYear = start.getFullYear();
  const endYear = end.getFullYear();

  if (startYear === endYear) {
    if (includeYearAlways) {
      return `${startDay} ${startMonth} – ${endDay} ${endMonth} ${startYear}`;
    }
    if (startMonth === endMonth) {
      return `${startDay} – ${endDay} ${startMonth}`;
    }
    return `${startDay} ${startMonth} – ${endDay} ${endMonth}`;
  }
  return `${startDay} ${startMonth} ${startYear} – ${endDay} ${endMonth} ${endYear}`;
}
const SCHEDULE_WEEKDAYS_ES = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
] as const;
const SCHEDULE_MONTHS_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const;
function parseAdminSpanishDateParts(dateIso: string): {
  weekday: string;
  day: number;
  month: string;
  year: number;
} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, monthIdx, day));
  if (Number.isNaN(utc.getTime()) || monthIdx < 0 || monthIdx > 11) return null;
  return {
    weekday: SCHEDULE_WEEKDAYS_ES[utc.getUTCDay()] ?? '',
    day,
    month: SCHEDULE_MONTHS_ES[monthIdx] ?? '',
    year,
  };
}
export function formatAdminV2Date(dateIso: string): string {
  const parts = parseAdminSpanishDateParts(dateIso);
  if (!parts) return dateIso;
  return `${parts.weekday} ${parts.day} de ${parts.month} del ${parts.year}`;
}
export function formatAdminScheduleDate(dateIso: string): string {
  const parts = parseAdminSpanishDateParts(dateIso);
  if (!parts) return dateIso;
  return `${parts.weekday} ${parts.day} de ${parts.month} del ${parts.year}`;
}
export function formatAdminV2Range(startIso: string, endIso: string): string {
  if (startIso === endIso) {
    return formatAdminV2Date(startIso);
  }
  const start = parseDate(startIso);
  const end = parseDate(endIso);
  const formatMonth = (dt: Date) => {
    const raw = dt.toLocaleDateString('es-AR', { month: 'short' }).replace(/\./g, '').trim();
    return raw.charAt(0).toUpperCase() + raw.slice(1) + '.';
  };
  const startDay = start.getDate();
  const endDay = end.getDate();
  const startMonth = formatMonth(start);
  const endMonth = formatMonth(end);

  if (startMonth === endMonth) {
    return `${startDay} — ${endDay} ${startMonth}`;
  }
  return `${startDay} ${startMonth} — ${endDay} ${endMonth}`;
}
export const isoDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
export const demoToday = isoDate(new Date());
export const bookingEndDateFor = (today: string) => isoDate(new Date(parseDate(today).getTime() + 21 * 24 * 60 * 60 * 1000));
export const bookingEndDate = bookingEndDateFor(demoToday);
export const isBookingDate = (date: string, today = demoToday, endDate = bookingEndDate) => date >= today && date <= endDate && parseDate(date).getDay() !== 0;
export const slotKey = (barber: Barber, date: string, time: string) => `${barber}|${date}|${time}`;
export function initialAvailability(): Availability {
  return Object.fromEntries(
    barbers.map(b => [
      b,
      Array.from({ length: 7 }, (_, day) => {
        if (b === 'Franco') {
          return { enabled: day >= 1 && day <= 6, start: '16:00', end: '20:00' };
        }
        return { enabled: day !== 0, start: '10:00', end: '20:00' };
      }),
    ])
  ) as Availability;
}
export function initialSlotOverrides(): SlotOverrides {
  return {
    [slotKey('Lautaro', demoToday, '16:00')]: { available: false, note: 'Almuerzo' },
    [slotKey('Gonzalo', '2026-10-07', '11:00')]: { available: false, note: 'Motivo personal' },
  };
}
export const initialAppointments: Appointment[] = [
  { id: 'K-1001', service: 'corte', barber: 'Gonzalo', date: demoToday, time: '19:00', name: 'Tomás Blutmann', email: 'tomas@example.com', phone: '11 5555 0101', status: 'Confirmado' },
  { id: 'K-1002', service: 'corte-barba', barber: 'Lautaro', date: demoToday, time: '18:00', name: 'Martín González', email: 'martin@example.com', phone: '11 5555 0102', status: 'Pendiente' },
  { id: 'K-1003', service: 'barba', barber: 'Valentín', date: demoToday, time: '19:00', name: 'Nicolás Rodríguez', email: 'nicolas@example.com', phone: '11 5555 0103', status: 'Confirmado' },
  { id: 'K-1004', service: 'corte', barber: 'Lautaro', date: '2026-10-07', time: '11:00', name: 'Lucas Fernández', email: 'lucas@example.com', phone: '11 5555 0104', status: 'Confirmado' },
  { id: 'K-1005', service: 'corte', barber: 'Gonzalo', date: '2026-10-07', time: '15:00', name: 'Santiago Pérez', email: 'santiago@example.com', phone: '11 5555 0105', status: 'Pendiente' },
];
export function availableSlots(service: ServiceId, barber: Barber, date: string, appointments: Appointment[], availability: Availability, overrides: SlotOverrides = {}) {
  const hours = availability[barber][parseDate(date).getDay()];
  if (!hours || !hours.enabled || date < demoToday) return [];
  const duration = serviceFor(service).duration;
  const possibleStarts = barber === 'Franco'
    ? ['16:00', '16:45', '17:30', '18:15', '19:00', '19:15', '19:30']
    : bookingStartTimes;
  return possibleStarts.filter(startTime => {
    const start = minutes(startTime);
    if (start < minutes(hours.start) || start + duration > Math.min(1200, minutes(hours.end))) return false;
    if (overrides[slotKey(barber, date, startTime)]?.available === false) return false;
    return !appointments.some(a => a.barber === barber && a.date === date && a.status !== 'Cancelado' && start < minutes(a.time) + serviceFor(a.service).duration && start + duration > minutes(a.time));
  });
}
