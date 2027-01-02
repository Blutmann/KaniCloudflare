import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Clock3, Coffee, CalendarDays, UserRound, Users, ChevronLeft, ChevronRight, ChevronDown, ArrowLeft, CircleAlert, MapPin, Instagram, Tag, Loader2, X } from 'lucide-react';
import { validateBenefitCodeQuoteFn } from '@/lib/kani-benefit-codes.functions';
import { normalizeBenefitCode, type BenefitQuote } from '@/lib/kani-benefit-codes';
import { readConfirmationSoundEnabled, unlockConfirmationAudio } from '@/components/kani/experimental/liquid-glass-feedback';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { services, barbers, publicBarbers, isPublicBookingBarber, serviceFor, money, bookingEndDateFor, parseDate, isoDate, dateLabel, isBookingDate, getEffectiveServicePrice, barberInstagramHandles, type ServiceId, type Barber, type Appointment } from '@/lib/kani-model';
import { availabilityStartTimesForServiceDate, eligibleBarbersForAvailabilityStart, readConfiguredServices, readPublicBookingBarbers, readPublicAvailabilityStarts, slotCanStillBeBooked, type ConfiguredService, type PublicAvailabilityStart } from '@/lib/kani-availability';
import { businessDateToday } from '@/lib/kani-mobile-appointments';
import { appointmentErrorMessage, createRealAppointment } from '@/lib/kani-appointments';
import { getDynamicDownPayment } from '@/lib/kani-down-payment';
import { KANI_PUBLIC_WHATSAPP_URL } from '@/lib/kani-constants';
import { createBookingOrderFn } from '@/lib/kani-mercadopago.functions';
import { formatUserErrorWithCode } from '@/lib/kani-payway';
import { normalizePhone, type PhoneCountry } from '@/lib/kani-phone';
import { attachMobileProgressiveFieldScroll } from '@/lib/kani-mobile-field-scroll';
import {
  clearBookingDraft,
  hasSignificantRecoveryProgress,
  isValidBookingEmail,
  isValidBookingName,
  readValidBookingDraft,
  saveBookingDraft,
  type BookingDraftV1,
} from '@/lib/kani-booking-draft';
import { BookingRecoveryModal, type BookingRecoveryModalMode } from '@/components/kani/booking-recovery-modal';
const PhoneInput = lazy(() => import('@/components/kani/phone-input').then(m => ({ default: m.PhoneInput })));
import { useKani } from '@/components/kani/store';
import { BookingStepHeading } from '@/components/kani/booking-step-heading';
import { BookingTimeSelection } from '@/components/kani/booking-time-selection';
import { BookingSlotUnavailableRecovery, type SlotUnavailableRecoveryState } from '@/components/kani/booking-slot-recovery';
import type { LiquidGlassMotionAdapter, StepDirection } from '@/components/kani/experimental/liquid-glass-motion.types';
import {
  buildSlotItemsForDate,
  findClosestAlternativeTimes,
  isAvailabilityConflictError,
  normalizeSlotTime,
} from '@/lib/kani-booking-slots';
const steps = ['Servicio', 'Barbero', 'Fecha', 'Horario', 'Datos', 'Resumen'];
const serviceIconById: Record<ServiceId, { light: string; dark: string }> = {
  corte: { light: '/service-corte-light.png', dark: '/service-corte-dark-strokes.png' },
  'corte-barba': { light: '/service-corte-barba-light.png', dark: '/service-corte-barba-dark-strokes.png' },
  barba: { light: '/service-barba-light.png', dark: '/service-barba-dark-strokes.png' },
};
type ContactField = 'name' | 'phone' | 'email' | 'notes';
type ContactValues = { name: string; email: string; phone: string; notes: string };
export type BookingPaymentDraft = {
  barber: Barber; serviceName: string; date: string; time: string;
  name: string; email: string; phone: string; notes: string;
  benefitCode?: string;
  benefitQuote?: BenefitQuote;
  invalidBenefitNotice?: string;
  rejectedBenefitCode?: string;
};
const BENEFIT_AUTO_DEBOUNCE_MS = 600;
const BENEFIT_CLIENT_CACHE_TTL_MS = 20_000;
const BENEFIT_AUTO_WINDOW_MS = 30_000;
const BENEFIT_AUTO_MAX_CALLS = 10;
const INVALID_BENEFIT_PAYWAY_NOTICE = 'Descuento no aplicado.';

function isAutoValidatableBenefitCode(rawCode: string): boolean {
  const normalized = normalizeBenefitCode(rawCode);
  if (!normalized || normalized.length < 5 || normalized.length > 32) return false;
  if (!/^[A-Z0-9-]+$/.test(normalized)) return false;
  if (normalized.startsWith('-') || normalized.endsWith('-') || normalized.includes('--')) return false;
  if (/^KANI-?$/i.test(normalized)) return false;
  return normalized.replace(/-/g, '').length >= 5;
}
type FieldStatus = 'idle' | 'valid' | 'invalid';

function fieldStatus(field: ContactField, values: ContactValues, country: PhoneCountry, touched: boolean): FieldStatus {
  if (!touched) return 'idle';
  if (field === 'notes') return values.notes.trim() ? 'valid' : 'idle';
  if (field === 'name') return isValidBookingName(values.name) ? 'valid' : 'invalid';
  if (field === 'email') return isValidBookingEmail(values.email) ? 'valid' : 'invalid';
  return normalizePhone(values.phone, country) ? 'valid' : 'invalid';
}

export function mapBenefitErrorMessage(rawError: unknown): string {
  const msg = rawError instanceof Error ? rawError.message : String(rawError || '');
  const lower = msg.toLowerCase();

  // Fallo de conexión / red
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('connection') ||
    lower.includes('timeout') ||
    lower.includes('load failed') ||
    lower.includes('offline') ||
    lower.includes('aborterror')
  ) {
    return 'No pudimos validar el código. Intentá nuevamente.';
  }

  // Consumido
  if (
    lower.includes('consum') ||
    lower.includes('ya fue utilizado') ||
    lower.includes('already used')
  ) {
    return 'Este código ya fue utilizado.';
  }

  // Fuera de la ventana de fecha de turno permitida por el código
  if (
    msg.includes('BENEFIT_CODE_OUT_OF_BOOKING_WINDOW') ||
    lower.includes('solo aplica a turnos hasta')
  ) {
    const stripped = msg.replace(/^BENEFIT_CODE_OUT_OF_BOOKING_WINDOW:\s*/i, '').trim();
    if (stripped && stripped.toLowerCase().includes('solo aplica a turnos')) {
      return stripped;
    }
    return 'Este código no aplica para la fecha de turno seleccionada. Elegí una fecha dentro de esa vigencia o continuá sin descuento.';
  }

  // Vencido o fuera de vigencia
  if (lower.includes('vencid') || lower.includes('expir')) {
    return 'Este código se encuentra vencido.';
  }
  if (lower.includes('aún no se encuentra vigente') || lower.includes('vigente')) {
    return 'Este código aún no se encuentra vigente.';
  }

  // Desactivado o eliminado
  if (
    lower.includes('desactiv') ||
    lower.includes('ya no está disponible') ||
    lower.includes('disabled')
  ) {
    return 'Este código ya no está disponible.';
  }

  // Bloqueo temporal / en uso
  if (
    lower.includes('en uso') ||
    lower.includes('locked') ||
    lower.includes('bloque')
  ) {
    return 'Este código está en uso. Intentá nuevamente más tarde.';
  }

  // Límite de frecuencia
  if (lower.includes('demasiados intentos') || lower.includes('rate_limit')) {
    return 'Demasiados intentos en poco tiempo. Esperá unos segundos e intentá nuevamente.';
  }

  // Inválido o inexistente
  return 'Código inválido. Revisalo e intentá nuevamente.';
}

export function getBenefitErrorCode(rawError: unknown): string {
  const msg = rawError instanceof Error ? rawError.message : String(rawError || '');
  const lower = msg.toLowerCase();
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('connection') ||
    lower.includes('timeout') ||
    lower.includes('load failed') ||
    lower.includes('offline') ||
    lower.includes('aborterror')
  ) {
    return 'KN-BEN-NET';
  }
  if (lower.includes('consum') || lower.includes('ya fue utilizado') || lower.includes('already used')) {
    return 'KN-BEN-USED';
  }
  if (lower.includes('vencid') || lower.includes('expir') || lower.includes('vigente')) {
    return 'KN-BEN-EXP';
  }
  if (lower.includes('desactiv') || lower.includes('ya no está disponible') || lower.includes('disabled')) {
    return 'KN-BEN-OFF';
  }
  if (lower.includes('en uso') || lower.includes('locked') || lower.includes('bloque')) {
    return 'KN-BEN-LOCK';
  }
  if (lower.includes('demasiados intentos') || lower.includes('rate_limit')) {
    return 'KN-BEN-RATE';
  }
  return 'KN-BEN-INV';
}

function fieldMessage(field: ContactField) {
  if (field === 'name') return 'Escribí tu nombre y apellido (mínimo 3 caracteres).';
  if (field === 'phone') return 'Ingresá un celular válido para el país seleccionado.';
  if (field === 'email') return 'Ingresá un email válido, por ejemplo nombre@email.com.';
  return '';
}

function formatShortBookingDate(iso: string): string {
  if (!iso) return '';
  const d = parseDate(iso);
  const weekday = d.toLocaleDateString('es-AR', { weekday: 'long' });
  const capitalizedWeekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${capitalizedWeekday} ${day}/${month}`;
}

export function formatV4BookingDate(iso: string, full = false): string {
  if (!iso) return '';
  const d = parseDate(iso);
  const weekday = d.toLocaleDateString('es-AR', { weekday: 'long' });
  const month = d.toLocaleDateString('es-AR', { month: full ? 'long' : 'short' }).replace(/\.$/, '');
  const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
  const formatted = full
    ? `${capitalize(weekday)} ${d.getDate()} de ${capitalize(month)}`
    : `${capitalize(weekday)} ${d.getDate()} ${capitalize(month)}.`;
  return formatted.replace(/\bDe\b/g, 'de');
}

function ExperimentalLayout({ enabled, className, children }: { enabled: boolean; className?: string; children: ReactNode }) {
  return enabled ? <div className={className}>{children}</div> : <>{children}</>;
}

export function Booking({
  combinedDateTime = false,
  variant: propVariant,
  experimentalMotion,
  onPaymentRequest,
  paymentActionLabel,
  paymentNotice,
  isPaymentChecking = false,
  hasActivePaymentAttempt = false,
  suppressDraftRecovery = false,
  initialStep,
  initialService,
  initialBarber,
  initialDate,
  initialTime,
  initialContact,
  externalBenefitSync,
  externalSlotConflictSync,
}: {
  combinedDateTime?: boolean;
  variant?: 'v1' | 'v2' | 'v3' | 'v5';
  experimentalMotion?: LiquidGlassMotionAdapter;
  soundPreferenceControl?: ReactNode;
  onPaymentRequest?: (draft: BookingPaymentDraft) => Promise<void>;
  paymentActionLabel?: string;
  paymentNotice?: ReactNode;
  isPaymentChecking?: boolean;
  hasActivePaymentAttempt?: boolean;
  suppressDraftRecovery?: boolean;
  initialStep?: number;
  initialService?: ServiceId;
  initialBarber?: Barber;
  initialDate?: string;
  initialTime?: string;
  initialContact?: { name: string; email: string; phone: string; notes: string };
  externalBenefitSync?: { version: number; code: string; quote: BenefitQuote | null } | null;
  externalSlotConflictSync?: {
    version: number;
    requestedDate: string;
    requestedTime: string;
    requestedBarber: Barber;
  } | null;
} = {}) {
  const isV5 = propVariant === 'v5';
  const isV3 = propVariant === 'v3';
  const isFiveSteps = isV3 || isV5;
  const isLiquidBooking = Boolean(experimentalMotion);
  const isV2 = propVariant === 'v2' || (!propVariant && combinedDateTime);
  const isV1 = !isV2 && !isV3 && !isV5;

  // Keep V1's internal stages and all booking operations; V2 groups presentation to 4 steps; V3 & V5 separate date and time to 5 steps.
  const stageOrder = isFiveSteps ? [0, 1, 2, 3, 4] : isV2 ? [0, 1, 2, 4] : [0, 1, 2, 3, 4, 5];
  const visibleSteps = isFiveSteps
    ? ['Servicio', 'Barbero', 'Fecha', 'Horario', 'Datos']
    : isV2
    ? ['Servicio', 'Barbero', 'Fecha y horario', 'Datos']
    : steps;
  const { mobileMenuOpen, setMobileMenuOpen } = useKani();
  const [step, setStep] = useState(() => initialStep ?? 0);
  const [transitionFromStep, setTransitionFromStep] = useState(() => initialStep ?? 0);
  const [stepDirection, setStepDirection] = useState<StepDirection>(1);
  const [service, setService] = useState<ServiceId | null>(() => initialService ?? null);
  const [barber, setBarber] = useState<Barber | null>(() => initialBarber ?? null);
  const [barberDeferred, setBarberDeferred] = useState(false);
  const [date, setDate] = useState(() => initialDate ?? '');
  const [time, setTime] = useState(() => initialTime ?? '');
  const [dateSelection, setDateSelection] = useState(0);
  const [businessToday, setBusinessToday] = useState(() => businessDateToday());
  const [month, setMonth] = useState(() => parseDate(initialDate ? initialDate : businessDateToday()));
  const [contact, setContact] = useState(() => initialContact ?? { name: '', email: '', phone: '', notes: '' });
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [touched, setTouched] = useState<Record<ContactField, boolean>>({ name: false, phone: false, email: false, notes: false });
  const [phoneCountry, setPhoneCountry] = useState<PhoneCountry>('AR');
  const [benefitCodeInput, setBenefitCodeInput] = useState('');
  const [appliedBenefit, setAppliedBenefit] = useState<BenefitQuote | null>(null);
  const [benefitValidationLoading, setBenefitValidationLoading] = useState(false);
  const [benefitErrorMessage, setBenefitErrorMessage] = useState<string | null>(null);
  const [bypassedInvalidCode, setBypassedInvalidCode] = useState<string | null>(null);
  const [successAlertVisible, setSuccessAlertVisible] = useState(false);
  const successTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const benefitValidationSeqRef = useRef(0);
  const lastExternalBenefitVersionRef = useRef(0);
  const lastExternalSlotConflictVersionRef = useRef(0);

  useEffect(() => {
    if (!externalBenefitSync || externalBenefitSync.version === lastExternalBenefitVersionRef.current) return;
    lastExternalBenefitVersionRef.current = externalBenefitSync.version;
    if (externalBenefitSync.quote && externalBenefitSync.quote.valid) {
      setBenefitCodeInput(externalBenefitSync.quote.code);
      setAppliedBenefit(externalBenefitSync.quote);
      setBenefitErrorMessage(null);
      setBypassedInvalidCode(null);
    } else {
      setBenefitCodeInput(externalBenefitSync.code);
      setAppliedBenefit(null);
    }
  }, [externalBenefitSync]);
  const benefitDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const benefitQuoteCacheRef = useRef<
    Map<string, { valid: boolean; quote: BenefitQuote | null; errorMessage: string | null; at: number }>
  >(new Map());
  const benefitAutoTimestampsRef = useRef<number[]>([]);
  const benefitValidationPromiseRef = useRef<{
    key: string;
    promise: Promise<{ valid: boolean; quote: BenefitQuote | null; errorMessage: string | null }>;
  } | null>(null);
  const normalizedBenefitInput = normalizeBenefitCode(benefitCodeInput);
  const hasBypassedInvalidCode = Boolean(
    isLiquidBooking &&
      normalizedBenefitInput &&
      bypassedInvalidCode &&
      bypassedInvalidCode === normalizedBenefitInput,
  );
  const hasUnappliedBenefitCode = Boolean(
    normalizedBenefitInput &&
      (!appliedBenefit || normalizedBenefitInput !== appliedBenefit.code.toUpperCase()),
  );

  const [pendingAppointment, setPendingAppointment] = useState<{ id: string; requestNumber: number; expiresAt: number } | null>(null);
  const [returnStatus, setReturnStatus] = useState<'IDLE' | 'LOADING' | 'CONFIRMED' | 'PENDING' | 'CANCELLED'>('IDLE');
  const [returnedAppointment, setReturnedAppointment] = useState<{
    appointment_id: string;
    appointment_status: string;
    booking_date: string;
    start_time: string;
    end_time: string;
    barber_name: string;
    service_name: string;
    service_price_ars: number;
    down_payment_ars: number;
    client_name: string;
    client_email: string;
    client_phone: string;
  } | null>(null);
  const [result, setResult] = useState<Appointment | null>(null);
  const [paymentInitPoint, setPaymentInitPoint] = useState<string | null>(null);
  const [creatingPaymentOrder, setCreatingPaymentOrder] = useState(false);
  const [paymentOrderError, setPaymentOrderError] = useState<string | null>(null);
  const [dynamicDownPayment, setDynamicDownPayment] = useState(5000);
  const [error, setError] = useState('');
  const [publicSlots, setPublicSlots] = useState<PublicAvailabilityStart[]>([]);
  const [todayBarberSlots, setTodayBarberSlots] = useState<PublicAvailabilityStart[] | null>(null);
  const [todayBarberSlotsLoading, setTodayBarberSlotsLoading] = useState(false);
  const lastTodayBarberKeyRef = useRef<string | null>(null);
  const [stepHint, setStepHint] = useState('');
  const stepHintTimerRef = useRef<number | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityRefreshing, setAvailabilityRefreshing] = useState(false);
  const [availabilityError, setAvailabilityError] = useState('');
  const [publicBarbersState, setPublicBarbers] = useState<Barber[]>(() => [...publicBarbers]);
  const [barbersLoading, setBarbersLoading] = useState(false);
  const [barbersError, setBarbersError] = useState('');
  const [slotConflict, setSlotConflict] = useState<SlotUnavailableRecoveryState | null>(null);
  const [conflictedSlotMap, setConflictedSlotMap] = useState<Record<string, string[]>>({});
  const [configuredServices, setConfiguredServices] = useState<ConfiguredService[]>(() => services.map(service => ({ ...service })));
  const [submitting, setSubmitting] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    if (step >= 2) void import('@/components/kani/phone-input');
  }, [step]);
  const formRef = useRef<HTMLFormElement>(null);
  const ctaRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const prevStepRef = useRef(step);
  const timeSectionRef = useRef<HTMLDivElement>(null);
  const barberSectionRef = useRef<HTMLDivElement>(null);
  const revealTimesRef = useRef(false);
  const scrollAfterTimeSelectRef = useRef(false);
  const availabilityRequestSeqRef = useRef(0);
  const deferredVerifySeqRef = useRef(0);
  const lastLoadedAvailabilityKeyRef = useRef<string | null>(null);
  const inFlightAvailabilityRef = useRef<{ key: string; promise: Promise<PublicAvailabilityStart[]> } | null>(null);
  const [recoveryModalMode, setRecoveryModalMode] = useState<BookingRecoveryModalMode>('closed');
  const [recoveryDraft, setRecoveryDraft] = useState<BookingDraftV1 | null>(null);
  const [recoveryErrorMessage, setRecoveryErrorMessage] = useState('');
  const [recoveryDismissedThisVisit, setRecoveryDismissedThisVisit] = useState(false);
  const [recoveryBenefitNotice, setRecoveryBenefitNotice] = useState('');
  const [recoveryBarberNotice, setRecoveryBarberNotice] = useState('');
  const lastMeaningfulActivityAtRef = useRef<number | null>(null);
  const draftSaveTimerRef = useRef<number | null>(null);
  const recoveryCheckDoneRef = useRef(false);
  const visibleStep = isV2 && step > 2 ? step - 1 : step;

  const markMeaningfulActivity = useCallback(() => {
    lastMeaningfulActivityAtRef.current = Date.now();
    if (recoveryDismissedThisVisit) {
      setRecoveryDismissedThisVisit(false);
      setRecoveryDraft(null);
    }
    setRecoveryBenefitNotice('');
    setRecoveryBarberNotice('');
  }, [recoveryDismissedThisVisit]);

  useEffect(() => {
    if (recoveryCheckDoneRef.current) return;
    if (
      suppressDraftRecovery ||
      hasActivePaymentAttempt ||
      initialStep !== undefined ||
      initialService !== undefined ||
      initialBarber !== undefined ||
      initialDate !== undefined ||
      initialTime !== undefined
    ) {
      recoveryCheckDoneRef.current = true;
      return;
    }
    if (typeof window !== 'undefined') {
      try {
        if (
          window.sessionStorage.getItem('kani:payway:active-attempt') ||
          window.sessionStorage.getItem('kani:payway:confirmed-booking')
        ) {
          recoveryCheckDoneRef.current = true;
          return;
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
    recoveryCheckDoneRef.current = true;
    const stored = readValidBookingDraft();
    if (stored && hasSignificantRecoveryProgress(stored)) {
      setRecoveryDraft(stored);
      setRecoveryModalMode('prompt');
    }
  }, [hasActivePaymentAttempt, initialBarber, initialDate, initialService, initialStep, initialTime, suppressDraftRecovery]);

  useEffect(() => {
    if (returnStatus === 'CONFIRMED') {
      lastMeaningfulActivityAtRef.current = null;
      if (draftSaveTimerRef.current !== null) {
        window.clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
      clearBookingDraft();
    }
  }, [returnStatus]);

  useEffect(() => {
    if (
      lastMeaningfulActivityAtRef.current === null ||
      suppressDraftRecovery ||
      hasActivePaymentAttempt ||
      returnStatus === 'CONFIRMED'
    ) {
      return;
    }
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
    }
    const activityAt = lastMeaningfulActivityAtRef.current;
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      saveBookingDraft({
        service,
        barber: barberDeferred ? null : barber,
        barberDeferred,
        date,
        time,
        name: contact.name,
        phone: contact.phone,
        phoneCountry,
        email: contact.email,
        benefitCode: appliedBenefit?.code ?? null,
        lastMeaningfulActivityAt: activityAt,
      });
    }, 250);

    return () => {
      if (draftSaveTimerRef.current !== null) {
        window.clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
    };
  }, [
    appliedBenefit?.code,
    barber,
    barberDeferred,
    contact.email,
    contact.name,
    contact.phone,
    date,
    hasActivePaymentAttempt,
    phoneCountry,
    returnStatus,
    service,
    suppressDraftRecovery,
    time,
  ]);

  useEffect(() => {
    if (!isV2 || step !== 2 || !revealTimesRef.current || barberDeferred) return;
    revealTimesRef.current = false;
    const container = scrollContainerRef.current;
    const section = timeSectionRef.current;
    if (!container || !section || window.matchMedia('(min-width: 1024px)').matches) return;
    const viewport = container.getBoundingClientRect();
    const heading = section.getBoundingClientRect();
    // Reveal the heading and first row, retaining some calendar context. Never move focus.
    if (heading.top + 112 > viewport.bottom) {
      container.scrollTo({
        top: container.scrollTop + heading.top - viewport.top - Math.min(120, viewport.height / 3),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
  }, [isV2, date, dateSelection, step, barberDeferred]);

  useEffect(() => {
    if (!scrollAfterTimeSelectRef.current) return;
    scrollAfterTimeSelectRef.current = false;

    if (!isV2 || step !== 2 || !barberDeferred || !time) return;
    if (typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    requestAnimationFrame(() => {
      const section = barberSectionRef.current;
      if (!section) return;

      const viewport = container.getBoundingClientRect();
      const bRect = section.getBoundingClientRect();
      const bottomTarget = viewport.bottom - 16;
      const neededDelta = bRect.bottom - bottomTarget;

      if (neededDelta > 0) {
        const selectedSlot = container.querySelector('.booking-time-slot.selected');
        let allowedDelta = neededDelta;
        if (selectedSlot) {
          const sRect = selectedSlot.getBoundingClientRect();
          const maxAllowedDelta = sRect.top - (viewport.top + 16);
          if (maxAllowedDelta > 0) {
            allowedDelta = Math.min(neededDelta, maxAllowedDelta);
          }
        }
        const maxScroll = container.scrollHeight - container.clientHeight;
        const targetScroll = Math.min(maxScroll, Math.max(0, container.scrollTop + allowedDelta));

        if (targetScroll > container.scrollTop) {
          container.scrollTo({
            top: targetScroll,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          });
        }
      }
    });
  }, [isV2, step, barberDeferred, time]);

  useEffect(() => {
    document.documentElement.classList.add('booking-flow-active');
    document.body.classList.add('booking-flow-active');
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    return () => {
      document.documentElement.classList.remove('booking-flow-active');
      document.body.classList.remove('booking-flow-active');
    };
  }, []);

  useEffect(() => {
    if (prevStepRef.current !== step) {
      prevStepRef.current = step;
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    }
  }, [step]);

  const [progressStart, setProgressStart] = useState(0);
  const [progressWidth, setProgressWidth] = useState(0);
  useLayoutEffect(() => {
    const cta = ctaRef.current;
    if (!cta) return;
    const updateHeight = () => document.documentElement.style.setProperty('--booking-cta-height', `${cta.getBoundingClientRect().height}px`);
    updateHeight();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeight) : null;
    observer?.observe(cta);
    window.addEventListener('resize', updateHeight);
    return () => { observer?.disconnect(); window.removeEventListener('resize', updateHeight); document.documentElement.style.removeProperty('--booking-cta-height'); };
  }, [mobileMenuOpen, step]);
  useLayoutEffect(() => {
    const progress = progressRef.current;
    if (!progress) return;
    const updateProgress = () => {
      const buttons = Array.from(progress.querySelectorAll<HTMLButtonElement>(':scope > button'));
      const active = buttons[visibleStep];
      if (!active) return;
      const progressRect = progress.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const next = buttons[visibleStep + 1];
      const start = 0;
      const endpoint = next
        ? (activeRect.right + next.getBoundingClientRect().left) / 2 - progressRect.left
        : progressRect.width;
      setProgressStart(Math.max(0, Math.min(progressRect.width, start)));
      setProgressWidth(Math.max(0, Math.min(progressRect.width - start, endpoint - start)));
    };
    updateProgress();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateProgress) : null;
    observer?.observe(progress);
    window.addEventListener('resize', updateProgress);
    return () => { observer?.disconnect(); window.removeEventListener('resize', updateProgress); };
  }, [step, visibleStep]);

  useEffect(() => {
    let cancelled = false;
    void readPublicBookingBarbers().then(rows => {
      if (!cancelled) {
        const nextNames = rows.map(row => row.name);
        setPublicBarbers(prev => (
          prev.length === nextNames.length && prev.every((name, idx) => name === nextNames[idx])
            ? prev
            : nextNames
        ));
      }
    }).catch(() => {
      if (!cancelled) {
        setPublicBarbers([]);
        setBarbersError(formatUserErrorWithCode('No pudimos consultar los profesionales. Actualizá la página para reintentar.', 'KN-BARB-LOAD'));
      }
    }).finally(() => { if (!cancelled) setBarbersLoading(false); });
    void readConfiguredServices().then(next => {
      if (!cancelled && next.length) setConfiguredServices(next);
    }).catch(() => {
      // Conservamos la configuración inicial mientras la consulta remota se recupera.
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = businessDateToday();
      setBusinessToday(current => current === next ? current : next);
      setClock(new Date());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const selected = service ? configuredServices.find(item => item.id === service) ?? serviceFor(service) : null;

  useEffect(() => {
    let cancelled = false;
    void getDynamicDownPayment(barber).then(amount => {
      if (!cancelled && typeof amount === 'number' && amount > 0) {
        setDynamicDownPayment(Math.min(5000, amount));
      }
    });
    return () => { cancelled = true; };
  }, [barber]);

  useEffect(() => {
    if (onPaymentRequest || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const appointmentId = params.get('appointment_id') || params.get('external_reference');
    if (appointmentId && /^[0-9a-f-]{36}$/i.test(appointmentId)) {
      setReturnStatus('LOADING');
      import('@/integrations/supabase/client').then(({ supabase }) => {
        supabase.rpc('get_appointment_payment_details', { p_appointment_id: appointmentId }).then(({ data, error }) => {
          if (!error && data && data.length > 0) {
            const apt = data[0];
            setReturnedAppointment(apt);
            if (apt.appointment_status === 'CONFIRMED') {
              setReturnStatus('CONFIRMED');
            } else if (apt.appointment_status === 'PENDING') {
              setReturnStatus('PENDING');
            } else {
              setReturnStatus('CANCELLED');
            }
          } else {
            setReturnStatus('IDLE');
          }
        }).catch(() => setReturnStatus('IDLE'));
      });
    }
  }, []);

  useEffect(() => {
    if (step !== 4) return;
    const formEl = formRef.current;
    if (!formEl) return;
    const handle = attachMobileProgressiveFieldScroll(formEl);
    return () => handle.destroy();
  }, [step]);

  const normalDepositArs = 5000;
  const effectiveServicePrice = selected ? getEffectiveServicePrice(selected.id, barber) : 0;
  const depositArs = appliedBenefit ? appliedBenefit.onlineDepositArs : normalDepositArs;
  const remainingPaymentArs = appliedBenefit
    ? appliedBenefit.inPersonBalanceArs
    : (selected ? Math.max(0, effectiveServicePrice - depositArs) : 0);
  const todayValue = businessToday;
  const bookingEndValue = bookingEndDateFor(todayValue);
  const availabilityBarber = barberDeferred ? null : barber;
  const availabilityStartsByDate = useMemo(() => {
    const grouped = new Map<string, PublicAvailabilityStart[]>();
    for (const start of publicSlots) {
      const current = grouped.get(start.slot_date);
      if (current) current.push(start);
      else grouped.set(start.slot_date, [start]);
    }
    return grouped;
  }, [publicSlots]);
  const serviceName = selected?.name ?? (service ? serviceFor(service).name : '');
  const availabilityTimesForDate = useCallback(
    (targetDate: string, targetBarber = availabilityBarber) =>
      service && targetDate
        ? availabilityStartTimesForServiceDate(availabilityStartsByDate.get(targetDate) ?? [], targetDate, serviceName, clock, targetBarber)
        : [],
    [availabilityBarber, availabilityStartsByDate, clock, service, serviceName]
  );
  const visibleSlots = useMemo(() => {
    if (!service || !date || !availabilityBarber && !barberDeferred) return [];
    const availableTimes = availabilityStartTimesForServiceDate(
      availabilityStartsByDate.get(date) ?? [],
      date,
      serviceName,
      clock,
      availabilityBarber,
    );
    const conflictKey = `${date}|${barber ?? (barberDeferred ? 'ANY' : availabilityBarber ?? 'ANY')}`;
    const conflictedTimes = (conflictedSlotMap[conflictKey] ?? []).filter(slotTime =>
      slotCanStillBeBooked(date, slotTime, clock),
    );
    return buildSlotItemsForDate(availableTimes, conflictedTimes);
  }, [availabilityBarber, availabilityStartsByDate, barber, barberDeferred, clock, conflictedSlotMap, date, service, serviceName]);
  const slots = visibleSlots.filter(slot => slot.status === 'AVAILABLE').map(slot => slot.time);
  const availableDates = useMemo(() => {
    if (!service || !availabilityBarber && !barberDeferred) return [];
    return [...availabilityStartsByDate.keys()]
      .filter(slotDate => availabilityStartTimesForServiceDate(availabilityStartsByDate.get(slotDate) ?? [], slotDate, serviceName, clock, availabilityBarber).length > 0)
      .sort();
  }, [availabilityBarber, availabilityStartsByDate, barberDeferred, clock, service, serviceName]);
  const availableDatesSet = useMemo(() => new Set(availableDates), [availableDates]);

  const validateBenefitCodeNow = useCallback(
    async (
      rawCode: string,
      options?: { showSuccessBanner?: boolean; autoTyping?: boolean; forceFresh?: boolean },
    ): Promise<{ valid: boolean; quote: BenefitQuote | null; errorMessage: string | null }> => {
      const cleanCode = rawCode.trim();
      const normalizedCode = normalizeBenefitCode(cleanCode);
      if (!normalizedCode) {
        return { valid: false, quote: null, errorMessage: null };
      }

      const targetServiceName = selected?.name ?? (service ? serviceFor(service).name : 'Corte');
      const targetBarber = barber ?? undefined;
      const targetBookingDate = date || undefined;
      const requestKey = `${normalizedCode}|${targetServiceName}|${targetBarber ?? ''}|${targetBookingDate ?? ''}`;

      // Deduplicar consultas idénticas recientes dentro de la ventana segura de caché cliente
      const cached = benefitQuoteCacheRef.current.get(requestKey);
      const cacheTtlMs = options?.forceFresh ? 2_500 : BENEFIT_CLIENT_CACHE_TTL_MS;
      if (cached && Date.now() - cached.at < cacheTtlMs) {
        if (cached.valid && cached.quote) {
          setAppliedBenefit(cached.quote);
          setBenefitErrorMessage(null);
          setBypassedInvalidCode(null);
        } else {
          setAppliedBenefit(null);
          if (!options?.autoTyping) {
            setBenefitErrorMessage(cached.errorMessage);
          }
        }
        return { valid: cached.valid, quote: cached.quote, errorMessage: cached.errorMessage };
      }

      if (benefitValidationPromiseRef.current?.key === requestKey) {
        const inFlightResult = await benefitValidationPromiseRef.current.promise;
        if (!options?.autoTyping && !inFlightResult.valid && inFlightResult.errorMessage) {
          setAppliedBenefit(null);
          setBenefitErrorMessage(inFlightResult.errorMessage);
        }
        return inFlightResult;
      }

      // Límite razonable de frecuencia para validación automática mientras se escribe
      if (options?.autoTyping) {
        const nowTs = Date.now();
        const recentAuto = benefitAutoTimestampsRef.current.filter((ts) => nowTs - ts < BENEFIT_AUTO_WINDOW_MS);
        benefitAutoTimestampsRef.current = recentAuto;
        if (recentAuto.length >= BENEFIT_AUTO_MAX_CALLS) {
          return { valid: false, quote: null, errorMessage: null };
        }
        recentAuto.push(nowTs);
      }

      const seq = ++benefitValidationSeqRef.current;
      setBenefitValidationLoading(true);
      if (!options?.autoTyping) {
        setBenefitErrorMessage(null);
      }
      setBypassedInvalidCode(null);

      const promise = (async (): Promise<{ valid: boolean; quote: BenefitQuote | null; errorMessage: string | null }> => {
        try {
          const quote = await validateBenefitCodeQuoteFn({
            data: {
              code: cleanCode,
              serviceName: targetServiceName,
              barber: targetBarber,
              ...(targetBookingDate ? { bookingDate: targetBookingDate } : {}),
            },
          });
          if (seq !== benefitValidationSeqRef.current) {
            return { valid: false, quote: null, errorMessage: null };
          }
          if (quote.valid) {
            benefitQuoteCacheRef.current.set(requestKey, {
              valid: true,
              quote,
              errorMessage: null,
              at: Date.now(),
            });
            setAppliedBenefit(quote);
            markMeaningfulActivity();
            setBenefitErrorMessage(null);
            setBypassedInvalidCode(null);
            if (options?.showSuccessBanner) {
              setSuccessAlertVisible(true);
              if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
              successTimeoutRef.current = setTimeout(() => {
                setSuccessAlertVisible(false);
              }, 5000);
            }
            return { valid: true, quote, errorMessage: null };
          }
          const rawReason = quote.message || quote.error;
          const friendly = formatUserErrorWithCode(
            mapBenefitErrorMessage(rawReason),
            getBenefitErrorCode(rawReason),
          );
          benefitQuoteCacheRef.current.set(requestKey, {
            valid: false,
            quote: null,
            errorMessage: friendly,
            at: Date.now(),
          });
          setAppliedBenefit(null);
          if (!options?.autoTyping) {
            setBenefitErrorMessage(friendly);
          }
          return { valid: false, quote: null, errorMessage: friendly };
        } catch (err: unknown) {
          if (seq !== benefitValidationSeqRef.current) {
            return { valid: false, quote: null, errorMessage: null };
          }
          const friendly = formatUserErrorWithCode(
            mapBenefitErrorMessage(err),
            getBenefitErrorCode(err),
          );
          setAppliedBenefit(null);
          if (!options?.autoTyping) {
            setBenefitErrorMessage(friendly);
          }
          return { valid: false, quote: null, errorMessage: friendly };
        } finally {
          if (benefitValidationPromiseRef.current?.promise === promise) {
            benefitValidationPromiseRef.current = null;
          }
          if (seq === benefitValidationSeqRef.current) {
            setBenefitValidationLoading(false);
          }
        }
      })();

      benefitValidationPromiseRef.current = { key: requestKey, promise };
      return promise;
    },
    [barber, date, selected, service],
  );

  const applyBenefitCode = useCallback(async () => {
    const raw = benefitCodeInput.trim();
    if (!raw) return;
    if (benefitDebounceTimerRef.current) {
      clearTimeout(benefitDebounceTimerRef.current);
      benefitDebounceTimerRef.current = null;
    }
    await validateBenefitCodeNow(raw, {
      showSuccessBanner: !isLiquidBooking,
      autoTyping: false,
      forceFresh: true,
    });
  }, [benefitCodeInput, isLiquidBooking, validateBenefitCodeNow]);

  const removeBenefitCode = useCallback(() => {
    if (benefitDebounceTimerRef.current) {
      clearTimeout(benefitDebounceTimerRef.current);
      benefitDebounceTimerRef.current = null;
    }
    benefitValidationSeqRef.current += 1;
    benefitValidationPromiseRef.current = null;
    setBenefitValidationLoading(false);
    setAppliedBenefit(null);
    setBenefitCodeInput('');
    setBenefitErrorMessage(null);
    setBypassedInvalidCode(null);
    setSuccessAlertVisible(false);
    if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
  }, []);

  useEffect(() => {
    return () => {
      if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
      if (benefitDebounceTimerRef.current) clearTimeout(benefitDebounceTimerRef.current);
    };
  }, []);

  // V12.46.4: Validación automática debounced (~600ms) en /reservar-turno-liquid sin errores prematuros al escribir
  useEffect(() => {
    if (benefitDebounceTimerRef.current) {
      clearTimeout(benefitDebounceTimerRef.current);
      benefitDebounceTimerRef.current = null;
    }
    if (!isLiquidBooking || step !== 4 || appliedBenefit) {
      return;
    }
    if (!isAutoValidatableBenefitCode(benefitCodeInput)) {
      return;
    }
    const pendingCode = benefitCodeInput;
    benefitDebounceTimerRef.current = setTimeout(() => {
      benefitDebounceTimerRef.current = null;
      void validateBenefitCodeNow(pendingCode, {
        showSuccessBanner: false,
        autoTyping: true,
      });
    }, BENEFIT_AUTO_DEBOUNCE_MS);

    return () => {
      if (benefitDebounceTimerRef.current) {
        clearTimeout(benefitDebounceTimerRef.current);
        benefitDebounceTimerRef.current = null;
      }
    };
  }, [appliedBenefit, barber, benefitCodeInput, date, isLiquidBooking, selected, service, step, validateBenefitCodeNow]);

  // Revalidar y recalcular si cambia el servicio, el barbero o la fecha del turno
  useEffect(() => {
    if (!appliedBenefit?.code) return;
    let cancelled = false;
    const currentCode = appliedBenefit.code;
    const currentServiceName = selected?.name ?? (service ? serviceFor(service).name : 'Corte');

    validateBenefitCodeQuoteFn({
      data: {
        code: currentCode,
        serviceName: currentServiceName,
        barber: barber ?? undefined,
        ...(date ? { bookingDate: date } : {}),
      },
    }).then((quote) => {
      if (cancelled) return;
      if (quote.valid) {
        setAppliedBenefit(quote);
        setBenefitErrorMessage(null);
      } else {
        setAppliedBenefit(null);
        setBenefitErrorMessage(mapBenefitErrorMessage(quote.message || quote.error));
      }
    }).catch((err) => {
      if (cancelled) return;
      setAppliedBenefit(null);
      setBenefitErrorMessage(mapBenefitErrorMessage(err));
    });

    return () => { cancelled = true; };
  }, [service, barber, selected, date]);

  const hasBarberOrDeferred = Boolean(barber || barberDeferred);
  useEffect(() => {
    let cancelled = false;
    async function loadAvailability() {
      if (!hasBarberOrDeferred) {
        lastLoadedAvailabilityKeyRef.current = null;
        setPublicSlots([]);
        setAvailabilityError('');
        setAvailabilityLoading(false);
        setAvailabilityRefreshing(false);
        return;
      }
      const queryKey = `${availabilityBarber ?? 'ANY'}|${todayValue}|${bookingEndValue}|${publicBarbersState.join(',')}`;
      if (lastLoadedAvailabilityKeyRef.current === queryKey) {
        return;
      }
      const seq = ++availabilityRequestSeqRef.current;
      const isInitialForEmpty = lastLoadedAvailabilityKeyRef.current === null || publicSlots.length === 0;
      if (isInitialForEmpty) setAvailabilityLoading(true);
      else setAvailabilityRefreshing(true);
      setAvailabilityError('');
      try {
        let promise: Promise<PublicAvailabilityStart[]>;
        if (inFlightAvailabilityRef.current?.key === queryKey) {
          promise = inFlightAvailabilityRef.current.promise;
        } else {
          const created = readPublicAvailabilityStarts(availabilityBarber, todayValue, bookingEndValue).finally(() => {
            if (inFlightAvailabilityRef.current?.promise === created) {
              inFlightAvailabilityRef.current = null;
            }
          });
          inFlightAvailabilityRef.current = { key: queryKey, promise: created };
          promise = created;
        }
        const nextSlots = await promise;
        if (!cancelled && seq === availabilityRequestSeqRef.current) {
          setPublicSlots(nextSlots.filter(slot => publicBarbersState.includes(slot.barber_name)));
          lastLoadedAvailabilityKeyRef.current = queryKey;
        }
      } catch (cause) {
        if (!cancelled && seq === availabilityRequestSeqRef.current) {
          setPublicSlots([]);
          lastLoadedAvailabilityKeyRef.current = null;
          setAvailabilityError(
            formatUserErrorWithCode(
              cause instanceof Error ? cause.message : 'No se pudo consultar la disponibilidad.',
              'KN-SLOT-LOAD',
            ),
          );
        }
      } finally {
        if (!cancelled && seq === availabilityRequestSeqRef.current) {
          setAvailabilityLoading(false);
          setAvailabilityRefreshing(false);
        }
      }
    }
    void loadAvailability();
    return () => { cancelled = true; };
  }, [availabilityBarber, hasBarberOrDeferred, barberDeferred, bookingEndValue, todayValue, publicBarbersState]);
  useEffect(() => {
    let cancelled = false;
    if (step !== 1 || !service || publicBarbersState.length === 0) return;
    const endDateObj = parseDate(todayValue);
    endDateObj.setDate(endDateObj.getDate() + 7);
    const weekEndValue = isoDate(endDateObj);
    const key = `${todayValue}|${weekEndValue}|${publicBarbersState.join(',')}`;
    if (lastTodayBarberKeyRef.current === key && todayBarberSlots !== null) return;
    setTodayBarberSlotsLoading(true);
    readPublicAvailabilityStarts(null, todayValue, weekEndValue)
      .then((rows) => {
        if (cancelled) return;
        setTodayBarberSlots(rows.filter((slot) => publicBarbersState.includes(slot.barber_name)));
        lastTodayBarberKeyRef.current = key;
      })
      .catch(() => {
        if (cancelled) return;
        setTodayBarberSlots([]);
      })
      .finally(() => {
        if (!cancelled) setTodayBarberSlotsLoading(false);
      });
    return () => { cancelled = true; };
  }, [step, service, todayValue, publicBarbersState, todayBarberSlots]);
  useEffect(() => {
    return () => {
      if (stepHintTimerRef.current !== null) {
        window.clearTimeout(stepHintTimerRef.current);
      }
    };
  }, []);
  useEffect(() => {
    if (!service || availabilityLoading) return;
    const todayHasSlots = availableDates.includes(todayValue);
    if (!todayHasSlots && (!date || date === todayValue)) {
      const nextDate = availableDates[0];
      if (nextDate && nextDate !== date) {
        setDate(nextDate);
        setTime('');
        setMonth(parseDate(nextDate));
      }
    }
  }, [availabilityLoading, availableDates, barberDeferred, date, service, todayValue]);
  const isOldClassic =
    !isLiquidBooking &&
    typeof window !== 'undefined' &&
    (window.location.pathname.endsWith('-old') || window.location.pathname.includes('-old/'));
  const homeLink = isV5
    ? "/reserva-v5"
    : isV3
    ? "/reserva-v3"
    : isV2
    ? "/reserva-v2"
    : isOldClassic
    ? "/reservar-turno-old"
    : "/reservar";

  const recordConflictedSlot = useCallback((slotDate: string, slotBarber: Barber | string | null, slotTime: string) => {
    const cleanTime = normalizeSlotTime(slotTime);
    if (!slotDate || !cleanTime) return;
    const conflictKey = `${slotDate}|${slotBarber || 'ANY'}`;
    setConflictedSlotMap(prev => {
      const existing = prev[conflictKey] ?? [];
      if (existing.includes(cleanTime)) return prev;
      return { ...prev, [conflictKey]: [...existing, cleanTime] };
    });
  }, []);

  const refreshAvailabilityNow = useCallback(
    async (targetBarber: Barber | null = availabilityBarber) => {
      const seq = ++availabilityRequestSeqRef.current;
      const queryKey = `${targetBarber ?? 'ANY'}|${todayValue}|${bookingEndValue}|${publicBarbersState.join(',')}`;
      setAvailabilityRefreshing(true);
      try {
        const nextSlots = await readPublicAvailabilityStarts(targetBarber, todayValue, bookingEndValue);
        if (seq === availabilityRequestSeqRef.current) {
          setPublicSlots(nextSlots.filter(slot => publicBarbersState.includes(slot.barber_name)));
          lastLoadedAvailabilityKeyRef.current = queryKey;
        }
        return nextSlots;
      } finally {
        if (seq === availabilityRequestSeqRef.current) {
          setAvailabilityRefreshing(false);
        }
      }
    },
    [availabilityBarber, bookingEndValue, publicBarbersState, todayValue],
  );

  const verifyDeferredBarberCombination = useCallback(
    async (candidate: Barber, targetDate: string, targetTime: string) => {
      setBarber(candidate);
      setError('');
      if (!service || !targetDate || !targetTime) return;
      const verifySeq = ++deferredVerifySeqRef.current;
      const availSeq = ++availabilityRequestSeqRef.current;
      const queryKey = `ANY|${todayValue}|${bookingEndValue}|${publicBarbersState.join(',')}`;
      setAvailabilityRefreshing(true);
      try {
        let promise: Promise<PublicAvailabilityStart[]>;
        if (inFlightAvailabilityRef.current?.key === queryKey) {
          promise = inFlightAvailabilityRef.current.promise;
        } else {
          const created = readPublicAvailabilityStarts(null, todayValue, bookingEndValue).finally(() => {
            if (inFlightAvailabilityRef.current?.promise === created) {
              inFlightAvailabilityRef.current = null;
            }
          });
          inFlightAvailabilityRef.current = { key: queryKey, promise: created };
          promise = created;
        }
        const nextSlots = await promise;
        if (verifySeq !== deferredVerifySeqRef.current) return;
        const filtered = nextSlots.filter(slot => publicBarbersState.includes(slot.barber_name));
        if (availSeq === availabilityRequestSeqRef.current) {
          setPublicSlots(filtered);
          lastLoadedAvailabilityKeyRef.current = queryKey;
        }
        const freshTimes = availabilityStartTimesForServiceDate(filtered, targetDate, serviceName, clock, null);
        const eligible = eligibleBarbersForAvailabilityStart(filtered, targetDate, targetTime, serviceName, clock);
        if (!freshTimes.includes(targetTime)) {
          recordConflictedSlot(targetDate, candidate, targetTime);
          setTime('');
          setBarber(null);
          setError(`El horario ${targetTime} hs dejó de estar disponible. Elegí uno de los horarios actualizados.`);
        } else if (!eligible.includes(candidate)) {
          recordConflictedSlot(targetDate, candidate, targetTime);
          setBarber(null);
          setError(`${candidate} dejó de estar disponible a las ${targetTime} hs. Elegí otro profesional disponible.`);
        }
      } catch {
        // Si falla la revalidación en segundo plano, mantenemos el estado actual sin romper la continuidad;
        // la validación final antes de confirmar sigue protegiendo contra reservas obsoletas.
      } finally {
        if (verifySeq === deferredVerifySeqRef.current) {
          setAvailabilityRefreshing(false);
        }
      }
    },
    [bookingEndValue, clock, publicBarbersState, recordConflictedSlot, service, serviceName, todayValue],
  );

  function scrollToTopSmooth() {
    if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    const currentScrollY = Math.max(window.scrollY || 0, document.documentElement?.scrollTop || 0);
    if (isLiquidBooking && currentScrollY <= 40) return;
    window.scrollTo({
      top: 0,
      behavior: (isV2 || isFiveSteps) && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  function move(next: number) {
    const resolvedNext = isFiveSteps ? next : isV2 ? next === 3 ? 2 : next === 5 ? 4 : next : next;
    setTransitionFromStep(step);
    setStepDirection(resolvedNext >= step ? 1 : -1);
    setSlotConflict(null);
    setStep(resolvedNext);
    setError('');
    scrollToTopSmooth();
  }
  const statusFor = (field: ContactField) => fieldStatus(field, contact, phoneCountry, touched[field]);
  const markTouched = (field: ContactField) => setTouched(current => ({ ...current, [field]: true }));
  const feedbackFor = (field: ContactField) => {
    const status = statusFor(field);
    if (status === 'idle') return null;
    return <span className={`field-validation-icon ${status}`} aria-hidden="true">{status === 'valid' ? <Check size={14} /> : <CircleAlert size={14} />}</span>;
  };
  async function resumeDraftWithBackendCheck(draft: BookingDraftV1) {
    setRecoveryModalMode('verifying');
    setRecoveryErrorMessage('');
    try {
      const enabledBarbers = await readPublicBookingBarbers();
      const enabledNames = enabledBarbers.map(b => b.name);
      setPublicBarbers(enabledNames);

      const targetBarberAllowed = draft.barberDeferred
        ? enabledNames.length > 0
        : Boolean(draft.barber && enabledNames.includes(draft.barber));
      const effectiveBarber = draft.barberDeferred ? null : targetBarberAllowed ? draft.barber : null;

      let nextBenefitCode = '';
      let nextAppliedBenefit: BenefitQuote | null = null;
      let benefitWasRejected = false;
      const targetServiceId = draft.service;
      const targetServiceName = targetServiceId
        ? configuredServices.find(item => item.id === targetServiceId)?.name ?? serviceFor(targetServiceId).name
        : 'Corte';

      if (draft.benefitCode) {
        try {
          const quote = await validateBenefitCodeQuoteFn({
            data: {
              code: draft.benefitCode,
              serviceName: targetServiceName,
              barberName: effectiveBarber ?? undefined,
              ...(draft.date ? { bookingDate: draft.date } : {}),
            },
          });
          if (quote?.valid) {
            nextBenefitCode = quote.code;
            nextAppliedBenefit = quote;
          } else {
            benefitWasRejected = true;
          }
        } catch {
          benefitWasRejected = true;
        }
      }

      if (!targetBarberAllowed) {
        setService(targetServiceId);
        setBarber(null);
        setBarberDeferred(false);
        setDate('');
        setTime('');
        setPublicSlots([]);
        lastLoadedAvailabilityKeyRef.current = null;
        setContact(current => ({
          ...current,
          name: draft.name ?? '',
          phone: draft.phone ?? '',
          email: draft.email ?? '',
        }));
        if (draft.phoneCountry) setPhoneCountry(draft.phoneCountry);
        setBenefitCodeInput(nextBenefitCode);
        setAppliedBenefit(nextAppliedBenefit);
        setBenefitErrorMessage(null);
        setRecoveryBenefitNotice(benefitWasRejected ? 'El descuento que habías aplicado ya no está disponible. Podés continuar con la seña habitual.' : '');
        setRecoveryBarberNotice('El profesional que habías elegido ya no está disponible. Elegí otro para continuar.');
        setRecoveryDraft(null);
        setRecoveryDismissedThisVisit(false);
        setRecoveryModalMode('closed');
        lastMeaningfulActivityAtRef.current = Date.now();
        move(targetServiceId ? 1 : 0);
        return;
      }

      const starts = await readPublicAvailabilityStarts(effectiveBarber, todayValue, bookingEndValue);
      const filteredStarts = starts.filter(slot => enabledNames.includes(slot.barber_name));
      const queryKey = `${effectiveBarber ?? 'ANY'}|${todayValue}|${bookingEndValue}|${enabledNames.join(',')}`;

      const checkNow = new Date();
      const checkClock = clock > checkNow ? clock : checkNow;
      const dateTimes = draft.date
        ? availabilityStartTimesForServiceDate(filteredStarts, draft.date, targetServiceName, checkClock, effectiveBarber)
        : [];
      const hasValidDate = Boolean(draft.date && dateTimes.length > 0);
      const hasValidTime = Boolean(draft.date && draft.time && dateTimes.includes(draft.time));

      setService(targetServiceId);
      setBarber(draft.barberDeferred ? null : draft.barber);
      setBarberDeferred(draft.barberDeferred);
      setPublicSlots(filteredStarts);
      lastLoadedAvailabilityKeyRef.current = queryKey;
      setAvailabilityLoading(false);
      setAvailabilityRefreshing(false);
      setAvailabilityError('');
      setContact(current => ({
        ...current,
        name: draft.name ?? '',
        phone: draft.phone ?? '',
        email: draft.email ?? '',
      }));
      if (draft.phoneCountry) setPhoneCountry(draft.phoneCountry);
      setBenefitCodeInput(nextBenefitCode);
      setAppliedBenefit(nextAppliedBenefit);
      setBenefitErrorMessage(null);
      setRecoveryBenefitNotice(benefitWasRejected ? 'El descuento que habías aplicado ya no está disponible. Podés continuar con la seña habitual.' : '');
      setRecoveryBarberNotice('');
      lastMeaningfulActivityAtRef.current = Date.now();

      if (draft.date && draft.time && !hasValidTime) {
        const nextDate = hasValidDate ? draft.date : '';
        setDate(nextDate ?? '');
        setTime('');
        if (nextDate) setMonth(parseDate(nextDate));
        const updatedDraft = saveBookingDraft({
          service: targetServiceId,
          barber: draft.barberDeferred ? null : draft.barber,
          barberDeferred: draft.barberDeferred,
          date: nextDate,
          time: null,
          name: draft.name,
          phone: draft.phone,
          phoneCountry: draft.phoneCountry,
          email: draft.email,
          benefitCode: nextAppliedBenefit?.code ?? null,
          lastMeaningfulActivityAt: lastMeaningfulActivityAtRef.current,
        });
        setRecoveryDraft(updatedDraft ?? { ...draft, date: nextDate, time: null });
        setRecoveryDismissedThisVisit(false);
        setRecoveryModalMode('slot-occupied');
        return;
      }

      const restoredDate = hasValidDate ? draft.date ?? '' : '';
      const restoredTime = hasValidTime ? draft.time ?? '' : '';
      setDate(restoredDate);
      setTime(restoredTime);
      if (restoredDate) setMonth(parseDate(restoredDate));

      setRecoveryDraft(null);
      setRecoveryDismissedThisVisit(false);
      setRecoveryModalMode('closed');

      if (targetServiceId && (draft.barberDeferred || draft.barber) && restoredDate && restoredTime) {
        move(draft.barberDeferred ? 3 : 4);
      } else if (targetServiceId && (draft.barberDeferred || draft.barber) && restoredDate) {
        move(3);
      } else if (targetServiceId && (draft.barberDeferred || draft.barber)) {
        move(2);
      } else if (targetServiceId) {
        move(1);
      } else {
        move(0);
      }
    } catch {
      setRecoveryErrorMessage('No pudimos conectar para verificar los horarios. Tus datos siguen guardados.');
      setRecoveryModalMode('error');
    }
  }

  function handleStartOverFromRecovery() {
    clearBookingDraft();
    lastMeaningfulActivityAtRef.current = null;
    setRecoveryDraft(null);
    setRecoveryDismissedThisVisit(false);
    setRecoveryModalMode('closed');
    setRecoveryErrorMessage('');
    setRecoveryBenefitNotice('');
    setRecoveryBarberNotice('');
    setService(null);
    setBarber(null);
    setBarberDeferred(false);
    setDate('');
    setTime('');
    setPublicSlots([]);
    lastLoadedAvailabilityKeyRef.current = null;
    setContact({ name: '', email: '', phone: '', notes: '' });
    setTouched({ name: false, phone: false, email: false, notes: false });
    setBenefitCodeInput('');
    setAppliedBenefit(null);
    setBenefitErrorMessage(null);
    move(0);
  }

  function handleDismissRecovery() {
    setRecoveryModalMode('closed');
    setRecoveryDismissedThisVisit(true);
  }

  function handleChooseAnotherTimeFromRecovery() {
    setRecoveryModalMode('closed');
    setRecoveryDraft(null);
    setRecoveryDismissedThisVisit(false);
    move(date ? 3 : 2);
  }

  function chooseService(nextService: ServiceId) {
    markMeaningfulActivity();
    setService(nextService);
    const serviceName = configuredServices.find(item => item.id === nextService)?.name ?? serviceFor(nextService).name;
    const compatibleTimes = date ? availabilityStartTimesForServiceDate(availabilityStartsByDate.get(date) ?? [], date, serviceName, clock, barberDeferred ? null : barber) : [];
    if (!date || (time && !compatibleTimes.includes(time))) setTime('');
    if (!date || compatibleTimes.length === 0) setDate('');
  }
  function resetAvailabilityForBarberChange() {
    lastLoadedAvailabilityKeyRef.current = null;
    deferredVerifySeqRef.current++;
    setPublicSlots([]);
    setAvailabilityLoading(true);
    setAvailabilityRefreshing(false);
    setAvailabilityError('');
    setTime('');
    setPendingAppointment(null);
    setSlotConflict(null);
    setError('');
  }
  function chooseBarber(nextBarber: Barber) {
    if (!publicBarbersState.includes(nextBarber)) return;
    if (barber === nextBarber && !barberDeferred) return;
    markMeaningfulActivity();
    setBarber(nextBarber);
    setBarberDeferred(false);
    resetAvailabilityForBarberChange();
  }
  function next() {
    if (step === 1 && !barber && !barberDeferred) {
      setError(formatUserErrorWithCode('Elegí un barbero o seleccioná “Elegir más adelante”.', 'KN-FORM-BARB'));
      return;
    }
    if (isFiveSteps) {
      if (step === 2 && (!date || !availableDatesSet.has(date))) {
        setError(formatUserErrorWithCode('Elegí una fecha para continuar.', 'KN-FORM-DATE'));
        return;
      }
      if (step === 3 && (!time || !slots.includes(time) || !barber)) {
        setError(
          formatUserErrorWithCode(
            barberDeferred && !barber ? 'Elegí quién te va a atender para continuar.' : 'Elegí un horario para continuar.',
            barberDeferred && !barber ? 'KN-FORM-BARB' : 'KN-FORM-TIME',
          ),
        );
        return;
      }
    } else {
      if ((step === 3 || isV2 && step === 2) && (!date || !time || !barber || isV2 && (!availableDatesSet.has(date) || !slots.includes(time)))) {
        setError(formatUserErrorWithCode('Elegí una fecha, un horario y un barbero para continuar.', 'KN-FORM-SLOT'));
        return;
      }
    }
    if (step === 4) {
      if (hasUnappliedBenefitCode) {
        setBenefitErrorMessage(formatUserErrorWithCode('Tenés un código ingresado sin aplicar. Aplicá el código o borralo para continuar.', 'KN-BEN-PENDING'));
        return;
      }
      setTouched({ name: true, phone: true, email: true, notes: true });
      if (!formRef.current?.reportValidity()) return;
      const normalized = normalizePhone(contact.phone, phoneCountry);
      if (!normalized) {
        setError(formatUserErrorWithCode('Ingresá un número de teléfono válido para el país seleccionado.', 'KN-FORM-PHONE'));
        return;
      }
      setContact(current => ({ ...current, phone: normalized.display }));
    }
    move(isV2 && step === 2 ? 4 : step + 1);
  }
  function openSlotUnavailableRecovery({
    requestedDate,
    requestedTime,
    requestedBarber,
    prefetchedStarts,
    refreshInBackground,
  }: {
    requestedDate: string;
    requestedTime: string;
    requestedBarber: Barber;
    prefetchedStarts?: PublicAvailabilityStart[];
    refreshInBackground: boolean;
  }) {
    const nowRef = new Date();
    const effectiveClock = clock > nowRef ? clock : nowRef;
    if (slotCanStillBeBooked(requestedDate, requestedTime, effectiveClock)) {
      recordConflictedSlot(requestedDate, requestedBarber, requestedTime);
    }

    const sourceStarts = prefetchedStarts ?? publicSlots;
    const sameDayStarts = sourceStarts.filter(s => s.slot_date === requestedDate);
    const sameBarberAvailable = availabilityStartTimesForServiceDate(
      sameDayStarts,
      requestedDate,
      serviceName,
      effectiveClock,
      requestedBarber,
    );
    const initialAlternatives = findClosestAlternativeTimes({
      requestedTime,
      availableTimes: sameBarberAvailable,
      maxCount: 3,
    });

    setPendingAppointment(null);
    setTime('');
    setError('');
    setSlotConflict({
      requestedDate,
      requestedTime,
      requestedBarber,
      alternatives: initialAlternatives,
      loadingAlternatives: refreshInBackground,
      verifyingAlternative: null,
      feedbackMessage: null,
    });
    setTransitionFromStep(step);
    setStepDirection(-1);
    setStep(isV2 ? 2 : 3);
    scrollToTopSmooth();

    if (refreshInBackground) {
      void refreshAvailabilityNow(availabilityBarber)
        .then(freshStarts => {
          const checkNow = new Date();
          const checkClock = clock > checkNow ? clock : checkNow;
          const freshAvailable = availabilityStartTimesForServiceDate(
            freshStarts.filter(s => s.slot_date === requestedDate),
            requestedDate,
            serviceName,
            checkClock,
            requestedBarber,
          );
          const refreshedAlternatives = findClosestAlternativeTimes({
            requestedTime,
            availableTimes: freshAvailable,
            maxCount: 3,
          });
          setSlotConflict(current => {
            if (!current || current.requestedDate !== requestedDate || current.requestedTime !== requestedTime) {
              return current;
            }
            return {
              ...current,
              alternatives: refreshedAlternatives,
              loadingAlternatives: false,
            };
          });
        })
        .catch(() => {
          setSlotConflict(current => (current ? { ...current, loadingAlternatives: false } : null));
        });
    }
  }

  useEffect(() => {
    if (!externalSlotConflictSync || externalSlotConflictSync.version === lastExternalSlotConflictVersionRef.current) return;
    lastExternalSlotConflictVersionRef.current = externalSlotConflictSync.version;
    openSlotUnavailableRecovery({
      requestedDate: externalSlotConflictSync.requestedDate,
      requestedTime: externalSlotConflictSync.requestedTime,
      requestedBarber: externalSlotConflictSync.requestedBarber,
      refreshInBackground: true,
    });
  });

  async function handleSelectAlternativeTime(altTime: string) {
    if (!slotConflict || !service) return;
    const targetDate = slotConflict.requestedDate;
    const targetBarber = (slotConflict.requestedBarber as Barber) || barber;
    setSlotConflict(current =>
      current ? { ...current, verifyingAlternative: altTime, feedbackMessage: null } : null,
    );

    try {
      const freshStarts = await refreshAvailabilityNow(barberDeferred ? null : targetBarber);
      const checkNow = new Date();
      const checkClock = clock > checkNow ? clock : checkNow;
      const freshTimes = availabilityStartTimesForServiceDate(
        freshStarts,
        targetDate,
        serviceName,
        checkClock,
        targetBarber,
      );
      const eligible = barberDeferred
        ? eligibleBarbersForAvailabilityStart(freshStarts, targetDate, altTime, serviceName, checkClock)
        : [];
      const stillValid =
        freshTimes.includes(altTime) && (!barberDeferred || !targetBarber || eligible.includes(targetBarber));

      if (!stillValid) {
        if (slotCanStillBeBooked(targetDate, altTime, checkClock)) {
          recordConflictedSlot(targetDate, targetBarber, altTime);
        }
        const refreshedAlternatives = findClosestAlternativeTimes({
          requestedTime: altTime,
          availableTimes: freshTimes,
          maxCount: 3,
        });
        setSlotConflict(current =>
          current
            ? {
                ...current,
                alternatives: refreshedAlternatives,
                verifyingAlternative: null,
                feedbackMessage: `El horario ${altTime} también acaba de ocuparse. Actualizamos las opciones disponibles.`,
              }
            : null,
        );
        return;
      }

      if (targetBarber && barber !== targetBarber) {
        setBarber(targetBarber);
      }
      setDate(targetDate);
      setTime(altTime);
      setPendingAppointment(null);
      setSlotConflict(null);
      setError('');
      move(isV2 || isFiveSteps ? 4 : 5);
    } catch {
      setSlotConflict(current =>
        current
          ? {
              ...current,
              verifyingAlternative: null,
              feedbackMessage: formatUserErrorWithCode(
                'No pudimos verificar ese horario en este momento. Intentá nuevamente.',
                'KN-SLOT-RETRY',
              ),
            }
          : null,
      );
    }
  }

  async function submit(options?: { bypassInvalidBenefit?: boolean }) {
    if (hasActivePaymentAttempt && onPaymentRequest) {
      await onPaymentRequest({
        barber: barber || 'Lautaro',
        serviceName: selected?.name ?? serviceFor(service).name,
        date,
        time,
        name: contact.name.trim(),
        phone: contact.phone.trim(),
        email: contact.email.trim(),
        notes: contact.notes,
      });
      return;
    }
    if (!service || !barber || !date || !time || submitting) return;
    if (!isLiquidBooking && hasUnappliedBenefitCode) {
      move(4);
      setBenefitErrorMessage(
        formatUserErrorWithCode(
          'Tenés un código ingresado sin aplicar. Aplicá el código o borralo para continuar.',
          'KN-BEN-PENDING',
        ),
      );
      return;
    }
    if (isV2 || isFiveSteps) {
      setTouched({ name: true, phone: true, email: true, notes: true });
      if (!formRef.current?.reportValidity()) return;
    }
    const normalizedPhone = normalizePhone(contact.phone, phoneCountry);
    if (!normalizedPhone) {
      move(4);
      setError(
        formatUserErrorWithCode(
          'Ingresá un número de teléfono válido para el país seleccionado.',
          'KN-FORM-PHONE',
        ),
      );
      return;
    }

    if (benefitDebounceTimerRef.current) {
      clearTimeout(benefitDebounceTimerRef.current);
      benefitDebounceTimerRef.current = null;
    }

    let resolvedBenefitForSubmit: BenefitQuote | null = appliedBenefit;
    let invalidBenefitNotice: string | undefined;

    if (isLiquidBooking && normalizedBenefitInput) {
      const shouldBypass = Boolean(options?.bypassInvalidBenefit) || hasBypassedInvalidCode;
      if (shouldBypass) {
        resolvedBenefitForSubmit = null;
      } else {
        const matchesApplied = Boolean(
          appliedBenefit && appliedBenefit.code.toUpperCase() === normalizedBenefitInput,
        );
        if (!matchesApplied || benefitValidationLoading) {
          setSubmitting(true);
          setError('');
          const validation = await validateBenefitCodeNow(benefitCodeInput.trim(), {
            showSuccessBanner: false,
            autoTyping: false,
          });
          if (validation.valid && validation.quote) {
            resolvedBenefitForSubmit = validation.quote;
          } else {
            resolvedBenefitForSubmit = null;
            if (onPaymentRequest) {
              // V12.46.4: Conservar código original en el formulario y abrir Payway con importe habitual + aviso visible.
              invalidBenefitNotice = INVALID_BENEFIT_PAYWAY_NOTICE;
            } else {
              setSubmitting(false);
              return;
            }
          }
        }
      }
    }

    if (
      !hasActivePaymentAttempt &&
      !pendingAppointment &&
      (!slots.includes(time) ||
        ((isV2 || isFiveSteps) &&
          (!availableDatesSet.has(date) ||
            (barberDeferred &&
              !eligibleBarbersForAvailabilityStart(
                availabilityStartsByDate.get(date) ?? [],
                date,
                time,
                serviceName,
                clock,
              ).includes(barber)))))
    ) {
      setSubmitting(false);
      openSlotUnavailableRecovery({
        requestedDate: date,
        requestedTime: time,
        requestedBarber: barber,
        refreshInBackground: true,
      });
      return;
    }
    setSubmitting(true);
    setError('');

    if (!hasActivePaymentAttempt && !pendingAppointment) {
      try {
        const freshStarts = await refreshAvailabilityNow(availabilityBarber);
        const checkNow = new Date();
        const checkClock = clock > checkNow ? clock : checkNow;
        const freshTimes = availabilityStartTimesForServiceDate(
          freshStarts,
          date,
          serviceName,
          checkClock,
          availabilityBarber,
        );
        const eligible = barberDeferred
          ? eligibleBarbersForAvailabilityStart(freshStarts, date, time, serviceName, checkClock)
          : [];
        const stillAvailable = freshTimes.includes(time) && (!barberDeferred || eligible.includes(barber));
        if (!stillAvailable) {
          openSlotUnavailableRecovery({
            requestedDate: date,
            requestedTime: time,
            requestedBarber: barber,
            prefetchedStarts: freshStarts,
            refreshInBackground: false,
          });
          setSubmitting(false);
          return;
        }
      } catch {
        // Si la lectura previa falla transitoriamente, el backend valida atómicamente al preparar la reserva.
      }
    }

    // An opt-in provider owns its checkout; existing routes retain their original path.
    if (onPaymentRequest) {
      try {
        await onPaymentRequest({ barber, serviceName: selected?.name ?? serviceFor(service).name,
          date, time, name: contact.name.trim(), phone: normalizedPhone.e164,
          email: contact.email.trim(), notes: contact.notes,
          benefitCode: resolvedBenefitForSubmit?.code,
          benefitQuote: resolvedBenefitForSubmit ?? undefined,
          ...(invalidBenefitNotice
            ? { invalidBenefitNotice, rejectedBenefitCode: benefitCodeInput.trim() }
            : {}) });
      } catch (cause: any) {
        if (isAvailabilityConflictError(cause)) {
          openSlotUnavailableRecovery({
            requestedDate: date,
            requestedTime: time,
            requestedBarber: barber,
            refreshInBackground: true,
          });
          return;
        }
        setError(
          formatUserErrorWithCode(
            cause?.message || 'No pudimos iniciar el pago. Tus datos no se perdieron.',
            'KN-PAY-INIT',
          ),
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      let appointmentId: string;
      let requestNumber: number;

      // Reutilizar la reserva pendiente si existe y sigue vigente (10 min) para evitar duplicados
      if (pendingAppointment && Date.now() < pendingAppointment.expiresAt) {
        appointmentId = pendingAppointment.id;
        requestNumber = pendingAppointment.requestNumber;
      } else {
        const created = await createRealAppointment({
          barber,
          serviceName: selected?.name ?? serviceFor(service).name,
          date,
          time,
          name: contact.name.trim(),
          phone: normalizedPhone.e164,
          email: contact.email.trim(),
          notes: contact.notes,
        });
        appointmentId = created.appointment_id;
        requestNumber = created.request_number;
        setPendingAppointment({
          id: appointmentId,
          requestNumber,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
      }

      // Crear la orden de pago en Mercado Pago en el servidor
      const orderRes = await createBookingOrderFn({
        data: {
          appointmentId,
          serviceName: selected?.name ?? serviceFor(service).name,
          barberName: barber,
          servicePrice: selected?.price ?? serviceFor(service).price,
          clientName: contact.name.trim(),
          clientEmail: contact.email.trim(),
          clientPhone: normalizedPhone.e164,
        },
      });

      const checkoutUrl = orderRes?.checkoutUrl || orderRes?.initPoint;

      if (orderRes?.success && checkoutUrl) {
        // Redirigir directamente al checkout seguro de Mercado Pago
        if (typeof window !== 'undefined') {
          window.location.assign(checkoutUrl);
        }
        return;
      }

      // Si falla la creación de la orden:
      // Conservar el identificador y el estado pendiente para reintentar sin duplicar la reserva
      const errorMsg = orderRes?.error || 'ORDER_CREATION_FAILED';
      console.error('[Mercado Pago] No se pudo inicializar la orden:', errorMsg);
      setError(
        formatUserErrorWithCode(
          'No pudimos iniciar el pago. Tus datos no se perdieron. Podés volver a intentarlo.',
          'KN-MP-ORDER',
        ),
      );
      setSubmitting(false);
    } catch (cause) {
      console.error('[Mercado Pago] Error durante el proceso de reserva/pago:', cause);
      const friendlyMsg = appointmentErrorMessage(cause);
      if (isAvailabilityConflictError(cause) || isAvailabilityConflictError(friendlyMsg)) {
        openSlotUnavailableRecovery({
          requestedDate: date,
          requestedTime: time,
          requestedBarber: barber,
          refreshInBackground: true,
        });
        setSubmitting(false);
        return;
      }
      const isKnownValidationMessage =
        friendlyMsg === 'El correo electrónico del cliente es obligatorio y debe tener un formato válido.';

      if (isKnownValidationMessage) {
        setError(formatUserErrorWithCode(friendlyMsg, 'KN-FORM-EMAIL'));
      } else {
        setError(
          formatUserErrorWithCode(
            'No pudimos iniciar el pago. Tus datos no se perdieron. Podés volver a intentarlo.',
            'KN-MP-ERR',
          ),
        );
      }
      setSubmitting(false);
    }
  }

  if (returnStatus === 'LOADING') return (
    <main className="site-container confirmation">
      <div className="py-20 text-center space-y-4">
        <Clock3 size={36} className="mx-auto text-gold animate-spin" />
        <h1 className="text-2xl font-bold">Verificando estado del turno…</h1>
        <p className="text-muted-foreground text-sm">Consultando la acreditación de la seña en Mercado Pago.</p>
      </div>
    </main>
  );

  if (returnStatus === 'CONFIRMED' && returnedAppointment) return (
    <main className="site-container confirmation">
      <div className="confirmation-mark"><Check size={30} /></div>
      <h1>¡Tu turno está confirmado!</h1>
      <p className="confirmation-lead text-muted-foreground">Recibimos la seña correctamente a través de Mercado Pago.</p>
      <div className="confirmation-details">
        <dl className="summary-list">
          <div><dt>Servicio</dt><dd>{returnedAppointment.service_name}</dd></div>
          <div><dt>Barbero</dt><dd>{returnedAppointment.barber_name}</dd></div>
          <div><dt>Cuándo</dt><dd className="capitalize">{dateLabel(returnedAppointment.booking_date)} · {returnedAppointment.start_time.slice(0, 5)}</dd></div>
          <div><dt>A nombre de</dt><dd>{returnedAppointment.client_name}</dd></div>
          <div><dt>Seña abonada</dt><dd>{money(returnedAppointment.down_payment_ars)}</dd></div>
          <div><dt>Saldo restante</dt><dd>{money(Math.max(0, returnedAppointment.service_price_ars - returnedAppointment.down_payment_ars))}</dd></div>
        </dl>
      </div>
      <section className="confirmation-place">
        <h2 className="text-sm font-medium">Kani Barber Studio</h2>
        <p className="mt-2 text-sm text-muted-foreground">San Isidro Labrador 7 · Martínez, Provincia de Buenos Aires</p>
        <div className="confirmation-actions">
          <Button asChild className="confirmation-home action-brand" aria-label="Volver a reservar">
            <a href={homeLink}>Volver al inicio</a>
          </Button>
          <Button asChild variant="outline" className="confirmation-secondary">
            <a href="https://www.google.com/maps/place/KANI+BARBER+STUDIO/data=!4m2!3m1!1s0x0:0x48bcfe7b2ea7ba60" target="_blank" rel="noreferrer"><MapPin size={16} /> Ver ubicación</a>
          </Button>
          <Button asChild variant="outline" className="confirmation-secondary">
            <a href="https://www.instagram.com/kanibarberstudio/" target="_blank" rel="noreferrer"><Instagram size={16} /> Instagram</a>
          </Button>
        </div>
      </section>
    </main>
  );

  if (returnStatus === 'PENDING' && returnedAppointment) return (
    <main className="site-container confirmation">
      <div className="confirmation-mark"><Clock3 size={30} className="text-gold" /></div>
      <h1>Estamos procesando tu pago</h1>
      <p className="confirmation-lead text-muted-foreground">
        Tu turno se confirmará automáticamente en cuanto Mercado Pago notifique la acreditación de la seña.
      </p>
      <div className="confirmation-details">
        <dl className="summary-list">
          <div><dt>Servicio</dt><dd>{returnedAppointment.service_name}</dd></div>
          <div><dt>Barbero</dt><dd>{returnedAppointment.barber_name}</dd></div>
          <div><dt>Cuándo</dt><dd className="capitalize">{dateLabel(returnedAppointment.booking_date)} · {returnedAppointment.start_time.slice(0, 5)}</dd></div>
          <div><dt>A nombre de</dt><dd>{returnedAppointment.client_name}</dd></div>
          <div><dt>Seña requerida</dt><dd>{money(returnedAppointment.down_payment_ars)}</dd></div>
        </dl>
      </div>
      <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
        <Button
          className="action-brand h-11 px-6"
          onClick={() => {
            if (returnedAppointment?.appointment_id) {
              setReturnStatus('LOADING');
              import('@/integrations/supabase/client').then(({ supabase }) => {
                supabase.rpc('get_appointment_payment_details', { p_appointment_id: returnedAppointment.appointment_id }).then(({ data, error }) => {
                  if (!error && data && data.length > 0) {
                    const apt = data[0];
                    setReturnedAppointment(apt);
                    setReturnStatus(apt.appointment_status === 'CONFIRMED' ? 'CONFIRMED' : 'PENDING');
                  } else {
                    setReturnStatus('PENDING');
                  }
                });
              });
            }
          }}
        >
          Actualizar estado
        </Button>
        <Button asChild variant="outline" className="h-11 px-6">
          <a href={homeLink}>Volver al inicio</a>
        </Button>
      </div>
    </main>
  );

  if (returnStatus === 'CANCELLED') return (
    <main className="site-container confirmation">
      <div className="confirmation-mark"><CircleAlert size={30} className="text-destructive" /></div>
      <h1>El turno no fue confirmado</h1>
      <p className="confirmation-lead text-muted-foreground">
        El pago no fue acreditado o expiró el plazo de 10 minutos para abonar la seña.
      </p>
      <div className="mt-8 flex justify-center">
        <Button asChild className="action-brand h-11 px-6">
          <a href={homeLink}>Reservar nuevamente</a>
        </Button>
      </div>
    </main>
  );

  if (result) return (
    <main className="site-container confirmation">
      <div className="confirmation-mark"><Check size={30} /></div>
      <h1>Reservá tu turno</h1>
      <p className="confirmation-lead text-muted-foreground">Completá el pago de la seña para confirmar tu reserva.</p>

      <div className="confirmation-deposit-section my-6 p-6 rounded-lg border border-gold/30 bg-surface text-center">
        <p className="confirmation-deposit-title text-xl font-semibold m-0">
          Aboná la seña para confirmar tu turno.
        </p>
        <p className="confirmation-deposit-copy text-sm text-muted-foreground mt-2 mb-5">
          Tenés 10 minutos para abonar la seña de {money(depositArs)} y confirmar tu reserva de forma automática.
        </p>

        {creatingPaymentOrder ? (
          <p className="text-sm text-muted-foreground animate-pulse py-2">
            Preparando checkout seguro de Mercado Pago...
          </p>
        ) : paymentInitPoint ? (
          <Button asChild size="lg" className="action-positive h-12 px-8 text-base font-semibold w-full sm:w-auto">
            <a href={paymentInitPoint} rel="noopener noreferrer">
              Pagar seña
            </a>
          </Button>
        ) : (
          <div className="text-xs text-muted-foreground">
            {paymentOrderError && (
              <p className="text-destructive mb-2 font-medium">
                No pudimos inicializar el checkout de Mercado Pago automáticamente.
              </p>
            )}
            <p>
              Para confirmar la reserva, deberás abonar la seña correspondiente. Encontrarás el importe y los datos para realizar la transferencia en el email que te enviamos.
            </p>
          </div>
        )}
      </div>

      <p className="confirmation-pending-copy text-muted-foreground text-sm">
        Tu turno se confirmará automáticamente en cuanto Mercado Pago acredite la seña.
      </p>
      <div className="confirmation-details">
        <div className="confirmation-request-number">Reserva #{result.requestNumber}</div>
        <dl className="summary-list">
          <div><dt>Servicio</dt><dd>{serviceFor(result.service).name}</dd></div>
          <div><dt>Barbero</dt><dd>{result.barber}</dd></div>
          <div><dt>Cuándo</dt><dd className="capitalize">{dateLabel(result.date)} · {result.time}</dd></div>
          <div><dt>Duración · total</dt><dd>{serviceFor(result.service).duration} min · {money(getEffectiveServicePrice(result.service, result.barber))}</dd></div>
          <div><dt>A nombre de</dt><dd>{result.name}</dd></div>
          {result.notes?.trim() && <div><dt>Observaciones</dt><dd className="max-w-[65%] whitespace-pre-wrap">{result.notes.trim()}</dd></div>}
        </dl>
      </div>
      <section className="confirmation-place">
        <h2 className="text-sm font-medium">Kani Barber Studio</h2>
        <p className="mt-2 text-sm text-muted-foreground">San Isidro Labrador 7 · Martínez, Provincia de Buenos Aires</p>
        <div className="confirmation-actions">
          <Button asChild className="confirmation-home action-brand" aria-label="Volver a reservar">
            <a href={homeLink}>Volver al inicio</a>
          </Button>
          <Button asChild variant="outline" className="confirmation-secondary">
            <a href="https://www.google.com/maps/place/KANI+BARBER+STUDIO/data=!4m2!3m1!1s0x0:0x48bcfe7b2ea7ba60" target="_blank" rel="noreferrer"><MapPin size={16} /> Ver ubicación</a>
          </Button>
          <Button asChild variant="outline" className="confirmation-secondary">
            <a href="https://www.instagram.com/kanibarberstudio/" target="_blank" rel="noreferrer"><Instagram size={16} /> Instagram</a>
          </Button>
        </div>
      </section>
    </main>
  );
  const titles = ['Elegí un servicio', 'Elegí un barbero', 'Elegí una fecha', 'Elegí un horario', 'Completá tus datos', 'Resumen'];
  const subtitles = ['', '', '', '', '', ''];
  const contactReady = contact.name.trim().length >= 3
    && Boolean(normalizePhone(contact.phone, phoneCountry))
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim());
  const canNext = isV2 && step === 2
    ? Boolean(date && availableDatesSet.has(date) && time && slots.includes(time) && barber && (!barberDeferred || eligibleBarbersForAvailabilityStart(availabilityStartsByDate.get(date) ?? [], date, time, serviceName, clock).includes(barber))) && !availabilityLoading
    : isFiveSteps
    ? [
        Boolean(service),
        Boolean(barber || barberDeferred),
        Boolean(date && availableDatesSet.has(date)) && !availabilityLoading,
        Boolean(time && slots.includes(time) && barber && (!barberDeferred || eligibleBarbersForAvailabilityStart(availabilityStartsByDate.get(date) ?? [], date, time, serviceName, clock).includes(barber))),
        contactReady,
      ][step]
    : [Boolean(service), Boolean(barber || barberDeferred), Boolean(date), Boolean(time && barber), contactReady, true][step];
  const today = parseDate(todayValue);
  const lastBookingDay = parseDate(bookingEndValue);
  const candidateBarbers = service && date && time && barberDeferred ? eligibleBarbersForAvailabilityStart(availabilityStartsByDate.get(date) ?? [], date, time, serviceName, clock) : [];

  useEffect(() => {
    if (isV5 && barberDeferred && time && candidateBarbers.length === 1 && barber !== candidateBarbers[0]) {
      void verifyDeferredBarberCombination(candidateBarbers[0], date, time);
    }
  }, [isV5, barberDeferred, time, date, candidateBarbers, barber, verifyDeferredBarberCombination]);

  const timeSlots = visibleSlots;
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const offset = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7;
  const StepTransition = experimentalMotion?.StepTransition;
  const StepperLens = experimentalMotion?.StepperLens;
  const MotionCardButton = experimentalMotion?.InteractiveCard;
  const stepSyncMs = experimentalMotion?.getStepTransitionDurationMs?.(transitionFromStep, step, stepDirection);
  return (
    <main className={`site-container booking-page ${isV2 ? 'booking-v2' : ''} ${isV3 ? 'booking-v3' : ''} ${isV5 ? 'booking-v5' : ''} ${isV2 && step === 2 ? 'booking-v2-datetime' : ''} ${isFiveSteps && step === 2 ? `booking-${isV5 ? 'v5' : 'v3'}-date` : ''} ${isFiveSteps && step === 3 ? `booking-${isV5 ? 'v5' : 'v3'}-time` : ''} ${(isV2 || isFiveSteps) && step === 4 ? `booking-v2-final booking-${isV5 ? 'v5' : 'v3'}-final` : ''} ${step === 5 ? 'booking-summary-page' : ''}`}>
      <div
        ref={progressRef}
        className="booking-progress"
        role={isV2 || isFiveSteps ? "group" : undefined}
        style={{
          '--progress-start': `${progressStart}px`,
          '--progress-width': `${progressWidth}px`,
          ...(stepSyncMs ? { '--lg-step-sync-ms': `${stepSyncMs}ms` } : {}),
        } as CSSProperties}
        aria-label={`Paso ${visibleStep + 1} de ${visibleSteps.length}: ${visibleSteps[visibleStep]}`}
      >
        {visibleSteps.map((name, i) => {
          const isStepComplete = (idx: number): boolean => {
            const st = stageOrder[idx] ?? idx;
            if (st === 0) return Boolean(service);
            if (st === 1) return Boolean(barber || barberDeferred);
            if (st === 2) {
              if (isV2) {
                return (
                  Boolean(
                    date &&
                      availableDatesSet.has(date) &&
                      time &&
                      slots.includes(time) &&
                      barber &&
                      (!barberDeferred ||
                        eligibleBarbersForAvailabilityStart(
                          availabilityStartsByDate.get(date) ?? [],
                          date,
                          time,
                          serviceName,
                          clock,
                        ).includes(barber)),
                  ) && !availabilityLoading
                );
              }
              return Boolean(date && availableDatesSet.has(date)) && !availabilityLoading;
            }
            if (st === 3) {
              return Boolean(
                time &&
                  slots.includes(time) &&
                  barber &&
                  (!barberDeferred ||
                    eligibleBarbersForAvailabilityStart(
                      availabilityStartsByDate.get(date) ?? [],
                      date,
                      time,
                      serviceName,
                      clock,
                    ).includes(barber)),
              );
            }
            if (st === 4) return contactReady;
            return true;
          };
          let firstMissingIdx = -1;
          for (let k = 0; k < i; k++) {
            if (!isStepComplete(k)) {
              firstMissingIdx = k;
              break;
            }
          }
          const isLocked = i > visibleStep && firstMissingIdx !== -1;
          const isReachableFuture = i > visibleStep && firstMissingIdx === -1;
          return (
          <Button
            key={name}
            variant="ghost"
            aria-disabled={isLocked || undefined}
            aria-current={i === visibleStep ? 'step' : undefined}
            onClick={() => {
              if (i > visibleStep) {
                if (firstMissingIdx !== -1) {
                  const missingStage = stageOrder[firstMissingIdx] ?? firstMissingIdx;
                  const msg =
                    missingStage === 0
                      ? 'Elegí primero un servicio.'
                      : missingStage === 1
                        ? 'Elegí primero un barbero.'
                        : missingStage === 2
                          ? 'Elegí primero una fecha.'
                          : missingStage === 3
                            ? 'Elegí primero un horario.'
                            : `Completá «${visibleSteps[firstMissingIdx]}» para avanzar.`;
                  setStepHint(msg);
                  if (stepHintTimerRef.current !== null) {
                    window.clearTimeout(stepHintTimerRef.current);
                  }
                  stepHintTimerRef.current = window.setTimeout(() => {
                    setStepHint('');
                  }, 2600);
                  return;
                }
                setStepHint('');
                if (i === visibleStep + 1) {
                  next();
                } else {
                  move(stageOrder[i] ?? 0);
                }
                return;
              }
              setStepHint('');
              move(stageOrder[i] ?? 0);
            }}
            className={i === visibleStep ? 'current' : i < visibleStep ? 'complete' : ''}
            style={
              isLocked
                ? { opacity: 0.45, cursor: 'default' }
                : isReachableFuture
                  ? { opacity: 0.9, cursor: 'pointer' }
                  : undefined
            }
          >
            {i === visibleStep && StepperLens ? (
              <StepperLens stepKey={step} previousStep={transitionFromStep} direction={stepDirection} />
            ) : null}
            <span>{i < visibleStep ? <Check size={13} /> : String(i + 1).padStart(2, '0')}</span>
            <small>{isV2 && i === 2 ? <>
              <span className="sr-only">{name}</span>
              <span className="booking-v2-step-mobile" aria-hidden="true">Fecha/Hora</span>
              <span className="booking-v2-step-desktop" aria-hidden="true">{name}</span>
            </> : name}</small>
          </Button>
          );
        })}
      </div>

      <div ref={scrollContainerRef} className="booking-scroll-content">
        <div className="booking-layout">
          <section className="min-w-0">
            {recoveryDismissedThisVisit && recoveryDraft && recoveryModalMode === 'closed' && (
              <div
                className="booking-recovery-banner mb-3 flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/50 px-3.5 py-2 text-xs text-muted-foreground backdrop-blur-md"
                role="status"
              >
                <span>Tenés una reserva sin terminar</span>
                <button
                  type="button"
                  onClick={() => setRecoveryModalMode('prompt')}
                  className="font-medium text-gold underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                >
                  Recuperar
                </button>
              </div>
            )}
            {step === 1 && recoveryBarberNotice && (
              <p role="status" className="mb-3 rounded-xl border border-border/60 bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground">
                {recoveryBarberNotice}
              </p>
            )}
            {step === 4 && recoveryBenefitNotice && (
              <p role="status" className="mb-3 rounded-xl border border-border/60 bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground">
                {recoveryBenefitNotice}
              </p>
            )}
            {(() => {
              const stepContent = (
                <>
                  <BookingStepHeading
              title={isV2 && step === 2 ? 'Elegir una fecha' : titles[step]}
              stepIndex={step}
              className={`${step === 0 ? 'booking-service-heading' : ''} ${step === 1 ? 'booking-barber-heading' : ''} ${step === 2 ? 'booking-date-heading' : ''} ${step === 3 ? 'booking-time-heading' : ''} ${step === 4 ? 'booking-contact-heading' : ''} ${step === 5 ? 'booking-summary-heading' : ''}`.trim()}
                secondary={
                step === 3 && (date || slotConflict?.requestedDate) ? (
                  <span className="booking-time-heading-date">
                    <CalendarDays size={16} />{onPaymentRequest ? <><span className="booking-v4-date-mobile">{formatV4BookingDate(date || slotConflict!.requestedDate)}</span><span className="booking-v4-date-desktop">{formatV4BookingDate(date || slotConflict!.requestedDate, true)}</span></> : isFiveSteps ? formatShortBookingDate(date || slotConflict!.requestedDate) : dateLabel(date || slotConflict!.requestedDate)}
                  </span>
                ) : undefined
              }
            />
            {subtitles[step] && <p className="mb-8 mt-3 text-muted-foreground">{subtitles[step]}</p>}

            {step === 0 && (
              <div className="booking-service-options space-y-3">
                {configuredServices.map(s => {
                  const isSelected = service === s.id;
                  const cardProps = {
                    'aria-pressed': isSelected,
                    'aria-label': `${s.name}, ${s.duration} minutos, ${money(s.price)}${isSelected ? ', seleccionado' : ''}`,
                    className: `booking-option service-option ${isSelected ? 'selected' : ''}`,
                    onClick: () => { if (service !== s.id) chooseService(s.id); },
                  };
                  const cardBody = (
                    <>
                      <span className="option-icon">
                        <span className="service-icon-mask service-icon-mask-light" style={{ maskImage: `url(${serviceIconById[s.id].light})`, WebkitMaskImage: `url(${serviceIconById[s.id].light})` }} aria-hidden="true" />
                        <span className="service-icon-mask service-icon-mask-dark" style={{ maskImage: `url(${serviceIconById[s.id].dark})`, WebkitMaskImage: `url(${serviceIconById[s.id].dark})` }} aria-hidden="true" />
                        <img className="service-icon-light" src={serviceIconById[s.id].light} alt="" aria-hidden="true" width={44} height={44} />
                        <img className="service-icon-dark" src={serviceIconById[s.id].dark} alt="" aria-hidden="true" width={44} height={44} />
                      </span>
                      <span className="booking-option-copy min-w-0 flex-1 text-left">
                        <span className="booking-option-name block text-lg font-medium">{s.name}</span>
                        <span className="booking-option-meta">
                          <span className="booking-option-duration block text-sm text-muted-foreground">{s.duration} minutos</span>
                          <span className="booking-option-price block text-base">{money(s.price)}</span>
                        </span>
                      </span>
                      <span className="selection-circle">{isSelected && <Check size={12} />}</span>
                    </>
                  );
                  return MotionCardButton ? (
                    <MotionCardButton key={s.id} {...cardProps}>{cardBody}</MotionCardButton>
                  ) : (
                    <Button key={s.id} variant="outline" {...cardProps}>{cardBody}</Button>
                  );
                })}
              </div>
            )}

            {step === 1 && (
              <div className={`booking-barber-options space-y-3${experimentalMotion && barber && !barberDeferred ? ' has-selected-barber' : ''}`}>
                {barbersLoading && <p role="status" className="text-sm text-muted-foreground">Consultando profesionales…</p>}
                {barbersError && <p role="alert" className="text-sm text-destructive">{barbersError}</p>}
                {!barbersLoading && !barbersError && !publicBarbersState.length && <p role="status" className="text-sm text-muted-foreground">No hay profesionales disponibles para reservas online.</p>}
                {publicBarbersState.map(b => {
                  const isSelected = barber === b && !barberDeferred;
                  const nextAvailability = (() => {
                    if (todayBarberSlots === null || !service) return null;
                    const fullWeekdays = [
                      'el domingo',
                      'el lunes',
                      'el martes',
                      'el miércoles',
                      'el jueves',
                      'el viernes',
                      'el sábado',
                    ];
                    const base = parseDate(todayValue);
                    for (let offset = 0; offset <= 7; offset++) {
                      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
                      const targetIso = isoDate(d);
                      const count = availabilityStartTimesForServiceDate(
                        todayBarberSlots,
                        targetIso,
                        serviceName,
                        clock,
                        b,
                      ).length;
                      if (count > 0) {
                        const dayLabel =
                          offset === 0
                            ? 'hoy'
                            : offset === 1
                              ? 'mañana'
                              : offset > 6
                                ? `el ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
                                : fullWeekdays[d.getDay()];
                        return { count, dayLabel };
                      }
                    }
                    return { count: 0, dayLabel: '' };
                  })();
                  const nextCount = nextAvailability ? nextAvailability.count : null;
                  const dotColor =
                    nextCount === null
                      ? '#9CA3AF'
                      : nextCount >= 4
                        ? '#22C55E'
                        : nextCount > 0
                          ? '#EAB308'
                          : '#EF4444';
                  const availabilityLabel =
                    todayBarberSlotsLoading && nextAvailability === null
                      ? 'Consultando…'
                      : nextAvailability === null
                        ? barberInstagramHandles[b]
                        : nextAvailability.count === 0
                          ? 'Sin turnos próx.'
                          : nextAvailability.count === 1
                            ? `1 libre ${nextAvailability.dayLabel}`
                            : `${nextAvailability.count} libres ${nextAvailability.dayLabel}`;
                  const cardProps = {
                    'aria-pressed': isSelected,
                    'aria-label': `Barbero ${b}, ${availabilityLabel}${isSelected ? ', seleccionado' : ''}`,
                    className: `booking-option ${isSelected ? 'selected' : ''}`,
                    onClick: () => { if (!isSelected) chooseBarber(b); },
                  };
                  const cardBody = (
                    <>
                      <span className={`barber-avatar avatar-${barbers.indexOf(b)}`}>{b.charAt(0)}</span>
                      <span className={`booking-option-copy flex-1 ${isV5 ? 'text-left' : 'text-center'}`}>
                        <span className="booking-barber-name block text-lg font-medium">{b}</span>
                        <span
                          className="booking-barber-handle block text-sm text-muted-foreground"
                          style={{
                            marginTop: 6,
                            whiteSpace: 'nowrap',
                            lineHeight: 1.2,
                            fontSize: '0.82rem',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '999px',
                              backgroundColor: dotColor,
                              marginRight: 6,
                              display: 'inline-block',
                              verticalAlign: 'middle',
                            }}
                          />
                          <span style={{ verticalAlign: 'middle' }}>{availabilityLabel}</span>
                        </span>
                      </span>
                      <span className="selection-circle">{isSelected && <Check size={12} />}</span>
                    </>
                  );
                  return MotionCardButton ? (
                    <MotionCardButton key={b} {...cardProps}>{cardBody}</MotionCardButton>
                  ) : (
                    <Button key={b} variant="outline" {...cardProps}>{cardBody}</Button>
                  );
                })}
                {(() => {
                  const deferProps = {
                    'aria-pressed': barberDeferred,
                    disabled: barbersLoading || !publicBarbersState.length,
                    'aria-label': isV5 ? `Cualquier barbero disponible, el sistema asignará según fecha y horario${barberDeferred ? ', seleccionado' : ''}` : "Elegir más adelante",
                    className: `booking-defer-option ${barberDeferred ? 'selected' : ''}`,
                    onClick: () => {
                      if (barberDeferred) return;
                      markMeaningfulActivity();
                      setBarber(null);
                      setBarberDeferred(true);
                      resetAvailabilityForBarberChange();
                    },
                  };
                  const deferBody = (
                    <>
                      <span className="barber-defer-mark" aria-hidden="true">{isV5 ? <Users size={18} /> : '?'}</span>
                      <span className={`booking-defer-copy booking-option-copy flex-1 ${isV5 ? 'text-left' : 'text-center'}`}>
                        <span className="block text-base font-medium">{isV5 ? 'Cualquier barbero disponible' : 'Elegir más adelante'}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{isV5 ? 'El sistema asignará según fecha y horario' : 'Elegir según fecha y horario'}</span>
                      </span>
                      <span className="selection-circle">{barberDeferred && <Check size={12} />}</span>
                    </>
                  );
                  return MotionCardButton ? (
                    <MotionCardButton {...deferProps}>{deferBody}</MotionCardButton>
                  ) : (
                    <Button variant="outline" {...deferProps}>{deferBody}</Button>
                  );
                })()}
              </div>
            )}

            <ExperimentalLayout enabled={isV2 && step === 2} className="booking-v2-date-time">
            {step === 2 && (
              <ExperimentalLayout enabled={isV2}>
              <div className="calendar-panel">
                {(() => {
                  const calendarMain = (
                    <>
                      <div className="calendar-header mb-7 flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <h2 className="capitalize">{month.toLocaleDateString('es-AR', { month: 'long' }).replace(/^./, letter => letter.toUpperCase()) + ' ' + month.getFullYear()}</h2>
                          {isV5 && availabilityLoading && (
                            <span className="calendar-loading-indicator text-xs font-normal text-muted-foreground flex items-center gap-1.5 animate-pulse" aria-live="polite">
                              <Clock3 size={13} className="animate-spin text-gold" />
                              <span>Actualizando…</span>
                            </span>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <Button variant="ghost" size="icon" aria-label="Mes anterior" disabled={month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth()} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft /></Button>
                          <Button variant="ghost" size="icon" aria-label="Mes siguiente" disabled={month.getFullYear() === lastBookingDay.getFullYear() && month.getMonth() === lastBookingDay.getMonth()} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight /></Button>
                        </div>
                      </div>
                      <div className="calendar-grid">
                        {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d, i) => <span key={i} className="calendar-weekday">{d}</span>)}
                        {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} />)}
                        {Array.from({ length: daysInMonth }, (_, i) => {
                          const day = new Date(month.getFullYear(), month.getMonth(), i + 1);
                          const value = isoDate(day);
                          const isWithinBookingWindow = value >= todayValue && value <= bookingEndValue;
                          const disabled = availabilityLoading || !service || !availabilityBarber && !barberDeferred || !isWithinBookingWindow || (!isBookingDate(value, todayValue, bookingEndValue) && !availableDatesSet.has(value)) || !availableDatesSet.has(value);
                          const isToday = value === todayValue;
                          const ariaLabel = isToday
                            ? `Hoy, ${dateLabel(value)}${disabled ? ', sin turnos' : ''}${date === value ? ', seleccionado' : ''}`
                            : `${dateLabel(value)}${disabled ? ', sin turnos' : ''}${date === value ? ', seleccionado' : ''}`;
                          const dayProps = {
                            className: `calendar-day ${date === value ? 'selected' : ''} ${isToday ? 'today' : ''}`,
                            disabled,
                            'aria-label': ariaLabel,
                            'aria-pressed': date === value,
                            onClick: () => { markMeaningfulActivity(); if (isV2) { revealTimesRef.current = true; setDateSelection(current => current + 1); } if (date !== value) { deferredVerifySeqRef.current++; setSlotConflict(null); setPendingAppointment(null); setDate(value); setTime(''); if (barberDeferred) setBarber(null); } },
                          };
                          return MotionCardButton ? (
                            <MotionCardButton key={value} tapScale={0.94} data-past={value < todayValue ? 'true' : undefined} {...dayProps}>
                              {i + 1}
                            </MotionCardButton>
                          ) : (
                            <Button key={value} variant="ghost" {...dayProps}>
                              {i + 1}
                            </Button>
                          );
                        })}
                      </div>
                    </>
                  );
                  return experimentalMotion ? (
                    <div className="calendar-glass-card">{calendarMain}</div>
                  ) : (
                    calendarMain
                  );
                })()}
                {availabilityError && <p role="alert" className="mt-5 text-destructive">{availabilityError}</p>}
                {!availabilityLoading && !availabilityError && availableDates.length === 0 && (barber || barberDeferred) && (
                  <p role="status" className="calendar-no-availability mt-4 p-3 rounded-md bg-muted/60 text-center text-xs text-muted-foreground">
                    No encontramos turnos disponibles para los próximos días con esta combinación. Probá cambiando de barbero o servicio.
                  </p>
                )}
                {!availabilityLoading && !availabilityError && availableDates.length > 0 && date && !availableDatesSet.has(date) && (barber || barberDeferred) && (
                  <p role="status" className="calendar-no-availability mt-4 p-3 rounded-md bg-muted/60 text-center text-xs text-muted-foreground">
                    La fecha seleccionada no tiene horarios disponibles para este barbero. Elegí otra fecha.
                  </p>
                )}
                {!isV2 && (
                  <div className="calendar-footer-info mt-6 space-y-2">
                    {(() => {
                      const hasSelectedDate = Boolean(date && service && !availabilityLoading);
                      const daySlotsCount = hasSelectedDate ? slots.length : null;
                      const dayDotColor =
                        daySlotsCount === null
                          ? '#C8A96B'
                          : daySlotsCount >= 4
                            ? '#22C55E'
                            : daySlotsCount > 0
                              ? '#EAB308'
                              : '#EF4444';
                      return (
                        <p className="calendar-note flex items-center gap-2.5 text-sm">
                          <span
                            className="calendar-availability-dot"
                            aria-hidden="true"
                            style={{
                              width: 9,
                              height: 9,
                              borderRadius: '999px',
                              backgroundColor: dayDotColor,
                              flexShrink: 0,
                              display: 'inline-block',
                            }}
                          />
                          {daySlotsCount !== null ? (
                            <span>
                              {daySlotsCount === 0 ? (
                                <>
                                  <strong className="font-semibold">Sin turnos</strong> para esta fecha · probá otro día.
                                </>
                              ) : daySlotsCount === 1 ? (
                                <>
                                  <strong className="font-semibold">1 turno libre</strong> · ¡último lugar!
                                </>
                              ) : daySlotsCount <= 3 ? (
                                <>
                                  <strong className="font-semibold">{daySlotsCount} turnos libres</strong> · ¡quedan pocos!
                                </>
                              ) : (
                                <>
                                  <strong className="font-semibold">{daySlotsCount} turnos libres</strong> para esta fecha.
                                </>
                              )}
                            </span>
                          ) : (
                            <span>
                              Atendemos de lunes a {onPaymentRequest ? 'sábados' : 'sábado'} de 10 a 20 hs.
                            </span>
                          )}
                        </p>
                      );
                    })()}
                    {isV5 && (
                      <div className="calendar-legend flex items-center gap-4 text-xs text-muted-foreground pt-1">
                        <span className="flex items-center gap-1.5"><span className="legend-indicator today-indicator" aria-hidden="true" /> Hoy</span>
                        <span className="flex items-center gap-1.5"><span className="legend-indicator selected-indicator" aria-hidden="true" /> Seleccionado</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
              </ExperimentalLayout>
            )}

            {(step === 3 || isV2 && step === 2 && (date || Boolean(slotConflict))) && (
              <div ref={timeSectionRef} className={isV2 ? 'booking-v2-times' : isFiveSteps ? `booking-${isV5 ? 'v5' : 'v3'}-times` : undefined} aria-busy={availabilityLoading || availabilityRefreshing}>
                {isV2 && !slotConflict && <h2 className="booking-v2-choice-title">Elegir un horario</h2>}
                {slotConflict ? (
                  <BookingSlotUnavailableRecovery
                    recovery={slotConflict}
                    serviceName={selected?.name ?? (service ? serviceFor(service).name : '')}
                    serviceDurationMinutes={selected?.duration}
                    formattedDate={formatV4BookingDate(slotConflict.requestedDate, true)}
                    onSelectAlternative={handleSelectAlternativeTime}
                    onChooseAnotherTime={() => {
                      setSlotConflict(null);
                      setError('');
                    }}
                    onEditDate={!isV2 ? () => { void refreshAvailabilityNow(availabilityBarber).catch(() => {}); move(2); } : undefined}
                    onEditBarber={() => move(1)}
                  />
                ) : (
                  <>
                    <BookingTimeSelection
                      slots={timeSlots}
                      selectedTime={time}
                      onSelectTime={selectedSlot => {
                        if (selectedSlot === time) return;
                        markMeaningfulActivity();
                        deferredVerifySeqRef.current++;
                        setTime(selectedSlot);
                        setPendingAppointment(null);
                        setError('');
                        if (barberDeferred) {
                          setBarber(null);
                          scrollAfterTimeSelectRef.current = true;
                        }
                      }}
                      availabilityLoading={availabilityLoading}
                      availabilityRefreshing={availabilityRefreshing}
                      availabilityError={availabilityError}
                      serviceName={selected?.name ?? (service ? serviceFor(service).name : '')}
                      serviceDurationMinutes={selected?.duration}
                      barberLabel={barber ?? undefined}
                      barberDeferred={barberDeferred}
                      onEditBarber={() => move(1)}
                      onEditDate={!isV2 ? () => { void refreshAvailabilityNow(availabilityBarber).catch(() => {}); move(2); } : undefined}
                      useGroupRole={isV2 || isFiveSteps}
                      showExtendedEmptyActions={!isV2}
                      interactiveCard={MotionCardButton}
                    />
                    {barberDeferred && time && (
                      <div ref={barberSectionRef} className="barber-choice-inline mt-4 pt-3 border-t border-border/40">
                        <h2 className={isV2 ? "booking-v2-choice-title" : "text-sm font-medium mb-2.5 text-foreground"}>
                          {candidateBarbers.length === 1 ? `Barbero asignado para las ${time} hs:` : `¿Quién te va a atender a las ${time} hs?`}
                        </h2>
                        <div className="barber-choice-list flex flex-wrap gap-2" data-barbers-count={candidateBarbers.length}>
                          {candidateBarbers.map(candidate => (
                            <Button
                              key={candidate}
                              variant="outline"
                              aria-pressed={barber === candidate}
                              aria-label={`Barbero ${candidate}${barber === candidate ? ', seleccionado' : ''}`}
                              className={`booking-candidate-barber-btn ${barber === candidate ? 'selected' : ''}`}
                              onClick={() => {
                                if (barber !== candidate) {
                                  void verifyDeferredBarberCombination(candidate, date, time);
                                }
                              }}
                            >
                              <span className="candidate-name">{candidate}</span>
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                    {availabilityError && <p role="alert" className="py-3 text-sm text-destructive">{availabilityError}</p>}
                  </>
                )}
              </div>
            )}

            </ExperimentalLayout>

            <ExperimentalLayout enabled={(isV2 || isFiveSteps) && step === 4} className="booking-v2-final-layout">
            {step === 4 && (
              <form ref={formRef} className="booking-contact-form space-y-3" onSubmit={e => { e.preventDefault(); if (isV1) next(); }}>
                <label className="field-label">
                  <span>Nombre y apellido <span className="field-required text-gold" aria-hidden="true">*</span></span>
                  <span className={`field-control ${statusFor('name')}`}>
                    <Input
                      name="name"
                      required
                      minLength={3}
                      autoComplete="name"
                      autoCapitalize="words"
                      spellCheck="false"
                      value={contact.name}
                      onBlur={() => markTouched('name')}
                      onChange={e => { markMeaningfulActivity(); setContact({ ...contact, name: e.target.value }); }}
                      placeholder="Tu nombre completo"
                      aria-invalid={statusFor('name') === 'invalid'}
                      aria-describedby={statusFor('name') === 'invalid' ? 'name-error' : undefined}
                    />
                    {feedbackFor('name')}
                  </span>
                  {statusFor('name') === 'invalid' && (
                    <span id="name-error" className="field-validation-message" role="alert">
                      {fieldMessage('name')}
                    </span>
                  )}
                </label>
                <label className="field-label" htmlFor={isV2 || isFiveSteps ? "booking-v2-phone" : undefined}>
                  <span>Celular <span className="field-required text-gold" aria-hidden="true">*</span></span>
                  <Suspense fallback={<div className="h-12 w-full animate-pulse rounded-md bg-muted" />}>
                    <PhoneInput
                      id={isV2 || isFiveSteps ? "booking-v2-phone" : undefined}
                      name="phone"
                      required
                      value={contact.phone}
                      country={phoneCountry}
                      onCountryChange={nextCountry => { markMeaningfulActivity(); setPhoneCountry(nextCountry); }}
                      onChange={val => { markMeaningfulActivity(); setContact(current => ({ ...current, phone: val })); }}
                      onBlur={() => markTouched('phone')}
                      controlClassName={statusFor('phone')}
                      feedback={feedbackFor('phone')}
                      aria-invalid={statusFor('phone') === 'invalid'}
                      aria-describedby={statusFor('phone') === 'invalid' ? 'phone-error' : undefined}
                    />
                  </Suspense>
                  {statusFor('phone') === 'invalid' && (
                    <span id="phone-error" className="field-validation-message" role="alert">
                      {fieldMessage('phone')}
                    </span>
                  )}
                </label>
                <label className="field-label">
                  <span>Email <span className="field-required text-gold" aria-hidden="true">*</span></span>
                  <span className={`field-control ${statusFor('email')}`}>
                    <Input
                      name="email"
                      type="email"
                      required
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck="false"
                      inputMode="email"
                      value={contact.email}
                      onBlur={() => markTouched('email')}
                      onChange={e => { markMeaningfulActivity(); setContact({ ...contact, email: e.target.value }); }}
                      placeholder="nombre@email.com"
                      aria-invalid={statusFor('email') === 'invalid'}
                      aria-describedby={statusFor('email') === 'invalid' ? 'email-error' : undefined}
                    />
                    {feedbackFor('email')}
                  </span>
                  {statusFor('email') === 'invalid' && (
                    <span id="email-error" className="field-validation-message" role="alert">
                      {fieldMessage('email')}
                    </span>
                  )}
                </label>
                <div className="booking-discount-field">
                  <div className="flex items-center justify-between">
                    <label htmlFor="booking-discount-code" className="text-xs sm:text-sm font-medium">
                      Código de descuento <span className="text-xs font-normal text-muted-foreground">(opcional)</span>
                    </label>
                  </div>

                  {!appliedBenefit ? (
                    <div className="discount-input-row mt-2 flex items-stretch gap-2.5 w-full">
                      <span className={`field-control flex-1 min-w-0 ${benefitErrorMessage ? 'invalid' : ''}`}>
                        <Input
                          id="booking-discount-code"
                          type="text"
                          autoCapitalize="characters"
                          autoCorrect="off"
                          spellCheck="false"
                          placeholder="KANI-XXXX-XXXX-XXXX"
                          value={benefitCodeInput}
                          disabled={!isLiquidBooking && benefitValidationLoading}
                          onChange={(e) => {
                            if (benefitDebounceTimerRef.current) {
                              clearTimeout(benefitDebounceTimerRef.current);
                              benefitDebounceTimerRef.current = null;
                            }
                            benefitValidationSeqRef.current += 1;
                            benefitValidationPromiseRef.current = null;
                            setBenefitValidationLoading(false);
                            setBenefitCodeInput(e.target.value.toUpperCase());
                            setBenefitErrorMessage(null);
                            setBypassedInvalidCode(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void applyBenefitCode();
                            }
                          }}
                          aria-invalid={Boolean(benefitErrorMessage)}
                          aria-describedby={benefitErrorMessage ? 'benefit-code-error' : undefined}
                          className="discount-input font-mono tracking-wider text-xs sm:text-sm uppercase h-11 min-h-[44px] max-h-[44px] m-0"
                        />
                        {benefitErrorMessage && (
                          <span className="field-validation-icon invalid" aria-hidden="true">
                            <CircleAlert size={14} />
                          </span>
                        )}
                      </span>
                      <Button
                        type="button"
                        onClick={applyBenefitCode}
                        disabled={!benefitCodeInput.trim() || benefitValidationLoading}
                        className="discount-apply-button h-11 min-h-[44px] max-h-[44px] m-0 px-4 font-semibold text-xs sm:text-sm shrink-0 inline-flex items-center justify-center text-center leading-none"
                      >
                        {benefitValidationLoading ? (
                          <span className="inline-flex items-center justify-center gap-1.5 leading-none">
                            <Loader2 size={15} className="animate-spin shrink-0" />
                            <span>Aplicando…</span>
                          </span>
                        ) : (
                          'Aplicar'
                        )}
                      </Button>
                    </div>
                  ) : isLiquidBooking ? (
                    <div
                      className="discount-applied-card mt-2.5 flex items-center justify-between gap-3 rounded-xl p-3 sm:p-3.5"
                      role="status"
                      aria-live="polite"
                    >
                      <div className="discount-applied-main flex items-center gap-2.5 min-w-0">
                        <span className="discount-applied-icon" aria-hidden="true">
                          <Tag size={15} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="discount-applied-header flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                            <span className="discount-applied-code font-mono font-semibold text-xs sm:text-sm tracking-wider truncate">
                              {appliedBenefit.code}
                            </span>
                            <span className="discount-applied-pill inline-flex items-center gap-1">
                              <Check size={11} aria-hidden="true" />
                              <span>Aplicado</span>
                            </span>
                          </div>
                          <span className="discount-applied-label text-xs block truncate mt-0.5">
                            {appliedBenefit.label}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={removeBenefitCode}
                        className="discount-remove-button min-h-[44px] h-11 px-3.5 text-xs font-medium transition-colors shrink-0"
                      >
                        Quitar
                      </Button>
                    </div>
                  ) : (
                    <div className="discount-applied-card mt-2.5 flex items-center justify-between gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 sm:p-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <Tag size={15} className="text-emerald-400 shrink-0" />
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-xs sm:text-sm text-emerald-400 block tracking-wider truncate">
                            {appliedBenefit.code}
                          </span>
                          <span className="text-[11px] sm:text-xs text-muted-foreground block truncate">
                            {appliedBenefit.label}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={removeBenefitCode}
                        className="discount-remove-button min-h-[44px] h-11 px-3.5 text-xs font-medium text-muted-foreground hover:text-destructive hover:border-destructive/40 transition-colors shrink-0"
                      >
                        Quitar
                      </Button>
                    </div>
                  )}

                  {!isLiquidBooking && successAlertVisible && (
                    <div
                      role="status"
                      aria-live="polite"
                      onClick={() => setSuccessAlertVisible(false)}
                      className="discount-success-banner mt-2 flex items-center justify-between gap-2 rounded-md bg-emerald-500/15 border border-emerald-500/40 px-3 py-2 text-emerald-400 text-xs sm:text-sm cursor-pointer transition-opacity duration-300"
                    >
                      <div className="flex items-center gap-2">
                        <Check size={16} className="text-emerald-400 shrink-0" />
                        <span className="font-medium">Código aplicado correctamente.</span>
                      </div>
                      <button
                        type="button"
                        aria-label="Cerrar aviso"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSuccessAlertVisible(false);
                        }}
                        className="p-1 text-emerald-400 hover:text-emerald-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400 rounded"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}

                  {benefitErrorMessage && (
                    <div className="discount-error-feedback mt-1.5">
                      <span
                        id="benefit-code-error"
                        role="alert"
                        aria-live="polite"
                        className="field-validation-message"
                      >
                        {benefitErrorMessage}
                      </span>
                      {isLiquidBooking && (
                        <div className="discount-error-actions flex flex-wrap items-center gap-2 mt-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={removeBenefitCode}
                            className="discount-error-action-btn discount-error-remove-btn"
                          >
                            Quitar
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              if (normalizedBenefitInput) {
                                setBypassedInvalidCode(normalizedBenefitInput);
                              }
                              setBenefitErrorMessage(null);
                              void submit({ bypassInvalidBenefit: true });
                            }}
                            className="discount-error-action-btn discount-error-continue-btn"
                          >
                            Continuar sin descuento
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  {!benefitErrorMessage && hasBypassedInvalidCode && !appliedBenefit && (
                    <p className="discount-bypass-note mt-1.5 text-xs" role="status">
                      Se aplicará el importe normal sin descuento. Podés corregir o{' '}
                      <button
                        type="button"
                        onClick={removeBenefitCode}
                        className="discount-bypass-clear-link underline underline-offset-2 font-medium"
                      >
                        quitar el código
                      </button>
                      .
                    </p>
                  )}
                </div>
                {isV1 && <Button type="submit" hidden className="hidden" tabIndex={-1}>Continuar</Button>}
              </form>
            )}

            {(step === 5 || (isV2 || isFiveSteps) && step === 4) && (
              <div className="booking-summary-cards space-y-2 sm:space-y-3.5">
                {appliedBenefit && !isLiquidBooking && (
                  <div className="booking-summary-card booking-benefit-badge rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Tag size={14} className="text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-mono text-xs font-bold text-emerald-400 tracking-wider truncate block">
                          {appliedBenefit.code}
                        </span>
                        <span className="text-[11px] text-muted-foreground truncate block">
                          {appliedBenefit.label}
                        </span>
                      </div>
                    </div>
                    <span className="text-xs text-emerald-500 font-medium flex items-center gap-1 shrink-0">
                      <Check size={12} /> Aplicado
                    </span>
                  </div>
                )}
                {/* Aceptación obligatoria (arriba del resumen para que no quede fuera de vista al desplegar) */}
                <label
                  className="booking-summary-card booking-summary-legal-disclaimer flex items-center gap-3 text-xs text-muted-foreground text-left leading-snug cursor-pointer select-none"
                  style={{ padding: '9px 14px', marginTop: 0, marginBottom: 0 }}
                >
                  <input
                    id="booking-terms-checkbox"
                    type="checkbox"
                    checked={termsAccepted}
                    onChange={(event) => {
                      setTermsAccepted(event.target.checked);
                      if (event.target.checked) setStepHint('');
                    }}
                    required
                    className="h-[18px] w-[18px] shrink-0 rounded border border-border accent-[#B99A5B] cursor-pointer"
                  />
                  <span>
                    Al confirmar tu reserva, aceptás nuestros{' '}
                    <a
                      href={isOldClassic ? '/terminos-y-condiciones-old' : '/terminos-y-condiciones'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-foreground text-gold font-medium transition-colors"
                    >
                      Términos y Condiciones
                    </a>{' '}
                    y{' '}
                    <a
                      href={isOldClassic ? '/politica-de-privacidad-old' : '/politica-de-privacidad'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-foreground text-gold font-medium transition-colors"
                    >
                      Política de Privacidad
                    </a>.
                  </span>
                </label>

                {/* Card 1: Datos personales compactada */}
                {isV1 && <section className="booking-summary-card summary-client-card" aria-label="Datos personales">
                  <div className="summary-card-header flex items-center justify-between gap-3">
                    <h2 className="summary-client-name text-sm sm:text-base font-semibold text-foreground tracking-tight">{contact.name}</h2>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="summary-edit-button text-gold hover:text-gold/80 h-auto p-0 font-medium text-xs sm:text-sm"
                      onClick={() => move(4)}
                      aria-label="Editar datos de contacto"
                    >
                      Editar
                    </Button>
                  </div>
                  <div className="summary-client-details mt-1.5 flex flex-col gap-1 text-xs sm:text-sm text-muted-foreground">
                    <p className="summary-client-email break-all">{contact.email}</p>
                    <p className="summary-client-phone">{contact.phone}</p>
                  </div>
                </section>}

                <ExperimentalLayout enabled={isV2 || isFiveSteps} className="booking-summary-card booking-v2-unified-summary">
                <button
                  type="button"
                  onClick={() => setSummaryExpanded((prev) => !prev)}
                  aria-expanded={summaryExpanded}
                  aria-controls="booking-summary-collapsible-content"
                  className="booking-summary-toggle w-full flex items-center justify-between gap-3 text-left cursor-pointer lg:cursor-default lg:pointer-events-none"
                >
                  <span className="flex items-baseline gap-2 min-w-0">
                    <span className="text-xs sm:text-sm font-semibold text-foreground tracking-tight">
                      Resumen del turno
                    </span>
                    {!summaryExpanded && (
                      <span className="text-[11px] sm:text-xs text-muted-foreground truncate lg:hidden">
                        {money(appliedBenefit ? appliedBenefit.finalPriceArs : effectiveServicePrice)}
                        {appliedBenefit?.type === 'NO_DEPOSIT'
                          ? ' · Sin seña'
                          : appliedBenefit?.type === 'FREE_SERVICE'
                            ? ' · Bonificado'
                            : ` · Seña ${money(depositArs)}`}
                      </span>
                    )}
                  </span>
                  <ChevronDown
                    size={16}
                    aria-hidden="true"
                    className="shrink-0 text-muted-foreground transition-transform duration-200 lg:hidden"
                    style={{ transform: summaryExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}
                  />
                </button>

                <div
                  id="booking-summary-collapsible-content"
                  className={`booking-summary-collapsible-body ${summaryExpanded ? 'block' : 'hidden lg:block'}`}
                >
                {/* Card 2: Datos del turno compactada */}
                <section className={`${isV2 || isFiveSteps ? '' : 'booking-summary-card '}summary-appointment-card`} aria-label="Datos del turno">
                  <dl className="summary-details-list flex flex-col gap-1.5 sm:gap-2.5 text-xs sm:text-sm">
                    <div className="summary-detail-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-detail-label text-muted-foreground">Servicio</dt>
                      <dd className="summary-detail-value font-medium text-foreground text-right">{selected?.name}</dd>
                    </div>
                    <div className="summary-detail-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-detail-label text-muted-foreground">Barbero</dt>
                      <dd className="summary-detail-value font-medium text-foreground text-right">{barber}</dd>
                    </div>
                    <div className="summary-detail-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-detail-label text-muted-foreground">Fecha</dt>
                      <dd className="summary-detail-value font-medium text-foreground text-right capitalize">{isFiveSteps ? formatShortBookingDate(date) : dateLabel(date)}</dd>
                    </div>
                    <div className="summary-detail-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-detail-label text-muted-foreground">Horario</dt>
                      <dd className="summary-detail-value font-medium text-foreground text-right">{isV2 || isFiveSteps ? time : <>{time} · {selected?.duration} min</>}</dd>
                    </div>
                    {isV1 && contact.notes.trim() && (
                      <div className="summary-detail-row flex justify-between items-baseline gap-3 sm:gap-4">
                        <dt className="summary-detail-label text-muted-foreground">Observaciones</dt>
                        <dd className="summary-detail-value text-foreground text-right max-w-[65%] whitespace-pre-wrap">{contact.notes.trim()}</dd>
                      </div>
                    )}
                  </dl>
                </section>

                {/* Card 3: Card de importes compactada con desglose inmutable */}
                <section className={`${isV2 || isFiveSteps ? '' : 'booking-summary-card '}summary-pricing-card`} aria-label="Importes">
                  <dl className="summary-pricing-list flex flex-col gap-1.5 sm:gap-2.5 text-xs sm:text-sm">
                    <div className="summary-pricing-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-pricing-label text-muted-foreground">
                        {appliedBenefit ? 'Precio original del servicio' : 'Precio total del servicio'}
                      </dt>
                      <dd className="summary-pricing-value font-semibold text-foreground text-right">
                        {money(appliedBenefit ? appliedBenefit.originalPriceArs : effectiveServicePrice)}
                      </dd>
                    </div>

                    {appliedBenefit && appliedBenefit.discountAmountArs > 0 && (
                      <div className={`summary-pricing-row flex justify-between items-baseline gap-3 sm:gap-4 ${isLiquidBooking ? 'summary-discount-row' : 'text-emerald-500'}`}>
                        <dt className="summary-pricing-label font-medium">Descuento ({appliedBenefit.label})</dt>
                        <dd className="summary-pricing-value font-semibold text-right">
                          −{money(appliedBenefit.discountAmountArs)}
                        </dd>
                      </div>
                    )}

                    {appliedBenefit && (
                      <div className="summary-pricing-row flex justify-between items-baseline gap-3 sm:gap-4">
                        <dt className="summary-pricing-label text-muted-foreground">Total final</dt>
                        <dd className="summary-pricing-value font-semibold text-foreground text-right">
                          {money(appliedBenefit.finalPriceArs)}
                        </dd>
                      </div>
                    )}

                    <div className="summary-pricing-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-pricing-label text-muted-foreground">
                        {appliedBenefit?.type === 'NO_DEPOSIT' ? 'Seña online' : 'Importe de la seña'}
                      </dt>
                      <dd className="summary-pricing-value font-semibold text-gold text-right">
                        {appliedBenefit?.type === 'NO_DEPOSIT' ? 'No requerida ($0)' : money(depositArs)}
                      </dd>
                    </div>

                    <div className="summary-pricing-row flex justify-between items-baseline gap-3 sm:gap-4">
                      <dt className="summary-pricing-label text-muted-foreground">Saldo a pagar en el local</dt>
                      <dd className="summary-pricing-value font-semibold text-foreground text-right">
                        {money(remainingPaymentArs)}
                      </dd>
                    </div>
                  </dl>

                  {appliedBenefit?.type === 'NO_DEPOSIT' && (
                    <p className="summary-payment-note mt-2 text-xs text-muted-foreground">
                      Reserva sin seña. Abonás el total de {money(remainingPaymentArs)} en el local.
                    </p>
                  )}
                  {appliedBenefit?.type === 'FREE_SERVICE' && (
                    <p className={`summary-payment-note mt-2 text-xs font-medium ${isLiquidBooking ? 'summary-free-service-note' : 'text-emerald-400'}`}>
                      Servicio 100% bonificado. Total a abonar: $0.
                    </p>
                  )}
                  {!appliedBenefit && remainingPaymentArs === 0 && (
                    <p className="summary-payment-note mt-1.5 text-xs text-muted-foreground">La seña cubre el total del servicio.</p>
                  )}
                </section>
                <div
                  className="booking-summary-policy-inline mt-3 pt-3 border-t border-[var(--lg-glass-border-subtle,rgba(255,255,255,0.14))] flex items-start gap-2 text-[11.5px] sm:text-xs"
                  role="note"
                >
                  <CircleAlert size={14} className="shrink-0 text-gold mt-0.5" aria-hidden="true" />
                  <p className="m-0 leading-relaxed">
                    <span className="lg:hidden">
                      Cancelar con <strong>≤ 2 hs</strong> o faltar genera saldo pendiente.
                    </span>
                    <span className="hidden lg:inline">
                      Si cancelás con <strong>2 horas o menos de anticipación</strong> o no asistís, se genera un saldo pendiente por el valor restante del servicio.
                    </span>
                  </p>
                </div>
                </div>

                </ExperimentalLayout>

                {/* 4. Aviso de reserva pendiente en container propio */}
                <div className="booking-summary-card summary-pending-notice summary-card-notice flex items-center gap-2.5 text-xs sm:text-sm" role="note">
                  <Clock3 size={15} className="shrink-0" aria-hidden="true" />
                  <p className="m-0 leading-normal">{appliedBenefit?.skipOnlinePayment ? "Tu turno se confirma directamente. No requiere pago de seña online." : "Tu turno se confirma cuando se acredita la seña."}</p>
                </div>

                <p className="booking-datos-whatsapp-help text-xs text-muted-foreground mt-2 px-1 text-left leading-relaxed">
                  ¿Tenés alguna duda con la seña?{' '}
                  <a
                    href={`${KANI_PUBLIC_WHATSAPP_URL}?text=${encodeURIComponent('Hola, tengo una consulta sobre la seña de mi turno.')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2 hover:text-foreground text-gold font-medium transition-colors"
                  >
                    Escribinos por WhatsApp
                  </a>
                </p>
              </div>
            )}

            </ExperimentalLayout>

            {step === 0 && (
              <p className="booking-deposit-notice" role="note">
                <Coffee size={16} aria-hidden="true" />
                <span className="hidden sm:inline">Tu servicio incluye lavado de cabello y una bebida de cortesía para disfrutar de tu visita a Kani.</span>
                <span className="sm:hidden">Tu servicio incluye lavado de cabello y una bebida de cortesía para disfrutar de tu visita.</span>
              </p>
            )}
            {paymentNotice && (step === 5 || ((isV2 || isFiveSteps) && step === 4)) && (
              <div className="mt-4">{paymentNotice}</div>
            )}
            {error && !slotConflict && <p role="alert" className="mt-5 text-destructive">{error}</p>}
                </>
              );
              return StepTransition ? (
                <StepTransition stepKey={step} previousStep={transitionFromStep} direction={stepDirection}>
                  {stepContent}
                </StepTransition>
              ) : (
                stepContent
              );
            })()}
          </section>
        </div>
      </div>

      {stepHint && (
        <div
          role="status"
          aria-live="polite"
          className="booking-step-hint-toast"
        >
          <span className="booking-step-hint-dot" aria-hidden="true">!</span>
          <span>{stepHint}</span>
        </div>
      )}
      {(!slotConflict || isV2 || step !== 3) && (
        <div ref={ctaRef} className="booking-cta" aria-hidden={mobileMenuOpen || undefined} inert={mobileMenuOpen} style={mobileMenuOpen ? { visibility: 'hidden' } : undefined}>
          <div className={`booking-cta-inner flex items-center ${step === 0 ? 'booking-cta-inner--single' : ''}`.trim()}>
            {step > 0 && (MotionCardButton ? (
              <MotionCardButton tapScale={0.986} className="booking-back-button" onClick={() => move(isV2 && step === 4 ? 2 : step - 1)} disabled={submitting}>
                <ArrowLeft size={14} aria-hidden="true" /> Volver
              </MotionCardButton>
            ) : (
              <Button variant="outline" className="booking-back-button" onClick={() => move(isV2 && step === 4 ? 2 : step - 1)} disabled={submitting}>
                <ArrowLeft size={14} aria-hidden="true" /> Volver
              </Button>
            ))}
            {(() => {
              const isFinalStep = step === 5 || (isV2 || isFiveSteps) && step === 4;
              const nextDisabled = (hasActivePaymentAttempt ? false : !canNext) || submitting || isPaymentChecking;
              const nextLabel = isFinalStep
                ? (isPaymentChecking
                    ? 'Comprobando pago…'
                    : submitting
                    ? (benefitValidationLoading
                        ? 'Validando descuento…'
                        : appliedBenefit?.skipOnlinePayment
                        ? 'Confirmando reserva…'
                        : 'Preparando pago seguro…')
                    : appliedBenefit?.skipOnlinePayment
                    ? 'Reservar turno'
                    : paymentActionLabel ?? (isV5 ? `Pagar seña ${money(depositArs)}` : 'Pagar seña'))
                : 'Continuar';
              const nextHandler = isFinalStep
                ? () => {
                    if (!hasActivePaymentAttempt && !termsAccepted) {
                      setStepHint('Marcá la casilla de Términos y Condiciones para continuar.');
                      if (stepHintTimerRef.current !== null) {
                        window.clearTimeout(stepHintTimerRef.current);
                      }
                      stepHintTimerRef.current = window.setTimeout(() => {
                        setStepHint('');
                      }, 3200);
                      const termsEl = document.getElementById('booking-terms-checkbox');
                      termsEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      termsEl?.focus();
                      return;
                    }
                    if (isLiquidBooking && readConfirmationSoundEnabled()) {
                      unlockConfirmationAudio();
                    }
                    void submit();
                  }
                : next;
              return MotionCardButton ? (
                <MotionCardButton tapScale={0.986} disabled={nextDisabled} className="action-positive booking-next-button h-12 px-6" onClick={nextHandler}>
                  {nextLabel}
                </MotionCardButton>
              ) : (
                <Button disabled={nextDisabled} className="action-positive booking-next-button h-12 px-6" onClick={nextHandler}>
                  {nextLabel}
                </Button>
              );
            })()}
          </div>
        </div>
      )}
      <BookingRecoveryModal
        mode={recoveryModalMode}
        draft={recoveryDraft}
        errorMessage={recoveryErrorMessage}
        onContinue={() => {
          if (recoveryDraft) void resumeDraftWithBackendCheck(recoveryDraft);
        }}
        onStartOver={handleStartOverFromRecovery}
        onDismiss={handleDismissRecovery}
        onChooseAnotherTime={handleChooseAnotherTimeFromRecovery}
        onRetry={() => {
          if (recoveryDraft) void resumeDraftWithBackendCheck(recoveryDraft);
        }}
      />
    </main>
  );
}
