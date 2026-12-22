import type { BenefitCodeType } from './kani-benefit-codes';

export type BookingPaymentGateway = 'DIRECT_ZERO_DEPOSIT' | 'MERCADO_PAGO' | 'PAYWAY' | 'TALO';

export type BookingPreferredPaymentMethod = 'PAYWAY' | 'TALO';

export interface BookingPaymentRoutingInput {
  barberName?: string | null;
  benefitType?: BenefitCodeType | null;
  skipOnlinePayment?: boolean;
  onlineDepositArs?: number | null;
  preferredMethod?: BookingPreferredPaymentMethod | null;
}

function normalizeBarberKey(barberName?: string | null): string {
  if (!barberName) return '';
  return barberName
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Determines whether a barber's online booking deposits are processed via Mercado Pago (Checkout Pro).
 * Currently Gonzalo routes to Mercado Pago; Valentín, Lautaro, and Franco support Payway and Talo.
 */
export function isMercadoPagoBarber(barberName?: string | null): boolean {
  return normalizeBarberKey(barberName) === 'gonzalo';
}

/**
 * Determines whether a barber supports Talo bank transfer (CVU/Alias) alongside Payway.
 * Enabled for Lautaro, Valentín, and Franco.
 */
export function supportsTaloTransfer(barberName?: string | null): boolean {
  const key = normalizeBarberKey(barberName);
  return key === 'lautaro' || key === 'valentin' || key === 'franco';
}

/**
 * Pure payment gateway router for the public /reservar booking flow.
 * Always evaluates against the final barber assigned to the appointment:
 * 1. If a $0 deposit benefit applies (NO_DEPOSIT, FREE_SERVICE, skipOnlinePayment, or onlineDepositArs <= 0) -> DIRECT_ZERO_DEPOSIT
 * 2. If the final barber is Gonzalo -> MERCADO_PAGO
 * 3. If preferredMethod is TALO and the barber supports Talo (Lautaro, Valentín, Franco) -> TALO
 * 4. Otherwise (Valentín, Lautaro, Franco default) -> PAYWAY
 */
export function resolveBookingPaymentGateway(input: BookingPaymentRoutingInput): BookingPaymentGateway {
  const isZeroDeposit =
    Boolean(input.skipOnlinePayment) ||
    input.benefitType === 'NO_DEPOSIT' ||
    input.benefitType === 'FREE_SERVICE' ||
    (typeof input.onlineDepositArs === 'number' &&
      Number.isFinite(input.onlineDepositArs) &&
      input.onlineDepositArs <= 0);

  if (isZeroDeposit) {
    return 'DIRECT_ZERO_DEPOSIT';
  }

  if (isMercadoPagoBarber(input.barberName)) {
    return 'MERCADO_PAGO';
  }

  if (input.preferredMethod === 'TALO' && supportsTaloTransfer(input.barberName)) {
    return 'TALO';
  }

  return 'PAYWAY';
}
