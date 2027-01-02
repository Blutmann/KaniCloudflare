import { z } from 'zod';
import { isPublicBookingBarber } from './kani-model';

export type TaloEnvironment = 'sandbox' | 'production';

export type TaloPaymentStatus = 'PENDING' | 'SUCCESS' | 'OVERPAID' | 'UNDERPAID' | 'EXPIRED';

export interface TaloQuote {
  cvu?: string;
  address?: string;
  alias?: string;
  amount?: string;
  amountReadable?: string;
  currency?: string;
  network?: string;
}

export interface TaloPaymentApiResponse {
  id: string;
  external_id?: string;
  payment_status: TaloPaymentStatus;
  price?: {
    amount: number;
    currency: string;
  };
  quotes?: TaloQuote[];
  payment_url?: string;
  expiration_timestamp?: string;
}

export const taloDraftSchema = z.object({
  barber: z.string().trim().min(1).max(60).refine(isPublicBookingBarber, 'BARBER_NOT_PUBLICLY_BOOKABLE'),
  serviceName: z.string().trim().min(1).max(100),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(32),
  email: z.string().trim().email().max(160),
  notes: z.string().trim().max(500).optional(),
  existingAppointmentId: z.string().uuid().optional(),
});

export type TaloDraft = z.infer<typeof taloDraftSchema>;

export const taloStatusSchema = z.object({
  attemptId: z.string().uuid(),
  appointmentId: z.string().uuid(),
});

export type TaloStatusInput = z.infer<typeof taloStatusSchema>;

export function validateTaloDraft(input: unknown): TaloDraft {
  return taloDraftSchema.parse(input);
}

export function validateTaloStatusQuery(input: unknown): TaloStatusInput {
  return taloStatusSchema.parse(input);
}

export function getTaloBaseUrl(environment: TaloEnvironment): string {
  return environment === 'production'
    ? 'https://api.talo.com.ar'
    : 'https://sandbox-api.talo.com.ar';
}

export function extractTaloTransferDetails(payment: TaloPaymentApiResponse): {
  cvu: string | null;
  alias: string | null;
} {
  const quote = payment.quotes?.[0];
  const cvu = (quote?.cvu ?? quote?.address ?? '').trim() || null;
  const alias = (quote?.alias ?? '').trim() || null;
  return { cvu, alias };
}

export type TaloPrepareResult =
  | {
      ready: true;
      appointmentId: string;
      attemptId: string;
      taloPaymentId: string;
      cvu: string;
      alias: string;
      paymentUrl: string | null;
      amountArs: number;
      expiresAt: string;
      environment: TaloEnvironment;
    }
  | {
      ready: false;
      state: 'recoverable' | 'unconfirmed';
      message: string;
      errorCode?: string;
    };

export type TaloStatusResult =
  | {
      state: 'confirmed';
      appointmentId: string;
      attemptId: string;
      taloPaymentId: string;
      requestNumber?: number;
      depositArs: number;
    }
  | {
      state: 'pending';
      paymentStatus: TaloPaymentStatus;
      message?: string;
    }
  | {
      state: 'expired';
      message: string;
    }
  | {
      state: 'error';
      message: string;
      errorCode?: string;
    };
