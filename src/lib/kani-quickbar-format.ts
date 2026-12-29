const QUICKBAR_MONTHS_ES = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
] as const;

const LONG_WEEKDAYS_ES = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
] as const;

const LONG_MONTHS_ES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

const QUICKBAR_BARBER_NICKNAMES: Record<string, string> = {
  lautaro: "Lauti",
  gonzalo: "Gonza",
  valentin: "Valen",
  franco: "Fran",
};

function parseIsoParts(iso: string): { year: number; monthIdx: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split("-").map((n) => parseInt(n, 10));
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d) || m < 1 || m > 12) return null;
  return { year: y, monthIdx: m - 1, day: d };
}

export function formatCompactQuickbarDate(iso: string, today: string): string {
  const parts = parseIsoParts(iso);
  const todayParts = parseIsoParts(today);
  if (!parts) return "Fecha";
  const dd = String(parts.day).padStart(2, "0");
  const mon = QUICKBAR_MONTHS_ES[parts.monthIdx] ?? "";
  if (todayParts && parts.year !== todayParts.year) {
    return `${dd} ${mon} ${String(parts.year).slice(-2)}`;
  }
  return `${dd} ${mon}`;
}

export function formatLongSpanishDate(iso: string): string {
  const parts = parseIsoParts(iso);
  if (!parts) return iso;
  const utc = new Date(Date.UTC(parts.year, parts.monthIdx, parts.day));
  const weekday = LONG_WEEKDAYS_ES[utc.getUTCDay()] ?? "";
  const month = LONG_MONTHS_ES[parts.monthIdx] ?? "";
  return `${weekday} ${parts.day} de ${month}`;
}

export function formatShortDateWithYear(iso: string): string {
  const parts = parseIsoParts(iso);
  if (!parts) return "";
  const dd = String(parts.day).padStart(2, "0");
  const mon = QUICKBAR_MONTHS_ES[parts.monthIdx] ?? "";
  return `${dd} ${mon} ${parts.year}`;
}

export function formatCompactQuickbarRange(start: string, end: string, today: string): string {
  const s = parseIsoParts(start);
  const e = parseIsoParts(end);
  if (!s || !e) return "Rango";
  if (start === end) return formatCompactQuickbarDate(start, today);
  const sd = String(s.day).padStart(2, "0");
  const ed = String(e.day).padStart(2, "0");
  const sm = QUICKBAR_MONTHS_ES[s.monthIdx] ?? "";
  const em = QUICKBAR_MONTHS_ES[e.monthIdx] ?? "";
  if (s.year === e.year && s.monthIdx === e.monthIdx) {
    return `${sd}-${ed} ${sm}`;
  }
  if (s.year !== e.year) {
    const sy = String(s.year).slice(-2);
    const ey = String(e.year).slice(-2);
    return `${sd} ${sm} ${sy} - ${ed} ${em} ${ey}`;
  }
  return `${sd} ${sm} - ${ed} ${em}`;
}

export function formatQuickbarBarberCode(
  currentBarberId: string,
  barbers: Array<{ id: string; name: string }>,
): { shortLabel: string; fullName: string } {
  if (!currentBarberId || currentBarberId === "ALL") {
    return { shortLabel: "Barberos", fullName: "Todos los barberos" };
  }
  const match = barbers.find((b) => b.id === currentBarberId);
  if (!match) {
    return { shortLabel: "Barberos", fullName: "Todos los barberos" };
  }
  const cleanName = match.name.trim();
  const firstToken = cleanName.split(/\s+/)[0] ?? cleanName;
  const normalized = firstToken
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const mapped = QUICKBAR_BARBER_NICKNAMES[normalized];
  if (mapped) {
    return { shortLabel: mapped, fullName: cleanName };
  }
  const fallback = Array.from(firstToken).slice(0, 5).join("");
  return { shortLabel: fallback || "Barberos", fullName: cleanName };
}
