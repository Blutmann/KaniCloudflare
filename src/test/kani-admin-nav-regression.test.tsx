import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const state = vi.hoisted(() => ({
  role: 'ADMIN' as 'ADMIN' | 'MANAGER' | 'BARBER',
  path: '/panel-administracion/inicio',
  menuOpen: true,
  memberships: [] as any[],
  membershipsError: null as string | null,
  refreshMemberships: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: any) => <a href={to} {...props}>{children}</a>,
  Outlet: () => <div data-testid="private-child">Contenido de sección</div>,
  useLocation: () => state.path,
  useRouterState: () => state.path,
  useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/kani-auth', () => ({
  clearStaffCache: vi.fn(),
  signOut: vi.fn().mockResolvedValue(undefined),
  getAuthenticatedStaff: async () => ({
    user: { id: 'verified-id' },
    profile: {
      role: state.role,
      active: true,
      display_name: 'Test Staff',
      barber_id: state.role === 'BARBER' ? 'barber-1' : null,
    },
    barbers: [],
  }),
}));

vi.mock('@/lib/kani-admin-context', () => ({
  AdminStaffProvider: ({ children }: any) => children,
  useAdminStaff: () => ({
    profile: {
      role: state.role,
      active: true,
      display_name: 'Test Staff',
      barber_id: state.role === 'BARBER' ? 'barber-1' : null,
    },
    barbers: [],
    refreshCount: 0,
    setIsRefreshing: vi.fn(),
  }),
}));

vi.mock('@/components/kani/store', () => ({
  useKani: () => ({
    mobileMenuOpen: state.menuOpen,
    setMobileMenuOpen: vi.fn(),
  }),
}));

vi.mock('@/components/kani/v2/data', () => ({
  V2DataProvider: ({ children }: any) => children,
  useV2: () => ({
    loading: false,
    error: '',
    refresh: vi.fn(),
    services: [
      { id: 'service-corte', name: 'Corte', price_ars: 25000, duration_minutes: 45 },
    ],
    clients: [
      { id: 'client-1', name: 'Carlos Gardel', phone: '1122334455' },
    ],
    appointments: [],
    payments: [],
    starts: [],
    memberships: state.memberships,
    membershipsError: state.membershipsError,
    refreshMemberships: state.refreshMemberships,
    barberId: 'ALL',
    setBarberId: vi.fn(),
    setClients: vi.fn(),
  }),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    supabaseUrl: 'https://iockpxtkflyjfagkvgnr.supabase.co',
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
    from: () => ({
      select: () => ({
        order: () => Promise.resolve({ data: [], error: null }),
        eq: () => ({
          order: () => Promise.resolve({ data: [], error: null }),
        }),
      }),
    }),
  },
}));

import { V2Layout } from '@/components/kani/v2/layout';
import { SiteHeader } from '@/components/kani/site-header';
import { mayAccessStaffSection } from '@/lib/kani-permissions';
import { V2MembershipsAndDiscounts } from '@/components/kani/v2/memberships-discounts';

describe('KANI — Regresión de navegación en panel original y hamburguesa', () => {
  const rootDir = path.resolve(__dirname, '..');

  it('1. La barra de navegación de /panel-administracion/* contiene los 8 enlaces (Liquid Glass) y /panel-administracion-old/* conserva Actualizar', async () => {
    state.role = 'ADMIN';
    state.path = '/panel-administracion/inicio';
    const { container, unmount } = render(<V2Layout />);
    await screen.findByTestId('private-child');

    const nav = container.querySelector('nav.admin-section-nav');
    expect(nav).not.toBeNull();

    const links = nav!.querySelectorAll('.admin-section-nav-link');
    expect(links).toHaveLength(8);

    const expectedSections = ['Inicio', 'Turnos', 'Horarios', 'Pagos', 'Clientes', 'Miembros', 'Códigos', 'Datos'];
    links.forEach((link, idx) => {
      expect(link.textContent).toContain(expectedSections[idx]);
    });
    unmount();

    // La versión clásica -old conserva el botón Actualizar en la barra
    state.path = '/panel-administracion-old/inicio';
    const oldView = render(<V2Layout basePath="/panel-administracion-old" liquidGlass={false} />);
    await screen.findByTestId('private-child');
    const oldNav = oldView.container.querySelector('nav.admin-section-nav');
    expect(oldNav!.querySelector('.admin-section-nav-refresh-btn')).not.toBeNull();
  });

  it('2. La barra principal incluye Inicio, Miembros, Códigos y Datos y excluye Mantenimiento', async () => {
    state.role = 'ADMIN';
    state.path = '/panel-administracion/turnos';
    const { container } = render(<V2Layout />);
    await screen.findByTestId('private-child');

    const nav = container.querySelector('nav.admin-section-nav');
    const links = nav!.querySelectorAll('.admin-section-nav-link');
    const linkTexts = Array.from(links).map((l) => l.textContent?.trim());

    expect(linkTexts).toContain('Inicio');
    expect(linkTexts).toContain('Miembros');
    expect(linkTexts).toContain('Códigos');
    expect(linkTexts).toContain('Datos');
    expect(linkTexts).not.toContain('Mantenimiento');
    expect(linkTexts).not.toContain('Negocio');
    expect(linkTexts).not.toContain('Operación');
  });

  it('3. CSS garantiza layout de una sola fila con 6 columnas en desktop y mobile', () => {
    const v2Css = fs.readFileSync(path.join(rootDir, 'components', 'kani', 'v2', 'v2.css'), 'utf8');

    // 6 columnas fijas en la barra
    expect(v2Css).toContain('grid-template-columns: repeat(6, minmax(0, 1fr));');

    // Comportamiento responsive en mobile de 50px de altura y columna
    expect(v2Css).toMatch(/\.v2-nav \.admin-section-nav-link\s*\{[^}]*flex-direction:\s*column;/);
  });

  it('4. Menú desplegable (hamburguesa) recupera «Miembros», «Códigos» y «Datos» para ADMIN, MANAGER y BARBER', async () => {
    state.role = 'ADMIN';
    state.path = '/panel-administracion/inicio';
    state.menuOpen = true;
    const { unmount } = render(<SiteHeader />);
    await screen.findByText('Panel de administración');

    const linkAdminMiembros = screen.getByRole('link', { name: 'Miembros' });
    expect(linkAdminMiembros).toBeInTheDocument();
    expect(linkAdminMiembros).toHaveAttribute('href', '/panel-administracion/miembros');
    const linkAdminCodigos = screen.getByRole('link', { name: 'Códigos' });
    expect(linkAdminCodigos).toBeInTheDocument();
    expect(linkAdminCodigos).toHaveAttribute('href', '/panel-administracion/codigos');
    const linkAdminDatos = screen.getByRole('link', { name: 'Datos' });
    expect(linkAdminDatos).toHaveAttribute('href', '/panel-administracion/datos');
    unmount();

    state.role = 'MANAGER';
    const resManager = render(<SiteHeader />);
    await screen.findByText('Panel de administración');
    const linkManagerMiembros = screen.getByRole('link', { name: 'Miembros' });
    expect(linkManagerMiembros).toBeInTheDocument();
    expect(linkManagerMiembros).toHaveAttribute('href', '/panel-administracion/miembros');
    const linkManagerCodigos = screen.getByRole('link', { name: 'Códigos' });
    expect(linkManagerCodigos).toBeInTheDocument();
    expect(linkManagerCodigos).toHaveAttribute('href', '/panel-administracion/codigos');
    const linkManagerDatos = screen.getByRole('link', { name: 'Datos' });
    expect(linkManagerDatos).toHaveAttribute('href', '/panel-administracion/datos');
    resManager.unmount();

    state.role = 'BARBER';
    render(<SiteHeader />);
    const linkBarberMembresias = await screen.findByRole('link', { name: 'Miembros' });
    expect(linkBarberMembresias).toBeInTheDocument();
    expect(linkBarberMembresias).toHaveAttribute('href', '/panel-administracion/miembros');
    const linkBarberDescuentos = screen.getByRole('link', { name: 'Códigos' });
    expect(linkBarberDescuentos).toBeInTheDocument();
    expect(linkBarberDescuentos).toHaveAttribute('href', '/panel-administracion/codigos');
    const linkBarberDatos = screen.getByRole('link', { name: 'Datos' });
    expect(linkBarberDatos).toHaveAttribute('href', '/panel-administracion/datos');
    expect(screen.queryByText('Panel de administración')).toBeNull();
  });

  it('5. mayAccessStaffSection autoriza «membresias» y «descuentos» (solo lectura para BARBER)', () => {
    const admin = { role: 'ADMIN', barber_id: null, active: true };
    const manager = { role: 'MANAGER', barber_id: null, active: true };
    const barber = { role: 'BARBER', barber_id: 'barber-1', active: true };

    expect(mayAccessStaffSection(admin, 'membresias')).toBe(true);
    expect(mayAccessStaffSection(manager, 'membresias')).toBe(true);
    expect(mayAccessStaffSection(barber, 'membresias')).toBe(true);

    expect(mayAccessStaffSection(admin, 'descuentos')).toBe(true);
    expect(mayAccessStaffSection(manager, 'descuentos')).toBe(true);
    expect(mayAccessStaffSection(barber, 'descuentos')).toBe(true);
  });

  it('6. Componente unificado V2MembershipsAndDiscounts renderiza pestañas Membresías y Descuentos con KPIs y creación', async () => {
    state.role = 'ADMIN';
    const { unmount } = render(<V2MembershipsAndDiscounts initialTab="MEMBRESIAS" />);

    expect(await screen.findByText('Membresías y descuentos')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Membresías' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Descuentos' })).toBeInTheDocument();
    expect(screen.getByText('Membresías activas')).toBeInTheDocument();
    expect(screen.getByText('Sesiones restantes')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Nueva membresía/i })[0]).toBeInTheDocument();
    unmount();
  });

  it('7. Componente unificado restringe la pestaña Descuentos para BARBER', async () => {
    state.role = 'BARBER';
    render(<V2MembershipsAndDiscounts initialTab="DESCUENTOS" />);

    // Si un barbero intenta ingresar con initialTab="DESCUENTOS", el componente lo fuerza a "MEMBRESIAS"
    expect(await screen.findByText('Membresías y descuentos')).toBeInTheDocument();
    expect(screen.getByText('Membresías activas')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Membresías' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Descuentos' })).toBeNull();
  });

  it('8. Visualización simulada de membresía activa (4 servicios, 1 consumida, 3 restantes)', async () => {
    state.role = 'ADMIN';
    state.membershipsError = null;
    state.memberships = [
      {
        id: 'mem-test-prueba-1',
        clientId: 'client-prueba-1',
        clientName: 'Membresia Prueba',
        clientPhone: '+5491122334455',
        clientEmail: 'prueba@kanibarber.com',
        barberId: null,
        barberName: 'Todo Kani',
        planName: 'Membresía 4 servicios',
        packageSize: 4,
        discountPercent: 10,
        subtotalArs: 100000,
        discountAmountArs: 10000,
        totalPriceArs: 90000,
        totalSessions: 4,
        consumedSessions: 1,
        remainingSessions: 3,
        status: 'ACTIVE',
        paymentMethod: 'Transferencia',
        paymentId: 'pay-1',
        paidAt: '2026-11-01T12:00:00Z',
        expiresAt: null,
        notes: 'Membresía de prueba inicial',
        items: [
          {
            id: 'item-1',
            membershipId: 'mem-test-prueba-1',
            serviceId: 'service-corte',
            serviceName: 'Corte',
            unitPriceSnapshotArs: 25000,
            totalQuantity: 4,
            consumedQuantity: 1,
            remainingQuantity: 3,
          },
        ],
        consumptions: [
          {
            id: 'con-1',
            membershipId: 'mem-test-prueba-1',
            itemId: 'item-1',
            clientId: 'client-prueba-1',
            appointmentId: null,
            barberId: null,
            serviceId: 'service-corte',
            serviceName: 'Corte',
            consumptionType: 'SERVICE_COMPLETED',
            status: 'CONSUMED',
            consumedAt: '2026-11-05T14:00:00Z',
            notes: 'Consumo de prueba inicial',
          },
        ],
        events: [],
      },
    ];

    const { unmount } = render(<V2MembershipsAndDiscounts initialTab="MEMBRESIAS" />);

    expect(await screen.findByText('Membresia Prueba')).toBeInTheDocument();
    const card = screen.getByTestId('membership-card-mem-test-prueba-1');
    expect(within(card).getByText('3')).toBeInTheDocument();
    expect(within(card).getByText(/sesiones disponibles de 4/i)).toBeInTheDocument();
    expect(screen.getAllByText('Activa').length).toBeGreaterThanOrEqual(2);
    expect(within(card).getByText('Corte: 3/4')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Editar$/i })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Ver tarjeta/i })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Copiar enlace$/i })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: /^Editar$/i }));
    expect(await screen.findByText(/Registrar consumo de sesión/i)).toBeInTheDocument();
    expect(screen.getByText(/Historial de sesiones consumidas/i)).toBeInTheDocument();

    unmount();
  });

  it('9. Distingue error de consulta de lista vacía: muestra banner localizado y reintentable cuando falla Supabase', async () => {
    state.role = 'ADMIN';
    state.memberships = [];
    state.membershipsError = 'permission denied for table client_memberships';

    const { unmount } = render(<V2MembershipsAndDiscounts initialTab="MEMBRESIAS" />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('No se pudieron cargar las membresías')).toBeInTheDocument();
    expect(screen.getByText('permission denied for table client_memberships')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Reintentar/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/No hay membresías registradas para este filtro/i)).toBeNull();

    unmount();
  });

  it('10. Permite reintentar la carga de membresías individualmente mediante refreshMemberships', async () => {
    state.role = 'ADMIN';
    state.memberships = [];
    state.membershipsError = 'Network timeout';
    state.refreshMemberships = vi.fn();

    const { unmount } = render(<V2MembershipsAndDiscounts initialTab="MEMBRESIAS" />);

    const retryBtns = screen.getAllByRole('button', { name: /Reintentar/i });
    expect(retryBtns.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(retryBtns[0]);
    expect(state.refreshMemberships).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('11. Membresías no utiliza ni persiste en localStorage en entorno productivo', async () => {
    if (typeof window !== 'undefined' && window.localStorage) {
      expect(window.localStorage.getItem('kani_client_memberships_fallback_v1')).toBeNull();
    }
  });

  it('12. /panel-administracion/miembros usa la barra única de 8 ítems para ADMIN y 7 para BARBER sin segunda barra apilada + Resumen colapsable', async () => {
    state.role = 'ADMIN';
    state.path = '/panel-administracion/miembros';
    const { container, unmount } = render(<V2Layout />);
    await screen.findByTestId('private-child');

    const mainNav = container.querySelector('nav.admin-section-nav');
    expect(mainNav).not.toBeNull();
    const links = mainNav!.querySelectorAll('.admin-section-nav-link');
    expect(links).toHaveLength(8);
    expect(Array.from(links).map((l) => l.textContent?.trim())).toEqual([
      'Inicio',
      'Turnos',
      'Horarios',
      'Pagos',
      'Clientes',
      'Miembros',
      'Códigos',
      'Datos',
    ]);
    expect(container.querySelector('.v2-memberships-subswitch')).toBeNull();
    unmount();

    state.role = 'BARBER';
    state.path = '/panel-administracion/turnos';
    const barberView = render(<V2Layout />);
    await screen.findByTestId('private-child');
    const barberNav = barberView.container.querySelector('nav.admin-section-nav');
    expect(barberNav).not.toBeNull();
    expect(barberNav).toHaveAttribute('data-nav-scrollable', 'true');
    const barberLinks = barberNav!.querySelectorAll('.admin-section-nav-link');
    expect(barberLinks).toHaveLength(7);
    expect(Array.from(barberLinks).map((l) => l.textContent?.trim())).toEqual([
      'Turnos',
      'Horarios',
      'Pagos',
      'Clientes',
      'Miembros',
      'Códigos',
      'Datos',
    ]);
    barberView.unmount();

    const mView = render(<V2MembershipsAndDiscounts initialTab="MEMBRESIAS" hideHeaderBlock />);
    const toggle = mView.container.querySelector('.v2-memberships-summary-toggle');
    const breakdown = mView.container.querySelector('#v2-memberships-summary-breakdown');
    expect(toggle).not.toBeNull();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(breakdown).not.toHaveClass('is-open');

    fireEvent.click(toggle!);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(breakdown).toHaveClass('is-open');
    mView.unmount();
  });
});
