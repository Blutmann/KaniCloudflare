import { isStaffOperator } from "@/lib/kani-permissions";
import { useState, useMemo } from "react";
import { ArrowUpDown, CalendarDays, Lightbulb, TrendingUp } from "lucide-react";
import { useAdminStaff } from "@/lib/kani-admin-context";
import {
  scopeV2,
  paymentSummary,
  changePercent,
  deduplicatePaymentMovements,
  applyPaymentsDateBasis,
  summarizeInsightsServices,
  summarizeCompletedServicesProduction,
  summarizePendingConfirmedDeposits,
  summarizeCompletedAdjustments,
  countUniqueRealServices,
  type InsightsDateBasis,
} from "@/lib/kani-v2";
import { isIncompleteCheckoutAppointment } from "@/lib/kani-appointments";
import {
  businessDateToday,
  addCalendarDays,
  isAppointmentTemporallyFinished,
} from "@/lib/kani-mobile-appointments";
import {
  formatCompactQuickbarDate,
  formatLongSpanishDate,
  formatQuickbarBarberCode,
} from "@/lib/kani-quickbar-format";
import { money } from "@/lib/kani-model";
import { buildInsightSuggestions, formatCountEs } from "@/lib/kani-statistics";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AdminFilterPanel,
  AdminFilterCell,
  Empty,
  Metric,
  statusLabels,
} from "./shared";
import { useV2 } from "./data";

export type InsightsPeriodKey =
  | "HOY"
  | "AYER"
  | "ESTA_SEMANA"
  | "ESTE_MES"
  | "ESTE_ANIO"
  | "ULTIMOS_7"
  | "ULTIMOS_14"
  | "ULTIMOS_30"
  | "MES_ANTERIOR"
  | "ANIO_ANTERIOR"
  | "CUSTOM";

const MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const MONTH_SHORT = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
];

const INSIGHTS_QUICKBAR_PERIOD_CYCLE: readonly InsightsPeriodKey[] = [
  "HOY",
  "ULTIMOS_7",
  "ESTE_MES",
  "ULTIMOS_30",
];

const INSIGHTS_MODAL_PERIOD_PRESETS: readonly InsightsPeriodKey[] = [
  "AYER",
  "ESTA_SEMANA",
  "ULTIMOS_14",
  "MES_ANTERIOR",
  "ESTE_ANIO",
  "ANIO_ANTERIOR",
];

export function nextInsightsQuickbarPeriod(current: InsightsPeriodKey): InsightsPeriodKey {
  const idx = INSIGHTS_QUICKBAR_PERIOD_CYCLE.indexOf(current);
  if (idx === -1) return "HOY";
  return INSIGHTS_QUICKBAR_PERIOD_CYCLE[(idx + 1) % INSIGHTS_QUICKBAR_PERIOD_CYCLE.length];
}

export function isInsightsQuickbarCyclePeriod(period: InsightsPeriodKey): boolean {
  return INSIGHTS_QUICKBAR_PERIOD_CYCLE.includes(period);
}

export function insightsQuickbarPeriodLabel(
  period: InsightsPeriodKey,
  customStartDate: string,
  customEndDate: string,
  today: string,
): string {
  switch (period) {
    case "HOY":
      return "Hoy";
    case "ULTIMOS_7":
      return "7 días";
    case "ESTE_MES":
      return "Este mes";
    case "ULTIMOS_30":
      return "30 días";
    case "AYER":
      return "Ayer";
    case "ESTA_SEMANA":
      return "Semana";
    case "ULTIMOS_14":
      return "14 días";
    case "MES_ANTERIOR":
      return "Mes ant.";
    case "ESTE_ANIO":
      return "Año";
    case "ANIO_ANTERIOR":
      return "Año ant.";
    case "CUSTOM": {
      const startCompact = formatCompactQuickbarDate(customStartDate, today);
      if (!customEndDate || customStartDate === customEndDate) {
        return startCompact;
      }
      return `${startCompact}–${formatCompactQuickbarDate(customEndDate, today)}`;
    }
  }
}

export function nextInsightsQuickbarBasis(current: InsightsDateBasis): InsightsDateBasis {
  return current === "payment_date" ? "appointment_date" : "payment_date";
}

export function insightsQuickbarBasisLabel(basis: InsightsDateBasis): string {
  return basis === "appointment_date" ? "Por turno" : "Por cobro";
}

export function nextInsightsQuickbarBarberId(
  currentBarberId: string,
  barbers: Array<{ id: string }>,
): string {
  const order = ["ALL", ...barbers.map((b) => b.id)];
  if (order.length <= 1) return "ALL";
  const idx = order.indexOf(currentBarberId);
  return order[(idx + 1) % order.length];
}

export function V2Insights() {
  const data = useV2();
  const staff = useAdminStaff();
  const today = businessDateToday(); // "YYYY-MM-DD" in America/Argentina/Buenos_Aires
  const [period, setPeriod] = useState<InsightsPeriodKey>("ULTIMOS_7");
  const [dateBasis, setDateBasis] = useState<InsightsDateBasis>("payment_date");
  const [customStartDate, setCustomStartDate] = useState(today);
  const [customEndDate, setCustomEndDate] = useState(today);
  const [dateModalOpen, setDateModalOpen] = useState(false);
  const [dateModalTab, setDateModalTab] = useState<"DATE" | "PERIOD">("DATE");
  const [draftStartDate, setDraftStartDate] = useState(today);
  const [draftEndDate, setDraftEndDate] = useState(today);
  const [draftModalPeriod, setDraftModalPeriod] = useState<InsightsPeriodKey>("AYER");

  const isInvalidRange = period === "CUSTOM" && customStartDate > customEndDate;

  const [currentYear, currentMonth, currentDay] = useMemo(
    () => today.split("-").map(Number),
    [today],
  );

  // Compute exact period definitions and labels in strict order
  const periodConfig = useMemo(() => {
    // 1. Hoy
    const hoyStart = today;
    const hoyEnd = today;
    const hoyPrevStart = addCalendarDays(today, -1);
    const hoyPrevEnd = hoyPrevStart;

    // 2. Ayer
    const ayerStart = addCalendarDays(today, -1);
    const ayerEnd = ayerStart;
    const ayerPrevStart = addCalendarDays(today, -2);
    const ayerPrevEnd = ayerPrevStart;

    // 3. Esta semana (Lunes a Domingo en ISO)
    const todayDateObj = new Date(currentYear, currentMonth - 1, currentDay);
    const dayOfWeek = (todayDateObj.getDay() + 6) % 7; // Lunes = 0, Domingo = 6
    const semanaMonday = addCalendarDays(today, -dayOfWeek);
    const semanaSunday = addCalendarDays(semanaMonday, 6);
    const semanaStart = semanaMonday;
    const semanaEnd = semanaSunday;
    const semanaPrevStart = addCalendarDays(semanaMonday, -7);
    const semanaPrevEnd = addCalendarDays(semanaMonday, -1);

    // 4. Este mes (dinámico con nombre del mes y año)
    const monthName = MONTH_NAMES[currentMonth - 1];
    const esteMesStart = `${currentYear}-${String(currentMonth).padStart(2, "0")}-01`;
    const lastDayCurrentMonth = new Date(currentYear, currentMonth, 0).getDate();
    const esteMesEnd = `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(lastDayCurrentMonth).padStart(2, "0")}`;

    const prevMonthNum = currentMonth === 1 ? 12 : currentMonth - 1;
    const prevMonthYear = currentMonth === 1 ? currentYear - 1 : currentYear;
    const lastDayPrevMonth = new Date(prevMonthYear, prevMonthNum, 0).getDate();
    const esteMesPrevStart = `${prevMonthYear}-${String(prevMonthNum).padStart(2, "0")}-01`;
    const esteMesPrevEnd = `${prevMonthYear}-${String(prevMonthNum).padStart(2, "0")}-${String(lastDayPrevMonth).padStart(2, "0")}`;

    // 5. Este año (dinámico con año)
    const esteAnioStart = `${currentYear}-01-01`;
    const esteAnioEnd = `${currentYear}-12-31`;
    const esteAnioPrevStart = `${currentYear - 1}-01-01`;
    const esteAnioPrevEnd = `${currentYear - 1}-12-31`;

    // 6. Últimos 7 días
    const u7Start = addCalendarDays(today, -6);
    const u7End = today;
    const u7PrevStart = addCalendarDays(today, -13);
    const u7PrevEnd = addCalendarDays(today, -7);

    // 7. Últimos 14 días
    const u14Start = addCalendarDays(today, -13);
    const u14End = today;
    const u14PrevStart = addCalendarDays(today, -27);
    const u14PrevEnd = addCalendarDays(today, -14);

    // 8. Últimos 30 días
    const u30Start = addCalendarDays(today, -29);
    const u30End = today;
    const u30PrevStart = addCalendarDays(today, -59);
    const u30PrevEnd = addCalendarDays(today, -30);

    // 9. Mes anterior (dinámico)
    const prevMonthName = MONTH_NAMES[prevMonthNum - 1];
    const prevMonthShortLabel = `${prevMonthName} ${String(prevMonthYear).slice(-2)}`;
    const mesAnteriorStart = esteMesPrevStart;
    const mesAnteriorEnd = esteMesPrevEnd;

    const prev2MonthNum = prevMonthNum === 1 ? 12 : prevMonthNum - 1;
    const prev2MonthYear = prevMonthNum === 1 ? prevMonthYear - 1 : prevMonthYear;
    const prev2MonthName = MONTH_NAMES[prev2MonthNum - 1];
    const prev2MonthShortLabel = `${prev2MonthName} ${String(prev2MonthYear).slice(-2)}`;
    const lastDayPrev2Month = new Date(prev2MonthYear, prev2MonthNum, 0).getDate();
    const mesAnteriorPrevStart = `${prev2MonthYear}-${String(prev2MonthNum).padStart(2, "0")}-01`;
    const mesAnteriorPrevEnd = `${prev2MonthYear}-${String(prev2MonthNum).padStart(2, "0")}-${String(lastDayPrev2Month).padStart(2, "0")}`;

    // 10. Año anterior (dinámico)
    const anioAnteriorYear = currentYear - 1;
    const anioAnteriorStart = `${anioAnteriorYear}-01-01`;
    const anioAnteriorEnd = `${anioAnteriorYear}-12-31`;
    const anioAnteriorPrevStart = `${anioAnteriorYear - 1}-01-01`;
    const anioAnteriorPrevEnd = `${anioAnteriorYear - 1}-12-31`;

    // 11. Fecha específica (personalizada)
    const customStart = customStartDate || today;
    const customEnd = customEndDate || today;
    const customStartDateObj = new Date(customStart);
    const customEndDateObj = new Date(customEnd);
    const customDiffDays = Math.max(
      1,
      Math.round((customEndDateObj.getTime() - customStartDateObj.getTime()) / (1000 * 60 * 60 * 24)) + 1,
    );
    const customPrevEnd = addCalendarDays(customStart, -1);
    const customPrevStart = addCalendarDays(customPrevEnd, -(customDiffDays - 1));

    return {
      HOY: {
        label: "Hoy",
        start: hoyStart,
        end: hoyEnd,
        prevStart: hoyPrevStart,
        prevEnd: hoyPrevEnd,
        prevLabel: "ayer",
        isYearly: false,
      },
      AYER: {
        label: "Ayer",
        start: ayerStart,
        end: ayerEnd,
        prevStart: ayerPrevStart,
        prevEnd: ayerPrevEnd,
        prevLabel: "anteayer",
        isYearly: false,
      },
      ESTA_SEMANA: {
        label: "Esta semana",
        start: semanaStart,
        end: semanaEnd,
        prevStart: semanaPrevStart,
        prevEnd: semanaPrevEnd,
        prevLabel: "la semana anterior",
        isYearly: false,
      },
      ESTE_MES: {
        label: `${monthName} ${currentYear}`,
        start: esteMesStart,
        end: esteMesEnd,
        prevStart: esteMesPrevStart,
        prevEnd: esteMesPrevEnd,
        prevLabel: prevMonthShortLabel,
        isYearly: false,
      },
      ESTE_ANIO: {
        label: `${currentYear}`,
        start: esteAnioStart,
        end: esteAnioEnd,
        prevStart: esteAnioPrevStart,
        prevEnd: esteAnioPrevEnd,
        prevLabel: "el año anterior",
        isYearly: true,
        year: currentYear,
      },
      ULTIMOS_7: {
        label: "Últimos 7 días",
        start: u7Start,
        end: u7End,
        prevStart: u7PrevStart,
        prevEnd: u7PrevEnd,
        prevLabel: "los 7 días anteriores",
        isYearly: false,
      },
      ULTIMOS_14: {
        label: "Últimos 14 días",
        start: u14Start,
        end: u14End,
        prevStart: u14PrevStart,
        prevEnd: u14PrevEnd,
        prevLabel: "los 14 días anteriores",
        isYearly: false,
      },
      ULTIMOS_30: {
        label: "Últimos 30 días",
        start: u30Start,
        end: u30End,
        prevStart: u30PrevStart,
        prevEnd: u30PrevEnd,
        prevLabel: "los 30 días anteriores",
        isYearly: false,
      },
      MES_ANTERIOR: {
        label: `${prevMonthName} ${prevMonthYear}`,
        start: mesAnteriorStart,
        end: mesAnteriorEnd,
        prevStart: mesAnteriorPrevStart,
        prevEnd: mesAnteriorPrevEnd,
        prevLabel: prev2MonthShortLabel,
        isYearly: false,
      },
      ANIO_ANTERIOR: {
        label: `${anioAnteriorYear}`,
        start: anioAnteriorStart,
        end: anioAnteriorEnd,
        prevStart: anioAnteriorPrevStart,
        prevEnd: anioAnteriorPrevEnd,
        prevLabel: "el año anterior a ese",
        isYearly: true,
        year: anioAnteriorYear,
      },
      CUSTOM: {
        label: "Fecha específica",
        start: customStart,
        end: customEnd,
        prevStart: customPrevStart,
        prevEnd: customPrevEnd,
        prevLabel: "el período anterior",
        isYearly: false,
      },
    };
  }, [today, currentYear, currentMonth, currentDay, customStartDate, customEndDate]);

  const activeRange = periodConfig[period];
  const start = activeRange.start;
  const end = activeRange.end;
  const previousStart = activeRange.prevStart;
  const previousEnd = activeRange.prevEnd;

  // Filter payments and appointments consistently across all metrics (deduplicating online deposits by appointmentId)
  const scopedMovements = applyPaymentsDateBasis(
    deduplicatePaymentMovements(
      scopeV2(data.payments, staff.profile.role, staff.profile.barber_id, data.barberId),
    ),
    data.appointments,
    dateBasis,
  );
  const voidedCount = isInvalidRange ? 0 : scopedMovements.filter(p => p.serviceName === 'Anulado' && p.paymentDate >= start && p.paymentDate <= end).length;
  const allPayments = scopedMovements.filter(p => p.serviceName !== 'Anulado');
  const payments = isInvalidRange ? [] : allPayments.filter((p) => p.paymentDate >= start && p.paymentDate <= end);
  const previous = isInvalidRange ? [] : allPayments.filter((p) => p.paymentDate >= previousStart && p.paymentDate <= previousEnd);

  const allScopedAppointments = scopeV2(
    data.appointments,
    staff.profile.role,
    staff.profile.barber_id,
    data.barberId,
  ).filter((a) => !isIncompleteCheckoutAppointment(a));

  const appointments = isInvalidRange
    ? []
    : allScopedAppointments.filter((a) => a.date >= start && a.date <= end);

  const summary = paymentSummary(payments);
  const previousSummary = paymentSummary(previous);
  const realServicesCount = isInvalidRange
    ? 0
    : countUniqueRealServices(payments, allScopedAppointments, { start, end });
  const previousRealServicesCount = isInvalidRange
    ? 0
    : countUniqueRealServices(previous, allScopedAppointments, {
        start: previousStart,
        end: previousEnd,
      });
  const comparison = changePercent(realServicesCount, previousRealServicesCount);
  const revenueComparison = changePercent(summary.collected, previousSummary.collected);
  const cancelledCount = appointments.filter((a) => a.statusCode === "CANCELLED").length;
  const pendingCount = appointments.filter((a) => a.statusCode === "PENDING").length;
  const finishedPendingCount = appointments.filter(
    (a) =>
      !isIncompleteCheckoutAppointment(a) &&
      a.statusCode === "CONFIRMED" &&
      isAppointmentTemporallyFinished(a),
  ).length;
  const suggestions = buildInsightSuggestions({
    currentServicesCount: realServicesCount,
    previousServicesCount: previousRealServicesCount,
    servicesChangePercent: comparison,
    revenueChangePercent: revenueComparison,
    previousLabel: activeRange.prevLabel,
    cancelledCount,
    pendingCount,
    totalAppointmentsCount: appointments.length,
  });

  // Generate chart points (daily for ranges up to 31 days; monthly for yearly views)
  const points = useMemo(() => {
    if (isInvalidRange) return [];
    if (activeRange.isYearly && activeRange.year) {
      const targetY = activeRange.year;
      return Array.from({ length: 12 }, (_, m) => {
        const ym = `${targetY}-${String(m + 1).padStart(2, "0")}`;
        const count = countUniqueRealServices(
          payments.filter((p) => p.paymentDate.startsWith(ym)),
          allScopedAppointments,
          { prefix: ym },
        );
        return { date: ym, label: MONTH_SHORT[m], count };
      });
    }

    // Daily breakdown between start and end (inclusive)
    const startDate = new Date(start);
    const endDate = new Date(end);
    const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
    const diffDays = Math.min(31, Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1);

    return Array.from({ length: diffDays }, (_, i) => {
      const d = addCalendarDays(start, i);
      return {
        date: d,
        label: d === today ? "Hoy" : d.slice(8),
        count: countUniqueRealServices(
          payments.filter((p) => p.paymentDate === d),
          allScopedAppointments,
          { exactDate: d },
        ),
      };
    });
  }, [activeRange, start, end, payments, allScopedAppointments, today, isInvalidRange]);

  const maxCount = Math.max(1, ...points.map((p) => p.count));

  const byService = useMemo(
    () => summarizeInsightsServices(payments, dateBasis),
    [payments, dateBasis],
  );

  const productionByService = useMemo(
    () => summarizeCompletedServicesProduction(payments, data.appointments),
    [payments, data.appointments],
  );

  const pendingConfirmedDeposits = useMemo(
    () => summarizePendingConfirmedDeposits(payments, data.appointments),
    [payments, data.appointments],
  );

  const completedAdjustments = useMemo(
    () => summarizeCompletedAdjustments(payments, data.appointments),
    [payments, data.appointments],
  );

  const isOperator = isStaffOperator(staff.profile.role);
  const effectiveBarberId = isOperator ? data.barberId : (staff.profile.barber_id ?? "");
  const selectedBarberName = useMemo(() => {
    if (isOperator && effectiveBarberId === "ALL") return "ALL";
    return staff.barbers.find((b) => b.id === effectiveBarberId)?.name ?? "";
  }, [isOperator, effectiveBarberId, staff.barbers]);

  const byMethod = useMemo(() => {
    const normalizeMethod = (raw: string) => {
      if (raw === "Tarjeta — Payway" || raw === "Payway") return "Payway";
      if (raw === "Mercado Pago" || raw === "MercadoPago") return "Mercado Pago";
      if (/^talo$/i.test(raw.trim())) return "Talo";
      return raw;
    };
    const canonical = ["Efectivo", "Transferencia", "Payway", "Mercado Pago", "Talo"];
    const present = new Set(payments.map((p) => normalizeMethod(p.paymentMethod)).filter(Boolean));
    const methods = [...new Set([...canonical, ...present])];
    const totalCollected = summary.collected;
    const normalizedBarber = selectedBarberName
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    return methods.map((name) => {
      const matching = payments.filter((p) => normalizeMethod(p.paymentMethod) === name);
      const amount = matching.reduce((sum, p) => sum + p.collectedAmountArs, 0);
      const count = matching.length;
      const share = totalCollected > 0 ? Math.round((amount / totalCollected) * 100) : 0;

      let subtitle = "";
      if (selectedBarberName === "ALL" && name === "Payway") {
        subtitle = count > 0 ? `${count} Señas de Valen y Lauti · ${share}%` : "Señas de Valen y Lauti";
      } else if (selectedBarberName === "ALL" && name === "Mercado Pago") {
        subtitle = count > 0 ? `${count} Señas de Gonza · ${share}%` : "Señas de Gonza";
      } else if (selectedBarberName === "ALL" && name === "Talo") {
        subtitle = count > 0 ? `${count} ${count === 1 ? "cobro" : "cobros"} · ${share}%` : "Señas por transferencia";
      } else {
        let contextHint = "";
        if (name === "Payway") {
          if (normalizedBarber === "lautaro" || normalizedBarber === "valentin") {
            contextHint = "Señas online (Bco. Prov. Lauti)";
          } else {
            contextHint = "Señas online con tarjeta";
          }
        } else if (name === "Mercado Pago") {
          if (normalizedBarber === "gonzalo") {
            contextHint = "Señas online · cuenta Mercado Pago";
          } else {
            contextHint = "Señas online";
          }
        } else if (name === "Talo") {
          contextHint = "Señas por transferencia";
        }

        const activityHint =
          count > 0 ? `${formatCountEs(count, "cobro", "cobros")} · ${share}%` : "";
        subtitle = [contextHint, activityHint].filter(Boolean).join(" · ");
      }

      return { name, amount, count, share, subtitle };
    });
  }, [payments, summary.collected, selectedBarberName]);

  const isCustomOrModalPeriod = !isInsightsQuickbarCyclePeriod(period);
  const periodQuickLabel = insightsQuickbarPeriodLabel(period, customStartDate, customEndDate, today);
  const basisQuickLabel = insightsQuickbarBasisLabel(dateBasis);
  const barberQuickInfo = formatQuickbarBarberCode(data.barberId, staff.barbers);
  const isDraftRangeInvalid = Boolean(draftStartDate && draftEndDate && draftStartDate > draftEndDate);

  function openDateModal() {
    setDraftStartDate(customStartDate || today);
    setDraftEndDate(customEndDate || today);
    setDraftModalPeriod(
      INSIGHTS_MODAL_PERIOD_PRESETS.includes(period) ? period : "AYER",
    );
    setDateModalTab(INSIGHTS_MODAL_PERIOD_PRESETS.includes(period) ? "PERIOD" : "DATE");
    setDateModalOpen(true);
  }

  function handleApplyModalDate() {
    if (!draftStartDate || !draftEndDate || draftStartDate > draftEndDate) return;
    setCustomStartDate(draftStartDate);
    setCustomEndDate(draftEndDate);
    setPeriod("CUSTOM");
    setDateModalOpen(false);
  }

  function handleApplyModalPeriod() {
    setPeriod(draftModalPeriod);
    setDateModalOpen(false);
  }

  return (
    <main className="v2-page v2-insights-page">
      <AdminFilterPanel
        ariaLabel="Filtros de datos"
        className={`v2-turnos-filter-panel v2-insights-filter-panel${period === "CUSTOM" ? " is-custom-range" : ""}${!isOperator ? " is-barber-only" : ""}`}
        mobileQuickBarClassName={!isOperator ? "is-barber-only" : undefined}
        mobileExpanded={false}
        mobileQuickBar={
          <>
            <button
              type="button"
              className={`v2-quickbar-date-btn${isCustomOrModalPeriod ? " is-active" : ""}`}
              aria-label="Elegir fecha o período"
              title="Elegir fecha o período"
              aria-haspopup="dialog"
              aria-expanded={dateModalOpen}
              onClick={openDateModal}
            >
              <CalendarDays size={16} aria-hidden="true" />
              {isCustomOrModalPeriod && <span className="v2-quickbar-date-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-period-toggle ${isCustomOrModalPeriod ? "is-custom" : "is-cycle"}`}
              aria-label={`Período activo: ${periodQuickLabel}. Tocar para cambiar`}
              title={`Período: ${periodQuickLabel} (tocar para cambiar)`}
              onClick={() => setPeriod((prev) => nextInsightsQuickbarPeriod(prev))}
            >
              <span className="v2-quickbar-toggle-label">{periodQuickLabel}</span>
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-status-toggle ${dateBasis === "appointment_date" ? "is-completed" : "is-all"}`}
              data-basis-value={dateBasis}
              aria-label={`Criterio: ${basisQuickLabel}. Tocar para cambiar`}
              title={`Criterio: ${basisQuickLabel} (tocar para cambiar)`}
              onClick={() => setDateBasis((prev) => nextInsightsQuickbarBasis(prev))}
            >
              <ArrowUpDown size={12} className="v2-quickbar-status-icon" aria-hidden="true" />
              <span className="v2-quickbar-status-label">{basisQuickLabel}</span>
            </button>
            {isOperator && (
              <button
                type="button"
                className={`v2-quickbar-barber-toggle${data.barberId !== "ALL" ? " is-filtered" : ""}`}
                data-barber-id={data.barberId}
                aria-label={`Barbero activo: ${barberQuickInfo.fullName}. Tocar para cambiar`}
                title={barberQuickInfo.fullName}
                onClick={() =>
                  data.setBarberId(nextInsightsQuickbarBarberId(data.barberId, staff.barbers))
                }
              >
                {barberQuickInfo.shortLabel}
              </button>
            )}
          </>
        }
        footer={
          isInvalidRange ? (
            <p className="v2-range-warning" role="alert" style={{ marginTop: "8px", color: "var(--destructive, #ef4444)" }}>
              Rango no válido: Fecha desde debe ser menor o igual a Fecha hasta.
            </p>
          ) : null
        }
      >
        {/* Fila 1 Col 1: Período */}
        <AdminFilterCell label="Período" htmlFor="v2-insights-period">
          <select
            id="v2-insights-period"
            value={period}
            onChange={(e) => setPeriod(e.target.value as InsightsPeriodKey)}
          >
            <option value="HOY">{periodConfig.HOY.label}</option>
            <option value="AYER">{periodConfig.AYER.label}</option>
            <option value="ESTA_SEMANA">{periodConfig.ESTA_SEMANA.label}</option>
            <option value="ESTE_MES">{periodConfig.ESTE_MES.label}</option>
            <option value="ESTE_ANIO">{periodConfig.ESTE_ANIO.label}</option>
            <option value="ULTIMOS_7">{periodConfig.ULTIMOS_7.label}</option>
            <option value="ULTIMOS_14">{periodConfig.ULTIMOS_14.label}</option>
            <option value="ULTIMOS_30">{periodConfig.ULTIMOS_30.label}</option>
            <option value="MES_ANTERIOR">{periodConfig.MES_ANTERIOR.label}</option>
            <option value="ANIO_ANTERIOR">{periodConfig.ANIO_ANTERIOR.label}</option>
            <option value="CUSTOM">Fecha específica</option>
          </select>
        </AdminFilterCell>

        {/* Fila 1 Col 2: Barbero */}
        <AdminFilterCell label="Barbero" htmlFor="v2-insights-barber">
          <select
            id="v2-insights-barber"
            value={effectiveBarberId}
            onChange={(e) => data.setBarberId(e.target.value)}
            disabled={!isOperator}
            aria-label={isOperator ? "Barbero" : "Tu agenda"}
          >
            {isOperator && <option value="ALL">Todo Kani</option>}
            {(isOperator
              ? staff.barbers
              : staff.barbers.filter((b) => b.id === staff.profile.barber_id)
            ).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </AdminFilterCell>

        {/* Fila 1 Col 3: Criterio */}
        <AdminFilterCell label="Criterio" htmlFor="v2-insights-basis">
          <select
            id="v2-insights-basis"
            value={dateBasis}
            onChange={(e) => setDateBasis(e.target.value as InsightsDateBasis)}
          >
            <option value="payment_date">Por fecha de cobro</option>
            <option value="appointment_date">Por fecha de turno</option>
          </select>
        </AdminFilterCell>

        {/* Fila 2 (solo en CUSTOM): Fecha desde y Fecha hasta */}
        {period === "CUSTOM" && (
          <>
            <AdminFilterCell label="Fecha desde" htmlFor="v2-insights-custom-start">
              <input
                id="v2-insights-custom-start"
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value || today)}
              />
            </AdminFilterCell>
            <AdminFilterCell label="Fecha hasta" htmlFor="v2-insights-custom-end">
              <input
                id="v2-insights-custom-end"
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value || today)}
              />
            </AdminFilterCell>
          </>
        )}
      </AdminFilterPanel>

      <Dialog open={dateModalOpen} onOpenChange={setDateModalOpen}>
        <DialogContent
          className="v2-dialog v2-turnos-date-dialog v2-insights-date-dialog"
          transitionMode="container-transform"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogTitle>Elegir fecha o período</DialogTitle>
          <DialogDescription className="sr-only">
            Seleccioná un rango de fechas o un período predefinido para Datos.
          </DialogDescription>

          <div
            className="v2-turnos-date-tabs is-two-cols"
            role="tablist"
            aria-label="Tipo de selección de fecha en datos"
          >
            <button
              type="button"
              role="tab"
              id="v2-insights-tab-date"
              aria-selected={dateModalTab === "DATE"}
              aria-controls="v2-insights-panel-date"
              className={`v2-turnos-date-tab${dateModalTab === "DATE" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("DATE")}
            >
              Fecha
            </button>
            <button
              type="button"
              role="tab"
              id="v2-insights-tab-period"
              aria-selected={dateModalTab === "PERIOD"}
              aria-controls="v2-insights-panel-period"
              className={`v2-turnos-date-tab${dateModalTab === "PERIOD" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("PERIOD")}
            >
              Período
            </button>
          </div>

          {dateModalTab === "DATE" && (
            <div
              id="v2-insights-panel-date"
              role="tabpanel"
              aria-labelledby="v2-insights-tab-date"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <label className="v2-turnos-date-label" htmlFor="v2-insights-modal-start">
                  Desde
                </label>
                <div className="v2-reschedule-date-trigger">
                  <span className="v2-reschedule-date-display">
                    {draftStartDate ? formatLongSpanishDate(draftStartDate) : "Seleccionar inicio"}
                  </span>
                  <CalendarDays size={16} className="v2-reschedule-date-icon" aria-hidden="true" />
                  <input
                    id="v2-insights-modal-start"
                    type="date"
                    aria-label="Fecha desde (modal)"
                    className="v2-reschedule-date-native"
                    value={draftStartDate}
                    onClick={(e) => {
                      try {
                        (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                      } catch {
                        // Fallback al comportamiento nativo
                      }
                    }}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraftStartDate(next);
                      if (next && draftEndDate && next > draftEndDate) {
                        setDraftEndDate(next);
                      }
                    }}
                  />
                </div>
              </div>
              <div className="v2-turnos-date-section">
                <label className="v2-turnos-date-label" htmlFor="v2-insights-modal-end">
                  Hasta
                </label>
                <div className="v2-reschedule-date-trigger">
                  <span className="v2-reschedule-date-display">
                    {draftEndDate ? formatLongSpanishDate(draftEndDate) : "Seleccionar fin"}
                  </span>
                  <CalendarDays size={16} className="v2-reschedule-date-icon" aria-hidden="true" />
                  <input
                    id="v2-insights-modal-end"
                    type="date"
                    aria-label="Fecha hasta (modal)"
                    className="v2-reschedule-date-native"
                    value={draftEndDate}
                    onClick={(e) => {
                      try {
                        (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                      } catch {
                        // Fallback al comportamiento nativo
                      }
                    }}
                    onChange={(e) => setDraftEndDate(e.target.value)}
                  />
                </div>
              </div>
              {isDraftRangeInvalid && (
                <p className="v2-range-warning" role="alert" style={{ color: "var(--destructive, #ef4444)", fontSize: "12px" }}>
                  Rango no válido: Fecha desde debe ser menor o igual a Fecha hasta.
                </p>
              )}
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={!draftStartDate || !draftEndDate || isDraftRangeInvalid}
                onClick={handleApplyModalDate}
              >
                Aplicar fecha
              </button>
            </div>
          )}

          {dateModalTab === "PERIOD" && (
            <div
              id="v2-insights-panel-period"
              role="tabpanel"
              aria-labelledby="v2-insights-tab-period"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-turnos-date-months-grid">
                  {INSIGHTS_MODAL_PERIOD_PRESETS.map((preset) => {
                    const isActivePreset = draftModalPeriod === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={`v2-turnos-date-month-btn${isActivePreset ? " is-active" : ""}`}
                        aria-pressed={isActivePreset}
                        onClick={() => setDraftModalPeriod(preset)}
                      >
                        {periodConfig[preset].label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                onClick={handleApplyModalPeriod}
              >
                Aplicar período
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <div className="v2-metrics v2-metrics-four">
        <Metric
          label="Servicios"
          value={realServicesCount}
          note={
            comparison !== null ||
            (dateBasis === "payment_date" && summary.count !== realServicesCount) ? (
              <>
                {comparison !== null && (
                  <span className={`v2-trend-badge ${comparison >= 0 ? "positive" : "negative"}`}>
                    {comparison > 0 ? "+" : ""}{comparison}% vs {activeRange.prevLabel}
                  </span>
                )}
                {dateBasis === "payment_date" && summary.count !== realServicesCount && (
                  <span className="v2-muted" style={{ display: "block" }}>
                    {formatCountEs(summary.count, "cobro", "cobros")} en caja
                  </span>
                )}
              </>
            ) : null
          }
        />
        <Metric
          label="Cobrado"
          value={money(summary.collected)}
          note={
            <>
              {revenueComparison !== null && (
                <span className={`v2-trend-badge ${revenueComparison >= 0 ? "positive" : "negative"}`}>
                  {revenueComparison > 0 ? "+" : ""}{revenueComparison}% vs {activeRange.prevLabel}
                </span>
              )}
              <span
                className={finishedPendingCount > 0 ? "v2-insights-pending-charges" : "v2-muted"}
                style={{ display: "block" }}
              >
                {finishedPendingCount} sin cobrar
              </span>
            </>
          }
        />
        <Metric
          label="Valor total"
          value={money(summary.value)}
          note={
            realServicesCount > 0 ? (
              <span className="v2-muted">
                Prom. {money(Math.round(summary.value / realServicesCount))} / servicio
              </span>
            ) : null
          }
        />
        <Metric
          label="Cancelaciones"
          value={cancelledCount}
          note={
            appointments.length > 0 ? (
              <span className="v2-muted">
                {Math.round((cancelledCount / appointments.length) * 100)}% de la agenda
              </span>
            ) : null
          }
        />
      </div>

      {dateBasis === "appointment_date" && (
        <p className="v2-footnote" role="note">
          Señas imputadas al día del turno · No altera Pagos.
        </p>
      )}
      {voidedCount > 0 && (
        <p className="v2-footnote">
          Cobros anulados: {voidedCount} · Excluidos de la facturación.
        </p>
      )}
      <div className="v2-chart-grid">
        <section className="v2-panel">
          <div className="v2-section-title">
            <h2>Ritmo de servicios</h2>
            <TrendingUp size={20} />
          </div>
          <p className="v2-muted">Servicios realizados en el período</p>
          {realServicesCount === 0 && !payments.length ? (
            <Empty>
              Todavía no hay cobros en este período. Cuando registres un cobro en Pagos o se acredite una seña, vas a ver la evolución diaria acá.
            </Empty>
          ) : (
            <div
              className="v2-bar-chart"
              role="img"
              aria-label={`Servicios por día: ${points.map((p) => `${p.date}: ${p.count}`).join(", ")}`}
            >
              {points.map((p) => (
                <div key={p.date} title={`${p.date}: ${formatCountEs(p.count, "servicio", "servicios")}`}>
                  <span>{p.count || ""}</span>
                  <i style={{ height: `${(p.count / maxCount) * 140 + 2}px` }} />
                  <small>{p.label}</small>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="v2-panel v2-insights-services-card">
          <div className="v2-section-title v2-insights-services-header">
            <div>
              <h2>Qué eligen tus clientes</h2>
              <p className="v2-muted">
                {dateBasis === "appointment_date"
                  ? "Turnos completados (precio de lista y cierre real)"
                  : "Cobros del período por servicio"}
              </p>
            </div>
            <span className="v2-insights-services-pill">
              {realServicesCount} {realServicesCount === 1 ? "servicio" : "servicios"}
            </span>
          </div>
          {dateBasis === "appointment_date" ? (
            <>
              {!productionByService.items.length ? (
                <Empty>
                  Sin turnos completados en este período. Probá cambiar el rango de fechas o revisá Pagos.
                </Empty>
              ) : (
                <>
                  {productionByService.items.map((s) => (
                    <div className="v2-distribution" key={s.name}>
                      <div className="v2-distribution-head">
                        <div className="v2-distribution-label">
                          <span className="v2-distribution-name">{s.name}</span>
                          <span className="v2-distribution-meta">
                            {s.count} · {s.share}%
                          </span>
                        </div>
                        <strong className="v2-distribution-amount">
                          {money(s.listValueArs)}
                        </strong>
                      </div>
                      <div className="v2-track">
                        <i
                          style={{
                            width: `${s.share}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  <div className="v2-insights-ticket-footer">
                    <div className="v2-history-row">
                      <span>Subtotal (precio de lista)</span>
                      <strong>{money(productionByService.listTotalArs)}</strong>
                    </div>
                    {productionByService.discountsArs > 0 && (
                      <div className="v2-history-row">
                        <span>Descuentos</span>
                        <strong>-{money(productionByService.discountsArs)}</strong>
                      </div>
                    )}
                    {productionByService.extrasArs > 0 && (
                      <div className="v2-history-row">
                        <span>Extras / propinas</span>
                        <strong>+{money(productionByService.extrasArs)}</strong>
                      </div>
                    )}
                    <div className="v2-history-row v2-insights-ticket-total">
                      <span>Total producido</span>
                      <strong>{money(productionByService.producedTotalArs)}</strong>
                    </div>
                    {pendingConfirmedDeposits.count > 0 && (
                      <div className="v2-history-row v2-insights-ticket-dashed">
                        <span>
                          Señas sin cerrar ({formatCountEs(pendingConfirmedDeposits.count, "turno", "turnos")})
                        </span>
                        <strong>{money(pendingConfirmedDeposits.amountArs)}</strong>
                      </div>
                    )}
                  </div>
                </>
              )}
              {!productionByService.items.length && pendingConfirmedDeposits.count > 0 && (
                <div className="v2-insights-ticket-footer">
                  <div className="v2-history-row">
                    <span>
                      Señas sin cerrar ({formatCountEs(pendingConfirmedDeposits.count, "turno", "turnos")})
                    </span>
                    <strong>{money(pendingConfirmedDeposits.amountArs)}</strong>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {!byService.items.length && (
                <Empty>Sin servicios cobrados en este período. Probá cambiar el rango de fechas o revisá Pagos.</Empty>
              )}
              {byService.items.map((s) => (
                <div className="v2-distribution" key={s.name}>
                  <div className="v2-distribution-head">
                    <div className="v2-distribution-label">
                      <span className="v2-distribution-name">{s.name}</span>
                      <span className="v2-distribution-meta">
                        {s.count} · {s.share}%
                      </span>
                    </div>
                    <strong className="v2-distribution-amount">
                      {money(s.collectedAmountArs)}
                    </strong>
                  </div>
                  <div className="v2-track">
                    <i
                      style={{
                        width: `${s.share}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
              {(completedAdjustments.discountsArs > 0 ||
                completedAdjustments.extrasArs > 0 ||
                pendingConfirmedDeposits.count > 0) && (
                <div className="v2-insights-ticket-footer">
                  {completedAdjustments.discountsArs > 0 && (
                    <div className="v2-history-row">
                      <span>Descuentos en completados</span>
                      <strong>-{money(completedAdjustments.discountsArs)}</strong>
                    </div>
                  )}
                  {completedAdjustments.extrasArs > 0 && (
                    <div className="v2-history-row">
                      <span>Extras / propinas</span>
                      <strong>+{money(completedAdjustments.extrasArs)}</strong>
                    </div>
                  )}
                  {pendingConfirmedDeposits.count > 0 && (
                    <div
                      className={`v2-history-row${
                        completedAdjustments.discountsArs > 0 || completedAdjustments.extrasArs > 0
                          ? " v2-insights-ticket-dashed"
                          : ""
                      }`}
                    >
                      <span>
                        Señas sin cerrar ({formatCountEs(pendingConfirmedDeposits.count, "turno", "turnos")})
                      </span>
                      <strong>{money(pendingConfirmedDeposits.amountArs)}</strong>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <div className="v2-chart-grid">
        <section className="v2-panel">
          <h2>La agenda en contexto</h2>
          <p className="v2-muted">
            {appointments.length > 0
              ? `${formatCountEs(appointments.length, "turno", "turnos")} en el período`
              : "Sin turnos registrados en el período"}
          </p>
          <div className="v2-status-summary">
            {Object.entries(statusLabels).map(([code, label]) => (
              <div key={code}>
                <span>{label}</span>
                <strong>{appointments.filter((a) => a.statusCode === code).length}</strong>
              </div>
            ))}
          </div>
        </section>
        <section className="v2-panel">
          <h2>Cómo cobrás</h2>
          <p className="v2-muted">Ingresos por medio de pago en el período</p>
          {byMethod.map((m) => (
            <div className="v2-history-row" key={m.name}>
              <div>
                <span>{m.name}</span>
                {m.subtitle && <small style={{ display: "block" }}>{m.subtitle}</small>}
              </div>
              <strong>{money(m.amount)}</strong>
            </div>
          ))}
        </section>
      </div>

      <section className="v2-insights" aria-label="Para tu próxima decisión">
        <div className="v2-section-title v2-insights-header">
          <h2>
            <Lightbulb size={18} aria-hidden="true" />
            Para tu próxima decisión
          </h2>
        </div>
        <div className="v2-insight-grid">
          {suggestions.map((item) => (
            <article key={item.id} className="v2-insight-item">
              <span className="v2-insight-category">{item.category}</span>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
