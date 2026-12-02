import { describe, expect, it } from 'vitest';
import {
  detectCardNetwork,
  formatCardPan,
  formatDni,
  getYearOptions,
  MONTH_OPTIONS,
  normalizeCardholderName,
  validateCardholder,
  validateCvv,
  validateDni,
  validateExpiry,
  validatePan,
} from '@/lib/kani-card-validation';

describe('Card validation and detection utilities', () => {
  const configuredMethods = [
    { id: 1, label: 'Visa' },
    { id: 104, label: 'Mastercard' },
    { id: 63, label: 'Cabal' },
  ];

  it('detects Visa card and maps to payment_method_id 1', () => {
    const res = detectCardNetwork('4507 9900 0000 4905', configuredMethods);
    expect(res.brand).toBe('visa');
    expect(res.isSupported).toBe(true);
    expect(res.methodId).toBe(1);
    expect(res.codeSize).toBe(3);
  });

  it('detects Mastercard card and maps to payment_method_id 104', () => {
    const res = detectCardNetwork('541234', configuredMethods);
    expect(res.brand).toBe('mastercard');
    expect(res.isSupported).toBe(true);
    expect(res.methodId).toBe(104);
  });

  it('detects Cabal card (589657) and maps to payment_method_id 63', () => {
    const res = detectCardNetwork('589657', configuredMethods);
    expect(res.brand).toBe('cabal');
    expect(res.isSupported).toBe(true);
    expect(res.methodId).toBe(63);
  });

  it('detects Cabal card (6042) and maps to payment_method_id 63', () => {
    const res = detectCardNetwork('6042', configuredMethods);
    expect(res.brand).toBe('cabal');
    expect(res.isSupported).toBe(true);
    expect(res.methodId).toBe(63);
  });

  it('detects American Express as unsupported when not in configuredMethods', () => {
    const res = detectCardNetwork('378282', configuredMethods);
    expect(res.brand).toBe('american-express');
    expect(res.isSupported).toBe(false);
    expect(res.methodId).toBeNull();
    expect(res.codeSize).toBe(4);
  });

  it('formats PAN with standard gaps (4 4 4 4)', () => {
    expect(formatCardPan('4507990000004905')).toBe('4507 9900 0000 4905');
    expect(formatCardPan('4507 9900')).toBe('4507 9900');
  });

  it('formats PAN for Amex gaps (4 6 5)', () => {
    expect(formatCardPan('378282246310005', [4, 10])).toBe('3782 822463 10005');
  });

  it('validates PAN with Luhn and network support', () => {
    const detectedVisa = detectCardNetwork('4507990000004905', configuredMethods);
    const validRes = validatePan('4507990000004905', detectedVisa, configuredMethods);
    expect(validRes.status).toBe('valid');
    expect(validRes.errorMessage).toBeNull();

    // Incomplete PAN is idle
    const incompleteRes = validatePan('450799', detectedVisa, configuredMethods);
    expect(incompleteRes.status).toBe('idle');

    // Invalid Luhn
    const invalidLuhnRes = validatePan('4507990000004906', detectedVisa, configuredMethods);
    expect(invalidLuhnRes.status).toBe('invalid');
    expect(invalidLuhnRes.errorMessage).toBe('Número de tarjeta inválido.');

    // Unsupported network (Amex with fake Luhn)
    const detectedAmex = detectCardNetwork('378282246310005', configuredMethods);
    const unsupportedRes = validatePan('378282246310005', detectedAmex, configuredMethods);
    expect(unsupportedRes.status).toBe('invalid');
    expect(unsupportedRes.errorMessage).toBe('Esta tarjeta no está disponible como medio de pago.');
  });

  it('formats and validates DNI', () => {
    expect(formatDni('40123456')).toBe('40.123.456');
    expect(validateDni('40.123.456').status).toBe('valid');
    expect(validateDni('12345').status).toBe('invalid');
    expect(validateDni('00000000').status).toBe('invalid');
    expect(validateDni('').status).toBe('idle');
  });

  it('validates CVV according to codeSize', () => {
    expect(validateCvv('123', 3).status).toBe('valid');
    expect(validateCvv('12', 3).status).toBe('invalid');
    expect(validateCvv('1234', 4).status).toBe('valid');
    expect(validateCvv('123', 4).status).toBe('invalid');
  });

  it('validates and normalizes cardholder name', () => {
    expect(validateCardholder('Juan Perez').status).toBe('valid');
    expect(validateCardholder('Tomás Pérez').status).toBe('valid');
    expect(normalizeCardholderName('  Tomás   D’Agostino-Núñez  ')).toBe("Tomas D'Agostino-Nunez");
    expect(validateCardholder('J').status).toBe('invalid');
    expect(validateCardholder('123456').status).toBe('invalid');
    expect(validateCardholder('---').status).toBe('invalid');
    expect(validateCardholder('').status).toBe('idle');
  });

  it('validates expiry against current date', () => {
    const fixedNow = new Date('2026-10-15T00:00:00Z');
    // Future month in current year
    expect(validateExpiry('11', '26', fixedNow).status).toBe('valid');
    // Current month in current year
    expect(validateExpiry('10', '26', fixedNow).status).toBe('valid');
    // Past month in current year
    expect(validateExpiry('09', '26', fixedNow).status).toBe('invalid');
    expect(validateExpiry('09', '26', fixedNow).errorMessage).toBe('La tarjeta está vencida.');
    // Future year
    expect(validateExpiry('01', '27', fixedNow).status).toBe('valid');
    // Past year
    expect(validateExpiry('12', '25', fixedNow).status).toBe('invalid');
  });

  it('provides month options with 12 months in Spanish', () => {
    expect(MONTH_OPTIONS).toHaveLength(12);
    expect(MONTH_OPTIONS[0].label).toBe('Enero (01)');
    expect(MONTH_OPTIONS[11].label).toBe('Diciembre (12)');
  });

  it('provides dynamic year options up to currentYear + 20', () => {
    const fixedNow = new Date('2026-10-15T00:00:00Z');
    const years = getYearOptions(fixedNow);
    expect(years).toHaveLength(21);
    expect(years[0].label).toBe('2026');
    expect(years[0].value).toBe('26');
    expect(years[20].label).toBe('2046');
    expect(years[20].value).toBe('46');
  });

  describe('Production Credit/Prepaid vs Debit, Maestro & Amex routing', () => {
    const prodMethods = [
      { id: 1, label: 'Visa' },
      { id: 31, label: 'Visa Débito' },
      { id: 104, label: 'Mastercard' },
      { id: 105, label: 'Mastercard Débito' },
      { id: 106, label: 'Maestro' },
      { id: 63, label: 'Cabal' },
      { id: 108, label: 'Cabal Débito' },
      { id: 111, label: 'American Express' },
    ];

    it('requires funding selection for dual-mode brands instead of guessing Credit', () => {
      const unresolvedVisa = detectCardNetwork('4507990000004905', prodMethods, null);
      expect(unresolvedVisa.brand).toBe('visa');
      expect(unresolvedVisa.isSupported).toBe(true);
      expect(unresolvedVisa.supportsCredit).toBe(true);
      expect(unresolvedVisa.supportsDebit).toBe(true);
      expect(unresolvedVisa.requiresFundingSelection).toBe(true);
      expect(unresolvedVisa.methodId).toBeNull();
    });

    it('routes Visa, Mastercard, and Cabal (including 627170, 603522, 604000, 604400) explicitly to Credit/Prepaid vs Debit IDs', () => {
      expect(detectCardNetwork('4507990000004905', prodMethods, 'credit').methodId).toBe(1);
      expect(detectCardNetwork('4507990000004905', prodMethods, 'debit').methodId).toBe(31);

      expect(detectCardNetwork('5142850020531006', prodMethods, 'credit').methodId).toBe(104);
      expect(detectCardNetwork('5142850020531006', prodMethods, 'debit').methodId).toBe(105);

      const cabalBins = ['5896570000000008', '6271700000000001', '6035220000000002', '6040000000000003', '6044000000000004'];
      for (const bin of cabalBins) {
        const unresolved = detectCardNetwork(bin, prodMethods, null);
        expect(unresolved.brand).toBe('cabal');
        expect(unresolved.requiresFundingSelection).toBe(true);
        expect(unresolved.methodId).toBeNull();

        const credit = detectCardNetwork(bin, prodMethods, 'credit');
        expect(credit.brand).toBe('cabal');
        expect(credit.methodId).toBe(63);
        expect(credit.requiresFundingSelection).toBe(false);

        const debit = detectCardNetwork(bin, prodMethods, 'debit');
        expect(debit.brand).toBe('cabal');
        expect(debit.methodId).toBe(108);
      }
    });

    it('routes Maestro to 106, American Express to 111, co-badged Naranja to Visa/MC, and blocks unsupported 589562 unless method 24 is configured', () => {
      const maestro = detectCardNetwork('501041115715933002', prodMethods, null);
      expect(maestro.brand).toBe('maestro');
      expect(maestro.methodId).toBe(106);
      expect(maestro.resolvedFundingType).toBe('debit');
      expect(maestro.requiresFundingSelection).toBe(false);

      // Mid-typing 14 digits of an 18-digit Maestro card stays idle instead of premature Luhn error
      const midTyping = validatePan('50104111571593', detectCardNetwork('50104111571593', prodMethods, 'debit'), prodMethods);
      expect(midTyping.status).toBe('idle');

      const amex = detectCardNetwork('378282246310005', prodMethods, null);
      expect(amex.brand).toBe('american-express');
      expect(amex.methodId).toBe(111);
      expect(amex.codeSize).toBe(4);
      expect(amex.resolvedFundingType).toBe('credit');
      expect(amex.requiresFundingSelection).toBe(false);

      // Proprietary Tarjeta Naranja (589562) is unsupported on site 93086439 unless method 24 is explicitly configured
      const naranjaClasica = detectCardNetwork('5895620000000002', prodMethods, null);
      expect(naranjaClasica.brand).toBe('naranja');
      expect(naranjaClasica.isSupported).toBe(false);
      expect(naranjaClasica.methodId).toBeNull();
      expect(validatePan('5895620000000002', naranjaClasica, prodMethods)).toEqual({
        status: 'invalid',
        errorMessage: 'Esta tarjeta no está disponible como medio de pago.',
      });

      const naranjaExplicit = detectCardNetwork('5895620000000002', [...prodMethods, { id: 24, label: 'Tarjeta Naranja' }], null);
      expect(naranjaExplicit.brand).toBe('naranja');
      expect(naranjaExplicit.isSupported).toBe(true);
      expect(naranjaExplicit.methodId).toBe(24);
      expect(naranjaExplicit.resolvedFundingType).toBe('credit');

      // Co-badged Naranja X Visa/MC BINs route through Visa (1) and Mastercard (104)
      const naranjaVisa = detectCardNetwork('4029180000000000', prodMethods, 'credit');
      expect(naranjaVisa.brand).toBe('visa');
      expect(naranjaVisa.methodId).toBe(1);

      const naranjaMaster = detectCardNetwork('5275720000000000', prodMethods, 'credit');
      expect(naranjaMaster.brand).toBe('mastercard');
      expect(naranjaMaster.methodId).toBe(104);
    });
  });
});
