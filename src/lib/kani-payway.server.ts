import { arsToPaywayAmount, isPaywayApiBase, isPaywayAllowedBase, isPaywaySandboxBase, isPaywayProductionBase, normalizePaywayBaseUrl, PAYWAY_MESSAGES, validatePaywayPayment,
  type PaywayDraft, type PaywayPaymentInput, type PaywayPreparation, type PaywayResult } from './kani-payway';

type EnvironmentReader = (name: string) => string | undefined;
export type PaywayEnvironment = 'sandbox' | 'production';

export type PaywayConfig = {
  apiBaseUrl: string; publicKey: string; privateKey: string; siteId: string;
  environment?: PaywayEnvironment;
  methods: { id: number; label: string }[];
};

export function readPaywayConfig(env: EnvironmentReader): PaywayConfig | null {
  const apiBaseUrl = normalizePaywayBaseUrl(env('PAYWAY_API_BASE_URL'));
  const sandbox = env('PAYWAY_ENVIRONMENT') === 'sandbox'
    && env('PAYWAY_SANDBOX_ENABLED') === 'true'
    && env('PAYWAY_PRODUCTION_ENABLED') !== 'true'
    && env('SUPABASE_URL') === 'https://iockpxtkflyjfagkvgnr.supabase.co'
    && isPaywaySandboxBase(apiBaseUrl);
  const production = env('PAYWAY_ENVIRONMENT') === 'production'
    && env('PAYWAY_PRODUCTION_ENABLED') === 'true'
    && env('PAYWAY_SANDBOX_ENABLED') === 'false'
    && Boolean(env('SUPABASE_URL'))
    && (env('PAYWAY_CHECKOUT_SECRET')?.length ?? 0) >= 32
    && isPaywayProductionBase(apiBaseUrl);
  if (!sandbox && !production) return null;
  const publicKey = env('PAYWAY_PRODUCTION_PUBLIC_KEY') || env('PAYWAY_PUBLIC_API_KEY') || env('PAYWAY_PUBLIC_KEY');
  const privateKey = env('PAYWAY_PRODUCTION_PRIVATE_KEY') || env('PAYWAY_PRIVATE_API_KEY') || env('PAYWAY_PRIVATE_KEY');
  const siteId = env('PAYWAY_PRODUCTION_SITE_ID') || env('PAYWAY_SITE_ID');
  if (!publicKey || !privateKey || !siteId || !/^\d{1,20}$/.test(siteId)) return null;
  try {
    const methods: PaywayConfig['methods'] = JSON.parse(env('PAYWAY_PAYMENT_METHODS') ?? '[]');
    if (!Array.isArray(methods) || !methods.length || methods.length > 50 || methods.some(m =>
      !Number.isSafeInteger(m.id) || m.id <= 0 || typeof m.label !== 'string' || !m.label.trim() || m.label.length > 80)) return null;
    return { apiBaseUrl, publicKey, privateKey, siteId, methods: methods.map(({ id, label }) => ({ id, label })) };
  } catch { return null; }
}

export function newPaywayAttemptId(): string { return crypto.randomUUID().replaceAll('-', ''); }
export function paywayTransactionId(attemptId: string): string {
  if (!/^[a-f0-9]{32}$/i.test(attemptId)) throw new Error('PAYWAY_ATTEMPT_INVALID');
  return `KANI${attemptId}`; // 36 alphanumeric characters; provider limit is 39.
}

export type PaywayAppointment = {
  id: string; status: string; depositArs: number; servicePriceArs: number;
  depositPaid: boolean; origin: string;
  clientId?: string;
  clientEmail?: string;
};
export type PaywayAttempt = {
  id: string; appointmentId: string; siteTransactionId: string; amount: number;
  state: 'prepared' | 'processing' | 'approved' | 'rejected' | 'unknown';
  result?: PaywayResult;
  providerId?: string;
};

/** Durable adapter contract. No in-memory lock is substituted for cross-Worker atomicity.
 * claim verifies the checkout capability, locks the appointment, checks expiry and
 * claims the attempt atomically, including exclusion of other processing/unknown attempts.
 * settle persists provider evidence; confirm rechecks slot/expiry and confirms once.
 */
export interface PaywayStore {
  prepare(draft: PaywayDraft): Promise<{
    appointmentId: string; attemptId: string; accessToken: string; depositArs: number; expiresAt?: string;
  }>;
  claim(input: Pick<PaywayPaymentInput, 'appointmentId' | 'attemptId' | 'accessToken'>): Promise<{
    acquired: boolean; appointment: PaywayAppointment; attempt: PaywayAttempt;
  }>;
  getAttemptStatus?(input: Pick<PaywayPaymentInput, 'appointmentId' | 'attemptId' | 'accessToken'>): Promise<{
    appointment: PaywayAppointment; attempt: PaywayAttempt;
  }>;
  settle(attemptId: string, state: 'approved' | 'rejected' | 'unknown', providerId?: string, providerStatus?: string, providerCode?: string): Promise<void>;
  confirm(appointmentId: string, attemptId: string, providerId: string, amount: number): Promise<boolean>;
}

export function sanitizeProviderCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const cleaned = String(raw)
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || undefined;
}

function buildPublicErrorCode(prefix: string, detail?: string | null): string {
  const seg = typeof detail === 'string'
    ? detail.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
    : '';
  if (!seg) return prefix;
  const maxSeg = Math.max(4, 36 - prefix.length);
  return `${prefix}-${seg.slice(0, maxSeg)}`;
}

export function createPaywayService({ config, store, fetcher = fetch }: {
  config: PaywayConfig | null; store: PaywayStore | null; fetcher?: typeof fetch;
}) {
  return {
    async prepare(draft: PaywayDraft): Promise<PaywayPreparation> {
      const correlationId = newPaywayAttemptId().slice(0, 8);
      if (!config) {
        console.warn(`[Payway Prepare ${correlationId}] Config is null; checkout unavailable.`);
        return { ready: false, message: PAYWAY_MESSAGES.unavailable, correlationId, stage: 'config_validation', errorCode: 'PW-PREP-CFG' };
      }
      if (!store) {
        console.warn(`[Payway Prepare ${correlationId}] Store is null; checkout unavailable.`);
        return { ready: false, message: PAYWAY_MESSAGES.unavailable, correlationId, stage: 'store_init', errorCode: 'PW-PREP-STORE' };
      }
      if (!isPaywayApiBase(config.apiBaseUrl)) {
        console.warn(`[Payway Prepare ${correlationId}] API URL invalid`);
        return { ready: false, message: PAYWAY_MESSAGES.unavailable, correlationId, stage: 'api_url_check', errorCode: 'PW-PREP-URL' };
      }

      try {
        const prepared = await store.prepare(draft);
        arsToPaywayAmount(prepared.depositArs);
        return {
          ready: true,
          checkout: {
            appointmentId: prepared.appointmentId,
            attemptId: prepared.attemptId,
            accessToken: prepared.accessToken,
            depositArs: prepared.depositArs,
            publicKey: config.publicKey,
            apiBaseUrl: config.apiBaseUrl,
            methods: config.methods,
            serverNow: new Date().toISOString(),
            ...(prepared.expiresAt ? { expiresAt: prepared.expiresAt } : {}),
          },
        };
      } catch (cause) {
        const errorMsg = cause instanceof Error ? cause.message : String(cause);
        const errorCode = (cause as any)?.code ?? 'PREPARATION_ERROR';
        const errorStage = (cause as any)?.stage ?? 'preparation';
        const functionName = (cause as any)?.functionName ?? 'store.prepare';

        console.error(`[Payway Prepare Diagnostic ${correlationId}]`, {
          stage: errorStage,
          code: errorCode,
          function: functionName,
          error: errorMsg,
          barber: draft.barber,
          service: draft.serviceName,
          date: draft.date,
          time: draft.time,
        });

        if (cause instanceof Error && cause.message === 'PAYMENT_REVIEW_REQUIRED') {
          return {
            ready: false,
            state: 'unknown',
            message: PAYWAY_MESSAGES.unknown,
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-REV',
          };
        }

        if (errorMsg.includes('SLOT_UNAVAILABLE') || errorMsg.includes('SLOT_ALREADY_BOOKED')) {
          return {
            ready: false,
            state: 'recoverable',
            message: 'El horario seleccionado ya no se encuentra disponible. Por favor seleccioná otro horario.',
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-SLOT',
          };
        }

        if (errorMsg.includes('BOOKING_DATE_OUT_OF_RANGE') || errorMsg.includes('START_TIME_NOT_ALLOWED')) {
          return {
            ready: false,
            state: 'recoverable',
            message: 'El horario o fecha seleccionados no son válidos para reservas.',
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-DATE',
          };
        }

        if (errorMsg.includes('BENEFIT_CODE_')) {
          return {
            ready: false,
            state: 'recoverable',
            message: 'El código de beneficio ingresado no es válido, ya fue utilizado o no aplica al servicio.',
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-BEN',
          };
        }

        if (
          errorMsg.includes('PAYMENT_PROVIDER_CONFLICT') ||
          errorMsg.includes('PAYMENT_RETRY_NOT_ALLOWED') ||
          errorMsg.includes('PAYMENT_ATTEMPT_LOCKED')
        ) {
          return {
            ready: false,
            state: 'recoverable',
            message: 'Hay un intento de pago previo en curso para esta reserva. Esperá unos segundos y volvé a intentar.',
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-CONFLICT',
          };
        }

        if (
          errorMsg.includes('BARBER_OR_SERVICE_NOT_FOUND') ||
          errorMsg.includes('CHECKOUT_RESERVATION_CHANGED') ||
          errorMsg.includes('PAYWAY_AMOUNT_INVALID') ||
          errorMsg.includes('BARBER_SCHEDULE_UNAVAILABLE') ||
          errorMsg.includes('OUT_OF_SCHEDULE')
        ) {
          return {
            ready: false,
            state: 'recoverable',
            message: 'Los datos del turno o del servicio cambiaron. Volvé a elegir el horario e intentá nuevamente.',
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-SVC',
          };
        }

        if (errorMsg.startsWith('BENEFIT_CODE_OUT_OF_BOOKING_WINDOW')) {
          const detail =
            errorMsg.replace(/^BENEFIT_CODE_OUT_OF_BOOKING_WINDOW:\s*/, '').trim() ||
            'Este código no aplica para la fecha de turno seleccionada. Elegí una fecha dentro de esa vigencia o continuá sin descuento.';
          return {
            ready: false,
            state: 'recoverable',
            message: detail,
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-BENEFIT-WINDOW',
          };
        }

        if (errorMsg.includes('PAYMENT_SERVER_CONFIGURATION_MISSING') || errorMsg.includes('PAYMENT_CONFIGURATION_INVALID')) {
          return {
            ready: false,
            message: PAYWAY_MESSAGES.unavailable,
            correlationId,
            stage: errorStage,
            errorCode: 'PW-PREP-CFG',
          };
        }

        return {
          ready: false,
          message: 'No pudimos procesar la reserva temporalmente. Por favor intentá nuevamente.',
          correlationId,
          stage: errorStage,
          errorCode: 'PW-PREP-DB',
        };
      }
    },
    async pay(raw: unknown): Promise<PaywayResult> {
      if (!config || !store || !isPaywayApiBase(config.apiBaseUrl)) {
        return { state: 'unavailable', message: PAYWAY_MESSAGES.unavailable, errorCode: 'PW-PAY-CFG' };
      }
      let input: PaywayPaymentInput;
      try { input = validatePaywayPayment(raw); }
      catch { return { state: 'recoverable', message: PAYWAY_MESSAGES.recoverable, errorCode: 'PW-PAY-INPUT' }; }
      if (!config.methods.some(m => m.id === input.paymentMethodId)) {
        return { state: 'recoverable', message: PAYWAY_MESSAGES.recoverable, errorCode: 'PW-PAY-METH' };
      }
      let claim: Awaited<ReturnType<PaywayStore['claim']>>;
      try { claim = await store.claim({ appointmentId: input.appointmentId, attemptId: input.attemptId, accessToken: input.accessToken }); }
      catch { return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-CLAIM' }; }
      if (claim.appointment.id !== input.appointmentId || claim.attempt.id !== input.attemptId ||
        claim.attempt.appointmentId !== input.appointmentId) {
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-MISMATCH' };
      }
      if (!claim.acquired) {
        // Never trust a client's retry or replay a token. Return only a durable result.
        if (claim.attempt.result) {
          if (claim.attempt.result.state === 'approved') return claim.attempt.result;
          return {
            ...claim.attempt.result,
            errorCode: claim.attempt.result.errorCode ?? 'PW-PAY-LOCKED',
          };
        }
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-LOCKED' };
      }
      const { appointment, attempt } = claim;
      let amount: number;
      try { amount = arsToPaywayAmount(appointment.depositArs); }
      catch { return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-INV' }; }
      if (appointment.id !== input.appointmentId || attempt.id !== input.attemptId ||
        attempt.appointmentId !== appointment.id || attempt.siteTransactionId !== paywayTransactionId(input.attemptId) ||
        attempt.amount !== amount || appointment.status !== 'PENDING' || appointment.depositPaid ||
        appointment.origin !== 'PUBLIC_WEB' || !Number.isFinite(appointment.servicePriceArs) || appointment.depositArs > appointment.servicePriceArs) {
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-INV' };
      }

      const clientEmail = appointment.clientEmail?.trim().toLowerCase();
      if (!clientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) {
        return { state: 'recoverable', message: 'No pudimos verificar el email de la reserva. Revisá tus datos e intentá nuevamente.', errorCode: 'PW-PAY-EMAIL' };
      }
      const customerId = (appointment.clientId || appointment.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);

      let approvalSaved = false;
      try {
        const response = await fetcher(`${config.apiBaseUrl}/payments`, {
          method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(35_000),
          headers: { apikey: config.privateKey, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
          body: JSON.stringify({
            site_transaction_id: attempt.siteTransactionId,
            token: input.token,
            payment_method_id: input.paymentMethodId,
            bin: input.bin,
            amount,
            currency: 'ARS',
            installments: 1,
            description: 'Seña turno Kani Barber Studio',
            payment_type: 'single',
            sub_payments: [],
            fraud_detection: {
              send_to_cs: false,
            },
            customer: {
              id: customerId,
              email: clientEmail,
            },
          }),
        });
        const rawJson = await response.json().catch(() => ({}));
        const normalized = normalizePaywayResponse(rawJson);

        const classification = classifyPaywayResponse({
          responseStatus: response.status,
          ok: response.ok,
          normalized,
          expectedSiteTransactionId: attempt.siteTransactionId,
          expectedAmount: amount,
          expectedSiteId: config.siteId,
        });

        logPaywayDiagnostic({
          httpStatus: response.status,
          paywayStatus: normalized.status,
          errorType: normalized.errorType,
          errorCode: normalized.errorCode,
          providerId: normalized.id,
          siteTransactionId: normalized.siteTransactionId,
          classification: classification.kind,
          detail: 'code' in classification ? classification.code : ('reason' in classification ? classification.reason : undefined),
        });

        if (classification.kind === 'APPROVED') {
          await store.settle(attempt.id, 'approved', classification.providerId, 'approved');
          approvalSaved = true;
          const confirmed = await store.confirm(appointment.id, attempt.id, classification.providerId, amount);
          return confirmed
            ? { state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true }
            : { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-REV' };
        }

        if (classification.kind === 'REJECTED') {
          await store.settle(
            attempt.id,
            'rejected',
            classification.providerId,
            'rejected',
            sanitizeProviderCode(classification.code),
          );
          return {
            state: 'rejected',
            message: PAYWAY_MESSAGES.rejected,
            errorCode: buildPublicErrorCode('PW-PAY-REJ', classification.code),
          };
        }

        if (classification.kind === 'TECHNICAL_ERROR') {
          const settlementCode = sanitizeProviderCode(classification.code ?? 'validation_error');
          await store.settle(attempt.id, 'rejected', undefined, 'rejected', settlementCode);
          const publicCode = normalized.errorParam
            ? buildPublicErrorCode('PW-PAY-PARAM', normalized.errorParam)
            : buildPublicErrorCode('PW-PAY-TECH', classification.code);
          return {
            state: 'rejected',
            message: PAYWAY_MESSAGES.technical_error,
            errorCode: publicCode,
          };
        }

        // UNKNOWN branch
        await store.settle(
          attempt.id,
          'unknown',
          classification.providerId ?? undefined,
          'unknown',
          sanitizeProviderCode(classification.reason),
        );
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-UNK' };
      } catch (err) {
        const errorDetail = err instanceof Error ? `${err.name}: ${err.message}` : 'UNKNOWN_EXCEPTION';
        logPaywayDiagnostic({
          httpStatus: 0,
          classification: 'UNKNOWN',
          detail: errorDetail,
        });
        if (!approvalSaved) {
          try {
            await store.settle(
              attempt.id,
              'unknown',
              undefined,
              'unknown',
              sanitizeProviderCode(errorDetail) ?? 'UNKNOWN_EXCEPTION',
            );
          } catch { /* Still fail closed if persistence is unavailable. */ }
        }
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-PAY-NET' };
      }
    },
    async checkPaymentStatus(raw: unknown): Promise<PaywayResult> {
      if (!config || !store || !isPaywayApiBase(config.apiBaseUrl)) {
        return { state: 'unavailable', message: PAYWAY_MESSAGES.unavailable, errorCode: 'PW-CHK-CFG' };
      }
      let input: import('./kani-payway').PaywayStatusInput;
      try {
        const { validatePaywayStatusQuery } = await import('./kani-payway');
        input = validatePaywayStatusQuery(raw);
      } catch {
        return { state: 'recoverable', message: PAYWAY_MESSAGES.recoverable, errorCode: 'PW-CHK-INPUT' };
      }
      if (!store.getAttemptStatus) {
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-CHK-NOSUP' };
      }
      let current: Awaited<ReturnType<NonNullable<PaywayStore['getAttemptStatus']>>>;
      try {
        current = await store.getAttemptStatus(input);
      } catch {
        return { state: 'unknown', message: PAYWAY_MESSAGES.unknown, errorCode: 'PW-CHK-DB' };
      }

      const { appointment, attempt } = current;
      if (attempt.result) {
        if (attempt.result.state === 'approved' || attempt.result.errorCode) {
          return attempt.result;
        }
        return { ...attempt.result, errorCode: 'PW-CHK-RES' };
      }

      if (attempt.state === 'approved') {
        if (appointment.status !== 'CONFIRMED' || !appointment.depositPaid) {
          if (attempt.providerId) {
            const confirmed = await store.confirm(appointment.id, attempt.id, attempt.providerId, attempt.amount);
            if (confirmed) {
              return { state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true };
            }
            return { state: 'review', message: PAYWAY_MESSAGES.late_review, errorCode: 'PW-CHK-REV' };
          }
        }
        return { state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true };
      }
      if (attempt.state === 'rejected') {
        return { state: 'rejected', message: PAYWAY_MESSAGES.rejected, errorCode: 'PW-CHK-REJ' };
      }

      // Query Payway to reconcile indeterminate UNKNOWN or PROCESSING attempts:
      try {
        const verified = await queryPaywayPayment(config, attempt.siteTransactionId, fetcher, attempt.amount);
        if (verified?.matches && verified.providerId && verified.status === 'approved') {
          await store.settle(attempt.id, 'approved', verified.providerId, 'approved', 'status_check');
          const confirmed = await store.confirm(appointment.id, attempt.id, verified.providerId, attempt.amount);
          return confirmed
            ? { state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true }
            : { state: 'review', message: PAYWAY_MESSAGES.late_review, errorCode: 'PW-CHK-REV' };
        }
        if (verified?.matches && verified.status === 'rejected') {
          await store.settle(attempt.id, 'rejected', verified.providerId ?? undefined, 'rejected', 'status_check');
          return { state: 'rejected', message: PAYWAY_MESSAGES.rejected, errorCode: 'PW-CHK-REJ' };
        }
        return { state: 'verifying', message: PAYWAY_MESSAGES.verifying, errorCode: 'PW-CHK-WAIT' };
      } catch {
        return { state: 'verifying', message: PAYWAY_MESSAGES.verifying, errorCode: 'PW-CHK-NET' };
      }
    },
  };
}

export type NormalizedPaywayResponse = {
  id: string | null;
  siteTransactionId: string | null;
  amount: number | null;
  currency: string | null;
  siteId: string | null;
  status: string | null;
  errorType: string | null;
  errorCode: string | null;
  errorParam: string | null;
  validationErrors: unknown[] | null;
  message: string | null;
};

export function normalizePaywayResponse(raw: unknown): NormalizedPaywayResponse {
  if (typeof raw !== 'object' || raw === null) {
    return {
      id: null,
      siteTransactionId: null,
      amount: null,
      currency: null,
      siteId: null,
      status: null,
      errorType: null,
      errorCode: null,
      errorParam: null,
      validationErrors: null,
      message: null,
    };
  }

  const rawObj = raw as Record<string, unknown>;
  const target: Record<string, unknown> =
    'data_response' in rawObj && typeof rawObj.data_response === 'object' && rawObj.data_response !== null
      ? (rawObj.data_response as Record<string, unknown>)
      : rawObj;

  const rawId = target.id ?? rawObj.id;
  const id =
    typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0
      ? String(rawId)
      : typeof rawId === 'string' && /^\d+$/.test(rawId)
      ? rawId
      : null;

  const rawSiteTx = target.site_transaction_id ?? rawObj.site_transaction_id;
  const siteTransactionId = typeof rawSiteTx === 'string' && rawSiteTx.trim() ? rawSiteTx.trim() : null;

  const rawAmount = target.amount ?? rawObj.amount;
  const amount = typeof rawAmount === 'number' && Number.isFinite(rawAmount) ? rawAmount : null;

  const rawCurrency = target.currency ?? rawObj.currency;
  const currency = typeof rawCurrency === 'string' && rawCurrency.trim() ? rawCurrency.trim().toUpperCase() : null;

  const rawSiteId = target.site_id ?? rawObj.site_id;
  const siteId = rawSiteId != null ? String(rawSiteId).trim() : null;

  const rawStatus = target.status ?? rawObj.status;
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : null;

  const rawErrorType =
    target.error_type ??
    rawObj.error_type ??
    (typeof target.error === 'object' && target.error !== null && 'type' in (target.error as Record<string, unknown>)
      ? ((target.error as Record<string, unknown>).type as unknown)
      : null);
  const errorType = typeof rawErrorType === 'string' && rawErrorType.trim() ? rawErrorType.trim() : null;

  const rawValidation = target.validation_errors ?? rawObj.validation_errors;
  const validationErrors = Array.isArray(rawValidation) ? rawValidation : null;

  let errorCode: string | null = null;
  let errorParam: string | null = null;
  const statusDetails = target.status_details ?? rawObj.status_details;
  if (typeof statusDetails === 'object' && statusDetails !== null) {
    const errorObj = (statusDetails as Record<string, unknown>).error;
    if (typeof errorObj === 'object' && errorObj !== null) {
      const reasonObj = (errorObj as Record<string, unknown>).reason;
      if (typeof reasonObj === 'object' && reasonObj !== null && (reasonObj as Record<string, unknown>).id != null) {
        errorCode = String((reasonObj as Record<string, unknown>).id);
      } else if (typeof (errorObj as Record<string, unknown>).type === 'string') {
        errorCode = String((errorObj as Record<string, unknown>).type);
      }
    }
  }
  if (validationErrors && validationErrors.length > 0) {
    const first = validationErrors[0];
    if (typeof first === 'object' && first !== null) {
      const firstObj = first as Record<string, unknown>;
      const rawParam = firstObj.param;
      if (rawParam) {
        errorParam = String(rawParam).trim();
      }
      if (!errorCode) {
        const rawCode = firstObj.code;
        if (rawCode && rawParam && String(rawCode).trim() === 'invalid_param') {
          errorCode = sanitizeProviderCode(`${String(rawCode).trim()}__${String(rawParam).trim()}`) ?? 'invalid_param';
        } else {
          const code = rawCode ?? rawParam;
          if (code) errorCode = String(code);
        }
      }
    }
  }
  if (!errorCode && typeof target.error === 'string') {
    errorCode = target.error;
  }

  const rawMsg = target.message ?? rawObj.message;
  const message = typeof rawMsg === 'string' ? rawMsg : null;

  return {
    id,
    siteTransactionId,
    amount,
    currency,
    siteId,
    status,
    errorType,
    errorCode,
    errorParam,
    validationErrors,
    message,
  };
}

export type PaywayAmountUnit = 'minor_units' | 'decimal_pesos';

export function adaptPaywayAmount(sourceUnit: PaywayAmountUnit, amount: number): number {
  if (sourceUnit === 'minor_units') return Math.round(amount);
  if (sourceUnit === 'decimal_pesos') return Math.round(amount * 100);
  throw new Error(`UNSUPPORTED_PAYWAY_AMOUNT_UNIT: ${sourceUnit}`);
}

export type PaywayClassification =
  | { kind: 'APPROVED'; providerId: string; status: 'approved' }
  | { kind: 'REJECTED'; providerId?: string; status: 'rejected'; code?: string }
  | { kind: 'TECHNICAL_ERROR'; code?: string }
  | { kind: 'UNKNOWN'; reason: string; providerId?: string };

export function classifyPaywayResponse({
  responseStatus,
  ok,
  normalized,
  expectedSiteTransactionId,
  expectedAmount,
  expectedSiteId,
}: {
  responseStatus: number;
  ok: boolean;
  normalized: NormalizedPaywayResponse;
  expectedSiteTransactionId: string;
  expectedAmount: number;
  expectedSiteId: string;
}): PaywayClassification {
  const providerId = normalized.id;

  // 1. HTTP 5xx or server/gateway error: cannot rule out processing -> UNKNOWN
  if (responseStatus >= 500) {
    return { kind: 'UNKNOWN', reason: `HTTP_${responseStatus}_GATEWAY_ERROR` };
  }

  // Strict contract: amount is in minor units (centavos, e.g. 500000 for $5.000 ARS).
  // Ambiguous dual-unit acceptance is prohibited: 5000 must NOT confirm a $5.000 deposit.
  const amountMatches = normalized.amount === expectedAmount;

  // 2. Strict evidence check for APPROVED:
  // Must satisfy all positive evidence conditions:
  const hasStrictApprovedEvidence = Boolean(
    ok &&
    normalized.status === 'approved' &&
    providerId &&
    normalized.siteTransactionId === expectedSiteTransactionId &&
    amountMatches &&
    normalized.currency === 'ARS' &&
    (normalized.siteId == null || normalized.siteId === expectedSiteId)
  );

  if (hasStrictApprovedEvidence) {
    return { kind: 'APPROVED', providerId: providerId!, status: 'approved' };
  }

  // If status is 'approved' but fails any strict evidence check:
  // Never confirm, never settle as rejected -> UNKNOWN
  if (normalized.status === 'approved') {
    let reason = 'APPROVED_EVIDENCE_MISMATCH';
    if (!ok) reason = `APPROVED_HTTP_STATUS_${responseStatus}`;
    else if (!providerId) reason = 'APPROVED_MISSING_PROVIDER_ID';
    else if (normalized.siteTransactionId !== expectedSiteTransactionId) reason = 'APPROVED_MISMATCH_SITE_TRANSACTION_ID';
    else if (!amountMatches) reason = `APPROVED_MISMATCH_AMOUNT_${normalized.amount}_VS_${expectedAmount}`;
    else if (normalized.currency !== 'ARS') reason = `APPROVED_MISMATCH_CURRENCY_${normalized.currency}`;
    else if (normalized.siteId != null && normalized.siteId !== expectedSiteId) reason = `APPROVED_MISMATCH_SITE_ID_${normalized.siteId}_VS_${expectedSiteId}`;
    return { kind: 'UNKNOWN', reason };
  }

  // 3. Explicit REJECTED check:
  if (normalized.status === 'rejected') {
    // Validate available evidence does not contradict current attempt:
    if (normalized.siteTransactionId != null && normalized.siteTransactionId !== expectedSiteTransactionId) {
      return { kind: 'UNKNOWN', reason: 'REJECTED_CONTRADICTORY_SITE_TRANSACTION_ID' };
    }
    if (normalized.currency != null && normalized.currency !== 'ARS') {
      return { kind: 'UNKNOWN', reason: 'REJECTED_CONTRADICTORY_CURRENCY' };
    }
    if (normalized.siteId != null && normalized.siteId !== expectedSiteId) {
      return { kind: 'UNKNOWN', reason: 'REJECTED_CONTRADICTORY_SITE_ID' };
    }
    if (normalized.amount != null && !amountMatches) {
      return { kind: 'UNKNOWN', reason: 'REJECTED_CONTRADICTORY_AMOUNT' };
    }

    return {
      kind: 'REJECTED',
      providerId: providerId ?? undefined,
      status: 'rejected',
      code: normalized.errorCode ?? normalized.errorType ?? undefined,
    };
  }

  // 4. Known Technical / Validation error on HTTP 400 or 422:
  const isTechnicalValidation =
    !ok &&
    (responseStatus === 400 || responseStatus === 422) &&
    providerId == null;

  if (isTechnicalValidation) {
    return {
      kind: 'TECHNICAL_ERROR',
      code: normalized.errorCode ?? normalized.errorType ?? 'validation_error',
    };
  }

  // 5. Explicit REVIEW check:
  if (normalized.status === 'review') {
    return { kind: 'UNKNOWN', reason: 'PAYWAY_STATUS_REVIEW', providerId: providerId ?? undefined };
  }

  // 6. Any ambiguous, unknown status
  return { kind: 'UNKNOWN', reason: `AMBIGUOUS_RESPONSE_HTTP_${responseStatus}`, providerId: providerId ?? undefined };
}

export type PaywayDiagnosticEntry = {
  timestamp: string;
  httpStatus: number;
  paywayStatus?: string;
  errorType?: string;
  errorCode?: string;
  providerId?: string;
  siteTransactionId?: string;
  classification: string;
  detail?: string;
};

const recentPaywayDiagnostics: PaywayDiagnosticEntry[] = [];

export function getRecentPaywayDiagnostics(): readonly PaywayDiagnosticEntry[] {
  return recentPaywayDiagnostics;
}

function logPaywayDiagnostic(info: {
  httpStatus: number;
  paywayStatus?: string | null;
  errorType?: string | null;
  errorCode?: string | null;
  providerId?: string | null;
  siteTransactionId?: string | null;
  classification: string;
  detail?: string;
}): void {
  // Safe diagnostic log: Strictly NO PAN, CVV, token, API keys, Authorization, DNI, or cardholder names.
  const entry: PaywayDiagnosticEntry = {
    httpStatus: info.httpStatus,
    paywayStatus: info.paywayStatus ?? undefined,
    errorType: info.errorType ?? undefined,
    errorCode: info.errorCode ?? undefined,
    providerId: info.providerId ?? undefined,
    siteTransactionId: info.siteTransactionId ?? undefined,
    classification: info.classification,
    detail: info.detail ?? undefined,
    timestamp: new Date().toISOString(),
  };
  recentPaywayDiagnostics.unshift(entry);
  if (recentPaywayDiagnostics.length > 20) recentPaywayDiagnostics.pop();

  try {
    console.warn('[Payway Gateway Diagnostic]', JSON.stringify(entry));
  } catch {
    /* Logging never throws */
  }
}

export async function queryPaywayPayment(
  config: PaywayConfig,
  siteTransactionId: string,
  fetcher: typeof fetch = fetch,
  expectedAmount?: number
): Promise<{ matches: boolean; providerId: string | null; status: 'approved' | 'rejected' | 'unknown' | 'not_found'; code?: string } | null> {
  if (!config || !isPaywayApiBase(config.apiBaseUrl)) return null;
  try {
    const url = `${config.apiBaseUrl}/payments?siteOperationId=${encodeURIComponent(siteTransactionId)}`;
    const response = await fetcher(url, {
      method: 'GET',
      redirect: 'error',
      headers: { apikey: config.privateKey, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const rawResults = body.results ?? (body.data_response ? [body.data_response] : body.id ? [body] : []);
    const items = Array.isArray(rawResults) ? rawResults : [];
    if (items.length === 0) {
      return { matches: false, providerId: null, status: 'not_found' };
    }
    const rawItem = items.find((p: any) => p && typeof p === 'object' && p.site_transaction_id === siteTransactionId);
    if (!rawItem) {
      return { matches: false, providerId: null, status: 'not_found' };
    }
    const normalized = normalizePaywayResponse(rawItem);
    const providerId = normalized.id;

    // Strict contract: Payway Decidir v2 GET /payments returns amount in minor units (centavos, e.g. 500000 for $5.000 ARS).
    // Ambiguous dual-unit acceptance is prohibited: 5000 must NOT confirm a $5.000 deposit.
    const amountMatches = expectedAmount == null || normalized.amount === expectedAmount;

    if (normalized.status === 'approved') {
      const isApprovedEvidenceValid = Boolean(
        providerId &&
        normalized.siteTransactionId === siteTransactionId &&
        normalized.currency === 'ARS' &&
        amountMatches &&
        (normalized.siteId == null || normalized.siteId === config.siteId)
      );
      return isApprovedEvidenceValid
        ? { matches: true, providerId, status: 'approved' }
        : { matches: false, providerId, status: 'unknown' };
    }

    if (normalized.status === 'rejected') {
      const isContradictory = Boolean(
        (normalized.siteTransactionId != null && normalized.siteTransactionId !== siteTransactionId) ||
        (normalized.currency != null && normalized.currency !== 'ARS') ||
        (normalized.siteId != null && normalized.siteId !== config.siteId) ||
        !amountMatches
      );
      return isContradictory
        ? { matches: false, providerId, status: 'unknown' }
        : { matches: true, providerId, status: 'rejected', code: normalized.errorCode ?? undefined };
    }

    return { matches: false, providerId, status: 'unknown' };
  } catch {
    return null;
  }
}

export async function runtimePaywayService() {
  const { getRuntimeEnv } = await import('./kani-mercadopago.server');
  const config = readPaywayConfig(getRuntimeEnv);
  if (!config) return createPaywayService({ config: null, store: null });
  let secret = getRuntimeEnv('PAYWAY_CHECKOUT_SECRET');
  if (!secret || secret.length < 32) {
    if (isPaywayProductionBase(config.apiBaseUrl)) return createPaywayService({ config: null, store: null });
    const salt = getRuntimeEnv('SUPABASE_SERVICE_ROLE_KEY') ?? 'kani_sandbox_checkout_secret_salt_32';
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(config.privateKey + salt));
    secret = Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const { createPaymentSupabaseClient } = await import('./kani-payment-db.server');
  const { createPaywayStore } = await import('./kani-payway-store.server');
  const { paywaySessionAccess } = await import('./kani-payway-session.server');
  return createPaywayService({ config, store: createPaywayStore(await createPaymentSupabaseClient(), config.siteId, paywaySessionAccess(secret)) });
}
