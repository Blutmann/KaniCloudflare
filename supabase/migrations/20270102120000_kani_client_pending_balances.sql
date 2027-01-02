-- Saldos pendientes por inasistencias (NO_SHOW) o cancelaciones tardías (<= 2 hs)
-- Permite auditar, cobrar en la próxima visita / transferencia o condonar de forma amistosa.

create table if not exists public.client_pending_balances (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  amount_ars integer not null check (amount_ars > 0),
  reason text not null default 'NO_SHOW' check (reason in ('NO_SHOW', 'LATE_CANCEL', 'OTHER')),
  status text not null default 'PENDING' check (status in ('PENDING', 'PAID', 'WAIVED')),
  resolution_note text,
  resolved_at timestamptz,
  resolved_by_user_id uuid references auth.users(id) on delete set null,
  created_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Evita duplicar un saldo pendiente si se marca Ausente dos veces sobre el mismo turno
create unique index if not exists client_pending_balances_appointment_unique_idx
  on public.client_pending_balances (appointment_id)
  where appointment_id is not null;

create index if not exists client_pending_balances_client_status_idx
  on public.client_pending_balances (client_id, status);

alter table public.client_pending_balances enable row level security;

-- Operadores (ADMIN / MANAGER) pueden leer y gestionar saldos pendientes
drop policy if exists "operators manage client_pending_balances" on public.client_pending_balances;
create policy "operators manage client_pending_balances"
  on public.client_pending_balances
  for all
  using (public.is_operator())
  with check (public.is_operator());

-- Barberos pueden leer los saldos pendientes de clientes que tienen turnos con ellos
drop policy if exists "barbers read own clients pending balances" on public.client_pending_balances;
create policy "barbers read own clients pending balances"
  on public.client_pending_balances
  for select
  using (
    exists (
      select 1
      from public.appointments a
      where a.client_id = client_pending_balances.client_id
        and a.barber_id = public.current_staff_barber_id()
    )
  );

-- Total pendiente actual de un cliente (uso interno / staff)
create or replace function public.get_client_pending_balance_total(p_client_id uuid)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(sum(amount_ars), 0)::integer
  from public.client_pending_balances
  where client_id = p_client_id
    and status = 'PENDING';
$$;

grant execute on function public.get_client_pending_balance_total(uuid) to authenticated, service_role;
