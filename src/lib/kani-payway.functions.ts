import { createServerFn } from '@tanstack/react-start';
import type { PaywayDraft, PaywayPaymentInput, PaywayStatusInput } from './kani-payway';
import { validatePaywayDraft, validatePaywayPayment, validatePaywayStatusQuery } from './kani-payway';

type SafeValidated<T> = { valid: true; value: T } | { valid: false; code: string };

export const preparePaywayCheckoutFn = createServerFn({ method: 'POST' })
  .validator((input: PaywayDraft): SafeValidated<PaywayDraft> => {
    try {
      return { valid: true, value: validatePaywayDraft(input) };
    } catch {
      return { valid: false, code: 'PW-PREP-DRAFT' };
    }
  })
  .handler(async ({ data }) => {
    if (!data.valid) {
      return {
        ready: false as const,
        state: 'recoverable' as const,
        message: 'Revisá los datos de tu reserva (nombre, email, teléfono o horario) e intentá nuevamente.',
        stage: 'draft_validation',
        errorCode: data.code,
      };
    }
    const { runtimePaywayService } = await import('./kani-payway.server');
    return (await runtimePaywayService()).prepare(data.value);
  });

export const payPaywayDepositFn = createServerFn({ method: 'POST' })
  .validator((input: PaywayPaymentInput): SafeValidated<PaywayPaymentInput> => {
    try {
      return { valid: true, value: validatePaywayPayment(input) };
    } catch {
      return { valid: false, code: 'PW-PAY-INPUT' };
    }
  })
  .handler(async ({ data }) => {
    if (!data.valid) {
      return {
        state: 'recoverable' as const,
        message: 'No pudimos validar los datos de pago enviados. Revisá el formulario e intentá nuevamente.',
        errorCode: data.code,
      };
    }
    const { runtimePaywayService } = await import('./kani-payway.server');
    return (await runtimePaywayService()).pay(data.value);
  });

export const checkPaywayPaymentStatusFn = createServerFn({ method: 'POST' })
  .validator((input: PaywayStatusInput): SafeValidated<PaywayStatusInput> => {
    try {
      return { valid: true, value: validatePaywayStatusQuery(input) };
    } catch {
      return { valid: false, code: 'PW-CHK-INPUT' };
    }
  })
  .handler(async ({ data }) => {
    if (!data.valid) {
      return {
        state: 'recoverable' as const,
        message: 'No pudimos verificar los datos del intento de pago. Intentá nuevamente.',
        errorCode: data.code,
      };
    }
    const { runtimePaywayService } = await import('./kani-payway.server');
    return (await runtimePaywayService()).checkPaymentStatus(data.value);
  });

export const releaseUnpaidBookingHoldFn = createServerFn({ method: 'POST' })
  .validator((input: unknown): { appointmentId: string } => {
    const raw = (input && typeof input === 'object' ? (input as Record<string, unknown>).appointmentId : '') ?? '';
    const appointmentId = String(raw).trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(appointmentId)) {
      throw new Error('INVALID_APPOINTMENT_ID');
    }
    return { appointmentId };
  })
  .handler(async ({ data }) => {
    const { releaseAbandonedUnpaidHoldServer } = await import('./kani-unpaid-hold.server');
    return releaseAbandonedUnpaidHoldServer({ appointmentId: data.appointmentId });
  });
