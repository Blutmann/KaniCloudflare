import { getRequest } from '@tanstack/react-start/server';
import { createPaymentSupabaseClient } from './kani-payment-db.server';
import { createRequestSupabaseClient, getRequestAuthToken } from './kani-notifications.server';
import {
  type BenefitBatchCount,
  type BenefitCalculation,
  type BenefitCodeItem,
  type BenefitCodeType,
  type BenefitCodeUsageItem,
  type BenefitDurationUnit,
  type BenefitQuote,
  type BenefitUsageMode,
  type BenefitValidityType,
  BENEFIT_CODE_OUT_OF_BOOKING_WINDOW,
  DEFAULT_LIMITED_USE_MAX_USES,
  calculateBenefitAmounts,
  calculateValidityDates,
  generateBatchBenefitCodeString,
  generateBenefitCodeString,
  isValidBenefitCodeFormat,
  normalizeBenefitCode,
  validateBookingDateAgainstCodeValidity,
} from './kani-benefit-codes';
import { formatServiceName } from './kani-model';

const KANI_META_PREFIX = '[[KANI_META:';
const KANI_META_SUFFIX = ']]';

export interface BenefitCodeEmbeddedMeta {
  usageMode?: BenefitUsageMode;
  maxUses?: number | null;
  validityType?: BenefitValidityType;
  validFrom?: string | null;
  validUntil?: string | null;
  validityDurationValue?: number | null;
  validityDurationUnit?: BenefitDurationUnit | null;
  restrictToBookingDate?: boolean;
  timesUsed?: number;
  deletedAt?: string | null;
  deletedByUserId?: string | null;
  deletedByDisplayName?: string | null;
  lastEditedAt?: string | null;
  lastEditedByUserId?: string | null;
  lastEditedByDisplayName?: string | null;
}

export function parseInternalNoteMetadata(rawNote: string | null | undefined): {
  cleanNote: string | null;
  meta: BenefitCodeEmbeddedMeta | null;
} {
  if (!rawNote || typeof rawNote !== 'string') {
    return { cleanNote: null, meta: null };
  }
  const idx = rawNote.lastIndexOf(KANI_META_PREFIX);
  if (idx === -1 || !rawNote.endsWith(KANI_META_SUFFIX)) {
    return { cleanNote: rawNote.trim() || null, meta: null };
  }
  const cleanPart = rawNote.slice(0, idx).trim();
  const jsonPart = rawNote.slice(idx + KANI_META_PREFIX.length, rawNote.length - KANI_META_SUFFIX.length);
  try {
    const parsed = JSON.parse(jsonPart) as BenefitCodeEmbeddedMeta;
    return {
      cleanNote: cleanPart || null,
      meta: parsed && typeof parsed === 'object' ? parsed : null,
    };
  } catch {
    return { cleanNote: rawNote.trim() || null, meta: null };
  }
}

export function encodeInternalNoteWithMetadata(
  cleanNote: string | null | undefined,
  meta: BenefitCodeEmbeddedMeta
): string {
  const base = (cleanNote ?? '').trim();
  const json = JSON.stringify(meta);
  return base ? `${base}\n${KANI_META_PREFIX}${json}${KANI_META_SUFFIX}` : `${KANI_META_PREFIX}${json}${KANI_META_SUFFIX}`;
}

export function normalizeBenefitCodeRow(
  raw: any,
  appointmentUsages?: BenefitCodeUsageItem[]
): BenefitCodeItem {
  const rawNote = raw?.internalNote ?? raw?.internal_note ?? null;
  const { cleanNote, meta } = parseInternalNoteMetadata(rawNote);
  const code = String(raw?.code || '');

  const usageMode: BenefitUsageMode =
    raw?.usageMode ||
    raw?.usage_mode ||
    meta?.usageMode ||
    'SINGLE_USE';

  const validityType: BenefitValidityType =
    raw?.validityType ||
    raw?.validity_type ||
    meta?.validityType ||
    'NO_EXPIRATION';

  const createdAt: string =
    raw?.createdAt ||
    raw?.created_at ||
    new Date().toISOString();

  const updatedAt: string =
    raw?.updatedAt ||
    raw?.updated_at ||
    createdAt;

  const validFrom: string =
    raw?.validFrom ||
    raw?.valid_from ||
    meta?.validFrom ||
    createdAt;

  const validUntil: string | null =
    raw?.validUntil ??
    raw?.valid_until ??
    meta?.validUntil ??
    null;

  const validityDurationValue: number | null =
    raw?.validityDurationValue ??
    raw?.validity_duration_value ??
    meta?.validityDurationValue ??
    null;

  const validityDurationUnit: BenefitDurationUnit | null =
    raw?.validityDurationUnit ??
    raw?.validity_duration_unit ??
    meta?.validityDurationUnit ??
    null;

  const rawRestrictToBookingDate =
    typeof raw?.restrictToBookingDate === 'boolean'
      ? raw.restrictToBookingDate
      : typeof raw?.restrict_to_booking_date === 'boolean'
        ? raw.restrict_to_booking_date
        : typeof meta?.restrictToBookingDate === 'boolean'
          ? meta.restrictToBookingDate
          : false;

  const restrictToBookingDate: boolean =
    validityType === 'NO_EXPIRATION' ? false : Boolean(rawRestrictToBookingDate);

  const deletedAt: string | null =
    raw?.deletedAt ??
    raw?.deleted_at ??
    meta?.deletedAt ??
    null;

  const deletedByUserId: string | null =
    raw?.deletedByUserId ??
    raw?.deleted_by_user_id ??
    meta?.deletedByUserId ??
    null;

  const deletedByDisplayName: string | null =
    raw?.deletedByDisplayName ??
    raw?.deleted_by_display_name ??
    meta?.deletedByDisplayName ??
    null;

  const consumedAt: string | null = raw?.consumedAt ?? raw?.consumed_at ?? null;
  const consumedAppointmentId: string | null = raw?.consumedAppointmentId ?? raw?.consumed_appointment_id ?? null;

  // Merge RPC usages and appointment usages deduplicated by appointmentId
  const rawUsages: BenefitCodeUsageItem[] = Array.isArray(raw?.usages) ? raw.usages : [];
  const mergedUsagesMap = new Map<string, BenefitCodeUsageItem>();
  for (const u of rawUsages) {
    if (u && u.appointmentId) {
      mergedUsagesMap.set(u.appointmentId, {
        ...u,
        serviceName: u.serviceName ? formatServiceName(u.serviceName) : u.serviceName,
      });
    }
  }
  if (Array.isArray(appointmentUsages)) {
    for (const u of appointmentUsages) {
      if (u && u.appointmentId && !mergedUsagesMap.has(u.appointmentId)) {
        mergedUsagesMap.set(u.appointmentId, u);
      }
    }
  }
  // If single consumption exists on the code row itself and isn't in usages yet, include it
  if (consumedAppointmentId && !mergedUsagesMap.has(consumedAppointmentId)) {
    mergedUsagesMap.set(consumedAppointmentId, {
      id: `usage-${consumedAppointmentId}`,
      appointmentId: consumedAppointmentId,
      requestNumber: raw?.appointmentRequestNumber ?? null,
      bookingDate: raw?.appointmentDate ?? null,
      bookingTime: raw?.appointmentTime ?? null,
      appointmentStatus: raw?.appointmentStatus ?? null,
      serviceName: raw?.appointmentService ? formatServiceName(raw.appointmentService) : null,
      barberName: raw?.appointmentBarber ?? null,
      clientId: raw?.consumedClientId ?? raw?.consumed_client_id ?? null,
      clientName: raw?.clientName ?? null,
      clientPhone: raw?.clientPhone ?? null,
      clientEmail: raw?.clientEmail ?? null,
      usedAt: consumedAt || updatedAt,
      originalPriceArs: raw?.originalPriceArs ?? raw?.original_price_ars ?? null,
      discountAmountArs: raw?.discountAmountArs ?? raw?.discount_amount_ars ?? null,
      finalPriceArs: raw?.finalPriceArs ?? raw?.final_price_ars ?? null,
      onlineDepositArs: raw?.onlineDepositArs ?? raw?.online_deposit_ars ?? null,
      inPersonBalanceArs: raw?.inPersonBalanceArs ?? raw?.in_person_balance_ars ?? null,
      isAppointmentCancelled: Boolean(raw?.isAppointmentCancelled || raw?.appointmentStatus === 'CANCELLED'),
    });
  }

  const usages = Array.from(mergedUsagesMap.values()).sort(
    (a, b) => new Date(b.usedAt || 0).getTime() - new Date(a.usedAt || 0).getTime()
  );

  const explicitMaxUses = raw?.maxUses ?? raw?.max_uses ?? meta?.maxUses;
  const maxUses: number | null =
    usageMode === 'LIMITED_USE'
      ? (typeof explicitMaxUses === 'number' && explicitMaxUses > 0 ? explicitMaxUses : DEFAULT_LIMITED_USE_MAX_USES)
      : usageMode === 'SINGLE_USE'
        ? 1
        : null;

  const explicitTimesUsed = raw?.timesUsed ?? raw?.times_used ?? meta?.timesUsed;
  const timesUsed = Math.max(
    typeof explicitTimesUsed === 'number' ? explicitTimesUsed : 0,
    usages.length,
    consumedAt || consumedAppointmentId || raw?.status === 'CONSUMED' ? 1 : 0
  );

  // If a REUSABLE or non-exhausted LIMITED_USE code was marked CONSUMED by a legacy RPC/trigger,
  // its effective raw status is ACTIVE
  let effectiveRawStatus = raw?.status || 'ACTIVE';
  if (usageMode === 'REUSABLE' && effectiveRawStatus === 'CONSUMED') {
    effectiveRawStatus = 'ACTIVE';
  }
  if (usageMode === 'LIMITED_USE' && maxUses !== null) {
    if (timesUsed >= maxUses) {
      effectiveRawStatus = 'CONSUMED';
    } else if (effectiveRawStatus === 'CONSUMED') {
      effectiveRawStatus = 'ACTIVE';
    }
  }
  if (deletedAt) {
    effectiveRawStatus = 'DELETED';
  }

  const latestUsage = usages[0];

  const normalized: any = {
    ...raw,
    id: raw?.id,
    code,
    type: raw?.type,
    usageMode,
    usage_mode: usageMode,
    maxUses,
    max_uses: maxUses,
    validityType,
    validity_type: validityType,
    validFrom,
    valid_from: validFrom,
    validUntil,
    valid_until: validUntil,
    validityDurationValue,
    validity_duration_value: validityDurationValue,
    validityDurationUnit,
    validity_duration_unit: validityDurationUnit,
    restrictToBookingDate,
    restrict_to_booking_date: restrictToBookingDate,
    timesUsed,
    times_used: timesUsed,
    internalNote: cleanNote,
    internal_note: cleanNote,
    status: effectiveRawStatus,
    rawStatus: raw?.status,
    createdByUserId: raw?.createdByUserId ?? raw?.created_by_user_id ?? null,
    createdByDisplayName: raw?.createdByDisplayName ?? raw?.created_by_display_name ?? 'Administrador',
    createdAt,
    created_at: createdAt,
    updatedAt,
    updated_at: updatedAt,
    lastEditedAt: raw?.lastEditedAt ?? raw?.last_edited_at ?? meta?.lastEditedAt ?? null,
    lastEditedByUserId: raw?.lastEditedByUserId ?? raw?.last_edited_by_user_id ?? meta?.lastEditedByUserId ?? null,
    lastEditedByDisplayName: raw?.lastEditedByDisplayName ?? raw?.last_edited_by_display_name ?? meta?.lastEditedByDisplayName ?? null,
    deletedAt,
    deleted_at: deletedAt,
    deletedByUserId,
    deleted_by_user_id: deletedByUserId,
    deletedByDisplayName,
    deleted_by_display_name: deletedByDisplayName,
    consumedAt: consumedAt ?? latestUsage?.usedAt ?? null,
    consumed_at: consumedAt ?? latestUsage?.usedAt ?? null,
    consumedAppointmentId: consumedAppointmentId ?? latestUsage?.appointmentId ?? null,
    consumed_appointment_id: consumedAppointmentId ?? latestUsage?.appointmentId ?? null,
    consumedClientId: raw?.consumedClientId ?? raw?.consumed_client_id ?? latestUsage?.clientId ?? null,
    clientName: raw?.clientName ?? latestUsage?.clientName ?? null,
    clientPhone: raw?.clientPhone ?? latestUsage?.clientPhone ?? null,
    clientEmail: raw?.clientEmail ?? latestUsage?.clientEmail ?? null,
    appointmentRequestNumber: raw?.appointmentRequestNumber ?? latestUsage?.requestNumber ?? null,
    appointmentDate: raw?.appointmentDate ?? latestUsage?.bookingDate ?? null,
    appointmentTime: raw?.appointmentTime ?? latestUsage?.bookingTime ?? null,
    appointmentStatus: raw?.appointmentStatus ?? latestUsage?.appointmentStatus ?? null,
    appointmentService: raw?.appointmentService
      ? formatServiceName(raw.appointmentService)
      : latestUsage?.serviceName ?? null,
    appointmentBarber: raw?.appointmentBarber ?? latestUsage?.barberName ?? null,
    originalPriceArs: raw?.originalPriceArs ?? raw?.original_price_ars ?? latestUsage?.originalPriceArs ?? null,
    discountAmountArs: raw?.discountAmountArs ?? raw?.discount_amount_ars ?? latestUsage?.discountAmountArs ?? null,
    finalPriceArs: raw?.finalPriceArs ?? raw?.final_price_ars ?? latestUsage?.finalPriceArs ?? null,
    onlineDepositArs: raw?.onlineDepositArs ?? raw?.online_deposit_ars ?? latestUsage?.onlineDepositArs ?? null,
    inPersonBalanceArs: raw?.inPersonBalanceArs ?? raw?.in_person_balance_ars ?? latestUsage?.inPersonBalanceArs ?? null,
    isAppointmentCancelled: Boolean(
      raw?.isAppointmentCancelled ?? (raw?.appointmentStatus === 'CANCELLED' || latestUsage?.isAppointmentCancelled)
    ),
    usages,
  };

  return normalized as BenefitCodeItem;
}

function isSchemaCacheMissingError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  return (
    code === 'PGRST202' ||
    msg.includes('schema cache') ||
    msg.includes('Could not find the function')
  );
}

/**
 * Validates that the request or provided token belongs to an active ADMIN staff member.
 * Throws an explicit error if unauthorized or unauthenticated.
 */
export async function assertAdminSession(explicitToken?: string): Promise<{
  userId: string;
  token: string;
  profile: { role: string; display_name: string | null; active: boolean };
  supabase: any;
}> {
  let token = explicitToken?.trim();
  if (!token) {
    try {
      token = getRequestAuthToken();
    } catch {
      // ignore
    }
  }

  if (!token) {
    throw new Error('AUTH_REQUIRED: Debe iniciar sesión como administrador para gestionar códigos de beneficio.');
  }

  const supabase = await createRequestSupabaseClient(token);
  const { data: { user }, error: userError } = await supabase.auth.getUser(token);
  if (userError || !user) {
    const isExpired = userError?.message?.toLowerCase().includes('expired') || (userError as any)?.status === 401;
    throw new Error(
      isExpired
        ? 'SESSION_EXPIRED: Su sesión ha expirado. Por favor, vuelva a iniciar sesión.'
        : 'SESSION_INVALID: Sesión inválida o expirada. Por favor, vuelva a iniciar sesión.'
    );
  }

  const { data: profile, error: profileError } = await supabase
    .from('staff_profiles')
    .select('role, display_name, active')
    .eq('user_id', user.id)
    .maybeSingle();

  if (profileError || !profile || !profile.active || profile.role !== 'ADMIN') {
    throw new Error('UNAUTHORIZED_ADMIN_ONLY: Acceso denegado. Se requieren permisos de administrador.');
  }

  return {
    userId: user.id,
    token,
    profile: profile as { role: string; display_name: string | null; active: boolean },
    supabase,
  };
}

/**
 * Lists benefit codes for admin maintenance view.
 * Requires ADMIN role checked via Supabase session.
 * Preserves exact RPC signature when called without optional parameters,
 * and falls back seamlessly if the schema cache has not yet reloaded the parameterized signature.
 */
export async function adminListBenefitCodes(authToken?: string, includeDeleted?: boolean): Promise<BenefitCodeItem[]> {
  const { supabase } = await assertAdminSession(authToken);
  let res = includeDeleted !== undefined
    ? await supabase.rpc('admin_list_benefit_codes', { p_include_deleted: includeDeleted })
    : await supabase.rpc('admin_list_benefit_codes');

  // Fallback: If PostgREST reports PGRST202 (parameterized signature not found in schema cache),
  // retry calling the legacy zero-argument function admin_list_benefit_codes()
  if (res.error && isSchemaCacheMissingError(res.error) && includeDeleted !== undefined) {
    console.warn('[Kani Benefit Codes] Parameterized admin_list_benefit_codes not found in schema cache, retrying 0-arg signature:', res.error.message);
    res = await supabase.rpc('admin_list_benefit_codes');
  }

  if (res.error) {
    console.error('[Kani Benefit Codes] Error fetching admin list:', res.error);
    throw new Error(res.error.message || 'Error al consultar códigos de beneficio');
  }

  const rawList = (res.data as any[]) || [];

  // Enrich with 1:N appointment usages from public.appointments when service-role DB client is available
  const usagesByCode = new Map<string, BenefitCodeUsageItem[]>();
  try {
    const db = await createPaymentSupabaseClient();
    if (db && typeof db.from === 'function') {
      const { data: appts } = await db
        .from('appointments')
        .select('id, request_number, booking_date, start_time, status, created_at, benefit_code_id, benefit_code, benefit_original_price_ars, benefit_discount_amount_ars, benefit_final_price_ars, benefit_online_deposit_ars, benefit_in_person_balance_ars, client_id, clients(id, name, phone, email), services(name), barbers(name)')
        .not('benefit_code', 'is', null)
        .order('created_at', { ascending: false });

      if (Array.isArray(appts)) {
        for (const a of appts as any[]) {
          const codeKey = normalizeBenefitCode(a.benefit_code);
          if (!codeKey) continue;
          const clientObj = Array.isArray(a.clients) ? a.clients[0] : a.clients;
          const serviceObj = Array.isArray(a.services) ? a.services[0] : a.services;
          const barberObj = Array.isArray(a.barbers) ? a.barbers[0] : a.barbers;
          const usageItem: BenefitCodeUsageItem = {
            id: `appt-${a.id}`,
            appointmentId: a.id,
            requestNumber: a.request_number ?? null,
            bookingDate: a.booking_date ?? null,
            bookingTime: typeof a.start_time === 'string' ? a.start_time.slice(0, 5) : null,
            appointmentStatus: a.status ?? null,
            serviceName: serviceObj?.name ? formatServiceName(serviceObj.name) : null,
            barberName: barberObj?.name ?? null,
            clientId: a.client_id ?? clientObj?.id ?? null,
            clientName: clientObj?.name ?? null,
            clientPhone: clientObj?.phone ?? null,
            clientEmail: clientObj?.email ?? null,
            usedAt: a.created_at || new Date().toISOString(),
            originalPriceArs: a.benefit_original_price_ars ?? null,
            discountAmountArs: a.benefit_discount_amount_ars ?? null,
            finalPriceArs: a.benefit_final_price_ars ?? null,
            onlineDepositArs: a.benefit_online_deposit_ars ?? null,
            inPersonBalanceArs: a.benefit_in_person_balance_ars ?? null,
            isAppointmentCancelled: a.status === 'CANCELLED',
          };
          const list = usagesByCode.get(codeKey) || [];
          list.push(usageItem);
          usagesByCode.set(codeKey, list);
        }
      }

      // Auto-heal any REUSABLE code that a legacy trigger/RPC marked as CONSUMED
      for (const rawItem of rawList) {
        const normalizedItem = normalizeBenefitCodeRow(rawItem);
        if (normalizedItem.usageMode === 'REUSABLE' && rawItem.status === 'CONSUMED' && !normalizedItem.deletedAt) {
          await db
            .from('benefit_codes')
            .update({ status: 'ACTIVE', updated_at: new Date().toISOString() })
            .eq('id', rawItem.id);
          rawItem.status = 'ACTIVE';
        }
      }
    }
  } catch {
    // Best-effort enrichment; never fail listing if service client is unavailable in unit tests
  }

  const mapped = rawList.map(item =>
    normalizeBenefitCodeRow(item, usagesByCode.get(normalizeBenefitCode(item.code)))
  );

  if (includeDeleted === false) {
    return mapped.filter(item => !item.deletedAt);
  }

  return mapped;
}

/**
 * Verifies an active internal staff session (ADMIN, MANAGER, or BARBER) for read-only discount consultation.
 */
export async function assertStaffReadSession(explicitToken?: string): Promise<{
  userId: string;
  token: string;
  profile: { role: string; display_name: string | null; active: boolean; barber_id: string | null };
  supabase: any;
}> {
  let token = explicitToken?.trim();
  if (!token) {
    try {
      token = getRequestAuthToken();
    } catch {
      // ignore
    }
  }

  if (!token) {
    throw new Error('AUTH_REQUIRED: Debe iniciar sesión para consultar códigos de beneficio.');
  }

  const supabase = await createRequestSupabaseClient(token);
  const { data: { user }, error: userError } = await supabase.auth.getUser(token);
  if (userError || !user) {
    const isExpired = userError?.message?.toLowerCase().includes('expired') || (userError as any)?.status === 401;
    throw new Error(
      isExpired
        ? 'SESSION_EXPIRED: Su sesión ha expirado. Por favor, vuelva a iniciar sesión.'
        : 'SESSION_INVALID: Sesión inválida o expirada. Por favor, vuelva a iniciar sesión.'
    );
  }

  const { data: profile, error: profileError } = await supabase
    .from('staff_profiles')
    .select('role, display_name, active, barber_id')
    .eq('user_id', user.id)
    .maybeSingle();

  const { validStaffScope } = await import('./kani-permissions');
  const allowedRole = profile?.role === 'ADMIN' || profile?.role === 'MANAGER' || profile?.role === 'BARBER';
  if (profileError || !profile || !profile.active || !allowedRole || !validStaffScope(profile)) {
    throw new Error('UNAUTHORIZED_STAFF_ONLY: Acceso denegado.');
  }

  return {
    userId: user.id,
    token,
    profile: profile as { role: string; display_name: string | null; active: boolean; barber_id: string | null },
    supabase,
  };
}

/**
 * Read-only listing of non-deleted benefit codes for ADMIN, MANAGER, and BARBER.
 * Excludes cancelled bookings and voided payments from effective usage history.
 */
export async function staffListBenefitCodesReadOnly(authToken?: string): Promise<BenefitCodeItem[]> {
  const { supabase, profile } = await assertStaffReadSession(authToken);
  const { isStaffOperator } = await import('./kani-permissions');
  const isOperator = isStaffOperator(profile.role);
  const scopedBarberId = isOperator ? null : profile.barber_id;

  let rawList: any[] = [];
  const db = await createPaymentSupabaseClient();
  if (db && typeof db.from === 'function') {
    const { data: tableRows, error: tableError } = await db
      .from('benefit_codes')
      .select('*')
      .order('created_at', { ascending: false });
    if (tableError) {
      throw new Error(tableError.message || 'Error al consultar códigos de beneficio');
    }
    if (Array.isArray(tableRows)) {
      rawList = tableRows;
    }
  } else {
    const staffRes = await supabase.rpc('staff_list_benefit_codes');
    if (!staffRes.error && Array.isArray(staffRes.data)) {
      rawList = staffRes.data;
    } else if (staffRes.error) {
      throw new Error(staffRes.error.message || 'Error al consultar códigos de beneficio');
    }
  }

  const usagesByCode = new Map<string, BenefitCodeUsageItem[]>();
  const voidedAppointmentIds = new Set<string>();

  try {
    const db = await createPaymentSupabaseClient();
    if (db && typeof db.from === 'function') {
      const { data: voidedPayments } = await db
        .from('payments')
        .select('appointment_id, status, service_name')
        .or('status.eq.VOIDED,service_name.eq.Anulado');
      if (Array.isArray(voidedPayments)) {
        for (const p of voidedPayments as any[]) {
          if (p?.appointment_id) voidedAppointmentIds.add(String(p.appointment_id));
        }
      }

      let apptsQuery = db
        .from('appointments')
        .select('id, barber_id, request_number, booking_date, start_time, status, created_at, benefit_code_id, benefit_code, benefit_original_price_ars, benefit_discount_amount_ars, benefit_final_price_ars, benefit_online_deposit_ars, benefit_in_person_balance_ars, client_id, clients(id, name, phone, email), services(name), barbers(name)')
        .not('benefit_code', 'is', null)
        .order('created_at', { ascending: false });
      if (scopedBarberId) {
        apptsQuery = apptsQuery.eq('barber_id', scopedBarberId);
      }
      const { data: appts } = await apptsQuery;

      if (Array.isArray(appts)) {
        for (const a of appts as any[]) {
          if (scopedBarberId && a.barber_id !== scopedBarberId) continue;
          const codeKey = normalizeBenefitCode(a.benefit_code);
          if (!codeKey) continue;
          const isCancelled = a.status === 'CANCELLED' || voidedAppointmentIds.has(String(a.id));
          if (isCancelled) continue;

          const clientObj = Array.isArray(a.clients) ? a.clients[0] : a.clients;
          const serviceObj = Array.isArray(a.services) ? a.services[0] : a.services;
          const barberObj = Array.isArray(a.barbers) ? a.barbers[0] : a.barbers;
          const usageItem: BenefitCodeUsageItem = {
            id: `appt-${a.id}`,
            appointmentId: a.id,
            requestNumber: a.request_number ?? null,
            bookingDate: a.booking_date ?? null,
            bookingTime: typeof a.start_time === 'string' ? a.start_time.slice(0, 5) : null,
            appointmentStatus: a.status ?? null,
            serviceName: serviceObj?.name ? formatServiceName(serviceObj.name) : null,
            barberName: barberObj?.name ?? null,
            clientId: a.client_id ?? clientObj?.id ?? null,
            clientName: clientObj?.name ?? null,
            clientPhone: isOperator ? (clientObj?.phone ?? null) : null,
            clientEmail: isOperator ? (clientObj?.email ?? null) : null,
            usedAt: a.created_at || new Date().toISOString(),
            originalPriceArs: a.benefit_original_price_ars ?? null,
            discountAmountArs: a.benefit_discount_amount_ars ?? null,
            finalPriceArs: a.benefit_final_price_ars ?? null,
            onlineDepositArs: a.benefit_online_deposit_ars ?? null,
            inPersonBalanceArs: a.benefit_in_person_balance_ars ?? null,
            isAppointmentCancelled: false,
          };
          const list = usagesByCode.get(codeKey) || [];
          list.push(usageItem);
          usagesByCode.set(codeKey, list);
        }
      }
    }
  } catch {
    // Best-effort enrichment
  }

  return rawList
    .map((item) => {
      const normalized = normalizeBenefitCodeRow(item, usagesByCode.get(normalizeBenefitCode(item.code)));
      const effectiveUsages = normalized.usages.filter(
        (u) => !u.isAppointmentCancelled && u.appointmentStatus !== 'CANCELLED' && !voidedAppointmentIds.has(String(u.appointmentId)),
      );
      return {
        ...normalized,
        usages: effectiveUsages,
        timesUsed: effectiveUsages.length > 0 ? effectiveUsages.length : normalized.timesUsed,
        times_used: effectiveUsages.length > 0 ? effectiveUsages.length : normalized.timesUsed,
      };
    });
}

/**
 * Creates a new benefit code from the admin maintenance panel.
 * Supports usage mode (SINGLE_USE / LIMITED_USE / REUSABLE) and the 5 validity options.
 */
export async function adminCreateBenefitCode(params: {
  type: BenefitCodeType;
  internalNote?: string;
  code?: string;
  usageMode?: BenefitUsageMode;
  maxUses?: number;
  validityType?: BenefitValidityType;
  startDate?: string;
  endDate?: string;
  durationValue?: number;
  durationUnit?: BenefitDurationUnit;
  restrictToBookingDate?: boolean;
  token?: string;
}): Promise<BenefitCodeItem> {
  const { supabase } = await assertAdminSession(params.token);
  const generatedCode = params.code ? normalizeBenefitCode(params.code) : generateBenefitCodeString();

  if (
    'usageMode' in params &&
    params.usageMode !== undefined &&
    params.usageMode !== 'SINGLE_USE' &&
    params.usageMode !== 'LIMITED_USE' &&
    params.usageMode !== 'REUSABLE'
  ) {
    throw new Error('INVALID_USAGE_MODE: La modalidad debe ser SINGLE_USE, LIMITED_USE o REUSABLE.');
  }

  const usageMode: BenefitUsageMode = params.usageMode || 'SINGLE_USE';
  const maxUses: number | null =
    usageMode === 'LIMITED_USE'
      ? Math.max(1, Math.round(Number(params.maxUses) || DEFAULT_LIMITED_USE_MAX_USES))
      : usageMode === 'SINGLE_USE'
        ? 1
        : null;
  const validityType = params.validityType || 'NO_EXPIRATION';
  const restrictToBookingDate: boolean =
    validityType === 'NO_EXPIRATION'
      ? false
      : params.restrictToBookingDate !== undefined
        ? Boolean(params.restrictToBookingDate)
        : true;

  const dates = calculateValidityDates({
    validityType,
    startDate: params.startDate,
    endDate: params.endDate,
    durationValue: params.durationValue,
    durationUnit: params.durationUnit,
  });

  if (!dates.isValid && dates.error) {
    throw new Error(`VALIDITY_ERROR: ${dates.error}`);
  }

  const embeddedMeta: BenefitCodeEmbeddedMeta = {
    usageMode,
    maxUses,
    validityType,
    validFrom: dates.validFromIso,
    validUntil: dates.validUntilIso,
    validityDurationValue: params.durationValue ?? null,
    validityDurationUnit: params.durationUnit ?? null,
    restrictToBookingDate,
    timesUsed: 0,
    deletedAt: null,
  };

  const noteWithMeta = encodeInternalNoteWithMetadata(params.internalNote || null, embeddedMeta);

  const baseRpcParams: Record<string, any> = {
    p_type: params.type,
    p_internal_note: params.internalNote || null,
    p_code: generatedCode,
    p_usage_mode: usageMode,
    p_validity_type: validityType,
    p_valid_from: dates.validFromIso,
    p_valid_until: dates.validUntilIso,
    p_duration_value: params.durationValue || null,
    p_duration_unit: params.durationUnit || null,
  };

  const firstAttemptParams: Record<string, any> = {
    ...baseRpcParams,
    ...(usageMode === 'LIMITED_USE' ? { p_max_uses: maxUses } : {}),
    ...(restrictToBookingDate ? { p_restrict_to_booking_date: true } : {}),
  };

  let res = await supabase.rpc('admin_create_benefit_code', firstAttemptParams);

  // Fallback: if 11-param restrict_to_booking_date signature isn't migrated yet on remote DB,
  // retry without p_restrict_to_booking_date and persist restrictToBookingDate in internal_note metadata.
  if (res.error && restrictToBookingDate && isSchemaCacheMissingError(res.error)) {
    console.warn('[Kani Benefit Codes] restrict_to_booking_date RPC not yet available in schema cache, falling back to metadata-backed note:', res.error.message);
    res = await supabase.rpc(
      'admin_create_benefit_code',
      usageMode === 'LIMITED_USE'
        ? { ...baseRpcParams, p_internal_note: noteWithMeta, p_max_uses: maxUses }
        : { ...baseRpcParams, p_internal_note: noteWithMeta }
    );
  }

  // Fallback: if 10-param LIMITED_USE signature isn't migrated yet on remote DB,
  // persist LIMITED_USE + maxUses inside internal_note metadata on top of REUSABLE/legacy RPC.
  if (
    res.error &&
    usageMode === 'LIMITED_USE' &&
    (isSchemaCacheMissingError(res.error) || String(res.error.message || '').includes('INVALID_USAGE_MODE'))
  ) {
    console.warn('[Kani Benefit Codes] LIMITED_USE RPC not yet available in schema cache, falling back to metadata-backed REUSABLE:', res.error.message);
    res = await supabase.rpc('admin_create_benefit_code', {
      ...baseRpcParams,
      p_internal_note: noteWithMeta,
      p_usage_mode: 'REUSABLE',
    });
  }

  // Fallback: If PostgREST has the legacy 3-param signature in schema cache,
  // explicitly persist expansion metadata (usageMode + maxUses + validity + restrictToBookingDate) inside internal_note.
  if (res.error && isSchemaCacheMissingError(res.error)) {
    console.warn('[Kani Benefit Codes] 9-param admin_create_benefit_code not found, retrying 3-param legacy signature:', res.error.message);
    res = await supabase.rpc('admin_create_benefit_code', {
      p_type: params.type,
      p_internal_note: noteWithMeta,
      p_code: generatedCode,
    });
  }

  if (res.error) {
    console.error('[Kani Benefit Codes] Error creating code:', res.error);
    throw new Error(res.error.message || 'Error al generar código de beneficio');
  }

  let rawItem = (res.data as any) || {};
  const persistedMeta = parseInternalNoteMetadata(rawItem.internal_note ?? rawItem.internalNote).meta;
  const persistedUsageMode = rawItem.usage_mode || rawItem.usageMode || persistedMeta?.usageMode;
  const persistedRestrict =
    typeof rawItem.restrict_to_booking_date === 'boolean'
      ? rawItem.restrict_to_booking_date
      : typeof rawItem.restrictToBookingDate === 'boolean'
        ? rawItem.restrictToBookingDate
        : persistedMeta?.restrictToBookingDate;

  if (rawItem.id && (persistedUsageMode !== usageMode || (restrictToBookingDate && persistedRestrict !== true))) {
    try {
      const db = await createPaymentSupabaseClient();
      if (db && typeof db.from === 'function') {
        const { data: updatedRow } = await db
          .from('benefit_codes')
          .update({ internal_note: noteWithMeta })
          .eq('id', rawItem.id)
          .select('*')
          .maybeSingle();
        if (updatedRow) {
          rawItem = updatedRow;
        }
      }
    } catch {
      // ignore if service client is mocked in unit tests
    }
  }

  return normalizeBenefitCodeRow({
    ...rawItem,
    code: rawItem.code || generatedCode,
    type: rawItem.type || params.type,
    internal_note: rawItem.internal_note ?? noteWithMeta,
    status: rawItem.status || 'ACTIVE',
    usage_mode: persistedMeta?.usageMode || rawItem.usage_mode || usageMode,
    max_uses: rawItem.max_uses ?? persistedMeta?.maxUses ?? maxUses,
    validity_type: rawItem.validity_type || validityType,
    valid_from: rawItem.valid_from || dates.validFromIso,
    valid_until: rawItem.valid_until ?? dates.validUntilIso,
    validity_duration_value: rawItem.validity_duration_value ?? params.durationValue ?? null,
    validity_duration_unit: rawItem.validity_duration_unit ?? params.durationUnit ?? null,
    restrict_to_booking_date:
      typeof rawItem.restrict_to_booking_date === 'boolean'
        ? rawItem.restrict_to_booking_date
        : typeof persistedMeta?.restrictToBookingDate === 'boolean'
          ? persistedMeta.restrictToBookingDate
          : restrictToBookingDate,
    times_used: rawItem.times_used ?? 0,
    deleted_at: rawItem.deleted_at || null,
    usages: rawItem.usages || [],
  });
}

/**
 * Creates 1, 5, or 10 guaranteed-unique benefit codes in batch.
 * Accepts an optional prefix (used as prefix for batchCount > 1, or exact custom code for batchCount === 1).
 */
export async function adminCreateBenefitCodesBatch(params: {
  type: BenefitCodeType;
  usageMode: BenefitUsageMode;
  batchCount: BenefitBatchCount;
  maxUses?: number;
  prefix?: string;
  code?: string;
  internalNote?: string;
  validityType?: BenefitValidityType;
  startDate?: string;
  endDate?: string;
  durationValue?: number;
  durationUnit?: BenefitDurationUnit;
  restrictToBookingDate?: boolean;
  token?: string;
}): Promise<BenefitCodeItem[]> {
  if (params.batchCount !== 1 && params.batchCount !== 5 && params.batchCount !== 10) {
    throw new Error('INVALID_BATCH_COUNT: La cantidad debe ser 1, 5 o 10.');
  }

  if (params.batchCount === 1) {
    const single = await adminCreateBenefitCode({
      type: params.type,
      usageMode: params.usageMode,
      maxUses: params.maxUses,
      code: params.code ?? params.prefix,
      internalNote: params.internalNote,
      validityType: params.validityType,
      startDate: params.startDate,
      endDate: params.endDate,
      durationValue: params.durationValue,
      durationUnit: params.durationUnit,
      restrictToBookingDate: params.restrictToBookingDate,
      token: params.token,
    });
    return [single];
  }

  // Verify admin session once up-front
  await assertAdminSession(params.token);

  // Best-effort preload of existing codes to avoid collisions before hitting DB
  const takenCodes = new Set<string>();
  try {
    const db = await createPaymentSupabaseClient();
    if (db && typeof db.from === 'function') {
      const { data: existingRows } = await db.from('benefit_codes').select('code');
      if (Array.isArray(existingRows)) {
        for (const r of existingRows as Array<{ code?: string }>) {
          const norm = normalizeBenefitCode(r?.code);
          if (norm) takenCodes.add(norm);
        }
      }
    }
  } catch {
    // Proceed; DB unique check + retry loop guarantees uniqueness
  }

  const prefix = (params.prefix ?? params.code ?? '').trim() || undefined;
  const created: BenefitCodeItem[] = [];

  for (let i = 0; i < params.batchCount; i++) {
    let createdItem: BenefitCodeItem | null = null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 10; attempt++) {
      let candidate = generateBatchBenefitCodeString(prefix);
      for (let genAttempt = 0; genAttempt < 15 && takenCodes.has(candidate); genAttempt++) {
        candidate = generateBatchBenefitCodeString(prefix);
      }
      takenCodes.add(candidate);

      try {
        createdItem = await adminCreateBenefitCode({
          type: params.type,
          usageMode: params.usageMode,
          maxUses: params.maxUses,
          code: candidate,
          internalNote: params.internalNote,
          validityType: params.validityType,
          startDate: params.startDate,
          endDate: params.endDate,
          durationValue: params.durationValue,
          durationUnit: params.durationUnit,
          restrictToBookingDate: params.restrictToBookingDate,
          token: params.token,
        });
        break;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('BENEFIT_CODE_ALREADY_EXISTS')) {
          throw err;
        }
      }
    }

    if (!createdItem) {
      throw lastError instanceof Error
        ? lastError
        : new Error('No se pudieron generar códigos únicos para el lote.');
    }

    created.push(createdItem);
  }

  return created;
}

/**
 * Updates validity of an active/reusable benefit code.
 */
export async function adminUpdateBenefitCodeValidity(params: {
  codeId: string;
  validityType: BenefitValidityType;
  startDate?: string;
  endDate?: string;
  durationValue?: number;
  durationUnit?: BenefitDurationUnit;
  restrictToBookingDate?: boolean;
  token?: string;
}): Promise<BenefitCodeItem> {
  const admin = await assertAdminSession(params.token);
  const { supabase } = admin;

  const restrictToBookingDate: boolean =
    params.validityType === 'NO_EXPIRATION'
      ? false
      : params.restrictToBookingDate !== undefined
        ? Boolean(params.restrictToBookingDate)
        : true;

  const dates = calculateValidityDates({
    validityType: params.validityType,
    startDate: params.startDate,
    endDate: params.endDate,
    durationValue: params.durationValue,
    durationUnit: params.durationUnit,
  });

  if (!dates.isValid && dates.error) {
    throw new Error(`VALIDITY_ERROR: ${dates.error}`);
  }

  const baseUpdateParams = {
    p_code_id: params.codeId,
    p_validity_type: params.validityType,
    p_valid_from: dates.validFromIso,
    p_valid_until: dates.validUntilIso,
    p_duration_value: params.durationValue || null,
    p_duration_unit: params.durationUnit || null,
  };

  let { data, error } = await supabase.rpc('admin_update_benefit_code_validity', {
    ...baseUpdateParams,
    p_restrict_to_booking_date: restrictToBookingDate,
  });

  // Fallback: if 7-param RPC isn't migrated yet remotely, retry 6-param RPC and persist restrictToBookingDate in metadata
  if (error && isSchemaCacheMissingError(error)) {
    const legacyRes = await supabase.rpc('admin_update_benefit_code_validity', baseUpdateParams);
    if (!legacyRes.error && legacyRes.data) {
      let row = legacyRes.data as any;
      try {
        const db = await createPaymentSupabaseClient();
        if (db && typeof db.from === 'function') {
          const existing = normalizeBenefitCodeRow(row);
          const existingMeta = parseInternalNoteMetadata(row.internal_note ?? row.internalNote).meta;
          const nextMeta: BenefitCodeEmbeddedMeta = {
            ...(existingMeta || {}),
            usageMode: existing.usageMode,
            maxUses: existing.maxUses ?? null,
            validityType: params.validityType,
            validFrom: dates.validFromIso,
            validUntil: dates.validUntilIso,
            validityDurationValue: params.durationValue ?? null,
            validityDurationUnit: params.durationUnit ?? null,
            restrictToBookingDate,
            timesUsed: existing.timesUsed,
          };
          const nextInternalNote = encodeInternalNoteWithMetadata(existing.internalNote, nextMeta);
          const { data: patched } = await db
            .from('benefit_codes')
            .update({ internal_note: nextInternalNote, updated_at: new Date().toISOString() })
            .eq('id', params.codeId)
            .select('*')
            .maybeSingle();
          if (patched) row = patched;
        }
      } catch {
        // Best-effort metadata persistence if service client is mocked
      }
      return normalizeBenefitCodeRow({
        ...row,
        restrict_to_booking_date: restrictToBookingDate,
      });
    }
    data = legacyRes.data;
    error = legacyRes.error;
  }

  if (!error && data) {
    return normalizeBenefitCodeRow(data);
  }

  if (error && isSchemaCacheMissingError(error)) {
    const db = await createPaymentSupabaseClient();
    const { data: row, error: fetchErr } = await db
      .from('benefit_codes')
      .select('*')
      .eq('id', params.codeId)
      .maybeSingle();

    if (fetchErr || !row) {
      throw new Error('BENEFIT_CODE_NOT_FOUND: El código de beneficio no existe.');
    }

    const existing = normalizeBenefitCodeRow(row);
    if (existing.deletedAt) {
      throw new Error('CANNOT_EDIT_DELETED_CODE: No se puede modificar un código eliminado.');
    }
    if (existing.usageMode === 'SINGLE_USE' && (row.status === 'CONSUMED' || row.consumed_at || row.consumed_appointment_id)) {
      throw new Error('CANNOT_EDIT_CONSUMED_SINGLE_USE_CODE: No se puede modificar la vigencia de un código de un solo uso ya consumido.');
    }

    const nowIso = new Date().toISOString();
    const nextMeta: BenefitCodeEmbeddedMeta = {
      usageMode: existing.usageMode,
      maxUses: existing.maxUses ?? null,
      validityType: params.validityType,
      validFrom: dates.validFromIso,
      validUntil: dates.validUntilIso,
      validityDurationValue: params.durationValue ?? null,
      validityDurationUnit: params.durationUnit ?? null,
      restrictToBookingDate,
      timesUsed: existing.timesUsed,
      deletedAt: null,
      lastEditedAt: nowIso,
      lastEditedByUserId: admin.userId,
      lastEditedByDisplayName: admin.profile.display_name || 'Administrador',
    };

    const nextInternalNote = encodeInternalNoteWithMetadata(existing.internalNote, nextMeta);
    const nextStatus = existing.usageMode === 'REUSABLE' && row.status === 'CONSUMED' ? 'ACTIVE' : row.status;

    const { data: updatedRow, error: updateErr } = await db
      .from('benefit_codes')
      .update({
        internal_note: nextInternalNote,
        status: nextStatus,
        updated_at: nowIso,
      })
      .eq('id', params.codeId)
      .select('*')
      .single();

    if (updateErr || !updatedRow) {
      throw new Error(updateErr?.message || 'Error al actualizar vigencia del código');
    }

    return normalizeBenefitCodeRow(updatedRow);
  }

  console.error('[Kani Benefit Codes] Error updating code validity:', error);
  throw new Error(error?.message || 'Error al actualizar vigencia del código');
}

/**
 * Toggles status (Active / Disabled) with business validation:
 * - If code is expired, prevents activation and prompts to update validity first.
 * - Single-use consumed codes cannot be reactivated.
 */
export async function adminToggleBenefitCodeStatus(params: {
  codeId: string;
  active: boolean;
  token?: string;
}): Promise<boolean> {
  const admin = await assertAdminSession(params.token);
  const { supabase } = admin;
  let res = await supabase.rpc('admin_toggle_benefit_code_status', {
    p_code_id: params.codeId,
    p_active: params.active,
  });

  if (!res.error) {
    return Boolean(res.data);
  }

  // Fallback when admin_toggle_benefit_code_status is not in the PostgREST schema cache
  if (isSchemaCacheMissingError(res.error)) {
    if (!params.active) {
      console.warn('[Kani Benefit Codes] admin_toggle_benefit_code_status not found, retrying admin_disable_benefit_code');
      const disableRes = await supabase.rpc('admin_disable_benefit_code', {
        p_code_id: params.codeId,
      });
      if (!disableRes.error) {
        return Boolean(disableRes.data);
      }
      if (!isSchemaCacheMissingError(disableRes.error) && !String(disableRes.error?.message || '').includes('CANNOT_DISABLE_NON_ACTIVE_CODE')) {
        throw new Error(disableRes.error.message || 'Error al cambiar estado del código');
      }
    }

    const db = await createPaymentSupabaseClient();
    const { data: row, error: fetchErr } = await db
      .from('benefit_codes')
      .select('*')
      .eq('id', params.codeId)
      .maybeSingle();

    if (fetchErr || !row) {
      throw new Error('BENEFIT_CODE_NOT_FOUND: El código de beneficio no existe.');
    }

    const existing = normalizeBenefitCodeRow(row);
    if (existing.deletedAt) {
      throw new Error('BENEFIT_CODE_NOT_FOUND: El código fue eliminado.');
    }

    const isConsumedSingleUse =
      existing.usageMode === 'SINGLE_USE' &&
      (row.status === 'CONSUMED' || Boolean(row.consumed_at) || Boolean(row.consumed_appointment_id));

    if (params.active) {
      if (isConsumedSingleUse) {
        throw new Error('CANNOT_ACTIVATE_CONSUMED_SINGLE_USE: No se puede reactivar un código de un solo uso que ya fue consumido.');
      }
      if (existing.validUntil && new Date(existing.validUntil).getTime() < Date.now()) {
        throw new Error('CODE_EXPIRED_UPDATE_VALIDITY_FIRST: El código está vencido. Actualizá su vigencia antes de activarlo.');
      }
    } else {
      if (isConsumedSingleUse) {
        throw new Error('CANNOT_DISABLE_CONSUMED_SINGLE_USE: No se puede desactivar un código de un solo uso que ya fue consumido.');
      }
    }

    const nowIso = new Date().toISOString();
    const { error: updateErr } = await db
      .from('benefit_codes')
      .update({
        status: params.active ? 'ACTIVE' : 'DISABLED',
        locked_at: null,
        locked_expires_at: null,
        locked_attempt_id: null,
        updated_at: nowIso,
      })
      .eq('id', params.codeId);

    if (updateErr) {
      console.error('[Kani Benefit Codes] Error updating code status via fallback:', updateErr);
      throw new Error(updateErr.message || 'Error al cambiar estado del código');
    }

    return true;
  }

  console.error('[Kani Benefit Codes] Error toggling code status:', res.error);
  throw new Error(res.error.message || 'Error al cambiar estado del código');
}

/**
 * Disables an active benefit code from admin panel (calls admin_disable_benefit_code RPC).
 */
export async function adminDisableBenefitCode(codeId: string, authToken?: string): Promise<boolean> {
  const { supabase } = await assertAdminSession(authToken);
  const { data, error } = await supabase.rpc('admin_disable_benefit_code', {
    p_code_id: codeId,
  });

  if (!error) {
    return Boolean(data);
  }

  if (isSchemaCacheMissingError(error) || String(error.message || '').includes('CANNOT_DISABLE_NON_ACTIVE_CODE')) {
    return adminToggleBenefitCodeStatus({ codeId, active: false, token: authToken });
  }

  console.error('[Kani Benefit Codes] Error disabling code:', error);
  throw new Error(error.message || 'Error al desactivar el código');
}

/**
 * Soft deletes a benefit code with audit registration.
 * Preserves all associations, clients and historical bookings.
 * Does not allow reusing the code text.
 */
export async function adminDeleteBenefitCode(codeId: string, authToken?: string): Promise<boolean> {
  const admin = await assertAdminSession(authToken);
  const { supabase } = admin;
  const { data, error } = await supabase.rpc('admin_delete_benefit_code', {
    p_code_id: codeId,
  });

  if (!error) {
    return Boolean(data);
  }

  if (isSchemaCacheMissingError(error)) {
    const db = await createPaymentSupabaseClient();
    const { data: row, error: fetchErr } = await db
      .from('benefit_codes')
      .select('*')
      .eq('id', codeId)
      .maybeSingle();

    if (fetchErr || !row) {
      throw new Error('BENEFIT_CODE_NOT_FOUND: El código de beneficio no existe.');
    }

    const existing = normalizeBenefitCodeRow(row);
    if (existing.deletedAt) {
      return true;
    }

    const nowIso = new Date().toISOString();
    const nextMeta: BenefitCodeEmbeddedMeta = {
      usageMode: existing.usageMode,
      maxUses: existing.maxUses ?? null,
      validityType: existing.validityType,
      validFrom: existing.validFrom,
      validUntil: existing.validUntil ?? null,
      validityDurationValue: existing.validityDurationValue ?? null,
      validityDurationUnit: existing.validityDurationUnit ?? null,
      restrictToBookingDate: existing.restrictToBookingDate ?? false,
      timesUsed: existing.timesUsed,
      deletedAt: nowIso,
      deletedByUserId: admin.userId,
      deletedByDisplayName: admin.profile.display_name || 'Administrador',
      lastEditedAt: nowIso,
      lastEditedByUserId: admin.userId,
      lastEditedByDisplayName: admin.profile.display_name || 'Administrador',
    };

    const nextInternalNote = encodeInternalNoteWithMetadata(existing.internalNote, nextMeta);
    const keepConsumedStatus =
      existing.usageMode === 'SINGLE_USE' &&
      (row.status === 'CONSUMED' || Boolean(row.consumed_at) || Boolean(row.consumed_appointment_id));

    const { error: updateErr } = await db
      .from('benefit_codes')
      .update({
        status: keepConsumedStatus ? 'CONSUMED' : 'DISABLED',
        internal_note: nextInternalNote,
        locked_at: null,
        locked_expires_at: null,
        locked_attempt_id: null,
        updated_at: nowIso,
      })
      .eq('id', codeId);

    if (updateErr) {
      console.error('[Kani Benefit Codes] Error deleting code via fallback:', updateErr);
      throw new Error(updateErr.message || 'Error al eliminar el código');
    }

    return true;
  }

  console.error('[Kani Benefit Codes] Error deleting code:', error);
  throw new Error(error.message || 'Error al eliminar el código');
}

const BENEFIT_QUOTE_RATE_WINDOW_MS = 60_000;
const BENEFIT_QUOTE_MAX_ATTEMPTS_PER_WINDOW = 24;
const benefitQuoteAttemptsByClient = new Map<string, number[]>();

function resolveQuoteClientKey(): string {
  try {
    const req = getRequest();
    const cfIp = req?.headers?.get('cf-connecting-ip')?.trim();
    if (cfIp) return `ip:${cfIp}`;
    const forwarded = req?.headers?.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return `ip:${forwarded}`;
  } catch {
    // Call outside active HTTP request (e.g. direct invocation in tests).
  }
  return 'default';
}

function checkBenefitQuoteRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const existing = benefitQuoteAttemptsByClient.get(clientKey) ?? [];
  const activeWindow = existing.filter((ts) => now - ts < BENEFIT_QUOTE_RATE_WINDOW_MS);
  if (activeWindow.length >= BENEFIT_QUOTE_MAX_ATTEMPTS_PER_WINDOW) {
    benefitQuoteAttemptsByClient.set(clientKey, activeWindow);
    return false;
  }
  activeWindow.push(now);
  if (benefitQuoteAttemptsByClient.size > 500 && !benefitQuoteAttemptsByClient.has(clientKey)) {
    const oldestKey = benefitQuoteAttemptsByClient.keys().next().value;
    if (oldestKey) benefitQuoteAttemptsByClient.delete(oldestKey);
  }
  benefitQuoteAttemptsByClient.set(clientKey, activeWindow);
  return true;
}

export function __resetBenefitQuoteRateLimitForTests(): void {
  benefitQuoteAttemptsByClient.clear();
}

/**
 * Validates and quotes a benefit code in the public booking flow.
 * Recalculates all pricing and invariants strictly on the server.
 * Does NOT consume or lock the code.
 */
export async function validateBenefitCodeQuote(params: {
  code: string;
  serviceName: string;
  barberName: string;
  bookingDate?: string;
}): Promise<BenefitQuote> {
  const normalized = normalizeBenefitCode(params.code);
  if (!normalized) {
    return { valid: false, message: 'Ingresá un código de beneficio.', error: 'Ingresá un código de beneficio.' };
  }
  if (!isValidBenefitCodeFormat(normalized)) {
    const msg = 'Código no válido o no disponible.';
    return { valid: false, message: msg, error: msg };
  }
  if (!checkBenefitQuoteRateLimit(resolveQuoteClientKey())) {
    const msg = 'Demasiados intentos en poco tiempo. Esperá unos segundos e intentá nuevamente.';
    return { valid: false, message: msg, error: 'RATE_LIMITED' };
  }

  const db = await createPaymentSupabaseClient();
  let resolvedUsageMode: BenefitUsageMode | undefined;
  let resolvedRestrictToBookingDate: boolean | undefined;

  // Check metadata (soft-delete, validity window, bookingDate scope, and reusable status healing) when table access is available
  try {
    if (db && typeof db.from === 'function') {
      const { data: row } = await db
        .from('benefit_codes')
        .select('*')
        .eq('code', normalized)
        .maybeSingle();

      if (row) {
        const parsed = normalizeBenefitCodeRow(row);
        resolvedUsageMode = parsed.usageMode;
        resolvedRestrictToBookingDate = parsed.restrictToBookingDate;

        if (parsed.deletedAt) {
          const msg = 'Este código ya no está disponible.';
          return { valid: false, message: msg, error: msg };
        }
        if (parsed.validFrom && new Date(parsed.validFrom).getTime() > Date.now()) {
          const msg = 'Este código aún no se encuentra vigente.';
          return { valid: false, message: msg, error: msg };
        }
        if (parsed.validUntil && new Date(parsed.validUntil).getTime() < Date.now()) {
          const msg = 'Este código se encuentra vencido.';
          return { valid: false, message: msg, error: msg };
        }
        const bookingWindowCheck = validateBookingDateAgainstCodeValidity({
          bookingDate: params.bookingDate,
          restrictToBookingDate: parsed.restrictToBookingDate,
          validityType: parsed.validityType,
          validFrom: parsed.validFrom,
          validUntil: parsed.validUntil,
        });
        if (!bookingWindowCheck.valid) {
          return {
            valid: false,
            message: bookingWindowCheck.message,
            error: bookingWindowCheck.error,
          };
        }
        if (parsed.usageMode === 'LIMITED_USE') {
          const limit = parsed.maxUses ?? DEFAULT_LIMITED_USE_MAX_USES;
          if (parsed.status === 'CONSUMED' || parsed.timesUsed >= limit) {
            const msg = 'Este código alcanzó el límite máximo de usos disponibles.';
            return { valid: false, message: msg, error: msg };
          }
        }
        if (parsed.usageMode === 'REUSABLE' && (row.status === 'CONSUMED' || row.status === 'LOCKED')) {
          await db
            .from('benefit_codes')
            .update({
              status: 'ACTIVE',
              locked_at: null,
              locked_expires_at: null,
              locked_attempt_id: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', row.id);
        }
      }
    }
  } catch {
    // Proceed to RPC validation
  }

  const baseQuoteRpcParams = {
    p_code: normalized,
    p_service_name: params.serviceName,
    p_barber_name: params.barberName,
  };

  let { data, error } = await db.rpc(
    'validate_and_quote_benefit_code',
    params.bookingDate
      ? { ...baseQuoteRpcParams, p_booking_date: params.bookingDate }
      : baseQuoteRpcParams
  );

  if (error && params.bookingDate && isSchemaCacheMissingError(error)) {
    const legacyQuoteRes = await db.rpc('validate_and_quote_benefit_code', baseQuoteRpcParams);
    data = legacyQuoteRes.data;
    error = legacyQuoteRes.error;
  }

  if (error) {
    console.error('[Kani Benefit Codes] Validation RPC error:', error);
    return { valid: false, message: 'No se pudo verificar el código en este momento.', error: 'No se pudo verificar el código en este momento.' };
  }

  const res = data as any;
  if (!res || !res.valid) {
    const msg = res?.message || res?.error || 'Código no válido o no disponible.';
    const errCode = res?.error || msg;
    return { valid: false, message: msg, error: errCode };
  }

  // Enforce calculation invariants on the server
  const calculation = calculateBenefitAmounts(
    res.originalPriceArs,
    res.onlineDepositArs + (res.benefitType === 'PERCENT_10' || res.benefitType === 'PERCENT_50' ? 0 : 5000),
    res.benefitType,
    normalized
  );

  return {
    valid: true,
    ...calculation,
    type: calculation.benefitType,
    usageMode: res.usageMode || resolvedUsageMode,
    restrictToBookingDate:
      typeof res.restrictToBookingDate === 'boolean'
        ? res.restrictToBookingDate
        : resolvedRestrictToBookingDate,
    label: calculation.benefitLabel,
    calculation,
  };
}

/**
 * Confirms an appointment when online deposit is $0 (NO_DEPOSIT or FREE_SERVICE).
 * Bypasses Payway completely and commits appointment and benefit code atomically.
 */
export async function confirmZeroDepositBooking(params: {
  barberName: string;
  serviceName: string;
  bookingDate: string;
  startTime: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  benefitCode: string;
  notes?: string;
  skipExternalSideEffects?: boolean;
}): Promise<{
  success: boolean;
  appointmentId: string;
  requestNumber: number;
  notificationClaimToken?: string;
  calculation: BenefitCalculation;
  usageMode?: BenefitUsageMode;
}> {
  const db = await createPaymentSupabaseClient();
  const normalizedCode = normalizeBenefitCode(params.benefitCode);
  let codeRow: any = null;
  let parsedCode: BenefitCodeItem | null = null;

  try {
    if (db && typeof db.from === 'function') {
      const { data: fetched } = await db
        .from('benefit_codes')
        .select('*')
        .eq('code', normalizedCode)
        .maybeSingle();

      if (fetched) {
        codeRow = fetched;
        parsedCode = normalizeBenefitCodeRow(fetched);
        if (parsedCode.deletedAt) {
          throw new Error('BENEFIT_CODE_DISABLED: Este código de beneficio ya no está disponible.');
        }
        if (parsedCode.validFrom && new Date(parsedCode.validFrom).getTime() > Date.now()) {
          throw new Error('BENEFIT_CODE_DISABLED: Este código aún no se encuentra vigente.');
        }
        if (parsedCode.validUntil && new Date(parsedCode.validUntil).getTime() < Date.now()) {
          throw new Error('BENEFIT_CODE_DISABLED: Este código se encuentra vencido.');
        }
        const bookingWindowCheck = validateBookingDateAgainstCodeValidity({
          bookingDate: params.bookingDate,
          restrictToBookingDate: parsedCode.restrictToBookingDate,
          validityType: parsedCode.validityType,
          validFrom: parsedCode.validFrom,
          validUntil: parsedCode.validUntil,
        });
        if (!bookingWindowCheck.valid) {
          throw new Error(`${bookingWindowCheck.error}: ${bookingWindowCheck.message}`);
        }
        if (parsedCode.usageMode === 'REUSABLE' && fetched.status === 'CONSUMED') {
          await db
            .from('benefit_codes')
            .update({ status: 'ACTIVE', updated_at: new Date().toISOString() })
            .eq('id', fetched.id);
        }
      }
    }
  } catch (preErr: any) {
    if (String(preErr?.message || '').startsWith('BENEFIT_CODE_')) {
      throw preErr;
    }
  }

  const callConfirmRpc = async (serviceNameArg: string) =>
    db.rpc('confirm_zero_deposit_appointment', {
      p_barber_name: params.barberName,
      p_service_name: serviceNameArg,
      p_booking_date: params.bookingDate,
      p_start_time: params.startTime,
      p_client_name: params.clientName,
      p_client_phone: params.clientPhone,
      p_client_email: params.clientEmail,
      p_benefit_code: normalizedCode,
      p_notes: params.notes || null,
    });

  let { data, error } = await callConfirmRpc(params.serviceName);
  if (
    error &&
    String(error.message || '').includes('BARBER_OR_SERVICE_NOT_FOUND') &&
    ['Corte', 'Corte de cabello', 'Corte y barba', 'Corte + barba'].includes(params.serviceName)
  ) {
    const altServiceName =
      params.serviceName === 'Corte'
        ? 'Corte de cabello'
        : params.serviceName === 'Corte de cabello'
          ? 'Corte'
          : params.serviceName === 'Corte y barba'
            ? 'Corte + barba'
            : 'Corte y barba';
    const retry = await callConfirmRpc(altServiceName);
    data = retry.data;
    error = retry.error;
  }

  if (error || !data) {
    console.error('[Kani Benefit Codes] Zero-deposit confirmation error:', error);
    throw new Error(error?.message || 'No se pudo confirmar la reserva con beneficio.');
  }

  const res = data as any;

  // If the code is REUSABLE and the legacy RPC marked it CONSUMED, immediately restore ACTIVE status
  if (parsedCode?.usageMode === 'REUSABLE' && codeRow?.id && db && typeof db.from === 'function') {
    try {
      const { meta } = parseInternalNoteMetadata(codeRow.internal_note);
      const nextTimesUsed = (parsedCode.timesUsed || 0) + 1;
      const updatePayload: Record<string, any> = {
        status: 'ACTIVE',
        locked_at: null,
        locked_expires_at: null,
        locked_attempt_id: null,
        updated_at: new Date().toISOString(),
        internal_note: encodeInternalNoteWithMetadata(parsedCode.internalNote, {
          ...(meta || {}),
          usageMode: 'REUSABLE',
          validityType: parsedCode.validityType,
          validFrom: parsedCode.validFrom,
          validUntil: parsedCode.validUntil ?? null,
          validityDurationValue: parsedCode.validityDurationValue ?? null,
          validityDurationUnit: parsedCode.validityDurationUnit ?? null,
          restrictToBookingDate: parsedCode.restrictToBookingDate ?? false,
          timesUsed: nextTimesUsed,
        }),
      };
      await db.from('benefit_codes').update(updatePayload).eq('id', codeRow.id);
    } catch (healErr) {
      console.warn('[Kani Benefit Codes] Reusable post-confirm heal warning:', healErr);
    }
  }

  const calculation = calculateBenefitAmounts(
    res.originalPriceArs,
    0,
    res.benefitType,
    params.benefitCode
  );

  if (!params.skipExternalSideEffects) {
    // Dispatch notification and calendar sync before completing response to guarantee execution in serverless/workers
    if (res.notificationClaimToken && res.appointmentId) {
      try {
        const { dispatchAppointmentNotification } = await import('./kani-notifications.functions');
        await dispatchAppointmentNotification({
          appointmentId: res.appointmentId,
          claimToken: res.notificationClaimToken,
          clientPhone: params.clientPhone,
        });
      } catch (dispatchErr) {
        console.warn('[Kani Benefit Codes] Notification dispatch deferred to recovery:', dispatchErr);
      }
    }

    // Trigger Google Calendar sync queue immediately for this confirmation
    try {
      const { processCalendarSyncQueue } = await import('./kani-google-calendar-sync');
      await processCalendarSyncQueue({ limit: 5 });
    } catch (calErr) {
      console.warn('[Kani Benefit Codes] Calendar sync trigger error:', calErr);
    }
  }

  return {
    success: true,
    appointmentId: res.appointmentId,
    requestNumber: Number(res.requestNumber),
    calculation,
    usageMode: res.usageMode || parsedCode?.usageMode,
  };
}

/**
 * Prepares/validates a benefit code for a Payway checkout attempt.
 * - SINGLE_USE codes are locked to the attemptId.
 * - REUSABLE codes are validated without locking them globally for other clients.
 */
export async function prepareBenefitCodeForPaywayAttempt(
  db: any,
  code: string,
  attemptId: string,
  ttlSeconds = 600,
  bookingDate?: string
): Promise<{ codeId?: string; code: string; usageMode: BenefitUsageMode }> {
  const normalized = normalizeBenefitCode(code);
  let usageMode: BenefitUsageMode = 'SINGLE_USE';
  let codeId: string | undefined;

  if (db && typeof db.from === 'function') {
    try {
      const { data: row } = await db
        .from('benefit_codes')
        .select('*')
        .eq('code', normalized)
        .maybeSingle();

      if (row) {
        codeId = row.id;
        const parsed = normalizeBenefitCodeRow(row);
        usageMode = parsed.usageMode;

        if (parsed.deletedAt || row.status === 'DISABLED') {
          throw new Error('BENEFIT_CODE_LOCKED_OR_INVALID');
        }
        if (parsed.validFrom && new Date(parsed.validFrom).getTime() > Date.now()) {
          throw new Error('BENEFIT_CODE_LOCKED_OR_INVALID');
        }
        if (parsed.validUntil && new Date(parsed.validUntil).getTime() < Date.now()) {
          throw new Error('BENEFIT_CODE_LOCKED_OR_INVALID');
        }

        const bookingWindowCheck = validateBookingDateAgainstCodeValidity({
          bookingDate,
          restrictToBookingDate: parsed.restrictToBookingDate,
          validityType: parsed.validityType,
          validFrom: parsed.validFrom,
          validUntil: parsed.validUntil,
        });
        if (!bookingWindowCheck.valid) {
          throw new Error(`${bookingWindowCheck.error}: ${bookingWindowCheck.message}`);
        }

        if (usageMode === 'LIMITED_USE') {
          const limit = parsed.maxUses ?? DEFAULT_LIMITED_USE_MAX_USES;
          if (parsed.status === 'CONSUMED' || parsed.timesUsed >= limit) {
            throw new Error('BENEFIT_CODE_LOCKED_OR_INVALID');
          }
        }

        if (usageMode === 'REUSABLE') {
          // Ensure reusable code is ACTIVE and not globally locked
          if (row.status !== 'ACTIVE') {
            await db
              .from('benefit_codes')
              .update({
                status: 'ACTIVE',
                locked_at: null,
                locked_expires_at: null,
                locked_attempt_id: null,
                updated_at: new Date().toISOString(),
              })
              .eq('id', row.id);
          }
          return { codeId, code: normalized, usageMode: 'REUSABLE' };
        }
      }
    } catch (e) {
      if (
        e instanceof Error &&
        (e.message === 'BENEFIT_CODE_LOCKED_OR_INVALID' ||
          e.message.startsWith(BENEFIT_CODE_OUT_OF_BOOKING_WINDOW))
      ) {
        throw e;
      }
    }
  }

  const { data: locked, error: lockErr } = await db.rpc('lock_benefit_code_attempt', {
    p_code: normalized,
    p_attempt_id: attemptId,
    p_ttl_seconds: ttlSeconds,
  });
  if (lockErr || !locked) {
    throw new Error('BENEFIT_CODE_LOCKED_OR_INVALID');
  }
  return { codeId, code: normalized, usageMode };
}

/**
 * Consumes or records usage of a benefit code upon Payway payment confirmation.
 * Ensures the appointment snapshot is written before confirmation emails are sent,
 * keeps REUSABLE codes in ACTIVE status, and marks LIMITED_USE codes CONSUMED upon reaching maxUses.
 */
export async function consumeBenefitCodeForPaywayAttempt(
  db: any,
  appointmentId: string,
  attemptId: string
): Promise<void> {
  try {
    await db.rpc('admin_consume_benefit_code_for_attempt', {
      p_appointment_id: appointmentId,
      p_attempt_id: attemptId,
    });
  } catch {
    // Fallback below handles live DB column mismatch or reusable codes
  }

  if (!db || typeof db.from !== 'function') return;

  try {
    const { data: appt } = await db
      .from('appointments')
      .select('id, client_id, service_price_ars, deposit_amount_ars, benefit_code_id, benefit_code, benefit_type')
      .eq('id', appointmentId)
      .maybeSingle();

    if (!appt) return;

    let codeRow: any = null;
    if (appt.benefit_code_id) {
      const { data } = await db.from('benefit_codes').select('*').eq('id', appt.benefit_code_id).maybeSingle();
      codeRow = data;
    } else if (appt.benefit_code) {
      const { data } = await db.from('benefit_codes').select('*').eq('code', appt.benefit_code).maybeSingle();
      codeRow = data;
    } else {
      const cleanAttempt = attemptId.replaceAll('-', '');
      const { data: lockedRows } = await db
        .from('benefit_codes')
        .select('*')
        .not('locked_attempt_id', 'is', null);
      if (Array.isArray(lockedRows)) {
        codeRow = lockedRows.find(
          (r: any) =>
            r.locked_attempt_id === attemptId ||
            String(r.locked_attempt_id || '').replaceAll('-', '') === cleanAttempt
        );
      }
    }

    if (!codeRow) return;

    const parsedCode = normalizeBenefitCodeRow(codeRow);
    const servicePrice = Number(appt.service_price_ars ?? 28000);
    const depositAmount = Number(appt.deposit_amount_ars ?? 5000);
    const calc = calculateBenefitAmounts(servicePrice, depositAmount, codeRow.type, codeRow.code);

    await db
      .from('appointments')
      .update({
        benefit_code_id: codeRow.id,
        benefit_code: codeRow.code,
        benefit_type: codeRow.type,
        benefit_original_price_ars: calc.originalPriceArs,
        benefit_discount_amount_ars: calc.discountAmountArs,
        benefit_final_price_ars: calc.finalPriceArs,
        benefit_online_deposit_ars: calc.onlineDepositArs,
        benefit_in_person_balance_ars: calc.inPersonBalanceArs,
        updated_at: new Date().toISOString(),
      })
      .eq('id', appointmentId);

    const nowIso = new Date().toISOString();
    const isReusable = parsedCode.usageMode === 'REUSABLE';
    const isLimitedUse = parsedCode.usageMode === 'LIMITED_USE';
    const limitedMaxUses = parsedCode.maxUses ?? DEFAULT_LIMITED_USE_MAX_USES;
    const { meta } = parseInternalNoteMetadata(codeRow.internal_note);
    const nextTimesUsed = (parsedCode.timesUsed || 0) + 1;
    const nextStatus = isReusable
      ? 'ACTIVE'
      : isLimitedUse
        ? nextTimesUsed >= limitedMaxUses
          ? 'CONSUMED'
          : 'ACTIVE'
        : 'CONSUMED';

    const codeUpdate: Record<string, any> = {
      status: nextStatus,
      consumed_at: nowIso,
      consumed_appointment_id: appointmentId,
      consumed_client_id: appt.client_id ?? null,
      original_price_ars: calc.originalPriceArs,
      discount_amount_ars: calc.discountAmountArs,
      final_price_ars: calc.finalPriceArs,
      online_deposit_ars: calc.onlineDepositArs,
      in_person_balance_ars: calc.inPersonBalanceArs,
      locked_at: null,
      locked_expires_at: null,
      locked_attempt_id: null,
      updated_at: nowIso,
    };

    if (meta) {
      codeUpdate.internal_note = encodeInternalNoteWithMetadata(parsedCode.internalNote, {
        ...meta,
        timesUsed: nextTimesUsed,
      });
    }

    await db.from('benefit_codes').update(codeUpdate).eq('id', codeRow.id);
  } catch (err) {
    console.warn('[Kani Benefit Codes] Fallback consume warning:', err);
  }
}

/**
 * Locks a benefit code temporarily to a Payway checkout attempt.
 * For REUSABLE codes, records attempt lock without blocking the code for others.
 */
export async function lockBenefitCodeToAttempt(code: string, attemptId: string, ttlSeconds = 600): Promise<boolean> {
  const db = await createPaymentSupabaseClient();
  const { data, error } = await db.rpc('lock_benefit_code_attempt', {
    p_code: normalizeBenefitCode(code),
    p_attempt_id: attemptId,
    p_ttl_seconds: ttlSeconds,
  });
  if (error) {
    console.warn('[Kani Benefit Codes] Lock attempt warning:', error);
    return false;
  }
  return Boolean(data);
}

/**
 * Releases a benefit code after a failed or abandoned attempt.
 */
export async function releaseBenefitCodeAttempt(code: string, attemptId: string): Promise<boolean> {
  const db = await createPaymentSupabaseClient();
  const { data, error } = await db.rpc('release_benefit_code_attempt', {
    p_code: normalizeBenefitCode(code),
    p_attempt_id: attemptId,
  });
  if (error) {
    console.warn('[Kani Benefit Codes] Release attempt warning:', error);
    return false;
  }
  return Boolean(data);
}
