import { LOGO_SVG } from "./logo";

/** Escapes everything that is not already Html, so a page cannot forget to. */
export class Html { constructor(readonly s: string) {} }
type Part = string | number | null | undefined | false | Html | Part[];

const esc = (s: string) => s.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
const str = (p: Part): string =>
  p instanceof Html ? p.s : Array.isArray(p) ? p.map(str).join("") : p === null || p === undefined || p === false ? "" : esc(String(p));
export const html = (t: TemplateStringsArray, ...parts: Part[]) => new Html(t.reduce((a, s, i) => a + str(parts[i - 1]) + s));

const CSS = `:root{--bg:#faf9f5;--ink:#16140f;--muted:#78726a;--line:#e8e4da;--accent:#a66d10}
@media(prefers-color-scheme:dark){:root{--bg:#0c0b09;--ink:#ecebe5;--muted:#8f897d;--line:#27251f;--accent:#d6a347}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Hanken Grotesk",system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:60rem;margin:0 auto;padding:1.75rem 1.25rem 4rem}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:600;font-size:1.05rem;margin:0 0 1.75rem}.brand svg{width:28px;height:28px}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem;text-wrap:balance}.muted{color:var(--muted)}code{font:13.5px/1.5 ui-monospace,Consolas,monospace}
button{font:inherit;font-weight:500;border:1px solid var(--accent);background:var(--accent);color:var(--bg);border-radius:8px;padding:.42rem .95rem;cursor:pointer;margin-top:.8rem}
button:hover{filter:brightness(1.08)}button:active{transform:translateY(1px)}.quiet{background:transparent;color:var(--ink);border-color:var(--line)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem;margin:0 0 1rem}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}`;

let cssHash: Promise<string> | null = null;
const hash = () => (cssHash ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(CSS)).then((d) => btoa(String.fromCharCode(...new Uint8Array(d)))));

export async function page(title: string, body: Html, o: { status?: number; headers?: Headers; formTargets?: boolean } = {}): Promise<Response> {
  const h = new Headers(o.headers);
  h.set("Content-Type", "text/html; charset=utf-8");
  // The consent form answers with a redirect to the client, which form-action 'self' would block in some browsers.
  h.set("Content-Security-Policy", `default-src 'none'; style-src 'sha256-${await hash()}'; base-uri 'none'; frame-ancestors 'none'${o.formTargets ? "" : "; form-action 'self'"}`);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "same-origin");
  h.set("Strict-Transport-Security", "max-age=31536000");
  h.set("Cache-Control", "no-store");
  const doc = html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>${new Html(`<style>${CSS}</style>`)}</head>
<body><main><div class="brand">${new Html(LOGO_SVG)}brain</div>${body}</main></body></html>`;
  return new Response(doc.s, { status: o.status ?? 200, headers: h });
}
