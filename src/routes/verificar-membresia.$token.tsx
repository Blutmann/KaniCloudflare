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
import { LiquidGlassShell } from "@/components/kani/experimental/liquid-glass-shell";
import "@/components/kani/v2/v2.css";
import "@/components/kani/experimental/liquid-glass-admin.css";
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
        localStorage.setItem("kani-theme", nextTheme);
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

  const kaniFontStack = "var(--lg-font-inter, var(--font-sans, 'Inter Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif))";
  const glassPillStyle: React.CSSProperties = {
    background: "var(--v2-surface)",
    backdropFilter: "blur(16px) saturate(150%)",
    WebkitBackdropFilter: "blur(16px) saturate(150%)",
    borderColor: "var(--border)",
    boxShadow: "var(--v2-shadow)",
  };
  const glassInsetStyle: React.CSSProperties = {
    background: "var(--v2-inset)",
    borderColor: "var(--v2-line)",
  };
  const optionStyle: React.CSSProperties = {
    backgroundColor: isLight ? "#f8f6f2" : "#18181c",
    color: isLight ? "#191714" : "#f4efe6",
  };

  return (
    <LiquidGlassShell section="admin">
      <main
        className="v2-shell w-full min-h-[100dvh] flex flex-col justify-between items-center pt-5 pb-4 sm:py-6 px-5 sm:px-6 antialiased"
        style={{ fontFamily: kaniFontStack }}
      >
        {/* Barra superior externa: más arriba en Desktop, compacta en Mobile */}
        <div
          data-testid="qr-top-bar"
          className="w-full max-w-[380px] sm:max-w-[440px] md:max-w-[960px] mx-auto flex flex-wrap items-center justify-end sm:justify-between gap-2 px-0.5 mb-3 sm:mb-4"
        >
          <div className="hidden sm:flex items-center gap-2 min-w-0">
            <span
              className="text-[11px] font-semibold tracking-[0.14em] uppercase"
              style={{ color: "var(--gold)" }}
            >
              KANI · Control Salón
            </span>
            <span
              className="text-[11px] font-medium tracking-wider"
              style={{ color: "var(--muted-foreground)" }}
            >
              #{token.slice(0, 8).toUpperCase()}
            </span>
          </div>

          <div className="flex items-center gap-2 ml-auto max-w-full">
            {staff && (
              <div
                data-testid="qr-staff-session"
                style={glassPillStyle}
                className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[44px] pl-3 pr-1.5 py-0.5 rounded-full border text-xs min-w-0"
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
                  style={{
                    backgroundColor: isLight ? "rgba(220, 38, 38, 0.10)" : "rgba(239, 68, 68, 0.16)",
                    borderColor: isLight ? "rgba(220, 38, 38, 0.34)" : "rgba(248, 113, 113, 0.38)",
                    color: isLight ? "#b91c1c" : "#fca5a5",
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[11px] font-semibold transition-all hover:brightness-110 cursor-pointer min-h-[36px] sm:min-h-[44px] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-50"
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

        <div className="w-full max-w-[380px] sm:max-w-[440px] md:max-w-[960px] mx-auto my-auto">
          {/* Card Principal Liquid Glass nativa de KANI (Opción A: Split 2 Columnas en Desktop, stack compacto en Mobile) */}
          <div
            className="v2-panel !py-5 !px-4 sm:!p-7 md:!p-10 min-h-[540px] sm:min-h-0 md:min-h-[440px] flex flex-col justify-center relative overflow-hidden"
            style={{
              background: "var(--lga-surface-elevated, var(--v2-reading-surface))",
              backdropFilter: "blur(24px) saturate(160%)",
              WebkitBackdropFilter: "blur(24px) saturate(160%)",
              boxShadow: "var(--lga-shadow-elevated, var(--v2-shadow))",
            }}
          >
            <div className="grid grid-cols-1 md:grid-cols-[1.05fr_1fr] gap-4 md:gap-10 items-start md:items-center">
              {/* Columna Izquierda: Credencial y progreso */}
              <div className="space-y-3.5 sm:space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide uppercase border whitespace-nowrap"
                    style={{
                      backgroundColor: statusConfig.bg,
                      color: statusConfig.text,
                      borderColor: statusConfig.border,
                    }}
                  >
                    {statusConfig.validNow ? (
                      <ShieldCheck className="w-3 h-3 shrink-0" />
                    ) : (
                      <TriangleAlert className="w-3 h-3 shrink-0" />
                    )}
                    <span>{statusConfig.badgeText}</span>
                  </div>
                  <span
                    className="text-[11px] font-medium whitespace-nowrap"
                    style={{ color: "var(--muted-foreground)" }}
                  >
                    {totalSessions} ses. · {expiresLabel}
                  </span>
                </div>

                <div>
                  <span
                    className="text-[10px] font-semibold tracking-[0.10em] uppercase block mb-0.5"
                    style={{ color: "var(--gold)" }}
                  >
                    Titular
                  </span>
                  <h1
                    style={{ fontFamily: kaniFontStack }}
                    className="text-[22px] sm:text-[24px] font-bold tracking-tight leading-snug"
                  >
                    {clientName}
                  </h1>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                  <div
                    style={glassInsetStyle}
                    className="rounded-xl border px-3 py-2.5 flex flex-col justify-center"
                  >
                    <span
                      className="text-[10px] font-semibold tracking-wide uppercase block mb-0.5 whitespace-nowrap"
                      style={{ color: "var(--muted-foreground)" }}
                    >
                      Profesional
                    </span>
                    <span className="text-[15px] sm:text-base font-semibold block truncate">
                      {barberName}
                    </span>
                  </div>
                  <div
                    style={glassInsetStyle}
                    className="rounded-xl border px-3 py-2.5 flex flex-col justify-center"
                  >
                    <span
                      className="text-[10px] font-semibold tracking-wide uppercase block mb-0.5 whitespace-nowrap"
                      style={{ color: "var(--muted-foreground)" }}
                    >
                      Sesiones restantes
                    </span>
                    <span
                      className="text-[15px] sm:text-base font-bold block whitespace-nowrap"
                      style={{ color: "var(--gold)" }}
                    >
                      {remainingSessions} de {totalSessions}
                    </span>
                  </div>
                </div>

                {/* Barra de progreso */}
                <div
                  className="h-1.5 rounded-full overflow-hidden"
                  style={{ background: "var(--v2-inset)" }}
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#C6A46C] to-[#E4C98F] transition-all duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>

                {/* Quick Links: 50% y 50% en mismo renglón en Mobile (sin íconos) y Desktop */}
                <div
                  className={`pt-0.5 grid gap-2 ${
                    staff && isStaffOperator(staff.profile.role) && staffMembership
                      ? "grid-cols-2"
                      : "grid-cols-1"
                  }`}
                >
                  {staff && isStaffOperator(staff.profile.role) && staffMembership && (
                    <Link
                      to="/panel-administracion/membresias"
                      search={{ membershipId: staffMembership.id } as any}
                      aria-label="Gestionar membresía en Panel de administración"
                      className="v2-secondary w-full !text-[11px] sm:!text-[12.5px] !px-2 sm:!px-4 !font-semibold leading-tight text-center"
                    >
                      <span>Panel de administración</span>
                      <ArrowRight className="hidden sm:inline-block w-3.5 h-3.5 shrink-0" />
                    </Link>
                  )}

                  <Link
                    to="/membresia/$token"
                    params={{ token }}
                    className="v2-secondary w-full !text-[11px] sm:!text-[12.5px] !px-2 sm:!px-4 !font-semibold leading-tight text-center"
                  >
                    <CreditCard className="hidden sm:inline-block w-3.5 h-3.5 shrink-0" />
                    <span className="sm:hidden">Ver credencial</span>
                    <span className="hidden sm:inline">Ver credencial digital</span>
                  </Link>
                </div>
              </div>

              {/* Columna Derecha: Consola de Descuento o Login */}
              <div
                className="md:border-l md:pl-10 pt-4 md:pt-0 border-t md:border-t-0 flex flex-col gap-3"
                style={{ borderColor: "var(--v2-line)" }}
              >
                {staff ? (
                  <>
                    <span
                      className="text-[11px] font-semibold tracking-[0.10em] uppercase block"
                      style={{ color: "var(--gold)" }}
                    >
                      Registrar consumo
                    </span>

                    {loadingStaffMembership && (
                      <div className="flex items-center justify-center gap-2 py-3 text-xs" style={{ color: "var(--muted-foreground)" }}>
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
                      <div className="flex flex-col gap-3">
                        <div className="v2-field flex flex-col gap-1.5">
                          <label htmlFor="qr-service-select" className="!text-xs !font-semibold">
                            Servicio a descontar
                          </label>
                          <select
                            id="qr-service-select"
                            aria-label="Servicio a descontar"
                            value={selectedServiceName}
                            onChange={(e) => setSelectedServiceName(e.target.value)}
                            disabled={isDeducting}
                            className="!min-h-[46px] !text-sm !font-medium"
                          >
                            {availableItems.map((item) => (
                              <option key={item.id || item.serviceName} value={item.serviceName} style={optionStyle}>
                                {item.serviceName} ({item.remainingQuantity} disp.)
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="v2-field flex flex-col gap-1.5">
                          <label htmlFor="qr-reason-select" className="!text-xs !font-semibold">
                            Motivo
                          </label>
                          <select
                            id="qr-reason-select"
                            aria-label="Motivo de consumo"
                            value={consumptionType}
                            onChange={(e) => setConsumptionType(e.target.value as any)}
                            disabled={isDeducting}
                            className="!min-h-[46px] !text-sm !font-medium"
                          >
                            <option value="SERVICE_COMPLETED" style={optionStyle}>Servicio realizado</option>
                            <option value="NO_SHOW_DEDUCTION" style={optionStyle}>Inasistencia</option>
                          </select>
                        </div>

                        <div className="v2-field flex flex-col gap-1.5">
                          <label htmlFor="qr-notes-input" className="!text-xs !font-semibold">
                            Nota breve (opcional)
                          </label>
                          <input
                            id="qr-notes-input"
                            type="text"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            disabled={isDeducting}
                            placeholder="Ej: Degradé con navaja"
                            className="!min-h-[46px] !text-sm"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={handleDeductSession}
                          disabled={isDeducting}
                          className="v2-primary w-full !min-h-[50px] !text-sm !font-semibold mt-1"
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
                      className="rounded-2xl border p-4 text-xs leading-relaxed"
                    >
                      <span style={{ color: "var(--muted-foreground)" }}>
                        Esta membresía no tiene sesiones disponibles para descontar en este momento ({statusConfig.label}).
                      </span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="text-center md:text-left space-y-4 py-2">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold" style={{ color: "var(--muted-foreground)" }}>
                    <Lock className="w-4 h-4" style={{ color: "var(--gold)" }} />
                    <span>Vista pública de verificación</span>
                  </div>
                  <p className="text-sm leading-relaxed" style={{ color: "var(--muted-foreground)" }}>
                    Para descontar sesiones desde este escáner, iniciá sesión con tu cuenta interna.
                  </p>
                  <button
                    type="button"
                    onClick={staffAuth.openLoginModal}
                    className="v2-primary w-full !min-h-[48px] !text-sm !font-semibold"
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
        className="text-center text-[11px] tracking-[0.14em] uppercase pt-4 pb-1 font-medium"
        style={{ color: "var(--muted-foreground)" }}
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
    </LiquidGlassShell>
  );
}
