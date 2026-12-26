import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/kani/site-header";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: "/" } }),
}));

describe("SiteFooter — copyright by Blutmann", () => {
  it('muestra "© 2026 Kani Barber Studio by Blutmann" y enlaza al WhatsApp con texto de interés en página web', () => {
    render(<SiteFooter />);

    const link = screen.getByRole("link", { name: "© 2026 Kani Barber Studio by Blutmann" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const href = link.getAttribute("href") ?? "";
    expect(href).toMatch(/^https:\/\/api\.whatsapp\.com\/send\/\?phone=5491128436014&text=/);
    const url = new URL(href);
    expect(url.searchParams.get("phone")).toBe("5491128436014");
    expect(url.searchParams.get("text")).toContain("página web");
  });
});
