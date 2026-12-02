import { normalizeCardholderName } from './kani-card-validation';
import { isPaywayApiBase, normalizePaywayBaseUrl, type PaywayCheckout } from './kani-payway';

export class PaywayTokenizationError extends Error {
  readonly code: string;
  readonly httpStatus?: number;
  readonly field?: string;

  constructor(message: 'PAYWAY_TOKENIZATION_UNAVAILABLE' | 'PAYWAY_TOKENIZATION_FAILED', code: string, httpStatus?: number, field?: string) {
    super(message);
    this.name = 'PaywayTokenizationError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.field = field;
  }
}

function mapParamToTokenError(statusTag: string, rawParam: unknown): { code: string; field?: string } | null {
  const param = String(rawParam ?? '').toLowerCase();
  if (!param) return null;
  if (param.includes('card_number') || param === 'pan') return { code: `PW-TOK-${statusTag}-PAN`, field: 'pan' };
  if (param.includes('security_code') || param === 'cvv') return { code: `PW-TOK-${statusTag}-CVV`, field: 'cvv' };
  if (param.includes('expiration')) return { code: `PW-TOK-${statusTag}-EXP`, field: 'expiry' };
  if (param.includes('identification') || param.includes('doc') || param === 'number') {
    return { code: `PW-TOK-${statusTag}-DOC`, field: 'dni' };
  }
  if (param.includes('card_holder_name') || param.includes('holder')) {
    return { code: `PW-TOK-${statusTag}-NAME`, field: 'holder' };
  }
  return null;
}

function mapTokenValidationFieldToCode(status: number, body: unknown): { code: string; field?: string } {
  const statusTag = status >= 500 ? '5XX' : String(status || 400);
  if (status === 401) return { code: 'PW-TOK-401' };
  if (status === 403) return { code: 'PW-TOK-403' };
  if (status === 429) return { code: 'PW-TOK-429' };
  if (status >= 500) return { code: 'PW-TOK-5XX' };

  if (typeof body === 'object' && body !== null) {
    const obj = body as Record<string, unknown>;
    const validationErrors = Array.isArray(obj.validation_errors) ? obj.validation_errors : null;
    const first = validationErrors?.[0];
    if (typeof first === 'object' && first !== null) {
      const mapped = mapParamToTokenError(statusTag, (first as Record<string, unknown>).param);
      if (mapped) return mapped;
    }
    const rootMapped = mapParamToTokenError(statusTag, obj.param ?? obj.error_type);
    if (rootMapped) return rootMapped;
  }
  return { code: `PW-TOK-${statusTag}` };
}

/** Card values remain in the DOM and in this short-lived request only. No state,
 * storage, telemetry, error payloads or calls to Kani contain PAN/CVV.
 * Official REST contract: Gateway / Solicitud de Token de Pago.
 */
export async function tokenizePaywayForm(form: HTMLFormElement, checkout: PaywayCheckout) {
  if (!isPaywayApiBase(checkout.apiBaseUrl)) {
    throw new PaywayTokenizationError('PAYWAY_TOKENIZATION_UNAVAILABLE', 'PW-TOK-CFG');
  }
  const value = (key: string) => (form.elements.namedItem(key) as HTMLInputElement | null)?.value.trim() ?? '';
  const rawMonth = value('card_expiration_month');
  const month = rawMonth ? rawMonth.padStart(2, '0') : '';
  const rawYear = value('card_expiration_year');
  const year = rawYear.length === 4 ? rawYear.slice(-2) : rawYear;
  const docNumber = value('card_holder_doc_number').replace(/\D/g, '');
  const cardNumber = value('card_number').replace(/[\s-]/g, '');
  const cardHolderName = normalizeCardholderName(value('card_holder_name'));

  let response: Response;
  try {
    response = await fetch(`${normalizePaywayBaseUrl(checkout.apiBaseUrl)}/tokens`, {
      method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { apikey: checkout.publicKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        card_number: cardNumber,
        security_code: value('security_code'),
        card_expiration_month: month,
        card_expiration_year: year,
        card_holder_name: cardHolderName,
        card_holder_identification: { type: 'dni', number: docNumber },
      }),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new PaywayTokenizationError('PAYWAY_TOKENIZATION_FAILED', isTimeout ? 'PW-TOK-TIMEOUT' : 'PW-TOK-NET');
  }

  if (!response.ok) {
    const rawErr = await response.json().catch(() => null);
    const { code, field } = mapTokenValidationFieldToCode(response.status, rawErr);
    throw new PaywayTokenizationError('PAYWAY_TOKENIZATION_FAILED', code, response.status, field);
  }
  const data = await response.json().catch(() => ({})) as { id?: unknown; bin?: unknown };
  if (typeof data.id !== 'string' || !/^[A-Za-z0-9-]{1,36}$/.test(data.id) ||
    typeof data.bin !== 'string' || !/^\d{6}$/.test(data.bin)) {
    throw new PaywayTokenizationError('PAYWAY_TOKENIZATION_FAILED', 'PW-TOK-BAD', response.status);
  }
  return { token: data.id, bin: data.bin };
}
