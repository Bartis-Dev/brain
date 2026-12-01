/** Escapes everything that is not already Html, so a page cannot forget to. */
export class Html { constructor(readonly s: string) {} }
type Part = string | number | null | undefined | false | Html | Part[];

const esc = (s: string) => s.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
const str = (p: Part): string =>
  p instanceof Html ? p.s : Array.isArray(p) ? p.map(str).join("") : p === null || p === undefined || p === false ? "" : esc(String(p));
export const html = (t: TemplateStringsArray, ...parts: Part[]) => new Html(t.reduce((a, s, i) => a + str(parts[i - 1]) + s));

const CSS = `:root{--bg:#fbfbfa;--card:#fff;--ink:#1c1d1f;--muted:#686b70;--line:#e4e4e1;--accent:#1f5fbf;--bad:#b3261e;--r:10px}
@media(prefers-color-scheme:dark){:root{--bg:#141516;--card:#1c1d1f;--ink:#ececea;--muted:#9a9da3;--line:#303236;--accent:#7fb0ff;--bad:#ff8a80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
header,main{max-width:60rem;margin:0 auto;padding:0 1.25rem}header{display:flex;flex-wrap:wrap;gap:.25rem 1.25rem;align-items:baseline;padding-top:1.25rem;padding-bottom:1rem;border-bottom:1px solid var(--line)}
header b{margin-right:auto}main{padding-top:1.75rem;padding-bottom:4rem}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem;text-wrap:balance}h2{font-size:1.05rem;margin:2.25rem 0 .6rem}.muted{color:var(--muted)}
section,.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:1rem 1.15rem;margin:0 0 .9rem}section h2:first-child{margin-top:0}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:var(--r)}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.55rem .9rem;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:0}th{font-weight:500;color:var(--muted);font-size:.85rem}pre,code{font:13.5px/1.5 ui-monospace,Consolas,monospace}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
label{display:block;margin:.6rem 0 .2rem;font-size:.9rem;color:var(--muted)}input:not([type=hidden]):not([type=checkbox]),select{width:100%;max-width:26rem;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:.5rem .65rem}
input:not([type=hidden]),label>select{display:block;margin-top:.2rem}header button,.row button{margin:0}section>p:first-child{margin-top:0}section>p:last-child,section>form:last-child{margin-bottom:0}
.row{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center}.row>select{width:auto;margin:0}
button{font:inherit;font-weight:500;border:1px solid var(--accent);background:var(--accent);color:var(--bg);border-radius:8px;padding:.42rem .95rem;cursor:pointer;margin-top:.8rem}
button:hover{filter:brightness(1.08)}button:active{transform:translateY(1px)}.quiet{background:transparent;color:var(--ink);border-color:var(--line)}.bad{background:transparent;color:var(--bad);border-color:var(--bad)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}td form{display:inline}td button{margin:0;padding:.2rem .6rem;font-size:.85rem}
.card.note,section.note{border-color:var(--accent)}.card.err{border-color:var(--bad)}dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem;margin:0 0 1rem}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}`;

let cssHash: Promise<string> | null = null;
const hash = () => (cssHash ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(CSS)).then((d) => btoa(String.fromCharCode(...new Uint8Array(d)))));

export async function page(title: string, body: Html, o: { status?: number; headers?: Headers; nav?: Html; formTargets?: boolean } = {}): Promise<Response> {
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
<body>${o.nav ?? ""}<main>${body}</main></body></html>`;
  return new Response(doc.s, { status: o.status ?? 200, headers: h });
}
