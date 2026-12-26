import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time string comparison using SHA-256 digests + timingSafeEqual.
 * Prevents timing side-channels even when inputs have different lengths.
 */
export function constantTimeStringEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * Escapes HTML special characters to prevent XSS / attribute injection in
 * server-rendered HTML pages and transactional emails.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Returns true only when executing inside Vitest / Node test environments.
 */
export function isTestRuntime(): boolean {
  if (typeof process === 'undefined' || !process.env) return false;
  return (
    process.env.VITEST === 'true' ||
    Boolean(process.env.VITEST_WORKER_ID) ||
    process.env.NODE_ENV === 'test'
  );
}

/**
 * Validates and normalizes an application base URL against trusted origins.
 * Prevents arbitrary URL injection into email links (e.g. cancellation/logo URLs).
 */
export function resolveSafeAppUrl(candidate?: string | null, fallback = 'https://www.kanibarber.com'): string {
  const raw = typeof candidate === 'string' ? candidate.trim() : '';
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fallback;
    const host = parsed.hostname.toLowerCase();
    const isTrustedHost =
      host === 'kanibarber.com' ||
      host === 'www.kanibarber.com' ||
      host.endsWith('.kanibarber.workers.dev') ||
      host === 'localhost' ||
      host === '127.0.0.1';
    if (!isTrustedHost) return fallback;
    if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
      return fallback;
    }
    return parsed.origin;
  } catch {
    return fallback;
  }
}

const DEFAULT_CSP_DIRECTIVES = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

/**
 * Applies defensive HTTP security headers to every Worker response (HTML, API, webhooks, redirects).
 * Preserves existing response body, status, and non-conflicting headers.
 */
export function withSecurityHeaders(response: Response, request?: Request): Response {
  const headers = new Headers(response.headers);

  if (!headers.has('x-content-type-options')) {
    headers.set('x-content-type-options', 'nosniff');
  }
  if (!headers.has('referrer-policy')) {
    headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  }
  if (!headers.has('permissions-policy')) {
    headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(self)');
  }
  if (!headers.has('x-frame-options')) {
    headers.set('x-frame-options', 'DENY');
  }
  if (!headers.has('content-security-policy')) {
    headers.set('content-security-policy', DEFAULT_CSP_DIRECTIVES);
  }

  let isHttps = true;
  if (request?.url) {
    try {
      isHttps = new URL(request.url).protocol === 'https:';
    } catch {
      isHttps = true;
    }
  }
  if (isHttps && !headers.has('strict-transport-security')) {
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
