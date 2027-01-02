import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constantTimeStringEqual,
  escapeHtml,
  resolveSafeAppUrl,
  withSecurityHeaders,
} from "@/lib/kani-security.server";
import { generateTurnoIcsContent } from "@/lib/kani-calendar-ics";
import { verifyWhatsAppWebhookSignature } from "@/lib/kani-whatsapp";
import { handleTaloWebhook } from "@/lib/kani-talo-webhook.server";

const authMocks = vi.hoisted(() => ({
  authenticateStaffRequest: vi.fn(),
}));

vi.mock("@/lib/kani-staff-request.server", () => ({
  authenticateStaffRequest: authMocks.authenticateStaffRequest,
}));

import worker from "../server";

describe("Security Hardening Regression Suite", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.authenticateStaffRequest.mockResolvedValue({
      ok: false,
      status: 401,
      error: "AUTH_REQUIRED",
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    delete (globalThis as { __KANI_RUNTIME_ENV?: Record<string, string> }).__KANI_RUNTIME_ENV;
  });

  describe("Shared security utilities", () => {
    it("compares strings in constant time across equal and differing lengths", () => {
      expect(constantTimeStringEqual("secret-token-123", "secret-token-123")).toBe(true);
      expect(constantTimeStringEqual("secret-token-123", "secret-token-124")).toBe(false);
      expect(constantTimeStringEqual("short", "much-longer-string")).toBe(false);
    });

    it("escapes HTML special characters", () => {
      expect(escapeHtml(`<script>alert("x&'y")</script>`)).toBe(
        "&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;",
      );
    });

    it("restricts appUrl to trusted origins", () => {
      expect(resolveSafeAppUrl("https://www.kanibarber.com/foo")).toBe("https://www.kanibarber.com");
      expect(resolveSafeAppUrl("https://kanibarber.com/bar")).toBe("https://kanibarber.com");
      expect(resolveSafeAppUrl("https://evil.example.com")).toBe("https://www.kanibarber.com");
      expect(resolveSafeAppUrl('javascript:alert(1)" onclick="x')).toBe("https://www.kanibarber.com");
    });

    it("applies defensive security headers to HTTPS responses", () => {
      const res = withSecurityHeaders(
        new Response("ok", { status: 200 }),
        new Request("https://www.kanibarber.com/api/test"),
      );
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    });
  });

  describe("Worker security headers and diagnostics gate", () => {
    it("blocks anonymous access to /api/diagnostics/resend and attaches security headers", async () => {
      const res = await worker.fetch(
        new Request("https://kani.test/api/diagnostics/resend"),
        {},
        {},
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    });

    it("rejects GET send_test=true on /api/diagnostics/resend even for ADMIN (requires POST)", async () => {
      authMocks.authenticateStaffRequest.mockResolvedValue({
        ok: true,
        token: "admin-token",
        profile: { role: "ADMIN", barber_id: null, active: true },
      });
      const res = await worker.fetch(
        new Request("https://kani.test/api/diagnostics/resend?send_test=true", {
          method: "GET",
        }),
        { RESEND_API_KEY: "re_test_key" },
        {},
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("does not expose pontiun apiKeyPrefix in /api/admin/notification-audit", async () => {
      authMocks.authenticateStaffRequest.mockResolvedValue({
        ok: true,
        token: "admin-token",
        profile: { role: "ADMIN", barber_id: null, active: true },
      });
      const res = await worker.fetch(
        new Request("https://kani.test/api/admin/notification-audit"),
        { PONTIUN_API_KEY: "pk_live_supersecret1234" },
        {},
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { pontiun: Record<string, unknown> };
      expect(body.pontiun["hasApiKey"]).toBe(true);
      expect("apiKeyPrefix" in body.pontiun).toBe(false);
    });
  });

  describe("Reflected XSS prevention on Google Calendar OAuth callback", () => {
    it("escapes error_description query parameter in HTML error response", async () => {
      const payload = `<img src=x onerror="alert(1)">`;
      const res = await worker.fetch(
        new Request(
          `https://kani.test/api/integrations/google-calendar/callback?error=access_denied&error_description=${encodeURIComponent(payload)}`,
        ),
        {},
        {},
      );
      expect(res.status).toBe(400);
      const html = await res.text();
      expect(html).not.toContain(`<img src=x onerror="alert(1)">`);
      expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    });
  });

  describe("Webhook signature hardening", () => {
    it("fails closed on WhatsApp POST webhook when WHATSAPP_APP_SECRET is missing", async () => {
      delete process.env["WHATSAPP_APP_SECRET"];
      const res = await worker.fetch(
        new Request("https://kani.test/api/webhook/whatsapp", {
          method: "POST",
          body: JSON.stringify({ entry: [] }),
        }),
        {},
        {},
      );
      expect(res.status).toBe(503);
    });

    it("rejects WhatsApp POST webhook with invalid signature and accepts valid HMAC-SHA256", async () => {
      const secret = "wa_app_secret_test_12345";
      const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
      const validSig = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;

      expect(await verifyWhatsAppWebhookSignature(rawBody, validSig, secret)).toBe(true);
      expect(await verifyWhatsAppWebhookSignature(rawBody, "sha256=deadbeef", secret)).toBe(false);

      const badRes = await worker.fetch(
        new Request("https://kani.test/api/webhook/whatsapp", {
          method: "POST",
          headers: { "x-hub-signature-256": "sha256=0000" },
          body: rawBody,
        }),
        { WHATSAPP_APP_SECRET: secret },
        {},
      );
      expect(badRes.status).toBe(401);

      const okRes = await worker.fetch(
        new Request("https://kani.test/api/webhook/whatsapp", {
          method: "POST",
          headers: { "x-hub-signature-256": validSig },
          body: rawBody,
        }),
        { WHATSAPP_APP_SECRET: secret },
        {},
      );
      expect(okRes.status).toBe(200);
    });

    it("rejects Talo webhook when TALO_WEBHOOK_SECRET is set and x-talo-signature header is omitted", async () => {
      process.env["TALO_WEBHOOK_SECRET"] = "talo_secret_123";
      const res = await handleTaloWebhook(
        new Request("https://kani.test/api/webhook/talo", {
          method: "POST",
          body: JSON.stringify({ paymentId: "pay-1" }),
        }),
      );
      expect(res.status).toBe(401);
    });

    it("rejects Talo webhook when TALO_WEBHOOK_SECRET is set and x-talo-signature is invalid", async () => {
      process.env["TALO_WEBHOOK_SECRET"] = "talo_secret_123";
      const res = await handleTaloWebhook(
        new Request("https://kani.test/api/webhook/talo", {
          method: "POST",
          headers: { "x-talo-signature": "sha256=deadbeef" },
          body: JSON.stringify({ paymentId: "pay-1" }),
        }),
      );
      expect(res.status).toBe(401);
    });
  });

  describe("ICS CRLF injection prevention", () => {
    it("escapes newlines and RFC 5545 delimiters in ICS fields", () => {
      const ics = generateTurnoIcsContent({
        id: "abc-123",
        bookingDate: "2026-12-28",
        startTime: "15:00",
        durationMinutes: 45,
        serviceName: "Corte\r\nATTENDEE:mailto:attacker@evil.com",
        barberName: "Lautaro;Evil,Name",
      });
      expect(ics).not.toContain("\r\nATTENDEE:mailto:attacker@evil.com");
      expect(ics).toContain("Corte\\nATTENDEE:mailto:attacker@evil.com");
      expect(ics).toContain("Lautaro\\;Evil\\,Name");
    });
  });
});
