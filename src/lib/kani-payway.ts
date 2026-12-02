import { isPublicBookingBarber } from './kani-model';

// Public contracts only. No credentials, runtime bindings or provider responses here.
export type PaywayState = 'approved' | 'rejected' | 'unknown' | 'recoverable' | 'unavailable' | 'verifying' | 'review';
export type PaywayResult = { state: PaywayState; message: string; appointmentConfirmed?: boolean; errorCode?: string };
export type PaywayDraft = {
  barber: string; serviceName: string; date: string; time: string;
  name: string; email: string; phone: string; notes: string;
  benefitCode?: string;
};
export type PaywayCheckout = {
  appointmentId: string; attemptId: string; accessToken: string; depositArs: number;
  publicKey: string; apiBaseUrl: string;
  methods: { id: number; label: string }[];
  benefitCode?: string;
  expiresAt?: string;
  serverNow?: string;
};
export type PaywayPreparation =
  | { ready: true; checkout: PaywayCheckout }
  | { ready: false; message: string; state?: 'unknown' | 'recoverable'; correlationId?: string; stage?: string; errorCode?: string };
export type PaywayPaymentInput = {
  appointmentId: string; attemptId: string; accessToken: string;
  token: string; bin: string; paymentMethodId: number;
};
export type PaywayStatusInput = {
  appointmentId: string;
  attemptId: string;
  accessToken: string;
};

export const PAYWAY_MESSAGES = {
  unavailable: 'El pago no está disponible en este momento. No se realizó ningún cobro ni se guardó un turno.',
  unknown: 'Estamos verificando tu pago. Podés cerrar esta ventana; seguiremos comprobándolo. No vuelvas a pagar mientras la verificación esté pendiente.',
  verifying: 'Estamos verificando tu pago. Podés cerrar esta ventana; seguiremos comprobándolo. No vuelvas a pagar mientras la verificación esté pendiente.',
  late_review: 'Tu pago fue registrado pero el turno ya no estaba disponible. Nos comunicaremos con vos a la brevedad.',
  approved: 'Seña aprobada. Tu turno está confirmado.',
  rejected: 'El pago fue rechazado. No se confirmó el turno. Podés intentar con otra tarjeta.',
  recoverable: 'No pudimos iniciar el pago. Revisá los datos y volvé a intentar.',
  technical_error: 'No pudimos procesar el pago. Revisá los datos e intentá nuevamente.',
} as const;

export const PAYWAY_SANDBOX_BASES = [
  'https://developers-ventasonline.payway.com.ar/api/v2',
  'https://developers.decidir.com/api/v2',
] as const;

export const PAYWAY_PRODUCTION_BASE = 'https://ventasonline.payway.com.ar/api/v2';

export const PAYWAY_PRODUCTION_BASES = [
  'https://ventasonline.payway.com.ar/api/v2',
  'https://live.decidir.com/api/v2',
] as const;

export const PAYWAY_ALLOWED_BASES = [
  ...PAYWAY_SANDBOX_BASES,
  ...PAYWAY_PRODUCTION_BASES,
] as const;

export function normalizePaywayBaseUrl(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim().replace(/\/+$/, '');
  if (
    trimmed === 'https://developers-ventasonline.payway.com.ar' ||
    trimmed === 'https://developers.decidir.com' ||
    trimmed === 'https://live.decidir.com' ||
    trimmed === 'https://ventasonline.payway.com.ar'
  ) {
    return `${trimmed}/api/v2`;
  }
  return trimmed;
}

export function isPaywayAllowedBase(value: string, environment?: 'sandbox' | 'production'): boolean {
  const normalized = normalizePaywayBaseUrl(value);
  if (environment === 'production') {
    return (PAYWAY_PRODUCTION_BASES as readonly string[]).includes(normalized);
  }
  if (environment === 'sandbox') {
    return (PAYWAY_SANDBOX_BASES as readonly string[]).includes(normalized);
  }
  return (PAYWAY_ALLOWED_BASES as readonly string[]).includes(normalized);
}

export function isPaywaySandboxBase(value: string): boolean {
  return isPaywayAllowedBase(value, 'sandbox');
}

export function isPaywayProductionBase(value: string): boolean {
  return isPaywayAllowedBase(value, 'production');
}

export function isPaywayApiBase(value: string): boolean {
  return isPaywaySandboxBase(value) || isPaywayProductionBase(value);
}

export function arsToPaywayAmount(ars: number): number {
  const amount = Math.round(ars * 100);
  if (!Number.isFinite(ars) || ars <= 0 || !Number.isSafeInteger(amount) || Math.abs(ars * 100 - amount) > 0.000001) {
    throw new Error('PAYWAY_AMOUNT_INVALID');
  }
  return amount;
}

// No arbitrary payload is forwarded to server functions (in particular, PAN/CVV).
export function validatePaywayPayment(input: unknown): PaywayPaymentInput {
  if (!input || typeof input !== 'object') throw new Error('PAYWAY_INPUT_INVALID');
  const d = input as Partial<PaywayPaymentInput> & Record<string, unknown>;
  const keys = ['appointmentId', 'attemptId', 'accessToken', 'token', 'bin', 'paymentMethodId'];
  if (Object.keys(d).some(key => !keys.includes(key)) ||
    !/^[a-f0-9-]{36}$/i.test(String(d.appointmentId)) ||
    !/^[a-f0-9]{32}$/i.test(String(d.attemptId)) ||
    typeof d.accessToken !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(d.accessToken) ||
    typeof d.token !== 'string' || !/^[A-Za-z0-9-]{1,36}$/.test(d.token) ||
    typeof d.bin !== 'string' || !/^\d{6}$/.test(d.bin) ||
    !Number.isSafeInteger(d.paymentMethodId) || Number(d.paymentMethodId) <= 0) {
    throw new Error('PAYWAY_INPUT_INVALID');
  }
  return d as PaywayPaymentInput;
}

export function formatUserErrorWithCode(message: string, errorCode?: string | null): string {
  const cleanCode = typeof errorCode === 'string'
    ? errorCode.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)
    : '';
  if (!cleanCode) return message;
  if (message.includes(`Cód: ${cleanCode}`) || message.includes(`[${cleanCode}]`)) {
    return message;
  }
  return `${message} (Cód: ${cleanCode})`;
}

export function describePaywayRejectionReason(
  errorCode?: string | null,
  fallbackMessage?: string | null,
): { subtitle: string; detail: string } {
  const code = String(errorCode ?? '').trim().toUpperCase();
  const suffix = code.replace(/^PW-(?:PAY|CHK)-(?:REJ|BANK|PARAM)-?/, '');

  if (code.startsWith('PW-PAY-PARAM-PAYMENT_METHOD')) {
    return {
      subtitle: 'El tipo de tarjeta seleccionado no coincide con tu plástico.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno.',
    };
  }
  if (suffix === '51' || suffix.includes('INSUFFICIENT') || suffix.includes('FONDOS')) {
    return {
      subtitle: 'Saldo o límite insuficiente en tu tarjeta.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Verificá tu saldo disponible o probá con otra tarjeta.',
    };
  }
  if (suffix === '57' || suffix.includes('NOT_PERMITTED')) {
    return {
      subtitle: 'Tu banco o billetera no habilitó esta operación.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Revisá en tu app que la tarjeta esté activa para compras online o probá con otra.',
    };
  }
  if (suffix === '54' || suffix.includes('EXPIRED')) {
    return {
      subtitle: 'Tu tarjeta figura vencida.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Revisá la fecha de vencimiento o probá con otra tarjeta.',
    };
  }
  if (suffix === '61' || suffix === '65' || suffix.includes('LIMIT') || suffix.includes('EXCEED')) {
    return {
      subtitle: 'Superaste el límite permitido por tu tarjeta.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Verificá tu límite diario o probá con otra tarjeta.',
    };
  }
  if (suffix === '63' || suffix.includes('SECURITY') || suffix.includes('FRAUD')) {
    return {
      subtitle: 'Tu banco o billetera bloqueó el intento por seguridad.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Autorizá la compra en tu app o probá con otra tarjeta.',
    };
  }
  if (suffix === '14' || suffix.includes('INVALID_CARD')) {
    return {
      subtitle: 'Los datos de la tarjeta no coinciden.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Revisá número, vencimiento y CVV o probá con otra tarjeta.',
    };
  }
  if (suffix === '55' || suffix === '75' || suffix === '82' || suffix === 'N7' || suffix.includes('CVV')) {
    return {
      subtitle: 'El código de seguridad (CVV) es incorrecto.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Revisá el CVV de tu tarjeta o probá con otra.',
    };
  }
  if (suffix === '41' || suffix === '43' || suffix.includes('LOST') || suffix.includes('STOLEN')) {
    return {
      subtitle: 'Tu tarjeta figura bloqueada o denunciada.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Contactá a tu banco o probá con otra tarjeta.',
    };
  }
  if (suffix === '12' || suffix === '13') {
    return {
      subtitle: 'Operación no habilitada para esta tarjeta.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Probá con otra tarjeta.',
    };
  }
  if (suffix === '91' || suffix === '96' || suffix.includes('ISSUER') || suffix.includes('SWITCH')) {
    return {
      subtitle: 'El banco no respondió a tiempo.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Podés reintentar en unos segundos o usar otra tarjeta.',
    };
  }
  if (
    suffix === '05' ||
    suffix === '5' ||
    code.startsWith('PW-PAY-REJ') ||
    code.startsWith('PW-PAY-BANK') ||
    code.startsWith('PW-CHK-REJ')
  ) {
    return {
      subtitle: 'Tu banco o billetera rechazó el pago.',
      detail: 'No se realizó ningún cobro ni se confirmó el turno. Podés reintentar o usar otra tarjeta.',
    };
  }

  const trimmedFallback = typeof fallbackMessage === 'string' ? fallbackMessage.trim() : '';
  return {
    subtitle: 'Tu banco o billetera rechazó el pago.',
    detail: trimmedFallback || 'No se realizó ningún cobro ni se confirmó el turno. Podés reintentar o usar otra tarjeta.',
  };
}

export function validatePaywayDraft(input: unknown): PaywayDraft {
  if (!input || typeof input !== 'object') throw new Error('PAYWAY_DRAFT_INVALID');
  const d = input as Partial<PaywayDraft> & Record<string, unknown>;
  const limits: Record<string, number> = { barber: 100, serviceName: 100, date: 10, time: 8, name: 120, email: 254, phone: 30, notes: 500, benefitCode: 32 };
  const allowedOptionalKeys = new Set(['benefitQuote', 'serviceId', 'servicePriceArs', 'durationMin']);
  if (Object.keys(d).some(key => !(key in limits) && !allowedOptionalKeys.has(key))) throw new Error('PAYWAY_DRAFT_INVALID');
  for (const [key, max] of Object.entries(limits)) {
    if (key === 'benefitCode' && (d[key] === undefined || d[key] === null || d[key] === '')) {
      continue;
    }
    if (key === 'notes' && (d[key] === undefined || d[key] === null)) {
      continue;
    }
    if (typeof d[key] !== 'string' || (d[key] as string).length > max || key !== 'notes' && key !== 'benefitCode' && !(d[key] as string).trim()) {
      throw new Error('PAYWAY_DRAFT_INVALID');
    }
  }
  const normalizedDate = String(d.date).trim();
  const rawTime = String(d.time).trim();
  const normalizedTime = /^\d{2}:\d{2}:\d{2}$/.test(rawTime) ? rawTime.slice(0, 5) : rawTime;
  const trimmedBarber = String(d.barber).trim();
  const trimmedService = String(d.serviceName).trim();
  const trimmedEmail = String(d.email).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate) || !/^\d{2}:\d{2}$/.test(normalizedTime) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail) ||
    !isPublicBookingBarber(trimmedBarber)) throw new Error('PAYWAY_DRAFT_INVALID');
  const normalizedBenefitCode = typeof d.benefitCode === 'string' && d.benefitCode.trim() ? d.benefitCode.trim() : undefined;
  return {
    barber: trimmedBarber,
    serviceName: trimmedService,
    date: normalizedDate,
    time: normalizedTime,
    name: (d.name as string).trim(),
    email: trimmedEmail,
    phone: (d.phone as string).trim(),
    notes: typeof d.notes === 'string' ? d.notes : '',
    ...(normalizedBenefitCode ? { benefitCode: normalizedBenefitCode } : {}),
  };
}

export function validatePaywayStatusQuery(input: unknown): PaywayStatusInput {
  if (!input || typeof input !== 'object') throw new Error('PAYWAY_INPUT_INVALID');
  const d = input as Partial<PaywayStatusInput> & Record<string, unknown>;
  if (
    !/^[a-f0-9-]{36}$/i.test(String(d.appointmentId)) ||
    !/^[a-f0-9]{32}$/i.test(String(d.attemptId)) ||
    typeof d.accessToken !== 'string' ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(d.accessToken)
  ) {
    throw new Error('PAYWAY_INPUT_INVALID');
  }
  return {
    appointmentId: String(d.appointmentId),
    attemptId: String(d.attemptId),
    accessToken: d.accessToken,
  };
}
