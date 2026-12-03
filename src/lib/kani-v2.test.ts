import { describe, expect, it } from "vitest";
import {
  isV2Preview,
  isV2PreviewHost,
  isV2AdminEnvironment,
  scopeV2,
  paymentSummary,
  clientHistory,
  changePercent,
  slotReserved,
  applyPaymentsDateBasis,
  countUniqueRealServices,
  PREVIEW_PROJECT,
} from "./kani-v2";
import type { RealAppointment } from "./kani-appointments";
import type { ServicePayment } from "./kani-payments";
import type { AvailabilitySlot } from "./kani-availability";

const appointment = {
  id: "a1",
  clientId: "c1",
  barberId: "b1",
  date: "2026-10-22",
  time: "10:00",
  endTime: "10:45",
  statusCode: "COMPLETED",
} as RealAppointment;
const payment = {
  appointmentId: "a1",
  barberId: "b1",
  collectedAmountArs: 20000,
  finalAmountArs: 25000,
  onlineDepositAmountArs: 5000,
} as ServicePayment;

describe("V2 preview isolation and role scope", () => {
  it.each(["kanibarber.com", "www.kanibarber.com", "WWW.KANIBARBER.COM"])(
    "allows the admin login on %s only with the existing Worker database",
    (hostname) => {
      expect(isV2AdminEnvironment(`https://${PREVIEW_PROJECT}.supabase.co`, hostname)).toBe(true);
      expect(isV2AdminEnvironment("https://production.supabase.co", hostname)).toBe(false);
      expect(isV2AdminEnvironment("", hostname)).toBe(false);
    },
  );

  it("keeps unknown hosts and lookalike domains outside the admin environment", () => {
    const url = `https://${PREVIEW_PROJECT}.supabase.co`;
    for (const hostname of ["", "attacker.example", "www.kanibarber.com.attacker.example", "attacker.kanibarber.com"]) {
      expect(isV2AdminEnvironment(url, hostname)).toBe(false);
    }
    expect(isV2AdminEnvironment(url, "kanibarberstudio-cloudflare.kanibarber.workers.dev")).toBe(true);
    expect(isV2AdminEnvironment(url, "localhost")).toBe(true);
    expect(isV2AdminEnvironment(`${url}.attacker.example`, "www.kanibarber.com")).toBe(false);
  });

  it("permits only the test project on approved hosts (main preview and versioned deployments)", () => {
    // 1. Preview/Test principal
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "kanibarberstudio-cloudflare.kanibarber.workers.dev",
      ),
    ).toBe(true);

    // 2. Deployment/versionado Preview/Test autorizado (e.g. 311e359c)
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "311e359c-kanibarberstudio-cloudflare.kanibarber.workers.dev",
      ),
    ).toBe(true);

    // 3. Otro hash o branch deployment legítimo del worker
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "feat-preview-123-kanibarberstudio-cloudflare.kanibarber.workers.dev",
      ),
    ).toBe(true);
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "311e359c-kanibarberstudio-cloudflare.tomasblutmannliriumprive.workers.dev",
      ),
    ).toBe(true);

    // 4. Localhost
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co", "localhost")).toBe(true);
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co", "127.0.0.1")).toBe(true);

    // 5. Producción bloqueada estrictamente
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co", "kanibarber.com")).toBe(false);
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co", "www.kanibarber.com")).toBe(false);

    // 6. Proyectos Supabase no autorizados bloqueados
    expect(
      isV2Preview(
        "https://vmhxwxxidgfbczxtkqge.supabase.co",
        "kanibarberstudio-cloudflare.kanibarber.workers.dev",
      ),
    ).toBe(false); // producción
    expect(
      isV2Preview(
        "https://vnwchtryclueemftkoun.supabase.co",
        "kanibarberstudio-cloudflare.kanibarber.workers.dev",
      ),
    ).toBe(false); // legacy
    expect(isV2Preview("https://production.supabase.co", "localhost")).toBe(false);

    // 7. Hosts maliciosos o no autorizados bloqueados
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "attacker-worker.workers.dev",
      ),
    ).toBe(false);
    expect(
      isV2Preview(
        "https://iockpxtkflyjfagkvgnr.supabase.co",
        "malicious-kanibarberstudio-cloudflare.otheraccount.workers.dev",
      ),
    ).toBe(false);
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co.attacker.test", "localhost")).toBe(
      false,
    );
    expect(isV2Preview("", "localhost")).toBe(false);
    expect(isV2Preview("https://iockpxtkflyjfagkvgnr.supabase.co", "")).toBe(false);
  });

  it("fails closed for a barber without ownership or a manipulated filter", () => {
    const rows = [{ barberId: "b1" }, { barberId: "b2" }];
    expect(scopeV2(rows, "BARBER", "b1")).toEqual([rows[0]]);
    expect(scopeV2(rows, "BARBER", "b1", "b2")).toEqual([]);
    expect(scopeV2(rows, "BARBER", null)).toEqual([]);
    expect(scopeV2(rows, "UNKNOWN", null)).toEqual([]);
    expect(scopeV2(rows, "ADMIN", null)).toHaveLength(2);
  });
});

describe("V2 verified financial and client history", () => {
  it("distinguishes money collected now from full service value and deposit", () => {
    expect(paymentSummary([payment])).toEqual({
      count: 1,
      collected: 20000,
      value: 25000,
      deposits: 5000,
    });
  });
  it("counts one visit when completion and payment refer to the same appointment", () => {
    const result = clientHistory("c1", [appointment], [payment]);
    expect(result.visits).toBe(1);
    expect(result.recordedSpend).toBe(25000);
    expect(result.frequency).toBe(null);
  });
  it("never joins anonymous payments or clients by matching names", () => {
    const result = clientHistory(
      "c1",
      [appointment, { ...appointment, id: "a2", clientId: "c2" }],
      [
        { ...payment, appointmentId: null },
        { ...payment, appointmentId: "a2" },
      ],
    );
    expect(result.payments).toHaveLength(0);
    expect(result.recordedSpend).toBe(0);
  });
  it("does not count cancelled appointments as visits and derives frequency from visit dates", () => {
    const result = clientHistory(
      "c1",
      [
        appointment,
        { ...appointment, id: "a2", date: "2026-09-22" },
        { ...appointment, id: "a3", statusCode: "CANCELLED" },
      ],
      [],
    );
    expect(result.visits).toBe(2);
    expect(result.cancellations).toBe(1);
    expect(result.frequency).toBe(30);
  });
  it("excludes incomplete checkout attempts from cancellations and real appointment metrics while counting real cancellations", () => {
    const incompleteAbandoned = {
      ...appointment,
      id: "a-inc-abandoned",
      date: "2026-10-25",
      statusCode: "CANCELLED",
      depositPaid: false,
      isManual: false,
      origin: "ONLINE",
      cancellationReason: "HOLD_ABANDONED",
    } as RealAppointment;
    const incompleteExpired = {
      ...appointment,
      id: "a-inc-expired",
      date: "2026-10-26",
      statusCode: "CANCELLED",
      depositPaid: false,
      isManual: false,
      origin: "ONLINE",
      cancellationReason: "PAYMENT_EXPIRED",
    } as RealAppointment;
    const incompleteFlagged = {
      ...appointment,
      id: "a-inc-flag",
      date: "2026-10-27",
      statusCode: "CANCELLED",
      isIncompleteCheckout: true,
    } as RealAppointment;
    const realCancelled = {
      ...appointment,
      id: "a-real-cancel",
      date: "2026-10-28",
      statusCode: "CANCELLED",
      depositPaid: true,
      cancellationReason: "CLIENT_CANCELLED",
    } as RealAppointment;

    const result = clientHistory(
      "c1",
      [appointment, incompleteAbandoned, incompleteExpired, incompleteFlagged, realCancelled],
      [],
    );
    expect(result.visits).toBe(1);
    expect(result.cancellations).toBe(1);
    expect(result.lastVisit).toBe("2026-10-22");
    expect(result.frequency).toBeNull();
  });
  it("does not fabricate a comparison from a zero baseline", () => {
    expect(changePercent(5, 0)).toBeNull();
    expect(changePercent(12, 10)).toBe(20);
  });
  it("blocks the complete appointment interval but excludes cancellations", () => {
    const slot = {
      barber_id: "b1",
      slot_date: "2026-10-22",
      start_time: "10:30",
      end_time: "11:00",
    } as AvailabilitySlot;
    expect(slotReserved(slot, [{ ...appointment, statusCode: "PENDING" }])).toBe(true);
    expect(slotReserved(slot, [{ ...appointment, statusCode: "CANCELLED" }])).toBe(false);
    expect(
      slotReserved({ ...slot, start_time: "10:45" }, [{ ...appointment, statusCode: "CONFIRMED" }]),
    ).toBe(false);
  });

  it("imputes linked deposit and balance payments to appointment date under appointment_date basis without mutating originals", () => {
    const apptDec21 = {
      ...appointment,
      id: "apt-dec-21",
      date: "2026-12-21",
    } as RealAppointment;
    const depositDec04 = {
      id: "p-dep",
      appointmentId: "apt-dec-21",
      barberId: "b1",
      paymentDate: "2026-12-04",
      isDepositMovement: true,
      serviceOrigin: "online_deposit",
      collectedAmountArs: 5000,
      finalAmountArs: 28000,
      onlineDepositAmountArs: 5000,
    } as ServicePayment;
    const balanceDec21 = {
      id: "p-bal",
      appointmentId: "apt-dec-21",
      barberId: "b1",
      paymentDate: "2026-12-21",
      isDepositMovement: false,
      collectedAmountArs: 23000,
      finalAmountArs: 28000,
      onlineDepositAmountArs: 5000,
    } as ServicePayment;
    const walkInDec04 = {
      id: "p-walkin",
      appointmentId: null,
      barberId: "b1",
      paymentDate: "2026-12-04",
      isDepositMovement: false,
      collectedAmountArs: 12000,
      finalAmountArs: 12000,
      onlineDepositAmountArs: 0,
    } as ServicePayment;
    const orphanDec04 = {
      id: "p-orphan",
      appointmentId: "missing-apt",
      barberId: "b1",
      paymentDate: "2026-12-04",
      isDepositMovement: false,
      collectedAmountArs: 7000,
      finalAmountArs: 7000,
      onlineDepositAmountArs: 0,
    } as ServicePayment;

    const byPaymentDate = applyPaymentsDateBasis(
      [depositDec04, balanceDec21, walkInDec04, orphanDec04],
      [apptDec21],
      "payment_date",
    );
    expect(
      paymentSummary(byPaymentDate.filter((p) => p.paymentDate === "2026-12-04")).collected,
    ).toBe(24000);
    expect(
      paymentSummary(byPaymentDate.filter((p) => p.paymentDate === "2026-12-21")).collected,
    ).toBe(23000);

    const byAppointmentDate = applyPaymentsDateBasis(
      [depositDec04, balanceDec21, walkInDec04, orphanDec04],
      [apptDec21],
      "appointment_date",
    );
    // Deposit moved to 2026-12-21; walk-in and orphan remain on 2026-12-04
    expect(
      paymentSummary(byAppointmentDate.filter((p) => p.paymentDate === "2026-12-04")).collected,
    ).toBe(19000);
    const dec21Summary = paymentSummary(
      byAppointmentDate.filter((p) => p.paymentDate === "2026-12-21"),
    );
    expect(dec21Summary.collected).toBe(28000);
    expect(dec21Summary.value).toBe(28000);
    // Original payment record was not mutated
    expect(depositDec04.paymentDate).toBe("2026-12-04");
  });

  it("countUniqueRealServices counts unique COMPLETED appointments + non-deposit walk-ins, excluding standalone deposits", () => {
    const appts: RealAppointment[] = [];
    const pays: ServicePayment[] = [];

    // 4 COMPLETED with deposit + balance (8 movements)
    for (let i = 1; i <= 4; i++) {
      const id = `comp-dep-${i}`;
      appts.push({ ...appointment, id, date: "2026-11-29", statusCode: "COMPLETED" });
      pays.push(
        {
          ...payment,
          id: `p-dep-${i}`,
          appointmentId: id,
          paymentDate: "2026-11-29",
          isDepositMovement: true,
          serviceOrigin: "online_deposit",
          collectedAmountArs: 5000,
        } as ServicePayment,
        {
          ...payment,
          id: `p-bal-${i}`,
          appointmentId: id,
          paymentDate: "2026-11-29",
          isDepositMovement: false,
          collectedAmountArs: 23000,
        } as ServicePayment,
      );
    }

    // 4 COMPLETED paid in full (4 movements)
    for (let i = 1; i <= 4; i++) {
      const id = `comp-full-${i}`;
      appts.push({ ...appointment, id, date: "2026-11-29", statusCode: "COMPLETED" });
      pays.push({
        ...payment,
        id: `p-full-${i}`,
        appointmentId: id,
        paymentDate: "2026-11-29",
        isDepositMovement: false,
        collectedAmountArs: 28000,
      } as ServicePayment);
    }

    // 6 CONFIRMED deposits (6 movements -> 18 total movements)
    for (let i = 1; i <= 6; i++) {
      const id = `conf-open-${i}`;
      appts.push({ ...appointment, id, date: "2026-11-29", statusCode: "CONFIRMED" });
      pays.push({
        ...payment,
        id: `p-conf-${i}`,
        appointmentId: id,
        paymentDate: "2026-11-29",
        isDepositMovement: true,
        serviceOrigin: "online_deposit",
        collectedAmountArs: 5000,
      } as ServicePayment);
    }

    expect(pays).toHaveLength(18);
    expect(countUniqueRealServices(pays, appts, { exactDate: "2026-11-29" })).toBe(8);

    // Adding a direct walk-in (no appointmentId) increments to 9; Anulado and NO_SHOW deposits add 0
    const withExtras = [
      ...pays,
      {
        ...payment,
        id: "p-walkin",
        appointmentId: null,
        paymentDate: "2026-11-29",
        isDepositMovement: false,
        serviceName: "Corte",
      } as ServicePayment,
      {
        ...payment,
        id: "p-voided",
        appointmentId: null,
        paymentDate: "2026-11-29",
        isDepositMovement: false,
        serviceName: "Anulado",
      } as ServicePayment,
    ];
    expect(countUniqueRealServices(withExtras, appts, { exactDate: "2026-11-29" })).toBe(9);
  });
});
