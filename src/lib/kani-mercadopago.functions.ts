import { createServerFn } from "@tanstack/react-start";
import { isPublicBookingBarber } from "./kani-model";

export type CreateBookingOrderInput = {
  appointmentId: string;
  serviceName: string;
  barberName: string;
  servicePrice: number;
  clientName: string;
  clientEmail: string;
  clientPhone: string;
  benefitCode?: string;
};

export type CreateBookingOrderResult = {
  success: boolean;
  orderId?: string;
  initPoint?: string;
  checkoutUrl?: string;
  depositAmount?: number;
  error?: string;
};

export type AppointmentPaymentStatusInput = {
  appointmentId: string;
  orderId?: string;
  paymentId?: string;
};

export type AppointmentPaymentStatusResult = {
  success: boolean;
  appointmentStatus?: string;
  isConfirmed: boolean;
  appointment?: {
    id: string;
    requestNumber?: number;
    serviceName?: string;
    barberName?: string;
    date?: string;
    time?: string;
    clientName?: string;
    clientPhone?: string;
    clientEmail?: string;
    depositAmountArs?: number;
    servicePriceArs?: number;
    benefitType?: 'NO_DEPOSIT' | 'FREE_SERVICE' | 'PERCENT_10' | 'PERCENT_50' | null;
    benefitCode?: string | null;
    originalPriceArs?: number | null;
    discountAmountArs?: number | null;
    finalPriceArs?: number | null;
    onlineDepositArs?: number | null;
    inPersonBalanceArs?: number | null;
  };
  error?: string;
  message?: string;
};

export const createBookingOrderFn = createServerFn({ method: "POST" })
  .validator((data: CreateBookingOrderInput) => {
    if (!data?.appointmentId || !data?.clientEmail || !data?.serviceName) {
      throw new Error("BOOKING_ORDER_INPUT_INVALID");
    }
    if (data.barberName && !isPublicBookingBarber(data.barberName)) {
      throw new Error("BARBER_NOT_PUBLICLY_BOOKABLE");
    }
    return data;
  })
  .handler(async ({ data }): Promise<CreateBookingOrderResult> => {
    const { handleCreateBookingOrder } = await import("./kani-mercadopago.server");
    return handleCreateBookingOrder(data);
  });

export const getAppointmentPaymentStatusFn = createServerFn({ method: "POST" })
  .validator((data: AppointmentPaymentStatusInput) => {
    if (!data?.appointmentId || typeof data.appointmentId !== "string") {
      throw new Error("APPOINTMENT_ID_REQUIRED");
    }
    return data;
  })
  .handler(async ({ data }): Promise<AppointmentPaymentStatusResult> => {
    const { handleGetAppointmentPaymentStatus } = await import("./kani-mercadopago.server");
    return handleGetAppointmentPaymentStatus(data);
  });

export type ConfirmedPaymentOrderInfo = {
  appointmentId: string;
  orderId: string;
  expectedAmountArs: number;
  paidAmountArs: number;
  reconciliationStatus: string;
  createdAt: string;
};

export const getConfirmedPaymentOrdersFn = createServerFn({ method: "GET" })
  .handler(async (): Promise<ConfirmedPaymentOrderInfo[]> => {
    const { handleGetConfirmedPaymentOrders } = await import("./kani-mercadopago.server");
    let incomingRequest: Request | undefined;
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      incomingRequest = getRequest();
    } catch {
      // No active HTTP request context
    }
    return handleGetConfirmedPaymentOrders(incomingRequest);
  });
