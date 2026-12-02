import { createServerFn } from "@tanstack/react-start";
import type { StaffRescheduleRequestInput, StaffRescheduleResult } from "./kani-reschedule.server";

export const rescheduleAppointmentByStaffServerFn = createServerFn({ method: "POST" })
  .validator((data: StaffRescheduleRequestInput) => {
    if (!data?.appointmentId || !data?.newBookingDate || !data?.newStartTime) {
      throw new Error("RESCHEDULE_INPUT_INVALID");
    }
    return data;
  })
  .handler(async ({ data }): Promise<StaffRescheduleResult> => {
    const { executeStaffReschedule } = await import("./kani-reschedule.server");

    let incomingRequest: Request | undefined;
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      incomingRequest = getRequest();
    } catch {
      // Fallback when invoked without an active TanStack HTTP request
    }

    const headers = new Headers(incomingRequest?.headers);
    const bodyToken = data.token?.trim();
    if (bodyToken && !headers.get("authorization")) {
      headers.set("authorization", `Bearer ${bodyToken}`);
    }

    const authRequest = new Request(
      incomingRequest?.url ?? "https://www.kanibarber.com/api/staff/reschedule",
      { method: "POST", headers },
    );

    return executeStaffReschedule(authRequest, data);
  });
