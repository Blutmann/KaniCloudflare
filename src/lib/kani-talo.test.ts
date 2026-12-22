import { describe, expect, it, vi } from 'vitest';
import {
  extractTaloTransferDetails,
  getTaloBaseUrl,
  validateTaloDraft,
  validateTaloStatusQuery,
} from './kani-talo';
import { resolveBookingPaymentGateway, supportsTaloTransfer } from './kani-payment-routing';
import { createTaloPaymentOrder, getTaloAccessToken, readTaloConfig } from './kani-talo.server';

describe('Talo payment routing & helpers', () => {
  it('supports Talo transfer for Lautaro, Valentín, and Franco (accent-insensitive), not Gonzalo', () => {
    expect(supportsTaloTransfer('Lautaro')).toBe(true);
    expect(supportsTaloTransfer('Valentín')).toBe(true);
    expect(supportsTaloTransfer('valentin')).toBe(true);
    expect(supportsTaloTransfer('Franco')).toBe(true);
    expect(supportsTaloTransfer('Gonzalo')).toBe(false);
  });

  it('routes Lautaro, Valentín, and Franco to TALO when preferredMethod is TALO, and keeps Gonzalo on MERCADO_PAGO', () => {
    for (const barberName of ['Lautaro', 'Valentín', 'Franco']) {
      expect(
        resolveBookingPaymentGateway({ barberName, onlineDepositArs: 5000, preferredMethod: 'TALO' }),
      ).toBe('TALO');
      expect(
        resolveBookingPaymentGateway({ barberName, onlineDepositArs: 5000, preferredMethod: 'PAYWAY' }),
      ).toBe('PAYWAY');
    }
    expect(
      resolveBookingPaymentGateway({ barberName: 'Gonzalo', onlineDepositArs: 5000, preferredMethod: 'TALO' }),
    ).toBe('MERCADO_PAGO');
    expect(
      resolveBookingPaymentGateway({
        barberName: 'Lautaro',
        onlineDepositArs: 0,
        benefitType: 'NO_DEPOSIT',
        preferredMethod: 'TALO',
      }),
    ).toBe('DIRECT_ZERO_DEPOSIT');
  });

  it('extracts CVU and alias from both cvu and address quote shapes', () => {
    expect(
      extractTaloTransferDetails({
        id: 'VAR-1',
        payment_status: 'PENDING',
        quotes: [{ cvu: '0000630597899480995881', alias: 'talo.sol.9772' }],
      }),
    ).toEqual({ cvu: '0000630597899480995881', alias: 'talo.sol.9772' });

    expect(
      extractTaloTransferDetails({
        id: 'VAR-2',
        payment_status: 'PENDING',
        quotes: [{ address: '0000735350078226872333', alias: 'tienda.471183.talo' }],
      }),
    ).toEqual({ cvu: '0000735350078226872333', alias: 'tienda.471183.talo' });
  });

  it('validates Talo draft and status query schemas', () => {
    expect(() =>
      validateTaloDraft({
        barber: 'Lautaro',
        serviceName: 'Corte',
        date: '2026-12-25',
        time: '15:00',
        name: 'Juan Perez',
        phone: '+5491122334455',
        email: 'juan@example.com',
      }),
    ).not.toThrow();

    expect(() =>
      validateTaloStatusQuery({
        attemptId: '11111111-1111-4111-8111-111111111111',
        appointmentId: '22222222-2222-4222-8222-222222222222',
      }),
    ).not.toThrow();
  });

  it('enforces explicit sandbox/production gates in readTaloConfig', () => {
    expect(getTaloBaseUrl('sandbox')).toBe('https://sandbox-api.talo.com.ar');
    expect(getTaloBaseUrl('production')).toBe('https://api.talo.com.ar');

    const sandboxCfg = readTaloConfig((k) =>
      ({
        TALO_ENVIRONMENT: 'sandbox',
        TALO_USER_ID: 'u-1',
        TALO_CLIENT_ID: 'c-1',
        TALO_CLIENT_SECRET: 's-1',
      })[k],
    );
    expect(sandboxCfg?.environment).toBe('sandbox');
    expect(sandboxCfg?.baseUrl).toBe('https://sandbox-api.talo.com.ar');

    const blockedProd = readTaloConfig((k) =>
      ({
        TALO_ENVIRONMENT: 'production',
        TALO_PRODUCTION_ENABLED: 'false',
        TALO_USER_ID: 'u-1',
        TALO_CLIENT_ID: 'c-1',
        TALO_CLIENT_SECRET: 's-1',
      })[k],
    );
    expect(blockedProd).toBeNull();
  });

  it('authenticates and creates a Talo transfer payment order using Bearer token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { token: 'TL-test-token' } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              id: 'VAR-123',
              payment_status: 'PENDING',
              quotes: [{ address: '0000630597899480995881', alias: 'kani.test.talo' }],
            },
          }),
          { status: 200 },
        ),
      );

    const cfg = {
      environment: 'sandbox' as const,
      baseUrl: 'https://sandbox-api.talo.com.ar',
      userId: 'user-1',
      clientId: 'client-1',
      clientSecret: 'secret-1',
      webhookUrl: 'https://www.kanibarber.com/api/webhook/talo',
    };

    const token = await getTaloAccessToken(cfg, fetchMock as unknown as typeof fetch);
    expect(token).toBe('TL-test-token');

    const payment = await createTaloPaymentOrder(
      cfg,
      token,
      {
        amountArs: 5000,
        externalId: 'TAL123',
        motive: 'Seña Kani Barber',
        clientName: 'Juan Perez',
        clientEmail: 'juan@example.com',
        clientPhone: '+5491122334455',
      },
      fetchMock as unknown as typeof fetch,
    );

    expect(payment.id).toBe('VAR-123');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondCall = fetchMock.mock.calls[1];
    expect(secondCall[0]).toBe('https://sandbox-api.talo.com.ar/payments/');
    const body = JSON.parse((secondCall[1] as RequestInit).body as string);
    expect(body.payment_options).toEqual(['transfer']);
    expect(body.price).toEqual({ amount: 5000, currency: 'ARS' });
    expect(body.webhook_url).toBe('https://www.kanibarber.com/api/webhook/talo');
  });
});
