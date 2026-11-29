import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CircleCheck,
  CreditCard,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Moon,
  ShieldAlert,
  ShieldCheck,
  Sun,
  TriangleAlert,
  UserCheck,
} from "lucide-react";
import {
  formatMembershipStaffRole,
  MembershipStaffLoginModal,
  useMembershipStaffAuth,
} from "@/components/kani/membership-staff-auth";
import { isStaffOperator } from "@/lib/kani-permissions";
import {
  consumeMembershipSession,
  fetchMembershipForVerification,
  getPublicMembershipCard,
  type ClientMembershipRecord,
  type PublicMembershipCardResult,
} from "@/lib/kani-recurrences-memberships";

export const Route = createFileRoute("/verificar-membresia/$token")({
  head: () => ({
    meta: [
      { title: "Verificación de Membresía · KANI Barber Studio" },
      { name: "description", content: "Verificación oficial en salón de credencial de membresía KANI Barber Studio." },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
  component: SalonMembershipVerificationView,
});

const MONTHS_ES = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];

function formatDateShort(dateStr?: string | null): string {
  if (!dateStr) return "";
  const [datePart] = dateStr.replace("Z", "").split("T");
  if (!datePart) return "";
  const [y, m, d] = datePart.split("-");
  if (!y || !m || !d) return "";
  return `${d} ${MONTHS_ES[parseInt(m, 10) - 1] || m} ${y.slice(-2)}`;
}

export function SalonMembershipVerificationView() {
  const { token } = Route.useParams();
  const staffAuth = useMembershipStaffAuth(`/verificar-membresia/${token}`);
  const staff = staffAuth.staff;

  const [loading, setLoading] = useState(true);
  const [publicCard, setPublicCard] = useState<PublicMembershipCardResult | null>(null);
  const [staffMembership, setStaffMembership] = useState<ClientMembershipRecord | null>(null);
  const [loadingStaffMembership, setLoadingStaffMembership] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedServiceName, setSelectedServiceName] = useState("");
  const [consumptionType, setConsumptionType] = useState<"SERVICE_COMPLETED" | "NO_SHOW_DEDUCTION">("SERVICE_COMPLETED");
  const [notes, setNotes] = useState("");
  const [isLight, setIsLight] = useState<boolean>(() => {
    if (typeof document === "undefined") return false;
    return document.documentElement.getAttribute("data-theme") === "light";
  });
  const [isDeducting, setIsDeducting] = useState(false);

  const toggleTheme = useCallback(() => {
    setIsLight((prev) => {
      const nextIsLight = !prev;
      const nextTheme = nextIsLight ? "light" : "dark";
      if (typeof document !== "undefined") {
        document.documentElement.setAttribute("data-theme", nextTheme);
        document.documentElement.classList.toggle("dark", !nextIsLight);
      }
      try {
        localStorage.setItem("kani_theme", nextTheme);
      } catch {
        // ignore storage errors
      }
      return nextIsLight;
    });
  }, []);
  const [actionSuccess, setActionSuccess] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastConsumed, setLastConsumed] = useState<any>(null);
  const deductLockRef = useRef(false);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.body.setAttribute("data-membership-page", "true");
      return () => {
        document.body.removeAttribute("data-membership-page");
      };
    }
  }, []);

  const loadPublicCard = useCallback(async () => {
    if (!token || token.trim().length < 16) {
      setError("INVALID_TOKEN");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const pubRes = await getPublicMembershipCard(token);
      if (!pubRes.found) {
        setPublicCard(null);
        setError(pubRes.error || "NOT_FOUND_OR_REVOKED");
        return;
      }
      setPublicCard(pubRes);
    } catch {
      setError("LOAD_FAILED");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadPublicCard();
  }, [loadPublicCard]);

  useEffect(() => {
    let active = true;
    if (!staff || !token || token.trim().length < 16 || error || !publicCard?.found) {
      setStaffMembership(null);
      setLoadingStaffMembership(false);
      if (!staff) {
        setActionSuccess(false);
        setActionError(null);
        setLastConsumed(null);
      }
      return;
    }

    setLoadingStaffMembership(true);
    fetchMembershipForVerification(token, staff)
      .then((detailed) => {
        if (!active) return;
        setStaffMembership(detailed);
        const firstAvail = detailed?.items.find((i) => i.remainingQuantity > 0);
        if (firstAvail) {
          setSelectedServiceName((prev) => prev || firstAvail.serviceName);
        }
      })
      .catch(() => {
        if (!active) return;
        setStaffMembership(null);
      })
      .finally(() => {
        if (active) setLoadingStaffMembership(false);
      });

    return () => {
      active = false;
    };
  }, [staff, token, error, publicCard?.found]);

  const handleDeductSession = async () => {
    if (deductLockRef.current || isDeducting) return;
    if (!staff || !staffMembership) return;
    if (staffMembership.remainingSessions <= 0) {
      setActionError("Esta membresía no tiene sesiones disponibles.");
      return;
    }
    deductLockRef.current = true;
    setIsDeducting(true);
    setActionError(null);
    setActionSuccess(false);
    try {
      const res = await consumeMembershipSession(
        {
          membershipId: staffMembership.id,
          serviceName: selectedServiceName || undefined,
          consumptionType,
          notes: notes.trim() || undefined,
        },
        staff,
      );
      setStaffMembership(res.membership);
      setPublicCard((prev) =>
        prev
          ? {
              ...prev,
              remaining_sessions: res.remainingSessions,
              consumed_sessions: res.membership.consumedSessions,
              status: res.isExhausted ? "EXHAUSTED" : res.membership.status,
            }
          : prev,
      );
      setLastConsumed(res.consumption);
      setActionSuccess(true);
      setNotes("");
      const nextAvail = res.membership.items.find((i) => i.remainingQuantity > 0);
      if (nextAvail) {
        setSelectedServiceName(nextAvail.serviceName);
      }
    } catch (err: any) {
      setActionError(err?.message || "No se pudo registrar el consumo.");
    } finally {
      deductLockRef.current = false;
      setIsDeducting(false);
    }
  };

  if (loading) {
    return (
      <main className="kani-membership-pass min-h-[100dvh] w-full flex flex-col justify-center items-center py-6 px-4 bg-[#050505] text-[#EDECEC]">
        <div className="max-w-[360px] w-full bg-[#0D0B08] border border-[#231E17] rounded-2xl p-6 shadow-2xl text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#C8A96B] mx-auto" />
          <p className="text-[10px] font-mono tracking-[0.24em] text-[#8C7A58] uppercase">
            KANI · VERIFICANDO CREDENCIAL
          </p>
        </div>
      </main>
    );
  }

  if (error || !publicCard || !publicCard.found) {
    return (
      <main className="kani-membership-pass min-h-[100dvh] w-full flex flex-col justify-between items-center py-6 px-4 bg-[#050505] text-[#EDECEC]">
        <div className="w-full max-w-[400px] my-auto bg-gradient-to-b from-[#14110E] to-[#0A0908] border border-[#282117] rounded-2xl p-6 shadow-2xl text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-rose-500/10 border border-rose-500/25 flex items-center justify-center text-rose-400">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <span className="text-[9px] font-mono tracking-[0.25em] text-rose-400/80 uppercase block">
              VERIFICACIÓN RECHAZADA
            </span>
            <h1 className="text-base font-serif font-bold text-white tracking-tight">
              Credencial no válida o revocada
            </h1>
            <p className="text-xs text-[#8C857B] leading-relaxed">
              Este código QR no corresponde a una membresía vigente o fue sustituido por un nuevo enlace.
            </p>
          </div>
        </div>
        <footer className="text-center text-[10px] text-[#443E35] tracking-[0.2em] uppercase py-4 font-mono">
          <p>© 2026 KANI Barber Studio</p>
        </footer>
      </main>
    );
  }

  const totalSessions = staffMembership?.totalSessions ?? publicCard.total_sessions ?? publicCard.package_size ?? 4;
  const remainingSessions = staffMembership?.remainingSessions ?? publicCard.remaining_sessions ?? Math.max(0, totalSessions - (publicCard.consumed_sessions ?? 0));
  const rawStatus = staffMembership?.status ?? publicCard.status ?? "ACTIVE";
  const expiresAt = staffMembership ? staffMembership.expiresAt : publicCard.expires_at;
  const expiresLabel = expiresAt ? formatDateShort(expiresAt) : "SIN VENCIMIENTO";
  const clientName = staffMembership?.clientName || publicCard.client_name || "Titular";
  const barberName = staffMembership?.barberName || publicCard.barber_name || "Kani Barber Studio";

  const statusMap: Record<string, { label: string; badgeText: string; bg: string; text: string; border: string; validNow: boolean }> = {
    ACTIVE: {
      label: "Activa",
      badgeText: "CREDENCIAL VÁLIDA",
      bg: "rgba(16, 185, 129, 0.12)",
      text: "#10b981",
      border: "rgba(16, 185, 129, 0.35)",
      validNow: true,
    },
    PENDING_PAYMENT: {
      label: "Pendiente",
      badgeText: "PENDIENTE DE PAGO",
      bg: "rgba(245, 158, 11, 0.12)",
      text: "#f59e0b",
      border: "rgba(245, 158, 11, 0.35)",
      validNow: false,
    },
    EXHAUSTED: {
      label: "Agotada",
      badgeText: "SESIONES AGOTADAS",
      bg: "rgba(200, 169, 107, 0.12)",
      text: "#C8A96B",
      border: "rgba(200, 169, 107, 0.35)",
      validNow: false,
    },
    EXPIRED: {
      label: "Vencida",
      badgeText: "CREDENCIAL VENCIDA",
      bg: "rgba(239, 68, 68, 0.12)",
      text: "#ef4444",
      border: "rgba(239, 68, 68, 0.35)",
      validNow: false,
    },
    CANCELLED: {
      label: "Cancelada",
      badgeText: "MEMBRESÍA CANCELADA",
      bg: "rgba(156, 163, 175, 0.12)",
      text: "#9ca3af",
      border: "rgba(156, 163, 175, 0.35)",
      validNow: false,
    },
  };

  const statusConfig = statusMap[rawStatus] || statusMap.ACTIVE;
  const isOperatorStaff = !!(staff && staffMembership);
  const canDeduct = !!(isOperatorStaff && staffMembership && staffMembership.status === "ACTIVE" && staffMembership.remainingSessions > 0);
  const availableItems = staffMembership?.items.filter((i) => i.remainingQuantity > 0) || [];

  const progressPercent = totalSessions > 0 ? Math.max(0, Math.min(100, Math.round((remainingSessions / totalSessions) * 100))) : 0;

  return (
    <main
      className={`kani-membership-pass min-h-[100dvh] w-full flex flex-col justify-between items-center py-5 sm:py-8 px-3.5 sm:px-6 antialiased transition-colors duration-300 ${
        isLight ? "text-[#1A1815]" : "text-[#EDECEC]"
      }`}
      style={{
        backgroundColor: isLight ? "#F3EFE8" : "#09090C",
        backgroundImage: isLight
          ? `
            radial-gradient(circle at 18% 15%, rgba(198, 164, 108, 0.22), transparent 45%),
            radial-gradient(circle at 82% 80%, rgba(16, 185, 129, 0.12), transparent 45%),
            linear-gradient(to bottom, rgba(246, 243, 237, 0.80) 0%, rgba(238, 233, 224, 0.90) 100%),
            url('/kani-background-light.webp')
          `
          : `
            radial-gradient(circle at 18% 15%, rgba(198, 164, 108, 0.16), transparent 42%),
            radial-gradient(circle at 82% 80%, rgba(16, 185, 129, 0.10), transparent 45%),
            linear-gradient(to bottom, rgba(9, 9, 12, 0.78) 0%, rgba(9, 9, 12, 0.90) 100%),
            url('/kani-background-desktop.webp')
          `,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }}
    >
      <div className="w-full max-w-[440px] md:max-w-[880px] mx-auto my-auto space-y-3.5 sm:space-y-4">
        {/* Barra superior externa: Control Salón + Conmutador Modo Claro/Oscuro + Sesión Staff */}
        <div
          data-testid="qr-top-bar"
          className="flex flex-wrap items-center justify-between gap-2.5 px-1"
        >
          <div className="flex items-center gap-2.5">
            <span
              className={`text-[10px] font-mono tracking-[0.22em] uppercase font-semibold ${
                isLight ? "text-[#7D663D]" : "text-[#C8A96B]"
              }`}
            >
              KANI · CONTROL SALÓN
            </span>
            <span
              className={`text-[10px] font-mono tracking-widest ${
                isLight ? "text-[#7A7265]" : "text-[#8E887D]"
              }`}
            >
              #{token.slice(0, 8).toUpperCase()}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {staff && (
              <div
                data-testid="qr-staff-session"
                className={`inline-flex items-center gap-2 min-h-[44px] pl-3.5 pr-1.5 py-0.5 rounded-full border backdrop-blur-xl text-[11px] font-mono shadow-lg ${
                  isLight
                    ? "bg-white/75 border-black/10 text-[#1F1C18]"
                    : "bg-[#18181E]/65 border-white/15 text-[#EDECEC]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span className="truncate max-w-[130px] sm:max-w-[180px] font-medium">
                    {staff.profile.display_name}
                  </span>
                </span>
                <span
                  className={`uppercase text-[9.5px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                    isLight
                      ? "bg-[#C6A46C]/15 border-[#C6A46C]/40 text-[#8A6D3B]"
                      : "bg-[#C6A46C]/18 border-[#C6A46C]/45 text-[#E8D4A2]"
                  }`}
                >
                  {formatMembershipStaffRole(staff.profile.role)}
                </span>
                <span className="sr-only">Sesión activa</span>
                <button
                  type="button"
                  onClick={() => void staffAuth.handleSignOut()}
                  disabled={staffAuth.signingOut}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[10.5px] font-semibold uppercase tracking-wider transition-colors cursor-pointer min-h-[44px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4B475] disabled:opacity-50 ${
                    isLight
                      ? "border-black/10 bg-black/[0.04] hover:bg-black/[0.08] text-[#4E4639]"
                      : "border-white/12 bg-white/[0.06] hover:bg-white/[0.12] text-[#EDECEC]"
                  }`}
                >
                  <LogOut className="w-3 h-3 shrink-0" />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isLight ? "Cambiar a modo oscuro" : "Cambiar a modo claro"}
              aria-pressed={isLight}
              title={isLight ? "Modo oscuro" : "Modo claro"}
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-full border backdrop-blur-xl text-[11px] font-mono font-semibold transition-all cursor-pointer shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4B475] ${
                isLight
                  ? "bg-white/75 hover:bg-white/90 border-black/10 text-[#2A251D]"
                  : "bg-[#18181E]/65 hover:bg-[#22222A]/80 border-white/15 text-[#E8D4A2]"
              }`}
            >
              {isLight ? (
                <>
                  <Moon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Oscuro</span>
                </>
              ) : (
                <>
                  <Sun className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Claro</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Card Principal Liquid Glass (Opción A: Split 2 Columnas en Desktop, stack amplio en Mobile) */}
        <div
          className={`rounded-[24px] md:rounded-[28px] border p-6 sm:p-7 md:p-8 relative overflow-hidden backdrop-blur-2xl transition-all duration-300 ${
            isLight
              ? "bg-white/75 border-black/10 shadow-[0_24px_60px_rgba(24,20,14,0.12),inset_0_1px_0_rgba(255,255,255,0.95)]"
              : "bg-[linear-gradient(155deg,rgba(34,33,42,0.72)_0%,rgba(16,16,22,0.64)_100%)] border-white/14 shadow-[0_26px_64px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,248,232,0.16)]"
          }`}
        >
          <div className="grid grid-cols-1 md:grid-cols-[1.05fr_1fr] gap-6 md:gap-8 items-start">
            {/* Columna Izquierda: Credencial y progreso */}
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-mono font-bold tracking-wider uppercase border"
                  style={{
                    backgroundColor: statusConfig.bg,
                    color: statusConfig.text,
                    borderColor: statusConfig.border,
                  }}
                >
                  {statusConfig.validNow ? (
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{statusConfig.badgeText}</span>
                </div>
                <span
                  className={`text-[11px] font-mono font-semibold tracking-wider uppercase truncate ${
                    isLight ? "text-[#6D6455]" : "text-[#A39E93]"
                  }`}
                >
                  {totalSessions} SES. · {expiresLabel}
                </span>
              </div>

              <div>
                <span
                  className={`text-[10.5px] font-mono font-bold tracking-[0.16em] uppercase block mb-1 ${
                    isLight ? "text-[#8A6D3B]" : "text-[#C8A96B]"
                  }`}
                >
                  TITULAR
                </span>
                <h1
                  className={`text-[24px] sm:text-[26px] font-serif font-bold tracking-tight leading-tight ${
                    isLight ? "text-[#161411]" : "text-white"
                  }`}
                  style={{ fontFamily: "'Zen Antique', Georgia, serif" }}
                >
                  {clientName}
                </h1>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div
                  className={`rounded-2xl border px-3.5 py-3 ${
                    isLight
                      ? "bg-black/[0.03] border-black/10"
                      : "bg-white/[0.04] border-white/10"
                  }`}
                >
                  <span
                    className={`text-[10px] font-mono tracking-[0.12em] uppercase block mb-1 ${
                      isLight ? "text-[#6E6659]" : "text-[#9E9A92]"
                    }`}
                  >
                    PROFESIONAL
                  </span>
                  <span
                    className={`text-base font-semibold block truncate ${
                      isLight ? "text-[#1A1815]" : "text-[#F5F3EE]"
                    }`}
                  >
                    {barberName}
                  </span>
                </div>
                <div
                  className={`rounded-2xl border px-3.5 py-3 ${
                    isLight
                      ? "bg-black/[0.03] border-black/10"
                      : "bg-white/[0.04] border-white/10"
                  }`}
                >
                  <span
                    className={`text-[10px] font-mono tracking-[0.12em] uppercase block mb-1 ${
                      isLight ? "text-[#6E6659]" : "text-[#9E9A92]"
                    }`}
                  >
                    SESIONES RESTANTES
                  </span>
                  <span
                    className={`text-base font-bold block font-mono ${
                      isLight ? "text-[#9B7532]" : "text-[#D4B475]"
                    }`}
                  >
                    {remainingSessions} de {totalSessions}
                  </span>
                </div>
              </div>

              {/* Barra de progreso */}
              <div
                className={`h-2 rounded-full overflow-hidden ${
                  isLight ? "bg-black/10" : "bg-white/10"
                }`}
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#C6A46C] to-[#E4C98F] transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>

              {/* Quick Links */}
              <div
                className={`pt-1 grid gap-2.5 ${
                  staff && isStaffOperator(staff.profile.role) && staffMembership
                    ? "grid-cols-1 sm:grid-cols-2"
                    : "grid-cols-1"
                }`}
              >
                {staff && isStaffOperator(staff.profile.role) && staffMembership && (
                  <Link
                    to="/panel-administracion/membresias"
                    search={{ membershipId: staffMembership.id } as any}
                    aria-label="Gestionar membresía en Panel Admin"
                    className={`min-h-[44px] py-2.5 px-3.5 rounded-xl border font-mono text-[11px] font-semibold tracking-wider uppercase flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                      isLight
                        ? "bg-[#C6A46C]/15 hover:bg-[#C6A46C]/25 border-[#C6A46C]/45 text-[#7A5E2B]"
                        : "bg-white/[0.04] hover:bg-white/[0.08] border-[#C8A96B]/45 text-[#E8D4A2]"
                    }`}
                  >
                    <span>Panel Admin</span>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                  </Link>
                )}

                <Link
                  to="/membresia/$token"
                  params={{ token }}
                  className={`min-h-[44px] py-2.5 px-3.5 rounded-xl border font-mono text-[11px] font-semibold tracking-wider uppercase flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    isLight
                      ? "bg-black/[0.04] hover:bg-black/[0.08] border-black/12 text-[#2E2A23]"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/14 text-[#EDECEC]"
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5 shrink-0" />
                  <span>Ver credencial digital</span>
                </Link>
              </div>
            </div>

            {/* Columna Derecha: Consola de Descuento o Login */}
            <div
              className={`md:border-l md:pl-8 pt-6 md:pt-0 border-t md:border-t-0 space-y-4 ${
                isLight ? "border-black/10" : "border-white/10"
              }`}
            >
              {staff ? (
                <>
                  <span
                    className={`text-[10.5px] font-mono font-bold tracking-[0.16em] uppercase block ${
                      isLight ? "text-[#8A6D3B]" : "text-[#C8A96B]"
                    }`}
                  >
                    REGISTRAR CONSUMO
                  </span>

                  {loadingStaffMembership && (
                    <div className="flex items-center justify-center gap-2 py-3 text-xs font-mono text-[#8C7A58]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#C8A96B]" />
                      <span>Cargando permisos de membresía...</span>
                    </div>
                  )}

                  {!loadingStaffMembership && !staffMembership && (
                    <div className="rounded-xl bg-amber-500/12 border border-amber-500/30 px-3.5 py-3 text-xs text-amber-600 dark:text-amber-200 leading-relaxed">
                      Tu cuenta <strong>{formatMembershipStaffRole(staff.profile.role)}</strong> no tiene permisos para operar esta membresía (pertenece a otro profesional o requiere rol operador).
                    </div>
                  )}

                  {actionSuccess && (
                    <div className="flex items-center gap-2 rounded-xl bg-emerald-500/12 border border-emerald-500/35 px-3.5 py-3 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      <CircleCheck className="w-4 h-4 shrink-0 text-emerald-500" />
                      <span>¡Sesión descontada correctamente! Restan {remainingSessions}.</span>
                    </div>
                  )}

                  {actionError && (
                    <div className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-3.5 py-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                      {actionError}
                    </div>
                  )}

                  {canDeduct && staffMembership ? (
                    <div className="space-y-3.5">
                      <div>
                        <label
                          htmlFor="qr-service-select"
                          className={`block text-xs font-medium mb-1.5 ${
                            isLight ? "text-[#5C5549]" : "text-[#A39E93]"
                          }`}
                        >
                          Servicio a descontar
                        </label>
                        <select
                          id="qr-service-select"
                          aria-label="Servicio a descontar"
                          value={selectedServiceName}
                          onChange={(e) => setSelectedServiceName(e.target.value)}
                          disabled={isDeducting}
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:border-[#C8A96B] ${
                            isLight
                              ? "bg-white/90 border-black/15 text-[#1A1815]"
                              : "bg-[#0C0C10]/70 border-white/14 text-white"
                          }`}
                        >
                          {availableItems.map((item) => (
                            <option key={item.id || item.serviceName} value={item.serviceName}>
                              {item.serviceName} ({item.remainingQuantity} disp.)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="qr-reason-select"
                          className={`block text-xs font-medium mb-1.5 ${
                            isLight ? "text-[#5C5549]" : "text-[#A39E93]"
                          }`}
                        >
                          Motivo
                        </label>
                        <select
                          id="qr-reason-select"
                          aria-label="Motivo de consumo"
                          value={consumptionType}
                          onChange={(e) => setConsumptionType(e.target.value as any)}
                          disabled={isDeducting}
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:border-[#C8A96B] ${
                            isLight
                              ? "bg-white/90 border-black/15 text-[#1A1815]"
                              : "bg-[#0C0C10]/70 border-white/14 text-white"
                          }`}
                        >
                          <option value="SERVICE_COMPLETED">Servicio realizado</option>
                          <option value="NO_SHOW_DEDUCTION">Inasistencia</option>
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="qr-notes-input"
                          className={`block text-xs font-medium mb-1.5 ${
                            isLight ? "text-[#5C5549]" : "text-[#A39E93]"
                          }`}
                        >
                          Nota breve (opcional)
                        </label>
                        <input
                          id="qr-notes-input"
                          type="text"
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          disabled={isDeducting}
                          placeholder="Ej: Degradé con navaja"
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#C8A96B] ${
                            isLight
                              ? "bg-white/90 border-black/15 text-[#1A1815] placeholder-[#8E8678]"
                              : "bg-[#0C0C10]/70 border-white/14 text-white placeholder-[#6D675C]"
                          }`}
                        />
                      </div>

                      <button
                        type="button"
                        onClick={handleDeductSession}
                        disabled={isDeducting}
                        className="w-full min-h-[50px] py-3 px-4 rounded-2xl bg-gradient-to-br from-[#7A2434] to-[#5C1A27] hover:from-[#8F2C3F] hover:to-[#6E202F] border border-white/15 text-white font-mono text-xs font-bold tracking-wider uppercase transition-all flex items-center justify-center gap-2 cursor-pointer shadow-[0_12px_28px_rgba(122,36,52,0.42)] disabled:opacity-50"
                      >
                        {isDeducting ? (
                          <Loader2 className="w-4 h-4 animate-spin text-white" />
                        ) : (
                          <CircleCheck className="w-4 h-4 text-[#E4C98F]" />
                        )}
                        <span>{isDeducting ? "Registrando..." : "Descontar sesión ahora"}</span>
                      </button>
                    </div>
                  ) : !loadingStaffMembership && staffMembership ? (
                    <div
                      className={`rounded-2xl border p-4 text-xs leading-relaxed ${
                        isLight
                          ? "bg-black/[0.03] border-black/10 text-[#5C5549]"
                          : "bg-white/[0.03] border-white/10 text-[#A39E93]"
                      }`}
                    >
                      Esta membresía no tiene sesiones disponibles para descontar en este momento ({statusConfig.label}).
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="text-center md:text-left space-y-4 py-2">
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-[#A39E93]">
                    <Lock className="w-4 h-4 text-[#C8A96B]" />
                    <span>Vista pública de verificación</span>
                  </div>
                  <p
                    className={`text-xs leading-relaxed ${
                      isLight ? "text-[#5C5549]" : "text-[#9E9A92]"
                    }`}
                  >
                    Para descontar sesiones desde este escáner, iniciá sesión con tu cuenta interna.
                  </p>
                  <button
                    type="button"
                    onClick={staffAuth.openLoginModal}
                    className={`w-full min-h-[48px] py-3 px-4 rounded-2xl border font-mono text-xs font-semibold tracking-[0.14em] uppercase transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                      isLight
                        ? "bg-[#1A1815] hover:bg-[#2B2722] border-[#C6A46C]/50 text-[#F0D9A3]"
                        : "bg-[#18140E]/90 hover:bg-[#241D14] border-[#D4B475]/55 hover:border-[#F0D9A3] text-[#F0D9A3] hover:text-white"
                    }`}
                  >
                    <LogIn className="w-4 h-4 text-[#D4B475] shrink-0" />
                    <span>Iniciar sesión</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <footer
        className={`text-center text-[10px] tracking-[0.2em] uppercase pt-4 pb-1 font-mono ${
          isLight ? "text-[#7A7265]" : "text-[#635C50]"
        }`}
      >
        <p>© 2026 KANI Barber Studio</p>
      </footer>

      <MembershipStaffLoginModal
        isOpen={staffAuth.isLoginOpen}
        onClose={staffAuth.closeLoginModal}
        onAuthenticated={staffAuth.handleAuthenticated}
        authError={staffAuth.authError}
        subtitle="Iniciá sesión como ADMIN, JEFE o BARBER para verificar y operar esta membresía."
      />
    </main>
  );
}
