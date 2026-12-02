import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dateLabel } from '@/lib/kani-model';
import { PAYWAY_MESSAGES } from '@/lib/kani-payway';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  pay: vi.fn(),
  checkStatus: vi.fn(),
  releaseHold: vi.fn(),
  tokenize: vi.fn(),
  mp: vi.fn(),
  create: vi.fn(),
}));

vi.mock('@/components/kani/store', () => ({
  useKani: () => ({ mobileMenuOpen: false, setMobileMenuOpen: vi.fn() }),
}));

vi.mock('@/lib/kani-availability', async (original) => ({
  ...(await original<typeof import('@/lib/kani-availability')>()),
  readConfiguredServices: async () => [],
  readPublicBookingBarbers: async () => ['Lautaro', 'Gonzalo', 'Valentín'].map((name) => ({ id: name, name })),
  readPublicAvailabilityStarts: async () =>
    ['10:00'].map((start_time) => ({
      barber_id: 'Lautaro',
      barber_name: 'Lautaro',
      slot_date: '2026-12-03',
      start_time,
      is_exception: false,
      compatible_services: ['Corte', 'Barba', 'Corte y barba'],
    })),
}));

vi.mock('@/lib/kani-appointments', () => ({
  createRealAppointment: mocks.create,
  appointmentErrorMessage: String,
}));

vi.mock('@/lib/kani-down-payment', () => ({
  getDynamicDownPayment: async () => 5000,
}));

vi.mock('@/lib/kani-mercadopago.functions', () => ({
  createBookingOrderFn: mocks.mp,
  getAppointmentPaymentStatusFn: vi.fn(),
}));

vi.mock('@/lib/kani-payway.functions', () => ({
  preparePaywayCheckoutFn: mocks.prepare,
  payPaywayDepositFn: mocks.pay,
  checkPaywayPaymentStatusFn: mocks.checkStatus,
  releaseUnpaidBookingHoldFn: mocks.releaseHold,
}));

vi.mock('@/lib/kani-payway.browser', async (original) => {
  const actual = await original<typeof import('@/lib/kani-payway.browser')>();
  return {
    ...actual,
    tokenizePaywayForm: mocks.tokenize,
  };
});

import { PaywayBooking } from '@/components/kani/experimental/payway-booking';
import { PaywayTokenizationError } from '@/lib/kani-payway.browser';

const FULL_PROD_METHODS = [
  { id: 1, label: 'Visa' },
  { id: 31, label: 'Visa Débito' },
  { id: 104, label: 'Mastercard' },
  { id: 105, label: 'Mastercard Débito' },
  { id: 106, label: 'Maestro' },
  { id: 63, label: 'Cabal' },
  { id: 108, label: 'Cabal Débito' },
  { id: 111, label: 'American Express' },
];

const baseCheckout = {
  appointmentId: '123e4567-e89b-42d3-a456-426614174000',
  attemptId: 'a'.repeat(32),
  accessToken: 'x'.repeat(43),
  depositArs: 5000,
  publicKey: 'public-fixture',
  apiBaseUrl: 'https://ventasonline.payway.com.ar/api/v2',
  methods: FULL_PROD_METHODS,
};

function clickNext() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Continuar' }).find((b) => !b.hidden)!);
}

async function openPaywayModal() {
  render(<PaywayBooking />);
  fireEvent.click(screen.getByRole('button', { name: /^Corte, 45/ }));
  clickNext();
  fireEvent.click(await screen.findByRole('button', { name: /Lautaro/ }));
  clickNext();
  fireEvent.click(await screen.findByRole('button', { name: dateLabel('2026-12-03') }));
  clickNext();
  fireEvent.click(await screen.findByRole('button', { name: /10:00/ }));
  clickNext();
  await screen.findByRole('textbox', { name: /^Nombre/ });
  fireEvent.change(screen.getByRole('textbox', { name: /^Nombre/ }), { target: { value: 'Cliente Prueba' } });
  fireEvent.change(screen.getByRole('textbox', { name: /^Email/ }), { target: { value: 'cliente@example.test' } });
  const tel = await waitFor(() => {
    const input = document.querySelector('input[type="tel"]') as HTMLInputElement | null;
    if (!input) throw new Error('PhoneInput loading');
    return input;
  });
  fireEvent.change(tel, { target: { value: '1128436014' } });
  fireEvent.click(await screen.findByRole('button', { name: /Pagar seña/i }));
}

async function fillCommonFields(cvv = '123') {
  fireEvent.change(screen.getByLabelText('Mes de vencimiento'), { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('Año de vencimiento'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText(/Código de seguridad/i), { target: { value: cvv } });
  fireEvent.change(screen.getByLabelText('DNI del titular'), { target: { value: '35123456' } });
  fireEvent.change(screen.getByLabelText('Titular de la tarjeta'), { target: { value: 'Cliente Prueba' } });
}

describe('Payway Debit/Maestro/Amex selection, synced 7m timer, and visible error codes', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    Element.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T14:00:00.000Z'));

    mocks.prepare.mockReset();
    mocks.pay.mockReset();
    mocks.checkStatus.mockReset();
    mocks.releaseHold.mockReset();
    mocks.tokenize.mockReset();

    mocks.prepare.mockResolvedValue({
      ready: true,
      checkout: {
        ...baseCheckout,
        serverNow: '2026-12-01T14:00:00.000Z',
        expiresAt: '2026-12-01T14:07:00.000Z',
      },
    });
    mocks.tokenize.mockResolvedValue({ token: 'tok-123', bin: '450799' });
    mocks.pay.mockResolvedValue({ state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true });
    mocks.releaseHold.mockResolvedValue({ released: true });
  });

  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it('requires explicit Crédito / Prepaga vs Débito for Visa and routes Débito to payment_method_id 31', async () => {
    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    fireEvent.change(panInput, { target: { value: '4507990000004905' } });
    await fillCommonFields();

    const submitBtn = screen.getByRole('button', { name: /Pagar seña/i });
    expect(submitBtn).toBeDisabled();
    expect(screen.getByText(/Elegí si tu tarjeta es Crédito \/ Prepaga o Débito.*PW-FORM-TYPE/)).toBeInTheDocument();

    const debitBtn = screen.getByRole('button', { name: 'Débito' });
    const creditBtn = screen.getByRole('button', { name: 'Crédito / Prepaga' });
    fireEvent.click(debitBtn);
    expect(debitBtn).toHaveAttribute('aria-pressed', 'true');
    expect(creditBtn).toHaveAttribute('aria-pressed', 'false');
    expect(debitBtn.querySelector('svg')).not.toBeNull();
    expect(creditBtn.querySelector('svg')).toBeNull();
    const hiddenMethod = document.querySelector('input[name="paymentMethod"]') as HTMLInputElement;
    expect(hiddenMethod.value).toBe('31');
    expect(submitBtn).not.toBeDisabled();

    await act(async () => {
      fireEvent.submit(panInput.closest('form')!);
    });
    expect(mocks.pay).toHaveBeenCalledWith({
      data: expect.objectContaining({ paymentMethodId: 31 }),
    });
  });

  it('auto-locks Maestro to Débito (106) and American Express to Crédito / Prepaga (111)', async () => {
    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    const hiddenMethod = document.querySelector('input[name="paymentMethod"]') as HTMLInputElement;

    fireEvent.change(panInput, { target: { value: '501041115715933002' } });
    expect(screen.getByRole('button', { name: 'Débito' })).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenMethod.value).toBe('106');

    fireEvent.change(panInput, { target: { value: '378282246310005' } });
    expect(screen.getByRole('button', { name: 'Crédito / Prepaga' })).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenMethod.value).toBe('111');
  });

  it('restores dual-mode selection when switching from Maestro (67) -> 6271700000000001 (Cabal)', async () => {
    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    const hiddenMethod = document.querySelector('input[name="paymentMethod"]') as HTMLInputElement;
    const creditBtn = screen.getByRole('button', { name: 'Crédito / Prepaga' });
    const debitBtn = screen.getByRole('button', { name: 'Débito' });

    fireEvent.change(panInput, { target: { value: '67' } });
    expect(debitBtn).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenMethod.value).toBe('106');

    fireEvent.change(panInput, { target: { value: '6271700000000001' } });
    expect(creditBtn).not.toBeDisabled();
    expect(debitBtn).not.toBeDisabled();
    expect(creditBtn).toHaveAttribute('aria-pressed', 'false');
    expect(debitBtn).toHaveAttribute('aria-pressed', 'false');
    expect(hiddenMethod.value).toBe('');

    fireEvent.click(creditBtn);
    expect(creditBtn).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenMethod.value).toBe('63');
  });

  it('routes Naranja Visa BIN (402918) through dual-mode Visa (1) and blocks unsupported 589562 pre-submit', async () => {
    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    const hiddenMethod = document.querySelector('input[name="paymentMethod"]') as HTMLInputElement;

    fireEvent.change(panInput, { target: { value: '4029180000000000' } });
    const creditBtn = screen.getByRole('button', { name: 'Crédito / Prepaga' });
    const debitBtn = screen.getByRole('button', { name: 'Débito' });
    expect(creditBtn).not.toBeDisabled();
    expect(debitBtn).not.toBeDisabled();
    expect(hiddenMethod.value).toBe('');

    fireEvent.click(creditBtn);
    expect(hiddenMethod.value).toBe('1');

    fireEvent.change(panInput, { target: { value: '5895620000000002' } });
    fireEvent.blur(panInput);
    expect(await screen.findByText('Esta tarjeta no está disponible como medio de pago.')).toBeInTheDocument();
  });

  it('displays full 07:00 hold countdown even when client PC clock is 3m49s ahead of serverNow, and shows real remaining time when resuming', async () => {
    // Client clock 3m49s ahead of server UTC clock
    vi.setSystemTime(new Date('2026-12-01T14:03:49.000Z'));
    mocks.prepare.mockResolvedValueOnce({
      ready: true,
      checkout: {
        ...baseCheckout,
        serverNow: '2026-12-01T14:00:00.000Z',
        expiresAt: '2026-12-01T14:07:00.000Z',
      },
    });

    await openPaywayModal();
    await screen.findByLabelText('Número de tarjeta');
    expect(screen.getByText('07:00')).toBeInTheDocument();

    cleanup();
    window.sessionStorage.clear();
    window.localStorage.clear();

    // True server elapsed 3m49s (3m11s left)
    mocks.prepare.mockResolvedValueOnce({
      ready: true,
      checkout: {
        ...baseCheckout,
        serverNow: '2026-12-01T14:03:49.000Z',
        expiresAt: '2026-12-01T14:07:00.000Z',
      },
    });
    await openPaywayModal();
    await screen.findByLabelText('Número de tarjeta');
    expect(screen.getByText('03:11')).toBeInTheDocument();
  });

  it('renders clear error codes on prepare, tokenization, and payment rejection failures', async () => {
    mocks.prepare.mockResolvedValueOnce({
      ready: false,
      state: 'recoverable',
      message: 'El código de beneficio ingresado no es válido.',
      stage: 'prepare_payway_attempt',
      errorCode: 'PW-PREP-BEN',
    });

    await openPaywayModal();
    expect(await screen.findByText('PW-PREP-BEN')).toBeInTheDocument();

    cleanup();
    window.sessionStorage.clear();
    window.localStorage.clear();

    mocks.prepare.mockResolvedValue({
      ready: true,
      checkout: {
        ...baseCheckout,
        serverNow: '2026-12-01T14:00:00.000Z',
        expiresAt: '2026-12-01T14:07:00.000Z',
      },
    });
    mocks.tokenize.mockRejectedValueOnce(new PaywayTokenizationError('PAYWAY_TOKENIZATION_FAILED', 'PW-TOK-400-EXP', 400, 'expiry'));

    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    fireEvent.click(screen.getByRole('button', { name: 'Crédito / Prepaga' }));
    fireEvent.change(panInput, { target: { value: '5142850020531006' } });
    await fillCommonFields();
    await act(async () => {
      fireEvent.submit(panInput.closest('form')!);
    });
    expect(await screen.findByText('PW-TOK-400-EXP')).toBeInTheDocument();
    expect(screen.getByText(/vencimiento de la tarjeta/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    const panRetry = await screen.findByLabelText('Número de tarjeta');
    mocks.tokenize.mockResolvedValueOnce({ token: 'tok-retry', bin: '514285' });
    mocks.pay.mockResolvedValueOnce({
      state: 'rejected',
      message: PAYWAY_MESSAGES.technical_error,
      errorCode: 'PW-PAY-PARAM-PAYMENT_METHOD_ID',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crédito / Prepaga' }));
    fireEvent.change(panRetry, { target: { value: '5142850020531006' } });
    await fillCommonFields();
    await act(async () => {
      fireEvent.submit(panRetry.closest('form')!);
    });
    expect(await screen.findByText('PW-PAY-PARAM-PAYMENT_METHOD_ID')).toBeInTheDocument();
    expect(screen.getByText(/El tipo de tarjeta seleccionado.*no coincide con tu plástico/i)).toBeInTheDocument();
    expect(screen.getByText(/probá seleccionando «Débito»/i)).toBeInTheDocument();
  });

  it('preserves non-CVV card fields on tokenization error while clearing only CVV, and shows guidance tip after 2 consecutive rejections', async () => {
    await openPaywayModal();
    const panInput = await screen.findByLabelText('Número de tarjeta');
    const holderInput = screen.getByLabelText('Titular de la tarjeta') as HTMLInputElement;
    const dniInput = screen.getByLabelText('DNI del titular') as HTMLInputElement;
    const monthSelect = screen.getByLabelText(/Mes/i) as HTMLSelectElement;
    const yearSelect = screen.getByLabelText(/Año/i) as HTMLSelectElement;

    fireEvent.click(screen.getByRole('button', { name: 'Crédito / Prepaga' }));
    fireEvent.change(panInput, { target: { value: '5142850020531006' } });
    await fillCommonFields();
    const savedHolder = holderInput.value;
    const savedDni = dniInput.value;
    const savedMonth = monthSelect.value;
    const savedYear = yearSelect.value;

    mocks.tokenize.mockRejectedValueOnce(
      Object.assign(new Error('Fecha de vencimiento inválida.'), {
        name: 'PaywayTokenizationError',
        code: 'PW-TOK-400-EXP',
        errorCode: 'PW-TOK-400-EXP',
        field: 'expiry',
      }),
    );

    await act(async () => {
      fireEvent.submit(panInput.closest('form')!);
    });
    expect(await screen.findByText('PW-TOK-400-EXP')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    const panAfterTokErr = (await screen.findByLabelText('Número de tarjeta')) as HTMLInputElement;
    const holderAfter = screen.getByLabelText('Titular de la tarjeta') as HTMLInputElement;
    const dniAfter = screen.getByLabelText('DNI del titular') as HTMLInputElement;
    const monthAfter = screen.getByLabelText(/Mes/i) as HTMLSelectElement;
    const yearAfter = screen.getByLabelText(/Año/i) as HTMLSelectElement;
    const cvvAfter = document.querySelector('input[name="security_code"]') as HTMLInputElement;

    expect(screen.getByRole('button', { name: 'Crédito / Prepaga' })).toHaveAttribute('aria-pressed', 'true');
    expect(panAfterTokErr.value).toBe('5142 8500 2053 1006');
    expect(holderAfter.value).toBe(savedHolder);
    expect(dniAfter.value).toBe(savedDni);
    expect(monthAfter.value).toBe(savedMonth);
    expect(yearAfter.value).toBe(savedYear);
    expect(cvvAfter.value).toBe('');

    // Two consecutive gateway rejections show helpful prepaga / alternate card tip
    fireEvent.change(cvvAfter, { target: { value: '123' } });
    mocks.tokenize.mockResolvedValueOnce({ token: 'tok-rej-1', bin: '514285' });
    mocks.pay.mockResolvedValueOnce({
      state: 'rejected',
      message: PAYWAY_MESSAGES.rejected,
      errorCode: 'PW-PAY-BANK-51',
    });
    await act(async () => {
      fireEvent.submit(panAfterTokErr.closest('form')!);
    });
    expect(await screen.findByText('PW-PAY-BANK-51')).toBeInTheDocument();
    expect(screen.getByText('No pudimos procesar el pago')).toBeInTheDocument();
    expect(screen.getByText('Saldo o límite insuficiente en tu tarjeta.')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/Si tu tarjeta es de débito.*elegí «Débito»/i);
    expect(screen.getByRole('button', { name: 'Volver a intentar' })).toHaveClass('action-positive');

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    const copyCodeBtn = screen.getByRole('button', { name: /Copiar código de error PW-PAY-BANK-51/i });
    await act(async () => {
      fireEvent.click(copyCodeBtn);
    });
    expect(writeTextMock).toHaveBeenCalledWith('PW-PAY-BANK-51');
    expect(await screen.findByText('Copiado')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    const panSecondTry = await screen.findByLabelText('Número de tarjeta');
    fireEvent.click(screen.getByRole('button', { name: 'Crédito / Prepaga' }));
    fireEvent.change(panSecondTry, { target: { value: '5142850020531006' } });
    await fillCommonFields();
    mocks.tokenize.mockResolvedValueOnce({ token: 'tok-rej-2', bin: '514285' });
    mocks.pay.mockResolvedValueOnce({
      state: 'rejected',
      message: PAYWAY_MESSAGES.rejected,
      errorCode: 'PW-PAY-BANK-05',
    });
    await act(async () => {
      fireEvent.submit(panSecondTry.closest('form')!);
    });
    expect(await screen.findByText('PW-PAY-BANK-05')).toBeInTheDocument();
    expect(screen.getByText('Tu banco o billetera rechazó el pago.')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/Mercado Pago|Ualá|Prex|Lemon/i);
  });

  it('renews expired 7m hold (PW-HOLD-EXP) in 1 click via releaseHold and fresh prepare countdown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await openPaywayModal();
      await screen.findByLabelText('Número de tarjeta');
      expect(await screen.findByText(/07:00|06:5\d/)).toBeInTheDocument();
      const initialPrepareCalls = mocks.prepare.mock.calls.length;
      expect(initialPrepareCalls).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(7 * 60 * 1000 + 2000);
      });

      expect(await screen.findByText(/PW-HOLD-EXP/)).toBeInTheDocument();
      const renewBtn = screen.getByRole('button', { name: 'Volver a reservar este horario' });
      await act(async () => {
        fireEvent.click(renewBtn);
      });

      await waitFor(() => {
        expect(mocks.releaseHold).toHaveBeenCalledTimes(1);
        expect(mocks.prepare).toHaveBeenCalledTimes(initialPrepareCalls + 1);
      });
      expect(await screen.findByText(/07:00|06:5\d/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
