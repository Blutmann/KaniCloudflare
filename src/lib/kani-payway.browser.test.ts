import { afterEach, describe, expect, it, vi } from 'vitest';
import { tokenizePaywayForm } from './kani-payway.browser';
const checkout = { appointmentId: 'fixture', attemptId: 'fixture', accessToken: 'fixture', depositArs: 5000,
  publicKey: 'public-fixture', apiBaseUrl: 'https://developers-ventasonline.payway.com.ar/api/v2', methods: [{ id: 1, label: 'Visa' }] };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
describe('Payway tokenization directly from browser (mocked fetch)', () => {
  it.each(['https://developers-ventasonline.payway.com.ar/api/v2', 'https://ventasonline.payway.com.ar/api/v2'])('sends card data exclusively to the allowlisted API %s and returns only token/BIN', async apiBaseUrl => {
    const form = document.createElement('form');
    for (const [name, value] of Object.entries({ card_number: '4507990000004905', security_code: '123', card_expiration_month: '12',
      card_expiration_year: '29', card_holder_name: 'Tomás Núñez', card_holder_doc_number: '12345678' })) {
      const input = document.createElement('input'); input.name = name; input.value = value; form.append(input);
    }
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'fixture-token', bin: '450799', last_four_digits: '4905', status: 'active' }), { status: 201 }));
    vi.stubGlobal('fetch', fetcher);
    expect(await tokenizePaywayForm(form, { ...checkout, apiBaseUrl })).toEqual({ token: 'fixture-token', bin: '450799' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`${apiBaseUrl}/tokens`);
    expect(fetcher.mock.calls[0]![1].headers.apikey).toBe(checkout.publicKey);
    expect(fetcher.mock.calls[0]![1].credentials).toBe('omit');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body)).card_holder_name).toBe('Tomas Nunez');
  });
  it('refuses arbitrary hosts and production lookalikes before reading the form', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    for (const apiBaseUrl of ['https://ventasonline.payway.com.ar.evil.test/api/v2', 'https://example.test', 'http://ventasonline.payway.com.ar/api/v2', 'https://ventasonline.payway.com.ar/api/v2?redirect=evil']) {
      await expect(tokenizePaywayForm(document.createElement('form'), { ...checkout, apiBaseUrl })).rejects.toThrow('PAYWAY_TOKENIZATION_UNAVAILABLE');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('never includes the provider error body in a thrown error and classifies safe tokenization codes', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('fixture-provider-sensitive-error', { status: 400 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(tokenizePaywayForm(document.createElement('form'), checkout)).rejects.toThrow('PAYWAY_TOKENIZATION_FAILED');

    fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ validation_errors: [{ code: 'invalid_param', param: 'card_expiration_year' }] }),
        { status: 400 },
      ),
    );
    await expect(tokenizePaywayForm(document.createElement('form'), checkout)).rejects.toMatchObject({
      message: 'PAYWAY_TOKENIZATION_FAILED',
      code: 'PW-TOK-400-EXP',
      field: 'expiry',
    });

    fetcher.mockRejectedValueOnce(new Error('Failed to fetch'));
    await expect(tokenizePaywayForm(document.createElement('form'), checkout)).rejects.toMatchObject({
      message: 'PAYWAY_TOKENIZATION_FAILED',
      code: 'PW-TOK-NET',
    });
  });
});
