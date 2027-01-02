import { supabase } from '@/integrations/supabase/client';

export type PendingBalanceReason = 'NO_SHOW' | 'LATE_CANCEL' | 'OTHER';
export type PendingBalanceStatus = 'PENDING' | 'PAID' | 'WAIVED';

export type PendingBalanceRecord = {
  id: string;
  client_id: string;
  appointment_id: string | null;
  amount_ars: number;
  reason: PendingBalanceReason;
  status: PendingBalanceStatus;
  resolution_note: string | null;
  resolved_at: string | null;
  resolved_by_user_id: string | null;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
};

export const PENDING_BALANCE_REASON_LABELS: Record<PendingBalanceReason, string> = {
  NO_SHOW: 'Inasistencia (no-show)',
  LATE_CANCEL: 'Cancelación tardía (≤ 2 hs)',
  OTHER: 'Otro cargo pendiente',
};

export const PENDING_BALANCE_STATUS_LABELS: Record<PendingBalanceStatus, string> = {
  PENDING: 'Pendiente',
  PAID: 'Pagado',
  WAIVED: 'Condonado',
};

function isMissingTableError(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    String(err.message ?? '').toLowerCase().includes('client_pending_balances')
  );
}

/**
 * Obtiene los saldos pendientes (y su historial) de un cliente.
 * Si la migración aún no fue aplicada en la BD, devuelve [] sin romper la ficha.
 */
export async function fetchClientPendingBalances(
  clientId: string,
): Promise<PendingBalanceRecord[]> {
  if (!clientId) return [];
  const { data, error } = await (supabase as any)
    .from('client_pending_balances')
    .select('*')
    .eq('client_id', clientId)
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
  return Array.isArray(data) ? (data as PendingBalanceRecord[]) : [];
}

/**
 * Marca un saldo pendiente como PAGADO (por transferencia o en el local) o CONDONADO (resolución amistosa).
 */
export async function resolveClientPendingBalance(input: {
  id: string;
  status: 'PAID' | 'WAIVED';
  resolutionNote?: string;
}): Promise<PendingBalanceRecord> {
  const { data: sessionData } = await supabase.auth.getUser();
  const userId = sessionData?.user?.id ?? null;

  const { data, error } = await (supabase as any)
    .from('client_pending_balances')
    .update({
      status: input.status,
      resolution_note: input.resolutionNote?.trim() || null,
      resolved_at: new Date().toISOString(),
      resolved_by_user_id: userId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', input.id)
    .select('*')
    .single();

  if (error) throw error;
  return data as PendingBalanceRecord;
}

/**
 * Suma los saldos en estado PENDING.
 */
export function sumPendingBalances(records: PendingBalanceRecord[]): number {
  return records.reduce(
    (acc, row) => (row.status === 'PENDING' ? acc + Number(row.amount_ars || 0) : acc),
    0,
  );
}
