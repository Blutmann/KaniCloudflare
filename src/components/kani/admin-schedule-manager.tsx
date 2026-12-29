import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, ArrowUpDown, CalendarDays, Check, CheckCircle2, Clock3, Plus, SlidersHorizontal, X, XCircle } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  KaniModalClose,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAdminStaff } from "@/lib/kani-admin-context";
import { cn } from "@/lib/utils";
import {
  addCalendarDays,
  businessDateToday,
  dateRangeForSchedulePreset,
  formatAdminFilterDateOrRange,
  formatAdminFilterSingleDate,
  isAdminFilterDateRange,
  schedulePresetLabels,
  schedulePresets,
  type ScheduleDatePreset,
} from "@/lib/kani-mobile-appointments";
import {
  formatCompactQuickbarDate,
  formatCompactQuickbarRange,
  formatLongSpanishDate,
  formatQuickbarBarberCode,
  formatShortDateWithYear,
} from "@/lib/kani-quickbar-format";
import { dateLabel, minutes, formatAdminScheduleDate, type Barber } from "@/lib/kani-model";
import {
  AdminFilterPanel,
  AdminFilterCell,
  AdminFilterDateTrigger,
  AdminV2FiltersPanel,
  AdminV2FilterField,
  AdminV2SectionToolbar,
} from "@/components/kani/v2/shared";
import {
  createAvailabilitySlots,
  readAvailabilityStartsForRange,
  readAvailabilitySlotsForRange,
  updateAvailabilitySlot,
  type AvailabilitySlot,
} from "@/lib/kani-availability";
import { readRealAppointments, type RealAppointment } from "@/lib/kani-appointments";
import { permittedBarberNames } from "@/lib/kani-role-scope";
import { isStaffOperator } from "@/lib/kani-permissions";

const datePresets: ScheduleDatePreset[] = schedulePresets;
export type ScheduleStatusFilter = "ALL" | "AVAILABLE" | "UNAVAILABLE" | "RESERVED";
type ScheduleSlot = AvailabilitySlot & { barberName: Barber; occupied: boolean };
type ScheduleStart = Awaited<ReturnType<typeof readAvailabilityStartsForRange>>[number] & { barberName: Barber };

export const SCHEDULE_QUICKBAR_PERIOD_CYCLE: readonly ScheduleDatePreset[] = [
  "TODAY",
  "TOMORROW",
  "THIS_WEEK",
  "NEXT_14_DAYS",
];

export const SCHEDULE_MODAL_PERIOD_PRESETS: readonly ScheduleDatePreset[] = [
  "NEXT_7_DAYS",
  "NEXT_14_DAYS",
  "NEXT_21_DAYS",
  "THIS_MONTH",
];

export const SCHEDULE_QUICKBAR_STATUS_CYCLE: readonly ScheduleStatusFilter[] = [
  "ALL",
  "AVAILABLE",
  "RESERVED",
  "UNAVAILABLE",
];

export function nextScheduleQuickbarPeriod(current: ScheduleDatePreset): ScheduleDatePreset {
  const idx = SCHEDULE_QUICKBAR_PERIOD_CYCLE.indexOf(current);
  if (idx === -1) return "TODAY";
  return SCHEDULE_QUICKBAR_PERIOD_CYCLE[(idx + 1) % SCHEDULE_QUICKBAR_PERIOD_CYCLE.length] ?? "TODAY";
}

export function scheduleQuickbarPeriodLabel(
  preset: ScheduleDatePreset,
  today: string,
  specificDate: string,
  customEndDate = "",
): string {
  switch (preset) {
    case "TODAY":
      return "Hoy";
    case "TOMORROW":
      return "Mañana";
    case "THIS_WEEK":
      return "Semana";
    case "NEXT_7_DAYS":
      return "7 días";
    case "NEXT_14_DAYS":
      return "14 días";
    case "NEXT_21_DAYS":
      return "21 días";
    case "THIS_MONTH":
      return "Este mes";
    case "SPECIFIC":
      return formatCompactQuickbarDate(specificDate || today, today);
    case "CUSTOM":
      return specificDate && customEndDate
        ? formatCompactQuickbarRange(specificDate, customEndDate, today)
        : "Rango";
    default:
      return schedulePresetLabels[preset] ?? "Hoy";
  }
}

export function scheduleQuickbarPeriodTone(preset: ScheduleDatePreset): "is-cycle" | "is-custom" {
  return SCHEDULE_QUICKBAR_PERIOD_CYCLE.includes(preset) ? "is-cycle" : "is-custom";
}

export function scheduleQuickbarStatusLabel(status: ScheduleStatusFilter): string {
  switch (status) {
    case "AVAILABLE":
      return "Disponibles";
    case "RESERVED":
      return "Reservados";
    case "UNAVAILABLE":
      return "Bloqueados";
    default:
      return "Todos";
  }
}

export function scheduleQuickbarStatusTone(status: ScheduleStatusFilter): string {
  switch (status) {
    case "AVAILABLE":
      return "is-confirmed";
    case "RESERVED":
      return "is-no-show";
    case "UNAVAILABLE":
      return "is-cancelled";
    default:
      return "is-all";
  }
}

export function nextScheduleQuickbarStatus(current: ScheduleStatusFilter): ScheduleStatusFilter {
  const idx = SCHEDULE_QUICKBAR_STATUS_CYCLE.indexOf(current);
  if (idx === -1) return "ALL";
  return SCHEDULE_QUICKBAR_STATUS_CYCLE[(idx + 1) % SCHEDULE_QUICKBAR_STATUS_CYCLE.length] ?? "ALL";
}

export function nextScheduleQuickbarBarberName(
  currentBarberName: string,
  permittedBarbers: string[],
): string {
  if (!permittedBarbers.length) return currentBarberName;
  const idx = permittedBarbers.indexOf(currentBarberName);
  if (idx === -1) return permittedBarbers[0] ?? currentBarberName;
  return (
    permittedBarbers[(idx + 1) % permittedBarbers.length] ??
    permittedBarbers[0] ??
    currentBarberName
  );
}

const SCHEDULE_TIME_OPTIONS = Array.from({ length: 96 }, (_, index) => {
  const totalMinutes = index * 15;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
});

export function defaultSlotEndTime(startTime: string): string {
  const [hours, minutes] = startTime.split(':').map(Number);
  const totalMinutes = (hours * 60 + minutes + 45) % (24 * 60);
  const endHours = Math.floor(totalMinutes / 60);
  const endMinutes = totalMinutes % 60;
  return `${String(endHours).padStart(2, '0')}:${String(endMinutes).padStart(2, '0')}`;
}

export function suggestManualScheduleTimes(params: {
  barberId: string;
  date: string;
  appointments: RealAppointment[];
  existingSlots?: AvailabilitySlot[];
  selectedTime?: string;
  limit?: number;
}): string[] {
  const { barberId, date, appointments, existingSlots = [], selectedTime, limit = 6 } = params;
  if (!barberId || !date) return [];

  const activeIntervals = appointments
    .filter((apt) => apt.barberId === barberId && apt.date === date && apt.statusCode !== "CANCELLED")
    .map((apt) => {
      const start = minutes(apt.time);
      let end = apt.endTime
        ? minutes(apt.endTime)
        : apt.serviceDuration
          ? start + apt.serviceDuration
          : start + 45;
      if (apt.endTime && end <= start) end += 24 * 60;
      return { start, end };
    });

  const availableSlotIntervals = existingSlots
    .filter((slot) => slot.barber_id === barberId && slot.slot_date === date && slot.status === "AVAILABLE")
    .map((slot) => {
      const start = minutes(slot.start_time.slice(0, 5));
      let end = minutes(slot.end_time.slice(0, 5));
      if (end <= start) end += 24 * 60;
      return { start, end };
    });

  const selectedMinutes = selectedTime ? minutes(selectedTime) : null;
  const conflictingApt =
    selectedMinutes !== null
      ? activeIntervals.find(
          (interval) => selectedMinutes < interval.end && interval.start < selectedMinutes + 45,
        )
      : undefined;

  const earliestActivity = [...activeIntervals, ...availableSlotIntervals].reduce<number | null>(
    (min, item) => (min === null || item.start < min ? item.start : min),
    null,
  );

  const scanStart = conflictingApt
    ? conflictingApt.end
    : earliestActivity !== null
      ? earliestActivity
      : 10 * 60;

  const suggestions: string[] = [];
  for (let start = Math.max(8 * 60, scanStart); start <= 22 * 60 + 30; start += 15) {
    const end = start + 45;
    const hitsApt = activeIntervals.some((item) => start < item.end && item.start < end);
    if (hitsApt) continue;
    const hitsSlot = availableSlotIntervals.some((item) => start < item.end && item.start < end);
    if (hitsSlot) continue;

    const hh = String(Math.floor(start / 60)).padStart(2, "0");
    const mm = String(start % 60).padStart(2, "0");
    suggestions.push(`${hh}:${mm}`);
    if (suggestions.length >= limit) break;
  }

  return suggestions;
}

function errorMessage(cause: unknown, mode: "add" | "modify" = "modify") {
  const error = cause as { code?: unknown; message?: unknown; details?: unknown } | null;
  const message = [
    cause instanceof Error ? cause.message : "",
    typeof error?.message === "string" ? error.message : "",
    typeof error?.details === "string" ? error.details : "",
    typeof error?.code === "string" ? error.code : "",
  ].join(" ");
  if (message.includes("AVAILABILITY_APPOINTMENT_CONFLICT")) {
    const match = message.match(/AVAILABILITY_APPOINTMENT_CONFLICT:([^:]+):(\d{2}:\d{2}):(\d{2}:\d{2})/);
    if (match) {
      return mode === "add"
        ? `No se puede agregar esta franja porque ${match[1]} tiene un turno reservado de ${match[2]} a ${match[3]}.`
        : `No se puede modificar esta franja porque ${match[1]} tiene un turno reservado de ${match[2]} a ${match[3]}.`;
    }
    return mode === "add"
      ? "No se puede agregar esta franja porque tiene un turno reservado asociado."
      : "No se puede modificar esta franja porque tiene un turno reservado asociado.";
  }
  if (message.includes("AVAILABILITY_AVAILABLE_OVERLAP")) {
    const match = message.match(/AVAILABILITY_AVAILABLE_OVERLAP:(\d{2}:\d{2}):(\d{2}:\d{2})/);
    if (match) {
      return `No se puede reactivar esta franja porque ya hay un horario activo de ${match[1]} a ${match[2]}. Desactivalo primero.`;
    }
    return "No se puede reactivar esta franja porque se superpone con otro horario activo.";
  }
  if (message.includes("AVAILABILITY_OVERLAP") || message.includes("AVAILABILITY_BLOCKED_START"))
    return "Ese inicio está dentro de un bloqueo existente.";
  if (message.includes("AVAILABILITY_DATE_INVALID"))
    return "Elegí una fecha igual o posterior a hoy para habilitar disponibilidad.";
  if (message.includes("START_TIME_INVALID") || message.includes("START_TIME_NOT_ALLOWED"))
    return "Elegí un horario válido entre las 00:00 y las 23:45 (intervalos de 15 minutos).";
  if (message.includes("END_TIME_INVALID") || message.includes("AVAILABILITY_INTERVAL_INVALID"))
    return "No se pudo calcular una ventana válida para ese inicio.";
  if (message.includes("BARBER_NOT_FOUND"))
    return "No se encontró el barbero seleccionado.";
  if (message.includes("DATE_REQUIRED"))
    return "Elegí al menos una fecha.";
  if (message.includes("AVAILABILITY_NOT_ALLOWED"))
    return "No tenés permiso para modificar esa agenda.";
  if (message.includes("INTERNAL_NOTE_TOO_LONG"))
    return "El comentario no puede superar los 500 caracteres.";
  return message || "No se pudo completar la operación.";
}

function overlaps(slot: AvailabilitySlot, appointment: RealAppointment) {
  if (
    appointment.statusCode === "CANCELLED" ||
    slot.barber_id !== appointment.barberId ||
    slot.slot_date !== appointment.date
  )
    return false;
  const slotStart = minutes(slot.start_time.slice(0, 5));
  const slotEnd =
    slot.end_time.slice(0, 5) <= slot.start_time.slice(0, 5)
      ? minutes(slot.end_time.slice(0, 5)) + 24 * 60
      : minutes(slot.end_time.slice(0, 5));
  const appointmentStart = minutes(appointment.time);
  let appointmentEnd = appointment.endTime
    ? minutes(appointment.endTime)
    : appointment.serviceDuration
      ? appointmentStart + appointment.serviceDuration
      : appointmentStart + 45;
  if (appointment.endTime && appointmentEnd <= appointmentStart) {
    appointmentEnd += 24 * 60;
  }
  return slotStart < appointmentEnd && appointmentStart < slotEnd;
}

type DayToggleModalState =
  | {
      mode: "CONFIRM_DISABLE" | "CONFIRM_ENABLE";
      date: string;
      barberId: string;
      barberName: string;
    }
  | {
      mode: "BLOCKED_BY_APPOINTMENTS";
      date: string;
      barberId: string;
      barberName: string;
      appointments: RealAppointment[];
    };

export function AdminScheduleManager() {
  const { profile, barbers: permittedRows, refreshCount, setIsRefreshing } = useAdminStaff();
  const permittedBarbers = useMemo(
    () => permittedBarberNames(profile, permittedRows),
    [permittedRows, profile],
  );
  const barberById = useMemo(
    () => new Map(permittedRows.map((row) => [row.id, row])),
    [permittedRows],
  );
  const ownBarberId = profile.role === "BARBER" ? profile.barber_id : null;
  const [businessToday, setBusinessToday] = useState(() => businessDateToday());
  const [datePreset, setDatePreset] = useState<ScheduleDatePreset>("TODAY");
  const [specificDate, setSpecificDate] = useState(() => businessDateToday());
  const [customEndDate, setCustomEndDate] = useState(() => businessDateToday());
  const [barberFilter, setBarberFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("ALL");
  const [dateModalOpen, setDateModalOpen] = useState(false);
  const [dateModalTab, setDateModalTab] = useState<"DATE" | "RANGE" | "PERIOD">("DATE");
  const [draftSpecificDate, setDraftSpecificDate] = useState(() => businessDateToday());
  const [draftRangeStart, setDraftRangeStart] = useState(() => businessDateToday());
  const [draftRangeEnd, setDraftRangeEnd] = useState(() => businessDateToday());
  const [draftModalPreset, setDraftModalPreset] = useState<ScheduleDatePreset | null>(null);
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
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);
  const [appointments, setAppointments] = useState<RealAppointment[]>([]);
  const [validStarts, setValidStarts] = useState<ScheduleStart[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [daySavingDate, setDaySavingDate] = useState<string | null>(null);
  const [dayToggleModal, setDayToggleModal] = useState<DayToggleModalState | null>(null);
  const [dayToggleError, setDayToggleError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualDate, setManualDate] = useState(() => businessDateToday());
  const [manualBarberId, setManualBarberId] = useState(
    () => ownBarberId ?? permittedRows[0]?.id ?? "",
  );
  const [manualTime, setManualTime] = useState("10:00");
  const [manualError, setManualError] = useState("");
  const [manualChecking, setManualChecking] = useState(false);
  const [checkingNotice, setCheckingNotice] = useState(false);
  const [manualAppointments, setManualAppointments] = useState<RealAppointment[]>([]);
  const [manualDaySlots, setManualDaySlots] = useState<AvailabilitySlot[]>([]);
  const [selectedSuggestionTime, setSelectedSuggestionTime] = useState<string | null>(null);
  const validationIdRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const [toastState, setToastState] = useState<{
    text: string;
    variant: "success" | "error";
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showToast(text: string, variant: "success" | "error" = "success") {
    setToastState({ text, variant });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastState(null);
      toastTimerRef.current = null;
    }, 3500);
  }

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!manualOpen || !manualBarberId || !manualDate) {
      setManualDaySlots([]);
      return;
    }
    let cancelled = false;
    readAvailabilitySlotsForRange(manualBarberId, { from: manualDate, to: manualDate })
      .then((rows) => {
        if (!cancelled) setManualDaySlots(rows);
      })
      .catch(() => {
        if (!cancelled) setManualDaySlots([]);
      });
    return () => {
      cancelled = true;
    };
  }, [manualOpen, manualBarberId, manualDate]);

  useEffect(() => {
    if (!manualOpen) {
      setManualError("");
      setManualChecking(false);
      setCheckingNotice(false);
      return;
    }

    if (!manualBarberId || !manualDate || !manualTime) {
      setManualError("");
      setManualChecking(false);
      setCheckingNotice(false);
      return;
    }

    const currentReqId = ++validationIdRef.current;
    setManualChecking(true);
    setManualError("");

    const timer = window.setTimeout(() => {
      if (validationIdRef.current === currentReqId) {
        setCheckingNotice(true);
      }
    }, 150);

    const endTime = defaultSlotEndTime(manualTime);
    const candidateSlot: AvailabilitySlot = {
      id: "manual-candidate",
      barber_id: manualBarberId,
      slot_date: manualDate,
      start_time: `${manualTime}:00`,
      end_time: `${endTime}:00`,
      status: "AVAILABLE",
      is_manual: true,
    };

    readRealAppointments()
      .then((fetchedAppointments) => {
        if (validationIdRef.current !== currentReqId) return;
        setManualAppointments(fetchedAppointments);
        const conflict = fetchedAppointments.find((apt) => overlaps(candidateSlot, apt));
        if (conflict) {
          const barberName = barberById.get(manualBarberId)?.name ?? conflict.barber ?? "El barbero";
          const conflictStart = conflict.time;
          const conflictEnd = conflict.endTime || defaultSlotEndTime(conflict.time);
          setManualError(
            `No se puede agregar esta franja porque ${barberName} tiene un turno reservado de ${conflictStart} a ${conflictEnd}.`
          );
        } else {
          setManualError("");
        }
      })
      .catch((cause) => {
        if (validationIdRef.current !== currentReqId) return;
        console.warn("Error en prevalidación de disponibilidad:", cause);
      })
      .finally(() => {
        if (validationIdRef.current === currentReqId) {
          window.clearTimeout(timer);
          setCheckingNotice(false);
          setManualChecking(false);
        }
      });

    return () => {
      window.clearTimeout(timer);
    };
  }, [manualOpen, manualBarberId, manualDate, manualTime, barberById]);

  const manualSuggestions = useMemo(
    () =>
      suggestManualScheduleTimes({
        barberId: manualBarberId,
        date: manualDate,
        appointments: manualAppointments.length ? manualAppointments : appointments,
        existingSlots: manualDaySlots.length ? manualDaySlots : slots,
        selectedTime: manualTime,
        limit: 4,
      }),
    [appointments, manualAppointments, manualBarberId, manualDate, manualDaySlots, manualTime, slots],
  );

  useEffect(() => {
    if (profile.role === "BARBER") {
      setBarberFilter(permittedBarbers[0] ?? "");
      setManualBarberId(ownBarberId ?? "");
    } else {
      if (!permittedRows.some((row) => row.name === barberFilter))
        setBarberFilter(permittedRows[0]?.name ?? "");
      if (!permittedRows.some((row) => row.id === manualBarberId))
        setManualBarberId(permittedRows[0]?.id ?? "");
    }
  }, [barberFilter, manualBarberId, ownBarberId, permittedBarbers, permittedRows, profile.role]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = businessDateToday();
      setBusinessToday((current) => (current === next ? current : next));
      setManualDate((current) => (current < next ? next : current));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const dateRange = useMemo(
    () => dateRangeForSchedulePreset(datePreset, businessToday, specificDate, customEndDate),
    [businessToday, customEndDate, datePreset, specificDate],
  );
  const selectedRows = useMemo(() => {
    if (profile.role === "BARBER")
      return ownBarberId ? permittedRows.filter((row) => row.id === ownBarberId) : [];
    return permittedRows.filter((row) => row.name === barberFilter);
  }, [barberFilter, ownBarberId, permittedRows, profile.role]);

  async function loadSlots(options?: { silent?: boolean }) {
    const isSilent = options?.silent === true && hasLoadedOnceRef.current;
    if (!isSilent) {
      setLoading(true);
      setError("");
    }
    setIsRefreshing(true);
    try {
      const [slotRows, starts, fetchedAppointments] = await Promise.all([
        Promise.all(
          selectedRows.map((row) => readAvailabilitySlotsForRange(row.id, dateRange)),
        ).then((rows) => rows.flat()),
        Promise.all(
          selectedRows.map((row) => readAvailabilityStartsForRange(row.id, dateRange)),
        ).then((rows) => rows.flat()),
        readRealAppointments(),
      ]);
      const nextSlots = slotRows
        .map((slot) => ({
          ...slot,
          barberName: (barberById.get(slot.barber_id)?.name ?? "Barbero") as Barber,
          occupied: fetchedAppointments.some((appointment) => overlaps(slot, appointment)),
        }))
        .sort((a, b) =>
          `${a.slot_date}${a.start_time}`.localeCompare(`${b.slot_date}${b.start_time}`),
        );
      setSlots(nextSlots);
      setAppointments(fetchedAppointments);
      setValidStarts(
        starts
          .map((start) => ({
            ...start,
            barberName: (barberById.get(start.barber_id)?.name ?? "Barbero") as Barber,
          }))
          .sort((a, b) => `${a.slot_date}${a.start_time}`.localeCompare(`${b.slot_date}${b.start_time}`)),
      );
      hasLoadedOnceRef.current = true;
    } catch (cause) {
      const msg = errorMessage(cause);
      if (!isSilent) {
        setSlots([]);
        setAppointments([]);
        setValidStarts([]);
      } else {
        showToast(msg, "error");
      }
      setError(msg);
    } finally {
      if (!isSilent) setLoading(false);
      setIsRefreshing(false);
    }
  }

  function activeAppointmentsForDay(
    date: string,
    barberId: string,
    source: RealAppointment[] = appointments,
  ): RealAppointment[] {
    return source
      .filter(
        (apt) =>
          apt.barberId === barberId &&
          apt.date === date &&
          apt.statusCode !== "CANCELLED",
      )
      .sort((a, b) => a.time.localeCompare(b.time));
  }

  function handleDayToggleClick(date: string) {
    const daySlots = slots.filter((slot) => slot.slot_date === date);
    if (daySlots.length === 0) return;
    const targetBarberId = daySlots[0]?.barber_id ?? selectedRows[0]?.id ?? "";
    if (!targetBarberId) return;
    const targetBarberName =
      daySlots[0]?.barberName ??
      barberById.get(targetBarberId)?.name ??
      selectedRows[0]?.name ??
      "Barbero";
    const isDayActive = daySlots.some(
      (slot) => slot.status === "AVAILABLE" || slot.occupied,
    );
    setDayToggleError("");
    if (isDayActive) {
      const dayAppointments = activeAppointmentsForDay(date, targetBarberId);
      if (dayAppointments.length > 0) {
        setDayToggleModal({
          mode: "BLOCKED_BY_APPOINTMENTS",
          date,
          barberId: targetBarberId,
          barberName: targetBarberName,
          appointments: dayAppointments,
        });
        return;
      }
      setDayToggleModal({
        mode: "CONFIRM_DISABLE",
        date,
        barberId: targetBarberId,
        barberName: targetBarberName,
      });
      return;
    }
    setDayToggleModal({
      mode: "CONFIRM_ENABLE",
      date,
      barberId: targetBarberId,
      barberName: targetBarberName,
    });
  }

  async function confirmDayToggle() {
    if (!dayToggleModal || dayToggleModal.mode === "BLOCKED_BY_APPOINTMENTS") return;
    const { mode, date, barberId, barberName } = dayToggleModal;
    const nextStatus: AvailabilitySlot["status"] =
      mode === "CONFIRM_DISABLE" ? "UNAVAILABLE" : "AVAILABLE";

    setDaySavingDate(date);
    setDayToggleError("");
    setError("");
    setNotice("");

    try {
      if (nextStatus === "UNAVAILABLE") {
        const freshAppointments = await readRealAppointments();
        setAppointments(freshAppointments);
        const dayAppointments = activeAppointmentsForDay(date, barberId, freshAppointments);
        if (dayAppointments.length > 0) {
          setDayToggleModal({
            mode: "BLOCKED_BY_APPOINTMENTS",
            date,
            barberId,
            barberName,
            appointments: dayAppointments,
          });
          void loadSlots({ silent: true });
          return;
        }
      }

      const targetSlots = slots.filter(
        (slot) =>
          slot.slot_date === date &&
          slot.barber_id === barberId &&
          slot.status !== nextStatus,
      );

      if (targetSlots.length > 0) {
        const results = await Promise.allSettled(
          targetSlots.map((slot) =>
            updateAvailabilitySlot({
              id: slot.id,
              barberId: slot.barber_id,
              status: nextStatus,
              internalNote: slot.internal_note ?? null,
            }),
          ),
        );
        const updatedById = new Map<string, AvailabilitySlot>();
        let firstRejection: unknown = null;
        for (const result of results) {
          if (result.status === "fulfilled") {
            updatedById.set(result.value.id, result.value);
          } else if (!firstRejection) {
            firstRejection = result.reason;
          }
        }
        if (updatedById.size > 0) {
          setSlots((current) =>
            current.map((currentSlot) => {
              const updated = updatedById.get(currentSlot.id);
              return updated
                ? { ...updated, barberName: currentSlot.barberName, occupied: currentSlot.occupied }
                : currentSlot;
            }),
          );
        }
        if (firstRejection) {
          void loadSlots({ silent: true });
          throw firstRejection;
        }
      }

      setDayToggleModal(null);
      void loadSlots({ silent: true });
      const msg =
        nextStatus === "UNAVAILABLE"
          ? `${barberName} · ${formatAdminScheduleDate(date)} desactivado.`
          : `${barberName} · ${formatAdminScheduleDate(date)} activado.`;
      setNotice(msg);
      showToast(msg, "success");
    } catch (cause) {
      const msg = errorMessage(cause);
      setDayToggleError(msg);
      showToast(msg, "error");
    } finally {
      setDaySavingDate(null);
    }
  }

  function renderDayToggle(date: string) {
    const daySlots = slots.filter((slot) => slot.slot_date === date);
    if (daySlots.length === 0) return null;
    const isDayActive = daySlots.some(
      (slot) => slot.status === "AVAILABLE" || slot.occupied,
    );
    const isDayBusy = daySavingDate === date;
    const formattedDate = formatAdminScheduleDate(date);

    return (
      <div
        className={cn(
          "v2-day-toggle-wrap",
          isDayActive ? "is-on" : "is-off",
          isDayBusy && "is-busy",
        )}
      >
        <button
          type="button"
          role="switch"
          aria-checked={isDayActive}
          aria-label={
            isDayActive
              ? `Día activo (${formattedDate}). Tocar para desactivar el día completo`
              : `Día inactivo (${formattedDate}). Tocar para activar el día completo`
          }
          title={isDayActive ? "Desactivar día completo" : "Activar día completo"}
          disabled={isDayBusy || savingId !== null}
          className={cn("v2-day-toggle-switch", isDayActive && "is-checked")}
          onClick={() => handleDayToggleClick(date)}
        >
          <span className="v2-day-toggle-thumb" aria-hidden="true" />
        </button>
        <span className="v2-day-toggle-label" aria-hidden="true">
          {isDayActive ? "Activo" : "Inactivo"}
        </span>
      </div>
    );
  }

  useEffect(() => {
    void loadSlots();
  }, [dateRange, selectedRows]);

  useEffect(() => {
    if (refreshCount > 0) void loadSlots({ silent: true });
  }, [refreshCount]);

  function selectPreset(next: ScheduleDatePreset) {
    setSpecificDate(
      next === "TOMORROW"
        ? addCalendarDays(businessToday, 1)
        : next === "SPECIFIC" || next === "CUSTOM"
          ? specificDate || businessToday
          : businessToday,
    );
    if (next === "CUSTOM") {
      const nextStart = specificDate && specificDate >= businessToday ? specificDate : businessToday;
      setCustomEndDate((current) => (current && current >= nextStart ? current : nextStart));
    }
    setDatePreset(next);
  }

  function selectSpecificDate(next: string) {
    setSpecificDate(next && next >= businessToday ? next : businessToday);
    setDatePreset("SPECIFIC");
  }

  function selectCustomRange(start: string, end: string) {
    const clampedStart = start && start >= businessToday ? start : businessToday;
    const clampedEnd = end && end >= clampedStart ? end : clampedStart;
    setSpecificDate(clampedStart);
    setCustomEndDate(clampedEnd);
    setDatePreset("CUSTOM");
  }

  async function saveSlot(slot: ScheduleSlot, nextStatus: AvailabilitySlot["status"]) {
    if (slot.occupied) {
      const msg = "No se puede modificar un horario que ya tiene una reserva activa.";
      setError(msg);
      showToast(msg, "error");
      return;
    }
    setSavingId(slot.id);
    setError("");
    setNotice("");
    try {
      const updated = await updateAvailabilitySlot({
        id: slot.id,
        barberId: slot.barber_id,
        status: nextStatus,
        internalNote: slot.internal_note,
      });
      setSlots((current) =>
        current.map((currentSlot) =>
          currentSlot.id === updated.id
            ? { ...updated, barberName: slot.barberName, occupied: slot.occupied }
            : currentSlot,
        ),
      );
      void loadSlots({ silent: true });
      const msg = `${slot.barberName} · ${updated.start_time.slice(0, 5)} actualizado.`;
      setNotice(msg);
      showToast(msg, "success");
    } catch (cause) {
      const msg = errorMessage(cause);
      setError(msg);
      showToast(msg, "error");
    } finally {
      setSavingId(null);
    }
  }

  async function saveManualSlot() {
    if (!manualBarberId || !manualDate || !manualTime) return;
    if (manualChecking || manualError) return;
    setSavingId("manual");
    setManualError("");
    setNotice("");
    try {
      const endTime = defaultSlotEndTime(manualTime);
      const created = await createAvailabilitySlots({
        barberId: manualBarberId,
        dates: [manualDate],
        startTime: manualTime,
        endTime,
      });
      setManualOpen(false);
      await loadSlots({ silent: true });
      const barberName = barberById.get(manualBarberId)?.name ?? "Agenda";
      const msg =
        created.length > 0
          ? `${barberName} · disponibilidad guardada (${manualTime} a ${endTime}).`
          : "Ese intervalo ya estaba cubierto; no se creó un duplicado.";
      setNotice(msg);
      showToast(msg, "success");
    } catch (cause) {
      setManualError(errorMessage(cause, "add"));
    } finally {
      setSavingId(null);
    }
  }

  function openManualDialog(date: string, barberId?: string) {
    validationIdRef.current += 1;
    setManualError("");
    setManualChecking(false);
    setCheckingNotice(false);
    setManualDate(date || specificDate || businessToday);
    setManualTime("10:00");
    setSelectedSuggestionTime(null);
    const contextualBarberId = barberId ?? selectedRows[0]?.id;
    if (contextualBarberId && permittedRows.some((row) => row.id === contextualBarberId))
      setManualBarberId(contextualBarberId);
    setManualOpen(true);
  }

  const filteredSlots = useMemo(() => {
    if (statusFilter === "ALL") return slots;
    if (statusFilter === "AVAILABLE") return slots.filter((slot) => !slot.occupied && slot.status === "AVAILABLE");
    if (statusFilter === "UNAVAILABLE") return slots.filter((slot) => !slot.occupied && slot.status !== "AVAILABLE");
    if (statusFilter === "RESERVED") return slots.filter((slot) => slot.occupied);
    return slots;
  }, [slots, statusFilter]);

  const groupedSlots = useMemo(() => {
    const groups = new Map<string, ScheduleSlot[]>();
    filteredSlots.forEach((slot) =>
      groups.set(slot.slot_date, [...(groups.get(slot.slot_date) ?? []), slot]),
    );
    return [...groups.entries()];
  }, [filteredSlots]);

  const showBarberToggle = isStaffOperator(profile.role);
  const periodQuickLabel = scheduleQuickbarPeriodLabel(
    datePreset,
    businessToday,
    specificDate,
    customEndDate,
  );
  const isCustomDateActive = !SCHEDULE_QUICKBAR_PERIOD_CYCLE.includes(datePreset);
  const isDraftRangeInvalid = Boolean(
    draftRangeStart && draftRangeEnd && draftRangeEnd < draftRangeStart,
  );
  const isDraftRangePast = Boolean(
    (draftRangeStart && draftRangeStart < businessToday) ||
      (draftRangeEnd && draftRangeEnd < businessToday),
  );
  const activeBarberRow =
    permittedRows.find((row) => row.name === barberFilter) ?? permittedRows[0];
  const barberQuickInfo = formatQuickbarBarberCode(activeBarberRow?.id ?? "", permittedRows);

  function openDateModal() {
    setDraftSpecificDate(
      specificDate && specificDate >= businessToday ? specificDate : businessToday,
    );
    const initialStart =
      datePreset === "CUSTOM"
        ? specificDate && specificDate >= businessToday
          ? specificDate
          : businessToday
        : dateRange?.start && dateRange.start >= businessToday
          ? dateRange.start
          : businessToday;
    const initialEnd =
      datePreset === "CUSTOM"
        ? customEndDate && customEndDate >= initialStart
          ? customEndDate
          : initialStart
        : dateRange?.end && dateRange.end >= initialStart
          ? dateRange.end
          : initialStart;
    setDraftRangeStart(initialStart);
    setDraftRangeEnd(initialEnd);
    if (SCHEDULE_MODAL_PERIOD_PRESETS.includes(datePreset)) {
      setDraftModalPreset(datePreset);
      setDateModalTab("PERIOD");
    } else if (datePreset === "CUSTOM") {
      setDraftModalPreset(null);
      setDateModalTab("RANGE");
    } else {
      setDraftModalPreset(null);
      setDateModalTab("DATE");
    }
    setDateModalOpen(true);
  }

  function handleApplyModalDate() {
    if (!draftSpecificDate || draftSpecificDate < businessToday) return;
    selectSpecificDate(draftSpecificDate);
    setDateModalOpen(false);
  }

  function handleApplyModalRange() {
    if (!draftRangeStart || !draftRangeEnd || isDraftRangeInvalid || isDraftRangePast) return;
    selectCustomRange(draftRangeStart, draftRangeEnd);
    setDateModalOpen(false);
  }

  function handleApplyModalPreset() {
    if (!draftModalPreset) return;
    selectPreset(draftModalPreset);
    setDateModalOpen(false);
  }

  return (
    <>
      {/* 1. Card unificada de Filtros y Estados de horarios */}
      <AdminFilterPanel
        ariaLabel="Filtros de horarios"
        className="v2-turnos-filter-panel v2-horarios-filter-panel"
        mobileExpanded={false}
        mobileQuickBarClassName={showBarberToggle ? undefined : "is-barber-only"}
        mobileQuickBar={
          <>
            <button
              type="button"
              className={`v2-quickbar-date-btn${isCustomDateActive ? " is-active" : ""}`}
              aria-label="Elegir fecha o período"
              aria-expanded={dateModalOpen}
              aria-haspopup="dialog"
              title="Elegir fecha o período"
              onClick={openDateModal}
            >
              <CalendarDays size={16} aria-hidden="true" />
              {isCustomDateActive && <span className="v2-quickbar-date-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-period-toggle ${scheduleQuickbarPeriodTone(datePreset)}`}
              data-period-value={datePreset}
              aria-label={`Período: ${periodQuickLabel}. Tocar para cambiar`}
              title={`Período: ${periodQuickLabel} (tocar para cambiar)`}
              onClick={() => selectPreset(nextScheduleQuickbarPeriod(datePreset))}
            >
              <span className="v2-quickbar-toggle-label">{periodQuickLabel}</span>
            </button>
            <button
              type="button"
              className={`v2-quickbar-toggle v2-quickbar-status-toggle ${scheduleQuickbarStatusTone(statusFilter)}`}
              data-status-value={statusFilter}
              aria-label={`Estado: ${scheduleQuickbarStatusLabel(statusFilter)}. Tocar para cambiar`}
              title={`Estado: ${scheduleQuickbarStatusLabel(statusFilter)} (tocar para cambiar)`}
              onClick={() => setStatusFilter((prev) => nextScheduleQuickbarStatus(prev))}
            >
              <ArrowUpDown size={12} className="v2-quickbar-status-icon" aria-hidden="true" />
              <span className="v2-quickbar-status-label">
                {scheduleQuickbarStatusLabel(statusFilter)}
              </span>
            </button>
            {showBarberToggle && (
              <button
                type="button"
                className="v2-quickbar-barber-toggle"
                data-barber-name={barberFilter}
                aria-label={`Barbero activo: ${barberQuickInfo.fullName}. Tocar para cambiar`}
                title={barberQuickInfo.fullName}
                onClick={() =>
                  setBarberFilter((prev) =>
                    nextScheduleQuickbarBarberName(prev, permittedBarbers),
                  )
                }
              >
                {barberQuickInfo.shortLabel}
              </button>
            )}
          </>
        }
      >
        {/* 1. Período */}
        <AdminFilterCell label="Período" htmlFor="schedule-date-preset">
          <select
            id="schedule-date-preset"
            value={datePreset}
            onChange={(event) => selectPreset(event.target.value as ScheduleDatePreset)}
          >
            {datePresets.map((preset) => (
              <option key={preset} value={preset}>
                {schedulePresetLabels[preset]}
              </option>
            ))}
          </select>
        </AdminFilterCell>

        {/* 2. Fecha / Rango */}
        <AdminFilterCell
          label={isAdminFilterDateRange(dateRange?.start, dateRange?.end) ? "Rango" : "Fecha"}
          htmlFor="schedule-specific-date"
        >
          <AdminFilterDateTrigger
            id="schedule-specific-date"
            min={businessToday}
            value={specificDate}
            isRange={isAdminFilterDateRange(dateRange?.start, dateRange?.end)}
            displayText={
              dateRange
                ? formatAdminFilterDateOrRange(dateRange.start, dateRange.end)
                : formatAdminFilterSingleDate(specificDate || businessToday)
            }
            onChange={selectSpecificDate}
          />
        </AdminFilterCell>

        {/* 3. Barbero */}
        <AdminFilterCell label="Barbero" htmlFor="schedule-barber-filter">
          {showBarberToggle ? (
            <select
              id="schedule-barber-filter"
              value={barberFilter}
              onChange={(event) => setBarberFilter(event.target.value)}
            >
              {permittedBarbers.map((barber) => (
                <option key={barber} value={barber}>
                  {barber}
                </option>
              ))}
            </select>
          ) : (
            <output id="schedule-barber-filter">
              {permittedBarbers[0] ?? "Tu agenda"}
            </output>
          )}
        </AdminFilterCell>

        {/* 4. Estado (Desktop: Fila 1 Col 4) */}
        <AdminFilterCell label="Estado" htmlFor="schedule-status-filter">
          <select
            id="schedule-status-filter"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as ScheduleStatusFilter)}
          >
            <option value="ALL">Todos</option>
            <option value="AVAILABLE">Disponible</option>
            <option value="UNAVAILABLE">No disponible</option>
            <option value="RESERVED">Reservado</option>
          </select>
        </AdminFilterCell>
      </AdminFilterPanel>

      <Dialog open={dateModalOpen} onOpenChange={setDateModalOpen}>
        <DialogContent
          className="v2-dialog v2-turnos-date-dialog v2-horarios-date-dialog"
          transitionMode="container-transform"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogTitle>Elegir fecha o período</DialogTitle>
          <DialogDescription className="sr-only">
            Seleccioná un día puntual desde hoy en adelante, un rango personalizado o un período predefinido.
          </DialogDescription>

          <div
            className="v2-turnos-date-tabs"
            role="tablist"
            aria-label="Tipo de selección de fecha en horarios"
          >
            <button
              type="button"
              role="tab"
              id="v2-horarios-tab-date"
              aria-selected={dateModalTab === "DATE"}
              aria-controls="v2-horarios-panel-date"
              className={`v2-turnos-date-tab${dateModalTab === "DATE" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("DATE")}
            >
              Fecha
            </button>
            <button
              type="button"
              role="tab"
              id="v2-horarios-tab-range"
              aria-selected={dateModalTab === "RANGE"}
              aria-controls="v2-horarios-panel-range"
              className={`v2-turnos-date-tab${dateModalTab === "RANGE" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("RANGE")}
            >
              Rango
            </button>
            <button
              type="button"
              role="tab"
              id="v2-horarios-tab-period"
              aria-selected={dateModalTab === "PERIOD"}
              aria-controls="v2-horarios-panel-period"
              className={`v2-turnos-date-tab${dateModalTab === "PERIOD" ? " is-active" : ""}`}
              onClick={() => setDateModalTab("PERIOD")}
            >
              Período
            </button>
          </div>

          {dateModalTab === "DATE" && (
            <div
              id="v2-horarios-panel-date"
              role="tabpanel"
              aria-labelledby="v2-horarios-tab-date"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-reschedule-date-trigger">
                  <span className="v2-reschedule-date-display">
                    {draftSpecificDate ? formatLongSpanishDate(draftSpecificDate) : "Seleccionar día"}
                  </span>
                  <CalendarDays size={16} className="v2-reschedule-date-icon" aria-hidden="true" />
                  <input
                    id="schedule-modal-date"
                    type="date"
                    min={businessToday}
                    aria-label="Día puntual"
                    className="v2-reschedule-date-native"
                    value={draftSpecificDate}
                    onClick={(e) => {
                      try {
                        (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                      } catch {
                        // Fallback al comportamiento nativo
                      }
                    }}
                    onChange={(e) => setDraftSpecificDate(e.target.value)}
                  />
                </div>
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={!draftSpecificDate || draftSpecificDate < businessToday}
                onClick={handleApplyModalDate}
              >
                Ver este día
              </button>
            </div>
          )}

          {dateModalTab === "RANGE" && (
            <div
              id="v2-horarios-panel-range"
              role="tabpanel"
              aria-labelledby="v2-horarios-tab-range"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-turnos-date-range-grid">
                  <div className="v2-turnos-date-range-field">
                    <label htmlFor="schedule-modal-range-start">Fecha desde</label>
                    <div className="v2-reschedule-date-trigger v2-turnos-date-range-trigger">
                      <span className="v2-reschedule-date-display">
                        {draftRangeStart ? formatShortDateWithYear(draftRangeStart) : "Desde"}
                      </span>
                      <CalendarDays size={14} className="v2-reschedule-date-icon" aria-hidden="true" />
                      <input
                        id="schedule-modal-range-start"
                        type="date"
                        min={businessToday}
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
                    <label htmlFor="schedule-modal-range-end">Fecha hasta</label>
                    <div className="v2-reschedule-date-trigger v2-turnos-date-range-trigger">
                      <span className="v2-reschedule-date-display">
                        {draftRangeEnd ? formatShortDateWithYear(draftRangeEnd) : "Hasta"}
                      </span>
                      <CalendarDays size={14} className="v2-reschedule-date-icon" aria-hidden="true" />
                      <input
                        id="schedule-modal-range-end"
                        type="date"
                        min={draftRangeStart && draftRangeStart >= businessToday ? draftRangeStart : businessToday}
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
                disabled={isDraftRangeInvalid || isDraftRangePast || !draftRangeStart || !draftRangeEnd}
                onClick={handleApplyModalRange}
              >
                Aplicar rango
              </button>
            </div>
          )}

          {dateModalTab === "PERIOD" && (
            <div
              id="v2-horarios-panel-period"
              role="tabpanel"
              aria-labelledby="v2-horarios-tab-period"
              className="v2-turnos-date-panel"
            >
              <div className="v2-turnos-date-section">
                <div className="v2-turnos-date-months-grid">
                  {SCHEDULE_MODAL_PERIOD_PRESETS.map((preset) => {
                    const isActivePreset = draftModalPreset === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={`v2-turnos-date-month-btn${isActivePreset ? " is-active" : ""}`}
                        aria-pressed={isActivePreset}
                        onClick={() => setDraftModalPreset(preset)}
                      >
                        {schedulePresetLabels[preset]}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                className="v2-primary v2-turnos-date-apply-btn"
                disabled={!draftModalPreset}
                onClick={handleApplyModalPreset}
              >
                Aplicar período
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>

        {/* 3. Avisos contextuales */}
        {notice && (
          <div role="status" className="p-3.5 rounded-xl border border-success/30 bg-success/10 text-success text-xs font-medium flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Check size={16} />
              <span>{notice}</span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-success hover:bg-success/20"
              aria-label="Cerrar aviso"
              onClick={() => setNotice("")}
            >
              <X size={14} />
            </Button>
          </div>
        )}
        {error && (
          <div role="alert" className="p-3.5 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-xs font-medium flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <XCircle size={16} />
              <span>{error}</span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-destructive hover:bg-destructive/20"
              aria-label="Cerrar error"
              onClick={() => setError("")}
            >
              <X size={14} />
            </Button>
          </div>
        )}

        {/* 4. Lista de horarios */}
        <section className="admin-schedule-list" aria-label="Disponibilidad horaria">
          {loading && (
            <div className="v2-schedule-cards-container admin-schedule-cards-container p-8 text-center my-6">
              <Clock3 size={32} className="mx-auto text-muted-foreground/60 mb-2 animate-spin" />
              <p className="text-xs text-muted-foreground">Cargando horarios…</p>
            </div>
          )}
          {!loading && groupedSlots.length === 0 && (
            <>
              <AdminV2SectionToolbar
                dateLabel={formatAdminScheduleDate(specificDate)}
                dateAccessory={
                  !isAdminFilterDateRange(dateRange?.start, dateRange?.end)
                    ? renderDayToggle(specificDate)
                    : undefined
                }
                actionLabel="+ Agregar horario"
                onAction={() => openManualDialog(specificDate, selectedRows[0]?.id)}
              />
              <div className="v2-schedule-cards-container admin-schedule-cards-container p-8 text-center my-6">
                {!isAdminFilterDateRange(dateRange?.start, dateRange?.end) &&
                  slots.some((slot) => slot.slot_date === specificDate) && (
                    <div className="v2-schedule-cards-card-header">
                      <h3 className="v2-schedule-cards-date-title">
                        {formatAdminScheduleDate(specificDate)}
                      </h3>
                      {renderDayToggle(specificDate)}
                    </div>
                  )}
                <SlidersHorizontal size={32} className="mx-auto text-muted-foreground/60 mb-2" />
                <h2 className="text-sm font-semibold text-foreground">No hay horarios para estos filtros</h2>
                <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">Podés agregar una disponibilidad en cualquier fecha futura de atención.</p>
              </div>
            </>
          )}
          {!loading &&
            groupedSlots.map(([date, dateSlots]) => (
              <section key={date} className="admin-schedule-date-group space-y-3 mb-6">
                <AdminV2SectionToolbar
                  dateLabel={formatAdminScheduleDate(date)}
                  dateAccessory={renderDayToggle(date)}
                  actionLabel="+ Agregar horario"
                  onAction={() => openManualDialog(date, dateSlots[0]?.barber_id)}
                />
                <div className="v2-schedule-cards-container admin-schedule-cards-container">
                  <div className="v2-schedule-cards-card-header">
                    <h3 className="v2-schedule-cards-date-title">{formatAdminScheduleDate(date)}</h3>
                    {renderDayToggle(date)}
                  </div>
                  <div className="v2-schedule-cards-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {dateSlots.map((slot) => {
                      const available = slot.status === "AVAILABLE";
                      const saving = savingId === slot.id || daySavingDate === slot.slot_date;
                      const toneConfig = slot.occupied
                        ? {
                            border: "border-amber-500/30 bg-amber-500/5",
                            statusTone: "text-amber-500",
                            label: "Reservado",
                            Icon: Clock3,
                          }
                        : available
                          ? {
                              border: "border-success/30 bg-success/5 hover:border-success/50 hover:bg-success/10",
                              statusTone: "text-success",
                              label: "Disponible",
                              Icon: CheckCircle2,
                            }
                          : {
                              border: "border-destructive/30 bg-destructive/5 hover:border-destructive/50",
                              statusTone: "text-destructive",
                              label: "No disponible",
                              Icon: XCircle,
                            };
                      return (
                        <button
                          type="button"
                          key={slot.id}
                          className={cn(
                            "min-h-[4.75rem] p-3 rounded-xl border flex flex-col justify-between text-left transition-all shadow-xs",
                            toneConfig.border,
                            slot.occupied ? "cursor-default opacity-90" : "cursor-pointer"
                          )}
                          disabled={slot.occupied || saving}
                          aria-label={`${slot.start_time.slice(0, 5)}: ${slot.occupied ? "Reservado, no modificable" : available ? "Disponible, tocar para marcar no disponible" : "No disponible, tocar para habilitar"}`}
                          onClick={() => void saveSlot(slot, available ? "UNAVAILABLE" : "AVAILABLE")}
                        >
                          <div className="flex items-baseline justify-between w-full">
                            <strong className="text-lg font-bold text-foreground leading-none">
                              {slot.start_time.slice(0, 5)}
                            </strong>
                            <span className="text-[11px] text-muted-foreground">
                              hasta {slot.end_time.slice(0, 5)}
                            </span>
                          </div>
                          <div className="mt-2 flex items-center justify-between w-full">
                            <span className={cn("text-xs font-medium inline-flex items-center gap-1", toneConfig.statusTone)}>
                              <toneConfig.Icon size={12} />
                              {toneConfig.label}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>
            ))}
        </section>

      <Dialog
        open={manualOpen}
        onOpenChange={(open) => {
          if (!open && savingId !== "manual") {
            validationIdRef.current += 1;
            setManualError("");
            setManualChecking(false);
            setCheckingNotice(false);
            setManualOpen(false);
          }
        }}
      >
        <DialogContent
          className="manual-dialog admin-schedule-dialog kani-modal-shell"
          transitionMode="container-transform"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            const isLiquidGlassAdmin =
              typeof document !== "undefined" &&
              (document.body?.dataset?.lgAdmin === "true" ||
                document.body?.classList?.contains("liquid-glass-active"));
            if (!isLiquidGlassAdmin) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }}
        >
          <div className="kani-modal-header">
            <DialogTitle>Agregar horario</DialogTitle>
            <DialogDescription className="sr-only">
              Agregar horario
            </DialogDescription>
            <KaniModalClose label="Cerrar" />
          </div>
          <div className="kani-modal-body">
            <div className="admin-schedule-manual-fields">
              {isStaffOperator(profile.role) && (
                <div>
                  <label htmlFor="schedule-manual-barber">Agenda</label>
                  <select
                    id="schedule-manual-barber"
                    className="select-control w-full"
                    value={manualBarberId}
                    onChange={(event) => setManualBarberId(event.target.value)}
                  >
                    {permittedRows.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="min-w-0">
                <label htmlFor="schedule-manual-date">Fecha</label>
                <Input
                  id="schedule-manual-date"
                  type="date"
                  min={businessToday}
                  value={manualDate}
                  onChange={(event) => setManualDate(event.target.value)}
                  className="min-w-0 max-w-full px-2"
                />
              </div>
              <div>
                <label htmlFor="schedule-manual-time">Horario</label>
                <select
                  id="schedule-manual-time"
                  className="select-control w-full"
                  value={manualTime}
                  onChange={(event) => {
                    setSelectedSuggestionTime(null);
                    setManualTime(event.target.value);
                  }}
                >
                  {SCHEDULE_TIME_OPTIONS.map((time) => (
                    <option key={time} value={time}>
                      {time}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {manualSuggestions.length > 0 && (
              <div className="kani-schedule-suggestions" data-testid="schedule-manual-suggestions">
                <p className="kani-schedule-suggestions-label">
                  Horarios sugeridos sin solaparse
                </p>
                <div className="kani-schedule-suggestions-grid">
                  {manualSuggestions.map((suggestedTime) => {
                    const isSuggestionSelected =
                      selectedSuggestionTime === suggestedTime &&
                      manualTime === suggestedTime;
                    return (
                      <button
                        key={suggestedTime}
                        type="button"
                        aria-pressed={isSuggestionSelected}
                        onClick={() => {
                          setManualTime(suggestedTime);
                          setSelectedSuggestionTime(suggestedTime);
                        }}
                        style={
                          isSuggestionSelected
                            ? {
                                background:
                                  "linear-gradient(148deg, rgba(235, 221, 191, 0.96) 0%, rgba(218, 197, 152, 0.9) 100%)",
                                border: "2px solid #b5945b",
                                color: "#171513",
                                boxShadow:
                                  "0 0 0 2px rgba(181, 148, 91, 0.24), 0 6px 16px rgba(181, 148, 91, 0.22)",
                              }
                            : undefined
                        }
                        className={cn(
                          "kani-schedule-suggestion-pill",
                          isSuggestionSelected && "is-selected",
                        )}
                      >
                        {suggestedTime}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {manualError && (
              <div
                role="alert"
                className="p-3 rounded-lg border border-destructive/40 bg-destructive/10 text-destructive text-xs font-medium flex items-start gap-2 leading-relaxed"
              >
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>{manualError}</span>
              </div>
            )}
            {checkingNotice && !manualError && (
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Clock3 size={13} className="shrink-0 animate-spin" />
                <span>Verificando disponibilidad…</span>
              </p>
            )}
          </div>
          <DialogFooter className="manual-dialog-footer kani-modal-footer">
            <Button
              variant="outline"
              disabled={savingId === "manual"}
              onClick={() => {
                validationIdRef.current += 1;
                setManualError("");
                setManualChecking(false);
                setCheckingNotice(false);
                setManualOpen(false);
              }}
            >
              Cancelar
            </Button>
            <Button
              className="action-positive"
              disabled={
                savingId === "manual" ||
                !manualBarberId ||
                manualChecking ||
                Boolean(manualError)
              }
              onClick={() => void saveManualSlot()}
            >
              {savingId === "manual" ? "Guardando…" : "Guardar horario"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(dayToggleModal)}
        onOpenChange={(open) => {
          if (!open && !daySavingDate) {
            setDayToggleError("");
            setDayToggleModal(null);
          }
        }}
      >
        <DialogContent
          className="manual-dialog admin-schedule-dialog kani-modal-shell v2-day-confirm-dialog"
          transitionMode="container-transform"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            const isLiquidGlassAdmin =
              typeof document !== "undefined" &&
              (document.body?.dataset["lgAdmin"] === "true" ||
                document.body?.classList?.contains("liquid-glass-active"));
            if (!isLiquidGlassAdmin) return;
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
          }}
        >
          <div className="kani-modal-header">
            <DialogTitle>
              {dayToggleModal?.mode === "BLOCKED_BY_APPOINTMENTS"
                ? "No se puede desactivar el día"
                : dayToggleModal?.mode === "CONFIRM_DISABLE"
                  ? "Desactivar el día completo"
                  : "Activar el día completo"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {dayToggleModal?.mode === "BLOCKED_BY_APPOINTMENTS"
                ? "Información sobre turnos activos que impiden bloquear el día."
                : "Confirmación para cambiar el estado de todo el día."}
            </DialogDescription>
            <KaniModalClose label="Cerrar" />
          </div>

          {dayToggleModal && (
            <>
              <div className="kani-modal-body v2-day-confirm-body">
                {dayToggleModal.mode === "BLOCKED_BY_APPOINTMENTS" &&
                  dayToggleModal.appointments.length === 1 &&
                  (() => {
                    const apt = dayToggleModal.appointments[0]!;
                    return (
                      <>
                        <p className="v2-day-confirm-copy">
                          <strong>{dayToggleModal.barberName}</strong> tiene un turno activo el{" "}
                          <strong>{formatAdminScheduleDate(dayToggleModal.date)}</strong>:
                        </p>
                        <div className="v2-day-conflict-card" role="note">
                          <div className="v2-day-conflict-row">
                            <span className="v2-day-conflict-time">
                              {apt.time} hs{apt.endTime ? ` – ${apt.endTime} hs` : ""}
                            </span>
                            {apt.serviceName && (
                              <span className="v2-day-conflict-service">{apt.serviceName}</span>
                            )}
                          </div>
                          <div className="v2-day-conflict-client">{apt.name}</div>
                        </div>
                        <p className="v2-day-confirm-hint">
                          Una vez que este turno se encuentre cancelado, podrás bloquear el día.
                        </p>
                      </>
                    );
                  })()}

                {dayToggleModal.mode === "BLOCKED_BY_APPOINTMENTS" &&
                  dayToggleModal.appointments.length > 1 && (
                    <>
                      <p className="v2-day-confirm-copy">
                        <strong>{dayToggleModal.barberName}</strong> tiene{" "}
                        <strong>{dayToggleModal.appointments.length} turnos activos</strong> el{" "}
                        <strong>{formatAdminScheduleDate(dayToggleModal.date)}</strong>:
                      </p>
                      <ul className="v2-day-conflict-list" aria-label="Turnos activos del día">
                        {dayToggleModal.appointments.map((apt) => (
                          <li key={apt.id} className="v2-day-conflict-list-item">
                            <span className="v2-day-conflict-time">
                              {apt.time} hs{apt.endTime ? ` – ${apt.endTime} hs` : ""}
                            </span>
                            <span className="v2-day-conflict-client">{apt.name}</span>
                            {apt.serviceName && (
                              <span className="v2-day-conflict-service">{apt.serviceName}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                      <p className="v2-day-confirm-hint">
                        Una vez que estos turnos se encuentren cancelados, podrás bloquear el día.
                      </p>
                    </>
                  )}

                {dayToggleModal.mode === "CONFIRM_DISABLE" && (
                  <>
                    <p className="v2-day-confirm-copy">
                      ¿Confirmás que querés desactivar el día completo de{" "}
                      <strong>{dayToggleModal.barberName}</strong> (
                      <strong>{formatAdminScheduleDate(dayToggleModal.date)}</strong>)?
                    </p>
                    <p className="v2-day-confirm-hint">
                      Todos los horarios de esta fecha quedarán bloqueados y no se podrán recibir
                      reservas hasta que vuelvas a activarlo.
                    </p>
                  </>
                )}

                {dayToggleModal.mode === "CONFIRM_ENABLE" && (
                  <>
                    <p className="v2-day-confirm-copy">
                      ¿Confirmás que querés activar el día completo de{" "}
                      <strong>{dayToggleModal.barberName}</strong> (
                      <strong>{formatAdminScheduleDate(dayToggleModal.date)}</strong>)?
                    </p>
                    <p className="v2-day-confirm-hint">
                      Todos los horarios de esta fecha volverán a estar disponibles para reservas.
                    </p>
                  </>
                )}

                {dayToggleError && (
                  <div
                    role="alert"
                    className="p-3 rounded-lg border border-destructive/40 bg-destructive/10 text-destructive text-xs font-medium flex items-start gap-2 leading-relaxed"
                  >
                    <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                    <span>{dayToggleError}</span>
                  </div>
                )}
              </div>

              <DialogFooter className="manual-dialog-footer kani-modal-footer v2-day-confirm-footer">
                {dayToggleModal.mode === "BLOCKED_BY_APPOINTMENTS" ? (
                  <Button
                    className="action-positive"
                    onClick={() => {
                      setDayToggleError("");
                      setDayToggleModal(null);
                    }}
                  >
                    Entendido
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      disabled={Boolean(daySavingDate)}
                      onClick={() => {
                        setDayToggleError("");
                        setDayToggleModal(null);
                      }}
                    >
                      Cancelar
                    </Button>
                    {dayToggleModal.mode === "CONFIRM_DISABLE" ? (
                      <Button
                        className="v2-destructive"
                        disabled={Boolean(daySavingDate)}
                        onClick={() => void confirmDayToggle()}
                      >
                        {daySavingDate ? "Desactivando…" : "Desactivar día"}
                      </Button>
                    ) : (
                      <Button
                        className="action-positive"
                        disabled={Boolean(daySavingDate)}
                        onClick={() => void confirmDayToggle()}
                      >
                        {daySavingDate ? "Activando…" : "Activar día"}
                      </Button>
                    )}
                  </>
                )}
              </DialogFooter>
            </>
          )}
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
        aria-label="Acciones de horarios"
      >
        <button
          type="button"
          className="v2-primary v2-client-add-btn v2-client-add-btn--mobile"
          onClick={() =>
            openManualDialog(
              groupedSlots[0]?.[0] ?? specificDate,
              groupedSlots[0]?.[1]?.[0]?.barber_id ?? selectedRows[0]?.id,
            )
          }
        >
          <Plus size={17} aria-hidden="true" />
          <span>Agregar horario</span>
        </button>
      </div>
    </>
  );
}
