// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KaniProvider } from "@/components/kani/store";
import { LiquidGlassBooking } from "@/components/kani/experimental/liquid-glass-booking";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...props
  }: {
    children?: React.ReactNode;
    to?: string;
    [key: string]: unknown;
  }) => (
    <a href={typeof to === "string" ? to : "/"} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/kani-availability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/kani-availability")>();
  return {
    ...actual,
    readPublicBookingBarbers: vi.fn().mockResolvedValue([]),
    readPublicAvailabilityStarts: vi.fn().mockResolvedValue([]),
    readConfiguredServices: vi.fn().mockResolvedValue(null),
  };
});

const liquidCss = readFileSync(
  resolve(process.cwd(), "src/components/kani/experimental/liquid-glass.css"),
  "utf8",
);

describe("Muted Glass Stepper — Flujo de reservas", () => {
  it("define tokens y reglas Muted Glass en liquid-glass.css para Light y Dark sin opacity sobre el botón", () => {
    expect(liquidCss).toContain("--mg-text-current: #1C1A18;");
    expect(liquidCss).toContain("--mg-text-complete: rgba(28, 26, 24, 0.82);");
    expect(liquidCss).toContain("--mg-text-future: rgba(52, 56, 62, 0.34);");
    expect(liquidCss).toContain("--mg-text-current: #F4F1EA;");
    expect(liquidCss).toContain("--mg-text-complete: rgba(244, 241, 234, 0.80);");
    expect(liquidCss).toContain("--mg-text-future: rgba(244, 241, 234, 0.30);");

    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button:disabled\s*\{[\s\S]*?opacity:\s*1\s*!important/,
    );
    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button:disabled\s*\{[\s\S]*?color:\s*var\(--mg-text-future\)\s*!important/,
    );
    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button:disabled\s*\{[\s\S]*?pointer-events:\s*none\s*!important/,
    );
    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button:disabled\s+small\s*\{[\s\S]*?font-weight:\s*400\s*!important/,
    );
    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button\.complete:not\(:disabled\)\s*\{[\s\S]*?cursor:\s*pointer\s*!important/,
    );
    expect(liquidCss).toMatch(
      /\.booking-progress\s*>\s*button:focus-visible:not\(:disabled\)\s*\{[\s\S]*?outline:\s*2px solid var\(--mg-accent-border\)\s*!important/,
    );
  });

  it("mantiene deshabilitados los pasos futuros en Servicio y los actualiza al avanzar a Barbero", () => {
    const { container, unmount } = render(
      <KaniProvider>
        <LiquidGlassBooking />
      </KaniProvider>,
    );
    const progress = container.querySelector(".booking-progress") as HTMLElement;
    expect(progress).not.toBeNull();
    expect(progress).toHaveAttribute("role", "group");

    const stepButtons = Array.from(progress.querySelectorAll("button"));
    expect(stepButtons).toHaveLength(5);

    // Paso 0: Servicio activo; Barbero, Fecha, Horario y Datos futuros deshabilitados
    expect(stepButtons[0]).toHaveAttribute("aria-current", "step");
    expect(stepButtons[0]).toHaveClass("current");
    expect(stepButtons[0]).not.toBeDisabled();

    for (const futureBtn of stepButtons.slice(1)) {
      expect(futureBtn).toBeDisabled();
      expect(futureBtn).not.toHaveClass("current");
      expect(futureBtn).not.toHaveClass("complete");
    }

    // Paso 0: no muestra botón Volver y Continuar ocupa el 100%
    expect(screen.queryByRole("button", { name: /Volver/i })).toBeNull();
    expect(container.querySelector(".booking-cta-inner")).toHaveClass("booking-cta-inner--single");

    // Seleccionar primer servicio y presionar Continuar para avanzar a Barbero
    const serviceOption = container.querySelector(
      ".booking-service-options > button",
    ) as HTMLButtonElement;
    expect(serviceOption).not.toBeNull();
    fireEvent.click(serviceOption);
    fireEvent.click(screen.getByRole("button", { name: /Continuar/i }));

    // Paso 1: aparece Volver habilitado y Continuar deja de ser single
    expect(screen.getByRole("button", { name: /Volver/i })).toBeEnabled();
    expect(container.querySelector(".booking-cta-inner")).not.toHaveClass(
      "booking-cta-inner--single",
    );

    // Paso 1: Servicio completado (habilitado), Barbero activo, Fecha/Horario/Datos deshabilitados
    expect(stepButtons[0]).not.toBeDisabled();
    expect(stepButtons[0]).toHaveClass("complete");
    expect(stepButtons[0]).not.toHaveAttribute("aria-current");

    expect(stepButtons[1]).not.toBeDisabled();
    expect(stepButtons[1]).toHaveClass("current");
    expect(stepButtons[1]).toHaveAttribute("aria-current", "step");

    for (const futureBtn of stepButtons.slice(2)) {
      expect(futureBtn).toBeDisabled();
      expect(futureBtn).not.toHaveClass("current");
      expect(futureBtn).not.toHaveClass("complete");
    }

    expect(screen.getByRole("group")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("Paso 2 de 5"),
    );

    // Volver al paso completado (Servicio)
    fireEvent.click(stepButtons[0]);
    expect(stepButtons[0]).toHaveClass("current");
    expect(stepButtons[0]).toHaveAttribute("aria-current", "step");
    expect(stepButtons[1]).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Volver/i })).toBeNull();

    unmount();
  });
});
