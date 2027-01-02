import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, businessDateToday } from "@/lib/kani-mobile-appointments";
import { formatQuickbarBarberCode } from "@/lib/kani-quickbar-format";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  refresh: vi.fn(),
  downloadPaymentsXlsx: vi.fn(),
  role: "ADMIN" as "ADMIN" | "MANAGER" | "BARBER",
  staffBarberId: "b-lau" as string | null,
  selectedBarberId: "ALL",
  setBarberId: vi.fn((next: string) => {
    mocks.selectedBarberId = next;
  }),
  barbers: [
    { id: "b-lau", name: "Lautaro" },
    { id: "b-gon", name: "Gonzalo" },
    { id: "b-val", name: "Valentín" },
    { id: "b-fra", name: "Franco" },
  ],
  payments: [] as Record<string, unknown>[],
}));

vi.mock("@tanstack/react-router", () => ({
  useSearch: () => ({}),
  useLocation: (opts?: { select?: (loc: { pathname: string }) => unknown }) =>
    opts?.select
      ? opts.select({ pathname: "/panel-administracion/pagos" })
      : { pathname: "/panel-administracion/pagos" },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.rpc },
}));

vi.mock("@/lib/kani-payments-xlsx", () => ({
  downloadPaymentsXlsx: (...args: unknown[]) => mocks.downloadPaymentsXlsx(...args),
}));

vi.mock("@/lib/kani-admin-context", () => ({
  useAdminStaff: () => ({
    profile: { role: mocks.role, barber_id: mocks.staffBarberId },
    barbers: mocks.barbers,
  }),
}));

vi.mock("@/components/kani/v2/data", () => ({
  useV2: () => ({
    appointments: [],
    payments: mocks.payments,
    services: [
      { id: "corte", name: "Corte de cabello", price: 28000 },
      { id: "combinado", name: "Corte + barba", price: 33000 },
      { id: "barba", name: "Barba", price: 15000 },
    ],
    clients: [],
    barberId: mocks.selectedBarberId,
    setBarberId: mocks.setBarberId,
    refresh: mocks.refresh,
    loading: false,
    depositSupported: true,
  }),
}));

import {
  V2Payments,
  formatPaymentsCompactQuickbarRange,
  formatPaymentsNumericQuickbarRange,
  isPaymentsQuickbarCyclePeriod,
  nextPaymentsQuickbarBarberId,
  nextPaymentsQuickbarMethod,
  nextPaymentsQuickbarPeriod,
  paymentsQuickbarMethodFullLabel,
  paymentsQuickbarMethodLabel,
  paymentsQuickbarMethodTone,
  paymentsQuickbarPeriodLabel,
  paymentsQuickbarPeriodTone,
} from "@/components/kani/v2/payments";

afterEach(() => {
  cleanup();
  mocks.role = "ADMIN";
  mocks.staffBarberId = "b-lau";
  mocks.selectedBarberId = "ALL";
  mocks.payments = [];
  mocks.rpc.mockReset();
  mocks.refresh.mockReset();
  mocks.downloadPaymentsXlsx.mockReset();
  mocks.setBarberId.mockClear();
});

describe("Pagos Mobile Quickbar (<768px), 3-tab Date Modal, and Compact Caja del día", () => {
  it("cycles Pagos quickbar periods (TODAY -> YESTERDAY -> THIS_WEEK -> LAST_7_DAYS -> THIS_MONTH -> TODAY) and formats adaptive ranges", () => {
    expect(nextPaymentsQuickbarPeriod("TODAY")).toBe("YESTERDAY");
    expect(nextPaymentsQuickbarPeriod("YESTERDAY")).toBe("THIS_WEEK");
    expect(nextPaymentsQuickbarPeriod("THIS_WEEK")).toBe("LAST_7_DAYS");
    expect(nextPaymentsQuickbarPeriod("LAST_7_DAYS")).toBe("THIS_MONTH");
    expect(nextPaymentsQuickbarPeriod("THIS_MONTH")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("LAST_14_DAYS")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("LAST_30_DAYS")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("PREVIOUS_MONTH")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("THIS_YEAR")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("PREVIOUS_YEAR")).toBe("TODAY");
    expect(nextPaymentsQuickbarPeriod("CUSTOM")).toBe("TODAY");

    expect(isPaymentsQuickbarCyclePeriod("TODAY")).toBe(true);
    expect(isPaymentsQuickbarCyclePeriod("THIS_MONTH")).toBe(true);
    expect(isPaymentsQuickbarCyclePeriod("LAST_30_DAYS")).toBe(false);
    expect(isPaymentsQuickbarCyclePeriod("CUSTOM")).toBe(false);

    expect(paymentsQuickbarPeriodTone("TODAY")).toBe("is-cycle");
    expect(paymentsQuickbarPeriodTone("LAST_7_DAYS")).toBe("is-cycle");
    expect(paymentsQuickbarPeriodTone("LAST_30_DAYS")).toBe("is-custom");
    expect(paymentsQuickbarPeriodTone("CUSTOM")).toBe("is-custom");

    expect(paymentsQuickbarPeriodLabel("TODAY", "2026-12-04")).toBe("Hoy");
    expect(paymentsQuickbarPeriodLabel("YESTERDAY", "2026-12-04")).toBe("Ayer");
    expect(paymentsQuickbarPeriodLabel("THIS_WEEK", "2026-12-04")).toBe("Semana");
    expect(paymentsQuickbarPeriodLabel("LAST_7_DAYS", "2026-12-04")).toBe("7 días");
    expect(paymentsQuickbarPeriodLabel("THIS_MONTH", "2026-12-04")).toBe("Este mes");
    expect(paymentsQuickbarPeriodLabel("LAST_30_DAYS", "2026-12-04")).toBe("30 días");

    // Adaptive custom formatting: single day, same-month range, cross-month range
    expect(formatPaymentsCompactQuickbarRange("2026-11-30", "2026-11-30", "2026-12-04")).toBe(
      "30 Nov",
    );
    expect(formatPaymentsCompactQuickbarRange("2026-12-01", "2026-12-07", "2026-12-04")).toBe(
      "01-07 Dic",
    );
    expect(formatPaymentsCompactQuickbarRange("2026-11-30", "2026-12-06", "2026-12-04")).toBe(
      "30 Nov - 06 Dic",
    );
    expect(formatPaymentsNumericQuickbarRange("2026-11-30", "2026-11-30")).toBeNull();
    expect(formatPaymentsNumericQuickbarRange("2026-12-01", "2026-12-07")).toBeNull();
    expect(formatPaymentsNumericQuickbarRange("2026-11-30", "2026-12-06")).toBe("30/11 - 06/12");

    // Barber cycle: ALL -> Lautaro -> Gonzalo -> Valentín -> Franco -> ALL
    expect(nextPaymentsQuickbarBarberId("ALL", mocks.barbers)).toBe("b-lau");
    expect(nextPaymentsQuickbarBarberId("b-lau", mocks.barbers)).toBe("b-gon");
    expect(nextPaymentsQuickbarBarberId("b-fra", mocks.barbers)).toBe("ALL");
    expect(formatQuickbarBarberCode("ALL", mocks.barbers).shortLabel).toBe("Barberos");
    expect(formatQuickbarBarberCode("b-lau", mocks.barbers).shortLabel).toBe("Lauti");
    expect(formatQuickbarBarberCode("b-gon", mocks.barbers).shortLabel).toBe("Gonza");

    // Method cycle: ALL -> Efectivo -> Transferencia -> Payway -> Mercado Pago -> ALL
    expect(nextPaymentsQuickbarMethod("ALL")).toBe("Efectivo");
    expect(nextPaymentsQuickbarMethod("Efectivo")).toBe("Transferencia");
    expect(nextPaymentsQuickbarMethod("Transferencia")).toBe("Payway");
    expect(nextPaymentsQuickbarMethod("Payway")).toBe("Mercado Pago");
    expect(nextPaymentsQuickbarMethod("Mercado Pago")).toBe("ALL");

    expect(paymentsQuickbarMethodLabel("ALL")).toBe("Todos");
    expect(paymentsQuickbarMethodLabel("Efectivo")).toBe("Efectivo");
    expect(paymentsQuickbarMethodLabel("Transferencia")).toBe("Transferencia");
    expect(paymentsQuickbarMethodLabel("Payway")).toBe("Payway");
    expect(paymentsQuickbarMethodLabel("Mercado Pago")).toBe("MercadoPago");

    expect(paymentsQuickbarMethodFullLabel("ALL")).toBe("Todos los métodos");
    expect(paymentsQuickbarMethodFullLabel("Transferencia")).toBe("Transferencia");
    expect(paymentsQuickbarMethodFullLabel("Mercado Pago")).toBe("Mercado Pago");

    expect(paymentsQuickbarMethodTone("ALL")).toBe("is-all");
    expect(paymentsQuickbarMethodTone("Efectivo")).toBe("is-filtered");
    expect(paymentsQuickbarMethodTone("Mercado Pago")).toBe("is-filtered");
  });

  it("renders 4 quickbar buttons ([📅] [Período] [⇅ Método] [Barberos]) for ADMIN/MANAGER and 3 for BARBER, cycles methodFilter, and renders compact total subtitle", () => {
    const today = businessDateToday();
    const yesterday = addCalendarDays(today, -1);
    mocks.payments = [
      {
        id: "p-today-cash",
        barberId: "b-lau",
        barberName: "Lautaro",
        serviceName: "Corte",
        servicePriceArs: 28000,
        discountArs: 0,
        finalAmountArs: 28000,
        collectedAmountArs: 28000,
        paymentDate: today,
        paymentTime: "10:00",
        paymentMethod: "Efectivo",
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
      },
      {
        id: "p-today-transfer",
        barberId: "b-lau",
        barberName: "Lautaro",
        serviceName: "Barba",
        servicePriceArs: 15000,
        discountArs: 0,
        finalAmountArs: 15000,
        collectedAmountArs: 15000,
        paymentDate: today,
        paymentTime: "10:45",
        paymentMethod: "Transferencia",
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
      },
      {
        id: "p-today-mp",
        barberId: "b-gon",
        barberName: "Gonzalo",
        serviceName: "Corte",
        servicePriceArs: 28000,
        discountArs: 0,
        finalAmountArs: 28000,
        collectedAmountArs: 5000,
        paymentDate: today,
        paymentTime: "11:00",
        paymentMethod: "Mercado Pago",
        onlineDepositPaid: true,
        onlineDepositAmountArs: 5000,
        isDepositMovement: true,
        appointmentId: "a-mp",
      },
      {
        id: "p-yesterday",
        barberId: "b-gon",
        barberName: "Gonzalo",
        serviceName: "Barba",
        servicePriceArs: 15000,
        discountArs: 0,
        finalAmountArs: 15000,
        collectedAmountArs: 15000,
        paymentDate: yesterday,
        paymentTime: "11:30",
        paymentMethod: "Transferencia",
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
      },
    ];

    const { container, rerender, unmount } = render(<V2Payments />);
    const historyPanel = container.querySelector(".v2-payments-history-panel")!;
    const quickbar = historyPanel.querySelector(".v2-admin-filter-quickbar")!;

    expect(quickbar).toBeInTheDocument();
    expect(quickbar.querySelector(".v2-quickbar-date-btn")).toBeInTheDocument();
    const periodBtn = quickbar.querySelector(".v2-quickbar-period-toggle") as HTMLButtonElement;
    const methodBtn = quickbar.querySelector(".v2-quickbar-status-toggle") as HTMLButtonElement;
    const barberBtn = quickbar.querySelector(".v2-quickbar-barber-toggle") as HTMLButtonElement;
    expect(periodBtn).toBeInTheDocument();
    expect(methodBtn).toBeInTheDocument();
    expect(barberBtn).toBeInTheDocument();
    expect(periodBtn.textContent).toBe("Hoy");
    expect(methodBtn.textContent).toBe("Todos");
    expect(methodBtn).toHaveClass("is-all");
    expect(barberBtn.textContent).toBe("Barberos");

    // Method pills, compact total subtitle, and classic desktop selects remain intact
    expect(historyPanel.querySelector(".v2-filters")).toBeInTheDocument();
    expect(historyPanel.querySelector(".v2-method-filter-pills")).toBeInTheDocument();
    const historyTotal = historyPanel.querySelector(".v2-history-total")!;
    expect(historyTotal).toBeInTheDocument();
    expect(historyTotal.textContent).toContain("En estudio");
    expect(historyTotal.textContent).toContain("Señas online");
    expect(historyTotal.textContent).not.toContain("Total recaudado · valor de servicios");

    // Clicking method toggle cycles ALL -> Efectivo -> Transferencia -> Payway -> Mercado Pago -> ALL
    expect(within(historyPanel as HTMLElement).getByText("3 cobros")).toBeInTheDocument();

    fireEvent.click(methodBtn);
    expect(methodBtn.getAttribute("data-method-value")).toBe("Efectivo");
    expect(methodBtn.textContent).toBe("Efectivo");
    expect(methodBtn).toHaveClass("is-filtered");
    expect(within(historyPanel as HTMLElement).getByText("1 cobro")).toBeInTheDocument();

    fireEvent.click(methodBtn);
    expect(methodBtn.getAttribute("data-method-value")).toBe("Transferencia");
    expect(methodBtn.textContent).toBe("Transferencia");
    expect(methodBtn.getAttribute("aria-label")).toContain("Transferencia");
    expect(within(historyPanel as HTMLElement).getByText("1 cobro")).toBeInTheDocument();

    fireEvent.click(methodBtn);
    expect(methodBtn.getAttribute("data-method-value")).toBe("Payway");
    expect(methodBtn.textContent).toBe("Payway");
    expect(within(historyPanel as HTMLElement).getByText("0 cobros")).toBeInTheDocument();

    fireEvent.click(methodBtn);
    expect(methodBtn.getAttribute("data-method-value")).toBe("Mercado Pago");
    expect(methodBtn.textContent).toBe("MercadoPago");
    expect(methodBtn.getAttribute("title")).toContain("Mercado Pago");
    expect(within(historyPanel as HTMLElement).getByText("1 cobro")).toBeInTheDocument();

    fireEvent.click(methodBtn);
    expect(methodBtn.getAttribute("data-method-value")).toBe("ALL");
    expect(methodBtn.textContent).toBe("Todos");
    expect(methodBtn).toHaveClass("is-all");
    expect(within(historyPanel as HTMLElement).getByText("3 cobros")).toBeInTheDocument();

    // Clicking period toggle cycles TODAY -> YESTERDAY and updates totals
    fireEvent.click(periodBtn);
    expect(periodBtn.getAttribute("data-period-value")).toBe("YESTERDAY");
    expect(periodBtn.textContent).toBe("Ayer");
    expect(within(historyPanel as HTMLElement).getByText("1 cobro")).toBeInTheDocument();
    expect(screen.getByText("Caja del período")).toBeInTheDocument();

    // Clicking barber toggle cycles ALL -> b-lau
    fireEvent.click(barberBtn);
    expect(mocks.setBarberId).toHaveBeenCalledWith("b-lau");
    rerender(<V2Payments />);
    expect(
      (historyPanel.querySelector(".v2-quickbar-barber-toggle") as HTMLButtonElement).textContent,
    ).toBe("Lauti");
    unmount();

    // BARBER role: 3 buttons ([📅] [Período] [⇅ Método]), no barber toggle
    mocks.role = "BARBER";
    mocks.staffBarberId = "b-lau";
    mocks.selectedBarberId = "ALL";
    const barberView = render(<V2Payments />);
    const barberQuickbar = barberView.container.querySelector(
      ".v2-payments-history-panel .v2-admin-filter-quickbar",
    )!;
    expect(barberQuickbar).toHaveClass("is-barber-only");
    expect(barberQuickbar.querySelector(".v2-quickbar-date-btn")).toBeInTheDocument();
    expect(barberQuickbar.querySelector(".v2-quickbar-period-toggle")).toBeInTheDocument();
    expect(barberQuickbar.querySelector(".v2-quickbar-status-toggle")).toBeInTheDocument();
    expect(barberQuickbar.querySelector(".v2-quickbar-barber-toggle")).toBeNull();
  });

  it("opens 3-tab .v2-turnos-date-dialog (Fecha | Rango personalizado | Período), applies filters, and preserves Excel export", async () => {
    mocks.payments = [
      {
        id: "p-nov30",
        barberId: "b-lau",
        barberName: "Lautaro",
        serviceName: "Corte",
        servicePriceArs: 28000,
        discountArs: 0,
        finalAmountArs: 28000,
        collectedAmountArs: 28000,
        paymentDate: "2026-11-30",
        paymentTime: "10:00",
        paymentMethod: "Efectivo",
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
      },
      {
        id: "p-dec05",
        barberId: "b-gon",
        barberName: "Gonzalo",
        serviceName: "Barba",
        servicePriceArs: 15000,
        discountArs: 0,
        finalAmountArs: 15000,
        collectedAmountArs: 15000,
        paymentDate: "2026-12-05",
        paymentTime: "15:00",
        paymentMethod: "Transferencia",
        onlineDepositPaid: false,
        onlineDepositAmountArs: 0,
        appointmentId: null,
      },
    ];
    mocks.downloadPaymentsXlsx.mockResolvedValue(undefined);

    const { container } = render(<V2Payments />);
    const historyPanel = container.querySelector(".v2-payments-history-panel") as HTMLElement;
    const dateBtn = historyPanel.querySelector(".v2-quickbar-date-btn") as HTMLButtonElement;
    const periodBtn = historyPanel.querySelector(".v2-quickbar-period-toggle") as HTMLButtonElement;

    // 1. Open modal -> verify 3 tabs
    fireEvent.click(dateBtn);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("v2-turnos-date-dialog");
    expect(within(dialog).getByRole("tab", { name: "Fecha" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Rango personalizado" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Período" })).toBeInTheDocument();

    // 2. Tab Fecha -> pick 2026-11-30 and apply
    fireEvent.change(within(dialog).getByLabelText("Día puntual"), {
      target: { value: "2026-11-30" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Ver este día" }));
    expect(periodBtn.getAttribute("data-period-value")).toBe("CUSTOM");
    expect(periodBtn.textContent).toBe("30 Nov");
    expect(dateBtn).toHaveClass("is-active");
    expect(dateBtn.querySelector(".v2-quickbar-date-dot")).toBeInTheDocument();
    expect(within(historyPanel).getByText("1 cobro")).toBeInTheDocument();

    // 3. Re-open -> Tab Rango personalizado -> invalid range blocks submit, valid cross-month range applies
    fireEvent.click(dateBtn);
    const dialog2 = screen.getByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("tab", { name: "Rango personalizado" }));
    fireEvent.change(within(dialog2).getByLabelText("Fecha desde (modal)"), {
      target: { value: "2026-12-10" },
    });
    fireEvent.change(within(dialog2).getByLabelText("Fecha hasta (modal)"), {
      target: { value: "2026-12-01" },
    });
    expect(within(dialog2).getByRole("alert")).toHaveTextContent(/Rango no válido/i);
    expect(within(dialog2).getByRole("button", { name: "Aplicar rango" })).toBeDisabled();

    fireEvent.change(within(dialog2).getByLabelText("Fecha desde (modal)"), {
      target: { value: "2026-11-30" },
    });
    fireEvent.change(within(dialog2).getByLabelText("Fecha hasta (modal)"), {
      target: { value: "2026-12-06" },
    });
    fireEvent.click(within(dialog2).getByRole("button", { name: "Aplicar rango" }));
    expect(periodBtn.querySelector(".v2-quickbar-range-long")?.textContent).toBe("30 Nov - 06 Dic");
    expect(periodBtn.querySelector(".v2-quickbar-range-short")?.textContent).toBe("30/11 - 06/12");
    expect(within(historyPanel).getByText("2 cobros")).toBeInTheDocument();

    // 4. Verify Excel export uses filtered rows and custom range summary
    fireEvent.click(screen.getByTestId("export-payments-excel-btn"));
    await waitFor(() => expect(mocks.downloadPaymentsXlsx).toHaveBeenCalledTimes(1));
    expect(mocks.downloadPaymentsXlsx.mock.calls[0]?.[0]).toHaveLength(2);
    expect(mocks.downloadPaymentsXlsx.mock.calls[0]?.[1]).toMatchObject({
      filterSummary: expect.stringContaining("2026-11-30 a 2026-12-06"),
    });

    // 5. Re-open -> Tab Período -> select Últimos 30 días and apply
    fireEvent.click(dateBtn);
    const dialog3 = screen.getByRole("dialog");
    fireEvent.click(within(dialog3).getByRole("tab", { name: "Período" }));
    fireEvent.click(within(dialog3).getByRole("button", { name: "Últimos 30 días" }));
    fireEvent.click(within(dialog3).getByRole("button", { name: "Aplicar período" }));
    expect(periodBtn.getAttribute("data-period-value")).toBe("LAST_30_DAYS");
    expect(periodBtn.textContent).toBe("30 días");
    expect(periodBtn).toHaveClass("is-custom");
  });

  it("enforces single-line Caja del día mobile CSS and Pagos quickbar mobile/desktop CSS contracts", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );
    const lgCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/experimental/liquid-glass-admin.css"),
      "utf8",
    );

    // 1. Compact & single-line Caja del día in v2.css
    expect(v2Css).toMatch(/\.v2-cash-summary-card\s*\{[^}]*padding:\s*4px 12px;/);
    expect(v2Css).toMatch(/\.v2-cash-summary-main\s*\{[^}]*gap:\s*0;/);
    expect(v2Css).toMatch(
      /\.v2-cash-summary-toggle\s*\{[^}]*min-height:\s*36px;[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*6px;/,
    );
    expect(v2Css).toMatch(
      /\.v2-cash-summary-eyebrow\s*\{[^}]*font-size:\s*12\.5px;[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/,
    );
    expect(v2Css).toMatch(
      /\.v2-cash-summary-amount-row\s*\{[^}]*justify-content:\s*flex-end;[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*5px;[^}]*min-width:\s*0;/,
    );
    expect(v2Css).toMatch(
      /\.v2-cash-summary-amount\s*\{[^}]*font-size:\s*clamp\(15\.5px,\s*4\.3vw,\s*18px\);[^}]*white-space:\s*nowrap;/,
    );
    expect(v2Css).toMatch(
      /\.v2-cash-summary-count\s*\{[^}]*font-size:\s*11\.5px;[^}]*white-space:\s*nowrap;/,
    );
    expect(v2Css).toMatch(/\.v2-cash-summary-breakdown\.is-open\s*\{[^}]*margin-top:\s*6px;/);
    expect(v2Css).toMatch(
      /@media \(min-width: 1024px\)[\s\S]*?\.v2-cash-summary-amount\s*\{[^}]*font-size:\s*clamp\(19px,\s*2\.6vw,\s*24px\);/,
    );
    expect(v2Css).toMatch(
      /@media \(min-width: 1024px\)[\s\S]*?\.v2-cash-summary-breakdown\.is-open\s*\{[^}]*margin-top:\s*0;/,
    );

    // 2. Compact Caja del día in liquid-glass-admin.css
    expect(lgCss).toMatch(
      /body\[data-lg-admin="true"\] \.v2-cash-summary-card\s*\{[^}]*padding:\s*4px 12px !important;/,
    );
    expect(lgCss).toMatch(
      /body\[data-lg-admin="true"\] \.v2-cash-summary-toggle\s*\{[^}]*min-height:\s*36px !important;/,
    );

    // 3. Pagos quickbar layout, balance (0.7 / 1.35 for ADMIN, 1 / 1 for BARBER), and mobile/desktop visibility
    expect(v2Css).toMatch(
      /\.v2-payments-history-panel \.v2-quickbar-period-toggle[\s\S]*?flex:\s*0\.7 1 0 !important;[^}]*min-width:\s*62px !important;[^}]*padding:\s*0 6px !important;/,
    );
    expect(v2Css).toMatch(
      /\.v2-payments-history-panel \.v2-quickbar-status-toggle[\s\S]*?flex:\s*1\.35 1 0 !important;[^}]*gap:\s*3px !important;[^}]*padding:\s*0 6px !important;/,
    );
    expect(v2Css).toMatch(
      /\.v2-payments-history-panel\.is-barber-only \.v2-quickbar-period-toggle[\s\S]*?flex:\s*1 1 0 !important;/,
    );
    expect(v2Css).toMatch(
      /\.v2-payments-history-panel\.is-barber-only \.v2-quickbar-status-toggle[\s\S]*?flex:\s*1 1 0 !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?\.v2-payments-history-panel \.v2-admin-filter-quickbar[\s\S]*?display: none !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-payments-history-panel \.v2-section-title[\s\S]*?align-items:\s*center !important;[^}]*margin-bottom:\s*12px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-payments-history-panel \.v2-history-total[\s\S]*?padding:\s*12px 0 8px !important;[^}]*gap:\s*4px 12px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-payments-history-panel \.v2-payments-mobile-cards[\s\S]*?margin-top:\s*6px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-payments-history-panel \.v2-admin-filter-quickbar[\s\S]*?display: flex !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-payments-history-panel > \.v2-filters,[\s\S]*?\.v2-payments-history-panel \.v2-method-filter-pills[\s\S]*?display: none !important;/,
    );
  });

  it("renders compact Cobro rápido microcopy, Otro Libre hint, inline Importe modifier, accessible Discount/Client collapsibles, and mobile CSS rules", () => {
    const v2Css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/kani/v2/v2.css"),
      "utf8",
    );

    // ADMIN in walk_in: Barbero + Importe row (no inline modifier)
    mocks.role = "ADMIN";
    const { container, unmount } = render(<V2Payments />);
    const cobroPanel = container.querySelector(".v2-cobro-panel") as HTMLElement;

    expect(within(cobroPanel).getByText("Servicio")).toBeInTheDocument();
    expect(within(cobroPanel).getByText("Método de pago")).toBeInTheDocument();
    expect(within(cobroPanel).queryByText("1. Servicio")).toBeNull();
    expect(within(cobroPanel).queryByText("2. Método de pago")).toBeNull();

    const otroBtn = within(within(cobroPanel).getByRole("group", { name: "Servicio" })).getByRole(
      "button",
      { name: /Otro/i },
    );
    expect(otroBtn).toHaveClass("v2-quick-service-btn");
    expect(otroBtn.querySelector(".v2-quick-chip-price")?.textContent).toBe("Libre");
    expect(cobroPanel.querySelector(".v2-quick-amount-row--inline")).toBeNull();

    // Open Discount collapsible -> single horizontal row with aria-labels
    fireEvent.click(within(cobroPanel).getByRole("button", { name: /Descuento/i }));
    const discountRow = cobroPanel.querySelector(".v2-quick-discount-row")!;
    expect(discountRow).toBeInTheDocument();
    const kindSelect = within(cobroPanel).getByLabelText("Tipo de descuento") as HTMLSelectElement;
    expect(kindSelect.options[0]?.textContent).toBe("$ ARS");
    expect(kindSelect.options[1]?.textContent).toBe("%");
    const fixedInput = within(cobroPanel).getByLabelText("Descuento en pesos ($ ARS)");
    expect(fixedInput).toHaveAttribute("placeholder", "Descuento");
    fireEvent.change(kindSelect, { target: { value: "PERCENT" } });
    expect(within(cobroPanel).getByLabelText("Descuento porcentual (%)")).toBeInTheDocument();

    // Open Client collapsible -> explicit aria-labels and compact placeholders
    fireEvent.click(within(cobroPanel).getByRole("button", { name: /Asociar cliente/i }));
    expect(within(cobroPanel).getByLabelText("Cliente existente")).toBeInTheDocument();
    expect(within(cobroPanel).getByLabelText("Nombre")).toHaveAttribute("placeholder", "Nombre");
    expect(within(cobroPanel).getByLabelText("Celular")).toHaveAttribute("placeholder", "Celular");

    // Switching to Con turno hides Barbero and applies v2-quick-amount-row--inline
    fireEvent.click(within(cobroPanel).getByRole("button", { name: "Con turno" }));
    expect(cobroPanel.querySelector(".v2-quick-amount-row--inline")).toBeInTheDocument();
    unmount();

    // BARBER in walk_in also gets v2-quick-amount-row--inline
    mocks.role = "BARBER";
    const barberView = render(<V2Payments />);
    expect(
      barberView.container.querySelector(".v2-cobro-panel .v2-quick-amount-row--inline"),
    ).toBeInTheDocument();

    // CSS contracts for compact Cobro rápido in mobile (<768px)
    expect(v2Css).toMatch(
      /\.v2-cobro-panel \.v2-quick-discount-row\s*\{[^}]*grid-template-columns:\s*112px minmax\(0, 1fr\);[^}]*gap:\s*8px;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-cobro-panel,[\s\S]*?padding:\s*11px 12px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-cobro-panel \.v2-payment-grid[\s\S]*?gap:\s*9px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-cobro-panel \.v2-quick-service-btn,[\s\S]*?\.v2-cobro-panel \.v2-quick-method-btn[\s\S]*?min-height:\s*40px !important;[^}]*height:\s*40px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-cobro-panel \.v2-quick-secondary-btn[\s\S]*?min-height:\s*38px !important;[^}]*height:\s*38px !important;/,
    );
    expect(v2Css).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.v2-cobro-panel \.v2-quick-submit-full[\s\S]*?min-height:\s*44px !important;/,
    );
  });
});
