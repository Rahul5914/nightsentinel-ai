// Only literal template segments are markup. Interpolations, including Markdown,
// repository text, attributes and log messages, are always escaped by default.
class Markup {
  value: string;
  constructor(value: string) { this.value = value; }
}
function escape(value: unknown): string {
  if (value instanceof Markup) return value.value;
  if (Array.isArray(value)) return value.map(escape).join("");
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
export function html(strings: TemplateStringsArray, ...values: unknown[]) {
  return new Markup(strings.reduce((out, part, i) => out + escape(values[i - 1]) + part));
}
export function clock(ts: string | number) {
  const date = new Date(ts);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString("en-GB", { hour12: false }) : "—";
}
export function elapsed(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, "0")).join(":");
}
export function empty(label: string, command: string) {
  return html`<p class="empty">${label} <code>${command}</code></p>`;
}
export const agents = ["monitor", "security", "triage", "repair", "validator", "quality", "recovery", "reporter"] as const;
const icons = {
  monitor: "M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  security: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM9 12l2 2 4-5",
  triage: "M3 5h18l-7 8v6l-4 2v-8z",
  repair: "M21 4l-5 5-2-2 5-5a6 6 0 0 0-8 7L3 17a2.8 2.8 0 0 0 4 4l8-8a6 6 0 0 0 6-9z",
  validator: "M21 11a9 9 0 1 1-5-7M8 11l4 4 10-11",
  quality: "M5 21V4h14v17M9 4v17m6-17v17M3 21h18M3 4h18",
  recovery: "M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2",
  reporter: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h5",
  queue: "M3 6l9-4 9 4-9 4zM3 12l9 4 9-4M3 18l9 4 9-4",
  pulse: "M1 13h5l4-10 4 18 4-8h5",
  bug: "M6 14a6 6 0 1 0 12 0v-3a6 6 0 1 0-12 0zM6 13H2m20 0h-4M8 6 5 2m11 4 3-4M6 9 2 7m16 2 4-2M6 17l-4 3m16-3 4 3M12 13v7",
  git: "M6 8v8m12 0v-5q0-6-6-6m0 0 3 3m-3-3 3-3M9 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0M9 19a3 3 0 1 1-6 0a3 3 0 1 1 6 0M21 19a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  repo: "M5 19V5q0-2 2-2h12v18H7a2 2 0 0 1 0-4h12M9 7v5l2-2 2 2V7",
  moon: "M21 15A10 10 0 0 1 9 3a9.7 9.7 0 1 0 12 12Z",
};
export function icon(key: keyof typeof icons) {
  return html`<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="${icons[key]}"/></svg>`;
}
export function heading(key: keyof typeof icons, title: string) {
  return html`<h2>${icon(key)}${title}</h2>`;
}
