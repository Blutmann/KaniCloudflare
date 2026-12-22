import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';
import type { AuthenticatedStaff } from '@/lib/kani-auth';
import type { Appointment, Barber, ServiceId, Status } from '@/lib/kani-model';
import { formatServiceName, isPublicBookingBarber } from '@/lib/kani-model';
import { timeToMinutes } from './kani-manual-intervals';
import { describePaywayRejectionReason } from './kani-payway';

export {
  computeAvailableManualSlots,
  filterSlotsByPeriod,
  formatDuration,
  isIntervalOverlapping,
  minutesToTime,
  timeToMinutes,
  PERIOD_LABELS,
  type ComputeSlotsInput,
  type PeriodFilter,
  type TimeCapsule,
} from './kani-manual-intervals';

export type RealAppointmentStatus = Tables<'appointments'>['status'];
export type NoShowDecision = 'RETAIN' | 'WAIVE' | 'REFUND';

export type NotificationChannelDispatch = {
  id: string;
  appointmentId: string;
  channel: 'WHATSAPP' | 'EMAIL';
  recipientRole?: 'CLIENT' | 'BARBER';
  provider: 'PONTIUN' | 'RESEND';
  recipient?: string | null;
  providerMessageId?: string | null;
  status: 'PENDING' | 'PROCESSING' | 'PROVIDER_ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED' | 'UNKNOWN';
  errorCode?: string | null;
  errorDescription?: string | null;
  attempts: number;
  requestedAt: string;
  deliveredAt?: string | null;
  readAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AppointmentDispatches = {
  whatsapp?: NotificationChannelDispatch;
  whatsappClient?: NotificationChannelDispatch;
  whatsappBarber?: NotificationChannelDispatch;
  email?: NotificationChannelDispatch;
};

export type RealAppointment = Appointment & {
  notes: string;
  statusCode: RealAppointmentStatus;
  barberId: string;
  serviceId?: string | null;
  customServiceName?: string | null;
  requestNumber: number;
  endTime?: string;
  serviceName?: string;
  serviceDuration?: number;
  servicePrice?: number;
  clientId?: string;
  createdAt?: string;
  isManual?: boolean;
  origin?: 'PUBLIC_WEB' | 'MANUAL';
  createdByUserId?: string | null;
  createdByDisplayName?: string | null;
  recurringRuleId?: string | null;
  depositRequired?: boolean;
  depositPaid?: boolean;
  depositAmountArs?: number;
  balancePaid?: boolean;
  noShowDecision?: NoShowDecision | null;
  noShowRefundAmountArs?: number;
  noShowReason?: string | null;
  dispatches?: AppointmentDispatches;
  benefitCodeId?: string | null;
  benefitCode?: string | null;
  benefitType?: 'NO_DEPOSIT' | 'FREE_SERVICE' | 'PERCENT_10' | 'PERCENT_50' | null;
  benefitOriginalPriceArs?: number | null;
  benefitDiscountAmountArs?: number | null;
  benefitFinalPriceArs?: number | null;
  benefitOnlineDepositArs?: number | null;
  benefitInPersonBalanceArs?: number | null;
  cancellationReason?: string | null;
  isIncompleteCheckout?: boolean;
  latestPaymentAttempt?: IncompletePaymentAttemptSummary | null;
  rescheduledAt?: string | null;
  previousBookingDate?: string | null;
  previousStartTime?: string | null;
  rescheduleCount?: number;
};

export type IncompletePaymentAttemptSummary = {
  state: string;
  provider?: string | null;
  providerStatus?: string | null;
  providerCode?: string | null;
  createdAt?: string | null;
};

export const INCOMPLETE_CHECKOUT_REASONS = ['PAYMENT_EXPIRED', 'HOLD_ABANDONED'] as const;

export function isIncompleteCheckoutAppointment(
  appointment: Pick<
    RealAppointment,
    'statusCode' | 'depositPaid' | 'isManual' | 'origin' | 'cancellationReason' | 'isIncompleteCheckout'
  >,
): boolean {
  if (typeof appointment.isIncompleteCheckout === 'boolean') {
    return appointment.isIncompleteCheckout;
  }
  const isManual = Boolean(appointment.isManual || appointment.origin === 'MANUAL');
  const reason = String(appointment.cancellationReason ?? '').trim().toUpperCase();
  return (
    appointment.statusCode === 'CANCELLED' &&
    !appointment.depositPaid &&
    !isManual &&
    (reason === 'PAYMENT_EXPIRED' || reason === 'HOLD_ABANDONED')
  );
}

export function formatIncompleteCheckoutReason(reason?: string | null): string | null {
  const normalized = String(reason ?? '').trim().toUpperCase();
  if (normalized === 'HOLD_ABANDONED') return 'Abandonó antes de pagar la seña';
  if (normalized === 'PAYMENT_EXPIRED') return 'Sesión de pago vencida (7 min)';
  return null;
}

export function formatIncompleteAttemptTimestamp(
  iso?: string | null,
  appointmentDate?: string | null,
): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(parsed);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
    const yyyy = get('year');
    const mm = get('month');
    const dd = get('day');
    const hh = get('hour');
    const min = get('minute');
    if (!hh || !min) return null;
    const localDate = `${yyyy}-${mm}-${dd}`;
    if (appointmentDate && localDate === appointmentDate) {
      return `${hh}:${min} hs`;
    }
    return `${dd}/${mm} · ${hh}:${min} hs`;
  } catch {
    return null;
  }
}

export function formatIncompleteCheckoutDetails(
  appointment: Pick<
    RealAppointment,
    'date' | 'createdAt' | 'cancellationReason' | 'latestPaymentAttempt'
  >,
): {
  reasonText: string | null;
  attemptTimeText: string | null;
  paywaySummaryText: string | null;
} {
  const reasonText = formatIncompleteCheckoutReason(appointment.cancellationReason);
  const attempt = appointment.latestPaymentAttempt;
  const rawTimestamp = attempt?.createdAt || appointment.createdAt || null;
  const formattedTime = formatIncompleteAttemptTimestamp(rawTimestamp, appointment.date);
  const attemptTimeText = formattedTime ? `Intento: ${formattedTime}` : null;

  let paywaySummaryText: string | null = null;
  if (attempt && attempt.state !== 'APPROVED') {
    const code = attempt.providerCode?.trim() || null;
    const normalizedProvider = String(attempt.provider ?? '').trim().toUpperCase();
    const normalizedState = String(attempt.state ?? '').trim().toUpperCase();
    const isTalo =
      normalizedProvider === 'TALO' ||
      (code ? code.toLowerCase().startsWith('talo_') || code === 'transfer_created' : false);
    const isMercadoPago =
      normalizedProvider === 'MERCADO_PAGO' || normalizedProvider === 'MERCADOPAGO';

    if (isTalo) {
      if (code === 'talo_expired') {
        paywaySummaryText = 'Talo: La transferencia venció sin acreditarse. (Cód: talo_expired)';
      } else if (code === 'transfer_created') {
        paywaySummaryText = 'Talo: Transferencia pendiente de acreditación. (Cód: transfer_created)';
      } else if (code) {
        paywaySummaryText = `Talo: La transferencia no se completó. (Cód: ${code})`;
      } else if (normalizedState === 'REJECTED' || normalizedState === 'TECHNICAL_ERROR') {
        paywaySummaryText = 'Talo: La transferencia fue rechazada o venció.';
      } else if (normalizedState === 'PROCESSING' || normalizedState === 'UNKNOWN') {
        paywaySummaryText = 'Talo: transferencia pendiente de confirmación.';
      }
    } else if (isMercadoPago) {
      if (code) {
        paywaySummaryText = `Mercado Pago: el pago no se completó. (Cód: ${code})`;
      } else if (normalizedState === 'REJECTED' || normalizedState === 'TECHNICAL_ERROR') {
        paywaySummaryText = 'Mercado Pago: el pago fue rechazado o cancelado.';
      } else if (normalizedState === 'PROCESSING' || normalizedState === 'UNKNOWN') {
        paywaySummaryText = 'Mercado Pago: intento de pago sin confirmación.';
      }
    } else if (code) {
      const described = describePaywayRejectionReason(code);
      const displayCode = code.startsWith('PW-') ? code : `Cód: ${code}`;
      paywaySummaryText = `Payway: ${described.subtitle} (${displayCode})`;
    } else if (normalizedState === 'REJECTED' || normalizedState === 'TECHNICAL_ERROR') {
      paywaySummaryText = 'Payway: tu banco o billetera rechazó el pago.';
    } else if (normalizedState === 'PROCESSING' || normalizedState === 'UNKNOWN') {
      paywaySummaryText = 'Payway: intento de cobro sin confirmación.';
    }
  }

  return {
    reasonText,
    attemptTimeText,
    paywaySummaryText,
  };
}

type AppointmentRow = Tables<'appointments'>;

export type ManualFrequency =
  | 'ONCE'
  | 'WEEKLY'
  | 'BIWEEKLY'
  | 'TRIWEEKLY'
  | 'MONTHLY';

export const MANUAL_FREQUENCY_LABELS: Record<ManualFrequency, string> = {
  ONCE: '1 vez',
  WEEKLY: '1 vez a la semana',
  BIWEEKLY: '1 vez cada 2 semanas',
  TRIWEEKLY: '1 vez cada 3 semanas',
  MONTHLY: '1 vez al mes',
};

/**
 * Convierte palabras numéricas de frecuencias e intervalos en cifras:
 * - «Una vez» -> «1 vez»
 * - «Dos semanas» -> «2 semanas»
 * - «Una vez cada dos semanas» -> «1 vez cada 2 semanas»
 * - «Una vez cada tres semanas» -> «1 vez cada 3 semanas»
 * - «Dos veces por semana» -> «2 veces por semana»
 */
export function shortenFrequencyText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\bUna vez cada tres semanas\b/gi, '1 vez cada 3 semanas')
    .replace(/\bUna vez cada dos semanas\b/gi, '1 vez cada 2 semanas')
    .replace(/\bDos veces por semana\b/gi, '2 veces por semana')
    .replace(/\bUna vez a la semana\b/gi, '1 vez a la semana')
    .replace(/\bUna vez al mes\b/gi, '1 vez al mes')
    .replace(/\bDos semanas\b/gi, '2 semanas')
    .replace(/\bTres semanas\b/gi, '3 semanas')
    .replace(/\bUna vez\b/gi, '1 vez')
    .replace(/\bÚnica vez\b/gi, '1 vez')
    .replace(/\bDos veces\b/gi, '2 veces')
    .replace(/\bTres veces\b/gi, '3 veces')
    .replace(/\bCuatro veces\b/gi, '4 veces');
}

export type CreateManualAppointmentInput = {
  barberId: string;
  serviceId?: string | null;
  customServiceName?: string | null;
  servicePriceArs?: number | null;
  date: string;
  time: string;
  endTime?: string | null;
  name: string;
  phone: string;
  email?: string | null;
  notes?: string | null;
  isRecurring?: boolean;
  frequency?: ManualFrequency;
  durationMinutes?: number | null;
  depositRequired?: boolean;
  clientId?: string | null;
};

export type UpdateManualAppointmentInput = {
  appointmentId: string;
  barberId: string;
  serviceId?: string | null;
  customServiceName?: string | null;
  servicePriceArs?: number | null;
  date: string;
  time: string;
  endTime?: string | null;
  name: string;
  phone: string;
  email?: string | null;
  notes?: string | null;
  durationMinutes?: number | null;
};

type CreateAppointmentInput = {
  barber: Barber;
  serviceName: string;
  date: string;
  time: string;
  name: string;
  phone: string;
  email: string;
  notes?: string;
};

const statusToUi: Record<RealAppointmentStatus, Status> = {
  PENDING: 'Pendiente',
  CONFIRMED: 'Confirmado',
  CANCELLED: 'Cancelado',
  COMPLETED: 'Ejecutado',
  NO_SHOW: 'Inasistencia',
};

export function appointmentErrorMessage(error: unknown) {
  let message = '';
  if (typeof error === 'string') {
    message = error;
  } else if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === 'object' && error !== null) {
    message = (error as any).message || (error as any).error || (error as any).details || '';
  }
  if (!message) {
    return 'No se pudo guardar la reserva. Revisá los datos e intentá nuevamente.';
  }
  if (message.includes('OVERLAP_CONFLICT')) {
    const match = message.match(/OVERLAP_CONFLICT:(\d{2}:\d{2}):(\d{2}:\d{2})/);
    if (match) {
      return `El barbero ya tiene un turno reservado entre las ${match[1]} y las ${match[2]}.`;
    }
    return 'El barbero ya tiene un turno reservado en ese horario.';
  }
  if (message.includes('SLOT_ALREADY_BOOKED')) return 'El barbero ya tiene un turno reservado en ese horario.';
  if (message.includes('CLIENT_NAME_INVALID')) return 'El nombre del cliente debe tener al menos 2 caracteres.';
  if (message.includes('CLIENT_PHONE_INVALID')) return 'El celular del cliente debe tener al menos 6 dígitos.';
  if (message.includes('CLIENT_EMAIL_INVALID') || message.includes('correo electrónico') || message.includes('email')) {
    return 'El correo electrónico del cliente debe tener un formato válido.';
  }
  if (message.includes('BARBER_REQUIRED')) return 'Tenés que seleccionar un barbero.';
  if (message.includes('BARBER_NOT_PUBLICLY_BOOKABLE')) {
    return 'Ese profesional no está disponible para reservas online. Elegí otro para continuar.';
  }
  if (message.includes('DATE_REQUIRED')) return 'Tenés que indicar una fecha.';
  if (message.includes('START_TIME_REQUIRED')) return 'Tenés que seleccionar un horario para el turno.';
  if (message.includes('CUSTOM_SERVICE_NAME_REQUIRED')) return 'El nombre del servicio personalizado es obligatorio.';
  if (message.includes('CUSTOM_SERVICE_PRICE_REQUIRED')) return 'El importe del servicio es obligatorio.';
  if (message.includes('SLOT_UNAVAILABLE')) return 'Ese horario ya no está disponible. Elegí otro para continuar.';
  if (message.includes('BOOKING_DATE_OUT_OF_RANGE')) return 'La fecha seleccionada ya no está disponible.';
  if (message.includes('SUNDAY_CLOSED')) return 'El estudio permanece cerrado los domingos.';
  if (message.includes('BARBER_CANNOT_CANCEL_MANUAL_APPOINTMENT')) return 'No tenés permisos para cancelar turnos manuales.';
  if (message.includes('BARBER_CANNOT_REASSIGN_APPOINTMENT')) return 'No podés reasignar un turno a otro barbero.';
  if (message.includes('MANUAL_APPOINTMENT_NOT_ALLOWED')) return 'No tenés permisos para agendar en la agenda de otro barbero.';
  if (message.includes('RESCHEDULE_ONLY_CONFIRMED_ALLOWED')) return 'Solo se pueden reprogramar turnos en estado Confirmado.';
  if (message.includes('RECURRING_APPOINTMENT_RESCHEDULE_NOT_ALLOWED')) return 'Los turnos fijos no se pueden reprogramar desde aquí.';
  if (message.includes('RESCHEDULE_PAST_SLOT_NOT_ALLOWED')) return 'La nueva fecha y horario deben ser futuros.';
  if (message.includes('RESCHEDULE_SAME_SLOT')) return 'Elegí una fecha u horario distinto al actual.';
  if (message.includes('APPOINTMENT_NOT_ALLOWED') || message.includes('STAFF_REQUIRED')) return 'No tenés permisos para gestionar este turno.';
  if (message.includes('APPOINTMENT_NOT_FOUND')) return 'No encontramos el turno seleccionado.';
  if (message.includes('STATUS_TRANSITION_NOT_ALLOWED')) return 'No se puede cambiar el estado actual de este turno.';
  if (message.includes('STATUS_NOT_ALLOWED')) return 'El estado solicitado no está habilitado para este turno.';
  if (message.includes('AUTH_REQUIRED') || message.includes('SESSION_INVALID')) return 'Tenés que iniciar sesión para realizar esta acción.';
  if (message.includes('reschedule_appointment_by_staff')) {
    return 'La base de datos aún no tiene aplicada la migración de reprogramación de turnos (reschedule_appointment_by_staff).';
  }
  if (message.includes('create_manual_appointment') || message.includes('PGRST202')) {
    return 'La base de datos aún no tiene aplicada la migración de turnos manuales (create_manual_appointment). Aplicá la migración pendiente en Supabase.';
  }
  return message || 'No se pudo guardar la reserva. Revisá los datos e intentá nuevamente.';
}

export const KANI_DEPOSIT_ARS = 5000;
export const KANI_MANUAL_DEPOSIT_ARS = KANI_DEPOSIT_ARS;

export function calculateAppointmentBalance(totalPriceArs: number, depositPaid: boolean) {
  const deposit = depositPaid ? KANI_MANUAL_DEPOSIT_ARS : 0;
  const remaining = Math.max(0, totalPriceArs - deposit);
  return {
    totalPrice: totalPriceArs,
    depositAmount: deposit,
    remainingBalance: remaining,
  };
}

export async function createManualAppointment(input: CreateManualAppointmentInput) {
  if (!input.barberId) {
    throw new Error('El barbero es obligatorio.');
  }
  if (!input.serviceId && !input.customServiceName?.trim()) {
    throw new Error('El servicio es obligatorio.');
  }
  if (!input.date) {
    throw new Error('La fecha es obligatoria.');
  }
  if (!input.time) {
    throw new Error('El horario es obligatorio.');
  }
  const name = input.name?.trim();
  if (!name || name.length < 2) {
    throw new Error('El nombre del cliente es obligatorio y debe tener al menos 2 caracteres.');
  }
  const phone = input.phone?.trim();
  if (!phone || phone.replace(/\D/g, '').length < 6) {
    throw new Error('El celular del cliente es obligatorio y debe ser válido.');
  }

  let email: string | null = null;
  if (input.email !== undefined && input.email !== null) {
    const trimmed = input.email.trim();
    if (trimmed.length > 0) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        throw new Error('El correo electrónico del cliente es obligatorio y debe tener un formato válido.');
      }
      email = trimmed;
    }
  }

  const payload: any = {
    p_barber_id: input.barberId,
    p_service_id: input.serviceId || null,
    p_custom_service_name: input.customServiceName?.trim() || null,
    p_service_price_ars: input.servicePriceArs ?? null,
    p_booking_date: input.date,
    p_start_time: input.time.length === 5 ? `${input.time}:00` : input.time,
    p_end_time: input.endTime ? (input.endTime.length === 5 ? `${input.endTime}:00` : input.endTime) : null,
    p_client_name: name,
    p_client_phone: phone,
    p_client_email: email,
    p_notes: input.notes?.trim() || null,
    p_is_recurring: Boolean(input.isRecurring),
    p_duration_minutes: input.durationMinutes ?? null,
    p_deposit_required: Boolean(input.depositRequired),
  };

  if (input.clientId) {
    payload.p_client_id = input.clientId;
  }

  const { data, error } = await supabase.rpc('create_manual_appointment', payload);
  if (error) throw error;
  const row = data?.[0];
  if (!row) throw new Error('No se pudo crear el turno manual.');

  if (row.appointment_id && phone) {
    try {
      const { data: claimToken } = await (supabase.rpc as any)('staff_create_appointment_notification_event', {
        p_appointment_id: row.appointment_id,
        p_notification_type: 'CONFIRMED',
      });
      if (claimToken) {
        await dispatchAppointmentNotification(row.appointment_id, claimToken, phone);
      }
    } catch (notifError) {
      console.warn('[KANI appointments] No se pudo despachar notificación para turno manual:', notifError);
    }
  }

  return row;
}

export async function updateManualAppointment(input: UpdateManualAppointmentInput) {
  if (!input.appointmentId) {
    throw new Error('El identificador del turno es obligatorio.');
  }
  if (!input.barberId) {
    throw new Error('El barbero es obligatorio.');
  }
  if (!input.serviceId && !input.customServiceName?.trim()) {
    throw new Error('El servicio es obligatorio.');
  }
  if (!input.date) {
    throw new Error('La fecha es obligatoria.');
  }
  if (!input.time) {
    throw new Error('El horario es obligatorio.');
  }
  const name = input.name?.trim();
  if (!name || name.length < 2) {
    throw new Error('El nombre del cliente es obligatorio y debe tener al menos 2 caracteres.');
  }
  const phone = input.phone?.trim();
  if (!phone || phone.replace(/\D/g, '').length < 6) {
    throw new Error('El celular del cliente es obligatorio y debe ser válido.');
  }

  let email: string | null = null;
  if (input.email !== undefined && input.email !== null) {
    const trimmed = input.email.trim();
    if (trimmed.length > 0) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        throw new Error('El correo electrónico del cliente debe tener un formato válido.');
      }
      email = trimmed;
    }
  }

  const { data, error } = await supabase.rpc('update_manual_appointment', {
    p_appointment_id: input.appointmentId,
    p_barber_id: input.barberId,
    p_service_id: input.serviceId || null,
    p_custom_service_name: input.customServiceName?.trim() || null,
    p_service_price_ars: input.servicePriceArs ?? null,
    p_booking_date: input.date,
    p_start_time: input.time.length === 5 ? `${input.time}:00` : input.time,
    p_end_time: input.endTime ? (input.endTime.length === 5 ? `${input.endTime}:00` : input.endTime) : null,
    p_client_name: name,
    p_client_phone: phone,
    p_client_email: email,
    p_notes: input.notes?.trim() || null,
    p_duration_minutes: input.durationMinutes ?? null,
  });
  if (error) throw error;
  const row = data?.[0];
  if (!row) throw new Error('No se pudo actualizar el turno manual.');
  return row;
}

export async function createRealAppointment(input: CreateAppointmentInput) {
  if (!isPublicBookingBarber(input.barber)) {
    throw new Error('BARBER_NOT_PUBLICLY_BOOKABLE: Ese profesional no está disponible para reservas online.');
  }
  let targetServiceName = input.serviceName;
  let { data, error } = await supabase.rpc('request_appointment', {
    p_barber_name: input.barber,
    p_service_name: targetServiceName,
    p_booking_date: input.date,
    p_start_time: input.time,
    p_client_name: input.name,
    p_client_phone: input.phone,
    p_client_email: input.email,
    p_notes: input.notes?.trim() || null,
  });

  // Si falló por discrepancia de nombre ('Corte' vs 'Corte de cabello' o 'Corte y barba' vs 'Corte + barba'), intentar alternativo
  if (
    error &&
    (targetServiceName === 'Corte' ||
      targetServiceName === 'Corte de cabello' ||
      targetServiceName === 'Corte y barba' ||
      targetServiceName === 'Corte + barba')
  ) {
    const alternativeName =
      targetServiceName === 'Corte'
        ? 'Corte de cabello'
        : targetServiceName === 'Corte de cabello'
          ? 'Corte'
          : targetServiceName === 'Corte y barba'
            ? 'Corte + barba'
            : 'Corte y barba';
    const retry = await supabase.rpc('request_appointment', {
      p_barber_name: input.barber,
      p_service_name: alternativeName,
      p_booking_date: input.date,
      p_start_time: input.time,
      p_client_name: input.name,
      p_client_phone: input.phone,
      p_client_email: input.email,
      p_notes: input.notes?.trim() || null,
    });
    if (!retry.error && retry.data) {
      data = retry.data;
      error = null;
    }
  }

  if (error) throw error;
  const row = data?.[0];
  if (!row) throw new Error('La reserva no devolvió un resultado válido.');
  return row;
}

async function recordNotificationDispatchError(appointmentId: string, claimToken: string, errorCode: string) {
  try {
    const { error } = await supabase.rpc('record_appointment_notification_dispatch_error', {
      p_appointment_id: appointmentId,
      p_claim_token: claimToken,
      p_error: errorCode,
    });
    if (error) console.error('[KANI notification] fallback diagnostic failed', error.message);
  } catch (error) {
    console.error('[KANI notification] fallback diagnostic failed', error);
  }
}

async function dispatchAppointmentNotification(appointmentId: string, claimToken: string, clientPhone?: string) {
  try {
    const { sendAppointmentNotification } = await import('@/lib/kani-notifications.functions');
    const result = await sendAppointmentNotification({
      data: { appointmentId, claimToken, clientPhone },
    });
    if (result.status === 'FAILED' || result.status === 'SKIPPED') {
      await recordNotificationDispatchError(
        appointmentId,
        claimToken,
        result.errorCode ??
          (result.status === 'SKIPPED'
            ? 'SERVER_NOTIFICATION_SKIPPED'
            : 'SERVER_NOTIFICATION_FAILED'),
      );
    }
    return result;
  } catch (error) {
    console.error('[KANI notification] dispatch request failed', error);
    await recordNotificationDispatchError(
      appointmentId,
      claimToken,
      'SERVER_FUNCTION_DISPATCH_FAILED',
    );
    return { sent: false, status: 'FAILED' as const };
  }
}

let cachedBarbersMap: { data: Map<string, { id: string; name: string }>; timestamp: number } | null = null;
let cachedServicesMap: { data: Map<string, { id: string; name: string; duration_minutes: number; price_ars: number }>; timestamp: number } | null = null;
let inFlightAppointments: Promise<RealAppointment[]> | null = null;

export function clearAppointmentsReferenceCache() {
  cachedBarbersMap = null;
  cachedServicesMap = null;
  inFlightAppointments = null;
}

const POSTGREST_PAGE_SIZE = 1000;

function chunkIds(ids: string[], size: number): string[][] {
  if (ids.length <= size) return ids.length ? [ids] : [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

async function fetchAllAppointmentsPages(
  buildQuery: () => any,
): Promise<{ data: AppointmentRow[] | null; error: any }> {
  const firstQuery = buildQuery();
  const { data: firstPage, error: firstError } = await firstQuery;
  if (firstError || !firstPage) {
    return { data: firstPage ?? null, error: firstError };
  }
  const rows = [...(firstPage as AppointmentRow[])];
  if (firstPage.length < POSTGREST_PAGE_SIZE) {
    return { data: rows, error: null };
  }
  // Paginate remaining rows if PostgREST hit the 1000-row cap
  let offset = POSTGREST_PAGE_SIZE;
  while (true) {
    const nextQuery = buildQuery();
    if (typeof nextQuery?.range !== 'function') break;
    const { data: nextPage, error: nextError } = await nextQuery.range(offset, offset + POSTGREST_PAGE_SIZE - 1);
    if (nextError || !Array.isArray(nextPage) || nextPage.length === 0) break;
    rows.push(...(nextPage as AppointmentRow[]));
    if (nextPage.length < POSTGREST_PAGE_SIZE) break;
    offset += POSTGREST_PAGE_SIZE;
  }
  return { data: rows, error: null };
}

async function fetchInChunks<T = any>(
  ids: string[],
  chunkSize: number,
  buildChunkQuery: (chunk: string[]) => any,
): Promise<{ data: T[]; error?: any }> {
  if (!ids.length) return { data: [] };
  const chunks = chunkIds(ids, chunkSize);
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const q = buildChunkQuery(chunk);
      const { data, error } = await q;
      if (error) return { data: [] as T[], error };
      const rows = Array.isArray(data) ? [...(data as T[])] : [];
      if (rows.length >= POSTGREST_PAGE_SIZE && typeof buildChunkQuery(chunk)?.range === 'function') {
        let offset = POSTGREST_PAGE_SIZE;
        while (true) {
          const { data: extra, error: extraErr } = await buildChunkQuery(chunk).range(offset, offset + POSTGREST_PAGE_SIZE - 1);
          if (extraErr || !Array.isArray(extra) || extra.length === 0) break;
          rows.push(...(extra as T[]));
          if (extra.length < POSTGREST_PAGE_SIZE) break;
          offset += POSTGREST_PAGE_SIZE;
        }
      }
      return { data: rows, error: null };
    }),
  );
  const firstError = results.find((r) => r.error)?.error;
  return {
    data: results.flatMap((r) => r.data),
    ...(firstError ? { error: firstError } : {}),
  };
}

async function executeReadRealAppointments(options?: { bypassCache?: boolean; barberId?: string }): Promise<RealAppointment[]> {
  let rows: AppointmentRow[] | null = null;
  const buildFullQuery = () => {
    let q = supabase
      .from('appointments')
      .select('*')
      .order('booking_date', { ascending: true })
      .order('start_time', { ascending: true });
    if (options?.barberId) q = q.eq('barber_id', options.barberId);
    return q;
  };
  const { data: fullRows, error: fullError } = await fetchAllAppointmentsPages(buildFullQuery);

  if (!fullError && fullRows) {
    rows = fullRows;
  } else if (fullError && fullError.message && (fullError.message.includes('deposit_amount_ars') || fullError.message.includes('is_manual') || fullError.message.includes('booking_client_name') || fullError.code === '42703')) {
    console.warn('[KANI appointments] Columnas extendidas no detectadas en appointments, ejecutando consulta base:', fullError.message);
    const buildFallbackQuery = () => {
      let q = supabase
        .from('appointments')
        .select('*')
        .order('booking_date', { ascending: true })
        .order('start_time', { ascending: true });
      if (options?.barberId) q = q.eq('barber_id', options.barberId);
      return q;
    };
    const { data: fallbackRows, error: fallbackError } = await fetchAllAppointmentsPages(buildFallbackQuery);

    if (fallbackError) throw fallbackError;
    rows = fallbackRows ?? [];
  } else if (fullError) {
    throw fullError;
  }

  const appointments = (rows ?? []) as AppointmentRow[];
  const appointmentIds = appointments.map(a => a.id);
  const clientIds = [...new Set(appointments.map(row => row.client_id))];
  const barberIds = [...new Set(appointments.map(row => row.barber_id))];
  const serviceIds = [...new Set(appointments.map(row => row.service_id).filter(Boolean))] as string[];

  const [clientsResult, barbersResult, servicesResult, exceptionsResult, ordersResult, attemptsResult, dispatchesResult] = await Promise.all([
    fetchInChunks(clientIds, 150, (chunk) => supabase.from('clients').select('id, name, email, phone').in('id', chunk)),
    cachedBarbersMap ? { data: Array.from(cachedBarbersMap.data.values()) } : (barberIds.length ? supabase.from('barbers').select('id, name').in('id', barberIds) : { data: [] }),
    cachedServicesMap ? { data: Array.from(cachedServicesMap.data.values()) } : (serviceIds.length ? supabase.from('services').select('id, name, duration_minutes, price_ars').in('id', serviceIds) : { data: [] }),
    fetchInChunks(appointmentIds, 150, (chunk) => (supabase as any).from('appointment_no_show_exceptions').select('appointment_id, decision, refund_amount_ars, reason').in('appointment_id', chunk)),
    fetchInChunks(appointmentIds, 150, (chunk) => (supabase as any).from('mercadopago_orders').select('appointment_id, paid_amount_ars').in('appointment_id', chunk).eq('status', 'CONFIRMED')),
    fetchInChunks(appointmentIds, 150, (chunk) =>
      (supabase as any)
        .from('payment_attempts')
        .select('appointment_id, amount_ars, state, provider, provider_status, provider_code, created_at')
        .in('appointment_id', chunk),
    ),
    fetchInChunks(appointmentIds, 100, (chunk) => (supabase as any).from('appointment_notification_dispatches').select('*').in('appointment_id', chunk)),
  ]);

  const clients = clientsResult.data;
  const now = Date.now();
  if (!cachedBarbersMap && barbersResult.data) {
    const map = new Map();
    barbersResult.data.forEach(b => map.set(b.id, b));
    cachedBarbersMap = { data: map, timestamp: now };
  }
  if (!cachedServicesMap && servicesResult.data) {
    const existing = cachedServicesMap?.data ?? new Map();
    servicesResult.data.forEach(s => existing.set(s.id, s));
    cachedServicesMap = { data: existing, timestamp: now };
  }

  const barbers = barbersResult.data;
  const services = servicesResult.data;
  const clientById = new Map((clients ?? []).map(client => [client.id, client]));
  const barberById = new Map((barbers ?? []).map(barber => [barber.id, barber]));
  const serviceById = new Map((services ?? []).map(service => [service.id, service]));
  const exceptionByApt = new Map((((exceptionsResult as any)?.data as any[]) ?? []).map((e: any) => [e.appointment_id, e]));
  const orderByApt = new Map((((ordersResult as any)?.data as any[]) ?? []).map((o: any) => [o.appointment_id, o]));
  const approvedAttemptByApt = new Map<string, any>();
  const latestAttemptByApt = new Map<string, IncompletePaymentAttemptSummary>();
  for (const att of (((attemptsResult as any)?.data as any[]) ?? [])) {
    if (att?.state === 'APPROVED' && !approvedAttemptByApt.has(att.appointment_id)) {
      approvedAttemptByApt.set(att.appointment_id, att);
    }
    const existing = latestAttemptByApt.get(att.appointment_id);
    const existingTs = Date.parse(existing?.createdAt || '') || 0;
    const candidateTs = Date.parse(att?.created_at || '') || 0;
    if (!existing || candidateTs >= existingTs) {
      latestAttemptByApt.set(att.appointment_id, {
        state: String(att?.state ?? ''),
        provider: att?.provider ?? null,
        providerStatus: att?.provider_status ?? null,
        providerCode: att?.provider_code ?? null,
        createdAt: att?.created_at ?? null,
      });
    }
  }

  const pickNewerDispatch = (
    existing: NotificationChannelDispatch | undefined,
    candidate: NotificationChannelDispatch,
  ): NotificationChannelDispatch => {
    if (!existing) return candidate;
    const existingTs = Date.parse(existing.updatedAt || existing.createdAt || existing.requestedAt || '') || 0;
    const candidateTs = Date.parse(candidate.updatedAt || candidate.createdAt || candidate.requestedAt || '') || 0;
    return candidateTs >= existingTs ? candidate : existing;
  };

  const dispatchesMap = new Map<string, AppointmentDispatches>();
  if (dispatchesResult && Array.isArray((dispatchesResult as any).data)) {
    for (const d of (dispatchesResult as any).data) {
      const current = dispatchesMap.get(d.appointment_id) || {};
      const recipientRole: 'CLIENT' | 'BARBER' = d.recipient_role === 'BARBER' ? 'BARBER' : 'CLIENT';
      const record: NotificationChannelDispatch = {
        id: d.id,
        appointmentId: d.appointment_id,
        channel: d.channel,
        recipientRole,
        provider: d.provider,
        recipient: d.recipient,
        providerMessageId: d.provider_message_id,
        status: d.status,
        errorCode: d.error_code,
        errorDescription: d.error_description,
        attempts: d.attempts,
        requestedAt: d.requested_at,
        deliveredAt: d.delivered_at,
        readAt: d.read_at,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      };
      if (d.channel === 'WHATSAPP') {
        if (recipientRole === 'BARBER') {
          current.whatsappBarber = pickNewerDispatch(current.whatsappBarber, record);
        } else {
          current.whatsappClient = pickNewerDispatch(current.whatsappClient, record);
        }
        current.whatsapp = current.whatsappClient ?? current.whatsappBarber;
      }
      if (d.channel === 'EMAIL') {
        if (recipientRole === 'CLIENT' || !current.email) {
          current.email = pickNewerDispatch(current.email, record);
        }
      }
      dispatchesMap.set(d.appointment_id, current);
    }
  }

  return appointments.flatMap(row => {
    const client = clientById.get(row.client_id);
    const barber = barberById.get(row.barber_id);
    const barberName = (barber?.name || 'Barbero') as Barber;
    const service = row.service_id ? serviceById.get(row.service_id) : undefined;
    const customName = (row as any).custom_service_name;
    const customPrice = (row as any).service_price_ars;
    const snapshotName = (row as any).booking_client_name;
    const clientName = snapshotName || client?.name || 'Cliente';

    const exc = exceptionByApt.get(row.id);
    const startM = timeToMinutes(row.start_time.slice(0, 5));
    const endM = timeToMinutes(row.end_time.slice(0, 5));
    const derivedDuration = Math.max(15, endM <= startM ? (endM + 1440) - startM : endM - startM);

    const rawDisplayName = customName
      ? customName
      : (service?.name === 'Corte + barba' || service?.name === 'Corte + Barba')
      ? 'Corte y barba'
      : service?.name || 'Otro';
    const displayName = formatServiceName(rawDisplayName);

    const displayPrice = customPrice ?? service?.price_ars ?? 0;
    const displayDuration = service?.duration_minutes ?? derivedDuration;
    const isManualRow = Boolean((row as any).is_manual);
    const hasApprovedPayment = Boolean(
      orderByApt.get(row.id) || approvedAttemptByApt.get(row.id) || (row as any).deposit_paid
    );
    const cancellationReason = ((row as any).cancellation_reason ?? null) as string | null;
    const isIncompleteCheckout =
      row.status === 'CANCELLED' &&
      !hasApprovedPayment &&
      !isManualRow &&
      (cancellationReason === 'PAYMENT_EXPIRED' || cancellationReason === 'HOLD_ABANDONED');

    return [{
      id: row.id,
      requestNumber: row.request_number,
      service: service ? serviceIdForName(service.name) : 'corte',
      barber: barberName,
      date: row.booking_date,
      time: row.start_time.slice(0, 5),
      endTime: row.end_time.slice(0, 5),
      name: clientName,
      bookingClientName: snapshotName || client?.name || null,
      email: client?.email || '',
      phone: client?.phone || '',
      status: statusToUi[row.status] || 'Confirmado',
      notes: row.notes ?? '',
      statusCode: row.status,
      barberId: row.barber_id,
      serviceId: row.service_id,
      customServiceName: customName || null,
      serviceName: displayName,
      serviceDuration: displayDuration,
      servicePrice: displayPrice,
      clientId: row.client_id,
      createdAt: row.created_at,
      isManual: isManualRow,
      origin: ((row as any).origin ?? 'PUBLIC_WEB') as 'PUBLIC_WEB' | 'MANUAL',
      createdByUserId: (row as any).created_by_user_id ?? null,
      createdByDisplayName: (row as any).created_by_display_name ?? null,
      recurringRuleId: (row as any).recurring_rule_id ?? null,
      depositRequired: (row as any).deposit_required ?? true,
      depositPaid: hasApprovedPayment,
      depositAmountArs: (() => {
        const order = orderByApt.get(row.id);
        const approvedAttempt = approvedAttemptByApt.get(row.id);
        const rawAmount =
          (row as any).deposit_amount_ars ??
          approvedAttempt?.amount_ars ??
          order?.paid_amount_ars ??
          (hasApprovedPayment ? 5000 : undefined);
        return rawAmount != null ? Number(rawAmount) : undefined;
      })(),
      balancePaid: (row as any).balance_paid ?? false,
      noShowDecision: (exc?.decision ?? (row as any).no_show_decision ?? null) as NoShowDecision | null,
      noShowRefundAmountArs: exc?.refund_amount_ars ?? (row as any).no_show_refund_amount_ars ?? 0,
      noShowReason: exc?.reason ?? null,
      dispatches: dispatchesMap.get(row.id),
      benefitCodeId: (row as any).benefit_code_id ?? null,
      benefitCode: (row as any).benefit_code ?? null,
      benefitType: (row as any).benefit_type ?? null,
      benefitOriginalPriceArs: (row as any).benefit_original_price_ars != null ? Number((row as any).benefit_original_price_ars) : null,
      benefitDiscountAmountArs: (row as any).benefit_discount_amount_ars != null ? Number((row as any).benefit_discount_amount_ars) : null,
      benefitFinalPriceArs: (row as any).benefit_final_price_ars != null ? Number((row as any).benefit_final_price_ars) : null,
      benefitOnlineDepositArs: (row as any).benefit_online_deposit_ars != null ? Number((row as any).benefit_online_deposit_ars) : null,
      benefitInPersonBalanceArs: (row as any).benefit_in_person_balance_ars != null ? Number((row as any).benefit_in_person_balance_ars) : null,
      cancellationReason,
      isIncompleteCheckout,
      latestPaymentAttempt: latestAttemptByApt.get(row.id) ?? null,
      rescheduledAt: (row as any).rescheduled_at ?? null,
      previousBookingDate: (row as any).previous_booking_date ?? null,
      previousStartTime: (row as any).previous_start_time
        ? String((row as any).previous_start_time).slice(0, 5)
        : null,
      rescheduleCount: Number((row as any).reschedule_count ?? 0),
    } satisfies RealAppointment];
  });
}

/** V2 staff reads use verified identity and never reuse another session's in-flight read. */
export async function readStaffAppointments(staff: AuthenticatedStaff): Promise<RealAppointment[]> {
  if (staff.profile.role === 'ADMIN' || staff.profile.role === 'MANAGER') {
    return executeReadRealAppointments({ bypassCache: true });
  }
  if (staff.profile.role !== 'BARBER' || !staff.profile.barber_id) {
    throw new Error('No pudimos determinar el barbero asociado a tu usuario.');
  }
  return executeReadRealAppointments({ bypassCache: true, barberId: staff.profile.barber_id });
}

export async function rescheduleRealAppointment(input: {
  appointmentId: string;
  newBookingDate: string;
  newStartTime: string;
}) {
  let token: string | undefined;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    token = sessionData.session?.access_token;
  } catch {
    // Fallback to cookie/header auth
  }

  const { rescheduleAppointmentByStaffServerFn } = await import('@/lib/kani-reschedule.functions');
  const result = await rescheduleAppointmentByStaffServerFn({
    data: {
      appointmentId: input.appointmentId,
      newBookingDate: input.newBookingDate,
      newStartTime: input.newStartTime,
      token,
    },
  });

  if (!result.ok) {
    const detailedMessage =
      result.code === 'RESCHEDULE_FAILED' && result.error && result.error !== 'RESCHEDULE_FAILED'
        ? result.error
        : result.code || result.error || 'RESCHEDULE_FAILED';
    const err = new Error(detailedMessage) as Error & {
      code?: string;
      status?: number;
    };
    err.code = result.code;
    err.status = result.status;
    throw err;
  }

  return result;
}

export async function updateRealAppointmentStatus(id: string, status: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW') {
  const { data, error } = await supabase.rpc('update_appointment_status', {
    p_appointment_id: id,
    p_status: status,
  });
  if (error) throw error;
  const row = data?.[0];
  if (row?.notification_claim_token) {
    try {
      await dispatchAppointmentNotification(id, row.notification_claim_token);
    } catch (notifyErr) {
      console.warn('[KANI appointments] Error no fatal al despachar notificación tras cambio de estado:', notifyErr);
    }
  }
  return row?.appointment_status;
}

export async function completeRealAppointment(id: string, balancePaid = true) {
  const { data, error } = await supabase.rpc('complete_appointment', {
    p_appointment_id: id,
    p_balance_paid: balancePaid,
  });
  if (error) throw error;
  return data?.[0];
}

export async function recordNoShowException(input: {
  appointmentId: string;
  decision: NoShowDecision;
  reason: string;
  refundAmountArs?: number;
}) {
  const { data, error } = await supabase.rpc('record_appointment_no_show_exception', {
    p_appointment_id: input.appointmentId,
    p_decision: input.decision,
    p_reason: input.reason.trim(),
    p_refund_amount_ars: input.refundAmountArs ?? null,
  });
  if (error) throw error;
  return data?.[0];
}

export async function retryRealAppointmentNotification(id: string) {
  const { data: claimToken, error } = await supabase.rpc('retry_appointment_notification', {
    p_appointment_id: id,
  });
  if (error) throw error;
  if (!claimToken) return 'ALREADY_SENT' as const;
  return (await dispatchAppointmentNotification(id, claimToken)).status;
}

function serviceIdForName(name: string): ServiceId {
  const normalized = (name || '').trim().toLowerCase();
  if (normalized === 'corte + barba' || normalized === 'corte y barba') return 'corte-barba';
  if (normalized === 'barba') return 'barba';
  return 'corte';
}

export async function readRealAppointments(options?: { bypassCache?: boolean }): Promise<RealAppointment[]> {
  if (!options?.bypassCache && inFlightAppointments) {
    return inFlightAppointments;
  }

  const promise = (async () => {
    try {
      return await executeReadRealAppointments(options);
    } finally {
      inFlightAppointments = null;
    }
  })();

  inFlightAppointments = promise;
  return promise;
}
