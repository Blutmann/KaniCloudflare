import { createServerFn } from '@tanstack/react-start';
import {
  validateTaloDraft,
  validateTaloStatusQuery,
  type TaloDraft,
  type TaloStatusInput,
} from './kani-talo';

type SafeValidated<T> = { valid: true; value: T } | { valid: false; code: string };

export const prepareTaloCheckoutFn = createServerFn({ method: 'POST' })
  .validator((input: TaloDraft): SafeValidated<TaloDraft> => {
    try {
      return { valid: true, value: validateTaloDraft(input) };
    } catch {
      return { valid: false, code: 'TL-PREP-DRAFT' };
    }
  })
  .handler(async ({ data }) => {
    if (!data.valid) {
      return {
        ready: false as const,
        state: 'recoverable' as const,
        message: 'Revisá los datos de tu reserva (nombre, email, teléfono o horario) e intentá nuevamente.',
        errorCode: data.code,
      };
    }
    const { prepareTaloCheckout } = await import('./kani-talo.server');
    return prepareTaloCheckout(data.value);
  });

export const checkTaloPaymentStatusFn = createServerFn({ method: 'POST' })
  .validator((input: TaloStatusInput): SafeValidated<TaloStatusInput> => {
    try {
      return { valid: true, value: validateTaloStatusQuery(input) };
    } catch {
      return { valid: false, code: 'TL-CHK-INPUT' };
    }
  })
  .handler(async ({ data }) => {
    if (!data.valid) {
      return {
        state: 'error' as const,
        message: 'No pudimos validar los datos de la transferencia.',
        errorCode: data.code,
      };
    }
    const { checkTaloPaymentStatus } = await import('./kani-talo.server');
    return checkTaloPaymentStatus(data.value);
  });
