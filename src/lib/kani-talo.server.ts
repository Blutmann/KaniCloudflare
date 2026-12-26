import { createPaymentSupabaseClient } from './kani-payment-db.server';
import { getRuntimeEnv } from './kani-mercadopago.server';
import { supportsTaloTransfer } from './kani-payment-routing';
import {
  extractTaloTransferDetails,
  getTaloBaseUrl,
  type TaloDraft,
  type TaloEnvironment,
  type TaloPaymentApiResponse,
  type TaloPrepareResult,
  type TaloStatusInput,
  type TaloStatusResult,
} from './kani-talo';

export interface TaloConfig {
  environment: TaloEnvironment;
  baseUrl: string;
  userId: string;
  clientId: string;
  clientSecret: string;
  webhookSecret?: string;
  webhookUrl: string;
}

export function resolveTaloWebhookUrl(getEnv: (name: string) => string | undefined = getRuntimeEnv): string {
  const explicit = getEnv('TALO_WEBHOOK_URL')?.trim();
  if (explicit) return explicit;
  const appUrl =
    getEnv('KANI_APP_URL') ??
    getEnv('APP_URL') ??
    getEnv('PUBLIC_URL') ??
    (getEnv('KANI_CANONICAL_HOST') ? `https://${getEnv('KANI_CANONICAL_HOST')}` : undefined) ??
    'https://www.kanibarber.com';
  return `${appUrl.replace(/\/+$/, '')}/api/webhook/talo`;
}

export function readTaloConfig(getEnv: (name: string) => string | undefined = getRuntimeEnv): TaloConfig | null {
  const rawEnv = getEnv('TALO_ENVIRONMENT')?.trim().toLowerCase();
  const prodEnabled = getEnv('TALO_PRODUCTION_ENABLED')?.trim().toLowerCase() === 'true';
  const sandboxDisabled = getEnv('TALO_SANDBOX_ENABLED')?.trim().toLowerCase() === 'false';

  let environment: TaloEnvironment;
  if (rawEnv === 'production') {
    if (!prodEnabled) return null;
    environment = 'production';
  } else {
    if (sandboxDisabled) return null;
    environment = 'sandbox';
  }

  const userId = getEnv('TALO_USER_ID')?.trim();
  const clientId = getEnv('TALO_CLIENT_ID')?.trim();
  const clientSecret = getEnv('TALO_CLIENT_SECRET')?.trim();

  if (!userId || !clientId || !clientSecret) {
    return null;
  }

  return {
    environment,
    baseUrl: getTaloBaseUrl(environment),
    userId,
    clientId,
    clientSecret,
    webhookSecret: getEnv('TALO_WEBHOOK_SECRET')?.trim() || undefined,
    webhookUrl: resolveTaloWebhookUrl(getEnv),
  };
}

export async function getTaloAccessToken(
  config: TaloConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(`${config.baseUrl}/users/${encodeURIComponent(config.userId)}/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`TALO_AUTH_FAILED_${response.status}${errBody ? `:${errBody.slice(0, 120)}` : ''}`);
  }

  const payload = (await response.json()) as { data?: { token?: string }; token?: string };
  const token = payload.data?.token ?? payload.token;
  if (!token) {
    throw new Error('TALO_AUTH_TOKEN_MISSING');
  }
  return token;
}

export async function createTaloPaymentOrder(
  config: TaloConfig,
  token: string,
  input: {
    amountArs: number;
    externalId: string;
    motive: string;
    clientName: string;
    clientEmail: string;
    clientPhone: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<TaloPaymentApiResponse> {
  const nameParts = input.clientName.trim().split(/\s+/);
  const firstName = nameParts[0] ?? input.clientName.trim();
  const lastName = nameParts.slice(1).join(' ') || undefined;

  const response = await fetchImpl(`${config.baseUrl}/payments/`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      price: {
        amount: input.amountArs,
        currency: 'ARS',
      },
      payment_options: ['transfer'],
      external_id: input.externalId,
      webhook_url: config.webhookUrl,
      motive: input.motive,
      client_data: {
        first_name: firstName,
        ...(lastName ? { last_name: lastName } : {}),
        email: input.clientEmail,
        phone: input.clientPhone,
      },
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`TALO_CREATE_PAYMENT_FAILED_${response.status}${errBody ? `:${errBody.slice(0, 120)}` : ''}`);
  }

  const payload = (await response.json()) as { data?: TaloPaymentApiResponse } & Partial<TaloPaymentApiResponse>;
  const payment = payload.data ?? (payload as TaloPaymentApiResponse);
  if (!payment?.id) {
    throw new Error('TALO_CREATE_PAYMENT_INVALID_RESPONSE');
  }
  return payment;
}

export async function getTaloPaymentById(
  config: TaloConfig,
  token: string,
  paymentId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TaloPaymentApiResponse | null> {
  const response = await fetchImpl(`${config.baseUrl}/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`TALO_GET_PAYMENT_FAILED_${response.status}`);
  }

  const payload = (await response.json()) as { data?: TaloPaymentApiResponse } & Partial<TaloPaymentApiResponse>;
  const payment = payload.data ?? (payload as TaloPaymentApiResponse);
  return payment?.id ? payment : null;
}

export async function simulateTaloSandboxPayment(
  config: TaloConfig,
  token: string,
  cvu: string,
  amountArs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (config.environment !== 'sandbox') {
    throw new Error('TALO_FAUCET_ONLY_IN_SANDBOX');
  }
  const response = await fetchImpl(`${config.baseUrl}/cvu/${encodeURIComponent(cvu)}/faucet`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ amount: amountArs }),
  });
  return response.ok;
}

type PaymentAttemptRow = {
  id: string;
  appointment_id: string;
  provider: string;
  site_transaction_id: string;
  provider_transaction_id: string | null;
  amount_ars: number;
  amount_minor_units: number;
  state: string;
  expires_at: string;
  provider_metadata?: {
    cvu?: string;
    alias?: string;
    payment_url?: string | null;
    environment?: TaloEnvironment;
  } | null;
};

export async function prepareTaloCheckout(
  draft: TaloDraft,
  deps: {
    getEnv?: (name: string) => string | undefined;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<TaloPrepareResult> {
  if (!supportsTaloTransfer(draft.barber)) {
    return {
      ready: false,
      state: 'recoverable',
      message: 'Transferencia Talo no está habilitada para este barbero.',
      errorCode: 'TALO_BARBER_NOT_SUPPORTED',
    };
  }

  const config = readTaloConfig(deps.getEnv);
  if (!config) {
    return {
      ready: false,
      state: 'recoverable',
      message: 'Las transferencias por Talo no están configuradas en este entorno.',
      errorCode: 'TALO_NOT_CONFIGURED',
    };
  }

  try {
    const db = await createPaymentSupabaseClient();
    const attemptId = crypto.randomUUID();
    const alternateServiceName = (serviceName: string): string | null => {
      if (serviceName === 'Corte y barba') return 'Corte + barba';
      if (serviceName === 'Corte + barba') return 'Corte y barba';
      if (serviceName === 'Corte') return 'Corte de cabello';
      if (serviceName === 'Corte de cabello') return 'Corte';
      return null;
    };

    const callPrepareRpc = (serviceName: string) =>
      db.rpc('prepare_talo_attempt', {
        p_attempt_id: attemptId,
        p_barber_name: draft.barber,
        p_service_name: serviceName,
        p_booking_date: draft.date,
        p_start_time: draft.time,
        p_client_name: draft.name,
        p_client_phone: draft.phone,
        p_client_email: draft.email,
        p_notes: draft.notes ?? null,
        p_existing_appointment_id: draft.existingAppointmentId ?? null,
      });

    let { data: attemptData, error: prepareError } = await callPrepareRpc(draft.serviceName);
    const altService = alternateServiceName(draft.serviceName);
    if (
      altService &&
      (prepareError?.message?.includes('BARBER_OR_SERVICE_NOT_FOUND') ||
        prepareError?.message?.includes('CHECKOUT_RESERVATION_CHANGED'))
    ) {
      ({ data: attemptData, error: prepareError } = await callPrepareRpc(altService));
    }

    if (prepareError || !attemptData) {
      const msg = prepareError?.message ?? 'PREPARE_TALO_FAILED';
      console.error('[Talo] prepare_talo_attempt failed:', {
        code: prepareError?.code,
        message: msg,
        barber: draft.barber,
        service: draft.serviceName,
        existingAppointmentId: draft.existingAppointmentId ?? null,
      });
      const isSlot = msg.includes('SLOT_UNAVAILABLE') || msg.includes('OVERLAP');
      const isExpired = msg.includes('APPOINTMENT_NOT_PAYABLE');
      const isSvc = msg.includes('CHECKOUT_RESERVATION_CHANGED') || msg.includes('BARBER_OR_SERVICE_NOT_FOUND');
      const friendly = isSlot
        ? 'Ese horario acaba de ser reservado. Elegí otro horario disponible.'
        : isExpired
          ? 'La reserva temporal venció. Volvé a seleccionar el horario e intentá nuevamente.'
          : isSvc
            ? 'Los datos del turno o del servicio cambiaron. Volvé a elegir el horario e intentá nuevamente.'
            : 'No pudimos preparar la orden de transferencia. Intentá nuevamente.';
      const errorCode = isSlot
        ? 'TL-PREP-SLOT'
        : isExpired
          ? 'TL-PREP-EXP'
          : isSvc
            ? 'TL-PREP-SVC'
            : 'TL-PREP-ERR';
      return {
        ready: false,
        state: 'recoverable',
        message: friendly,
        errorCode,
      };
    }

    const attempt = attemptData as PaymentAttemptRow;

    // Idempotent return if Talo order was already created for this active hold
    if (
      attempt.state === 'PROCESSING' &&
      attempt.provider_transaction_id &&
      attempt.provider_metadata?.cvu &&
      attempt.provider_metadata?.alias
    ) {
      return {
        ready: true,
        appointmentId: attempt.appointment_id,
        attemptId: attempt.id,
        taloPaymentId: attempt.provider_transaction_id,
        cvu: attempt.provider_metadata.cvu,
        alias: attempt.provider_metadata.alias,
        paymentUrl: attempt.provider_metadata.payment_url ?? null,
        amountArs: Number(attempt.amount_ars),
        expiresAt: attempt.expires_at,
        environment: attempt.provider_metadata.environment ?? config.environment,
      };
    }

    const fetchImpl = deps.fetchImpl ?? fetch;
    const token = await getTaloAccessToken(config, fetchImpl);
    const taloPayment = await createTaloPaymentOrder(
      config,
      token,
      {
        amountArs: Number(attempt.amount_ars),
        externalId: attempt.site_transaction_id,
        motive: `Seña Kani Barber - ${draft.serviceName} (${draft.barber})`,
        clientName: draft.name,
        clientEmail: draft.email,
        clientPhone: draft.phone,
      },
      fetchImpl,
    );

    const { cvu, alias } = extractTaloTransferDetails(taloPayment);
    if (!cvu || !alias) {
      return {
        ready: false,
        state: 'recoverable',
        message: 'Talo no devolvió un CVU/Alias válido. Intentá nuevamente o usá Payway.',
        errorCode: 'TALO_MISSING_CVU',
      };
    }

    const metadata = {
      cvu,
      alias,
      payment_url: taloPayment.payment_url ?? null,
      environment: config.environment,
      talo_expiration: taloPayment.expiration_timestamp ?? null,
    };

    const { error: procError } = await db.rpc('mark_talo_attempt_processing', {
      p_attempt_id: attempt.id,
      p_provider_transaction_id: taloPayment.id,
      p_provider_status: taloPayment.payment_status.toLowerCase(),
      p_provider_code: 'transfer_created',
      p_metadata: metadata,
    });

    if (procError) {
      return {
        ready: false,
        state: 'recoverable',
        message: 'No pudimos registrar la orden de transferencia. Intentá nuevamente.',
        errorCode: 'TALO_PROCESSING_MARK_FAILED',
      };
    }

    return {
      ready: true,
      appointmentId: attempt.appointment_id,
      attemptId: attempt.id,
      taloPaymentId: taloPayment.id,
      cvu,
      alias,
      paymentUrl: taloPayment.payment_url ?? null,
      amountArs: Number(attempt.amount_ars),
      expiresAt: attempt.expires_at,
      environment: config.environment,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    console.error('[Talo] Error preparing checkout:', rawMsg);
    const diagCode = rawMsg.startsWith('TALO_') ? rawMsg.slice(0, 80) : 'TALO_NETWORK_ERROR';
    return {
      ready: false,
      state: 'recoverable',
      message: 'No pudimos conectar con Talo en este momento. Podés reintentar o usar tarjeta con Payway.',
      errorCode: diagCode,
    };
  }
}

export async function verifyAndConfirmTaloPayment(
  params: {
    attemptId?: string;
    appointmentId?: string;
    taloPaymentId?: string;
    externalId?: string;
  },
  deps: {
    getEnv?: (name: string) => string | undefined;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<TaloStatusResult> {
  const config = readTaloConfig(deps.getEnv);
  if (!config) {
    return { state: 'error', message: 'Talo no está configurado.', errorCode: 'TALO_NOT_CONFIGURED' };
  }

  const db = await createPaymentSupabaseClient();
  let query = db
    .from('payment_attempts')
    .select('id, appointment_id, provider, site_transaction_id, provider_transaction_id, amount_ars, state, expires_at, provider_metadata')
    .eq('provider', 'TALO');

  if (params.attemptId) {
    query = query.eq('id', params.attemptId);
  } else if (params.taloPaymentId) {
    query = query.eq('provider_transaction_id', params.taloPaymentId);
  } else if (params.externalId) {
    query = query.eq('site_transaction_id', params.externalId);
  } else {
    return { state: 'error', message: 'Referencia de pago faltante.', errorCode: 'TALO_REF_MISSING' };
  }

  const { data: attempt, error: fetchErr } = await query.maybeSingle();
  if (fetchErr || !attempt) {
    return { state: 'error', message: 'No encontramos el intento de pago.', errorCode: 'TALO_ATTEMPT_NOT_FOUND' };
  }

  if (params.appointmentId && attempt.appointment_id !== params.appointmentId) {
    return { state: 'error', message: 'El intento no corresponde al turno.', errorCode: 'TALO_APPOINTMENT_MISMATCH' };
  }

  const taloId = params.taloPaymentId ?? attempt.provider_transaction_id;
  if (!taloId) {
    return { state: 'pending', paymentStatus: 'PENDING' };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const token = await getTaloAccessToken(config, fetchImpl);
  const payment = await getTaloPaymentById(config, token, taloId, fetchImpl);
  if (!payment) {
    return { state: 'pending', paymentStatus: 'PENDING' };
  }

  if (payment.external_id && payment.external_id !== attempt.site_transaction_id) {
    return { state: 'error', message: 'Referencia externa inválida.', errorCode: 'TALO_EXTERNAL_ID_MISMATCH' };
  }

  if (payment.payment_status === 'SUCCESS' || payment.payment_status === 'OVERPAID') {
    const expectedAmount = Number(attempt.amount_ars);
    const rawPaidAmount = payment.price?.amount;
    const paidAmount = rawPaidAmount === undefined || rawPaidAmount === null ? Number.NaN : Number(rawPaidAmount);
    const rawCurrency = typeof payment.price?.currency === 'string' ? payment.price.currency.trim().toUpperCase() : 'ARS';
    if (!Number.isFinite(paidAmount) || !Number.isFinite(expectedAmount) || paidAmount < expectedAmount || (rawCurrency && rawCurrency !== 'ARS')) {
      return {
        state: 'pending',
        paymentStatus: 'UNDERPAID',
        message: 'El monto acreditado no coincide con la seña esperada.',
      };
    }

    await db.rpc('settle_talo_attempt', {
      p_attempt_id: attempt.id,
      p_state: 'APPROVED',
      p_provider_id: payment.id,
      p_provider_status: payment.payment_status.toLowerCase(),
      p_provider_code:
        payment.payment_status === 'OVERPAID' ? 'talo_transfer_overpaid' : 'talo_transfer_success',
      p_metadata: { talo_status: payment.payment_status },
    });

    const { data: confirmData, error: confirmError } = await db.rpc('confirm_verified_appointment_payment', {
      p_appointment_id: attempt.appointment_id,
      p_provider: 'TALO',
      p_reference: attempt.id,
      p_paid_amount: expectedAmount,
    });

    const confirmRow = Array.isArray(confirmData) ? confirmData[0] : confirmData;
    const confirmCode = confirmRow?.result_code as string | undefined;
    if (confirmError || (confirmCode && confirmCode !== 'CONFIRMED' && confirmCode !== 'ALREADY_CONFIRMED')) {
      console.error('[Talo] confirm_verified_appointment_payment rejected:', confirmError ?? confirmCode);
      return {
        state: 'error',
        appointmentId: attempt.appointment_id,
        attemptId: attempt.id,
        taloPaymentId: payment.id,
        errorCode: confirmCode || 'TALO_CONFIRMATION_FAILED',
        message:
          confirmCode === 'SLOT_COLLISION_LATE_PAYMENT'
            ? 'Recibimos tu transferencia, pero el horario ya fue ocupado. Contactanos para reasignar tu turno.'
            : 'Recibimos tu pago pero no pudimos confirmar el turno automáticamente. Contactanos.',
      };
    }

    const claimToken = confirmRow?.notification_claim_token as string | undefined;
    if (claimToken) {
      try {
        const { dispatchAppointmentNotification } = await import('./kani-notifications.functions');
        await dispatchAppointmentNotification({ appointmentId: attempt.appointment_id, claimToken });
      } catch (notifyErr) {
        console.warn('[Talo] Error enviando notificación:', notifyErr);
      }
    }

    const { data: apptRow } = await db
      .from('appointments')
      .select('request_number')
      .eq('id', attempt.appointment_id)
      .maybeSingle();

    return {
      state: 'confirmed',
      appointmentId: attempt.appointment_id,
      attemptId: attempt.id,
      taloPaymentId: payment.id,
      requestNumber: apptRow?.request_number ?? undefined,
      depositArs: expectedAmount,
    };
  }

  if (payment.payment_status === 'EXPIRED') {
    await db.rpc('settle_talo_attempt', {
      p_attempt_id: attempt.id,
      p_state: 'REJECTED',
      p_provider_id: payment.id,
      p_provider_status: 'expired',
      p_provider_code: 'talo_expired',
    });
    return {
      state: 'expired',
      message: 'La orden de transferencia venció. Generá una nueva reserva.',
    };
  }

  if (payment.payment_status === 'UNDERPAID') {
    return {
      state: 'pending',
      paymentStatus: 'UNDERPAID',
      message: 'Se recibió un monto menor al de la seña. Completá el saldo restante al mismo CVU/Alias.',
    };
  }

  return { state: 'pending', paymentStatus: 'PENDING' };
}

export async function checkTaloPaymentStatus(input: TaloStatusInput): Promise<TaloStatusResult> {
  return verifyAndConfirmTaloPayment({
    attemptId: input.attemptId,
    appointmentId: input.appointmentId,
  });
}
