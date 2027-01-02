import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Handshake } from "lucide-react";
import {
  fetchClientPendingBalances,
  PENDING_BALANCE_REASON_LABELS,
  PENDING_BALANCE_STATUS_LABELS,
  resolveClientPendingBalance,
  sumPendingBalances,
  type PendingBalanceRecord,
} from "@/lib/kani-pending-balances";
import { money } from "@/lib/kani-model";

export function ClientPendingBalancesCard({
  clientId,
  canResolve = false,
}: {
  clientId: string;
  canResolve?: boolean;
}) {
  const [records, setRecords] = useState<PendingBalanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    setFeedback("");
    try {
      const rows = await fetchClientPendingBalances(clientId);
      setRecords(rows);
    } catch {
      setRecords([]);
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleResolve(row: PendingBalanceRecord, status: "PAID" | "WAIVED") {
    if (busyId) return;
    const defaultNote =
      status === "PAID"
        ? "Abonado por transferencia o en el local"
        : "Condonado por resolución amistosa";
    const note =
      typeof window !== "undefined"
        ? window.prompt(
            status === "PAID"
              ? "Nota opcional del pago (ej. transferencia):"
              : "Motivo de condonación (opcional):",
            defaultNote,
          )
        : defaultNote;
    if (note === null) return;

    setBusyId(row.id);
    setFeedback("");
    try {
      await resolveClientPendingBalance({
        id: row.id,
        status,
        resolutionNote: note,
      });
      await load();
      setFeedback(
        status === "PAID"
          ? "Saldo marcado como pagado."
          : "Saldo condonado correctamente.",
      );
    } catch {
      setFeedback("No se pudo actualizar el saldo. Verificá tus permisos.");
    } finally {
      setBusyId(null);
    }
  }

  if (loading || records.length === 0) return null;

  const totalPending = sumPendingBalances(records);

  return (
    <section
      className="v2-client-list-card"
      style={{
        marginBottom: "1rem",
        padding: "0.85rem 1rem",
        border:
          totalPending > 0
            ? "1px solid rgba(217, 155, 62, 0.45)"
            : "1px solid rgba(255, 255, 255, 0.08)",
        background:
          totalPending > 0 ? "rgba(217, 155, 62, 0.08)" : undefined,
      }}
      aria-label="Saldos pendientes del cliente"
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          marginBottom: "0.65rem",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
          <AlertTriangle size={16} aria-hidden="true" style={{ color: totalPending > 0 ? "#D99B3E" : "#8E8E8E" }} />
          <strong style={{ fontSize: "0.9rem" }}>Saldos pendientes</strong>
        </div>
        {totalPending > 0 ? (
          <span
            style={{
              fontSize: "0.8rem",
              fontWeight: 700,
              color: "#D99B3E",
              padding: "0.18rem 0.55rem",
              borderRadius: "999px",
              border: "1px solid rgba(217, 155, 62, 0.45)",
              background: "rgba(217, 155, 62, 0.14)",
            }}
          >
            Pendiente: {money(totalPending)}
          </span>
        ) : (
          <span style={{ fontSize: "0.78rem", color: "#9BA3AF" }}>Sin deuda activa</span>
        )}
      </div>

      {feedback && (
        <p style={{ fontSize: "0.78rem", margin: "0 0 0.5rem", color: "#D99B3E" }} role="status">
          {feedback}
        </p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "0.55rem" }}>
        {records.map((row) => {
          const isPending = row.status === "PENDING";
          const createdDate = row.created_at ? row.created_at.slice(0, 10) : "";
          return (
            <div
              key={row.id}
              className="v2-history-row"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "0.75rem",
                flexWrap: "wrap",
                padding: "0.5rem 0",
              }}
            >
              <div>
                <h4 style={{ margin: 0, fontSize: "0.86rem" }}>
                  {money(row.amount_ars)} · {PENDING_BALANCE_REASON_LABELS[row.reason]}
                </h4>
                <p style={{ margin: "0.15rem 0 0", fontSize: "0.76rem", opacity: 0.78 }}>
                  {createdDate} · {PENDING_BALANCE_STATUS_LABELS[row.status]}
                  {row.resolution_note ? ` — ${row.resolution_note}` : ""}
                </p>
              </div>
              {isPending && canResolve && (
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="v2-secondary"
                    disabled={busyId === row.id}
                    onClick={() => void handleResolve(row, "PAID")}
                    style={{
                      fontSize: "0.75rem",
                      padding: "0.45rem 0.75rem",
                      minHeight: "38px",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.3rem",
                    }}
                  >
                    <CheckCircle2 size={13} aria-hidden="true" />
                    Registrar pago
                  </button>
                  <button
                    type="button"
                    className="v2-secondary"
                    disabled={busyId === row.id}
                    onClick={() => void handleResolve(row, "WAIVED")}
                    style={{
                      fontSize: "0.75rem",
                      padding: "0.45rem 0.75rem",
                      minHeight: "38px",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.3rem",
                    }}
                  >
                    <Handshake size={13} aria-hidden="true" />
                    Condonar
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
