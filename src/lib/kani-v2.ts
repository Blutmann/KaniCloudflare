import { isStaffOperator } from './kani-permissions';
import { isIncompleteCheckoutAppointment, type RealAppointment } from "./kani-appointments";
import type { ServicePayment } from "./kani-payments";
import type { AvailabilitySlot } from "./kani-availability";
import { minutes } from "./kani-model";

export const PREVIEW_PROJECT = "iockpxtkflyjfagkvgnr";

// Cloudflare Workers Preview/Test deployments for Kani Barber Studio:
// Matches:
// - kanibarberstudio-cloudflare.kanibarber.workers.dev
// - <deployment-id>-kanibarberstudio-cloudflare.kanibarber.workers.dev
// - kanibarberstudio-cloudflare.tomasblutmannliriumprive.workers.dev
// - <deployment-id>-kanibarberstudio-cloudflare.tomasblutmannliriumprive.workers.dev
const CLOUDFLARE_PREVIEW_HOSTNAME_PATTERN =
  /^(?:[a-zA-Z0-9_-]+-)?kanibarberstudio-cloudflare\.(?:kanibarber|tomasblutmannliriumprive)\.workers\.dev$/i;

export function isV2PreviewHost(hostname: string): boolean {
  if (!hostname) return false;
  const cleanHost = hostname.trim().toLowerCase();
  if (cleanHost === "localhost" || cleanHost === "127.0.0.1") return true;
  return CLOUDFLARE_PREVIEW_HOSTNAME_PATTERN.test(cleanHost);
}

export function isV2Preview(url: string, hostname: string): boolean {
  try {
    if (!url || !hostname) return false;
    return (
      new URL(url).hostname === `${PREVIEW_PROJECT}.supabase.co` &&
      isV2PreviewHost(hostname)
    );
  } catch {
    return false;
  }
}

// The custom domains now serve the same Worker and database as the preview.
// Allow the admin login there without reclassifying them as preview hosts or
// permitting a different database. Staff authentication remains in V2Layout.
export function isV2AdminEnvironment(url: string, hostname: string): boolean {
  try {
    const cleanHost = hostname.trim().toLowerCase();
    return (
      new URL(url).hostname === `${PREVIEW_PROJECT}.supabase.co` &&
      (isV2PreviewHost(cleanHost) ||
        cleanHost === "kanibarber.com" ||
        cleanHost === "www.kanibarber.com")
    );
  } catch {
    return false;
  }
}

export function scopeV2<T extends { barberId: string }>(
  items: T[],
  role: string,
  ownId: string | null,
  filter = "ALL",
) {
  return items.filter(
    (item) =>
      (isStaffOperator(role) || (role === "BARBER" && ownId !== null && item.barberId === ownId)) &&
      (filter === "ALL" || item.barberId === filter),
  );
}

export function slotReserved(slot: AvailabilitySlot, appointments: RealAppointment[]) {
  return appointments.some(
    (a) =>
      a.barberId === slot.barber_id &&
      a.date === slot.slot_date &&
      ["PENDING", "CONFIRMED"].includes(a.statusCode) &&
      minutes(slot.start_time) <
        (a.endTime ? minutes(a.endTime) : minutes(a.time) + (a.serviceDuration ?? 45)) &&
      minutes(slot.end_time) > minutes(a.time),
  );
}

export type InsightsDateBasis = "payment_date" | "appointment_date";

export function resolvePaymentEffectiveDate(
  payment: Pick<ServicePayment, "paymentDate" | "appointmentId">,
  appointmentDateById: ReadonlyMap<string, string>,
  basis: InsightsDateBasis,
): string {
  if (basis === "appointment_date" && payment.appointmentId) {
    const appointmentDate = appointmentDateById.get(payment.appointmentId);
    if (appointmentDate) return appointmentDate;
  }
  return payment.paymentDate;
}

export function applyPaymentsDateBasis(
  payments: ServicePayment[],
  appointments: Pick<RealAppointment, "id" | "date">[],
  basis: InsightsDateBasis,
): ServicePayment[] {
  if (basis === "payment_date") return payments;
  const appointmentDateById = new Map<string, string>();
  for (const appointment of appointments) {
    if (appointment.id && appointment.date) {
      appointmentDateById.set(appointment.id, appointment.date);
    }
  }
  return payments.map((payment) => {
    const effectiveDate = resolvePaymentEffectiveDate(payment, appointmentDateById, basis);
    return effectiveDate === payment.paymentDate
      ? payment
      : { ...payment, paymentDate: effectiveDate };
  });
}

export function deduplicatePaymentMovements(payments: ServicePayment[]): ServicePayment[] {
  const seen = new Set<string>();
  const result: ServicePayment[] = [];
  for (const p of payments) {
    const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
    const key = isDeposit
      ? `deposit:${p.appointmentId || p.id}`
      : `payment:${p.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(p);
  }
  return result;
}

export function paymentSummary(rawPayments: ServicePayment[]) {
  const payments = deduplicatePaymentMovements(rawPayments);
  const activePayments = payments.filter(p => p.serviceName !== "Anulado");
  const collected = activePayments.reduce((sum, p) => sum + p.collectedAmountArs, 0);

  const executedAppointmentIds = new Set(
    payments.filter((p) => !p.isDepositMovement && p.appointmentId).map((p) => p.appointmentId)
  );

  const depositMovementAptIds = new Set(
    payments.filter((p) => p.isDepositMovement && p.appointmentId).map((p) => p.appointmentId)
  );

  const value = payments.reduce((sum, p) => {
    if (p.isDepositMovement && p.appointmentId && executedAppointmentIds.has(p.appointmentId)) {
      return sum;
    }
    return sum + p.finalAmountArs;
  }, 0);

  const deposits = payments.reduce((sum, p) => {
    if (p.isDepositMovement) {
      return sum + p.collectedAmountArs;
    }
    if (p.appointmentId && depositMovementAptIds.has(p.appointmentId)) {
      return sum;
    }
    return sum + (p.onlineDepositAmountArs || 0);
  }, 0);

  return {
    count: activePayments.length,
    collected,
    value,
    deposits,
  };
}

// Join exclusively by persisted client/appointment IDs. Never merge people by name.
export function clientHistory(
  clientId: string,
  appointments: RealAppointment[],
  payments: ServicePayment[],
) {
  const history = appointments.filter((a) => a.clientId === clientId);
  const realHistory = history.filter((a) => !isIncompleteCheckoutAppointment(a));
  const ids = new Set(realHistory.map((a) => a.id));
  const linked = payments.filter((p) => p.clientId === clientId || (p.appointmentId && ids.has(p.appointmentId)));
  const paid = linked.filter((p) => !p.isDepositMovement && p.serviceName !== 'Anulado');
  const paidIds = new Set(paid.map(p => p.appointmentId ?? `payment:${p.id}`));
  const visits = new Set([
    ...realHistory.filter((a) => a.statusCode === "COMPLETED").map((a) => a.id),
    ...paidIds,
  ]);
  const dates = [...new Set([...realHistory.filter((a) => visits.has(a.id)).map((a) => a.date), ...paid.filter(p => !p.appointmentId).map(p => p.paymentDate)])].sort();
  const lastVisit = dates.at(-1) ?? null;
  const frequency =
    dates.length > 1
      ? Math.round(
          (Date.parse(`${dates.at(-1)}T12:00:00Z`) - Date.parse(`${dates[0]}T12:00:00Z`)) /
            86400000 /
            (dates.length - 1),
        )
      : null;
  return {
    history,
    payments: linked,
    visits: visits.size,
    recordedSpend: paymentSummary(linked).value,
    cancellations: realHistory.filter((a) => a.statusCode === "CANCELLED").length,
    lastVisit,
    frequency,
  };
}

export function changePercent(current: number, previous: number): number | null {
  return previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
}
