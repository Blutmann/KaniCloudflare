import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  BENEFIT_CODE_OUT_OF_BOOKING_WINDOW,
  formatBenefitCodeValidityLabel,
  validateBookingDateAgainstCodeValidity,
  type BenefitCodeItem,
} from '@/lib/kani-benefit-codes';
import { mapBenefitErrorMessage } from '@/components/kani/booking';

describe('Vigencia opcional por fecha del turno (restrictToBookingDate) — Dominio y helpers', () => {
  it('valida bookingDate inclusive dentro/fuera de valid_from..valid_until en hora Argentina (UTC-3)', () => {
    // 2026-12-31T23:59:59.999-03:00 === 2027-01-01T02:59:59.999Z (en UTC ya es 2027-01-01!)
    const validFrom = '2026-12-10T00:00:00.000-03:00';
    const validUntilUtcRepr = '2027-01-01T02:59:59.999Z';

    // Límites inclusive en hora Buenos Aires
    expect(
      validateBookingDateAgainstCodeValidity({
        bookingDate: '2026-12-10',
        restrictToBookingDate: true,
        validityType: 'DATE_RANGE',
        validFrom,
        validUntil: validUntilUtcRepr,
      })
    ).toEqual({ valid: true });

    expect(
      validateBookingDateAgainstCodeValidity({
        bookingDate: '2026-12-31',
        restrictToBookingDate: true,
        validityType: 'DATE_RANGE',
        validFrom,
        validUntil: validUntilUtcRepr,
      })
    ).toEqual({ valid: true });

    // Un día después del límite en ARG -> rechazado con código y mensaje exacto
    const afterRes = validateBookingDateAgainstCodeValidity({
      bookingDate: '2027-01-01',
      restrictToBookingDate: true,
      validityType: 'DATE_RANGE',
      validFrom,
      validUntil: validUntilUtcRepr,
    });
    expect(afterRes).toEqual({
      valid: false,
      error: BENEFIT_CODE_OUT_OF_BOOKING_WINDOW,
      message:
        'Este código solo aplica a turnos hasta el 31/12/2026. Elegí una fecha dentro de esa vigencia o continuá sin descuento.',
    });

    // Un día antes de validFrom -> rechazado
    const beforeRes = validateBookingDateAgainstCodeValidity({
      bookingDate: '2026-12-09',
      restrictToBookingDate: true,
      validityType: 'DATE_RANGE',
      validFrom,
      validUntil: validUntilUtcRepr,
    });
    expect(beforeRes.valid).toBe(false);
    if (!beforeRes.valid) {
      expect(beforeRes.error).toBe(BENEFIT_CODE_OUT_OF_BOOKING_WINDOW);
    }
  });

  it('permite cualquier fecha futura cuando restrictToBookingDate es false o NO_EXPIRATION', () => {
    expect(
      validateBookingDateAgainstCodeValidity({
        bookingDate: '2027-06-15',
        restrictToBookingDate: false,
        validityType: 'DATE_RANGE',
        validFrom: '2026-12-01T00:00:00-03:00',
        validUntil: '2026-12-31T23:59:59-03:00',
      })
    ).toEqual({ valid: true });

    expect(
      validateBookingDateAgainstCodeValidity({
        bookingDate: '2027-06-15',
        restrictToBookingDate: true,
        validityType: 'NO_EXPIRATION',
        validFrom: '2026-12-01T00:00:00-03:00',
        validUntil: null,
      })
    ).toEqual({ valid: true });
  });

  it('formatea texto de vigencia en tarjetas según restrictToBookingDate y preserva mensaje en mapBenefitErrorMessage', () => {
    expect(
      formatBenefitCodeValidityLabel({
        validityType: 'NO_EXPIRATION',
        validUntil: null,
        restrictToBookingDate: false,
      })
    ).toBe('Sin vencimiento');

    expect(
      formatBenefitCodeValidityLabel({
        validityType: 'DATE_RANGE',
        validUntil: '2027-01-01T02:59:59.999Z', // 31/12/2026 en BA
        restrictToBookingDate: true,
      })
    ).toBe('Canje y turnos hasta 31/12/2026');

    expect(
      formatBenefitCodeValidityLabel({
        validityType: 'DATE_RANGE',
        validUntil: '2027-01-01T02:59:59.999Z',
        restrictToBookingDate: false,
      })
    ).toBe('Para reservar hasta 31/12/2026');

    // Fallback seguro para códigos históricos sin el flag
    expect(
      formatBenefitCodeValidityLabel({
        validityType: 'ONE_WEEK',
        validUntil: '2026-12-20T23:59:59-03:00',
      })
    ).toBe('Para reservar hasta 20/12/2026');

    const exactCheckoutMsg =
      'Este código solo aplica a turnos hasta el 31/12/2026. Elegí una fecha dentro de esa vigencia o continuá sin descuento.';
    expect(mapBenefitErrorMessage(`${BENEFIT_CODE_OUT_OF_BOOKING_WINDOW}: ${exactCheckoutMsg}`)).toBe(
      exactCheckoutMsg
    );
    expect(mapBenefitErrorMessage(exactCheckoutMsg)).toBe(exactCheckoutMsg);
  });
});

describe('Server-side enforcement y fallback metadata en kani-benefit-codes.server.ts', () => {
  const mockPaymentRpc = vi.fn();
  const mockPaymentFrom = vi.fn();
  const mockReqRpc = vi.fn();
  const mockReqFrom = vi.fn();
  const mockReqGetUser = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    mockPaymentRpc.mockReset();
    mockPaymentFrom.mockReset();
    mockReqRpc.mockReset();
    mockReqFrom.mockReset();
    mockReqGetUser.mockReset();

    vi.doMock('@/lib/kani-payment-db.server', () => ({
      createPaymentSupabaseClient: vi.fn().mockResolvedValue({
        rpc: mockPaymentRpc,
        from: mockPaymentFrom,
      }),
    }));

    vi.doMock('@/lib/kani-notifications.server', () => ({
      getRequestAuthToken: vi.fn().mockReturnValue('admin-token'),
      createRequestSupabaseClient: vi.fn().mockResolvedValue({
        auth: { getUser: mockReqGetUser },
        from: mockReqFrom,
        rpc: mockReqRpc,
      }),
    }));
  });

  it('adminCreateBenefitCode aplica restrictToBookingDate=true por defecto con fecha límite y persiste fallback en internal_note ante PGRST202', async () => {
    mockReqGetUser.mockResolvedValue({ data: { user: { id: 'adm-1' } }, error: null });
    mockReqFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({
            data: { role: 'ADMIN', display_name: 'Admin Kani', active: true },
            error: null,
          }),
        }),
      }),
    });

    // 1er llamado (11 params con p_restrict_to_booking_date) falla PGRST202 -> fallback a 9 params con [[KANI_META:...]]
    mockReqRpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function in the schema cache' },
      })
      .mockImplementationOnce(async (_fn: string, args: Record<string, unknown>) => ({
        data: {
          id: 'bc-fallback-1',
          code: args.p_code,
          type: args.p_type,
          usage_mode: args.p_usage_mode,
          validity_type: args.p_validity_type,
          valid_from: args.p_valid_from,
          valid_until: args.p_valid_until,
          internal_note: args.p_internal_note,
          status: 'ACTIVE',
          created_at: new Date().toISOString(),
        },
        error: null,
      }));

    const { adminCreateBenefitCode, parseInternalNoteMetadata } = await import(
      '@/lib/kani-benefit-codes.server'
    );

    const created = await adminCreateBenefitCode({
      type: 'PERCENT_10',
      usageMode: 'REUSABLE',
      validityType: 'DATE_RANGE',
      startDate: '2026-12-01',
      endDate: '2026-12-15',
      internalNote: 'Promo diciembre',
      code: 'KANI-DIC-15',
      token: 'admin-token',
    });

    expect(mockReqRpc).toHaveBeenCalledTimes(2);
    expect(mockReqRpc.mock.calls[0][1]).toMatchObject({ p_restrict_to_booking_date: true });
    expect(mockReqRpc.mock.calls[1][1]).not.toHaveProperty('p_restrict_to_booking_date');
    const rawNote = String(mockReqRpc.mock.calls[1][1].p_internal_note);
    const { cleanNote, meta } = parseInternalNoteMetadata(rawNote);
    expect(cleanNote).toBe('Promo diciembre');
    expect(meta?.restrictToBookingDate).toBe(true);

    expect(created.restrictToBookingDate).toBe(true);
    expect(created.internalNote).toBe('Promo diciembre');
  });

  it('validateBenefitCodeQuote, prepareBenefitCodeForPaywayAttempt y confirmZeroDepositBooking rechazan bookingDate fuera de vigencia (incluso vía fallback metadata)', async () => {
    const {
      encodeInternalNoteWithMetadata,
      validateBenefitCodeQuote,
      prepareBenefitCodeForPaywayAttempt,
      confirmZeroDepositBooking,
      __resetBenefitQuoteRateLimitForTests,
    } = await import('@/lib/kani-benefit-codes.server');

    __resetBenefitQuoteRateLimitForTests();

    const metadataOnlyRow = {
      id: 'bc-meta-only',
      code: 'KANI-WINDOW-10',
      type: 'NO_DEPOSIT',
      usage_mode: 'REUSABLE',
      validity_type: 'DATE_RANGE',
      valid_from: '2026-01-01T00:00:00.000-03:00',
      valid_until: '2026-12-15T23:59:59.999-03:00',
      // Simula DB sin columna restrict_to_booking_date aún migrada: solo existe en internal_note
      internal_note: encodeInternalNoteWithMetadata('Solo diciembre', {
        usageMode: 'REUSABLE',
        validityType: 'DATE_RANGE',
        validFrom: '2026-01-01T00:00:00.000-03:00',
        validUntil: '2026-12-15T23:59:59.999-03:00',
        restrictToBookingDate: true,
      }),
      status: 'ACTIVE',
      times_used: 0,
      created_at: '2026-01-01T10:00:00Z',
    };

    const mockDb = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({ data: metadataOnlyRow, error: null }),
          }),
        }),
      }),
      rpc: vi.fn().mockResolvedValue({
        data: {
          valid: true,
          code: 'KANI-WINDOW-10',
          benefitType: 'NO_DEPOSIT',
          usageMode: 'REUSABLE',
          originalPriceArs: 25000,
          onlineDepositArs: 0,
        },
        error: null,
      }),
    };

    mockPaymentFrom.mockImplementation(mockDb.from);
    mockPaymentRpc.mockImplementation(mockDb.rpc);

    // 1. validateBenefitCodeQuote fuera de vigencia -> rechazado con BENEFIT_CODE_OUT_OF_BOOKING_WINDOW
    const rejectedQuote = await validateBenefitCodeQuote({
      code: 'KANI-WINDOW-10',
      serviceName: 'Corte',
      barberName: 'Lautaro',
      bookingDate: '2026-12-20',
    });
    expect(rejectedQuote.valid).toBe(false);
    if (!rejectedQuote.valid) {
      expect(rejectedQuote.error).toBe(BENEFIT_CODE_OUT_OF_BOOKING_WINDOW);
      expect(rejectedQuote.message).toBe(
        'Este código solo aplica a turnos hasta el 15/12/2026. Elegí una fecha dentro de esa vigencia o continuá sin descuento.'
      );
    }

    // 2. validateBenefitCodeQuote dentro de vigencia -> aceptado
    const validQuote = await validateBenefitCodeQuote({
      code: 'KANI-WINDOW-10',
      serviceName: 'Corte',
      barberName: 'Lautaro',
      bookingDate: '2026-12-15',
    });
    expect(validQuote.valid).toBe(true);

    // 3. prepareBenefitCodeForPaywayAttempt fuera de vigencia -> lanza BENEFIT_CODE_OUT_OF_BOOKING_WINDOW
    await expect(
      prepareBenefitCodeForPaywayAttempt(mockDb, 'KANI-WINDOW-10', 'att-1', 600, '2026-12-20')
    ).rejects.toThrow(/BENEFIT_CODE_OUT_OF_BOOKING_WINDOW.*15\/12\/2026/);

    // 4. prepareBenefitCodeForPaywayAttempt dentro de vigencia -> permite continuar
    const prepared = await prepareBenefitCodeForPaywayAttempt(
      mockDb,
      'KANI-WINDOW-10',
      'att-1',
      600,
      '2026-12-15'
    );
    expect(prepared.code).toBe('KANI-WINDOW-10');

    // 5. confirmZeroDepositBooking fuera de vigencia -> rechaza antes de llamar confirm_zero_deposit_appointment
    await expect(
      confirmZeroDepositBooking({
        barberName: 'Lautaro',
        serviceName: 'Corte',
        bookingDate: '2026-12-20',
        startTime: '11:00',
        clientName: 'Juan Pérez',
        clientPhone: '+5491155551111',
        clientEmail: 'juan@example.com',
        benefitCode: 'KANI-WINDOW-10',
        skipExternalSideEffects: true,
      })
    ).rejects.toThrow(/BENEFIT_CODE_OUT_OF_BOOKING_WINDOW.*15\/12\/2026/);
  });

  it('códigos históricos sin restrict_to_booking_date ni metadata asumen restrictToBookingDate=false y no se rompen', async () => {
    const { normalizeBenefitCodeRow } = await import('@/lib/kani-benefit-codes.server');

    const legacy = normalizeBenefitCodeRow({
      id: 'legacy-1',
      code: 'KANI-LEGACY',
      type: 'PERCENT_10',
      usage_mode: 'REUSABLE',
      validity_type: 'DATE_RANGE',
      valid_from: '2026-01-01T00:00:00-03:00',
      valid_until: '2026-12-15T23:59:59-03:00',
      internal_note: 'Nota vieja sin metadata',
      status: 'ACTIVE',
      created_at: '2026-01-01T10:00:00Z',
    });

    expect(legacy.restrictToBookingDate).toBe(false);
    expect(legacy.internalNote).toBe('Nota vieja sin metadata');
  });
});

describe('UI Admin: tarjetas con copy de vigencia + Modal «Generar código» rediseñado y check condicional', () => {
  const mockListFn = vi.fn();
  const mockCreateFn = vi.fn();
  const mockCreateBatchFn = vi.fn();
  const mockUpdateValidityFn = vi.fn();

  const sampleItems: BenefitCodeItem[] = [
    {
      id: 'c-restricted',
      code: 'KANI-TURNOS-DIC',
      type: 'PERCENT_10',
      usageMode: 'REUSABLE',
      validityType: 'DATE_RANGE',
      validFrom: '2026-12-01T00:00:00-03:00',
      validUntil: '2026-12-20T23:59:59-03:00',
      restrictToBookingDate: true,
      timesUsed: 1,
      status: 'ACTIVE',
      createdAt: '2026-12-01T10:00:00-03:00',
      updatedAt: '2026-12-01T10:00:00-03:00',
    },
    {
      id: 'c-unrestricted',
      code: 'KANI-RESERVA-DIC',
      type: 'PERCENT_50',
      usageMode: 'REUSABLE',
      validityType: 'DATE_RANGE',
      validFrom: '2026-12-01T00:00:00-03:00',
      validUntil: '2026-12-25T23:59:59-03:00',
      restrictToBookingDate: false,
      timesUsed: 0,
      status: 'ACTIVE',
      createdAt: '2026-12-01T09:00:00-03:00',
      updatedAt: '2026-12-01T09:00:00-03:00',
    },
    {
      id: 'c-no-exp',
      code: 'KANI-SIN-VENC',
      type: 'NO_DEPOSIT',
      usageMode: 'SINGLE_USE',
      validityType: 'NO_EXPIRATION',
      validFrom: '2026-12-01T00:00:00-03:00',
      validUntil: null,
      restrictToBookingDate: false,
      timesUsed: 0,
      status: 'ACTIVE',
      createdAt: '2026-12-01T08:00:00-03:00',
      updatedAt: '2026-12-01T08:00:00-03:00',
    },
  ];

  beforeEach(() => {
    vi.resetModules();
    mockListFn.mockReset().mockResolvedValue(sampleItems);
    mockCreateFn.mockReset().mockResolvedValue({
      ...sampleItems[0],
      id: 'created-1',
      code: 'KANI-NEW-1234',
    });
    mockCreateBatchFn.mockReset().mockResolvedValue([]);
    mockUpdateValidityFn.mockReset().mockResolvedValue(sampleItems[0]);

    vi.doMock('@/lib/kani-benefit-codes.functions', () => ({
      adminListBenefitCodesFn: mockListFn,
      staffListBenefitCodesReadOnlyFn: mockListFn,
      adminCreateBenefitCodeFn: mockCreateFn,
      adminCreateBenefitCodesBatchFn: mockCreateBatchFn,
      adminUpdateBenefitCodeValidityFn: mockUpdateValidityFn,
      adminToggleBenefitCodeStatusFn: vi.fn().mockResolvedValue(true),
      adminDisableBenefitCodeFn: vi.fn().mockResolvedValue(true),
      adminDeleteBenefitCodeFn: vi.fn().mockResolvedValue(true),
    }));

    vi.doMock('@/integrations/supabase/client', () => ({
      supabase: {
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { access_token: 'tok-admin' } },
          }),
        },
      },
    }));
  });

  it('muestra "Canje y turnos hasta DD/MM/AAAA", "Para reservar hasta DD/MM/AAAA" y "Sin vencimiento" en tarjetas admin', async () => {
    const { BenefitCodesAdminSection } = await import('@/components/kani/admin-benefit-codes-section');
    render(<BenefitCodesAdminSection />);

    await waitFor(() => {
      expect(screen.getByText('KANI-TURNOS-DIC')).toBeInTheDocument();
    });

    const restrictedCard = screen.getByTestId('discount-card-c-restricted');
    expect(within(restrictedCard).getByText('Canje y turnos hasta 20/12/2026')).toBeInTheDocument();

    const unrestrictedCard = screen.getByTestId('discount-card-c-unrestricted');
    expect(within(unrestrictedCard).getByText('Para reservar hasta 25/12/2026')).toBeInTheDocument();

    const noExpCard = screen.getByTestId('discount-card-c-no-exp');
    expect(within(noExpCard).getByText('Sin vencimiento')).toBeInTheDocument();
  });

  it('modal Generar código: grilla 2x2 desde mobile, píldora de vigencia compacta, check conciso condicional y sin línea redundante inferior', async () => {
    const { BenefitCodesAdminSection } = await import('@/components/kani/admin-benefit-codes-section');
    render(<BenefitCodesAdminSection />);

    await waitFor(() => {
      expect(screen.getByText('KANI-TURNOS-DIC')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Generar código/i })[0]);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('kani-dcreate-dialog');

    // Layout grids: Beneficio 2x2 desde mobile, Vigencia+Cantidad 9/3, Código+Nota 50/50 desktop
    const benefitGrid = within(dialog).getByTestId('create-benefit-grid');
    expect(benefitGrid.className).toContain('grid-cols-2');
    expect(benefitGrid.className).not.toContain('grid-cols-1');

    // Opciones compactas de beneficio
    expect(within(benefitGrid).getByText('10% OFF')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('Descuento 10%')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('50% OFF')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('Descuento 50%')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('Sin seña')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('Reserva sin seña')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('Gratis')).toBeInTheDocument();
    expect(within(benefitGrid).getByText('100% bonificado')).toBeInTheDocument();

    const validityRow = within(dialog).getByTestId('create-validity-row');
    expect(validityRow.className).toContain('grid-cols-12');

    const codeNoteGrid = within(dialog).getByTestId('create-code-note-grid');
    expect(codeNoteGrid.className).toContain('grid-cols-1');
    expect(codeNoteGrid.className).toContain('sm:grid-cols-2');

    // Antigua caja estática "Nota de vigencia" eliminada
    expect(within(dialog).queryByText(/Nota de vigencia:/i)).toBeNull();

    // Nota interna presente junto a Código personalizado
    const noteInput = within(dialog).getByLabelText(/Nota interna/i) as HTMLInputElement;
    expect(noteInput).toBeInTheDocument();

    // Con NO_EXPIRATION (inicial), el check condicional y la píldora de vigencia NO deben mostrarse
    expect(within(dialog).queryByLabelText(/Limitar también a fecha del turno/i)).toBeNull();
    expect(within(dialog).queryByTestId('create-validity-pill')).toBeNull();

    // Cambiar vigencia a DATE_RANGE con fecha fin 2026-12-20
    const validitySelect = within(dialog).getByLabelText(/Vigencia:/i) as HTMLSelectElement;
    fireEvent.change(validitySelect, { target: { value: 'DATE_RANGE' } });

    const startInput = within(dialog).getByLabelText(/Fecha de inicio:/i);
    const endInput = within(dialog).getByLabelText(/Fecha de vencimiento/i);
    fireEvent.change(startInput, { target: { value: '2026-12-01' } });
    fireEvent.change(endInput, { target: { value: '2026-12-20' } });

    // Píldora compacta al lado de Vigencia y sin línea inferior redundante "Válido desde el ... inclusive"
    const validityPill = within(dialog).getByTestId('create-validity-pill');
    expect(validityPill).toHaveTextContent('01/12 – 20/12 · 23:59 hs');
    expect(within(dialog).queryByText(/Válido desde el/i)).toBeNull();

    // Check condicional visible y tildado por defecto
    const scopeCheckbox = within(dialog).getByLabelText(
      /Limitar también a fecha del turno/i
    ) as HTMLInputElement;
    expect(scopeCheckbox).toBeInTheDocument();
    expect(scopeCheckbox.checked).toBe(true);
    expect(scopeCheckbox).toHaveAttribute('aria-describedby', 'create-restrict-booking-date-help');

    // Helper conciso checked (1 línea)
    const helpEl = dialog.querySelector('#create-restrict-booking-date-help');
    expect(helpEl?.textContent).toBe('Solo turnos dentro de esta vigencia.');

    // Destildar -> cambia helper dinámicamente
    fireEvent.click(scopeCheckbox);
    expect(scopeCheckbox.checked).toBe(false);
    expect(helpEl?.textContent).toBe('Aplica a turnos de cualquier fecha futura.');

    // Enviar con unchecked y nota interna -> envía restrictToBookingDate: false e internalNote
    fireEvent.change(noteInput, { target: { value: 'Promo Navidad' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Crear código/i }));

    await waitFor(() => {
      expect(mockCreateFn).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateFn.mock.calls[0][0].data).toMatchObject({
      validityType: 'DATE_RANGE',
      startDate: '2026-12-01',
      endDate: '2026-12-20',
      restrictToBookingDate: false,
      internalNote: 'Promo Navidad',
    });
  });

  it('CSS de discount-card.css y liquid-glass-admin.css define modal 740px desktop, 2x2 beneficios desde mobile y área táctil >= 44px para el check', () => {
    const discountCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/kani/v2/discount-card.css'),
      'utf-8'
    );
    const lgaCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/kani/experimental/liquid-glass-admin.css'),
      'utf-8'
    );

    expect(discountCss).toContain('.kani-dcreate-dialog');
    expect(discountCss).toContain('740px');
    expect(discountCss).toContain('repeat(2, minmax(0, 1fr))');
    expect(discountCss).toContain('.kani-dcreate-scope-toggle');
    expect(discountCss).toContain('min-height: 44px');
    expect(discountCss).toContain('.kani-dcreate-body');

    expect(lgaCss).toContain('.kani-dcreate-dialog');
    expect(lgaCss).toContain('--kani-modal-max-w: 740px');
    expect(lgaCss).toContain('.kani-dcreate-scope-toggle');
    expect(lgaCss).toContain('min-height: 44px !important');
    expect(lgaCss).toContain('.kani-dcreate-body');
  });

  it('modal Editar vigencia muestra la píldora compacta, el check condicional conciso y envía restrictToBookingDate al guardar', async () => {
    const { BenefitCodesAdminSection } = await import('@/components/kani/admin-benefit-codes-section');
    render(<BenefitCodesAdminSection />);

    await waitFor(() => {
      expect(screen.getByText('KANI-TURNOS-DIC')).toBeInTheDocument();
    });

    const restrictedCard = screen.getByTestId('discount-card-c-restricted');
    fireEvent.click(within(restrictedCard).getByRole('button', { name: /Editar vigencia/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('edit-validity-pill')).toHaveTextContent('01/12 – 20/12 · 23:59 hs');
    expect(within(dialog).queryByText(/Válido desde el/i)).toBeNull();

    const editScopeCheckbox = within(dialog).getByLabelText(
      /Limitar también a fecha del turno/i
    ) as HTMLInputElement;
    expect(editScopeCheckbox.checked).toBe(true);
    expect(dialog.querySelector('#edit-restrict-booking-date-help')?.textContent).toBe(
      'Solo turnos dentro de esta vigencia.'
    );

    // Destildar y guardar
    fireEvent.click(editScopeCheckbox);
    expect(editScopeCheckbox.checked).toBe(false);
    expect(dialog.querySelector('#edit-restrict-booking-date-help')?.textContent).toBe(
      'Aplica a turnos de cualquier fecha futura.'
    );

    fireEvent.click(within(dialog).getByRole('button', { name: /^Guardar$/i }));
    await waitFor(() => {
      expect(mockUpdateValidityFn).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateValidityFn.mock.calls[0][0].data).toMatchObject({
      codeId: 'c-restricted',
      validityType: 'DATE_RANGE',
      restrictToBookingDate: false,
    });
  });
});

describe('Checkout Booking: cambio de fecha revalida bookingDate, invalida cotización y conserva datos de contacto', () => {
  it('al volver de Datos a Fecha y elegir una fecha fuera de vigencia, revalida con nuevo bookingDate, muestra alerta inline y conserva nombre/email/teléfono', async () => {
    vi.resetModules();

    const validateQuoteMock = vi.fn().mockImplementation(async ({ data }: { data: { bookingDate?: string } }) => {
      if (data.bookingDate === '2026-12-18') {
        return {
          valid: false,
          error: BENEFIT_CODE_OUT_OF_BOOKING_WINDOW,
          message:
            'Este código solo aplica a turnos hasta el 15/12/2026. Elegí una fecha dentro de esa vigencia o continuá sin descuento.',
        };
      }
      return {
        valid: true,
        code: 'KANI-DIC-15',
        type: 'PERCENT_10',
        benefitType: 'PERCENT_10',
        label: 'Descuento del 10%',
        benefitLabel: 'Descuento del 10%',
        originalPriceArs: 28000,
        discountAmountArs: 2800,
        finalPriceArs: 25200,
        onlineDepositArs: 5000,
        inPersonBalanceArs: 20200,
        skipOnlinePayment: false,
        buttonLabel: 'Pagar seña con tarjeta',
        explanation: '10% de descuento',
        calculation: {
          code: 'KANI-DIC-15',
          benefitType: 'PERCENT_10',
          benefitLabel: 'Descuento del 10%',
          originalPriceArs: 28000,
          discountAmountArs: 2800,
          finalPriceArs: 25200,
          onlineDepositArs: 5000,
          inPersonBalanceArs: 20200,
          skipOnlinePayment: false,
          buttonLabel: 'Pagar seña con tarjeta',
          explanation: '10% de descuento',
        },
      };
    });

    vi.doMock('@/lib/kani-benefit-codes.functions', () => ({
      validateBenefitCodeQuoteFn: validateQuoteMock,
      confirmZeroDepositBookingFn: vi.fn(),
    }));

    vi.doMock('@/lib/kani-availability', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/kani-availability')>();
      return {
        ...actual,
        readPublicBookingBarbers: vi.fn().mockResolvedValue([
          { id: 'b-1', name: 'Lautaro', active: true },
        ]),
        readPublicAvailabilityStarts: vi.fn().mockResolvedValue([
          {
            barber_id: 'b-1',
            barber_name: 'Lautaro',
            slot_date: '2026-12-10',
            start_time: '10:00',
            is_exception: false,
            compatible_services: ['Corte', 'Corte de cabello'],
          },
          {
            barber_id: 'b-1',
            barber_name: 'Lautaro',
            slot_date: '2026-12-18',
            start_time: '10:00',
            is_exception: false,
            compatible_services: ['Corte', 'Corte de cabello'],
          },
        ]),
      };
    });

    const { KaniProvider } = await import('@/components/kani/store');
    const { Booking } = await import('@/components/kani/booking');

    render(
      <KaniProvider>
        <Booking
          variant="v3"
          initialStep={4}
          initialService="corte"
          initialBarber="Lautaro"
          initialDate="2026-12-10"
          initialTime="10:00"
          initialContact={{
            name: 'Martín López',
            email: 'martin@example.com',
            phone: '+5491144445555',
            notes: '',
          }}
        />
      </KaniProvider>
    );

    // 1. Aplicar código válido para 2026-12-10
    const codeInput = screen.getByPlaceholderText('KANI-XXXX-XXXX-XXXX');
    fireEvent.change(codeInput, { target: { value: 'KANI-DIC-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    await waitFor(() => {
      expect(validateQuoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            code: 'KANI-DIC-15',
            bookingDate: '2026-12-10',
          }),
        })
      );
    });

    // Esperar a que el código quede aplicado
    await waitFor(() => {
      expect(screen.getAllByText(/KANI-DIC-15/).length).toBeGreaterThan(0);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    // 2. Volver al paso Fecha y elegir 2026-12-18 (fuera de vigencia del código)
    const fechaStepBtn = screen.getByRole('button', { name: /Fecha/i });
    fireEvent.click(fechaStepBtn);

    const dec18Btn = await screen.findByRole('button', { name: /18 de diciembre/i });
    await waitFor(() => {
      expect(dec18Btn).not.toBeDisabled();
    });
    fireEvent.click(dec18Btn);

    // 3. Debe revalidar automáticamente con bookingDate: '2026-12-18'
    await waitFor(() => {
      expect(validateQuoteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            code: 'KANI-DIC-15',
            bookingDate: '2026-12-18',
          }),
        })
      );
    });

    // Avanzar de Fecha a Horario, elegir 10:00 y volver a Datos
    const toHorarioBtn = screen.getAllByRole('button', { name: /Continuar/i }).find((b) => !(b as HTMLButtonElement).hidden);
    if (toHorarioBtn) fireEvent.click(toHorarioBtn);

    const slotBtn = await screen.findByRole('button', { name: /10:00/i });
    fireEvent.click(slotBtn);
    const toDatosBtn = screen.getAllByRole('button', { name: /Continuar/i }).find((b) => !(b as HTMLButtonElement).hidden);
    if (toDatosBtn) fireEvent.click(toDatosBtn);

    // 4. En Datos debe mostrarse la alerta inline con role="alert" y aria-live="polite" SIN borrar los datos del formulario
    await waitFor(() => {
      const alertEl = screen.getByRole('alert');
      expect(alertEl).toHaveAttribute('aria-live', 'polite');
      expect(alertEl.textContent).toBe(
        'Este código solo aplica a turnos hasta el 15/12/2026. Elegí una fecha dentro de esa vigencia o continuá sin descuento.'
      );
    });

    expect(screen.getByDisplayValue('Martín López')).toBeInTheDocument();
    expect(screen.getByDisplayValue('martin@example.com')).toBeInTheDocument();
  });
});

