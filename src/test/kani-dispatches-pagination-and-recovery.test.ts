import fs from "fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mock.from },
}));

vi.mock("@/lib/kani-notifications.functions", () => ({
  sendAppointmentNotification: vi.fn(),
}));

import { readRealAppointments } from "@/lib/kani-appointments";

describe("readRealAppointments pagination and dispatch chunking", () => {
  beforeEach(() => {
    mock.from.mockReset();
  });

  it("paginates appointments beyond 1000 rows and chunks appointment_notification_dispatches queries", async () => {
    const totalAppointments = 1005;
    const allAppointments = Array.from({ length: totalAppointments }, (_, i) => ({
      id: `apt-${i}`,
      request_number: i + 1,
      client_id: `client-${i}`,
      barber_id: "barber-1",
      service_id: "svc-1",
      booking_date: "2026-12-22",
      start_time: "19:00:00",
      end_time: "19:45:00",
      status: "CONFIRMED",
      notes: null,
      created_at: "2026-12-22T10:00:00Z",
    }));

    const dispatchChunkSizes: number[] = [];
    const appointmentRanges: Array<[number, number] | null> = [];

    mock.from.mockImplementation((table: string) => {
      let rangeArgs: [number, number] | null = null;
      let inValues: string[] = [];

      const chain: any = {
        select: () => chain,
        order: () => chain,
        eq: () => chain,
        in: (_col: string, vals: string[]) => {
          inValues = vals;
          return chain;
        },
        range: (from: number, to: number) => {
          rangeArgs = [from, to];
          return chain;
        },
        then: (resolve: (val: unknown) => unknown) => {
          if (table === "appointments") {
            appointmentRanges.push(rangeArgs);
            const start = rangeArgs ? rangeArgs[0] : 0;
            const end = rangeArgs ? rangeArgs[1] + 1 : 1000;
            return Promise.resolve({
              data: allAppointments.slice(start, end),
              error: null,
            }).then(resolve);
          }
          if (table === "clients") {
            return Promise.resolve({
              data: inValues.map((id) => ({
                id,
                name: `Client ${id}`,
                email: `${id}@example.com`,
                phone: "+5491155550000",
              })),
              error: null,
            }).then(resolve);
          }
          if (table === "barbers") {
            return Promise.resolve({
              data: [{ id: "barber-1", name: "Lautaro" }],
              error: null,
            }).then(resolve);
          }
          if (table === "services") {
            return Promise.resolve({
              data: [{ id: "svc-1", name: "Corte", duration_minutes: 45, price_ars: 28000 }],
              error: null,
            }).then(resolve);
          }
          if (table === "appointment_notification_dispatches") {
            dispatchChunkSizes.push(inValues.length);
            return Promise.resolve({
              data: inValues.flatMap((id) => [
                {
                  id: `wa-${id}`,
                  appointment_id: id,
                  channel: "WHATSAPP",
                  recipient_role: "CLIENT",
                  provider: "PONTIUN",
                  recipient: "+5491155550000",
                  status: "PROVIDER_ACCEPTED",
                  attempts: 1,
                  created_at: "2026-12-22T10:01:00Z",
                  updated_at: "2026-12-22T10:01:00Z",
                },
                {
                  id: `em-${id}`,
                  appointment_id: id,
                  channel: "EMAIL",
                  recipient_role: "CLIENT",
                  provider: "RESEND",
                  recipient: `${id}@example.com`,
                  status: "SENT",
                  attempts: 1,
                  created_at: "2026-12-22T10:01:00Z",
                  updated_at: "2026-12-22T10:01:00Z",
                },
              ]),
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    });

    const result = await readRealAppointments({ bypassCache: true });

    expect(appointmentRanges).toEqual([null, [1000, 1999]]);
    expect(result).toHaveLength(totalAppointments);
    // Chunked into batches of <= 100 appointment IDs so each response stays well below 1000 rows
    expect(dispatchChunkSizes.length).toBe(11);
    expect(Math.max(...dispatchChunkSizes)).toBeLessThanOrEqual(100);
    // Last appointment (past the 1000 boundary) retains both WhatsApp and Email dispatches
    const lastAppt = result[totalAppointments - 1]!;
    expect(lastAppt.id).toBe("apt-1004");
    expect(lastAppt.dispatches?.whatsapp?.status).toBe("PROVIDER_ACCEPTED");
    expect(lastAppt.dispatches?.email?.status).toBe("SENT");
  });

  it("wires recoverPendingNotificationEvents into the Nitro cloudflare:scheduled plugin", () => {
    const pluginCode = fs.readFileSync("server/plugins/payment-maintenance.ts", "utf8");
    expect(pluginCode).toContain("cloudflare:scheduled");
    expect(pluginCode).toContain("recoverPendingNotificationEvents");
  });
});
