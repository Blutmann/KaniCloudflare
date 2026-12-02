import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, Check, CheckCircle2, ChevronDown, Clock3, Plus, SlidersHorizontal, X, XCircle } from "lucide-react";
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
import { dateLabel, minutes, formatAdminV2Date, type Barber } from "@/lib/kani-model";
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
  const [barberFilter, setBarberFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("ALL");
  const [showFilters, setShowFilters] = useState(false);
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);
  const [validStarts, setValidStarts] = useState<ScheduleStart[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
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
      .then((appointments) => {
        if (validationIdRef.current !== currentReqId) return;
        const conflict = appointments.find((apt) => overlaps(candidateSlot, apt));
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
    () => dateRangeForSchedulePreset(datePreset, businessToday, specificDate),
    [businessToday, datePreset, specificDate],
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
      const [slotRows, starts, appointments] = await Promise.all([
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
          occupied: appointments.some((appointment) => overlaps(slot, appointment)),
        }))
        .sort((a, b) =>
          `${a.slot_date}${a.start_time}`.localeCompare(`${b.slot_date}${b.start_time}`),
        );
      setSlots(nextSlots);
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
        : next === "SPECIFIC"
          ? specificDate || businessToday
          : businessToday,
    );
    setDatePreset(next);
  }

  function selectSpecificDate(next: string) {
    setSpecificDate(next && next >= businessToday ? next : businessToday);
    setDatePreset("SPECIFIC");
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

  return (
    <>
      {/* 1. Card unificada de Filtros y Estados de horarios */}
      <AdminFilterPanel
        ariaLabel="Filtros de horarios"
        className="v2-horarios-filter-panel"
        mobileExpanded={showFilters}
        mobileQuickBar={
          <>
            <div className="v2-quickbar-chips" role="group" aria-label="Períodos rápidos">
              <button
                type="button"
                className={`v2-quickbar-chip${datePreset === "TODAY" ? " is-active" : ""}`}
                aria-pressed={datePreset === "TODAY"}
                onClick={() => selectPreset("TODAY")}
              >
                Hoy
              </button>
              <button
                type="button"
                className={`v2-quickbar-chip${datePreset === "TOMORROW" ? " is-active" : ""}`}
                aria-pressed={datePreset === "TOMORROW"}
                onClick={() => selectPreset("TOMORROW")}
              >
                Mañana
              </button>
              <button
                type="button"
                className={`v2-quickbar-chip${datePreset === "THIS_WEEK" ? " is-active" : ""}`}
                aria-pressed={datePreset === "THIS_WEEK"}
                onClick={() => selectPreset("THIS_WEEK")}
              >
                Semana
              </button>
            </div>
            <button
              type="button"
              className={`v2-filter-toggle-btn${showFilters ? " is-open" : ""}`}
              aria-expanded={showFilters}
              onClick={() => setShowFilters((prev) => !prev)}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>Filtros</span>
              {((isStaffOperator(profile.role) &&
                Boolean(barberFilter) &&
                barberFilter !== permittedBarbers[0]) ||
                statusFilter !== "ALL" ||
                !["TODAY", "TOMORROW", "THIS_WEEK"].includes(datePreset)) && (
                <span className="v2-filter-toggle-dot" aria-hidden="true" />
              )}
              <ChevronDown
                size={14}
                className={`v2-filter-toggle-chevron${showFilters ? " is-open" : ""}`}
                aria-hidden="true"
              />
            </button>
          </>
        }
      >
        {/* 1. Período */}
        <AdminFilterCell
          label="Período"
          htmlFor="schedule-date-preset"
          className="v2-filter-cell-period"
        >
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
          className="v2-filter-cell-date"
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
        <AdminFilterCell
          label="Barbero"
          htmlFor="schedule-barber-filter"
          className="v2-filter-cell-barber"
        >
          {isStaffOperator(profile.role) ? (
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

        {/* 4. Estado (Fila 2 Col 2 en Mobile / Fila 1 Col 4 en Desktop) */}
        <AdminFilterCell
          label="Estado"
          htmlFor="schedule-status-filter"
          className="v2-filter-cell-status"
        >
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
                dateLabel={formatAdminV2Date(specificDate)}
                actionLabel="+ Agregar horario"
                onAction={() => openManualDialog(specificDate, selectedRows[0]?.id)}
              />
              <div className="v2-schedule-cards-container admin-schedule-cards-container p-8 text-center my-6">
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
                  dateLabel={formatAdminV2Date(date)}
                  actionLabel="+ Agregar horario"
                  onAction={() => openManualDialog(date, dateSlots[0]?.barber_id)}
                />
                <div className="v2-schedule-cards-container admin-schedule-cards-container">
                  <div className="v2-schedule-cards-card-header">
                    <h3 className="v2-schedule-cards-date-title">{formatAdminV2Date(date)}</h3>
                  </div>
                  <div className="v2-schedule-cards-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {dateSlots.map((slot) => {
                      const available = slot.status === "AVAILABLE";
                      const saving = savingId === slot.id;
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
                  onChange={(event) => setManualTime(event.target.value)}
                >
                  {SCHEDULE_TIME_OPTIONS.map((time) => (
                    <option key={time} value={time}>
                      {time}
                    </option>
                  ))}
                </select>
              </div>
            </div>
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
