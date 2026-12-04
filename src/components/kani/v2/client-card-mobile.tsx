import type { MouseEvent } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { formatStoredPhone, getWhatsAppUrl } from "@/lib/kani-phone";
import type { V2Client } from "./data";

export function ClientCardMobile({
  client,
  visits = 0,
  canEdit,
  canDelete,
  onDetails,
  onEdit,
  onDelete,
}: {
  client: V2Client;
  visits?: number;
  canEdit: boolean;
  canDelete: boolean;
  onDetails: () => void;
  onEdit: (event: MouseEvent) => void;
  onDelete: (event: MouseEvent) => void;
}) {
  const whatsapp = getWhatsAppUrl(client.phone);
  const email = client.email?.trim();
  const stop = (event: MouseEvent) => event.stopPropagation();

  function handleCardClick(event: MouseEvent) {
    event.stopPropagation();
    onDetails();
  }

  function handleEditClick(event: MouseEvent) {
    event.stopPropagation();
    onEdit(event);
  }

  function handleDeleteClick(event: MouseEvent) {
    event.stopPropagation();
    onDelete(event);
  }

  return (
    <div className="v2-client-mobile-grid" onClick={handleCardClick}>
      <div className="v2-client-mobile-top">
        <div className="v2-client-mobile-name v2-client-mobile-info">
          <h2 title={client.name}>{client.name}</h2>
          <span
            className="v2-client-mobile-visits"
            aria-label={`${visits} ${visits === 1 ? "visita" : "visitas"}`}
            title={`${visits} ${visits === 1 ? "visita" : "visitas"}`}
          >
            {visits}
          </span>
        </div>
        {(canEdit || canDelete) && (
          <div className="v2-client-mobile-actions" onClick={stop}>
            {canEdit && (
              <button
                type="button"
                className="v2-client-action-btn edit"
                onClick={handleEditClick}
                title="Editar cliente"
                aria-label="Editar cliente"
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                className="v2-client-action-btn delete v2-destructive"
                onClick={handleDeleteClick}
                title="Eliminar cliente"
                aria-label="Eliminar cliente"
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="v2-client-mobile-contact-line">
        <div className="v2-client-mobile-phone v2-client-mobile-info">
          {whatsapp ? (
            <a
              href={whatsapp}
              target="_blank"
              rel="noopener noreferrer"
              onClick={stop}
              aria-label={`Abrir WhatsApp de ${client.name}`}
            >
              <span>{formatStoredPhone(client.phone)}</span>
            </a>
          ) : (
            <span
              className="v2-client-mobile-empty"
              title="No hay un celular válido para abrir WhatsApp"
            >
              {client.phone || "Sin celular"}
            </span>
          )}
        </div>
        <span className="v2-client-mobile-sep" aria-hidden="true">
          ·
        </span>
        <div className="v2-client-mobile-email v2-client-mobile-info">
          {email && !/[\r\n]/.test(email) ? (
            <a
              href={`mailto:${encodeURIComponent(email)}`}
              onClick={stop}
              title={email}
              aria-label={`Enviar correo a ${email}`}
            >
              <span>{email}</span>
            </a>
          ) : (
            <span className="v2-client-mobile-empty">Sin email</span>
          )}
        </div>
      </div>
    </div>
  );
}
