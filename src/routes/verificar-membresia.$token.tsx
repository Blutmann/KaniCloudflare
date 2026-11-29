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

  const kaniFontStack = "var(--lg-font-inter, var(--font-sans, 'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, sans-serif))";
  const glassCardStyle: React.CSSProperties = isLight
    ? {
        background: "linear-gradient(150deg, rgba(255, 255, 255, 0.54) 0%, rgba(248, 244, 236, 0.40) 100%)",
        backdropFilter: "blur(22px) saturate(160%)",
        WebkitBackdropFilter: "blur(22px) saturate(160%)",
        borderColor: "rgba(255, 255, 255, 0.72)",
        boxShadow: "0 20px 48px rgba(24, 20, 14, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.92)",
      }
    : {
        background: "linear-gradient(155deg, rgba(28, 27, 34, 0.52) 0%, rgba(16, 16, 21, 0.44) 100%)",
        backdropFilter: "blur(22px) saturate(150%)",
        WebkitBackdropFilter: "blur(22px) saturate(150%)",
        borderColor: "rgba(255, 255, 255, 0.14)",
        boxShadow: "0 24px 60px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 248, 232, 0.16)",
      };
  const glassPillStyle: React.CSSProperties = isLight
    ? {
        background: "rgba(255, 255, 255, 0.58)",
        backdropFilter: "blur(18px) saturate(150%)",
        WebkitBackdropFilter: "blur(18px) saturate(150%)",
        borderColor: "rgba(255, 255, 255, 0.76)",
        boxShadow: "0 8px 24px rgba(24, 20, 14, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)",
      }
    : {
        background: "rgba(24, 24, 30, 0.52)",
        backdropFilter: "blur(18px) saturate(145%)",
        WebkitBackdropFilter: "blur(18px) saturate(145%)",
        borderColor: "rgba(255, 255, 255, 0.15)",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.14)",
      };
  const glassInsetStyle: React.CSSProperties = isLight
    ? {
        background: "rgba(255, 255, 255, 0.42)",
        borderColor: "rgba(24, 20, 14, 0.08)",
        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.75)",
      }
    : {
        background: "rgba(255, 255, 255, 0.04)",
        borderColor: "rgba(255, 255, 255, 0.10)",
        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.06)",
      };
  const glassInputStyle: React.CSSProperties = isLight
    ? {
        fontFamily: "inherit",
        background: "rgba(255, 255, 255, 0.62)",
        borderColor: "rgba(24, 20, 14, 0.12)",
      }
    : {
        fontFamily: "inherit",
        background: "rgba(255, 255, 255, 0.06)",
        borderColor: "rgba(255, 255, 255, 0.14)",
      };

  return (
    <main
      className={`min-h-[100dvh] w-full flex flex-col justify-between items-center py-5 sm:py-8 px-3.5 sm:px-6 antialiased transition-colors duration-300 ${
        isLight ? "text-[#191714]" : "text-[#F2EFEA]"
      }`}
      style={{
        fontFamily: kaniFontStack,
        backgroundColor: isLight ? "#EFECE6" : "#0B0B0F",
        backgroundImage: isLight
          ? `linear-gradient(to bottom, rgba(248, 246, 242, 0.18) 0%, rgba(242, 238, 231, 0.32) 100%), url('/backgrounds/light-mode-desktop-3840x2160-v12-41.webp')`
          : `linear-gradient(to bottom, rgba(10, 10, 14, 0.24) 0%, rgba(10, 10, 14, 0.44) 100%), url('/backgrounds/dark-mode-desktop-3840x2160-v12-41.webp')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundAttachment: "fixed",
      }}
    >
      <div className="w-full max-w-[440px] md:max-w-[900px] mx-auto my-auto space-y-3.5 sm:space-y-4">
        {/* Barra superior externa: Control Salón + Sesión Staff + Conmutador Modo Claro/Oscuro */}
        <div
          data-testid="qr-top-bar"
          className="flex flex-wrap items-center justify-between gap-2 px-0.5"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`text-[11px] font-semibold tracking-[0.14em] uppercase ${
                isLight ? "text-[#7A6136]" : "text-[#D4B475]"
              }`}
            >
              KANI · Control Salón
            </span>
            <span
              className={`text-[11px] font-medium tracking-wider ${
                isLight ? "text-[#7A7265]" : "text-[#9A948A]"
              }`}
            >
              #{token.slice(0, 8).toUpperCase()}
            </span>
          </div>

          <div className="flex items-center gap-2 ml-auto max-w-full">
            {staff && (
              <div
                data-testid="qr-staff-session"
                style={glassPillStyle}
                className={`inline-flex items-center gap-1.5 sm:gap-2 min-h-[44px] pl-3 pr-1.5 py-0.5 rounded-full border text-xs min-w-0 ${
                  isLight ? "text-[#191714]" : "text-[#F2EFEA]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span className="truncate max-w-[96px] sm:max-w-[160px] font-medium">
                    {staff.profile.display_name}
                  </span>
                </span>
                <span
                  className={`uppercase text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                    isLight
                      ? "bg-[#C6A46C]/15 border-[#C6A46C]/40 text-[#8A6D3B]"
                      : "bg-[#C6A46C]/20 border-[#C6A46C]/45 text-[#E8D4A2]"
                  }`}
                >
                  {formatMembershipStaffRole(staff.profile.role)}
                </span>
                <span className="sr-only">Sesión activa</span>
                <button
                  type="button"
                  onClick={() => void staffAuth.handleSignOut()}
                  disabled={staffAuth.signingOut}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[11px] font-semibold transition-colors cursor-pointer min-h-[36px] sm:min-h-[44px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4B475] disabled:opacity-50 ${
                    isLight
                      ? "border-black/10 bg-black/[0.04] hover:bg-black/[0.08] text-[#3D362B]"
                      : "border-white/12 bg-white/[0.06] hover:bg-white/[0.12] text-[#F2EFEA]"
                  }`}
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              style={glassPillStyle}
              aria-label={isLight ? "Cambiar a modo oscuro" : "Cambiar a modo claro"}
              aria-pressed={isLight}
              title={isLight ? "Modo oscuro" : "Modo claro"}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-3 rounded-full border text-xs font-semibold transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4B475] ${
                isLight ? "text-[#26221B]" : "text-[#E8D4A2]"
              }`}
            >
              {isLight ? (
                <>
                  <Moon className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Oscuro</span>
                </>
              ) : (
                <>
                  <Sun className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Claro</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Card Principal Liquid Glass (Opción A: Split 2 Columnas en Desktop, stack amplio en Mobile) */}
        <div
          style={glassCardStyle}
          className="rounded-[24px] md:rounded-[28px] border p-5 sm:p-7 md:p-8 relative overflow-hidden transition-all duration-300"
        >
          <div className="grid grid-cols-1 md:grid-cols-[1.05fr_1fr] gap-7 md:gap-9 items-start">
            {/* Columna Izquierda: Credencial y progreso */}
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold tracking-wide uppercase border whitespace-nowrap"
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
                  className={`text-xs font-medium whitespace-nowrap ${
                    isLight ? "text-[#5C5549]" : "text-[#B6AFA4]"
                  }`}
                >
                  {totalSessions} ses. · {expiresLabel}
                </span>
              </div>

              <div>
                <span
                  className={`text-[11px] font-semibold tracking-[0.10em] uppercase block mb-1 ${
                    isLight ? "text-[#8A6D3B]" : "text-[#D4B475]"
                  }`}
                >
                  Titular
                </span>
                <h1
                  style={{ fontFamily: "inherit" }}
                  className={`text-2xl sm:text-[26px] font-bold tracking-tight leading-snug ${
                    isLight ? "text-[#161411]" : "text-white"
                  }`}
                >
                  {clientName}
                </h1>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div
                  style={glassInsetStyle}
                  className="rounded-2xl border px-4 py-3.5 flex flex-col justify-between"
                >
                  <span
                    className={`text-[11px] font-semibold tracking-wide uppercase block mb-1.5 ${
                      isLight ? "text-[#6E6659]" : "text-[#A39D93]"
                    }`}
                  >
                    Profesional
                  </span>
                  <span
                    className={`text-base sm:text-lg font-semibold block truncate ${
                      isLight ? "text-[#1A1815]" : "text-[#F5F3EE]"
                    }`}
                  >
                    {barberName}
                  </span>
                </div>
                <div
                  style={glassInsetStyle}
                  className="rounded-2xl border px-4 py-3.5 flex flex-col justify-between"
                >
                  <span
                    className={`text-[11px] font-semibold tracking-wide uppercase block mb-1.5 ${
                      isLight ? "text-[#6E6659]" : "text-[#A39D93]"
                    }`}
                  >
                    Sesiones restantes
                  </span>
                  <span
                    className={`text-base sm:text-lg font-bold block ${
                      isLight ? "text-[#9B7532]" : "text-[#E4C98F]"
                    }`}
                  >
                    {remainingSessions} de {totalSessions}
                  </span>
                </div>
              </div>

              {/* Barra de progreso */}
              <div
                className={`h-2 rounded-full overflow-hidden ${
                  isLight ? "bg-black/[0.08]" : "bg-white/10"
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
                    style={{
                      background: isLight
                        ? "linear-gradient(135deg, rgba(226, 198, 142, 0.56), rgba(198, 164, 108, 0.34))"
                        : "linear-gradient(135deg, rgba(212, 180, 117, 0.24), rgba(198, 164, 108, 0.12))",
                      borderColor: isLight ? "rgba(182, 145, 78, 0.45)" : "rgba(212, 180, 117, 0.42)",
                    }}
                    className={`min-h-[46px] py-2.5 px-4 rounded-xl border text-[13px] font-semibold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                      isLight ? "text-[#3B2E17]" : "text-[#F0D9A3]"
                    }`}
                  >
                    <span>Panel Admin</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </Link>
                )}

                <Link
                  to="/membresia/$token"
                  params={{ token }}
                  style={glassInsetStyle}
                  className={`min-h-[46px] py-2.5 px-4 rounded-xl border text-[13px] font-semibold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                    isLight ? "text-[#26221B] hover:bg-white/60" : "text-[#F2EFEA] hover:bg-white/[0.08]"
                  }`}
                >
                  <CreditCard className="w-4 h-4 shrink-0" />
                  <span>Ver credencial digital</span>
                </Link>
              </div>
            </div>

            {/* Columna Derecha: Consola de Descuento o Login */}
            <div
              className={`md:border-l md:pl-9 pt-6 md:pt-0 border-t md:border-t-0 space-y-4 ${
                isLight ? "border-black/10" : "border-white/12"
              }`}
            >
              {staff ? (
                <>
                  <span
                    className={`text-[11px] font-semibold tracking-[0.10em] uppercase block ${
                      isLight ? "text-[#8A6D3B]" : "text-[#D4B475]"
                    }`}
                  >
                    Registrar consumo
                  </span>

                  {loadingStaffMembership && (
                    <div className="flex items-center justify-center gap-2 py-3 text-xs text-[#8C7A58]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#C8A96B]" />
                      <span>Cargando permisos de membresía...</span>
                    </div>
                  )}

                  {!loadingStaffMembership && !staffMembership && (
                    <div className="rounded-xl bg-amber-500/12 border border-amber-500/30 px-3.5 py-3 text-xs text-amber-700 dark:text-amber-200 leading-relaxed">
                      Tu cuenta <strong>{formatMembershipStaffRole(staff.profile.role)}</strong> no tiene permisos para operar esta membresía (pertenece a otro profesional o requiere rol operador).
                    </div>
                  )}

                  {actionSuccess && (
                    <div className="flex items-center gap-2 rounded-xl bg-emerald-500/14 border border-emerald-500/35 px-3.5 py-3 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      <CircleCheck className="w-4 h-4 shrink-0 text-emerald-500" />
                      <span>¡Sesión descontada correctamente! Restan {remainingSessions}.</span>
                    </div>
                  )}

                  {actionError && (
                    <div className="rounded-xl bg-rose-500/14 border border-rose-500/35 px-3.5 py-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                      {actionError}
                    </div>
                  )}

                  {canDeduct && staffMembership ? (
                    <div className="space-y-4">
                      <div>
                        <label
                          htmlFor="qr-service-select"
                          className={`block text-xs font-semibold mb-1.5 ${
                            isLight ? "text-[#4D463B]" : "text-[#B6AFA4]"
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
                          style={glassInputStyle}
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:border-[#C8A96B] ${
                            isLight ? "text-[#191714]" : "text-white"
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
                          className={`block text-xs font-semibold mb-1.5 ${
                            isLight ? "text-[#4D463B]" : "text-[#B6AFA4]"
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
                          style={glassInputStyle}
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:border-[#C8A96B] ${
                            isLight ? "text-[#191714]" : "text-white"
                          }`}
                        >
                          <option value="SERVICE_COMPLETED">Servicio realizado</option>
                          <option value="NO_SHOW_DEDUCTION">Inasistencia</option>
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="qr-notes-input"
                          className={`block text-xs font-semibold mb-1.5 ${
                            isLight ? "text-[#4D463B]" : "text-[#B6AFA4]"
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
                          style={glassInputStyle}
                          className={`w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#C8A96B] ${
                            isLight ? "text-[#191714] placeholder-[#8E8678]" : "text-white placeholder-[#7C756A]"
                          }`}
                        />
                      </div>

                      <button
                        type="button"
                        onClick={handleDeductSession}
                        disabled={isDeducting}
                        style={{
                          background: isLight
                            ? "linear-gradient(135deg, rgba(226, 198, 142, 0.78), rgba(198, 164, 108, 0.54))"
                            : "linear-gradient(135deg, rgba(212, 180, 117, 0.34), rgba(198, 164, 108, 0.18))",
                          borderColor: isLight ? "rgba(182, 145, 78, 0.55)" : "rgba(212, 180, 117, 0.55)",
                          boxShadow: isLight
                            ? "0 10px 24px rgba(182, 145, 78, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.65)"
                            : "0 12px 28px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 248, 232, 0.22)",
                        }}
                        className={`w-full min-h-[50px] py-3 px-4 rounded-xl border text-sm font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
                          isLight ? "text-[#221A0D]" : "text-[#F8EBD0]"
                        }`}
                      >
                        {isDeducting ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <CircleCheck className="w-4 h-4" />
                        )}
                        <span>{isDeducting ? "Registrando..." : "Descontar sesión ahora"}</span>
                      </button>
                    </div>
                  ) : !loadingStaffMembership && staffMembership ? (
                    <div
                      style={glassInsetStyle}
                      className={`rounded-2xl border p-4 text-xs leading-relaxed ${
                        isLight ? "text-[#5C5549]" : "text-[#A39E93]"
                      }`}
                    >
                      Esta membresía no tiene sesiones disponibles para descontar en este momento ({statusConfig.label}).
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="text-center md:text-left space-y-4 py-2">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#9E9587]">
                    <Lock className="w-4 h-4 text-[#C8A96B]" />
                    <span>Vista pública de verificación</span>
                  </div>
                  <p
                    className={`text-sm leading-relaxed ${
                      isLight ? "text-[#5C5549]" : "text-[#A8A196]"
                    }`}
                  >
                    Para descontar sesiones desde este escáner, iniciá sesión con tu cuenta interna.
                  </p>
                  <button
                    type="button"
                    onClick={staffAuth.openLoginModal}
                    style={{
                      background: isLight
                        ? "linear-gradient(135deg, rgba(226, 198, 142, 0.72), rgba(198, 164, 108, 0.48))"
                        : "linear-gradient(135deg, rgba(212, 180, 117, 0.30), rgba(198, 164, 108, 0.16))",
                      borderColor: isLight ? "rgba(182, 145, 78, 0.50)" : "rgba(212, 180, 117, 0.50)",
                    }}
                    className={`w-full min-h-[48px] py-3 px-4 rounded-xl border text-sm font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg ${
                      isLight ? "text-[#221A0D]" : "text-[#F8EBD0]"
                    }`}
                  >
                    <LogIn className="w-4 h-4 shrink-0" />
                    <span>Iniciar sesión</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <footer
        className={`text-center text-[11px] tracking-[0.14em] uppercase pt-4 pb-1 font-medium ${
          isLight ? "text-[#6E6659]" : "text-[#7A7367]"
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
