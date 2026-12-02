import { mayManageBarber, type StaffScope } from "./kani-permissions";
import { slotCanStillBeBooked } from "./kani-availability";
import { formatServiceName } from "./kani-model";

export type RescheduleEligibilityResult =
  | { allowed: true }
  | {
      allowed: false;
      reason: "FORBIDDEN" | "NOT_CONFIRMED" | "RECURRING_NOT_ALLOWED";
    };

export function checkRescheduleEligibility(
  profile: StaffScope | null | undefined,
  appointment: {
    barberId: string;
    statusCode: string;
    recurringRuleId?: string | null;
  },
): RescheduleEligibilityResult {
  if (!profile || !mayManageBarber(profile, appointment.barberId)) {
    return { allowed: false, reason: "FORBIDDEN" };
  }
  if (appointment.statusCode !== "CONFIRMED") {
    return { allowed: false, reason: "NOT_CONFIRMED" };
  }
  if (appointment.recurringRuleId) {
    return { allowed: false, reason: "RECURRING_NOT_ALLOWED" };
  }
  return { allowed: true };
}

export type AvailabilityStartRow = {
  barber_id: string;
  slot_date: string;
  start_time: string;
  is_exception: boolean;
  compatible_services: string[];
};

function serviceMatchesCompatibleList(
  compatibleServices: string[],
  serviceName?: string | null,
  serviceDuration?: number | null,
): boolean {
  if (!Array.isArray(compatibleServices) || compatibleServices.length === 0) {
    return false;
  }

  const normalized = (serviceName ?? "").trim().toLowerCase();
  const formatted = formatServiceName(serviceName).trim().toLowerCase();

  if (normalized || formatted) {
    const isCorte =
      normalized === "corte" || normalized === "corte de cabello" || formatted === "corte";
    const isCorteBarba =
      normalized === "corte y barba" ||
      normalized === "corte + barba" ||
      normalized === "corte +barba" ||
      formatted === "corte y barba";
    const isBarba = normalized === "barba" || formatted === "barba";

    if (isCorte) {
      return compatibleServices.some((s) => {
        const l = s.trim().toLowerCase();
        return l === "corte" || l === "corte de cabello";
      });
    }
    if (isCorteBarba) {
      return compatibleServices.some((s) => {
        const l = s.trim().toLowerCase();
        return l === "corte y barba" || l === "corte + barba" || l === "corte +barba";
      });
    }
    if (isBarba) {
      return compatibleServices.some((s) => s.trim().toLowerCase() === "barba");
    }

    // Exact match for any other named catalog service
    if (compatibleServices.some((s) => s.trim().toLowerCase() === normalized)) {
      return true;
    }
  }

  // Custom / "Otro" service fallback based on duration:
  // <= 30m fits any compatible slot (Barba/Corte/etc.), > 30m requires at least a 45m compatible service
  const duration = Number(serviceDuration ?? 45);
  if (Number.isFinite(duration) && duration <= 30) {
    return compatibleServices.length > 0;
  }
  return compatibleServices.some((s) => {
    const l = s.trim().toLowerCase();
    return l !== "barba";
  });
}

/**
 * Filtra los inicios reales disponibles (`read_valid_availability_starts`) para reprogramar
 * un turno manteniendo mismo barbero y mismo servicio, exigiendo horarios futuros y excluyendo
 * el mismo slot que el turno ya ocupa.
 */
export function filterRescheduleAvailableTimes(
  starts: readonly AvailabilityStartRow[],
  params: {
    barberId: string;
    targetDate: string;
    serviceName?: string | null;
    serviceDuration?: number | null;
    currentBookingDate?: string | null;
    currentStartTime?: string | null;
    now?: Date;
  },
): string[] {
  const now = params.now ?? new Date();
  const currentTimeShort = (params.currentStartTime ?? "").slice(0, 5);

  const valid = starts
    .filter((row) => row.barber_id === params.barberId)
    .filter((row) => row.slot_date === params.targetDate)
    .filter((row) =>
      serviceMatchesCompatibleList(
        row.compatible_services,
        params.serviceName,
        params.serviceDuration,
      ),
    )
    .filter((row) => slotCanStillBeBooked(row.slot_date, row.start_time, now))
    .map((row) => row.start_time.slice(0, 5))
    .filter((hhmm) => {
      if (
        params.currentBookingDate &&
        params.targetDate === params.currentBookingDate &&
        hhmm === currentTimeShort
      ) {
        return false;
      }
      return /^\d{2}:\d{2}$/.test(hhmm);
    });

  return [...new Set(valid)].sort();
}

export type RescheduleAppointmentResponse = {
  ok: true;
  appointmentId: string;
  barberId: string;
  barberName: string;
  previousBookingDate: string;
  previousStartTime: string;
  newBookingDate: string;
  newStartTime: string;
  newEndTime: string;
  rescheduleCount: number;
  rescheduledAt: string;
  calendarSyncStatus?: string | undefined;
  notificationStatus?: string | undefined;
  warnings: string[];
};
