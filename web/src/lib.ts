// Eight colours, picked by a hash of the slug, so a project keeps its colour everywhere.
const PALETTE = ["#4f8fd9", "#2aa198", "#30a46c", "#8b6ae0", "#d9912b", "#e5484d", "#d6409f", "#7a8699"];
export function projectColor(slug: string | null): string {
  if (!slug) return PALETTE[7];
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// The database stores UTC as "YYYY-MM-DD HH:MM:SS"; the ISO form in backup status already has a zone.
export const parseTime = (s: string) => new Date(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);

export function ago(s: string | null | undefined): string {
  if (!s) return "";
  const sec = Math.max(0, (Date.now() - parseTime(s).getTime()) / 1000);
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h`;
  if (sec < 86400 * 60) return `${Math.floor(sec / 86400)} d`;
  return parseTime(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

/** "5 h ago"; an absolute date and "just now" stand alone. */
export function agoFull(s: string | null | undefined): string {
  const a = ago(s);
  return a === "just now" || /\d{4}$/.test(a) ? a : `${a} ago`;
}
