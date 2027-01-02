import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, CircleAlert, Clock, Copy, HelpCircle, Instagram, Loader2, MapPin, X } from 'lucide-react';
import { Booking, getBenefitErrorCode, mapBenefitErrorMessage, type BookingPaymentDraft } from '@/components/kani/booking';
import { clearBookingDraft } from '@/lib/kani-booking-draft';
import { validateBenefitCodeQuoteFn } from '@/lib/kani-benefit-codes.functions';
import { normalizeBenefitCode, type BenefitQuote } from '@/lib/kani-benefit-codes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { preparePaywayCheckoutFn, payPaywayDepositFn, checkPaywayPaymentStatusFn, releaseUnpaidBookingHoldFn } from '@/lib/kani-payway.functions';
import { checkTaloPaymentStatusFn, prepareTaloCheckoutFn } from '@/lib/kani-talo.functions';
import type { TaloPrepareResult } from '@/lib/kani-talo';
import { createBookingOrderFn, getAppointmentPaymentStatusFn } from '@/lib/kani-mercadopago.functions';
import { createRealAppointment, appointmentErrorMessage } from '@/lib/kani-appointments';
import { resolveBookingPaymentGateway, supportsTaloTransfer } from '@/lib/kani-payment-routing';
import { PaywayTokenizationError, tokenizePaywayForm } from '@/lib/kani-payway.browser';
import { describePaywayRejectionReason, formatUserErrorWithCode, PAYWAY_MESSAGES, type PaywayCheckout, type PaywayDraft, type PaywayResult } from '@/lib/kani-payway';
import { isAvailabilityConflictError, SlotUnavailableConflictError } from '@/lib/kani-booking-slots';
import { readConfiguredServices, type ConfiguredService } from '@/lib/kani-availability';
import { dateLabel, money, services, type Barber } from '@/lib/kani-model';
import {
  detectCardNetwork,
  formatCardPan,
  formatDni,
  getYearOptions,
  hasCreditAndDebitOptions,
  MONTH_OPTIONS,
  normalizeCardholderName,
  validateCardholder,
  validateCvv,
  validateDni,
  validateExpiry,
  validatePan,
  type CardFundingType,
} from '@/lib/kani-card-validation';
import { KANI_MAPS_URL, KANI_MAPS_EMBED_URL } from '@/lib/kani-constants';
import { BookingConfirmedScreen } from '@/components/kani/booking-confirmed-screen';
import {
  BookingConfirmationStatusView,
  type SmartConfirmationErrorKind,
  type SmartConfirmationPhase,
} from './booking-confirmation-modal';
import { CardBrandBadge } from './card-brand-badges';
import type { LiquidGlassMotionAdapter } from './liquid-glass-motion.types';
import { isLiquidGlassPath } from './liquid-glass-shell';
import {
  playConfirmationChime,
  readConfirmationSoundEnabled,
  unlockConfirmationAudio,
} from './liquid-glass-feedback';

const PROLONGED_CONFIRMATION_DELAY_MS = 4500;

function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = String((err as any)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('aborted') ||
    msg.includes('err_internet') ||
    msg.includes('load failed')
  );
}

const CONFIRMED_STORAGE_KEY = 'kani:payway:confirmed-booking';
const PAID_APPOINTMENTS_STORAGE_KEY = 'kani:payway:paid-appointments';
const ACTIVE_ATTEMPT_STORAGE_KEY = 'kani:payway:active-attempt';

type StoredActiveAttempt = {
  appointmentId: string;
  attemptId: string;
  accessToken: string;
  depositArs: number;
  barber?: string;
  serviceName?: string;
  date?: string;
  time?: string;
  clientName?: string;
};

function readActiveAttempt(): StoredActiveAttempt | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.appointmentId === 'string' && typeof parsed.attemptId === 'string' && typeof parsed.accessToken === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function persistActiveAttempt(data: StoredActiveAttempt) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(ACTIVE_ATTEMPT_STORAGE_KEY, JSON.stringify(data));
  } catch {}
}

function clearActiveAttempt() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(ACTIVE_ATTEMPT_STORAGE_KEY);
  } catch {}
}

const HOLD_WINDOW_MINUTES = 7;
const HOLD_WINDOW_MS = HOLD_WINDOW_MINUTES * 60 * 1000;

function formatHoldCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeSyncedHoldExpiryMs(expiresAt?: string, serverNow?: string): number {
  const parsedExpiry = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(parsedExpiry)) {
    return Date.now() + HOLD_WINDOW_MS;
  }
  const parsedServerNow = serverNow ? Date.parse(serverNow) : NaN;
  if (Number.isFinite(parsedServerNow)) {
    const remainingMs = Math.max(0, parsedExpiry - parsedServerNow);
    return Date.now() + remainingMs;
  }
  return parsedExpiry > Date.now() ? parsedExpiry : Date.now() + HOLD_WINDOW_MS;
}

const MP_ACTIVE_ATTEMPT_STORAGE_KEY = 'kani:mercadopago:reservar-active-attempt';

type StoredMpActiveAttempt = {
  appointmentId: string;
  barber: string;
  serviceName: string;
  date: string;
  time: string;
  benefitCode?: string;
  timestamp: number;
};

function readMpActiveAttempt(): StoredMpActiveAttempt | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(MP_ACTIVE_ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredMpActiveAttempt>;
    if (
      parsed &&
      typeof parsed.appointmentId === 'string' &&
      typeof parsed.timestamp === 'number' &&
      Date.now() - parsed.timestamp < HOLD_WINDOW_MS
    ) {
      return parsed as StoredMpActiveAttempt;
    }
    window.sessionStorage.removeItem(MP_ACTIVE_ATTEMPT_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

function persistMpActiveAttempt(data: StoredMpActiveAttempt) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(MP_ACTIVE_ATTEMPT_STORAGE_KEY, JSON.stringify(data));
  } catch {}
}

function clearMpActiveAttempt() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(MP_ACTIVE_ATTEMPT_STORAGE_KEY);
  } catch {}
}

type ConfirmedPaywayBooking = {
  appointmentId: string;
  attemptId: string;
  serviceName: string;
  barber: string;
  date: string;
  time: string;
  clientName: string;
  depositArs: number;
  servicePriceArs: number;
  benefitType?: 'NO_DEPOSIT' | 'FREE_SERVICE' | 'PERCENT_10' | 'PERCENT_50' | null;
  benefitCode?: string | null;
  originalPriceArs?: number | null;
  discountAmountArs?: number | null;
  finalPriceArs?: number | null;
  onlineDepositArs?: number | null;
  inPersonBalanceArs?: number | null;
};

function readConfirmedBooking(): ConfirmedPaywayBooking | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(CONFIRMED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConfirmedPaywayBooking>;
    if (
      typeof parsed?.appointmentId === 'string' &&
      typeof parsed?.serviceName === 'string' &&
      typeof parsed?.barber === 'string' &&
      typeof parsed?.date === 'string' &&
      typeof parsed?.time === 'string' &&
      typeof parsed?.depositArs === 'number' &&
      typeof parsed?.servicePriceArs === 'number'
    ) {
      return parsed as ConfirmedPaywayBooking;
    }
    return null;
  } catch {
    return null;
  }
}

function readPaidAppointments(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.sessionStorage.getItem(PAID_APPOINTMENTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function persistConfirmedBooking(booking: ConfirmedPaywayBooking) {
  clearBookingDraft();
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(CONFIRMED_STORAGE_KEY, JSON.stringify(booking));
    const paid = readPaidAppointments();
    paid.add(booking.appointmentId);
    window.sessionStorage.setItem(PAID_APPOINTMENTS_STORAGE_KEY, JSON.stringify([...paid]));
    window.history.replaceState({ ...(window.history.state ?? {}), kaniPaywayConfirmed: true, appointmentId: booking.appointmentId }, '');
  } catch {
    /* Storage access is best-effort; in-memory and server guards remain authoritative. */
  }
}

function clearConfirmedBookingView() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CONFIRMED_STORAGE_KEY);
    if (window.history.state?.kaniPaywayConfirmed) {
      window.history.replaceState({ ...(window.history.state ?? {}), kaniPaywayConfirmed: false }, '');
    }
  } catch {
    /* Ignore storage errors. */
  }
}

function resolveServicePrice(serviceName: string, configured: ConfiguredService[]): number {
  const normalized = serviceName.trim().toLowerCase();
  const match =
    configured.find(s => s.name.trim().toLowerCase() === normalized) ??
    services.find(s => s.name.trim().toLowerCase() === normalized) ??
    (normalized.includes('corte') && normalized.includes('barba')
      ? configured.find(s => s.id === 'corte-barba') ?? services.find(s => s.id === 'corte-barba')
      : undefined);
  return match?.price ?? 28000;
}

export function PaywayBooking({
  homeUrl = '/reservar',
  experimentalMotion,
}: {
  homeUrl?: string;
  experimentalMotion?: LiquidGlassMotionAdapter;
} = {}) {
  const isOldClassic = homeUrl.endsWith('-old') || homeUrl.includes('-old/');
  const isLiquid = Boolean(experimentalMotion) || (!isOldClassic && isLiquidGlassPath(homeUrl));
  const termsUrl = isOldClassic ? '/terminos-y-condiciones-old' : '/terminos-y-condiciones';
  const privacyUrl = isOldClassic ? '/politica-de-privacidad-old' : '/politica-de-privacidad';
  const [open, setOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [checkout, setCheckout] = useState<PaywayCheckout | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<'PAYWAY' | 'TALO'>('PAYWAY');
  const [taloCheckout, setTaloCheckout] = useState<Extract<TaloPrepareResult, { ready: true }> | null>(null);
  const [taloPreparing, setTaloPreparing] = useState(false);
  const [taloError, setTaloError] = useState<string | null>(null);
  const [taloStatusNotice, setTaloStatusNotice] = useState<string | null>(null);
  const [taloChecking, setTaloChecking] = useState(false);
  const [taloCopiedField, setTaloCopiedField] = useState<'alias' | 'cvu' | null>(null);
  const [result, setResult] = useState<PaywayResult | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedPaywayBooking | null>(() => readConfirmedBooking());
  const [configuredServices, setConfiguredServices] = useState<ConfiguredService[]>(() => services.map(s => ({ ...s })));
  const [stage, setStage] = useState<'idle' | 'tokenizing' | 'paying'>('idle');
  const [pendingCheck, setPendingCheck] = useState<{
    appointmentId: string;
    attemptId: string;
    accessToken: string;
    depositArs: number;
  } | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [pollExhausted, setPollExhausted] = useState(false);
  const initialAttempt = useMemo(() => readActiveAttempt(), []);
  const [isPaymentChecking, setIsPaymentChecking] = useState(() => Boolean(initialAttempt));
  const [invalidBenefitNotice, setInvalidBenefitNotice] = useState<string | null>(null);
  const [modalDiscountOpen, setModalDiscountOpen] = useState(false);
  const [modalDiscountCode, setModalDiscountCode] = useState('');
  const [modalDiscountLoading, setModalDiscountLoading] = useState(false);
  const [modalDiscountError, setModalDiscountError] = useState<string | null>(null);
  const [modalDiscountApplied, setModalDiscountApplied] = useState<BenefitQuote | null>(null);
  const [externalBenefitSync, setExternalBenefitSync] = useState<{
    version: number;
    code: string;
    quote: BenefitQuote | null;
  } | null>(null);
  const [externalSlotConflictSync, setExternalSlotConflictSync] = useState<{
    version: number;
    requestedDate: string;
    requestedTime: string;
    requestedBarber: Barber;
  } | null>(null);
  const [consecutiveRejections, setConsecutiveRejections] = useState(0);
  const [renewingHold, setRenewingHold] = useState(false);
  const modalDiscountInFlightRef = useRef(false);
  const [smartPhase, setSmartPhase] = useState<SmartConfirmationPhase>('idle');
  const [smartError, setSmartError] = useState<{
    kind: SmartConfirmationErrorKind;
    subtitle?: string | null;
    detail: string;
    tip?: string | null;
    code?: string | null;
    canRetry: boolean;
  } | null>(null);
  const [manualStatusChecking, setManualStatusChecking] = useState(false);
  const [holdExpiresAtMs, setHoldExpiresAtMs] = useState<number | null>(null);
  const [holdRemainingSec, setHoldRemainingSec] = useState<number | null>(null);
  const [mpRedirectNotice, setMpRedirectNotice] = useState(false);

  // Live 1s countdown for Payway temporary hold (7 minutes)
  useEffect(() => {
    if (!open || !checkout || holdExpiresAtMs === null) return;
    const updateRemaining = () => {
      const remaining = Math.max(0, Math.ceil((holdExpiresAtMs - Date.now()) / 1000));
      setHoldRemainingSec(remaining);
    };
    updateRemaining();
    const interval = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(interval);
  }, [open, checkout, holdExpiresAtMs]);

  // V12.47.23: Si la confirmación sigue pendiente más allá del tiempo habitual, pasar a verificación prolongada
  useEffect(() => {
    if (smartPhase !== 'processing') return;
    const timer = window.setTimeout(() => {
      setSmartPhase(current => (current === 'processing' ? 'prolonged' : current));
    }, PROLONGED_CONFIRMATION_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [smartPhase]);

  // Modern Payway Form State
  const [cardFundingType, setCardFundingType] = useState<CardFundingType | null>(null);
  const [cardNumber, setCardNumber] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [cvv, setCvv] = useState('');
  const [cardHolder, setCardHolder] = useState('');
  const [dni, setDni] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [showCvvHelp, setShowCvvHelp] = useState(false);
  const [cvvHelpPlacement, setCvvHelpPlacement] = useState<'top' | 'bottom'>('top');
  const cvvHelpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showCvvHelp) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (cvvHelpRef.current && !cvvHelpRef.current.contains(event.target as Node)) {
        setShowCvvHelp(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowCvvHelp(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showCvvHelp]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      document.body.setAttribute('data-payway-modal-open', 'true');
    } else {
      document.body.removeAttribute('data-payway-modal-open');
    }
    return () => {
      document.body.removeAttribute('data-payway-modal-open');
    };
  }, [open]);

  const draftRef = useRef<BookingPaymentDraft | null>(null);
  const paidAppointmentsRef = useRef<Set<string>>(readPaidAppointments());
  const opening = useRef(false);
  const paying = useRef(false);

  function notifyVerifiedConfirmationSound(appointmentId: string) {
    if (!isLiquid || !readConfirmationSoundEnabled()) return;
    playConfirmationChime(appointmentId, { enabled: true });
  }
  const isApprovedConfirmed = Boolean(confirmed) || (result?.state === 'approved' && result?.appointmentConfirmed === true);
  const hasPendingPayment = Boolean(pendingCheck) && !isApprovedConfirmed && result?.state !== 'rejected';
  const hasReviewNotice = result?.state === 'review';
  const terminal = isApprovedConfirmed || result?.state === 'unknown' || isVerifying || pollExhausted || hasPendingPayment;

  useEffect(() => {
    if (!pendingCheck || !isVerifying) return;
    let active = true;
    let pollCount = 0;
    const maxPolls = 15; // 15 * 3s = 45s

    const intervalId = setInterval(async () => {
      if (!active) return;
      pollCount++;
      try {
        const statusRes = await checkPaywayPaymentStatusFn({
          data: {
            appointmentId: pendingCheck.appointmentId,
            attemptId: pendingCheck.attemptId,
            accessToken: pendingCheck.accessToken,
          },
        });
        if (!active) return;
        if (statusRes.state === 'approved' && statusRes.appointmentConfirmed) {
          clearInterval(intervalId);
          clearActiveAttempt();
          setIsVerifying(false);
          const activeDraft = draftRef.current;
          const confirmedBooking: ConfirmedPaywayBooking = {
            appointmentId: pendingCheck.appointmentId,
            attemptId: pendingCheck.attemptId,
            serviceName: activeDraft?.serviceName ?? 'Corte',
            barber: activeDraft?.barber ?? 'Lautaro',
            date: activeDraft?.date ?? '',
            time: activeDraft?.time ?? '',
            clientName: activeDraft?.name ?? '',
            depositArs: pendingCheck.depositArs,
            servicePriceArs: resolveServicePrice(activeDraft?.serviceName ?? 'Corte', configuredServices),
          };
          paidAppointmentsRef.current.add(pendingCheck.appointmentId);
          persistConfirmedBooking(confirmedBooking);
          setResult(statusRes);
          setSmartPhase('idle');
          setSmartError(null);
          setConfirmed(confirmedBooking);
          notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
          setOpen(false);
          if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
            window.scrollTo({ top: 0, behavior: 'instant' });
          }
          return;
        }
        if (statusRes.state === 'rejected') {
          clearInterval(intervalId);
          clearActiveAttempt();
          setIsVerifying(false);
          setPendingCheck(null);
          setResult(statusRes);
          setSmartError({
            kind: 'payment_rejected',
            detail: statusRes.message || PAYWAY_MESSAGES.rejected,
            code: statusRes.errorCode || 'PW-CHK-REJ',
            canRetry: true,
          });
          setSmartPhase('error');
          return;
        }
        if (statusRes.state === 'review') {
          clearInterval(intervalId);
          clearActiveAttempt();
          setIsVerifying(false);
          setPendingCheck(null);
          setResult(statusRes);
          setSmartError({
            kind: 'payment_review',
            detail: statusRes.message || PAYWAY_MESSAGES.late_review,
            code: statusRes.errorCode || 'PW-CHK-REV',
            canRetry: false,
          });
          setSmartPhase('error');
          return;
        }
      } catch {
        // Transient error; continue polling
      }
      if (pollCount >= maxPolls) {
        clearInterval(intervalId);
        if (active) {
          setIsVerifying(false);
          setPollExhausted(true);
          setSmartPhase('prolonged');
        }
      }
    }, 3000);

    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, [pendingCheck, isVerifying, configuredServices]);

  // Restore active payment verification on reload / reopening page
  useEffect(() => {
    const stored = readActiveAttempt();
    if (!stored) {
      setIsPaymentChecking(false);
      return;
    }
    setPendingCheck({
      appointmentId: stored.appointmentId,
      attemptId: stored.attemptId,
      accessToken: stored.accessToken,
      depositArs: stored.depositArs,
    });
    draftRef.current = {
      barber: stored.barber ?? 'Lautaro',
      serviceName: stored.serviceName ?? 'Corte',
      date: stored.date ?? '',
      time: stored.time ?? '',
      name: stored.clientName ?? '',
      email: '',
      phone: '',
      notes: '',
    };
    checkPaywayPaymentStatusFn({
      data: {
        appointmentId: stored.appointmentId,
        attemptId: stored.attemptId,
        accessToken: stored.accessToken,
      },
    })
      .then((statusRes) => {
        setIsPaymentChecking(false);
        if (statusRes.state === 'approved' && statusRes.appointmentConfirmed) {
          clearActiveAttempt();
          const confirmedBooking: ConfirmedPaywayBooking = {
            appointmentId: stored.appointmentId,
            attemptId: stored.attemptId,
            serviceName: stored.serviceName ?? 'Corte',
            barber: stored.barber ?? 'Lautaro',
            date: stored.date ?? '',
            time: stored.time ?? '',
            clientName: stored.clientName ?? '',
            depositArs: stored.depositArs,
            servicePriceArs: resolveServicePrice(stored.serviceName ?? 'Corte', configuredServices),
          };
          paidAppointmentsRef.current.add(stored.appointmentId);
          persistConfirmedBooking(confirmedBooking);
          setResult(statusRes);
          setSmartPhase('idle');
          setSmartError(null);
          setConfirmed(confirmedBooking);
          notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
          setOpen(false);
        } else if (statusRes.state === 'rejected') {
          clearActiveAttempt();
          setPendingCheck(null);
          setResult(statusRes);
          setSmartError({
            kind: 'payment_rejected',
            detail: statusRes.message || PAYWAY_MESSAGES.rejected,
            code: statusRes.errorCode || 'PW-CHK-REJ',
            canRetry: true,
          });
          setSmartPhase('error');
        } else if (statusRes.state === 'review') {
          clearActiveAttempt();
          setPendingCheck(null);
          setResult(statusRes);
          setSmartError({
            kind: 'payment_review',
            detail: statusRes.message || PAYWAY_MESSAGES.late_review,
            code: statusRes.errorCode || 'PW-CHK-REV',
            canRetry: false,
          });
          setSmartPhase('error');
        } else {
          setResult(statusRes);
          setIsVerifying(true);
          setSmartPhase('prolonged');
        }
      })
      .catch(() => {
        setIsPaymentChecking(false);
        setIsVerifying(true);
        setSmartPhase('prolonged');
      });
  }, [configuredServices]);

  // Slower background poll when modal is closed or fast poll exhausted
  useEffect(() => {
    if (!pendingCheck || isVerifying || isApprovedConfirmed || result?.state === 'rejected' || result?.state === 'review') {
      return;
    }
    let active = true;
    const bgIntervalId = setInterval(async () => {
      if (!active) return;
      try {
        const statusRes = await checkPaywayPaymentStatusFn({
          data: {
            appointmentId: pendingCheck.appointmentId,
            attemptId: pendingCheck.attemptId,
            accessToken: pendingCheck.accessToken,
          },
        });
        if (!active) return;
        if (statusRes.state === 'approved' && statusRes.appointmentConfirmed) {
          clearInterval(bgIntervalId);
          clearActiveAttempt();
          const activeDraft = draftRef.current;
          const confirmedBooking: ConfirmedPaywayBooking = {
            appointmentId: pendingCheck.appointmentId,
            attemptId: pendingCheck.attemptId,
            serviceName: activeDraft?.serviceName ?? 'Corte',
            barber: activeDraft?.barber ?? 'Lautaro',
            date: activeDraft?.date ?? '',
            time: activeDraft?.time ?? '',
            clientName: activeDraft?.name ?? '',
            depositArs: pendingCheck.depositArs,
            servicePriceArs: resolveServicePrice(activeDraft?.serviceName ?? 'Corte', configuredServices),
          };
          paidAppointmentsRef.current.add(pendingCheck.appointmentId);
          persistConfirmedBooking(confirmedBooking);
          setResult(statusRes);
          setSmartPhase('idle');
          setSmartError(null);
          setConfirmed(confirmedBooking);
          notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
          setOpen(false);
          setPendingCheck(null);
        } else if (statusRes.state === 'rejected') {
          clearInterval(bgIntervalId);
          clearActiveAttempt();
          setPendingCheck(null);
          setResult(statusRes);
          setPollExhausted(false);
          setSmartError({
            kind: 'payment_rejected',
            detail: statusRes.message || PAYWAY_MESSAGES.rejected,
            code: statusRes.errorCode || 'PW-CHK-REJ',
            canRetry: true,
          });
          setSmartPhase('error');
        } else if (statusRes.state === 'review') {
          clearInterval(bgIntervalId);
          clearActiveAttempt();
          setPendingCheck(null);
          setResult(statusRes);
          setSmartError({
            kind: 'payment_review',
            detail: statusRes.message || PAYWAY_MESSAGES.late_review,
            code: statusRes.errorCode || 'PW-CHK-REV',
            canRetry: false,
          });
          setSmartPhase('error');
        }
      } catch {
        /* Background poll transient ignore */
      }
    }, 10000);

    return () => {
      active = false;
      clearInterval(bgIntervalId);
    };
  }, [pendingCheck, isVerifying, isApprovedConfirmed, result, configuredServices]);

  const now = useMemo(() => new Date(), []);
  const currentYear = now.getFullYear();
  const currentYearShort = String(currentYear).slice(-2);
  const currentMonth = now.getMonth() + 1;
  const yearOptions = useMemo(() => getYearOptions(now), [now]);
  const isCurrentYearSelected = Boolean(year && (year === currentYearShort || year === String(currentYear)));

  const rawDetected = useMemo(
    () => detectCardNetwork(cardNumber, checkout?.methods ?? [], null),
    [cardNumber, checkout?.methods]
  );

  const effectiveFundingType: CardFundingType | null =
    !rawDetected.supportsCredit && rawDetected.supportsDebit
      ? 'debit'
      : rawDetected.supportsCredit && !rawDetected.supportsDebit
        ? 'credit'
        : cardFundingType;

  const detected = useMemo(
    () => detectCardNetwork(cardNumber, checkout?.methods ?? [], effectiveFundingType),
    [cardNumber, checkout?.methods, effectiveFundingType]
  );

  const fundingCapabilities = useMemo(
    () => hasCreditAndDebitOptions(checkout?.methods ?? []),
    [checkout?.methods]
  );
  const showFundingSelector = fundingCapabilities.hasCredit && fundingCapabilities.hasDebit;

  // Field validations
  const panValidation = useMemo(
    () => validatePan(cardNumber, detected, checkout?.methods ?? []),
    [cardNumber, detected, checkout?.methods]
  );
  const cleanPanDigits = cardNumber.replace(/\D/g, '');
  const isPanEmpty = !cleanPanDigits;
  const isPanIncomplete = !isPanEmpty && panValidation.status === 'idle';
  const showPanInvalid =
    panValidation.status === 'invalid' ||
    ((touched.cardNumber || submitAttempted) && (isPanEmpty || isPanIncomplete));
  const showPanValid =
    !isPanEmpty &&
    panValidation.status === 'valid' &&
    detected.isSupported &&
    (Boolean(detected.methodId) || detected.requiresFundingSelection);
  const panStatus = showPanValid ? 'valid' : showPanInvalid ? 'invalid' : 'idle';
  const panError = showPanInvalid
    ? isPanEmpty
      ? 'Ingresá el número de tarjeta.'
      : panValidation.errorMessage ??
        (detected.rawBrand && !detected.isSupported
          ? 'Esta tarjeta no está disponible como medio de pago.'
          : 'Número de tarjeta inválido.')
    : null;

  const isFundingMissing = showFundingSelector && !detected.methodId && (detected.requiresFundingSelection || effectiveFundingType === null);
  const showFundingError = showFundingSelector && isFundingMissing && (Boolean(touched.fundingType) || submitAttempted || (!isPanEmpty && panValidation.status === 'valid'));

  const expiryValidation = useMemo(() => validateExpiry(month, year, now), [month, year, now]);
  const isExpiryIncomplete = !month || !year;
  const showExpiryInvalid =
    (!isExpiryIncomplete && expiryValidation.status === 'invalid') ||
    ((touched.expiry || submitAttempted) && (isExpiryIncomplete || expiryValidation.status === 'invalid'));
  const showExpiryValid = !isExpiryIncomplete && expiryValidation.status === 'valid';
  const expiryStatus = showExpiryValid ? 'valid' : showExpiryInvalid ? 'invalid' : 'idle';
  const expiryError = showExpiryInvalid
    ? (isExpiryIncomplete ? 'Seleccioná mes y año de vencimiento.' : expiryValidation.errorMessage)
    : null;
  const monthInvalid = showExpiryInvalid && (!month || expiryValidation.status === 'invalid');
  const yearInvalid = showExpiryInvalid && (!year || expiryValidation.status === 'invalid');

  const cvvValidation = useMemo(() => validateCvv(cvv, detected.codeSize), [cvv, detected.codeSize]);
  const isCvvEmpty = !cvv.trim();
  const showCvvInvalid = (touched.cvv || submitAttempted) && (isCvvEmpty || cvvValidation.status === 'invalid');
  const showCvvValid = !isCvvEmpty && cvvValidation.status === 'valid';
  const cvvStatus = showCvvValid ? 'valid' : showCvvInvalid ? 'invalid' : 'idle';
  const cvvError = showCvvInvalid
    ? (isCvvEmpty ? `Ingresá los ${detected.codeSize} dígitos de seguridad.` : cvvValidation.errorMessage)
    : null;

  const holderValidation = useMemo(() => validateCardholder(cardHolder), [cardHolder]);
  const isHolderEmpty = !cardHolder.trim();
  const showHolderInvalid = (touched.cardHolder || submitAttempted) && (isHolderEmpty || holderValidation.status === 'invalid');
  const showHolderValid = !isHolderEmpty && holderValidation.status === 'valid';
  const holderStatus = showHolderValid ? 'valid' : showHolderInvalid ? 'invalid' : 'idle';
  const holderError = showHolderInvalid
    ? (isHolderEmpty ? 'Ingresá el nombre como figura en la tarjeta.' : holderValidation.errorMessage)
    : null;

  const dniValidation = useMemo(() => validateDni(dni), [dni]);
  const isDniEmpty = !dni.replace(/\D/g, '');
  const showDniInvalid = (touched.dni || submitAttempted) && (isDniEmpty || dniValidation.status === 'invalid');
  const showDniValid = !isDniEmpty && dniValidation.status === 'valid';
  const dniStatus = showDniValid ? 'valid' : showDniInvalid ? 'invalid' : 'idle';
  const dniError = showDniInvalid
    ? (isDniEmpty ? 'Ingresá el DNI del titular.' : dniValidation.errorMessage)
    : null;

  const isCardFormValid =
    showPanValid &&
    showExpiryValid &&
    showCvvValid &&
    showHolderValid &&
    showDniValid &&
    detected.isSupported &&
    Boolean(detected.methodId) &&
    !isFundingMissing;

  function markTouched(field: string) {
    setTouched(current => ({ ...current, [field]: true }));
  }

  function resetFormState() {
    setCardFundingType(null);
    setCardNumber('');
    setMonth('');
    setYear('');
    setCvv('');
    setCardHolder('');
    setDni('');
    setTouched({});
    setSubmitAttempted(false);
    setShowCvvHelp(false);
    setSelectedMethod('PAYWAY');
    setTaloCheckout(null);
    setTaloPreparing(false);
    setTaloError(null);
    setTaloStatusNotice(null);
    setTaloChecking(false);
    setTaloCopiedField(null);
  }

  function applyTaloConfirmed(res: {
    appointmentId: string;
    attemptId: string;
    requestNumber?: number;
    depositArs: number;
  }) {
    const activeDraft = draftRef.current;
    const confirmedBooking: ConfirmedPaywayBooking = {
      appointmentId: res.appointmentId,
      attemptId: res.attemptId,
      requestNumber: res.requestNumber,
      serviceName: activeDraft?.serviceName ?? 'Corte',
      barber: activeDraft?.barber ?? 'Lautaro',
      date: activeDraft?.date ?? '',
      time: activeDraft?.time ?? '',
      clientName: activeDraft?.name?.trim() ?? '',
      depositArs: res.depositArs,
      servicePriceArs: resolveServicePrice(activeDraft?.serviceName ?? 'Corte', configuredServices),
      benefitType: activeDraft?.benefitQuote?.type ?? null,
      benefitCode: activeDraft?.benefitCode ?? null,
      originalPriceArs: activeDraft?.benefitQuote?.originalPriceArs ?? null,
      discountAmountArs: activeDraft?.benefitQuote?.discountAmountArs ?? null,
      finalPriceArs: activeDraft?.benefitQuote?.finalPriceArs ?? null,
      onlineDepositArs: activeDraft?.benefitQuote?.onlineDepositArs ?? null,
      inPersonBalanceArs: activeDraft?.benefitQuote?.inPersonBalanceArs ?? null,
    };
    paidAppointmentsRef.current.add(res.appointmentId);
    persistConfirmedBooking(confirmedBooking);
    setSmartPhase('idle');
    setSmartError(null);
    setConfirmed(confirmedBooking);
    notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
    setOpen(false);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  async function prepareTaloForHold(activeDraft: BookingPaymentDraft, appointmentId: string) {
    setTaloError(null);
    if (taloCheckout && taloCheckout.appointmentId === appointmentId) {
      return;
    }
    setTaloPreparing(true);
    try {
      const res = await prepareTaloCheckoutFn({
        data: {
          barber: activeDraft.barber,
          serviceName: activeDraft.serviceName,
          date: activeDraft.date,
          time: activeDraft.time,
          name: activeDraft.name,
          phone: activeDraft.phone,
          email: activeDraft.email,
          notes: activeDraft.notes ?? '',
          existingAppointmentId: appointmentId,
        },
      });
      if (res.ready) {
        setTaloCheckout(res);
        setTaloError(null);
      } else {
        const msg = res.message || 'No pudimos generar el CVU/Alias. Intentá nuevamente o pagá con tarjeta.';
        setTaloError(res.errorCode ? `${msg} (Cód: ${res.errorCode})` : msg);
      }
    } catch {
      setTaloError('No pudimos conectar con Talo. Intentá nuevamente o pagá con tarjeta.');
    } finally {
      setTaloPreparing(false);
    }
  }

  async function handleSelectTaloMethod() {
    const activeDraft = draftRef.current;
    if (!activeDraft || !checkout) return;
    setSelectedMethod('TALO');
    await prepareTaloForHold(activeDraft, checkout.appointmentId);
  }

  async function handleVerifyTaloNow() {
    if (!taloCheckout || taloChecking) return;
    setTaloChecking(true);
    setTaloError(null);
    setTaloStatusNotice(null);
    try {
      const statusRes = await checkTaloPaymentStatusFn({
        data: {
          attemptId: taloCheckout.attemptId,
          appointmentId: taloCheckout.appointmentId,
        },
      });
      if (statusRes.state === 'confirmed') {
        applyTaloConfirmed(statusRes);
      } else if (statusRes.state === 'expired') {
        setTaloError(statusRes.message);
      } else if (statusRes.state === 'error') {
        setTaloError(statusRes.message);
      } else if (statusRes.message) {
        setTaloError(statusRes.message);
      } else {
        setTaloStatusNotice(
          'Todavía no impactó. Si ya transferiste, puede demorar unos segundos.',
        );
      }
    } catch {
      setTaloError('No pudimos verificar la transferencia en este momento. Reintentá en unos segundos.');
    } finally {
      setTaloChecking(false);
    }
  }

  function handleCopyTaloField(field: 'alias' | 'cvu', value: string) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
      setTaloCopiedField(field);
      window.setTimeout(() => {
        setTaloCopiedField(prev => (prev === field ? null : prev));
      }, 2000);
    }
  }

  useEffect(() => {
    if (!open || selectedMethod !== 'TALO' || !taloCheckout || confirmed || holdRemainingSec === 0) {
      return;
    }
    let active = true;
    const intervalId = window.setInterval(async () => {
      if (!active) return;
      try {
        const statusRes = await checkTaloPaymentStatusFn({
          data: {
            attemptId: taloCheckout.attemptId,
            appointmentId: taloCheckout.appointmentId,
          },
        });
        if (!active) return;
        if (statusRes.state === 'confirmed') {
          window.clearInterval(intervalId);
          applyTaloConfirmed(statusRes);
        } else if (statusRes.state === 'expired') {
          window.clearInterval(intervalId);
          setTaloError(statusRes.message);
        } else if (statusRes.state === 'pending' && statusRes.message) {
          setTaloError(statusRes.message);
        }
      } catch {
        // Non-fatal background poll
      }
    }, 4000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [open, selectedMethod, taloCheckout, confirmed, holdRemainingSec]);

  function renderFeedback(status: 'idle' | 'valid' | 'invalid') {
    if (status === 'idle') return null;
    return (
      <span className={`field-validation-icon ${status}`} aria-hidden="true">
        {status === 'valid' ? <Check size={14} /> : <CircleAlert size={14} />}
      </span>
    );
  }

  useEffect(() => {
    let cancelled = false;
    void readConfiguredServices().then(next => {
      if (!cancelled && next.length) setConfiguredServices(next);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!confirmed || typeof window === 'undefined') return;
    const handlePopState = () => {
      const stored = readConfirmedBooking();
      if (stored) {
        setConfirmed(stored);
        setOpen(false);
        try {
          window.history.pushState({ ...(window.history.state ?? {}), kaniPaywayConfirmed: true, appointmentId: stored.appointmentId }, '');
        } catch {
          /* Ignore history errors. */
        }
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [confirmed]);

  async function begin(draft: BookingPaymentDraft, options?: { suppressSlotConflictThrow?: boolean }) {
    if (isApprovedConfirmed) return;
    if (opening.current || smartPhase === 'processing' || hasPendingPayment || result?.state === 'unknown' || result?.state === 'review') {
      setOpen(true);
      return;
    }
    if (isLiquid && readConfirmationSoundEnabled()) {
      unlockConfirmationAudio();
    }
    draftRef.current = draft;
    const hasRejectedDiscount = Boolean(!draft.benefitCode && draft.invalidBenefitNotice);
    setInvalidBenefitNotice(draft.benefitCode ? null : (draft.invalidBenefitNotice ?? null));
    setModalDiscountOpen(hasRejectedDiscount);
    setModalDiscountCode(hasRejectedDiscount ? (draft.rejectedBenefitCode ?? '') : '');
    setModalDiscountLoading(false);
    setModalDiscountError(null);
    setModalDiscountApplied(null);

    const gateway = resolveBookingPaymentGateway({
      barberName: draft.barber,
      benefitType: draft.benefitQuote?.type ?? null,
      skipOnlinePayment: draft.benefitQuote?.skipOnlinePayment,
      onlineDepositArs: draft.benefitQuote?.onlineDepositArs ?? null,
    });

    // Flujo de confirmación directa sin seña (NO_DEPOSIT / FREE_SERVICE / seña $0)
    if (gateway === 'DIRECT_ZERO_DEPOSIT' && draft.benefitCode) {
      opening.current = true;
      setOpen(true);
      setPreparing(true);
      setSmartError(null);
      setSmartPhase('processing');
      setResult(null);
      setCheckout(null);
      let slotConflictToThrow: SlotUnavailableConflictError | null = null;
      try {
        const { confirmZeroDepositBookingFn } = await import('@/lib/kani-benefit-codes.functions');
        const confirmedResult = await confirmZeroDepositBookingFn({
          data: {
            benefitCode: draft.benefitCode,
            barberName: draft.barber,
            serviceName: draft.serviceName,
            bookingDate: draft.date,
            startTime: draft.time,
            clientName: draft.name,
            clientPhone: draft.phone,
            clientEmail: draft.email,
            notes: draft.notes,
          },
        });
        if (confirmedResult.success) {
          const confirmedBooking: ConfirmedPaywayBooking = {
            appointmentId: confirmedResult.appointmentId,
            attemptId: 'zero-deposit',
            serviceName: draft.serviceName,
            barber: draft.barber,
            date: draft.date,
            time: draft.time,
            clientName: draft.name,
            depositArs: 0,
            servicePriceArs: confirmedResult.calculation.originalPriceArs,
            benefitType: confirmedResult.calculation.benefitType,
            benefitCode: confirmedResult.calculation.code,
            originalPriceArs: confirmedResult.calculation.originalPriceArs,
            discountAmountArs: confirmedResult.calculation.discountAmountArs,
            finalPriceArs: confirmedResult.calculation.finalPriceArs,
            onlineDepositArs: confirmedResult.calculation.onlineDepositArs,
            inPersonBalanceArs: confirmedResult.calculation.inPersonBalanceArs,
          };
          paidAppointmentsRef.current.add(confirmedResult.appointmentId);
          persistConfirmedBooking(confirmedBooking);
          setSmartPhase('idle');
          setSmartError(null);
          setConfirmed(confirmedBooking);
          notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
          setOpen(false);
          if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
            window.scrollTo({ top: 0, behavior: 'instant' });
          }
          return;
        }
        setSmartError({
          kind: 'zero_deposit',
          detail: 'No pudimos confirmar la reserva con el beneficio. Tus datos no se perdieron.',
          code: 'PW-ZERO-FAIL',
          canRetry: true,
        });
        setSmartPhase('error');
      } catch (err: any) {
        const rawMsg = err?.message || '';
        let friendlyMsg = 'No pudimos confirmar tu reserva. Tus datos no se perdieron.';
        let zeroCode = 'PW-ZERO-ERR';
        if (rawMsg.includes('BENEFIT_CODE_OUT_OF_BOOKING_WINDOW')) {
          friendlyMsg = mapBenefitErrorMessage(rawMsg);
          zeroCode = 'PW-ZERO-WINDOW';
        } else if (rawMsg.includes('BENEFIT_CODE_ALREADY_CONSUMED') || rawMsg.includes('ya fue utilizado')) {
          friendlyMsg = 'Este código de beneficio ya fue utilizado.';
          zeroCode = 'PW-ZERO-USED';
        } else if (rawMsg.includes('BENEFIT_CODE_DISABLED') || rawMsg.includes('desactivado')) {
          friendlyMsg = 'Este código de beneficio ha sido desactivado.';
          zeroCode = 'PW-ZERO-DISABLED';
        } else if (rawMsg.includes('BENEFIT_CODE_LOCKED') || rawMsg.includes('bloqueado')) {
          friendlyMsg = 'El código está siendo utilizado en otra reserva en curso. Reintentá en unos minutos.';
          zeroCode = 'PW-ZERO-LOCKED';
        } else if (rawMsg.includes('BENEFIT_CODE_NOT_FOUND') || rawMsg.includes('no existe')) {
          friendlyMsg = 'El código de beneficio no existe o es inválido.';
          zeroCode = 'PW-ZERO-NOTFOUND';
        } else if (
          rawMsg.includes('SLOT_COLLISION') ||
          rawMsg.includes('no está disponible') ||
          rawMsg.includes('ya tiene un turno') ||
          rawMsg.includes('SLOT_ALREADY_BOOKED') ||
          isAvailabilityConflictError(rawMsg)
        ) {
          setSmartPhase('idle');
          setSmartError(null);
          setOpen(false);
          slotConflictToThrow = new SlotUnavailableConflictError('Ese horario ya no está disponible. Elegí otro para continuar.', {
            phase: 'pre_payment',
            slotDate: draft.date,
            slotTime: draft.time,
          });
        } else if (isLikelyNetworkError(err)) {
          friendlyMsg = 'Detectamos un problema de conexión. Verificá tu red e intentá nuevamente; tus datos siguen guardados.';
          zeroCode = 'PW-ZERO-NET';
        } else if (rawMsg) {
          friendlyMsg = rawMsg;
        }
        if (!slotConflictToThrow) {
          setSmartError({
            kind: 'zero_deposit',
            detail: friendlyMsg,
            code: zeroCode,
            canRetry: true,
          });
          setSmartPhase('error');
        }
      } finally {
        opening.current = false;
        setPreparing(false);
      }
      if (slotConflictToThrow) {
        throw slotConflictToThrow;
      }
      return;
    }

    // Flujo Mercado Pago Checkout Pro (Gonzalo con seña > $0)
    if (gateway === 'MERCADO_PAGO') {
      opening.current = true;
      setMpRedirectNotice(true);
      setOpen(true);
      setPreparing(true);
      setSmartError(null);
      setSmartPhase('processing');
      setResult(null);
      setCheckout(null);
      let slotConflictToThrow: SlotUnavailableConflictError | null = null;
      try {
        const servicePrice = resolveServicePrice(draft.serviceName, configuredServices);
        let appointmentId: string | undefined;

        const activeMp = readMpActiveAttempt();
        if (
          activeMp &&
          activeMp.barber === draft.barber &&
          activeMp.date === draft.date &&
          activeMp.time === draft.time &&
          activeMp.serviceName === draft.serviceName &&
          (activeMp.benefitCode ?? '') === (draft.benefitCode ?? '')
        ) {
          try {
            const existingStatus = await getAppointmentPaymentStatusFn({
              data: { appointmentId: activeMp.appointmentId },
            });
            if (existingStatus?.isConfirmed && existingStatus.appointment) {
              const appt = existingStatus.appointment;
              const confirmedBooking: ConfirmedPaywayBooking = {
                appointmentId: appt.id,
                attemptId: 'mercadopago',
                serviceName: appt.serviceName ?? draft.serviceName,
                barber: appt.barberName ?? draft.barber,
                date: appt.date ?? draft.date,
                time: (appt.time ?? draft.time).slice(0, 5),
                clientName: appt.clientName ?? draft.name.trim(),
                depositArs: typeof appt.depositAmountArs === 'number' ? appt.depositAmountArs : (draft.benefitQuote?.onlineDepositArs ?? 5000),
                servicePriceArs: appt.servicePriceArs ?? servicePrice,
                benefitType: appt.benefitType ?? draft.benefitQuote?.type ?? null,
                benefitCode: appt.benefitCode ?? draft.benefitCode ?? null,
                originalPriceArs: appt.originalPriceArs ?? draft.benefitQuote?.originalPriceArs ?? null,
                discountAmountArs: appt.discountAmountArs ?? draft.benefitQuote?.discountAmountArs ?? null,
                finalPriceArs: appt.finalPriceArs ?? draft.benefitQuote?.finalPriceArs ?? null,
                onlineDepositArs: appt.onlineDepositArs ?? draft.benefitQuote?.onlineDepositArs ?? null,
                inPersonBalanceArs: appt.inPersonBalanceArs ?? draft.benefitQuote?.inPersonBalanceArs ?? null,
              };
              clearMpActiveAttempt();
              paidAppointmentsRef.current.add(confirmedBooking.appointmentId);
              persistConfirmedBooking(confirmedBooking);
              setSmartPhase('idle');
              setSmartError(null);
              setConfirmed(confirmedBooking);
              notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
              setOpen(false);
              if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
                window.scrollTo({ top: 0, behavior: 'instant' });
              }
              return;
            }
            if (existingStatus?.appointmentStatus === 'CANCELLED') {
              clearMpActiveAttempt();
            } else {
              appointmentId = activeMp.appointmentId;
            }
          } catch {
            appointmentId = activeMp.appointmentId;
          }
        }

        if (!appointmentId) {
          try {
            const created = await createRealAppointment({
              barber: draft.barber as Barber,
              serviceName: draft.serviceName,
              date: draft.date,
              time: draft.time,
              name: draft.name.trim(),
              phone: draft.phone,
              email: draft.email.trim(),
              notes: draft.notes,
            });
            appointmentId = created.appointment_id;
            persistMpActiveAttempt({
              appointmentId,
              barber: draft.barber,
              serviceName: draft.serviceName,
              date: draft.date,
              time: draft.time,
              benefitCode: draft.benefitCode,
              timestamp: Date.now(),
            });
          } catch (err) {
            const msg = appointmentErrorMessage(err);
            if (isAvailabilityConflictError(err) || isAvailabilityConflictError(msg)) {
              setSmartPhase('idle');
              setSmartError(null);
              setOpen(false);
              slotConflictToThrow = new SlotUnavailableConflictError(msg, {
                phase: 'pre_payment',
                slotDate: draft.date,
                slotTime: draft.time,
              });
            } else {
              throw err;
            }
          }
        }

        if (!slotConflictToThrow && appointmentId) {
          const orderRes = await createBookingOrderFn({
            data: {
              appointmentId,
              serviceName: draft.serviceName,
              barberName: draft.barber,
              servicePrice,
              clientName: draft.name.trim(),
              clientEmail: draft.email.trim(),
              clientPhone: draft.phone,
              ...(draft.benefitCode ? { benefitCode: draft.benefitCode } : {}),
            },
          });

          const checkoutUrl = orderRes?.checkoutUrl || orderRes?.initPoint;
          if (orderRes?.success && checkoutUrl) {
            if (typeof window !== 'undefined') {
              window.location.assign(checkoutUrl);
            }
            return;
          }

          const rawErr = orderRes?.error || 'ORDER_CREATION_FAILED';
          const isBookingWindowErr = rawErr.includes('BENEFIT_CODE_OUT_OF_BOOKING_WINDOW');
          const isBenefitErr =
            isBookingWindowErr ||
            rawErr === 'BENEFIT_CODE_LOCKED_OR_INVALID' ||
            rawErr === 'BENEFIT_CODE_NOT_FOUND';
          const mpCode = isBenefitErr ? 'PW-MP-BEN' : 'PW-MP-ORDER';
          const detail = isBookingWindowErr
            ? mapBenefitErrorMessage(rawErr)
            : rawErr === 'BENEFIT_CODE_LOCKED_OR_INVALID' || rawErr === 'BENEFIT_CODE_NOT_FOUND'
              ? 'No pudimos aplicar el código de beneficio. Revisalo o intentá nuevamente.'
              : 'No pudimos iniciar el pago con Mercado Pago. Tus datos no se perdieron. Podés volver a intentarlo.';
          setResult({ state: 'unavailable', message: detail, errorCode: mpCode });
          setSmartError({
            kind: 'prepare',
            detail,
            code: mpCode,
            canRetry: true,
          });
          setSmartPhase('error');
        }
      } catch (err) {
        const isNet = isLikelyNetworkError(err);
        const mpCode = isNet ? 'PW-MP-NET' : 'PW-MP-ERR';
        const detail = isNet
          ? 'No pudimos conectarnos con Mercado Pago para iniciar el pago. Verificá tu conexión e intentá nuevamente.'
          : 'No pudimos iniciar el pago con Mercado Pago. Tus datos no se perdieron. Podés volver a intentarlo.';
        setResult({ state: 'unavailable', message: detail, errorCode: mpCode });
        setSmartError({
          kind: 'prepare',
          detail,
          code: mpCode,
          canRetry: true,
        });
        setSmartPhase('error');
      } finally {
        opening.current = false;
        setPreparing(false);
      }
      if (slotConflictToThrow) {
        throw slotConflictToThrow;
      }
      return;
    }

    if (draft.name && !cardHolder) {
      setCardHolder(normalizeCardholderName(draft.name));
    }
    opening.current = true;
    setMpRedirectNotice(false);
    setOpen(true);
    setPreparing(true);
    setSmartError(null);
    setSmartPhase('processing');
    setResult(null);
    setCheckout(null);
    setHoldExpiresAtMs(null);
    setHoldRemainingSec(null);
    let slotConflictToThrow: SlotUnavailableConflictError | null = null;
    try {
      const sanitizedDraft: PaywayDraft = {
        barber: draft.barber,
        serviceName: draft.serviceName,
        date: draft.date,
        time: draft.time,
        name: draft.name,
        email: draft.email,
        phone: draft.phone,
        notes: draft.notes ?? '',
        ...(draft.benefitCode ? { benefitCode: draft.benefitCode } : {}),
      };
      const response = await preparePaywayCheckoutFn({ data: sanitizedDraft });
      if (response.ready) {
        if (paidAppointmentsRef.current.has(response.checkout.appointmentId)) {
          setSmartPhase('idle');
          setOpen(false);
          return;
        }
        const effectiveExpiry = computeSyncedHoldExpiryMs(response.checkout.expiresAt, response.checkout.serverNow);
        setSmartPhase('idle');
        setSmartError(null);
        setCheckout(response.checkout);
        setHoldExpiresAtMs(effectiveExpiry);
        setHoldRemainingSec(Math.max(0, Math.ceil((effectiveExpiry - Date.now()) / 1000)));
        if (supportsTaloTransfer(draft.barber)) {
          setSelectedMethod('TALO');
          void prepareTaloForHold(draft, response.checkout.appointmentId);
        } else {
          setSelectedMethod('PAYWAY');
        }
      } else if (response.state === 'recoverable' && isAvailabilityConflictError(response.message)) {
        setSmartPhase('idle');
        setSmartError(null);
        setOpen(false);
        setResult(null);
        setCheckout(null);
        slotConflictToThrow = new SlotUnavailableConflictError(response.message, {
          phase: 'pre_payment',
          slotDate: draft.date,
          slotTime: draft.time,
        });
      } else {
        const msg = response.message || PAYWAY_MESSAGES.unavailable;
        const prepCode = response.errorCode || (response.correlationId ? `PW-PREP-${response.correlationId.toUpperCase()}` : 'PW-PREP-ERR');
        setResult({ state: response.state ?? 'unavailable', message: msg, errorCode: prepCode });
        setSmartError({
          kind: 'prepare',
          detail: msg,
          code: prepCode,
          canRetry: true,
        });
        setSmartPhase('error');
      }
    } catch (err) {
      const isNet = isLikelyNetworkError(err);
      const errCode = isNet ? 'PW-PREP-NET' : 'PW-PREP-EX';
      const msg = isNet
        ? 'No pudimos conectarnos para iniciar la confirmación. Verificá tu conexión e intentá nuevamente.'
        : PAYWAY_MESSAGES.unavailable;
      setResult({ state: 'unavailable', message: msg, errorCode: errCode });
      setSmartError({
        kind: 'prepare',
        detail: msg,
        code: errCode,
        canRetry: true,
      });
      setSmartPhase('error');
    } finally {
      opening.current = false;
      setPreparing(false);
    }
    if (slotConflictToThrow) {
      if (options?.suppressSlotConflictThrow) {
        setExternalSlotConflictSync({
          version: Date.now(),
          requestedDate: draft.date,
          requestedTime: draft.time,
          requestedBarber: draft.barber,
        });
        return;
      }
      throw slotConflictToThrow;
    }
  }

  async function handleModalApplyDiscount() {
    const activeDraft = draftRef.current;
    const cleanCode = modalDiscountCode.trim();
    if (!activeDraft || modalDiscountInFlightRef.current || stage !== 'idle') return;
    if (!normalizeBenefitCode(cleanCode)) {
      setModalDiscountError(formatUserErrorWithCode('Ingresá un código de descuento válido.', 'KN-BEN-FMT'));
      return;
    }
    modalDiscountInFlightRef.current = true;
    setModalDiscountLoading(true);
    setModalDiscountError(null);
    try {
      const quote = await validateBenefitCodeQuoteFn({
        data: {
          code: cleanCode,
          serviceName: activeDraft.serviceName,
          barber: activeDraft.barber,
          ...(activeDraft.date ? { bookingDate: activeDraft.date } : {}),
        },
      });
      if (!quote.valid) {
        const rawReason = quote.message || quote.error;
        setModalDiscountApplied(null);
        setModalDiscountError(formatUserErrorWithCode(mapBenefitErrorMessage(rawReason), getBenefitErrorCode(rawReason)));
        return;
      }

      // Sincronizar descuento válido con el paso «Datos»
      setExternalBenefitSync({
        version: Date.now(),
        code: quote.code,
        quote,
      });

      if (quote.skipOnlinePayment) {
        setSmartError(null);
        setSmartPhase('processing');
        const { confirmZeroDepositBookingFn } = await import('@/lib/kani-benefit-codes.functions');
        const confirmedResult = await confirmZeroDepositBookingFn({
          data: {
            benefitCode: quote.code,
            barberName: activeDraft.barber,
            serviceName: activeDraft.serviceName,
            bookingDate: activeDraft.date,
            startTime: activeDraft.time,
            clientName: activeDraft.name,
            clientPhone: activeDraft.phone,
            clientEmail: activeDraft.email,
            notes: activeDraft.notes,
          },
        });
        if (confirmedResult.success) {
          const confirmedBooking: ConfirmedPaywayBooking = {
            appointmentId: confirmedResult.appointmentId,
            attemptId: 'zero-deposit',
            serviceName: activeDraft.serviceName,
            barber: activeDraft.barber,
            date: activeDraft.date,
            time: activeDraft.time,
            clientName: activeDraft.name,
            depositArs: 0,
            servicePriceArs: confirmedResult.calculation.originalPriceArs,
            benefitType: confirmedResult.calculation.benefitType,
            benefitCode: confirmedResult.calculation.code,
            originalPriceArs: confirmedResult.calculation.originalPriceArs,
            discountAmountArs: confirmedResult.calculation.discountAmountArs,
            finalPriceArs: confirmedResult.calculation.finalPriceArs,
            onlineDepositArs: confirmedResult.calculation.onlineDepositArs,
            inPersonBalanceArs: confirmedResult.calculation.inPersonBalanceArs,
          };
          paidAppointmentsRef.current.add(confirmedResult.appointmentId);
          persistConfirmedBooking(confirmedBooking);
          setSmartPhase('idle');
          setSmartError(null);
          setConfirmed(confirmedBooking);
          notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
          setOpen(false);
          return;
        }
        setSmartPhase('idle');
        setModalDiscountError(formatUserErrorWithCode('No pudimos confirmar el turno con el beneficio. Intentá nuevamente.', 'PW-ZERO-FAIL'));
        return;
      }

      const sanitizedDraft: PaywayDraft = {
        barber: activeDraft.barber,
        serviceName: activeDraft.serviceName,
        date: activeDraft.date,
        time: activeDraft.time,
        name: activeDraft.name,
        email: activeDraft.email,
        phone: activeDraft.phone,
        notes: activeDraft.notes ?? '',
        benefitCode: quote.code,
      };
      const response = await preparePaywayCheckoutFn({ data: sanitizedDraft });
      if (response.ready) {
        const effectiveExpiry = computeSyncedHoldExpiryMs(response.checkout.expiresAt, response.checkout.serverNow);
        draftRef.current = {
          ...activeDraft,
          benefitCode: quote.code,
          benefitQuote: quote,
          invalidBenefitNotice: undefined,
        };
        setCheckout(response.checkout);
        setHoldExpiresAtMs(effectiveExpiry);
        setHoldRemainingSec(Math.max(0, Math.ceil((effectiveExpiry - Date.now()) / 1000)));
        setModalDiscountApplied(quote);
        setModalDiscountCode(quote.code);
        setInvalidBenefitNotice(null);
        setModalDiscountError(null);
      } else {
        setModalDiscountApplied(null);
        setModalDiscountError(
          formatUserErrorWithCode(
            response.message || 'No pudimos actualizar el importe con el descuento.',
            response.errorCode || 'PW-PREP-BEN',
          ),
        );
      }
    } catch (err: unknown) {
      setSmartPhase('idle');
      setModalDiscountApplied(null);
      setModalDiscountError(formatUserErrorWithCode(mapBenefitErrorMessage(err), getBenefitErrorCode(err)));
    } finally {
      modalDiscountInFlightRef.current = false;
      setModalDiscountLoading(false);
    }
  }

  async function pay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (paying.current || terminal || !checkout || paidAppointmentsRef.current.has(checkout.appointmentId)) return;
    if (isLiquid && readConfirmationSoundEnabled()) {
      unlockConfirmationAudio();
    }
    const form = event.currentTarget;

    setSubmitAttempted(true);

    const hasFundingError =
      showFundingSelector &&
      (isPanEmpty ? effectiveFundingType === null : detected.requiresFundingSelection || !detected.methodId);
    const hasPanError =
      isPanEmpty ||
      isPanIncomplete ||
      panValidation.status === 'invalid' ||
      !detected.isSupported ||
      (!hasFundingError && !detected.methodId);
    const hasExpiryError = isExpiryIncomplete || expiryValidation.status === 'invalid';
    const hasCvvError = isCvvEmpty || cvvValidation.status === 'invalid';
    const hasHolderError = isHolderEmpty || holderValidation.status === 'invalid';
    const hasDniError = isDniEmpty || dniValidation.status === 'invalid';

    if (hasFundingError || hasPanError || hasExpiryError || hasCvvError || hasHolderError || hasDniError) {
      if (hasPanError) {
        (form.elements.namedItem('card_number') as HTMLElement | null)?.focus();
      } else if (hasFundingError) {
        (form.querySelector('.payway-funding-option') as HTMLElement | null)?.focus();
      } else if (hasExpiryError) {
        if (!month) {
          (form.elements.namedItem('card_expiration_month') as HTMLElement | null)?.focus();
        } else {
          (form.elements.namedItem('card_expiration_year') as HTMLElement | null)?.focus();
        }
      } else if (hasCvvError) {
        (form.elements.namedItem('security_code') as HTMLElement | null)?.focus();
      } else if (hasHolderError) {
        (form.elements.namedItem('card_holder_name') as HTMLElement | null)?.focus();
      } else if (hasDniError) {
        (form.elements.namedItem('card_holder_doc_number') as HTMLElement | null)?.focus();
      }
      return;
    }

    paying.current = true;
    setStage('tokenizing');
    setSmartError(null);
    setSmartPhase('processing');
    setResult(null);
    let sent = false;
    const submittedFundingType = effectiveFundingType;
    const submittedDualMode = detected.supportsCredit && detected.supportsDebit;
    try {
      const token = await tokenizePaywayForm(form, checkout);
      const paymentMethodEl = form.elements.namedItem('paymentMethod') as HTMLInputElement | HTMLSelectElement | null;
      const paymentMethodId = Number(paymentMethodEl?.value || detected.methodId || 0);
      form.reset(); // Clear all card values before calling Kani.
      resetFormState();
      setStage('paying'); sent = true;
      const response = await payPaywayDepositFn({ data: {
        appointmentId: checkout.appointmentId, attemptId: checkout.attemptId,
        accessToken: checkout.accessToken, ...token, paymentMethodId,
      } });
      // A rejection consumes this attempt; a new server attempt is required, never reuse it.
      if (response.state !== 'recoverable') setCheckout(null);
      if (response.state === 'approved' && response.appointmentConfirmed === true) {
        clearActiveAttempt();
        setConsecutiveRejections(0);
        const activeDraft = draftRef.current;
        const confirmedBooking: ConfirmedPaywayBooking = {
          appointmentId: checkout.appointmentId,
          attemptId: checkout.attemptId,
          serviceName: activeDraft?.serviceName ?? 'Corte',
          barber: activeDraft?.barber ?? 'Lautaro',
          date: activeDraft?.date ?? '',
          time: activeDraft?.time ?? '',
          clientName: activeDraft?.name ?? '',
          depositArs: checkout.depositArs,
          servicePriceArs: activeDraft?.benefitQuote?.originalPriceArs ?? resolveServicePrice(activeDraft?.serviceName ?? 'Corte', configuredServices),
          benefitType: activeDraft?.benefitQuote?.type ?? null,
          benefitCode: activeDraft?.benefitCode ?? null,
          originalPriceArs: activeDraft?.benefitQuote?.originalPriceArs ?? null,
          discountAmountArs: activeDraft?.benefitQuote?.discountAmountArs ?? null,
          finalPriceArs: activeDraft?.benefitQuote?.finalPriceArs ?? null,
          onlineDepositArs: activeDraft?.benefitQuote?.onlineDepositArs ?? null,
          inPersonBalanceArs: activeDraft?.benefitQuote?.inPersonBalanceArs ?? null,
        };
        paidAppointmentsRef.current.add(checkout.appointmentId);
        persistConfirmedBooking(confirmedBooking);
        setResult(response);
        setSmartPhase('idle');
        setSmartError(null);
        setConfirmed(confirmedBooking);
        notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
        setOpen(false);
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
        return;
      }
      if (response.state === 'rejected') {
        clearActiveAttempt();
        setPendingCheck(null);
        setResult(response);
        const nextRej = consecutiveRejections + 1;
        setConsecutiveRejections(nextRej);
        const isParamMethodMismatch =
          typeof response.errorCode === 'string' && response.errorCode.startsWith('PW-PAY-PARAM-PAYMENT_METHOD');
        const suggestedOtherOption =
          submittedFundingType === 'debit'
            ? '«Crédito / Prepaga»'
            : submittedFundingType === 'credit'
              ? '«Débito»'
              : 'la otra opción (Crédito / Prepaga o Débito)';
        const { subtitle: rejSubtitle, detail: rejDetail } = describePaywayRejectionReason(
          response.errorCode,
          response.message,
        );
        const firstDualModeTip =
          submittedDualMode && submittedFundingType === 'debit'
            ? 'Si tu tarjeta es de crédito o prepaga (Mercado Pago, Ualá, Prex, Lemon), tocá «Volver a intentar» y elegí «Crédito / Prepaga».'
            : submittedDualMode && submittedFundingType === 'credit'
              ? 'Si tu tarjeta es de débito, tocá «Volver a intentar» y elegí «Débito».'
              : null;
        const retryTip = isParamMethodMismatch
          ? `Tocá «Volver a intentar» y probá seleccionando ${suggestedOtherOption}.`
          : nextRej >= 2
            ? 'Si usás Mercado Pago, Ualá, Prex, Lemon o Personal Pay, elegí «Crédito / Prepaga».'
            : firstDualModeTip;
        setSmartError({
          kind: 'payment_rejected',
          subtitle: rejSubtitle,
          detail: rejDetail,
          tip: retryTip,
          code: response.errorCode || 'PW-PAY-REJ',
          canRetry: true,
        });
        setSmartPhase('error');
        return;
      }
      if (response.state === 'review') {
        clearActiveAttempt();
        setPendingCheck(null);
        setResult(response);
        setSmartError({
          kind: 'payment_review',
          detail: response.message || PAYWAY_MESSAGES.late_review,
          code: response.errorCode || 'PW-PAY-REV',
          canRetry: false,
        });
        setSmartPhase('error');
        return;
      }
      if (response.state === 'unknown' || response.state === 'verifying') {
        const activeDraft = draftRef.current;
        persistActiveAttempt({
          appointmentId: checkout.appointmentId,
          attemptId: checkout.attemptId,
          accessToken: checkout.accessToken,
          depositArs: checkout.depositArs,
          barber: activeDraft?.barber,
          serviceName: activeDraft?.serviceName,
          date: activeDraft?.date,
          time: activeDraft?.time,
          clientName: activeDraft?.name,
        });
        setPendingCheck({
          appointmentId: checkout.appointmentId,
          attemptId: checkout.attemptId,
          accessToken: checkout.accessToken,
          depositArs: checkout.depositArs,
        });
        setIsVerifying(true);
        setPollExhausted(false);
        setResult({
          ...response,
          errorCode: response.errorCode || 'PW-PAY-UNK',
        });
        setSmartPhase('prolonged');
        return;
      }
      setResult(response);
      setSmartError({
        kind: 'payment_unavailable',
        detail: response.message || PAYWAY_MESSAGES.technical_error,
        code: response.errorCode || 'PW-PAY-ERR',
        canRetry: true,
      });
      setSmartPhase('error');
    } catch (err) {
      if (sent && checkout) {
        const activeDraft = draftRef.current;
        persistActiveAttempt({
          appointmentId: checkout.appointmentId,
          attemptId: checkout.attemptId,
          accessToken: checkout.accessToken,
          depositArs: checkout.depositArs,
          barber: activeDraft?.barber,
          serviceName: activeDraft?.serviceName,
          date: activeDraft?.date,
          time: activeDraft?.time,
          clientName: activeDraft?.name,
        });
        setPendingCheck({
          appointmentId: checkout.appointmentId,
          attemptId: checkout.attemptId,
          accessToken: checkout.accessToken,
          depositArs: checkout.depositArs,
        });
        setIsVerifying(true);
        setPollExhausted(false);
        const catchCode = isLikelyNetworkError(err) ? 'PW-PAY-NET' : 'PW-PAY-EX';
        setResult({ state: 'unknown', message: PAYWAY_MESSAGES.verifying, errorCode: catchCode });
        setSmartPhase('prolonged');
        setCheckout(null);
      } else {
        const isTokErr =
          (typeof PaywayTokenizationError === 'function' && err instanceof PaywayTokenizationError) ||
          (typeof err === 'object' &&
            err !== null &&
            (err as Record<string, unknown>).name === 'PaywayTokenizationError' &&
            typeof (err as Record<string, unknown>).code === 'string');
        const tokErr = isTokErr ? (err as PaywayTokenizationError) : null;
        const tokCode = tokErr
          ? tokErr.code
          : isLikelyNetworkError(err)
            ? 'PW-TOK-NET'
            : 'PW-TOK-ERR';
        let detail = isLikelyNetworkError(err)
          ? 'Se perdió la conexión antes de enviar el pago. Verificá tu red e intentá nuevamente.'
          : 'No pudimos validar la tarjeta. Revisá sus datos e intentá nuevamente.';
        if (tokErr?.field) {
          if (tokErr.field === 'expiry') {
            detail = 'Payway rechazó la fecha de vencimiento de la tarjeta. Verificá mes y año e intentá nuevamente.';
            markTouched('expiry');
          } else if (tokErr.field === 'cvv') {
            detail = 'Payway rechazó el código de seguridad (CVV). Revisalo e intentá nuevamente.';
            markTouched('cvv');
          } else if (tokErr.field === 'pan') {
            detail = 'Payway rechazó el número de tarjeta ingresado. Revisalo o probá con otra tarjeta.';
            markTouched('cardNumber');
          } else if (tokErr.field === 'dni') {
            detail = 'Payway rechazó el DNI ingresado. Verificalo e intentá nuevamente.';
            markTouched('dni');
          } else if (tokErr.field === 'holder') {
            detail = 'Payway rechazó el nombre del titular ingresado. Verificalo e intentá nuevamente.';
            markTouched('cardHolder');
          }
        }
        setResult({ state: 'recoverable', message: detail, errorCode: tokCode });
        setSmartError({
          kind: 'tokenize',
          detail,
          code: tokCode,
          canRetry: true,
        });
        setSmartPhase('error');
      }
    } finally {
      if (sent) {
        form.reset();
        resetFormState();
      } else {
        setCvv('');
        const cvvEl = form.elements.namedItem('security_code') as HTMLInputElement | null;
        if (cvvEl) cvvEl.value = '';
      }
      paying.current = false;
      setStage('idle');
    }
  }

  async function handleManualCheckStatus() {
    if (!pendingCheck || manualStatusChecking) return;
    setManualStatusChecking(true);
    try {
      const statusRes = await checkPaywayPaymentStatusFn({
        data: {
          appointmentId: pendingCheck.appointmentId,
          attemptId: pendingCheck.attemptId,
          accessToken: pendingCheck.accessToken,
        },
      });
      if (statusRes.state === 'approved' && statusRes.appointmentConfirmed) {
        clearActiveAttempt();
        setConsecutiveRejections(0);
        setIsVerifying(false);
        const activeDraft = draftRef.current;
        const confirmedBooking: ConfirmedPaywayBooking = {
          appointmentId: pendingCheck.appointmentId,
          attemptId: pendingCheck.attemptId,
          serviceName: activeDraft?.serviceName ?? 'Corte',
          barber: activeDraft?.barber ?? 'Lautaro',
          date: activeDraft?.date ?? '',
          time: activeDraft?.time ?? '',
          clientName: activeDraft?.name ?? '',
          depositArs: pendingCheck.depositArs,
          servicePriceArs: resolveServicePrice(activeDraft?.serviceName ?? 'Corte', configuredServices),
        };
        paidAppointmentsRef.current.add(pendingCheck.appointmentId);
        persistConfirmedBooking(confirmedBooking);
        setResult(statusRes);
        setSmartPhase('idle');
        setSmartError(null);
        setPendingCheck(null);
        setConfirmed(confirmedBooking);
        notifyVerifiedConfirmationSound(confirmedBooking.appointmentId);
        setOpen(false);
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
        return;
      }
      if (statusRes.state === 'rejected') {
        clearActiveAttempt();
        setIsVerifying(false);
        setPendingCheck(null);
        setPollExhausted(false);
        setResult(statusRes);
        setSmartError({
          kind: 'payment_rejected',
          detail: statusRes.message || PAYWAY_MESSAGES.rejected,
          code: statusRes.errorCode || 'PW-CHK-REJ',
          canRetry: true,
        });
        setSmartPhase('error');
        return;
      }
      if (statusRes.state === 'review') {
        clearActiveAttempt();
        setIsVerifying(false);
        setPendingCheck(null);
        setResult(statusRes);
        setSmartError({
          kind: 'payment_review',
          detail: statusRes.message || PAYWAY_MESSAGES.late_review,
          code: statusRes.errorCode || 'PW-CHK-REV',
          canRetry: false,
        });
        setSmartPhase('error');
        return;
      }
      setResult(statusRes);
      setSmartPhase('prolonged');
    } catch {
      setSmartPhase('prolonged');
    } finally {
      setManualStatusChecking(false);
    }
  }

  async function handleRenewExpiredHold() {
    const activeDraft = draftRef.current;
    if (renewingHold || paying.current || opening.current) return;
    if (!activeDraft) {
      setOpen(false);
      resetFormState();
      return;
    }
    setRenewingHold(true);
    const expiredAppointmentId = checkout?.appointmentId;
    try {
      if (
        expiredAppointmentId &&
        typeof releaseUnpaidBookingHoldFn === 'function' &&
        !paidAppointmentsRef.current.has(expiredAppointmentId)
      ) {
        await releaseUnpaidBookingHoldFn({ data: { appointmentId: expiredAppointmentId } }).catch(() => {});
      }
      clearActiveAttempt();
      setCheckout(null);
      setTaloCheckout(null);
      setTaloError(null);
      setTaloStatusNotice(null);
      setSelectedMethod('PAYWAY');
      setHoldExpiresAtMs(null);
      setHoldRemainingSec(null);
      await begin(activeDraft, { suppressSlotConflictThrow: true });
    } finally {
      setRenewingHold(false);
    }
  }

  function handleSmartRetry() {
    if (hasPendingPayment || isVerifying || paying.current || opening.current) return;
    if (smartError?.kind === 'tokenize' && checkout) {
      setSmartError(null);
      setSmartPhase('idle');
      setResult(null);
      if (!cardHolder && draftRef.current?.name) {
        setCardHolder(normalizeCardholderName(draftRef.current.name));
      }
      return;
    }
    const activeDraft = draftRef.current;
    if (!activeDraft) {
      setSmartPhase('idle');
      setSmartError(null);
      setOpen(false);
      return;
    }
    setSmartError(null);
    setSmartPhase('idle');
    setResult(null);
    void begin(activeDraft, { suppressSlotConflictThrow: true });
  }

  function handleBackToBooking() {
    if (paying.current || opening.current) return;
    setOpen(false);
    if (!hasPendingPayment && !isVerifying && !pollExhausted) {
      setSmartPhase('idle');
      setSmartError(null);
    }
    resetFormState();
  }

  function startNewReservation() {
    clearConfirmedBookingView();
    clearActiveAttempt();
    clearMpActiveAttempt();
    clearBookingDraft();
    resetFormState();
    draftRef.current = null;
    setConsecutiveRejections(0);
    setRenewingHold(false);
    setPendingCheck(null);
    setIsVerifying(false);
    setPollExhausted(false);
    setSmartPhase('idle');
    setSmartError(null);
    setConfirmed(null);
    setResult(null);
    setCheckout(null);
    setInvalidBenefitNotice(null);
    setOpen(false);
  }

  function handleCardNumberChange(e: React.ChangeEvent<HTMLInputElement>) {
    const prevDigits = cardNumber.replace(/\D/g, '');
    const digits = e.target.value.replace(/\D/g, '');
    const nextRaw = detectCardNetwork(digits, checkout?.methods ?? [], null);
    const nextFunding =
      !nextRaw.supportsCredit && nextRaw.supportsDebit
        ? 'debit'
        : nextRaw.supportsCredit && !nextRaw.supportsDebit
          ? 'credit'
          : cardFundingType;
    const tempDetected = detectCardNetwork(digits, checkout?.methods ?? [], nextFunding);
    const maxDigits = tempDetected.lengths[tempDetected.lengths.length - 1] ?? 19;
    const truncated = digits.slice(0, maxDigits);
    const formatted = formatCardPan(truncated, tempDetected.gaps);
    setCardNumber(formatted);
    const tempValidation = validatePan(formatted, tempDetected, checkout?.methods ?? []);
    if (tempValidation.status !== 'idle' || (prevDigits.length >= (tempDetected.lengths[0] ?? 16) && truncated.length < prevDigits.length) || (prevDigits.length > 0 && !truncated)) {
      markTouched('cardNumber');
    }
  }

  function handleCvvChange(e: React.ChangeEvent<HTMLInputElement>) {
    const prevDigits = cvv.replace(/\D/g, '');
    const digits = e.target.value.replace(/\D/g, '').slice(0, detected.codeSize);
    setCvv(digits);
    if (digits.length === detected.codeSize || (prevDigits.length > 0 && digits.length < prevDigits.length)) {
      markTouched('cvv');
    }
  }

  function handleDniChange(e: React.ChangeEvent<HTMLInputElement>) {
    const prevDigits = dni.replace(/\D/g, '');
    const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
    setDni(formatDni(digits));
    if (digits.length >= 7 || (prevDigits.length > 0 && digits.length < prevDigits.length)) {
      markTouched('dni');
    }
  }

  if (confirmed) {
    return (
      <BookingConfirmedScreen
        confirmed={confirmed}
        onHomeClick={startNewReservation}
        homeUrl={homeUrl}
      />
    );
  }

  return (
    <div className="payway-reservation">
      <Booking
        variant="v3"
        experimentalMotion={experimentalMotion}
        onPaymentRequest={begin}
        paymentActionLabel={hasReviewNotice ? 'Ver detalle de revisión' : hasPendingPayment ? 'Ver estado del pago' : undefined}
        paymentNotice={
          hasReviewNotice ? (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-600 dark:text-amber-400" role="alert">
              <p className="font-semibold">Pago registrado en revisión</p>
              <p className="mt-1 text-xs opacity-90">{PAYWAY_MESSAGES.late_review}</p>
            </div>
          ) : hasPendingPayment ? (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-600 dark:text-amber-400" role="alert">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse inline-block" />
                <p className="font-semibold">Pago en verificación</p>
              </div>
              <p className="mt-1 text-xs opacity-90">
                Estamos comprobando tu pago. Podés cerrar o ver el estado en cualquier momento. No vuelvas a pagar mientras la verificación esté pendiente.
              </p>
            </div>
          ) : undefined
        }
        isPaymentChecking={isPaymentChecking}
        hasActivePaymentAttempt={hasPendingPayment || hasReviewNotice || result?.state === 'unknown'}
        suppressDraftRecovery={Boolean(initialAttempt || hasPendingPayment || hasReviewNotice || isPaymentChecking || confirmed || open)}
        initialStep={initialAttempt ? 4 : undefined}
        initialService={
          initialAttempt?.serviceName?.toLowerCase().includes('barba') && !initialAttempt?.serviceName?.toLowerCase().includes('corte')
            ? 'barba'
            : initialAttempt?.serviceName?.toLowerCase().includes('barba')
              ? 'corte-barba'
              : initialAttempt
                ? 'corte'
                : undefined
        }
        initialBarber={(initialAttempt?.barber as any) ?? undefined}
        initialDate={initialAttempt?.date}
        initialTime={initialAttempt?.time}
        initialContact={initialAttempt?.clientName ? { name: initialAttempt.clientName, email: '', phone: '', notes: '' } : undefined}
        externalBenefitSync={externalBenefitSync}
        externalSlotConflictSync={externalSlotConflictSync}
      />
      {(() => {
        const activeSmartPhase: SmartConfirmationPhase =
          smartPhase !== 'idle'
            ? smartPhase
            : isVerifying || pollExhausted || result?.state === 'unknown'
              ? 'prolonged'
              : preparing || stage !== 'idle'
                ? 'processing'
                : 'idle';
        const isSmartStatusView = activeSmartPhase !== 'idle';
        const isProcessingLock = activeSmartPhase === 'processing' || paying.current || opening.current;
        const isHoldExpired =
          Boolean(checkout) &&
          !terminal &&
          !isApprovedConfirmed &&
          holdRemainingSec === 0 &&
          stage === 'idle' &&
          !paying.current &&
          !hasPendingPayment &&
          !isVerifying &&
          !pollExhausted;

        const releaseHoldAndClose = () => {
          const appointmentToRelease = checkout?.appointmentId;
          const canReleaseUnpaidHold =
            Boolean(appointmentToRelease) &&
            !terminal &&
            stage === 'idle' &&
            !paying.current &&
            !hasPendingPayment &&
            !isVerifying &&
            !pollExhausted &&
            !paidAppointmentsRef.current.has(appointmentToRelease!);
          if (canReleaseUnpaidHold && appointmentToRelease) {
            if (typeof releaseUnpaidBookingHoldFn === 'function') {
              void releaseUnpaidBookingHoldFn({ data: { appointmentId: appointmentToRelease } }).catch(() => {});
            }
            clearActiveAttempt();
            setCheckout(null);
            setHoldExpiresAtMs(null);
            setHoldRemainingSec(null);
          }
          setMpRedirectNotice(false);
          setOpen(false);
          resetFormState();
          if (!hasPendingPayment && !isVerifying && !pollExhausted) {
            setSmartPhase('idle');
            setSmartError(null);
          }
        };

        return (
      <Dialog
        open={open}
        onOpenChange={value => {
          if (!isProcessingLock) {
            if (!value) {
              releaseHoldAndClose();
            } else {
              setOpen(true);
            }
          }
        }}
      >
        <DialogContent
          className={isSmartStatusView ? 'payway-checkout smart-confirm-modal' : 'payway-checkout'}
          showCloseButton={false}
          onEscapeKeyDown={e => { if (isProcessingLock) e.preventDefault(); }}
          onPointerDownOutside={e => { if (isProcessingLock) e.preventDefault(); }}
        >
          {!isSmartStatusView && (
          <div className="payway-checkout-header">
            <DialogTitle className="payway-checkout-title">
              {selectedMethod === 'TALO' ? 'Pagá la seña por transferencia' : 'Pagá la seña con Payway'}
            </DialogTitle>
            <DialogClose
              className="payway-modal-close"
              aria-label="Cerrar"
              disabled={isProcessingLock}
            >
              <X size={16} aria-hidden="true" />
            </DialogClose>
            <DialogDescription className="payway-checkout-subtitle">
              {checkout
                ? `Seña: ${money(checkout.depositArs ?? 0)} · Pago seguro · Kani Barber Studio`
                : 'Pago seguro de seña · Kani Barber Studio'}
            </DialogDescription>
          </div>
          )}
          {!isSmartStatusView && checkout && !terminal && supportsTaloTransfer(draftRef.current?.barber) && (
            <div
              className="payway-gateway-tabs grid grid-cols-2 gap-1.5 rounded-2xl border border-border/60 bg-black/[0.04] dark:bg-white/[0.05] p-1 mt-1.5 mb-1"
              role="tablist"
              aria-label="Elegí cómo pagar la seña"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedMethod === 'TALO'}
                onClick={() => void handleSelectTaloMethod()}
                className={`payway-gateway-tab rounded-xl border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  selectedMethod === 'TALO'
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-transparent bg-transparent text-foreground/80 hover:text-foreground'
                }`}
              >
                {selectedMethod === 'TALO' && <Check size={12} aria-hidden="true" />}
                <span>Transferencia (Talo)</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedMethod === 'PAYWAY'}
                disabled={taloChecking}
                onClick={() => {
                  if (isHoldExpired) {
                    void handleRenewExpiredHold();
                    return;
                  }
                  setSelectedMethod('PAYWAY');
                }}
                className={`payway-gateway-tab rounded-xl border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors flex items-center justify-center gap-1.5 ${
                  selectedMethod === 'PAYWAY'
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-transparent bg-transparent text-foreground/80 hover:text-foreground disabled:opacity-50'
                }`}
              >
                {selectedMethod === 'PAYWAY' && <Check size={12} aria-hidden="true" />}
                <span>Tarjeta (Payway)</span>
              </button>
            </div>
          )}
          {isSmartStatusView && (
            <>
              <BookingConfirmationStatusView
                phase={activeSmartPhase}
                errorKind={smartError?.kind ?? (result?.state === 'review' ? 'payment_review' : hasPendingPayment ? 'pending_unknown' : null)}
                errorSubtitle={smartError?.subtitle ?? null}
                errorDetail={smartError?.detail ?? result?.message ?? null}
                errorTip={smartError?.tip ?? null}
                errorCode={smartError?.code ?? (result?.state && result.state !== 'approved' ? result.errorCode ?? null : null)}
                canRetry={Boolean(smartError?.canRetry && !hasPendingPayment && !isVerifying)}
                canCheckStatus={Boolean(pendingCheck)}
                isCheckingStatus={manualStatusChecking}
                onRetry={handleSmartRetry}
                onCheckStatus={handleManualCheckStatus}
                onBackToBooking={activeSmartPhase === 'processing' ? undefined : handleBackToBooking}
              />
              {mpRedirectNotice && activeSmartPhase === 'processing' && (
                <p
                  role="status"
                  className="text-xs text-center text-muted-foreground mt-3 px-2"
                >
                  Tu horario queda reservado por <strong>7 minutos</strong> mientras completás el pago en Mercado Pago.
                </p>
              )}
            </>
          )}
          {!isSmartStatusView && result && !isVerifying && !pollExhausted && result.state !== 'unknown' && result.state !== 'review' && (
            <p role={result.state === 'approved' ? 'status' : 'alert'} className="payway-result">
              {result.state === 'approved' ? result.message : formatUserErrorWithCode(result.message, result.errorCode)}
            </p>
          )}
          {!isSmartStatusView && checkout && !terminal && selectedMethod === 'TALO' && (
            <div className="payway-checkout-body space-y-3">
              {holdRemainingSec !== null && holdRemainingSec > 0 && (
                <div
                  role="status"
                  aria-live="off"
                  className="payway-hold-countdown flex items-center gap-2 rounded-xl border border-border/70 bg-background/60 px-3 py-1.5 text-xs text-muted-foreground"
                >
                  <Clock size={14} className="shrink-0" aria-hidden="true" />
                  <span>
                    Tu horario queda reservado por{' '}
                    <strong className="tabular-nums text-foreground">{formatHoldCountdown(holdRemainingSec)}</strong>
                  </span>
                </div>
              )}
              {isHoldExpired && (
                <div
                  role="alert"
                  className="payway-hold-expired space-y-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-3 text-xs text-foreground"
                >
                  <p className="font-medium leading-snug">
                    Venció tu reserva de 7 min. Podés intentar de nuevo o elegir otro horario.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="rounded-full"
                      disabled={renewingHold || stage !== 'idle'}
                      onClick={() => void handleRenewExpiredHold()}
                    >
                      {renewingHold ? 'Reservando…' : 'Volver a reservar'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      disabled={renewingHold}
                      onClick={releaseHoldAndClose}
                    >
                      Otro horario
                    </Button>
                  </div>
                </div>
              )}
              {!isHoldExpired && taloPreparing && (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                  <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  <span>Generando Alias y CVU…</span>
                </div>
              )}
              {!isHoldExpired && taloError && (
                <p role="alert" className="rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-snug text-foreground">
                  {taloError}
                </p>
              )}
              {!isHoldExpired && !taloPreparing && taloCheckout && (
                <div className="payway-talo-card space-y-2.5 text-xs">
                  <div className="payway-talo-amount-row flex items-center justify-between rounded-2xl px-3.5 py-2.5">
                    <span className="text-muted-foreground">Monto a transferir</span>
                    <strong className="text-base tabular-nums text-foreground">{money(taloCheckout.amountArs)}</strong>
                  </div>
                  {taloCheckout.environment === 'sandbox' && (
                    <span className="inline-block rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                      Modo Sandbox
                    </span>
                  )}
                  <div className="space-y-2">
                    <div className="payway-talo-row flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[11px] text-muted-foreground">Alias</p>
                        <p className="truncate font-mono text-[13px] font-medium text-foreground">{taloCheckout.alias}</p>
                      </div>
                      <button
                        type="button"
                        className="payway-talo-copy-btn inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-medium shrink-0"
                        onClick={() => handleCopyTaloField('alias', taloCheckout.alias)}
                      >
                        {taloCopiedField === 'alias' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        <span>{taloCopiedField === 'alias' ? 'Copiado' : 'Copiar'}</span>
                      </button>
                    </div>
                    <div className="payway-talo-row flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[11px] text-muted-foreground">CVU</p>
                        <p className="truncate font-mono text-[13px] font-medium text-foreground">{taloCheckout.cvu}</p>
                      </div>
                      <button
                        type="button"
                        className="payway-talo-copy-btn inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-medium shrink-0"
                        onClick={() => handleCopyTaloField('cvu', taloCheckout.cvu)}
                      >
                        {taloCopiedField === 'cvu' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        <span>{taloCopiedField === 'cvu' ? 'Copiado' : 'Copiar'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 px-1 text-[11.5px] text-muted-foreground">
                    <Loader2 size={12} className="animate-spin shrink-0" aria-hidden="true" />
                    <span>Esperando acreditación automática…</span>
                  </div>
                  {taloStatusNotice && (
                    <p
                      role="status"
                      className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-[11.5px] leading-snug text-foreground"
                    >
                      {taloStatusNotice}
                    </p>
                  )}
                  <Button
                    type="button"
                    className="payway-talo-verify-btn w-full"
                    disabled={taloChecking}
                    onClick={() => void handleVerifyTaloNow()}
                  >
                    {taloChecking ? 'Verificando…' : 'Ya transferí'}
                  </Button>
                </div>
              )}
            </div>
          )}
          {checkout && !terminal && selectedMethod === 'PAYWAY' && (
            <form
              onSubmit={pay}
              autoComplete="on"
              noValidate
              data-private="redact"
              data-sensitive="true"
              className="payway-card-form"
              style={isSmartStatusView ? { display: 'none' } : undefined}
              aria-hidden={isSmartStatusView || undefined}
            >
              <input type="hidden" name="paymentMethod" value={detected.methodId ?? ''} />
              <div className="payway-checkout-body">
                {!isApprovedConfirmed && holdRemainingSec !== null && holdRemainingSec > 0 && (
                  <div
                    role="status"
                    aria-live="off"
                    className="payway-hold-countdown flex items-center gap-2 rounded-xl border border-border/70 bg-background/60 px-3 py-1.5 text-xs text-muted-foreground mb-2"
                  >
                    <Clock size={14} className="shrink-0" aria-hidden="true" />
                    <span>
                      Tu horario queda reservado por{' '}
                      <strong className="tabular-nums text-foreground">{formatHoldCountdown(holdRemainingSec)}</strong>
                    </span>
                  </div>
                )}
                {isHoldExpired && (
                  <div
                    role="alert"
                    className="payway-hold-expired space-y-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-foreground mb-3"
                  >
                    <p className="font-medium">
                      Venció la reserva temporal de 7 minutos. Podés volver a reservar este mismo horario si sigue libre o elegir otro. (Cód: PW-HOLD-EXP)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={renewingHold || stage !== 'idle'}
                        onClick={() => void handleRenewExpiredHold()}
                      >
                        {renewingHold ? 'Reservando…' : 'Volver a reservar este horario'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={renewingHold}
                        onClick={releaseHoldAndClose}
                      >
                        Elegir horario nuevamente
                      </Button>
                    </div>
                  </div>
                )}
                {modalDiscountOpen && !isApprovedConfirmed && (
                  <div className="payway-discount-retry-box" role="region" aria-label="Código de descuento">
                    {!modalDiscountApplied ? (
                      <>
                        <div className="payway-discount-retry-notice" role="status" aria-live="polite">
                          <CircleAlert size={14} className="payway-benefit-warning-icon shrink-0" aria-hidden="true" />
                          <p className="payway-discount-retry-text">
                            No pudimos aplicar el descuento. Revisá el código o continuá con la seña habitual.
                          </p>
                        </div>
                        <div className="payway-discount-retry-row">
                          <Input
                            type="text"
                            aria-label="Código de descuento"
                            placeholder="Código de descuento"
                            value={modalDiscountCode}
                            disabled={modalDiscountLoading || stage !== 'idle'}
                            className="payway-discount-retry-input"
                            onChange={e => {
                              setModalDiscountCode(e.target.value.toUpperCase());
                              if (modalDiscountError) setModalDiscountError(null);
                            }}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleModalApplyDiscount();
                              }
                            }}
                          />
                          <Button
                            type="button"
                            className="payway-discount-retry-btn"
                            disabled={modalDiscountLoading || stage !== 'idle' || !modalDiscountCode.trim()}
                            onClick={() => void handleModalApplyDiscount()}
                          >
                            {modalDiscountLoading ? 'Validando…' : 'Aplicar'}
                          </Button>
                        </div>
                        {modalDiscountError && (
                          <p className="payway-discount-retry-error" role="alert" aria-live="polite">
                            {modalDiscountError}
                          </p>
                        )}
                      </>
                    ) : (
                      <div className="payway-discount-applied-inline" role="status" aria-live="polite">
                        <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
                        <span>
                          Descuento <strong>{modalDiscountApplied.code}</strong> aplicado · Seña:{' '}
                          <strong>{money(checkout.depositArs ?? modalDiscountApplied.onlineDepositArs)}</strong>
                        </span>
                      </div>
                    )}
                  </div>
                )}
                <fieldset disabled={stage !== 'idle'}>
                  {/* Card Number with integrated network badge (100%) */}
                  <label className="payway-field-label">
                    <span>Número de tarjeta</span>
                    <div className={`field-control payway-card-pan-control ${panStatus}`}>
                      <div className="payway-card-brand-slot">
                        <CardBrandBadge brand={detected.brand} />
                      </div>
                      <Input
                        id="card-number"
                        name="card_number"
                        type="text"
                        aria-label="Número de tarjeta"
                        inputMode="numeric"
                        autoComplete="cc-number"
                        maxLength={23}
                        placeholder="0000 0000 0000 0000"
                        className="payway-card-pan-input"
                        value={cardNumber}
                        onChange={handleCardNumberChange}
                        onBlur={() => markTouched('cardNumber')}
                        aria-invalid={panStatus === 'invalid'}
                        aria-describedby={panError ? 'card-number-error' : undefined}
                        required
                      />
                      {renderFeedback(panStatus)}
                    </div>
                    {panError && (
                      <span id="card-number-error" className="field-validation-message" role="alert">
                        {panError}
                      </span>
                    )}
                  </label>

                  {showFundingSelector && (
                    <div className="payway-funding-group">
                      <span className="payway-field-label-text" id="payway-funding-label">
                        Tipo de tarjeta
                      </span>
                      <div className="payway-funding-options" role="group" aria-labelledby="payway-funding-label">
                        <button
                          type="button"
                          className="payway-funding-option"
                          aria-pressed={effectiveFundingType === 'credit'}
                          disabled={!isPanEmpty && detected.brand !== null && detected.isSupported && !detected.supportsCredit}
                          onClick={() => {
                            setCardFundingType('credit');
                            markTouched('fundingType');
                          }}
                        >
                          {effectiveFundingType === 'credit' && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
                          <span>Crédito / Prepaga</span>
                        </button>
                        <button
                          type="button"
                          className="payway-funding-option"
                          aria-pressed={effectiveFundingType === 'debit'}
                          disabled={!isPanEmpty && detected.brand !== null && detected.isSupported && !detected.supportsDebit}
                          onClick={() => {
                            setCardFundingType('debit');
                            markTouched('fundingType');
                          }}
                        >
                          {effectiveFundingType === 'debit' && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
                          <span>Débito</span>
                        </button>
                      </div>
                      {detected.brand === 'maestro' && !detected.supportsCredit && detected.supportsDebit ? (
                        <p className="payway-funding-hint">Maestro opera únicamente como Débito.</p>
                      ) : detected.brand === 'american-express' && detected.supportsCredit && !detected.supportsDebit ? (
                        <p className="payway-funding-hint">American Express opera únicamente como Crédito / Prepaga.</p>
                      ) : detected.brand === 'naranja' && detected.supportsCredit && !detected.supportsDebit ? (
                        <p className="payway-funding-hint">Tarjeta Naranja opera únicamente como Crédito / Prepaga.</p>
                      ) : showFundingError ? (
                        <p className="payway-funding-hint is-error" role="alert">
                          Elegí si tu tarjeta es Crédito / Prepaga o Débito. (Cód: PW-FORM-TYPE)
                        </p>
                      ) : (
                        <p className="payway-funding-hint">
                          Mercado Pago, Ualá, Prex o Lemon → Crédito / Prepaga.
                        </p>
                      )}
                    </div>
                  )}

                  {/* Expiry Month (70%) | Expiry Year (30%) */}
                  <div className="payway-field-group">
                    <span className="payway-field-label-text">Vencimiento de tarjeta</span>
                    <div className="payway-expiry-row">
                      <div className="payway-expiry-month-col">
                        <span className={`payway-select-control ${expiryStatus === 'valid' ? 'valid' : monthInvalid ? 'invalid' : ''}`}>
                          <select
                            id="card-expiration-month"
                            name="card_expiration_month"
                            aria-label="Mes de vencimiento"
                            autoComplete="cc-exp-month"
                            value={month}
                            onChange={e => {
                              const val = e.target.value;
                              setMonth(val);
                              if (year || !val || month) markTouched('expiry');
                            }}
                            onBlur={() => markTouched('expiry')}
                            className="payway-select"
                            aria-invalid={Boolean(expiryError)}
                            aria-describedby={expiryError ? 'expiry-error' : undefined}
                            required
                          >
                            <option value="">Mes</option>
                            {MONTH_OPTIONS.map(m => (
                              <option key={m.value} value={m.value} disabled={isCurrentYearSelected && m.num < currentMonth}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </span>
                      </div>

                      <div className="payway-expiry-year-col">
                        <span className={`payway-select-control ${expiryStatus === 'valid' ? 'valid' : yearInvalid ? 'invalid' : ''}`}>
                          <select
                            id="card-expiration-year"
                            name="card_expiration_year"
                            aria-label="Año de vencimiento"
                            autoComplete="cc-exp-year"
                            value={year}
                            onChange={e => {
                              const val = e.target.value;
                              setYear(val);
                              if (month || !val || year) markTouched('expiry');
                            }}
                            onBlur={() => markTouched('expiry')}
                            className="payway-select"
                            aria-invalid={Boolean(expiryError)}
                            aria-describedby={expiryError ? 'expiry-error' : undefined}
                            required
                          >
                            <option value="">Año</option>
                            {yearOptions.map(y => (
                              <option key={y.value} value={y.value}>
                                {y.label}
                              </option>
                            ))}
                          </select>
                          {expiryStatus === 'valid' && (
                            <span className="field-validation-icon valid" style={{ right: '28px' }} aria-hidden="true">
                              <Check size={14} />
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                    {expiryError && (
                      <span id="expiry-error" className="field-validation-message" role="alert">
                        {expiryError}
                      </span>
                    )}
                  </div>

                  {/* Security Code (CVV) 50% | DNI of Cardholder 50% */}
                  <div className="payway-cvv-dni-row">
                    <div className="payway-field-group payway-cvv-col">
                      <div className="payway-col-label-row">
                        <label htmlFor="card-security-code" className="payway-field-label-text">
                          <span className="payway-cvv-label-desktop">Código de seguridad (CVV)</span>
                          <span className="payway-cvv-label-mobile" aria-hidden="true">CVV</span>
                        </label>
                        <div className="payway-help-wrapper" ref={cvvHelpRef}>
                          <button
                            type="button"
                            className="payway-help-trigger"
                            aria-label="Ayuda sobre el CVV"
                            aria-expanded={showCvvHelp}
                            aria-controls="cvv-help-bubble"
                            onClick={() => {
                              setShowCvvHelp(prev => {
                                const next = !prev;
                                if (next && cvvHelpRef.current) {
                                  const triggerRect = cvvHelpRef.current.getBoundingClientRect();
                                  const scrollBody = cvvHelpRef.current.closest('.payway-checkout-body');
                                  const topBoundary = scrollBody
                                    ? scrollBody.getBoundingClientRect().top
                                    : 0;
                                  const spaceAbove = triggerRect.top - topBoundary;
                                  setCvvHelpPlacement(spaceAbove < 68 ? 'bottom' : 'top');
                                }
                                return next;
                              });
                            }}
                            onKeyDown={e => {
                              if (e.key === 'Escape') setShowCvvHelp(false);
                            }}
                          >
                            <HelpCircle size={13} aria-hidden="true" />
                          </button>
                          {showCvvHelp && (
                            <div
                              id="cvv-help-bubble"
                              role="tooltip"
                              className={`payway-help-bubble is-${cvvHelpPlacement}`}
                            >
                              {detected.brand === 'american-express'
                                ? '4 dígitos del frente de la tarjeta.'
                                : '3 dígitos del reverso de la tarjeta.'}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className={`field-control ${cvvStatus}`}>
                        <Input
                          id="card-security-code"
                          name="security_code"
                          aria-label="Código de seguridad (CVV)"
                          type="password"
                          inputMode="numeric"
                          autoComplete="cc-csc"
                          maxLength={detected.codeSize}
                          placeholder={detected.codeSize === 4 ? '1234' : '123'}
                          value={cvv}
                          onChange={handleCvvChange}
                          onBlur={() => markTouched('cvv')}
                          aria-invalid={cvvStatus === 'invalid'}
                          aria-describedby={cvvError ? 'cvv-error' : undefined}
                          required
                        />
                        {renderFeedback(cvvStatus)}
                      </span>
                      {cvvError && (
                        <span id="cvv-error" className="field-validation-message" role="alert">
                          {cvvError}
                        </span>
                      )}
                    </div>

                    <div className="payway-field-group payway-dni-col">
                      <div className="payway-col-label-row">
                        <label htmlFor="card-holder-dni" className="payway-field-label-text">
                          DNI del titular
                        </label>
                      </div>
                      <span className={`field-control ${dniStatus}`}>
                        <Input
                          id="card-holder-dni"
                          name="card_holder_doc_number"
                          aria-label="DNI del titular"
                          inputMode="numeric"
                          autoComplete="off"
                          maxLength={12}
                          placeholder="12.345.678"
                          value={dni}
                          onChange={handleDniChange}
                          onBlur={() => markTouched('dni')}
                          aria-invalid={dniStatus === 'invalid'}
                          aria-describedby={dniError ? 'dni-error' : undefined}
                          required
                        />
                        {renderFeedback(dniStatus)}
                      </span>
                      {dniError && (
                        <span id="dni-error" className="field-validation-message" role="alert">
                          {dniError}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Cardholder Name (100%) */}
                  <label className="payway-field-label">
                    <span>Titular de la tarjeta</span>
                    <span className={`field-control ${holderStatus}`}>
                      <Input
                        id="card-holder-name"
                        name="card_holder_name"
                        type="text"
                        aria-label="Titular de la tarjeta"
                        autoComplete="cc-name"
                        maxLength={60}
                        placeholder="Como figura en la tarjeta"
                        value={cardHolder}
                        onChange={e => {
                          setCardHolder(e.target.value);
                          markTouched('cardHolder');
                        }}
                        onBlur={() => markTouched('cardHolder')}
                        aria-invalid={holderStatus === 'invalid'}
                        aria-describedby={holderError ? 'holder-error' : undefined}
                        required
                      />
                      {renderFeedback(holderStatus)}
                    </span>
                    {holderError && (
                      <span id="holder-error" className="field-validation-message" role="alert">
                        {holderError}
                      </span>
                    )}
                  </label>

                  <p className="payway-legal-disclaimer text-xs text-muted-foreground text-left my-2 leading-relaxed">
                    Al confirmar tu reserva, aceptás nuestros{' '}
                    <a
                      href={termsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-foreground text-gold transition-colors"
                    >
                      Términos y Condiciones
                    </a>{' '}
                    y nuestra{' '}
                    <a
                      href={privacyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-foreground text-gold transition-colors"
                    >
                      Política de Privacidad
                    </a>. Recordá que cancelar con 2 hs o menos de anticipación o no asistir genera un saldo pendiente por el total del servicio.
                  </p>
                </fieldset>
              </div>

              <div className="payway-checkout-footer">
                <Button type="submit" className="action-positive payway-submit-btn" disabled={!isCardFormValid || stage !== 'idle' || isHoldExpired}>
                  {stage === 'tokenizing'
                    ? 'Validando tarjeta…'
                    : stage === 'paying'
                      ? 'Procesando pago…'
                      : `Pagar seña ${checkout ? money(checkout.depositArs) : '$5.000'}`}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
        );
      })()}
    </div>
  );
}
