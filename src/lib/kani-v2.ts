import { isStaffOperator } from './kani-permissions';
import { isIncompleteCheckoutAppointment, type RealAppointment } from "./kani-appointments";
import type { ServicePayment } from "./kani-payments";
import type { AvailabilitySlot } from "./kani-availability";
import { minutes, formatServiceName } from "./kani-model";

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

export function normalizeInsightsServiceName(rawName?: string | null): string {
  const cleaned = String(rawName ?? "")
    .trim()
    .replace(/^se[ñn]a\s*[—–\-:]\s*/i, "")
    .trim();
  const formatted = formatServiceName(cleaned);
  return formatted || "Otros";
}

export type InsightsServiceBreakdownItem = {
  name: string;
  count: number;
  share: number;
  collectedAmountArs: number;
};

export function summarizeInsightsServices(
  payments: ServicePayment[],
  basis: InsightsDateBasis,
): { items: InsightsServiceBreakdownItem[]; totalCount: number } {
  const buckets = new Map<string, { count: number; collectedAmountArs: number }>();

  if (basis === "appointment_date") {
    const units = new Map<
      string,
      { name: string; hasExecutionName: boolean; collectedAmountArs: number }
    >();
    for (const p of payments) {
      const key = p.appointmentId ? `apt:${p.appointmentId}` : `pay:${p.id}`;
      const normalized = normalizeInsightsServiceName(p.serviceName);
      const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
      const existing = units.get(key);
      if (!existing) {
        units.set(key, {
          name: normalized,
          hasExecutionName: !isDeposit,
          collectedAmountArs: p.collectedAmountArs || 0,
        });
      } else {
        existing.collectedAmountArs += p.collectedAmountArs || 0;
        if (!isDeposit && !existing.hasExecutionName) {
          existing.name = normalized;
          existing.hasExecutionName = true;
        }
      }
    }
    for (const unit of units.values()) {
      const prev = buckets.get(unit.name) ?? { count: 0, collectedAmountArs: 0 };
      prev.count += 1;
      prev.collectedAmountArs += unit.collectedAmountArs;
      buckets.set(unit.name, prev);
    }
  } else {
    for (const p of payments) {
      const name = normalizeInsightsServiceName(p.serviceName);
      const prev = buckets.get(name) ?? { count: 0, collectedAmountArs: 0 };
      prev.count += 1;
      prev.collectedAmountArs += p.collectedAmountArs || 0;
      buckets.set(name, prev);
    }
  }

  const totalCount = [...buckets.values()].reduce((sum, b) => sum + b.count, 0);
  const items: InsightsServiceBreakdownItem[] = [...buckets.entries()]
    .map(([name, b]) => ({
      name,
      count: b.count,
      share: totalCount > 0 ? Math.round((b.count / totalCount) * 100) : 0,
      collectedAmountArs: b.collectedAmountArs,
    }))
    .sort((a, b) => b.count - a.count || b.collectedAmountArs - a.collectedAmountArs);

  return { items, totalCount };
}

export function summarizePendingConfirmedDeposits(
  payments: ServicePayment[],
  appointments: Pick<RealAppointment, "id" | "statusCode">[],
): { amountArs: number; count: number } {
  const appointmentById = new Map<string, Pick<RealAppointment, "id" | "statusCode">>();
  for (const a of appointments) {
    if (a.id) appointmentById.set(a.id, a);
  }
  const confirmedAppointmentIds = new Set<string>();
  let amountArs = 0;

  for (const p of payments) {
    const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
    if (!isDeposit || !p.appointmentId) continue;
    const appt = appointmentById.get(p.appointmentId);
    if (appt?.statusCode !== "CONFIRMED") continue;
    amountArs += p.collectedAmountArs || 0;
    confirmedAppointmentIds.add(p.appointmentId);
  }

  return { amountArs, count: confirmedAppointmentIds.size };
}

export function summarizeCompletedAdjustments(
  payments: ServicePayment[],
  appointments: Pick<RealAppointment, "id" | "statusCode" | "servicePrice">[],
): { discountsArs: number; extrasArs: number; netDiffArs: number } {
  const appointmentById = new Map<
    string,
    Pick<RealAppointment, "id" | "statusCode" | "servicePrice">
  >();
  for (const a of appointments) {
    if (a.id) appointmentById.set(a.id, a);
  }

  const grouped = new Map<
    string,
    {
      hasExecution: boolean;
      hasDepositMovement: boolean;
      collectedSum: number;
      executionOnlineDepositArs: number;
      listPriceArs: number;
    }
  >();

  for (const p of payments) {
    if (!p.appointmentId) continue;
    const appt = appointmentById.get(p.appointmentId);
    if (appt?.statusCode !== "COMPLETED") continue;

    const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
    const entry = grouped.get(p.appointmentId) ?? {
      hasExecution: false,
      hasDepositMovement: false,
      collectedSum: 0,
      executionOnlineDepositArs: 0,
      listPriceArs: appt.servicePrice ?? 0,
    };

    entry.collectedSum += p.collectedAmountArs || 0;
    if (isDeposit) {
      entry.hasDepositMovement = true;
    } else {
      entry.hasExecution = true;
      entry.executionOnlineDepositArs = Math.max(
        entry.executionOnlineDepositArs,
        p.onlineDepositAmountArs || 0,
      );
      if ((p.servicePriceArs || 0) > 0) {
        entry.listPriceArs = p.servicePriceArs;
      }
    }
    grouped.set(p.appointmentId, entry);
  }

  let discountsArs = 0;
  let extrasArs = 0;

  for (const entry of grouped.values()) {
    if (!entry.hasExecution || entry.listPriceArs <= 0) continue;
    const realPaidArs = entry.hasDepositMovement
      ? entry.collectedSum
      : entry.collectedSum + entry.executionOnlineDepositArs;
    const diff = realPaidArs - entry.listPriceArs;
    if (diff < 0) {
      discountsArs += Math.abs(diff);
    } else if (diff > 0) {
      extrasArs += diff;
    }
  }

  return {
    discountsArs,
    extrasArs,
    netDiffArs: extrasArs - discountsArs,
  };
}

export type InsightsProductionBreakdownItem = {
  name: string;
  count: number;
  share: number;
  listValueArs: number;
  collectedAmountArs: number;
};

export function summarizeCompletedServicesProduction(
  payments: ServicePayment[],
  appointments: Pick<RealAppointment, "id" | "statusCode" | "servicePrice" | "serviceName">[],
): {
  items: InsightsProductionBreakdownItem[];
  totalCount: number;
  listTotalArs: number;
  discountsArs: number;
  extrasArs: number;
  producedTotalArs: number;
} {
  const appointmentById = new Map<
    string,
    Pick<RealAppointment, "id" | "statusCode" | "servicePrice" | "serviceName">
  >();
  for (const a of appointments) {
    if (a.id) appointmentById.set(a.id, a);
  }

  type Unit = {
    name: string;
    hasExecution: boolean;
    hasDepositMovement: boolean;
    collectedSum: number;
    executionOnlineDepositArs: number;
    listPriceArs: number;
  };

  const units = new Map<string, Unit>();

  for (const p of payments) {
    const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
    if (p.appointmentId) {
      const appt = appointmentById.get(p.appointmentId);
      if (appt?.statusCode !== "COMPLETED") continue;

      const key = `apt:${p.appointmentId}`;
      const normalized = normalizeInsightsServiceName(p.serviceName || appt.serviceName);
      const existing = units.get(key) ?? {
        name: normalized,
        hasExecution: false,
        hasDepositMovement: false,
        collectedSum: 0,
        executionOnlineDepositArs: 0,
        listPriceArs: appt.servicePrice ?? 0,
      };

      existing.collectedSum += p.collectedAmountArs || 0;
      if (isDeposit) {
        existing.hasDepositMovement = true;
      } else {
        existing.name = normalized;
        existing.hasExecution = true;
        existing.executionOnlineDepositArs = Math.max(
          existing.executionOnlineDepositArs,
          p.onlineDepositAmountArs || 0,
        );
        if ((p.servicePriceArs || 0) > 0) {
          existing.listPriceArs = p.servicePriceArs;
        }
      }
      units.set(key, existing);
    } else if (!isDeposit) {
      const key = `pay:${p.id}`;
      const normalized = normalizeInsightsServiceName(p.serviceName);
      const collected = p.collectedAmountArs || 0;
      const listPrice = (p.servicePriceArs || 0) > 0 ? p.servicePriceArs : collected;
      units.set(key, {
        name: normalized,
        hasExecution: true,
        hasDepositMovement: false,
        collectedSum: collected,
        executionOnlineDepositArs: 0,
        listPriceArs: listPrice,
      });
    }
  }

  const buckets = new Map<
    string,
    { count: number; listValueArs: number; collectedAmountArs: number }
  >();
  let discountsArs = 0;
  let extrasArs = 0;

  for (const unit of units.values()) {
    const realPaidArs = unit.hasDepositMovement
      ? unit.collectedSum
      : unit.collectedSum + unit.executionOnlineDepositArs;
    const listPriceArs = unit.listPriceArs > 0 ? unit.listPriceArs : realPaidArs;
    const diff = realPaidArs - listPriceArs;
    if (diff < 0) {
      discountsArs += Math.abs(diff);
    } else if (diff > 0) {
      extrasArs += diff;
    }

    const prev = buckets.get(unit.name) ?? { count: 0, listValueArs: 0, collectedAmountArs: 0 };
    prev.count += 1;
    prev.listValueArs += listPriceArs;
    prev.collectedAmountArs += realPaidArs;
    buckets.set(unit.name, prev);
  }

  const totalCount = [...buckets.values()].reduce((sum, b) => sum + b.count, 0);
  const listTotalArs = [...buckets.values()].reduce((sum, b) => sum + b.listValueArs, 0);
  const items: InsightsProductionBreakdownItem[] = [...buckets.entries()]
    .map(([name, b]) => ({
      name,
      count: b.count,
      share: totalCount > 0 ? Math.round((b.count / totalCount) * 100) : 0,
      listValueArs: b.listValueArs,
      collectedAmountArs: b.collectedAmountArs,
    }))
    .sort((a, b) => b.count - a.count || b.listValueArs - a.listValueArs);

  return {
    items,
    totalCount,
    listTotalArs,
    discountsArs,
    extrasArs,
    producedTotalArs: listTotalArs - discountsArs + extrasArs,
  };
}

export type RealServicesDateFilter =
  | { start: string; end: string }
  | { exactDate: string }
  | { prefix: string };

function matchesDateFilter(date: string, filter?: RealServicesDateFilter): boolean {
  if (!filter) return true;
  if ("exactDate" in filter) return date === filter.exactDate;
  if ("prefix" in filter) return date.startsWith(filter.prefix);
  return date >= filter.start && date <= filter.end;
}

/**
 * Cuenta servicios reales únicos en el período/slice:
 * - Turnos en estado COMPLETED (agrupados por appointmentId, evitando doble conteo seña + saldo).
 * - Más pagos directos sin turno vinculado (!appointmentId y !isDepositMovement, excluyendo Anulado).
 * - Nunca cuenta señas sueltas (isDepositMovement / online_deposit) como servicios realizados.
 */
export function countUniqueRealServices(
  payments: ServicePayment[],
  appointments: Pick<RealAppointment, "id" | "statusCode" | "date">[],
  dateFilter?: RealServicesDateFilter,
): number {
  const appointmentById = new Map<string, Pick<RealAppointment, "id" | "statusCode" | "date">>();
  const uniqueServiceKeys = new Set<string>();

  for (const a of appointments) {
    if (!a.id) continue;
    appointmentById.set(a.id, a);
    if (a.statusCode === "COMPLETED" && matchesDateFilter(a.date, dateFilter)) {
      uniqueServiceKeys.add(`apt:${a.id}`);
    }
  }

  for (const p of payments) {
    if (p.serviceName === "Anulado") continue;
    const isDeposit = Boolean(p.isDepositMovement || p.serviceOrigin === "online_deposit");
    if (isDeposit) continue;

    if (p.appointmentId) {
      const appt = appointmentById.get(p.appointmentId);
      if (appt && appt.statusCode !== "COMPLETED") continue;
      uniqueServiceKeys.add(`apt:${p.appointmentId}`);
    } else {
      uniqueServiceKeys.add(`pay:${p.id}`);
    }
  }

  return uniqueServiceKeys.size;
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
