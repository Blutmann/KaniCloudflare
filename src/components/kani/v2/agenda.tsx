import { isStaffOperator } from "@/lib/kani-permissions";
import { formatPhoneDisplay, formatPhoneWithCountryAndWhatsApp, getWhatsAppDirectSendUrl } from "@/lib/kani-phone";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowLeft, ArrowRight, ArrowUpDown, CalendarDays, Check, ChevronDown, Clock3, Copy, Info, Loader2, Mail, Pencil, Plus, Search, X } from "lucide-react";
import { useAdminStaff } from "@/lib/kani-admin-context";
import {
  businessDateToday,
  addCalendarDays,
  V2AgendaPeriodPreset,
  v2AgendaPeriodOrder,
  isAppointmentTemporallyFinished,
  formatV2AgendaPeriodLabel,
  dateRangeForV2AgendaPeriod,
  sortV2AgendaAppointments,
  formatAdminFilterDateOrRange,
  formatAdminFilterSingleDate,
  isAdminFilterDateRange,
} from "@/lib/kani-mobile-appointments";
import { businessTimeNow } from "@/lib/kani-payments";
import { money, dateLabel, formatAdminV2Date, formatAdminV2Range, formatServiceName, parseDate } from "@/lib/kani-model";
import { paymentSummary, scopeV2 } from "@/lib/kani-v2";
import {
  appointmentErrorMessage,
  formatIncompleteCheckoutDetails,
  isIncompleteCheckoutAppointment,
  rescheduleRealAppointment,
  updateRealAppointmentStatus,
  type RealAppointment,
  type NotificationChannelDispatch,
} from "@/lib/kani-appointments";
import { readAvailabilityStartsForRange } from "@/lib/kani-availability";
import { isAvailabilityConflictError } from "@/lib/kani-booking-slots";
import { notifyActivityChanged } from "@/lib/kani-admin-activity";
import { checkRescheduleEligibility, filterRescheduleAvailableTimes } from "@/lib/kani-reschedule";
import {
  retryNotificationChannelServerFn,
  sendAppointmentNoShowNoticeServerFn,
} from "@/lib/kani-notifications.functions";
import { modifyRecurringAppointmentSeries } from "@/lib/kani-recurrences-memberships";
import { sendRecurringSeriesCancelledNotificationsServerFn } from "@/lib/kani-recurring-notifications";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useV2 } from "./data";
import {
  AdminV2FiltersPanel,
  AdminV2FilterField,
  AdminV2SectionToolbar,
  BarberFilter,
  Empty,
  Metric,
  Status,
  statusLabels,
} from "./shared";
import { ManualAppointmentDialog } from "./manual-appointment-dialog";
import { AdminFilterCell, AdminFilterDateTrigger, AdminFilterPanel } from "./admin-filter-panel";

function formatAppointmentDurationLabel(
  startTime?: string | null,
  endTime?: string | null,
): string | null {
  if (!startTime || !endTime) return null;
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(sm) || !Number.isFinite(eh) || !Number.isFinite(em)) {
    return null;
  }
  let diff = eh * 60 + em - (sh * 60 + sm);
  if (diff <= 0) diff += 24 * 60;
  if (diff <= 0 || diff > 720) return null;
  return `${diff} min`;
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const SHORT_WEEKDAYS_ES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;
const SHORT_MONTHS_ES = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
] as const;
const LONG_MONTHS_ES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

function formatRescheduleShortDate(isoDate: string): string {
  const parsed = parseDate(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  const weekday = SHORT_WEEKDAYS_ES[parsed.getDay()] ?? "";
  const day = parsed.getDate();
  const month = SHORT_MONTHS_ES[parsed.getMonth()] ?? "";
  return `${weekday} ${day} de ${month}`;
}

function formatRescheduleLongDate(isoDate: string): string {
  const parsed = parseDate(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  const day = parsed.getDate();
  const month = LONG_MONTHS_ES[parsed.getMonth()] ?? "";
  const year = parsed.getFullYear();
  return `${day} de ${month} de ${year}`;
}

export function V2Home({
  basePath = "/panel-administracion",
}: { basePath?: "/panel-administracion" | "/panel-administracion-old" | "/admin-liquid" } = {}) {
  const isOld = basePath === "/panel-administracion-old";
  const turnosTo = isOld ? "/panel-administracion-old/turnos" : "/panel-administracion/turnos";
  const horariosTo = isOld ? "/panel-administracion-old/horarios" : "/panel-administracion/horarios";
  const pagosTo = isOld ? "/panel-administracion-old/pagos" : "/panel-administracion/pagos";
  const data = useV2();
  const staff = useAdminStaff();
  const today = businessDateToday();
  const now = businessTimeNow();
  const canViewIncomplete = staff.profile.role === "ADMIN";
  const scopedAppointments = scopeV2(data.appointments, staff.profile.role, staff.profile.barber_id);
  const appointments = canViewIncomplete
    ? scopedAppointments
    : scopedAppointments.filter((a) => !isIncompleteCheckoutAppointment(a));
  const daily = appointments.filter((a) => a.date === today);
  const next = appointments.find(
    (a) =>
      (a.date > today || (a.date === today && a.time >= now)) &&
      ["CONFIRMED", "PENDING"].includes(a.statusCode),
  );
  const payments = scopeV2(data.payments, staff.profile.role, staff.profile.barber_id).filter(
    (p) => p.paymentDate === today,
  );
  const nextSpace = data.starts
    .filter(
      (start) =>
        (isStaffOperator(staff.profile.role) || start.barber_id === staff.profile.barber_id) &&
        start.compatible_services.length > 0 &&
        (start.slot_date > today ||
          (start.slot_date === today && start.start_time.slice(0, 5) > now)),
    )
    .sort((a, b) =>
      `${a.slot_date}${a.start_time}`.localeCompare(`${b.slot_date}${b.start_time}`),
    )[0];
  return (
    <main className="v2-page">
      <section className="v2-hero-grid">
        <article className="v2-next">
          <span className="v2-eyebrow">PRÓXIMO TURNO</span>
          {next ? (
            <>
              <strong>{next.time}</strong>
              <h2>{next.name}</h2>
              <p>
                {formatServiceName(next.serviceName)} · {next.barber}
              </p>
              <p className={next.date === today ? "v2-current-day" : undefined}>
                {dateLabel(next.date)}
              </p>
              <Status code={next.statusCode} />
            </>
          ) : (
            <>
              <strong>Agenda libre</strong>
              <p>No hay próximos turnos pendientes o confirmados.</p>
            </>
          )}
          <Link className="v2-primary" to={turnosTo}>
            Ver agenda <ArrowRight size={17} />
          </Link>
        </article>
        <article className="v2-panel v2-space-summary">
          <span className="v2-eyebrow">PRÓXIMO ESPACIO</span>
          <strong>{nextSpace ? nextSpace.start_time.slice(0, 5) : "Sin espacios"}</strong>
          <p className={nextSpace?.slot_date === today ? "v2-current-day" : undefined}>
            {nextSpace ? dateLabel(nextSpace.slot_date) : "En los próximos 7 días"}
          </p>
          {nextSpace && <p>{staff.barbers.find((b) => b.id === nextSpace.barber_id)?.name}</p>}
          <Link className="v2-secondary" to={horariosTo}>
            Ver horarios
          </Link>
        </article>
        <div className="v2-today">
          <h2>Hoy, de un vistazo</h2>
          <div className="v2-metrics">
            <Metric
              label="Turnos"
              value={daily.filter((a) => !isIncompleteCheckoutAppointment(a)).length}
            />
            <Metric
              label="Realizados"
              value={daily.filter((a) => a.statusCode === "COMPLETED").length}
            />
            <Metric
              label="Pendientes"
              value={daily.filter((a) => a.statusCode === "PENDING").length}
            />
            <Metric
              label="Cobrado"
              value={money(paymentSummary(payments).collected)}
            />
          </div>
          <Link className="v2-text-link" to={pagosTo}>
            Registrar un cobro <ArrowRight size={16} />
          </Link>
        </div>
      </section>
      <section className="v2-panel">
        <div className="v2-section-title">
          <h2>El equipo hoy</h2>
          <Link to={horariosTo}>
            Organizar horarios <ArrowRight size={16} />
          </Link>
        </div>
        <div className="v2-team">
          {staff.barbers
            .filter((b) => isStaffOperator(staff.profile.role) || b.id === staff.profile.barber_id)
            .map((b) => (
              <article key={b.id}>
                <span className="v2-avatar">{b.name[0]}</span>
                <div>
                  <h3>{b.name}</h3>
                  <p>
                    {
                      daily.filter((a) => a.barberId === b.id && a.statusCode !== "CANCELLED")
                        .length
                    }{" "}
                    turnos ·{" "}
                    {daily.filter((a) => a.barberId === b.id && a.statusCode === "PENDING").length}{" "}
                    pendientes
                  </p>
                </div>
                <CalendarDays size={20} />
              </article>
            ))}
        </div>
      </section>
      <div className="v2-callout v2-space-detail">
        <Clock3 size={22} />
        <div>
          <h2>
            {nextSpace
              ? `Próximo espacio · ${nextSpace.start_time.slice(0, 5)}`
              : "Prepará el próximo espacio"}
          </h2>
          <p>
            {nextSpace
              ? `${dateLabel(nextSpace.slot_date)} · ${staff.barbers.find((b) => b.id === nextSpace.barber_id)?.name ?? "Tu agenda"}. Consultá Horarios para ver los servicios compatibles.`
              : "No encontramos próximos espacios habilitados en los siguientes 7 días. Revisá la jornada en Horarios."}
          </p>
        </div>
        <Link to={horariosTo}>Ver disponibilidad</Link>
      </div>
    </main>
  );
}

export type AgendaPeriodPreset = V2AgendaPeriodPreset;
export type AgendaPeriodFilter = V2AgendaPeriodPreset;

const V2_TURNO_PERIOD_STORAGE_KEY = "kani_admin_turnos_period_v1";

function readInitialV2Period(): V2AgendaPeriodPreset {
  if (typeof window === "undefined") return "TODAY";
  try {
    const saved = window.localStorage?.getItem(V2_TURNO_PERIOD_STORAGE_KEY);
    if (
      saved &&
      (v2AgendaPeriodOrder as string[]).includes(saved) &&
      saved !== "DATE" &&
      saved !== "CUSTOM"
    ) {
      return saved as V2AgendaPeriodPreset;
    }
  } catch {
    // ignore storage errors
  }
  return "TODAY";
}

const QUICKBAR_MONTHS_ES = [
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
] as const;

function parseIsoParts(iso: string): { year: number; monthIdx: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split("-").map((n) => parseInt(n, 10));
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d) || m < 1 || m > 12) return null;
  return { year: y, monthIdx: m - 1, day: d };
}

function formatCompactQuickbarDate(iso: string, today: string): string {
  const parts = parseIsoParts(iso);
  const todayParts = parseIsoParts(today);
  if (!parts) return "Fecha";
  const dd = String(parts.day).padStart(2, "0");
  const mon = QUICKBAR_MONTHS_ES[parts.monthIdx] ?? "";
  if (todayParts && parts.year !== todayParts.year) {
    return `${dd} ${mon} ${String(parts.year).slice(-2)}`;
  }
  return `${dd} ${mon}`;
}

function formatCompactQuickbarRange(start: string, end: string, today: string): string {
  const s = parseIsoParts(start);
  const e = parseIsoParts(end);
  if (!s || !e) return "Rango";
  if (start === end) return formatCompactQuickbarDate(start, today);
  const sd = String(s.day).padStart(2, "0");
  const ed = String(e.day).padStart(2, "0");
  const sm = QUICKBAR_MONTHS_ES[s.monthIdx] ?? "";
  const em = QUICKBAR_MONTHS_ES[e.monthIdx] ?? "";
  if (s.year === e.year && s.monthIdx === e.monthIdx) {
    return `${sd}-${ed} ${sm}`;
  }
  if (s.year !== e.year) {
    const sy = String(s.year).slice(-2);
    const ey = String(e.year).slice(-2);
    return `${sd} ${sm} ${sy} - ${ed} ${em} ${ey}`;
  }
  return `${sd} ${sm} - ${ed} ${em}`;
}

export function formatNumericQuickbarRange(start: string, end: string): string | null {
  const s = parseIsoParts(start);
  const e = parseIsoParts(end);
  if (!s || !e || start === end) return null;
  if (s.year === e.year && s.monthIdx === e.monthIdx) return null;
  const sd = String(s.day).padStart(2, "0");
  const sm = String(s.monthIdx + 1).padStart(2, "0");
  const ed = String(e.day).padStart(2, "0");
  const em = String(e.monthIdx + 1).padStart(2, "0");
  return `${sd}/${sm} - ${ed}/${em}`;
}

const QUICKBAR_PERIOD_CYCLE: readonly V2AgendaPeriodPreset[] = [
  "TODAY",
  "TOMORROW",
  "THIS_WEEK",
  "NEXT_10_DAYS",
] as const;

export function nextQuickbarPeriod(current: V2AgendaPeriodPreset): V2AgendaPeriodPreset {
  const idx = QUICKBAR_PERIOD_CYCLE.indexOf(current);
  if (idx === -1) return "TODAY";
  return QUICKBAR_PERIOD_CYCLE[(idx + 1) % QUICKBAR_PERIOD_CYCLE.length] ?? "TODAY";
}

export function quickbarPeriodLabel(
  current: V2AgendaPeriodPreset,
  today: string,
  specificDate?: string,
  customStart?: string,
  customEnd?: string,
): string {
  const todayParts = parseIsoParts(today);
  switch (current) {
    case "TODAY":
      return "Hoy";
    case "TOMORROW":
      return "Mañana";
    case "THIS_WEEK":
      return "Semana";
    case "NEXT_10_DAYS":
      return "10 días";
    case "NEXT_5_DAYS":
      return "5 días";
    case "THIS_MONTH": {
      if (!todayParts) return formatV2AgendaPeriodLabel(current, today);
      return `${QUICKBAR_MONTHS_ES[todayParts.monthIdx]} ${String(todayParts.year).slice(-2)}`;
    }
    case "PREVIOUS_MONTH": {
      if (!todayParts) return formatV2AgendaPeriodLabel(current, today);
      const prev = new Date(Date.UTC(todayParts.year, todayParts.monthIdx - 1, 1));
      const mon = QUICKBAR_MONTHS_ES[prev.getUTCMonth()] ?? "";
      return `${mon} ${String(prev.getUTCFullYear()).slice(-2)}`;
    }
    case "DATE":
      return specificDate ? formatCompactQuickbarDate(specificDate, today) : "Fecha";
    case "CUSTOM":
      return customStart && customEnd
        ? formatCompactQuickbarRange(customStart, customEnd, today)
        : "Rango";
    default:
      return formatV2AgendaPeriodLabel(current, today);
  }
}

function quickbarPeriodTone(current: V2AgendaPeriodPreset): string {
  return QUICKBAR_PERIOD_CYCLE.includes(current) ? "is-cycle" : "is-custom";
}

const QUICKBAR_STATUS_CYCLE_OPERATOR = [
  "ALL",
  "CONFIRMED",
  "CANCELLED",
  "COMPLETED",
  "NO_SHOW",
  "INCOMPLETE",
] as const;

const QUICKBAR_STATUS_CYCLE_BARBER = [
  "ALL",
  "CONFIRMED",
  "CANCELLED",
  "COMPLETED",
  "NO_SHOW",
] as const;

export function nextQuickbarStatus(current: string, includeIncomplete = false): string {
  const cycle: readonly string[] = includeIncomplete
    ? QUICKBAR_STATUS_CYCLE_OPERATOR
    : QUICKBAR_STATUS_CYCLE_BARBER;
  const idx = cycle.indexOf(current);
  if (idx === -1) return "ALL";
  return cycle[(idx + 1) % cycle.length] ?? "ALL";
}

export function quickbarStatusLabel(current: string): string {
  switch (current) {
    case "CONFIRMED":
      return "Confirmados";
    case "CANCELLED":
      return "Cancelados";
    case "ALL":
      return "Todos";
    case "COMPLETED":
      return "Completados";
    case "NO_SHOW":
      return "Ausentes";
    case "INCOMPLETE":
      return "Incompletos";
    default:
      return "Todos";
  }
}

function quickbarStatusTone(current: string): string {
  switch (current) {
    case "ALL":
      return "is-all";
    case "CONFIRMED":
      return "is-confirmed";
    case "CANCELLED":
      return "is-cancelled";
    case "COMPLETED":
      return "is-completed";
    case "NO_SHOW":
      return "is-no-show";
    case "INCOMPLETE":
      return "is-incomplete";
    default:
      return "is-all";
  }
}

export function nextQuickbarBarberId(
  currentBarberId: string,
  barbers: Array<{ id: string; name: string }>,
): string {
  const cycle = ["ALL", ...barbers.map((b) => b.id)];
  const idx = cycle.indexOf(currentBarberId);
  if (idx === -1) return "ALL";
  return cycle[(idx + 1) % cycle.length] ?? "ALL";
}

const FULL_MONTHS_ES = [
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
] as const;

export type TurnosPeriodMonthOption = {
  key: string;
  year: number;
  month: number;
  label: string;
  shortLabel: string;
  start: string;
  end: string;
};

export type TurnosPeriodYearOption = {
  year: number;
  label: string;
  shortLabel: string;
  start: string;
  end: string;
};

const TURNOS_LAUNCH_YEAR = 2026;
const TURNOS_LAUNCH_MONTH = 11; // Noviembre 2026 (lanzamiento 30/11/2026)

export function formatShortDateWithYear(iso: string): string {
  const parts = parseIsoParts(iso);
  if (!parts) return "";
  const dd = String(parts.day).padStart(2, "0");
  const mon = QUICKBAR_MONTHS_ES[parts.monthIdx] ?? "";
  return `${dd} ${mon} ${parts.year}`;
}

export function getTurnosAvailableMonths(today: string): TurnosPeriodMonthOption[] {
  const todayParts = parseIsoParts(today);
  const currentYear = todayParts ? todayParts.year : TURNOS_LAUNCH_YEAR;
  const currentMonth = todayParts ? todayParts.monthIdx + 1 : TURNOS_LAUNCH_MONTH;

  // Mes actual + 1 mes futuro (como mínimo Diciembre 2026)
  const endDateUtc = new Date(Date.UTC(currentYear, currentMonth, 1));
  const endYear = Math.max(TURNOS_LAUNCH_YEAR, endDateUtc.getUTCFullYear());
  const endMonth =
    endYear === TURNOS_LAUNCH_YEAR
      ? Math.max(TURNOS_LAUNCH_MONTH + 1, endDateUtc.getUTCMonth() + 1)
      : endDateUtc.getUTCMonth() + 1;

  const months: TurnosPeriodMonthOption[] = [];
  let y = TURNOS_LAUNCH_YEAR;
  let m = TURNOS_LAUNCH_MONTH;

  while (y < endYear || (y === endYear && m <= endMonth)) {
    const mm = String(m).padStart(2, "0");
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const ddEnd = String(lastDay).padStart(2, "0");
    months.push({
      key: `${y}-${mm}`,
      year: y,
      month: m,
      label: `${FULL_MONTHS_ES[m - 1]} ${y}`,
      shortLabel: `${QUICKBAR_MONTHS_ES[m - 1]} ${String(y).slice(-2)}`,
      start: `${y}-${mm}-01`,
      end: `${y}-${mm}-${ddEnd}`,
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

export function getTurnosAvailableYears(today: string): TurnosPeriodYearOption[] {
  const todayParts = parseIsoParts(today);
  const endYear = Math.max(TURNOS_LAUNCH_YEAR, todayParts ? todayParts.year : TURNOS_LAUNCH_YEAR);
  const years: TurnosPeriodYearOption[] = [];
  for (let y = TURNOS_LAUNCH_YEAR; y <= endYear; y += 1) {
    years.push({
      year: y,
      label: `Año ${y}`,
      shortLabel: String(y),
      start: `${y}-01-01`,
      end: `${y}-12-31`,
    });
  }
  return years;
}

import { formatQuickbarBarberCode } from "@/lib/kani-quickbar-format";
export { formatQuickbarBarberCode };

export function V2Appointments({
  paymentsTo = "/panel-administracion/pagos",
}: {
  paymentsTo?:
    | "/panel-administracion/pagos"
    | "/panel-administracion-old/pagos"
    | "/panel-v2/negocio/pagos"
    | "/admin-liquid/pagos"
    | "/admin-v2-liquid/negocio/pagos";
} = {}) {
  const data = useV2();
  const staff = useAdminStaff();
  const today = businessDateToday();
  const initialQuery = (() => {
    if (typeof window === "undefined") return { appointmentId: null as string | null, date: null as string | null };
    try {
      const sp = new URLSearchParams(window.location.search);
      const qDate = sp.get("date");
      const qAppt = sp.get("appointmentId");
      return {
        appointmentId: qAppt && qAppt.trim() ? qAppt.trim() : null,
        date: qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : null,
      };
    } catch {
      return { appointmentId: null, date: null };
    }
  })();
  const [date, setDate] = useState(() => initialQuery.date || today);
  const [status, setStatus] = useState("ALL");
  const [period, setPeriod] = useState<V2AgendaPeriodPreset>(() =>
    initialQuery.date ? "DATE" : readInitialV2Period(),
  );
  const [customEndDate, setCustomEndDate] = useState(() => addCalendarDays(today, 9));
  const [customPeriodLabel, setCustomPeriodLabel] = useState<string | null>(null);
  const [dateModalOpen, setDateModalOpen] = useState(false);
  const [dateModalTab, setDateModalTab] = useState<"DATE" | "RANGE" | "PERIOD">("DATE");
  const [draftSingleDate, setDraftSingleDate] = useState(() => initialQuery.date || today);
  const [draftRangeStart, setDraftRangeStart] = useState(() => initialQuery.date || today);
  const [draftRangeEnd, setDraftRangeEnd] = useState(() => addCalendarDays(today, 9));
  const [draftPeriodSelection, setDraftPeriodSelection] = useState<{
    start: string;
    end: string;
    shortLabel: string;
  } | null>(null);
  const [highlightedAppointmentId, setHighlightedAppointmentId] = useState<string | null>(
    () => initialQuery.appointmentId,
  );
  const [highlightNonce, setHighlightNonce] = useState(0);
  const [quickSearch, setQuickSearch] = useState("");
  const lastScrolledHighlightNonceRef = useRef(-1);
  const [action, setAction] = useState<{
    appointment: RealAppointment;
    mode: "CANCEL" | "CLOSE_PAST";
    step?: "MENU" | "RESCHEDULE";
  } | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>(() => today);
  const [rescheduleTime, setRescheduleTime] = useState<string>("");
  const [rescheduleSlots, setRescheduleSlots] = useState<string[]>([]);
  const [rescheduleSlotsLoading, setRescheduleSlotsLoading] = useState(false);
  const [rescheduleFeedback, setRescheduleFeedback] = useState<{
    kind: "slot_conflict" | "error";
    message: string;
  } | null>(null);
  const rescheduleFetchEpochRef = useRef(0);
  const [manualDialog, setManualDialog] = useState<{
    open: boolean;
    mode: "CREATE" | "EDIT";
    appointment?: RealAppointment | null;
  }>({ open: false, mode: "CREATE", appointment: null });
  const [busy, setBusy] = useState(false);
  const [sendNoShowWhatsApp, setSendNoShowWhatsApp] = useState(false);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error">("success");
  const [toastState, setToastState] = useState<{
    text: string;
    variant: "success" | "error";
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (text: string, variant: "success" | "error" = "success") => {
    setToastState({ text, variant });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastState(null);
      toastTimerRef.current = null;
    }, 3500);
  };
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);
  const [isMobileCard, setIsMobileCard] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobileCard(mql.matches);
    update();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    mql.addListener?.(update);
    return () => mql.removeListener?.(update);
  }, []);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => {
      if (mql.matches) setDateModalOpen(false);
    };
    closeOnDesktop();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", closeOnDesktop);
      return () => mql.removeEventListener("change", closeOnDesktop);
    }
    mql.addListener?.(closeOnDesktop);
    return () => mql.removeListener?.(closeOnDesktop);
  }, []);
  const [channelModal, setChannelModal] = useState<{
    appointment: RealAppointment;
    channel: "WhatsApp" | "Email";
  } | null>(null);
  const [copiedContact, setCopiedContact] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);
  const handleCopyContact = async (value: string) => {
    if (!value) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedContact(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedContact(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      setCopiedContact(false);
    }
  };
  const [whatsAppModal, setWhatsAppModal] = useState<{
    appointment: RealAppointment;
    mode: "NO_PHONE" | "INVALID_PHONE";
  } | null>(null);
  const [selectedNotifDetail, setSelectedNotifDetail] = useState<{
    appointment: RealAppointment;
    channel: "WhatsApp" | "Email";
    dispatch?: NotificationChannelDispatch;
  } | null>(null);
  const [retryingNotif, setRetryingNotif] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [pendingRecipientResend, setPendingRecipientResend] = useState<{
    role: "CLIENT" | "BARBER";
    name: string;
    phone: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const applyFocus = (targetId: string | null, targetDate?: string | null) => {
      if (!targetId) return;
      if (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        setDate(targetDate);
        setPeriod("DATE");
        setCustomPeriodLabel(null);
      }
      setStatus("ALL");
      if (isStaffOperator(staff.profile.role) && data.barberId !== "ALL") {
        const targetApt = data.appointments.find((item) => item.id === targetId);
        if (!targetApt || targetApt.barberId !== data.barberId) {
          data.setBarberId("ALL");
        }
      }
      setHighlightedAppointmentId(targetId);
      setHighlightNonce((n) => n + 1);
    };

    const handleFocusEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ appointmentId?: string | null; date?: string | null }>).detail;
      if (!detail?.appointmentId) return;
      applyFocus(detail.appointmentId, detail.date ?? null);
    };

    const handlePopState = () => {
      try {
        const sp = new URLSearchParams(window.location.search);
        const qAppt = sp.get("appointmentId")?.trim() || null;
        const qDate = sp.get("date");
        if (qAppt) {
          applyFocus(qAppt, qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : null);
        }
      } catch {
        // ignore URL parse errors
      }
    };

    window.addEventListener("kani:focus-appointment", handleFocusEvent);
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("kani:focus-appointment", handleFocusEvent);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [staff.profile.role, data.barberId, data.appointments, data.setBarberId]);

  useEffect(() => {
    if (!highlightedAppointmentId || typeof document === "undefined") return;
    if (lastScrolledHighlightNonceRef.current === highlightNonce) return;
    const timer = window.setTimeout(() => {
      if (lastScrolledHighlightNonceRef.current === highlightNonce) return;
      const el = document.querySelector(`[data-appointment-id="${highlightedAppointmentId}"]`) as HTMLElement | null;
      if (el) {
        lastScrolledHighlightNonceRef.current = highlightNonce;
        el.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [highlightedAppointmentId, highlightNonce, data.appointments.length, period, date, status, data.barberId]);

  const isInvalidRange = period === "CUSTOM" && date > customEndDate;
  const { start: startDate, end: endDate } = dateRangeForV2AgendaPeriod(
    period,
    today,
    date,
    date,
    customEndDate,
  );

  const headerLabel = isInvalidRange
    ? "Rango no válido"
    : startDate === endDate
      ? formatAdminV2Date(startDate)
      : formatAdminV2Range(startDate, endDate);

  const isMultiDay = !isInvalidRange && startDate !== endDate;

  const canViewIncomplete = isStaffOperator(staff.profile.role);
  const filteredRows = isInvalidRange
    ? []
    : scopeV2(
        data.appointments,
        staff.profile.role,
        staff.profile.barber_id,
        data.barberId,
      ).filter((a) => {
        if (a.date < startDate || a.date > endDate) return false;
        const incomplete = isIncompleteCheckoutAppointment(a);
        if (!canViewIncomplete && incomplete) return false;
        if (status === "ALL") return true;
        if (status === "INCOMPLETE") return canViewIncomplete && incomplete;
        if (status === "CANCELLED") return a.statusCode === "CANCELLED" && !incomplete;
        return a.statusCode === status;
      });

  const rows = sortV2AgendaAppointments(filteredRows, period);
  const availableMonths = getTurnosAvailableMonths(today);
  const availableYears = getTurnosAvailableYears(today);

  const quickSearchTrimmed = quickSearch.trim();
  const quickSearchResults = useMemo(() => {
    const q = quickSearchTrimmed.toLowerCase();
    if (q.length < 2) return [];
    const digits = q.replace(/\D/g, "");
    const numQuery = q.replace(/#/g, "");
    const scoped = scopeV2(
      data.appointments,
      staff.profile.role,
      staff.profile.barber_id,
    );
    return scoped
      .filter((apt) => {
        if (!canViewIncomplete && isIncompleteCheckoutAppointment(apt)) return false;
        const nameMatch = (apt.name || "").toLowerCase().includes(q);
        const phoneMatch =
          digits.length >= 2 && (apt.phone || "").replace(/\D/g, "").includes(digits);
        const numMatch =
          numQuery.length > 0 && String(apt.requestNumber || "").includes(numQuery);
        return nameMatch || phoneMatch || numMatch;
      })
      .sort((a, b) => {
        const aFuture = a.date >= today;
        const bFuture = b.date >= today;
        if (aFuture !== bFuture) return aFuture ? -1 : 1;
        const dateCmp = aFuture
          ? a.date.localeCompare(b.date)
          : b.date.localeCompare(a.date);
        if (dateCmp !== 0) return dateCmp;
        return (a.time || "").localeCompare(b.time || "");
      })
      .slice(0, 8);
  }, [quickSearchTrimmed, data.appointments, staff.profile.role, staff.profile.barber_id, canViewIncomplete, today]);

  function handleSelectQuickSearchAppointment(item: RealAppointment) {
    setPeriod("DATE");
    setDate(item.date);
    setCustomPeriodLabel(null);
    setStatus("ALL");
    if (isStaffOperator(staff.profile.role) && data.barberId !== "ALL" && item.barberId !== data.barberId) {
      data.setBarberId("ALL");
    }
    setHighlightedAppointmentId(item.id);
    setHighlightNonce((n) => n + 1);
    setQuickSearch("");
  }

  function clearHighlight() {
    setHighlightedAppointmentId(null);
  }

  function handlePeriodChange(next: V2AgendaPeriodPreset) {
    clearHighlight();
    setPeriod(next);
    setCustomPeriodLabel(null);
    if (next === "TODAY") {
      setDate(today);
    } else if (next === "TOMORROW") {
      setDate(addCalendarDays(today, 1));
    }
    if (typeof window !== "undefined") {
      try {
        if (next !== "DATE" && next !== "CUSTOM") {
          window.localStorage?.setItem(V2_TURNO_PERIOD_STORAGE_KEY, next);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  function handleDateChange(nextDate: string) {
    clearHighlight();
    setCustomPeriodLabel(null);
    const chosen = nextDate || today;
    setDate(chosen);
    if (period !== "CUSTOM") {
      setPeriod("DATE");
    }
  }

  function openDateModal() {
    setDraftSingleDate(date || today);
    setDraftRangeStart(period === "CUSTOM" ? date : startDate);
    setDraftRangeEnd(period === "CUSTOM" ? customEndDate : endDate);
    const matchingPeriod =
      availableMonths.find((m) => m.start === startDate && m.end === endDate) ??
      availableYears.find((y) => y.start === startDate && y.end === endDate) ??
      null;
    setDraftPeriodSelection(
      matchingPeriod
        ? {
            start: matchingPeriod.start,
            end: matchingPeriod.end,
            shortLabel: matchingPeriod.shortLabel,
          }
        : null,
    );
    if (
      customPeriodLabel ||
      period === "THIS_MONTH" ||
      period === "PREVIOUS_MONTH" ||
      period === "THIS_YEAR"
    ) {
      setDateModalTab("PERIOD");
    } else if (period === "CUSTOM") {
      setDateModalTab("RANGE");
    } else {
      setDateModalTab("DATE");
    }
    setDateModalOpen(true);
  }

  function handleApplySingleDate() {
    if (!draftSingleDate) return;
    clearHighlight();
    setDate(draftSingleDate);
    setPeriod("DATE");
    setCustomPeriodLabel(null);
    setDateModalOpen(false);
  }

  function handleApplyDynamicPeriod() {
    if (!draftPeriodSelection) return;
    clearHighlight();
    setDate(draftPeriodSelection.start);
    setCustomEndDate(draftPeriodSelection.end);
    setPeriod("CUSTOM");
    setCustomPeriodLabel(draftPeriodSelection.shortLabel);
    setDateModalOpen(false);
  }

  const isDraftRangeInvalid = Boolean(
    draftRangeStart && draftRangeEnd && draftRangeEnd < draftRangeStart,
  );

  function handleApplyCustomRange() {
    if (!draftRangeStart || !draftRangeEnd || draftRangeEnd < draftRangeStart) return;
    clearHighlight();
    setDate(draftRangeStart);
    setCustomEndDate(draftRangeEnd);
    setPeriod("CUSTOM");
    setCustomPeriodLabel(null);
    setDateModalOpen(false);
  }

  function handleWhatsAppInvalid(a: RealAppointment) {
    if (!a.phone || !a.phone.trim()) {
      setWhatsAppModal({ appointment: a, mode: "NO_PHONE" });
      return;
    }
    setWhatsAppModal({ appointment: a, mode: "INVALID_PHONE" });
  }

  async function updateAppointmentActionStatus(targetStatus: "CANCELLED" | "NO_SHOW") {
    if (!action || busy) return;
    const appointmentId = action.appointment.id;
    const shouldSendNoShowWa = targetStatus === "NO_SHOW" && sendNoShowWhatsApp;
    setBusy(true);
    setMessage("");
    try {
      await updateRealAppointmentStatus(appointmentId, targetStatus);
      let msg =
        targetStatus === "NO_SHOW"
          ? "Turno marcado como ausente."
          : "Turno actualizado.";
      if (shouldSendNoShowWa) {
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          const token = session?.access_token;
          if (token) {
            const waRes = await sendAppointmentNoShowNoticeServerFn({
              data: { appointmentId, token },
            });
            if (waRes.whatsappSent && waRes.emailSent) {
              msg = "Turno marcado como ausente. Aviso enviado por WhatsApp y email.";
            } else if (waRes.whatsappSent) {
              msg = "Turno marcado como ausente. Aviso enviado por WhatsApp.";
            } else if (waRes.emailSent && waRes.templatePendingOrUnapproved) {
              msg = "Turno marcado como ausente. Aviso enviado por email (WhatsApp pendiente de aprobación).";
            } else if (waRes.emailSent) {
              msg = "Turno marcado como ausente. Aviso enviado por email.";
            } else if (waRes.templatePendingOrUnapproved) {
              msg = "Turno marcado como ausente. Plantilla de WhatsApp pendiente de aprobación en Meta/Pontiun.";
            } else {
              msg = "Turno marcado como ausente. No se pudo enviar el aviso.";
            }
          }
        } catch {
          msg = "Turno marcado como ausente. No se pudo enviar el aviso por WhatsApp.";
        }
      }
      setSendNoShowWhatsApp(false);
      setAction(null);
      await data.refresh({ silent: true });
      setMessageTone("success");
      setMessage(msg);
      showToast(msg, "success");
    } catch (e) {
      const errMsg = appointmentErrorMessage(e);
      setMessageTone("error");
      setMessage(errMsg);
      showToast(errMsg, "error");
    } finally {
      setBusy(false);
    }
  }

  const loadRescheduleSlots = useCallback(
    async (appointment: RealAppointment, targetDate: string) => {
      const epoch = ++rescheduleFetchEpochRef.current;
      setRescheduleSlotsLoading(true);
      try {
        const starts = await readAvailabilityStartsForRange(appointment.barberId, {
          start: targetDate,
          end: targetDate,
        });
        if (epoch !== rescheduleFetchEpochRef.current) return;
        const times = filterRescheduleAvailableTimes(starts, {
          barberId: appointment.barberId,
          targetDate,
          serviceName: appointment.customServiceName || appointment.serviceName || appointment.service,
          serviceDuration: appointment.serviceDuration ?? 45,
          currentBookingDate: appointment.date,
          currentStartTime: appointment.time,
        });
        setRescheduleSlots(times);
      } catch (err) {
        if (epoch !== rescheduleFetchEpochRef.current) return;
        setRescheduleSlots([]);
        setRescheduleFeedback({
          kind: "error",
          message: appointmentErrorMessage(err),
        });
      } finally {
        if (epoch === rescheduleFetchEpochRef.current) {
          setRescheduleSlotsLoading(false);
        }
      }
    },
    [],
  );

  function openRescheduleStep() {
    if (!action || busy) return;
    const appt = action.appointment;
    const defaultDate =
      appt.date && appt.date >= today && parseDate(appt.date).getDay() !== 0
        ? appt.date
        : parseDate(today).getDay() === 0
          ? addCalendarDays(today, 1)
          : today;
    setRescheduleDate(defaultDate);
    setRescheduleTime("");
    setRescheduleSlots([]);
    setRescheduleFeedback(null);
    setAction({ ...action, step: "RESCHEDULE" });
    void loadRescheduleSlots(appt, defaultDate);
  }

  function handleRescheduleDateChange(nextDate: string) {
    if (!action || !nextDate) return;
    const safeDate = nextDate < today ? today : nextDate;
    setRescheduleDate(safeDate);
    setRescheduleTime("");
    setRescheduleFeedback(null);
    void loadRescheduleSlots(action.appointment, safeDate);
  }

  async function confirmRescheduleAppointment() {
    if (!action || busy || !rescheduleDate || !rescheduleTime) return;
    const appt = action.appointment;
    setBusy(true);
    setRescheduleFeedback(null);
    setMessage("");
    try {
      const res = await rescheduleRealAppointment({
        appointmentId: appt.id,
        newBookingDate: rescheduleDate,
        newStartTime: rescheduleTime,
      });
      notifyActivityChanged();
      setAction(null);
      setRescheduleTime("");
      setRescheduleSlots([]);
      setRescheduleFeedback(null);
      await data.refresh({ silent: true });
      const shortDate = rescheduleDate.split("-").reverse().slice(0, 2).join("/");
      const baseMsg = `Turno reprogramado al ${shortDate} a las ${rescheduleTime} hs.`;
      const finalMsg =
        res.warnings?.length > 0 ? `${baseMsg} (${res.warnings[0]})` : baseMsg;
      setMessageTone("success");
      setMessage(finalMsg);
      showToast(baseMsg, "success");
    } catch (e) {
      const isConflict = isAvailabilityConflictError(e);
      if (isConflict) {
        setRescheduleTime("");
        setRescheduleFeedback({
          kind: "slot_conflict",
          message:
            "Ese horario ya no está disponible. Actualizamos los horarios libres para que elijas otro.",
        });
        void loadRescheduleSlots(appt, rescheduleDate);
      } else {
        setRescheduleFeedback({
          kind: "error",
          message: appointmentErrorMessage(e),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelRecurringSeries() {
    if (!action || busy || !staff?.profile) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await modifyRecurringAppointmentSeries(
        {
          appointmentId: action.appointment.id,
          scope: "ALL_FUTURE",
          action: "CANCEL",
        },
        { profile: staff.profile, barbers: staff.barbers },
      );

      let notifyWarnings: string[] = [];
      if (res.affectedAppointmentIds.length > 0) {
        try {
          let token: string | undefined;
          try {
            const { data: sessionData } = await supabase.auth.getSession();
            token = sessionData.session?.access_token;
          } catch {
            // fallback
          }
          const notifyRes = await sendRecurringSeriesCancelledNotificationsServerFn({
            data: {
              ruleId: res.ruleId,
              appointmentIds: res.affectedAppointmentIds,
              token,
            },
          });
          if (notifyRes?.warnings?.length) {
            notifyWarnings = notifyRes.warnings;
          }
        } catch (notifyErr) {
          console.warn(
            "[KANI recurring cancel notify] Error al despachar aviso de cancelación:",
            notifyErr,
          );
          notifyWarnings = ["No se pudo enviar alguna notificación automática"];
        }
      }

      setAction(null);
      await data.refresh({ silent: true });
      const baseMsg = `Serie fija finalizada (${res.affectedCount} ${
        res.affectedCount === 1 ? "turno cancelado" : "turnos cancelados"
      }).`;
      const msg =
        notifyWarnings.length > 0
          ? `${baseMsg} Aviso de notificación: ${notifyWarnings[0]}.`
          : baseMsg;
      setMessageTone("success");
      setMessage(msg);
      showToast(msg, "success");
    } catch (e) {
      const errMsg = appointmentErrorMessage(e);
      setMessageTone("error");
      setMessage(errMsg);
      showToast(errMsg, "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleResendNotificationModal(override?: {
    appointment: RealAppointment;
    channel: "WhatsApp" | "Email";
    recipientRole?: "CLIENT" | "BARBER";
  }) {
    const target = override ?? selectedNotifDetail;
    if (!target || retryingNotif) return;
    const apt = target.appointment;
    if (!apt) return;

    const channel = target.channel === "WhatsApp" ? "WHATSAPP" : "EMAIL";
    const recipientRole: "CLIENT" | "BARBER" = override?.recipientRole === "BARBER" ? "BARBER" : "CLIENT";
    setRetryingNotif(true);
    setRetryFeedback(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setRetryFeedback({
          type: "error",
          message: "AUTH_REQUIRED: Debe iniciar sesión como personal autorizado para reenviar notificaciones.",
        });
        return;
      }

      const res = await retryNotificationChannelServerFn({
        data: { appointmentId: apt.id, channel, recipientRole, forceResend: true, token },
      });

      const nextDispatch =
        res.dispatch ??
        ({
          id: "generated-id",
          appointmentId: apt.id,
          channel,
          recipientRole,
          provider: channel === "WHATSAPP" ? "PONTIUN" : "RESEND",
          attempts: 1,
          requestedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          status: (res.status as any) || "SENT",
          providerMessageId: res.providerMessageId || null,
          errorCode: null,
          errorDescription: null,
          updatedAt: new Date().toISOString(),
        } as any);

      const dispatchPatch =
        channel === "WHATSAPP"
          ? recipientRole === "BARBER"
            ? { whatsappBarber: nextDispatch }
            : { whatsapp: nextDispatch, whatsappClient: nextDispatch }
          : { email: nextDispatch };

      if (res.success) {
        const defaultOkMsg =
          channel === "EMAIL"
            ? `Correo aceptado por el proveedor Resend (ID: ${res.providerMessageId || "OK"}). En tránsito.`
            : recipientRole === "BARBER"
              ? `Notificación de WhatsApp al barbero enviada al proveedor Pontiun (ID: ${res.providerMessageId || "OK"}).`
              : `Notificación de WhatsApp enviada al proveedor Pontiun (ID: ${res.providerMessageId || "OK"}).`;
        setRetryFeedback({
          type: "success",
          message: res.message || defaultOkMsg,
        });
        setPendingRecipientResend(null);
        if (res.dispatch) {
          setSelectedNotifDetail((prev) => (prev ? { ...prev, dispatch: res.dispatch as any } : null));
        } else {
          setSelectedNotifDetail((prev) =>
            prev
              ? {
                  ...prev,
                  dispatch: {
                    ...(prev.dispatch || nextDispatch),
                    status: (res.status as any) || "SENT",
                    providerMessageId: res.providerMessageId || null,
                    errorCode: null,
                    errorDescription: null,
                    updatedAt: new Date().toISOString(),
                  } as any,
                }
              : null,
          );
        }
        setChannelModal((prev) =>
          prev && prev.appointment.id === apt.id
            ? {
                ...prev,
                appointment: {
                  ...prev.appointment,
                  dispatches: {
                    ...prev.appointment.dispatches,
                    ...dispatchPatch,
                  },
                },
              }
            : prev,
        );
        await data.refresh({ silent: true });
      } else {
        setRetryFeedback({
          type: "error",
          message: res.error || "No se pudo reenviar la notificación.",
        });
        setPendingRecipientResend(null);
        if (res.dispatch) {
          const errPatch =
            channel === "WHATSAPP"
              ? recipientRole === "BARBER"
                ? { whatsappBarber: res.dispatch as any }
                : { whatsapp: res.dispatch as any, whatsappClient: res.dispatch as any }
              : { email: res.dispatch as any };
          setSelectedNotifDetail((prev) => (prev ? { ...prev, dispatch: res.dispatch as any } : null));
          setChannelModal((prev) =>
            prev && prev.appointment.id === apt.id
              ? {
                  ...prev,
                  appointment: {
                    ...prev.appointment,
                    dispatches: {
                      ...prev.appointment.dispatches,
                      ...errPatch,
                    },
                  },
                }
              : prev,
          );
        }
        await data.refresh({ silent: true });
      }
    } catch (err) {
      setRetryFeedback({
        type: "error",
        message: `Error al reenviar: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setRetryingNotif(false);
    }
  }
  const periodQuickLabel =
    customPeriodLabel ?? quickbarPeriodLabel(period, today, date, date, customEndDate);
  const periodQuickShortRange =
    !customPeriodLabel && period === "CUSTOM" && date && customEndDate
      ? formatNumericQuickbarRange(date, customEndDate)
      : null;
  const isCustomDateActive = !QUICKBAR_PERIOD_CYCLE.includes(period);
  const showBarberToggle = isStaffOperator(staff.profile.role);
  const barberQuickInfo = formatQuickbarBarberCode(data.barberId, staff.barbers);

  return (
    <main className="v2-page v2-appointments-page">
      <AdminFilterPanel
        ariaLabel="Filtros de turnos"
        className={`v2-turnos-filter-panel${period === "CUSTOM" ? " is-custom-range" : ""}${showBarberToggle ? "" : " is-barber-only"}`}
        mobileExpanded={false}
        mobileQuickBarClassName={showBarberToggle ? undefined : "is-barber-only"}
        mobileQuickBar={
          <>
            <button
              type="button"
              className={`v2-quickbar-date-btn${isCustomDateActive ? " is-active" : ""}`}
              aria-label="Elegir fecha o rango"
              aria-expanded={dateModalOpen}
              aria-haspopup="dialog"
              title="Elegir fecha, mes o rango"
              onClick={openDateModal}
            >
              <CalendarDays size={16} aria-hidden="true" />
              {isCustomDateActive && <span className="v2-quickbar-date-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-period-toggle ${quickbarPeriodTone(period)}`}
              data-period-value={period}
              aria-label={`Período: ${periodQuickLabel}. Tocar para cambiar`}
              title={`Período: ${periodQuickLabel} (tocar para cambiar)`}
              onClick={() => handlePeriodChange(nextQuickbarPeriod(period))}
            >
              {periodQuickShortRange ? (
                <>
                  <span className="v2-quickbar-toggle-label v2-quickbar-range-long">
                    {periodQuickLabel}
                  </span>
                  <span
                    className="v2-quickbar-toggle-label v2-quickbar-range-short"
                    aria-hidden="true"
                  >
                    {periodQuickShortRange}
                  </span>
                </>
              ) : (
                <span className="v2-quickbar-toggle-label">{periodQuickLabel}</span>
              )}
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-status-toggle ${quickbarStatusTone(status)}`}
              data-status-value={status}
              aria-label={`Estado: ${quickbarStatusLabel(status)}. Tocar para cambiar`}
              title={`Estado: ${quickbarStatusLabel(status)} (tocar para cambiar)`}
              onClick={() => {
                clearHighlight();
                setStatus((prev) => nextQuickbarStatus(prev, canViewIncomplete));
              }}
            >
              <ArrowUpDown size={12} className="v2-quickbar-status-icon" aria-hidden="true" />
              <span className="v2-quickbar-status-label">{quickbarStatusLabel(status)}</span>
            </button>
            {showBarberToggle && (
              <button
                type="button"
                className={`v2-quickbar-barber-toggle${data.barberId !== "ALL" ? " is-filtered" : ""}`}
                data-barber-id={data.barberId}
                aria-label={`Filtrar por barbero: ${barberQuickInfo.fullName}`}
                title={barberQuickInfo.fullName}
                onClick={() => {
                  clearHighlight();
                  data.setBarberId(nextQuickbarBarberId(data.barberId, staff.barbers));
                }}
              >
                {barberQuickInfo.shortLabel}
              </button>
            )}
          </>
        }
        footer={
          period === "CUSTOM" && isInvalidRange ? (
            <div className="v2-custom-range-row">
              <p className="v2-range-warning" role="alert">
                La fecha &apos;Fecha hasta&apos; debe ser igual o posterior a &apos;Fecha&apos;.
              </p>
            </div>
          ) : null
        }
      >
        <AdminFilterCell label="Período" htmlFor="v2-appointments-period">
          <select
            id="v2-appointments-period"
            value={period}
            onChange={(e) => handlePeriodChange(e.target.value as V2AgendaPeriodPreset)}
          >
            {v2AgendaPeriodOrder.map((preset) => (
              <option key={preset} value={preset}>
                {formatV2AgendaPeriodLabel(preset, today)}
              </option>
            ))}
          </select>
        </AdminFilterCell>
        <AdminFilterCell
          label={
            period === "CUSTOM"
              ? "Fecha desde"
              : isAdminFilterDateRange(startDate, endDate)
                ? "Rango"
                : "Fecha"
          }
          htmlFor="v2-appointments-date"
        >
          <AdminFilterDateTrigger
            id="v2-appointments-date"
            value={date}
            isRange={period !== "CUSTOM" && isAdminFilterDateRange(startDate, endDate)}
            displayText={
              period === "CUSTOM"
                ? formatAdminFilterSingleDate(date)
                : formatAdminFilterDateOrRange(startDate, endDate)
            }
            onChange={handleDateChange}
          />
        </AdminFilterCell>
        {period === "CUSTOM" && (
          <AdminFilterCell label="Fecha hasta" htmlFor="v2-appointments-custom-end">
            <AdminFilterDateTrigger
              id="v2-appointments-custom-end"
              value={customEndDate}
              displayText={formatAdminFilterSingleDate(customEndDate)}
              onChange={(next) => {
                clearHighlight();
                setCustomPeriodLabel(null);
                setCustomEndDate(next);
              }}
            />
          </AdminFilterCell>
        )}
        {showBarberToggle && (
          <AdminFilterCell label="Barbero" htmlFor="v2-appointments-barber">
            <select
              id="v2-appointments-barber"
              value={data.barberId}
              onChange={(e) => {
                clearHighlight();
                data.setBarberId(e.target.value);
              }}
            >
              <option value="ALL">Todo Kani</option>
              {staff.barbers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </AdminFilterCell>
        )}
        <AdminFilterCell
          label="Estado"
          htmlFor="v2-appointments-status"
          className={period === "CUSTOM" ? "v2-turnos-status-full" : undefined}
        >
          <select
            id="v2-appointments-status"
            value={status}
            onChange={(e) => {
              clearHighlight();
              setStatus(e.target.value);
            }}
          >
            <option value="ALL">Todos</option>
            <option value="CONFIRMED">Confirmados</option>
            <option value="COMPLETED">Completados</option>
            <option value="NO_SHOW">Ausentes</option>
            <option value="CANCELLED">Cancelados</option>
            {canViewIncomplete && <option value="INCOMPLETE">Incompletos</option>}
          </select>
        </AdminFilterCell>
      </AdminFilterPanel>
      <Dialog open={dateModalOpen} onOpenChange={setDateModalOpen}>
        <DialogContent
          className="v2-dialog v2-turnos-date-dialog"
          transitionMode="container-transform"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogTitle>Elegir fecha o rango</DialogTitle>
          <DialogDescription className="sr-only">
            Seleccioná una fecha específica, un rango personalizado o un período de mes o año.
          </DialogDescription>

          <div className="v2-turnos-date-tabs" role="tablist" aria-label="Tipo de selección de fecha">
            <button
              type="button"
              role="tab"
              id="v2-turnos-tab-date"
              aria-selected={dateModalTab === "DATE"}
              aria-controls="v2-turnos-panel-date"
              className={`v2-turnos-date-tab${dateModalTab === "DATE" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("DATE")}
            >
              {isMobileCard ? "Fecha" : "Fecha específica"}
            </button>
            <button
              type="button"
              role="tab"
              id="v2-turnos-tab-range"
              aria-selected={dateModalTab === "RANGE"}
              aria-controls="v2-turnos-panel-range"
              className={`v2-turnos-date-tab${dateModalTab === "RANGE" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("RANGE")}
            >
              {isMobileCard ? "Rango" : "Rango personalizado"}
            </button>
            <button
              type="button"
              role="tab"
              id="v2-turnos-tab-period"
              aria-selected={dateModalTab === "PERIOD"}
              aria-controls="v2-turnos-panel-period"
              className={`v2-turnos-date-tab${dateModalTab === "PERIOD" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("PERIOD")}
            >
              Período
            </button>
          </div>

          {dateModalTab === "DATE" && (
            <div
              id="v2-turnos-panel-date"
              role="tabpanel"
              aria-labelledby="v2-turnos-tab-date"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-reschedule-date-trigger">
                  <span className="v2-reschedule-date-display">
                    {draftSingleDate ? formatRescheduleLongDate(draftSingleDate) : "Seleccionar día"}
                  </span>
                  <CalendarDays size={16} className="v2-reschedule-date-icon" aria-hidden="true" />
                  <input
                    id="v2-turnos-modal-date"
                    type="date"
                    aria-label="Día puntual"
                    className="v2-reschedule-date-native"
                    value={draftSingleDate}
                    onClick={(e) => {
                      try {
                        (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                      } catch {
                        // Fallback al comportamiento nativo
                      }
                    }}
                    onChange={(e) => setDraftSingleDate(e.target.value)}
                  />
                </div>
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={!draftSingleDate}
                onClick={handleApplySingleDate}
              >
                Ver este día
              </button>
            </div>
          )}

          {dateModalTab === "RANGE" && (
            <div
              id="v2-turnos-panel-range"
              role="tabpanel"
              aria-labelledby="v2-turnos-tab-range"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-turnos-date-range-grid">
                  <div className="v2-turnos-date-range-field">
                    <label htmlFor="v2-appointments-range-start">Fecha desde</label>
                    <div className="v2-reschedule-date-trigger v2-turnos-date-range-trigger">
                      <span className="v2-reschedule-date-display">
                        {draftRangeStart ? formatShortDateWithYear(draftRangeStart) : "Desde"}
                      </span>
                      <CalendarDays size={14} className="v2-reschedule-date-icon" aria-hidden="true" />
                      <input
                        id="v2-appointments-range-start"
                        type="date"
                        aria-label="Fecha desde"
                        className="v2-reschedule-date-native"
                        value={draftRangeStart}
                        onClick={(e) => {
                          try {
                            (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                          } catch {
                            // Fallback al comportamiento nativo
                          }
                        }}
                        onChange={(e) => setDraftRangeStart(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="v2-turnos-date-range-field">
                    <label htmlFor="v2-appointments-range-end">Fecha hasta</label>
                    <div className="v2-reschedule-date-trigger v2-turnos-date-range-trigger">
                      <span className="v2-reschedule-date-display">
                        {draftRangeEnd ? formatShortDateWithYear(draftRangeEnd) : "Hasta"}
                      </span>
                      <CalendarDays size={14} className="v2-reschedule-date-icon" aria-hidden="true" />
                      <input
                        id="v2-appointments-range-end"
                        type="date"
                        aria-label="Fecha hasta"
                        className="v2-reschedule-date-native"
                        value={draftRangeEnd}
                        onClick={(e) => {
                          try {
                            (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                          } catch {
                            // Fallback al comportamiento nativo
                          }
                        }}
                        onChange={(e) => setDraftRangeEnd(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
                {isDraftRangeInvalid && (
                  <p className="v2-range-warning" role="alert">
                    La fecha &apos;Fecha hasta&apos; debe ser igual o posterior a &apos;Fecha desde&apos;.
                  </p>
                )}
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={isDraftRangeInvalid || !draftRangeStart || !draftRangeEnd}
                onClick={handleApplyCustomRange}
              >
                Aplicar rango
              </button>
            </div>
          )}

          {dateModalTab === "PERIOD" && (
            <div
              id="v2-turnos-panel-period"
              role="tabpanel"
              aria-labelledby="v2-turnos-tab-period"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <span className="v2-turnos-date-section-label">Meses</span>
                <div className="v2-turnos-date-months-grid">
                  {availableMonths.map((monthOpt) => {
                    const isActiveMonth =
                      draftPeriodSelection?.start === monthOpt.start &&
                      draftPeriodSelection?.end === monthOpt.end;
                    return (
                      <button
                        key={monthOpt.key}
                        type="button"
                        className={`v2-turnos-date-month-btn${isActiveMonth ? " is-active" : ""}`}
                        aria-pressed={isActiveMonth}
                        onClick={() =>
                          setDraftPeriodSelection({
                            start: monthOpt.start,
                            end: monthOpt.end,
                            shortLabel: monthOpt.shortLabel,
                          })
                        }
                      >
                        {monthOpt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="v2-turnos-date-section">
                <span className="v2-turnos-date-section-label">Años</span>
                <div className="v2-turnos-date-years-grid">
                  {availableYears.map((yearOpt) => {
                    const isActiveYear =
                      draftPeriodSelection?.start === yearOpt.start &&
                      draftPeriodSelection?.end === yearOpt.end;
                    return (
                      <button
                        key={yearOpt.year}
                        type="button"
                        className={`v2-turnos-date-month-btn${isActiveYear ? " is-active" : ""}`}
                        aria-pressed={isActiveYear}
                        onClick={() =>
                          setDraftPeriodSelection({
                            start: yearOpt.start,
                            end: yearOpt.end,
                            shortLabel: yearOpt.shortLabel,
                          })
                        }
                      >
                        {yearOpt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={!draftPeriodSelection}
                onClick={handleApplyDynamicPeriod}
              >
                Aplicar período
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <AdminV2SectionToolbar
        dateLabel={headerLabel}
        middleContent={
          <div className="quick-search-wrap hidden md:flex">
            <div className="quick-search-input-box">
              <Search size={14} className="quick-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="quick-search-input"
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setQuickSearch("");
                }}
                placeholder="Buscar por nombre, celular o #…"
                aria-label="Buscar turno por nombre, celular o número"
              />
              {quickSearch.length > 0 && (
                <button
                  type="button"
                  className="quick-search-clear"
                  aria-label="Limpiar búsqueda"
                  onClick={() => setQuickSearch("")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            {quickSearchTrimmed.length >= 2 && (
              <div
                className="quick-search-dropdown"
                role="listbox"
                aria-label="Turnos encontrados"
              >
                {quickSearchResults.length === 0 ? (
                  <div className="quick-search-empty">
                    No se encontraron turnos para &quot;{quickSearchTrimmed}&quot;.
                  </div>
                ) : (
                  quickSearchResults.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={highlightedAppointmentId === item.id}
                      className="quick-search-item"
                      onClick={() => handleSelectQuickSearchAppointment(item)}
                    >
                      <span className="item-main">
                        <strong>{item.name}</strong>
                        {item.phone ? <small>{item.phone}</small> : null}
                      </span>
                      <span className="item-meta">
                        {`${formatRescheduleShortDate(item.date)} · ${item.time} hs · ${item.barber}`}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        }
        actionLabel="+ Agregar turno"
        onAction={() => setManualDialog({ open: true, mode: "CREATE", appointment: null })}
      />
      {message && (
        <p className={messageTone === "error" ? "v2-alert" : "v2-success"} role="status">
          {message}
        </p>
      )}
      <div className="v2-agenda">
        {!rows.length && (
          <Empty>
            {isInvalidRange ? (
              "Revisá el rango seleccionado: la fecha 'Fecha hasta' debe ser igual o posterior a 'Fecha'."
            ) : status === "CONFIRMED" ? (
              <div className="v2-agenda-empty-confirmed">
                <p className="v2-agenda-empty-text">
                  No hay turnos confirmados pendientes para esta selección.
                </p>
                <button
                  type="button"
                  className="v2-secondary v2-agenda-empty-action"
                  onClick={() => {
                    clearHighlight();
                    setStatus("ALL");
                  }}
                >
                  Ver todos los turnos
                </button>
              </div>
            ) : (
              "No hay turnos para esta selección. Podés consultar otro día."
            )}
          </Empty>
        )}
        {rows.map((a, index) => {
          const isIncomplete = isIncompleteCheckoutAppointment(a);
          const incompleteDetails = isIncomplete ? formatIncompleteCheckoutDetails(a) : null;
          const incompleteReasonText = incompleteDetails?.reasonText ?? null;
          const incompleteAttemptTimeText = incompleteDetails?.attemptTimeText ?? null;
          const incompletePaywayText = incompleteDetails?.paywaySummaryText ?? null;
          const displayStatusCode = isIncomplete ? "INCOMPLETE" : a.statusCode;
          const isFinished = isAppointmentTemporallyFinished(a);
          const showPastPendingBadge = !isIncomplete && isFinished && a.statusCode === "CONFIRMED";
          const waDirectUrl = getWhatsAppDirectSendUrl(a.phone);
          const incompletePhoneLabel = a.phone?.trim()
            ? formatPhoneDisplay(a.phone) || a.phone.trim()
            : null;
          const incompleteEmail = a.email?.trim() || null;
          const hasIncompleteContact = Boolean(isIncomplete && (incompletePhoneLabel || incompleteEmail));
          const canOperate =
            isStaffOperator(staff.profile.role) || a.barberId === staff.profile.barber_id;
          const canCancel =
            !isIncomplete && ["PENDING", "CONFIRMED"].includes(a.statusCode) && canOperate;
          const canEditManual =
            !isIncomplete && a.isManual && ["PENDING", "CONFIRMED"].includes(a.statusCode) && canOperate;
          const depositText = data.depositSupported
            ? a.depositPaid
              ? money(a.depositAmountArs ?? 5000)
              : "No abonada"
            : "Sin dato verificable";

          if (isMobileCard) {
            const isCancelled = a.statusCode === "CANCELLED" && !isIncomplete;
            const waFailed = a.dispatches?.whatsapp?.status === "FAILED";
            const emailFailed = a.dispatches?.email?.status === "FAILED";
            const durationLabel = formatAppointmentDurationLabel(a.time, a.endTime);
            const showDayHeader = index === 0 || rows[index - 1]?.date !== a.date;
            const mobileArticleClasses = [
              "v2-appointment",
              "v2-appointment--clean-mobile",
              isFinished ? "v2-appointment--past" : "",
              isCancelled ? "v2-appointment--cancelled" : "",
              isIncomplete ? "v2-appointment--incomplete" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <div className="v2-mobile-card-group" key={a.id}>
                {showDayHeader && (
                  <h3 className="v2-mobile-day-header">
                    {capitalizeFirst(dateLabel(a.date))}
                  </h3>
                )}
                <article
                  className={`${mobileArticleClasses}${highlightedAppointmentId === a.id ? " v2-appointment--highlighted" : ""}`}
                  data-appointment-id={a.id}
                >
                  <div className="v2-appointment-main v2-appointment-main--clean">
                    {/* Fila 1: 10:00 hs + duración a la izquierda | badges + chip Manual a la derecha */}
                    <div className="v2-app-row-1 v2-app-row-1--clean">
                      <div className="v2-app-clean-time-wrap">
                        <strong className="v2-app-time-hero">{a.time} hs</strong>
                        {durationLabel && (
                          <span className="v2-app-duration">{durationLabel}</span>
                        )}
                      </div>
                      <div className="v2-app-mobile-badges">
                        {canEditManual ? (
                          <button
                            type="button"
                            className="v2-manual-chip-btn"
                            disabled={busy}
                            onClick={() =>
                              setManualDialog({ open: true, mode: "EDIT", appointment: a })
                            }
                            aria-label={`Editar turno manual de ${a.name}`}
                          >
                            <Pencil size={11} aria-hidden="true" />
                            <span>Manual</span>
                          </button>
                        ) : (
                          a.isManual && <span className="v2-manual-badge">Manual</span>
                        )}
                        <Status code={displayStatusCode} />
                        {a.recurringRuleId && (
                          <span
                            className="v2-recurring-badge"
                            title="Turno fijo (serie recurrente)"
                          >
                            🔁 Fijo
                          </span>
                        )}
                        {showPastPendingBadge && (
                          <span className="v2-past-badge">Finalizado</span>
                        )}
                      </div>
                    </div>

                    {/* Fila 2: Cliente en su propia línea + metadatos limpios debajo */}
                    <div className="v2-app-clean-body">
                      <h3 className="v2-app-name v2-app-name--clean" title={a.name}>
                        {a.name}
                      </h3>
                      <div className="v2-app-mobile-meta">
                        <span className="v2-app-service">{formatServiceName(a.serviceName)}</span>
                        <span className="v2-app-dot">·</span>
                        <span className="v2-app-barber">{a.barber}</span>
                        <span className="v2-app-dot">·</span>
                        <span className="v2-app-price">{money(a.servicePrice ?? 0)}</span>
                        {data.depositSupported && a.depositPaid && (
                          <>
                            <span className="v2-app-dot">·</span>
                            <span className="v2-app-deposit v2-app-deposit--paid">
                              Seña {money(a.depositAmountArs ?? 5000)}
                            </span>
                          </>
                        )}
                        {!data.depositSupported && (
                          <>
                            <span className="v2-app-dot">·</span>
                            <span className="v2-app-deposit">Sin dato verificable</span>
                          </>
                        )}
                      </div>
                      {(incompleteReasonText || incompleteAttemptTimeText) && (
                        <p className="v2-incomplete-reason">
                          {incompleteReasonText}
                          {incompleteReasonText && incompleteAttemptTimeText ? " · " : ""}
                          {incompleteAttemptTimeText && (
                            <span className="v2-incomplete-attempt-time">{incompleteAttemptTimeText}</span>
                          )}
                        </p>
                      )}
                      {incompletePaywayText && (
                        <p className="v2-incomplete-payway">{incompletePaywayText}</p>
                      )}
                      {hasIncompleteContact && (
                        <div className="v2-incomplete-contact">
                          {incompletePhoneLabel &&
                            (waDirectUrl ? (
                              <a
                                href={waDirectUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="v2-incomplete-contact-link"
                                title="Abrir WhatsApp"
                              >
                                {incompletePhoneLabel}
                              </a>
                            ) : (
                              <span className="v2-incomplete-contact-text">{incompletePhoneLabel}</span>
                            ))}
                          {incompletePhoneLabel && incompleteEmail && (
                            <span className="v2-app-dot" aria-hidden="true">·</span>
                          )}
                          {incompleteEmail && (
                            <a
                              href={`mailto:${incompleteEmail}`}
                              className="v2-incomplete-contact-link"
                              title={incompleteEmail}
                            >
                              {incompleteEmail}
                            </a>
                          )}
                        </div>
                      )}
                    </div>

                    {a.notes && <p className="v2-note">{a.notes}</p>}
                  </div>

                  {/* Barra única de acciones: Cobrar | WhatsApp | Email | ✕ */}
                  {isIncomplete ? (
                    <div className="v2-app-clean-bar v2-app-clean-bar--incomplete">
                      <span className="v2-clean-bar-status-note">
                        Sin notificaciones: no llegó a reservar
                      </span>
                    </div>
                  ) : (
                    <div className="v2-app-clean-bar">
                      {a.statusCode === "CONFIRMED" ? (
                        <Link
                          className="v2-primary v2-action-btn v2-cobrar-btn v2-clean-bar-primary"
                          to={paymentsTo}
                          search={{ turno: a.id }}
                        >
                          Cobrar
                        </Link>
                      ) : (
                        <span className="v2-clean-bar-status-note">
                          {statusLabels[a.statusCode] || a.statusCode}
                        </span>
                      )}

                      <div className="v2-clean-bar-icons">
                        <button
                          type="button"
                          className="v2-secondary v2-action-btn v2-clean-bar-icon-btn v2-clean-bar-wa"
                          aria-label="WhatsApp"
                          title="Opciones y aviso de WhatsApp"
                          onClick={() => {
                            setCopiedContact(false);
                            setRetryFeedback(null);
                            setChannelModal({ appointment: a, channel: "WhatsApp" });
                          }}
                        >
                          <WhatsAppSvgIcon />
                          {waFailed && (
                            <span
                              className="v2-icon-alert-dot"
                              aria-label="Error en aviso de WhatsApp"
                            />
                          )}
                        </button>

                        <button
                          type="button"
                          className="v2-secondary v2-action-btn v2-clean-bar-icon-btn v2-clean-bar-mail"
                          aria-label="Email"
                          title="Opciones y aviso de Email"
                          onClick={() => {
                            setCopiedContact(false);
                            setRetryFeedback(null);
                            setChannelModal({ appointment: a, channel: "Email" });
                          }}
                        >
                          <Mail size={18} aria-hidden="true" />
                          {emailFailed && (
                            <span
                              className="v2-icon-alert-dot"
                              aria-label="Error en aviso de Email"
                            />
                          )}
                        </button>

                        {canCancel && (
                          <button
                            type="button"
                            className="v2-destructive action-reject v2-action-btn v2-clean-bar-icon-btn v2-clean-bar-cancel"
                            aria-label="Cancelar turno"
                            title="Cancelar turno"
                            disabled={busy}
                            onClick={() => setAction({ appointment: a, mode: showPastPendingBadge ? "CLOSE_PAST" : "CANCEL" })}
                          >
                            <X size={18} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              </div>
            );
          }

          return (
            <article
              className={`${isFinished ? "v2-appointment v2-appointment--past" : "v2-appointment"}${isIncomplete ? " v2-appointment--incomplete" : ""}${highlightedAppointmentId === a.id ? " v2-appointment--highlighted" : ""}`}
              data-appointment-id={a.id}
              key={a.id}
            >
              <div className="v2-appointment-main">
                {/* Fila 1: 10:00 | Matias Zarate | Estado */}
                <div className="v2-app-row-1">
                  <strong className="v2-app-time">{a.time}</strong>
                  <span className="v2-app-sep">|</span>
                  <h3 className="v2-app-name" title={a.name}>{a.name}</h3>
                  {a.isManual && <span className="v2-manual-badge">Manual</span>}
                  <Status code={displayStatusCode} />
                  {a.recurringRuleId && (
                    <span
                      className="v2-recurring-badge"
                      title="Turno fijo (serie recurrente)"
                    >
                      🔁 Fijo
                    </span>
                  )}
                  {showPastPendingBadge && (
                    <span className="v2-past-badge">Finalizado</span>
                  )}
                </div>

                {/* Fila 2: 10:45 · Corte · Lautaro (· Fecha si isMultiDay) */}
                <div className="v2-app-row-2">
                  {a.endTime && (
                    <>
                      <span className="v2-app-endtime">{a.endTime}</span>
                      <span className="v2-app-dot">·</span>
                    </>
                  )}
                  <span className="v2-app-service">{formatServiceName(a.serviceName)}</span>
                  <span className="v2-app-dot">·</span>
                  <span className="v2-app-barber">{a.barber}</span>
                  {isMultiDay && (
                    <>
                      <span className="v2-app-dot">·</span>
                      <span className="v2-app-date">{dateLabel(a.date)}</span>
                    </>
                  )}
                </div>

                {/* Fila 3: Seña: No abonada · Importe: $25.000 */}
                <div className="v2-app-row-3">
                  <span className="v2-app-deposit">
                    Seña:{" "}
                    {data.depositSupported
                      ? a.depositPaid
                        ? money(a.depositAmountArs ?? 5000)
                        : "No abonada"
                      : "Sin dato verificable"}
                  </span>
                  <span className="v2-app-dot">·</span>
                  <span className="v2-app-price">Importe: {money(a.servicePrice ?? 0)}</span>
                </div>

                {(incompleteReasonText || incompleteAttemptTimeText) && (
                  <p className="v2-incomplete-reason">
                    {incompleteReasonText}
                    {incompleteReasonText && incompleteAttemptTimeText ? " · " : ""}
                    {incompleteAttemptTimeText && (
                      <span className="v2-incomplete-attempt-time">{incompleteAttemptTimeText}</span>
                    )}
                  </p>
                )}
                {incompletePaywayText && (
                  <p className="v2-incomplete-payway">{incompletePaywayText}</p>
                )}

                {hasIncompleteContact && (
                  <div className="v2-incomplete-contact">
                    {incompletePhoneLabel &&
                      (waDirectUrl ? (
                        <a
                          href={waDirectUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="v2-incomplete-contact-link"
                          title="Abrir WhatsApp"
                        >
                          {incompletePhoneLabel}
                        </a>
                      ) : (
                        <span className="v2-incomplete-contact-text">{incompletePhoneLabel}</span>
                      ))}
                    {incompletePhoneLabel && incompleteEmail && (
                      <span className="v2-app-dot" aria-hidden="true">·</span>
                    )}
                    {incompleteEmail && (
                      <a
                        href={`mailto:${incompleteEmail}`}
                        className="v2-incomplete-contact-link"
                        title={incompleteEmail}
                      >
                        {incompleteEmail}
                      </a>
                    )}
                  </div>
                )}

                {/* Fila 4: Diagnóstico compacto y accesible de notificaciones */}
                {isIncomplete ? (
                  <p className="v2-incomplete-notif-note">
                    Sin notificaciones: no llegó a reservar
                  </p>
                ) : (
                  <div className="v2-app-notifications">
                    <div className="v2-notif-channel">
                      <span className="v2-notif-icon" aria-hidden="true">💬</span>
                      <button
                        type="button"
                        className={`v2-notif-pill v2-notif-${(a.dispatches?.whatsapp?.status || "PENDING").toLowerCase()}`}
                        onClick={() => {
                          setSelectedNotifDetail({
                            appointment: a,
                            channel: "WhatsApp",
                            dispatch: a.dispatches?.whatsapp,
                          });
                          setRetryFeedback(null);
                        }}
                        title="Ver diagnóstico completo de WhatsApp"
                        aria-label={`Diagnóstico WhatsApp: ${formatWhatsAppStatus(a.dispatches?.whatsapp)}`}
                      >
                        <span>{formatWhatsAppStatus(a.dispatches?.whatsapp)}</span>
                        <Info size={12} className="v2-notif-info-icon" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="v2-notif-channel">
                      <span className="v2-notif-icon" aria-hidden="true">✉️</span>
                      <button
                        type="button"
                        className={`v2-notif-pill v2-notif-${(a.dispatches?.email?.status || "PENDING").toLowerCase()}`}
                        onClick={() => {
                          setSelectedNotifDetail({
                            appointment: a,
                            channel: "Email",
                            dispatch: a.dispatches?.email,
                          });
                          setRetryFeedback(null);
                        }}
                        title="Ver diagnóstico completo de Email"
                        aria-label={`Diagnóstico Email: ${formatEmailStatus(a.dispatches?.email)}`}
                      >
                        <span>{formatEmailStatus(a.dispatches?.email)}</span>
                        <Info size={12} className="v2-notif-info-icon" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

                {a.notes && <p className="v2-note">{a.notes}</p>}
              </div>

              {!isIncomplete && (
                <div className="v2-appointment-actions">
                  {(() => {
                    const actionNodes: React.ReactNode[] = [];
                    if (a.statusCode === "CONFIRMED") {
                      actionNodes.push(
                        <Link
                          key="cobrar"
                          className="v2-primary v2-action-btn v2-cobrar-btn"
                          to={paymentsTo}
                          search={{ turno: a.id }}
                        >
                          Cobrar
                        </Link>,
                      );
                    }
                    if (
                      ["PENDING", "CONFIRMED"].includes(a.statusCode) &&
                      (isStaffOperator(staff.profile.role) || a.barberId === staff.profile.barber_id)
                    ) {
                      actionNodes.push(
                        <button
                          key="cancel"
                          type="button"
                          className="v2-destructive action-reject v2-action-btn"
                          disabled={busy}
                          onClick={() => setAction({ appointment: a, mode: showPastPendingBadge ? "CLOSE_PAST" : "CANCEL" })}
                        >
                          Cancelar turno
                        </button>,
                      );
                    }
                    actionNodes.push(
                      <button
                        key="whatsapp"
                        type="button"
                        className="v2-secondary v2-whatsapp v2-action-btn"
                        onClick={() => {
                          setCopiedContact(false);
                          setRetryFeedback(null);
                          setChannelModal({ appointment: a, channel: "WhatsApp" });
                        }}
                        title="Opciones, copiar teléfono y reenviar WhatsApp"
                      >
                        <WhatsAppLabel />
                      </button>,
                    );
                    actionNodes.push(
                      <button
                        key="mail"
                        type="button"
                        className="v2-secondary v2-mail-btn v2-action-btn"
                        onClick={() => {
                          setCopiedContact(false);
                          setRetryFeedback(null);
                          setChannelModal({ appointment: a, channel: "Email" });
                        }}
                        title="Opciones, copiar email y reenviar Email"
                      >
                        <Mail size={16} />
                        <span>Mail</span>
                      </button>,
                    );
                    if (
                      a.isManual &&
                      ["PENDING", "CONFIRMED"].includes(a.statusCode) &&
                      (isStaffOperator(staff.profile.role) || a.barberId === staff.profile.barber_id)
                    ) {
                      actionNodes.push(
                        <button
                          key="edit"
                          type="button"
                          className="v2-secondary v2-action-btn v2-edit-full-btn"
                          disabled={busy}
                          onClick={() =>
                            setManualDialog({ open: true, mode: "EDIT", appointment: a })
                          }
                        >
                          Editar
                        </button>,
                      );
                    }

                    return (
                      <div className={`v2-appointment-actions-grid count-${actionNodes.length}`}>
                        {actionNodes}
                      </div>
                    );
                  })()}
                </div>
              )}
            </article>
          );
        })}
      </div>
      <ManualAppointmentDialog
        open={manualDialog.open}
        mode={manualDialog.mode}
        appointment={manualDialog.appointment}
        initialDate={
          period === "TODAY" || period === "DATE" || period === "CUSTOM"
            ? date
            : today
        }
        onClose={() => setManualDialog((prev) => ({ ...prev, open: false }))}
        onSuccess={(msg) => {
          setMessageTone("success");
          setMessage(msg);
          showToast(msg, "success");
        }}
      />
      <Dialog
        open={!!action}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setSendNoShowWhatsApp(false);
            setAction(null);
            setRescheduleTime("");
            setRescheduleSlots([]);
            setRescheduleFeedback(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={action?.step !== "RESCHEDULE"}
          closeLabel="Cerrar"
          className={
            action?.step === "RESCHEDULE"
              ? "v2-dialog v2-reschedule-dialog max-w-[calc(100vw-24px)] flex flex-col overflow-hidden"
              : "v2-dialog max-w-[calc(100vw-24px)] max-h-[calc(100dvh-32px)] overflow-y-auto"
          }
          transitionMode="container-transform"
          onEscapeKeyDown={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
          onPointerDownOutside={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
        >
          {action && (() => {
            const appt = action.appointment;
            const isRecurring = Boolean(appt.recurringRuleId);
            const eligibility = checkRescheduleEligibility(staff.profile, appt);
            const canReschedule = eligibility.allowed;
            const isRescheduleStep = action.step === "RESCHEDULE";

            if (isRescheduleStep) {
              const isSundaySelected = Boolean(rescheduleDate) && parseDate(rescheduleDate).getDay() === 0;
              const closeRescheduleDialog = () => {
                if (busy) return;
                setSendNoShowWhatsApp(false);
                setAction(null);
                setRescheduleTime("");
                setRescheduleSlots([]);
                setRescheduleFeedback(null);
              };

              return (
                <>
                  {/* Header fijo: Volver -> Título -> Cerrar (orden lógico de Tab) */}
                  <div className="v2-reschedule-header shrink-0">
                    <button
                      type="button"
                      className="v2-reschedule-icon-btn"
                      aria-label="Volver"
                      disabled={busy}
                      onClick={() => {
                        setRescheduleFeedback(null);
                        setAction({ ...action, step: "MENU" });
                      }}
                    >
                      <ArrowLeft size={18} aria-hidden="true" />
                    </button>
                    <DialogTitle className="v2-reschedule-title m-0">Reprogramar turno</DialogTitle>
                    <button
                      type="button"
                      className="v2-reschedule-icon-btn"
                      aria-label="Cerrar"
                      disabled={busy}
                      onClick={closeRescheduleDialog}
                    >
                      <X size={18} aria-hidden="true" />
                    </button>
                  </div>
                  <DialogDescription className="sr-only">
                    Elegí una nueva fecha y horario disponible para reprogramar este turno con el mismo barbero y servicio.
                  </DialogDescription>

                  {/* Cuerpo central scrolleable */}
                  <div
                    className="v2-reschedule-body overflow-y-auto min-h-0 flex-1"
                    data-testid="reschedule-scroll-body"
                  >
                    {/* Resumen limpio sin caja interna (solo divisor inferior sutil) */}
                    <div className="v2-reschedule-summary border-b">
                      <strong className="v2-reschedule-summary-client font-semibold text-foreground">
                        {appt.name}
                      </strong>
                      <span className="v2-reschedule-summary-meta">
                        {formatServiceName(appt.serviceName)} · {appt.barber}
                      </span>
                      <span className="v2-reschedule-summary-prev">
                        Anterior:{" "}
                        {appt.date ? `${formatRescheduleShortDate(appt.date)} · ` : ""}
                        <span className="whitespace-nowrap">{appt.time} hs</span>
                      </span>
                    </div>

                    {/* Campo Nueva fecha unificado */}
                    <div className="v2-reschedule-field">
                      <label htmlFor="v2-reschedule-date" className="v2-reschedule-label text-xs font-medium">
                        Nueva fecha
                      </label>
                      <div className={`v2-reschedule-date-trigger${busy ? " is-disabled" : ""}`}>
                        <span className="v2-reschedule-date-display">
                          {rescheduleDate ? formatRescheduleLongDate(rescheduleDate) : "Seleccionar fecha"}
                        </span>
                        <CalendarDays size={16} className="v2-reschedule-date-icon" aria-hidden="true" />
                        <input
                          id="v2-reschedule-date"
                          type="date"
                          className="v2-reschedule-date-native"
                          min={today}
                          value={rescheduleDate}
                          disabled={busy}
                          onClick={(e) => {
                            try {
                              (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                            } catch {
                              // Fallback al comportamiento nativo del navegador
                            }
                          }}
                          onChange={(e) => handleRescheduleDateChange(e.target.value)}
                        />
                      </div>
                    </div>

                    {/* Grilla de horarios disponibles reales del mismo barbero y servicio */}
                    <div className="v2-reschedule-field">
                      <span className="v2-reschedule-label text-xs font-medium">
                        Horarios disponibles · {appt.barber}
                      </span>
                      {rescheduleSlotsLoading ? (
                        <div
                          className="v2-reschedule-slots-grid grid grid-cols-3 sm:grid-cols-4 gap-2"
                          aria-label="Cargando horarios disponibles"
                          aria-busy="true"
                          data-testid="reschedule-slots-loading"
                        >
                          {Array.from({ length: 8 }).map((_, idx) => (
                            <div key={idx} className="v2-reschedule-slot-skeleton" />
                          ))}
                        </div>
                      ) : rescheduleSlots.length > 0 ? (
                        <div
                          className="v2-reschedule-slots-grid grid grid-cols-3 sm:grid-cols-4 gap-2"
                          role="group"
                          aria-label="Horarios disponibles para reprogramar"
                        >
                          {rescheduleSlots.map((slot) => {
                            const selected = rescheduleTime === slot;
                            return (
                              <button
                                key={slot}
                                type="button"
                                className={`v2-reschedule-slot-btn${selected ? " is-selected" : ""}`}
                                aria-pressed={selected}
                                disabled={busy}
                                onClick={() => {
                                  setRescheduleTime(slot);
                                  setRescheduleFeedback(null);
                                }}
                              >
                                {slot}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="v2-reschedule-empty" data-testid="reschedule-slots-empty">
                          <p className="v2-reschedule-empty-title">
                            No hay horarios disponibles para esta fecha
                          </p>
                          <p className="v2-reschedule-empty-hint">
                            {isSundaySelected
                              ? "El estudio permanece cerrado los domingos. Elegí otro día."
                              : "Elegí otro día para ver horarios libres."}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Footer fijo con feedback aria-live y CTA siempre visible */}
                  <div className="v2-reschedule-footer shrink-0">
                    <div aria-live="polite" aria-atomic="true">
                      {rescheduleFeedback && (
                        <div
                          role="alert"
                          className={`v2-reschedule-feedback${rescheduleFeedback.kind === "slot_conflict" ? " is-conflict" : ""}`}
                        >
                          {rescheduleFeedback.message}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="v2-primary v2-reschedule-submit-btn w-full"
                      disabled={!rescheduleTime || busy || rescheduleSlotsLoading}
                      onClick={() => void confirmRescheduleAppointment()}
                    >
                      {busy ? (
                        <>
                          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                          <span>Reprogramando…</span>
                        </>
                      ) : (
                        "Confirmar reprogramación"
                      )}
                    </button>
                  </div>
                </>
              );
            }

            // Paso MENU: Modal "Cerrar turno pasado" o Modal "Gestionar turno"
            return (
              <>
                <DialogTitle className="pr-10">
                  {action.mode === "CLOSE_PAST" ? "Cerrar turno pasado" : "Gestionar turno"}
                </DialogTitle>
                <DialogDescription className="v2-modal-subtitle-compact">
                  {action.mode === "CLOSE_PAST"
                    ? "¿Qué querés hacer con este turno?"
                    : isRecurring
                      ? "Este turno pertenece a una serie fija. Elegí qué querés cancelar:"
                      : appt.statusCode === "CONFIRMED"
                        ? "¿Querés reprogramarlo o cancelarlo?"
                        : "¿Estás seguro que querés cancelar el turno?"}
                </DialogDescription>
                <div className="v2-cancel-appointment-summary flex flex-col gap-1 rounded-lg border border-border/60 bg-muted/30 px-3 py-2.5 text-sm">
                  <strong className="font-semibold text-foreground">{appt.name}</strong>
                  {appt.date && (
                    <span className="text-muted-foreground">
                      {capitalizeFirst(dateLabel(appt.date).replace(",", ""))}
                    </span>
                  )}
                  <span className="text-muted-foreground">{appt.time} hs.</span>
                </div>

                {action.mode === "CLOSE_PAST" ? (
                  <div className="flex flex-col gap-3 pt-1">
                    <label className="flex items-center gap-3 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3 text-xs leading-snug text-muted-foreground cursor-pointer select-none min-h-[44px]">
                      <input
                        type="checkbox"
                        checked={sendNoShowWhatsApp}
                        onChange={(e) => setSendNoShowWhatsApp(e.target.checked)}
                        className="h-4 w-4 shrink-0 accent-[#B99A5B]"
                      />
                      <span>Avisar saldo pendiente (WhatsApp y email)</span>
                    </label>
                    {/* Fila 1: grid 2 columnas 50% / 50% */}
                    <div className="v2-reschedule-row-pair gap-3">
                      <button
                        type="button"
                        className="v2-secondary v2-reschedule-neutral-btn min-h-[44px] py-2.5"
                        disabled={busy}
                        onClick={() => void updateAppointmentActionStatus("NO_SHOW")}
                      >
                        {busy ? "Guardando…" : "Marcar ausente"}
                      </button>
                      <button
                        type="button"
                        className="v2-primary min-h-[44px] py-2.5"
                        disabled={busy || !canReschedule}
                        title={
                          isRecurring
                            ? "Los turnos fijos no se pueden reprogramar"
                            : undefined
                        }
                        onClick={() => openRescheduleStep()}
                      >
                        {isMobileCard ? "Reprogramar" : "Reprogramar turno"}
                      </button>
                    </div>

                    {isRecurring && (
                      <p className="text-xs text-muted-foreground">
                        Los turnos fijos no se pueden reprogramar en esta versión.
                      </p>
                    )}

                    {/* Fila 2: acción destructiva separada visualmente */}
                    <div className="border-t border-border/50 pt-3 flex flex-col gap-3">
                      {isRecurring ? (
                        <>
                          <button
                            type="button"
                            className="v2-secondary w-full min-h-[44px] py-2.5"
                            disabled={busy}
                            onClick={() => void updateAppointmentActionStatus("CANCELLED")}
                          >
                            {busy ? "Guardando…" : "Cancelar solo esta fecha"}
                          </button>
                          <button
                            type="button"
                            className="v2-destructive action-reject w-full min-h-[44px] py-2.5"
                            disabled={busy}
                            onClick={() => void cancelRecurringSeries()}
                          >
                            {busy ? "Guardando…" : "Finalizar toda la serie fija"}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="v2-destructive action-reject w-full min-h-[44px] py-2.5"
                          disabled={busy}
                          onClick={() => void updateAppointmentActionStatus("CANCELLED")}
                        >
                          {busy ? "Guardando…" : "Cancelar turno"}
                        </button>
                      )}
                    </div>
                  </div>
                ) : isRecurring ? (
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      className="v2-primary w-full"
                      disabled
                      title="Los turnos fijos no se pueden reprogramar"
                    >
                      Reprogramar turno
                    </button>
                    <p className="text-xs text-muted-foreground">
                      Los turnos fijos no se pueden reprogramar en esta versión.
                    </p>
                    <button
                      type="button"
                      className="v2-secondary w-full"
                      disabled={busy}
                      onClick={() => void updateAppointmentActionStatus("CANCELLED")}
                    >
                      {busy ? "Guardando…" : "Cancelar solo esta fecha"}
                    </button>
                    <button
                      type="button"
                      className="v2-destructive action-reject w-full"
                      disabled={busy}
                      onClick={() => void cancelRecurringSeries()}
                    >
                      {busy ? "Guardando…" : "Finalizar toda la serie fija"}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3 pt-1">
                    {canReschedule && (
                      <button
                        type="button"
                        className="v2-primary w-full min-h-[44px] py-2.5"
                        disabled={busy}
                        onClick={() => openRescheduleStep()}
                      >
                        Reprogramar turno
                      </button>
                    )}
                    <div className="border-t border-border/50 pt-3 flex flex-col gap-3">
                      <label className="flex items-center gap-3 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3 text-xs leading-snug text-muted-foreground cursor-pointer select-none min-h-[44px]">
                        <input
                          type="checkbox"
                          checked={sendNoShowWhatsApp}
                          onChange={(e) => setSendNoShowWhatsApp(e.target.checked)}
                          className="h-4 w-4 shrink-0 accent-[#B99A5B]"
                        />
                        <span>Avisar saldo pendiente (WhatsApp y email)</span>
                      </label>
                      <button
                        type="button"
                        className="v2-secondary v2-reschedule-neutral-btn w-full min-h-[44px] py-2.5"
                        disabled={busy}
                        onClick={() => void updateAppointmentActionStatus("NO_SHOW")}
                      >
                        {busy ? "Guardando…" : "Marcar ausente"}
                      </button>
                      <button
                        type="button"
                        className="v2-destructive action-reject w-full min-h-[44px] py-2.5"
                        disabled={busy}
                        onClick={() => void updateAppointmentActionStatus("CANCELLED")}
                      >
                        {busy ? "Guardando…" : "Cancelar turno"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!channelModal}
        onOpenChange={(open) => {
          if (!open && !retryingNotif) {
            setChannelModal(null);
            setCopiedContact(false);
            setRetryFeedback(null);
            setPendingRecipientResend(null);
          }
        }}
      >
        <DialogContent
          className="v2-dialog v2-channel-dialog max-w-[calc(100vw-24px)] max-h-[calc(100dvh-32px)] overflow-y-auto"
          transitionMode="container-transform"
        >
          {channelModal && (() => {
            const apt = channelModal.appointment;
            const isEmail = channelModal.channel === "Email";
            const clientDispatch = isEmail
              ? apt.dispatches?.email
              : (apt.dispatches?.whatsappClient ?? apt.dispatches?.whatsapp);
            const barberDispatch = !isEmail ? apt.dispatches?.whatsappBarber : undefined;
            const barberName = apt.barber || "Barbero";
            const contactValue = isEmail
              ? (apt.email || (apt as any).clientEmail || clientDispatch?.recipient || "")
              : (apt.phone || clientDispatch?.recipient || "");
            const displayContactValue = isEmail
              ? contactValue
              : formatWhatsAppPhoneDisplay(contactValue);
            const waUrl = !isEmail ? getWhatsAppDirectSendUrl(apt.phone) : null;

            const clientError =
              clientDispatch &&
              (clientDispatch.status === "FAILED" || clientDispatch.errorCode || clientDispatch.errorDescription)
                ? translateDispatchError(clientDispatch.errorCode, clientDispatch.errorDescription)
                : null;
            const barberError =
              barberDispatch &&
              (barberDispatch.status === "FAILED" || barberDispatch.errorCode || barberDispatch.errorDescription)
                ? translateDispatchError(barberDispatch.errorCode, barberDispatch.errorDescription)
                : null;

            return (
              <>
                <DialogTitle>
                  {isEmail ? "Email" : "WhatsApp"} · {apt.name}
                </DialogTitle>
                <DialogDescription>
                  {capitalizeFirst(dateLabel(apt.date || ""))} · {apt.time} hs — {formatServiceName(apt.serviceName)}
                </DialogDescription>

                <div className="v2-channel-modal-body">
                  {isEmail ? (
                    <>
                      <div className="v2-channel-status-row">
                        <span className="v2-channel-status-label">Estado del aviso:</span>
                        <span className={`v2-notif-pill v2-notif-${(clientDispatch?.status || "pending").toLowerCase()}`}>
                          {formatDispatchDetailedStatus(clientDispatch?.status)}
                        </span>
                      </div>
                      {clientError && (
                        <p className="v2-channel-error-detail" role="alert">
                          {clientError}
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="v2-channel-status-list">
                        <div className="v2-channel-status-row" style={{ justifyContent: "space-between" }}>
                          <span className="v2-channel-status-label">
                            <strong>Cliente</strong> ({apt.name}):
                          </span>
                          {clientDispatch?.status === "FAILED" ? (
                            <span
                              role="button"
                              tabIndex={retryingNotif ? -1 : 0}
                              aria-disabled={retryingNotif}
                              className="v2-notif-pill v2-notif-failed v2-notif-pill-action"
                              title={`Reenviar aviso de WhatsApp a ${apt.name}`}
                              onClick={() => {
                                if (retryingNotif) return;
                                setPendingRecipientResend({
                                  role: "CLIENT",
                                  name: apt.name,
                                  phone: formatWhatsAppPhoneDisplay(apt.phone || clientDispatch.recipient) || "sin teléfono",
                                });
                              }}
                              onKeyDown={(e) => {
                                if (retryingNotif) return;
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setPendingRecipientResend({
                                    role: "CLIENT",
                                    name: apt.name,
                                    phone: formatWhatsAppPhoneDisplay(apt.phone || clientDispatch.recipient) || "sin teléfono",
                                  });
                                }
                              }}
                            >
                              Error ↻
                            </span>
                          ) : (
                            <span
                              className={`v2-notif-pill v2-notif-${(clientDispatch?.status || "pending").toLowerCase()}`}
                            >
                              {formatCompactDispatchStatus(clientDispatch)}
                            </span>
                          )}
                        </div>
                        {barberDispatch && (
                          <div className="v2-channel-status-row" style={{ justifyContent: "space-between" }}>
                            <span className="v2-channel-status-label">
                              <strong>Barbero</strong> ({barberName}):
                            </span>
                            {barberDispatch.status === "FAILED" ? (
                              <span
                                role="button"
                                tabIndex={retryingNotif ? -1 : 0}
                                aria-disabled={retryingNotif}
                                className="v2-notif-pill v2-notif-failed v2-notif-pill-action"
                                title={`Reenviar aviso de WhatsApp a ${barberName}`}
                                onClick={() => {
                                  if (retryingNotif) return;
                                  setPendingRecipientResend({
                                    role: "BARBER",
                                    name: barberName,
                                    phone: formatWhatsAppPhoneDisplay(barberDispatch.recipient) || "sin teléfono",
                                  });
                                }}
                                onKeyDown={(e) => {
                                  if (retryingNotif) return;
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    setPendingRecipientResend({
                                      role: "BARBER",
                                      name: barberName,
                                      phone: formatWhatsAppPhoneDisplay(barberDispatch.recipient) || "sin teléfono",
                                    });
                                  }
                                }}
                              >
                                Error ↻
                              </span>
                            ) : (
                              <span
                                className={`v2-notif-pill v2-notif-${(barberDispatch.status || "pending").toLowerCase()}`}
                              >
                                {formatCompactDispatchStatus(barberDispatch)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {pendingRecipientResend && (
                        <div
                          className="v2-note"
                          role="region"
                          aria-label="Confirmar reenvío por destinatario"
                          style={{ display: "flex", flexDirection: "column", gap: "8px" }}
                        >
                          <span>
                            ¿Reenviar aviso de WhatsApp a <strong>{pendingRecipientResend.name}</strong> ({pendingRecipientResend.phone})?
                          </span>
                          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                            <button
                              type="button"
                              className="v2-secondary"
                              disabled={retryingNotif}
                              onClick={() => setPendingRecipientResend(null)}
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              className="v2-primary"
                              disabled={retryingNotif}
                              onClick={() =>
                                void handleResendNotificationModal({
                                  ...channelModal,
                                  recipientRole: pendingRecipientResend.role,
                                })
                              }
                            >
                              {retryingNotif ? "Enviando…" : "Reenviar"}
                            </button>
                          </div>
                        </div>
                      )}

                      {clientError && (
                        <p className="v2-channel-error-detail" role="alert">
                          <strong>Cliente:</strong> {clientError}
                        </p>
                      )}
                      {barberError && (
                        <p className="v2-channel-error-detail" role="alert">
                          <strong>Barbero:</strong> {barberError}
                        </p>
                      )}
                    </>
                  )}

                  <div className="v2-channel-contact-box">
                    <span className="v2-channel-contact-value">
                      {displayContactValue || (isEmail ? "Sin correo electrónico registrado" : "Sin teléfono registrado")}
                    </span>
                    <button
                      type="button"
                      className="v2-secondary v2-channel-copy-btn"
                      disabled={!contactValue}
                      onClick={() => void handleCopyContact(displayContactValue || contactValue)}
                    >
                      {copiedContact ? (
                        <>
                          <Check size={14} aria-hidden="true" />
                          <span>Copiado</span>
                        </>
                      ) : (
                        <>
                          <Copy size={14} aria-hidden="true" />
                          <span>Copiar</span>
                        </>
                      )}
                    </button>
                  </div>

                  {retryFeedback && (
                    <div
                      role={retryFeedback.type === "error" ? "alert" : "status"}
                      className={
                        retryFeedback.type === "error"
                          ? "v2-alert"
                          : "v2-success"
                      }
                    >
                      {retryFeedback.message}
                    </div>
                  )}
                </div>

                <div className="v2-dialog-actions v2-channel-modal-actions">
                  {isEmail ? (
                    contactValue ? (
                      <a
                        className="v2-primary v2-action-btn"
                        href={`mailto:${contactValue}`}
                      >
                        <Mail size={16} aria-hidden="true" />
                        <span>Contactar cliente</span>
                      </a>
                    ) : (
                      <button type="button" className="v2-primary v2-action-btn" disabled>
                        <Mail size={16} aria-hidden="true" />
                        <span>Contactar cliente</span>
                      </button>
                    )
                  ) : waUrl ? (
                    <a
                      className="v2-primary v2-action-btn"
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <WhatsAppSvgIcon />
                      <span>Contactar cliente</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="v2-primary v2-action-btn"
                      onClick={() => {
                        setChannelModal(null);
                        handleWhatsAppInvalid(apt);
                      }}
                    >
                      <WhatsAppSvgIcon />
                      <span>Contactar cliente</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="v2-secondary v2-action-btn"
                    disabled={retryingNotif || !contactValue}
                    onClick={() => void handleResendNotificationModal(channelModal)}
                  >
                    {retryingNotif
                      ? "Enviando…"
                      : isEmail
                        ? "Reenviar mail"
                        : "Reenviar notificación"}
                  </button>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!whatsAppModal}
        onOpenChange={(open) => {
          if (!open) setWhatsAppModal(null);
        }}
      >
        <DialogContent className="v2-dialog max-w-[calc(100vw-24px)] max-h-[calc(100dvh-32px)] overflow-y-auto">
          {whatsAppModal?.mode === "NO_PHONE" && (
            <>
              <DialogTitle>Sin número de contacto</DialogTitle>
              <DialogDescription>
                Este turno no tiene registrado un número de teléfono celular para abrir la conversación de WhatsApp.
              </DialogDescription>
              <div className="v2-dialog-actions" style={{ display: "flex", justifyContent: "flex-end", marginTop: "16px" }}>
                <button className="v2-secondary" onClick={() => setWhatsAppModal(null)}>
                  Aceptar
                </button>
              </div>
            </>
          )}
          {whatsAppModal?.mode === "INVALID_PHONE" && (
            <>
              <DialogTitle>Número de teléfono inválido o ambiguo</DialogTitle>
              <DialogDescription>
                El teléfono registrado ({whatsAppModal.appointment.phone}) no tiene un formato internacional válido o le falta el código de país. Editá el cliente o agregá el código de país completo antes de abrir WhatsApp.
              </DialogDescription>
              <div className="v2-dialog-actions" style={{ display: "flex", justifyContent: "flex-end", marginTop: "16px" }}>
                <button className="v2-secondary" onClick={() => setWhatsAppModal(null)}>
                  Aceptar
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!selectedNotifDetail}
        onOpenChange={(open) => {
          if (!open && !retryingNotif) {
            setSelectedNotifDetail(null);
            setRetryFeedback(null);
          }
        }}
      >
        <DialogContent className="v2-dialog" transitionMode="container-transform">
          <DialogTitle>Diagnóstico de notificación: {selectedNotifDetail?.channel}</DialogTitle>
          <DialogDescription>
            Detalle técnico del canal de notificación registrado en Supabase.
          </DialogDescription>
          {selectedNotifDetail?.appointment && (
            <div style={{ marginTop: "10px", padding: "10px 12px", background: "var(--v2-inset, rgba(255,255,255,0.04))", borderRadius: "6px", fontSize: "13px", display: "flex", flexDirection: "column", gap: "4px" }}>
              <p><strong>Cliente:</strong> {selectedNotifDetail.appointment.name} {selectedNotifDetail.appointment.phone ? `(${selectedNotifDetail.appointment.phone})` : ""}</p>
              {selectedNotifDetail.channel === "Email" && (
                <p><strong>Correo:</strong> {selectedNotifDetail.appointment.email || (selectedNotifDetail.appointment as any).clientEmail || selectedNotifDetail.dispatch?.recipient || "No registrado"}</p>
              )}
              <p><strong>Turno:</strong> {dateLabel(selectedNotifDetail.appointment.date || "")} {(selectedNotifDetail.appointment.startTime || selectedNotifDetail.appointment.time || "").slice(0, 5)} hs — {formatServiceName(selectedNotifDetail.appointment.serviceName) || "Servicio"}</p>
              <p><strong>Estado del turno:</strong> <span className={`v2-status-badge v2-status-${(selectedNotifDetail.appointment.statusCode || "CONFIRMED").toLowerCase()}`}>{statusLabels[selectedNotifDetail.appointment.statusCode] || selectedNotifDetail.appointment.statusCode || "Confirmado"}</span></p>
            </div>
          )}
          {selectedNotifDetail?.dispatch ? (
            <div className="v2-diagnostics-box" style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "8px", fontSize: "13px" }}>
              {selectedNotifDetail.channel === "WhatsApp" && selectedNotifDetail.appointment ? (() => {
                const appt = selectedNotifDetail.appointment;
                const clientWa = appt.dispatches?.whatsappClient ?? selectedNotifDetail.dispatch;
                const barberWa = appt.dispatches?.whatsappBarber;
                const barberName = appt.barber || "Barbero";
                const clientErr =
                  clientWa && (clientWa.status === "FAILED" || clientWa.errorCode || clientWa.errorDescription)
                    ? translateDispatchError(clientWa.errorCode, clientWa.errorDescription)
                    : null;
                const barberErr =
                  barberWa && (barberWa.status === "FAILED" || barberWa.errorCode || barberWa.errorDescription)
                    ? translateDispatchError(barberWa.errorCode, barberWa.errorDescription)
                    : null;
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div className="v2-channel-status-row" style={{ justifyContent: "space-between" }}>
                      <span><strong>Cliente</strong> ({appt.name}):</span>
                      <span className={`v2-notif-pill v2-notif-${(clientWa?.status || "pending").toLowerCase()}`}>
                        {formatCompactDispatchStatus(clientWa)}
                      </span>
                    </div>
                    {barberWa && (
                      <div className="v2-channel-status-row" style={{ justifyContent: "space-between" }}>
                        <span><strong>Barbero</strong> ({barberName}):</span>
                        <span className={`v2-notif-pill v2-notif-${(barberWa.status || "pending").toLowerCase()}`}>
                          {formatCompactDispatchStatus(barberWa)}
                        </span>
                      </div>
                    )}
                    {clientErr && (
                      <p className="v2-channel-error-detail" role="alert">
                        <strong>Cliente:</strong> {clientErr}
                      </p>
                    )}
                    {barberErr && (
                      <p className="v2-channel-error-detail" role="alert">
                        <strong>Barbero:</strong> {barberErr}
                      </p>
                    )}
                  </div>
                );
              })() : (
                <p>
                  <strong>Estado:</strong>{" "}
                  <span className={`v2-notif-pill v2-notif-${(selectedNotifDetail.dispatch.status || "pending").toLowerCase()}`}>
                    {formatDispatchDetailedStatus(selectedNotifDetail.dispatch.status)}
                  </span>
                  {(selectedNotifDetail.dispatch.status === "SENT" || selectedNotifDetail.dispatch.status === "PROVIDER_ACCEPTED") && (
                    <span style={{ marginLeft: "6px", fontSize: "11.5px", color: "var(--muted-foreground)" }}>
                      (Aceptado por proveedor; entrega no confirmada aún)
                    </span>
                  )}
                </p>
              )}
              <p><strong>Proveedor:</strong> {selectedNotifDetail.dispatch.provider || (selectedNotifDetail.channel === "WhatsApp" ? "PONTIUN" : "RESEND")}</p>
              {selectedNotifDetail.dispatch.recipient && (
                <p><strong>Destinatario:</strong> {selectedNotifDetail.dispatch.recipient}</p>
              )}
              {selectedNotifDetail.dispatch.attempts !== undefined && (
                <p><strong>Intentos:</strong> {selectedNotifDetail.dispatch.attempts}</p>
              )}
              {selectedNotifDetail.dispatch.providerMessageId && (
                <p><strong>ID de mensaje:</strong> <code>{selectedNotifDetail.dispatch.providerMessageId}</code></p>
              )}
              {(selectedNotifDetail.dispatch.errorCode || selectedNotifDetail.dispatch.errorDescription) && (
                <p>
                  <strong>Motivo:</strong>{" "}
                  {translateDispatchError(
                    selectedNotifDetail.dispatch.errorCode,
                    selectedNotifDetail.dispatch.errorDescription,
                  )}
                </p>
              )}
              {selectedNotifDetail.dispatch.updatedAt && (
                <p><strong>Última actualización:</strong> {selectedNotifDetail.dispatch.updatedAt.replace("T", " ").slice(0, 19)}</p>
              )}
            </div>
          ) : (
            <div style={{ marginTop: "12px", fontSize: "13px" }}>
              <p style={{ color: "var(--muted-foreground)" }}>
                No hay despacho registrado para este canal.
              </p>
              {selectedNotifDetail?.channel === "Email" && (
                <p style={{ marginTop: "6px" }}>
                  <strong>Destinatario configurado:</strong> {selectedNotifDetail.appointment.email || (selectedNotifDetail.appointment as any).clientEmail || "El cliente no posee correo electrónico registrado"}
                </p>
              )}
            </div>
          )}

          {/* Avisos explicativos unificados para WhatsApp y Email */}
          {selectedNotifDetail?.appointment && (() => {
            const appt = selectedNotifDetail.appointment;
            const apptStatus = (appt.statusCode || (appt as any).status || "").toUpperCase();
            const isConfirmed = apptStatus === "CONFIRMED" || apptStatus === "CONFIRMADO";
            const isCancelled = apptStatus === "CANCELLED" || apptStatus === "CANCELADO";
            const isEmail = selectedNotifDetail.channel === "Email";
            const clientWa = appt.dispatches?.whatsappClient ?? selectedNotifDetail.dispatch;
            const barberWa = appt.dispatches?.whatsappBarber;
            const clientRecipient = isEmail
              ? (appt.email || (appt as any).clientEmail || selectedNotifDetail.dispatch?.recipient)
              : (appt.phone || clientWa?.recipient);
            const hasBillingError = !isEmail && (clientWa?.errorCode === "131042" || barberWa?.errorCode === "131042");
            const templatePendingTargets = !isEmail
              ? [
                  clientWa?.errorCode === "TEMPLATE_NOT_APPROVED" ? "Cliente" : null,
                  barberWa?.errorCode === "TEMPLATE_NOT_APPROVED" ? "Barbero" : null,
                ].filter(Boolean)
              : [];

            return (
              <>
                {!isConfirmed && !isCancelled && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#eab308" }}>
                    El estado actual del turno es <strong>{statusLabels[appt.statusCode] || appt.statusCode || "Pendiente"}</strong>. Solo los turnos confirmados o cancelados admiten el reenvío de notificaciones.
                  </div>
                )}
                {!clientRecipient && (isConfirmed || isCancelled) && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#ef4444" }}>
                    {isEmail
                      ? "El cliente no posee un correo electrónico registrado. Para despachar la notificación, editá el turno o completá su correo en Clientes."
                      : "El cliente no posee un número de teléfono registrado para enviar la notificación por WhatsApp."}
                  </div>
                )}
                {hasBillingError && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#ef4444" }}>
                    Meta rechazó el envío por configuración de facturación pendiente (código 131042). Resolvé la moneda de la cuenta en Meta Business Suite antes de reenviar.
                  </div>
                )}
                {templatePendingTargets.length > 0 && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#eab308" }}>
                    ⏳ <strong>{templatePendingTargets.join(" y ")}: Plantilla pendiente en Meta</strong> — la plantilla oficial aún no está aprobada o sincronizada en Meta/Pontiun. Una vez aprobada, podés reenviar manualmente desde este modal.
                  </div>
                )}
                {(selectedNotifDetail.dispatch?.status === "DELIVERED" || selectedNotifDetail.dispatch?.status === "READ") && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#10b981" }}>
                    ✓ Último envío confirmado como entregado. Podés reenviar la notificación manualmente si el cliente necesita recibirla nuevamente.
                  </div>
                )}
                {selectedNotifDetail.dispatch?.status === "PROCESSING" && (
                  <div className="v2-note" style={{ marginTop: "12px", borderLeftColor: "#0ea5e9" }}>
                    ⏳ Existe una solicitud de envío en procesamiento para este canal.
                  </div>
                )}
              </>
            );
          })()}

          {/* Banner de retroalimentación de reenvío */}
          {retryFeedback && (
            <div
              role="status"
              style={{
                marginTop: "12px",
                padding: "8px 12px",
                borderRadius: "6px",
                fontSize: "12.5px",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                backgroundColor: retryFeedback.type === "success" ? "rgba(16, 185, 129, 0.12)" : "rgba(239, 68, 68, 0.12)",
                border: `1px solid ${retryFeedback.type === "success" ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)"}`,
                color: retryFeedback.type === "success" ? "#10b981" : "#ef4444",
              }}
            >
              <span>{retryFeedback.type === "success" ? "✓" : "✕"}</span>
              <span>{retryFeedback.message}</span>
            </div>
          )}

          <div className="v2-dialog-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "16px" }}>
            <button className="v2-secondary" disabled={retryingNotif} onClick={() => setSelectedNotifDetail(null)}>
              Cerrar
            </button>
            {(() => {
              if (!selectedNotifDetail?.appointment) return null;
              const appt = selectedNotifDetail.appointment;
              const apptStatus = (appt.statusCode || (appt as any).status || "").toUpperCase();
              const isConfirmed = apptStatus === "CONFIRMED" || apptStatus === "CONFIRMADO";
              const isCancelled = apptStatus === "CANCELLED" || apptStatus === "CANCELADO";
              const canAccessAppt = isStaffOperator(staff.profile.role) || appt.barberId === staff.profile.barber_id;
              if ((!isConfirmed && !isCancelled) || !canAccessAppt) return null;

              const isEmail = selectedNotifDetail.channel === "Email";
              const recipient = isEmail
                ? (appt.email || (appt as any).clientEmail || selectedNotifDetail.dispatch?.recipient)
                : (appt.phone || selectedNotifDetail.dispatch?.recipient);
              const isMetaBlocked = !isEmail && selectedNotifDetail.dispatch?.errorCode === "131042";

              return (
                <button
                  type="button"
                  className="v2-primary"
                  disabled={retryingNotif || !recipient || isMetaBlocked}
                  onClick={() => void handleResendNotificationModal()}
                  title={
                    !recipient
                      ? isEmail
                        ? "El cliente no tiene correo electrónico registrado"
                        : "El cliente no tiene teléfono registrado"
                      : isMetaBlocked
                        ? "Bloqueado por configuración de facturación en Meta (131042)"
                        : `Reenviar notificación de ${isCancelled ? "cancelación" : "confirmación"} por ${selectedNotifDetail.channel}`
                  }
                >
                  {retryingNotif ? "Enviando…" : "Reenviar notificación del turno"}
                </button>
              );
            })()}
          </div>
        </DialogContent>
      </Dialog>
      {toastState &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className={`kani-v2-toast is-${toastState.variant}`}
            role={toastState.variant === "error" ? "alert" : "status"}
            aria-live={toastState.variant === "error" ? "assertive" : "polite"}
          >
            {toastState.variant === "error" ? (
              <AlertCircle size={16} strokeWidth={2} className="kani-v2-toast-icon" aria-hidden="true" />
            ) : (
              <Check size={16} strokeWidth={2.2} className="kani-v2-toast-icon" aria-hidden="true" />
            )}
            <span className="kani-v2-toast-text">{toastState.text}</span>
          </div>,
          document.body,
        )}
      <div
        className="v2-client-sticky-bar v2-mobile-sticky-cta"
        role="region"
        aria-label="Acciones de turnos"
      >
        <button
          type="button"
          className="v2-primary v2-client-add-btn v2-client-add-btn--mobile"
          onClick={() => setManualDialog({ open: true, mode: "CREATE", appointment: null })}
        >
          <Plus size={17} aria-hidden="true" />
          <span>Agregar turno</span>
        </button>
      </div>
    </main>
  );
}

function formatWhatsAppStatus(dispatch?: NotificationChannelDispatch): string {
  if (!dispatch) return "WhatsApp: Pendiente";
  switch (dispatch.status) {
    case "DELIVERED":
      return "WhatsApp: Entregado";
    case "READ":
      return "WhatsApp: Leído";
    case "PROVIDER_ACCEPTED":
      return "WhatsApp: Aceptado";
    case "SENT":
      return "WhatsApp: Enviado";
    case "FAILED":
      if (dispatch.errorCode === "131042") {
        return "WhatsApp: Error 131042";
      }
      if (dispatch.errorCode === "TEMPLATE_NOT_APPROVED") {
        return "WhatsApp: Plantilla pendiente";
      }
      return `WhatsApp: Error ${dispatch.errorCode || ""}`.trim();
    case "SKIPPED":
      return "WhatsApp: Omitido";
    default:
      return `WhatsApp: ${dispatch.status}`;
  }
}

function formatEmailStatus(dispatch?: NotificationChannelDispatch): string {
  if (!dispatch) return "Email: Pendiente";
  switch (dispatch.status) {
    case "DELIVERED":
      return "Email: Entregado";
    case "SENT":
    case "PROVIDER_ACCEPTED":
      return "Email: Aceptado";
    case "FAILED":
      return "Email: Error";
    case "SKIPPED":
      return "Email: Omitido";
    default:
      return `Email: ${dispatch.status}`;
  }
}

export function formatWhatsAppPhoneDisplay(rawPhone?: string | null): string {
  if (!rawPhone || typeof rawPhone !== "string") return "";
  const trimmed = rawPhone.trim();
  if (!trimmed) return "";
  const digits = trimmed.replace(/\D/g, "");
  const arMatch = /^(?:54)?9?(\d{2})(\d{4})(\d{4})$/.exec(digits);
  if (arMatch) {
    return `+54 9 ${arMatch[1]} ${arMatch[2]}-${arMatch[3]}`;
  }
  const formatted = formatPhoneWithCountryAndWhatsApp(trimmed);
  const withoutFlag = formatted.display.replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, "").trim();
  return withoutFlag || trimmed;
}

export function formatCompactDispatchStatus(dispatch?: NotificationChannelDispatch): string {
  if (!dispatch) return "Sin envío";
  switch (dispatch.status) {
    case "DELIVERED":
      return "Entregado";
    case "READ":
      return "Leído";
    case "SENT":
    case "PROVIDER_ACCEPTED":
      return "Enviado";
    case "PENDING":
    case "PROCESSING":
      return "Pendiente";
    case "FAILED":
      return "Error";
    case "SKIPPED":
      return "Omitido";
    default:
      return "Pendiente";
  }
}

export function translateDispatchError(
  errorCode?: string | null,
  errorDescription?: string | null,
): string | null {
  const code = (errorCode || "").trim().toUpperCase();
  const desc = (errorDescription || "").trim();

  const knownMessages: Record<string, string> = {
    TEMPLATE_NOT_APPROVED: "Plantilla pendiente en Meta",
    "131042": "Configuración de facturación pendiente en Meta (131042)",
    "131026": "El número no pudo recibir el mensaje de WhatsApp",
    MESSAGE_UNDELIVERABLE: "El número no pudo recibir el mensaje de WhatsApp",
    "131047": "Ventana de 24 h vencida; requiere plantilla aprobada",
    "131051": "Tipo de mensaje no compatible con WhatsApp",
    "130472": "El usuario no aceptó los términos actuales de WhatsApp",
    RATE_LIMITED: "Límite temporal de envíos alcanzado; reintentá en unos minutos",
    "130429": "Límite temporal de envíos alcanzado; reintentá en unos minutos",
    INVALID_PHONE: "Número de teléfono inválido o faltante",
    MISSING_PHONE: "Número de teléfono inválido o faltante",
    NO_PHONE: "Número de teléfono inválido o faltante",
    MISSING_EMAIL: "Correo electrónico faltante",
    NO_EMAIL: "Correo electrónico faltante",
    PROVIDER_ERROR: "Error de conexión con el proveedor de mensajería",
    NETWORK_ERROR: "Error de conexión con el proveedor de mensajería",
    UNKNOWN_ERROR: "Error inesperado al enviar la notificación",
  };

  if (code && knownMessages[code]) {
    return knownMessages[code];
  }
  if (desc.toUpperCase().includes("TEMPLATE_NOT_APPROVED")) {
    return "Plantilla pendiente en Meta";
  }
  if (desc && !/^[A-Z0-9_]+$/.test(desc)) {
    return desc;
  }
  if (code) {
    return "No se pudo completar el envío";
  }
  return desc || null;
}

function formatDispatchDetailedStatus(status?: string): string {
  switch (status) {
    case "SENT":
    case "PROVIDER_ACCEPTED":
      return "Aceptado por proveedor (en tránsito)";
    case "DELIVERED":
      return "Entrega confirmada por proveedor";
    case "READ":
      return "Leído";
    case "PROCESSING":
      return "En procesamiento";
    case "PENDING":
      return "Pendiente de despacho";
    case "FAILED":
      return "Error en el envío";
    case "SKIPPED":
      return "Omitido";
    default:
      return status || "Pendiente";
  }
}

function WhatsAppSvgIcon() {
  return (
    <svg className="v2-whatsapp-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
    </svg>
  );
}

function WhatsAppLabel() {
  return (
    <>
      <WhatsAppSvgIcon />
      <span>WhatsApp</span>
    </>
  );
}
