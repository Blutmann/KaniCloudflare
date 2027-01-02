import { getRuntimeEnv } from './kani-mercadopago.server';
import { verifyAndConfirmTaloPayment } from './kani-talo.server';

async function verifyTaloHmacSignature(rawBody: string, signatureHeader: string, secret: string): Promise<boolean> {
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
    const expectedHex = Array.from(new Uint8Array(mac))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const normalizedHeader = signatureHeader.trim().replace(/^sha256=/i, '').toLowerCase();
    if (normalizedHeader.length !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) {
      diff |= expectedHex.charCodeAt(i) ^ normalizedHeader.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export async function handleTaloWebhook(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  // Talo's Transfers API webhooks carry only IDs and are verified server-side against our DB
  // (`payment_attempts`) + authenticated `GET /payments/{id}`. If a `TALO_WEBHOOK_SECRET` is
  // configured, enforce HMAC verification strictly (never allow omitting `x-talo-signature`).
  const webhookSecret = getRuntimeEnv('TALO_WEBHOOK_SECRET')?.trim();
  const signatureHeader = request.headers.get('x-talo-signature')?.trim();

  if (webhookSecret) {
    if (!signatureHeader) {
      return new Response('Invalid signature', { status: 401 });
    }
    const valid = await verifyTaloHmacSignature(rawBody, signatureHeader, webhookSecret);
    if (!valid) {
      return new Response('Invalid signature', { status: 401 });
    }
  }

  let payload: { message?: string; paymentId?: string; externalId?: string };
  try {
    payload = JSON.parse(rawBody) as { message?: string; paymentId?: string; externalId?: string };
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  const paymentId = payload.paymentId?.trim();
  const externalId = payload.externalId?.trim();
  if (!paymentId && !externalId) {
    return new Response('Missing payment reference', { status: 400 });
  }

  try {
    const result = await verifyAndConfirmTaloPayment({
      taloPaymentId: paymentId,
      externalId,
    });

    if (result.state === 'error' && result.errorCode === 'TALO_NOT_CONFIGURED') {
      return new Response('Webhook not configured', { status: 503 });
    }

    return new Response('OK', { status: 200 });
  } catch (err) {
    console.error('[Talo Webhook] Processing failed:', err);
    return new Response('Processing unavailable', { status: 503 });
  }
}
