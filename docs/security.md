# Security model

## If something breaks

| Broken | What is exposed |
|---|---|
| brain Worker | all knowledge, readable and changeable, and everything in the Bitwarden project `shared`. Not `infra` and `apps`. Not your devices' rules, because it cannot sign. |
| brain-secrets Worker | everything in `shared` |
| D1 dump leaks | knowledge, mail addresses, names of secrets |
| A member's token is stolen | that member's projects until they are removed; with a CLI token, also their granted secrets |
| A manipulated chat | wrong notes in projects the user may write to (the history shows and reverts them). It cannot write rules or read values through MCP. If it makes both calls itself **and** the tools were allowed permanently in Claude, it can invite someone or grant a shared secret. |

## How it is built

- OAuth 2.1 with PKCE through `@cloudflare/workers-oauth-provider`; client metadata documents and dynamic registration. The consent page shows where the answer goes.
- Tokens carry no rights. Each request reads the person and their projects from D1.
- Scope `secrets` exists only for the CLI's own client, whose answer can only go to a program on the same device.
- Keys are for the owner's scripts, stored as SHA-256, one purpose each: `knowledge`, `rules-read` or `export`.
- The dashboard is a React app served by the Worker. Its CSP is `default-src 'none'` with `script-src 'self'` (no inline scripts, no external hosts), writes are JSON only and need the Origin of this site and `Content-Type: application/json`, and the session is a `__Host-` cookie.
- The sign-in and consent pages are rendered by the server without any script: CSP `default-src 'none'` with a hashed stylesheet, everything escaped by the template, `__Host-` cookies, Origin check on every form.
- Every read and write has the project in its WHERE clause. Parametrised SQL only.
- Rate limits on sign-in, registration, tokens, wrong keys, files, people, secrets and the web UI.
- On the Workers free plan somebody with several addresses can use up the daily KV writes by starting sign-ins; new sign-ins then fail until the next day. Workers Paid removes that limit.
- A filter rejects texts that look like known key formats. It is a net against accidents, not a boundary.

## Limits, stated plainly

- `brain run -- printenv` prints what you were granted. On a device with a signed-in CLI, a manipulated Claude Code could do that. Grant narrowly and rotate.
- Text from brain is data by instruction only. A planted note can still mislead Claude. The risk is the same as with any file or web page, and brain does not remove it.
- The server sees which project a write names, not whether the content belongs there.
- The confirmation in the chat protects against mistakes, not reliably against a manipulated session.
- A pasted password in an unknown format is stored like any text. Purge it, and rotate it.
- Session files and the Bitwarden token on a device are readable for programs running as you.
