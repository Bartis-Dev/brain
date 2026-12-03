# Several sign-in providers at once

Date: 2026-12-03. Status: approved by the owner (several providers at the same time; deploy together with the dashboard).

## Goal

brain signs people in through any number of OpenID Connect providers at the same time, for example Tessera
(`https://id.bartis.dev`, own passkey IdP), Pocket ID and Cloudflare Access. Purpose: move from Cloudflare Access to
Tessera without locking anyone out, keep a fallback, and stay usable for other people's setups. After the move only
Tessera stays configured.

## What exists today

`worker/src/oidc.ts` already speaks plain OIDC (discovery, code flow, PKCE S256, nonce, `client_secret_post`, id token
verified against the JWKS, `email_verified` required unless `OIDC_TRUST_EMAIL=1`). Config is one provider
(`OIDC_ISSUER`, `OIDC_CLIENT_ID`, secret `OIDC_CLIENT_SECRET`). `sign_ins` pins one `(iss, sub)` per mail at the first
sign-in, so switching the issuer locks everybody out ("used before with a different identity"), the owner included.
Two flows use it: the dashboard (`/dashboard/login` -> `/dashboard/callback`) and the MCP OAuth authorize flow for Claude
apps (`/authorize` -> `/callback`, in `oauth.ts`).

Tessera facts (checked in `projects/tessera/src`): scopes `openid profile email groups`, sends `email` with
`email_verified: true`, PKCE S256 mandatory, confidential clients only, `client_secret_basic` and `client_secret_post`.
brain's current client code works with it unchanged.

## Decisions

| Topic | Decision |
|---|---|
| Config | var `OIDC_PROVIDERS`: JSON array of `{ "id", "name", "issuer", "client_id", "trust_email"? }`. `id` matches `^[a-z0-9-]{1,32}$`, unique. Secret per provider: `OIDC_SECRET_<ID>` (id upper-cased, `-` -> `_`). Order = order on the chooser. |
| Old config | If `OIDC_PROVIDERS` is missing, the old vars form one provider with id `default` (secret `OIDC_CLIENT_SECRET`). Existing deployments and `cli/setup.go` keep working. Invalid `OIDC_PROVIDERS` (bad JSON, duplicate id, missing field, missing secret): sign-in pages answer a clear error, nothing else breaks (MCP with valid tokens, keys, cron keep working). |
| Chooser | With one provider, sign-in goes straight to it (as today). With more, a small server-rendered page (existing `html.ts` style, no script) lists one button per provider for both flows. Dashboard: `/dashboard/login` shows it, `/dashboard/login?p=<id>` starts that provider. MCP authorize: the same choice before redirecting upstream; the chosen id travels in the upstream state (`Upstream` gets `provider`). An unknown id answers 400. |
| Callback | One callback per flow for all providers (`/dashboard/callback`, `/callback`); the provider comes from state brain stored itself (server-side KV for Claude apps, a browser-bound `__Host-` cookie for the dashboard), never from the callback query. |
| Binding | `sign_ins` becomes one row per `(mail, iss)` (new migration, existing rows kept). First sign-in of an invited mail through a provider binds that provider's `sub`; later sign-ins through the same provider must match it. A different provider gets its own row. Reset sign-in (`people.ts`) removes all rows of the mail, as today. |
| Trust | Each configured provider may vouch for any invited mail. That makes brain as strong as the weakest configured provider; the docs say so and recommend keeping only the strongest one after a move. |
| Discovery | Cached per issuer (as today, 1 h). The id token's `iss` must equal the configured issuer of the chosen provider. |
| Audit | A sign-in records which provider was used (`sign_ins.at` per row is enough; add `last_at` if needed). The People page shows the bound providers per person (names only, never `sub`). |

## Docs

`docs/setup.md` section "Sign-in provider": the config format, one recipe each for Tessera (create a confidential
client, PKCE on, redirect URIs `/callback` and `/dashboard/callback`, scopes `openid email`), Pocket ID and Cloudflare
Access (trust_email), the trust warning, and "moving from one provider to another" (add the new one, sign in once with
each person or let them sign in, remove the old one). `wrangler.example.jsonc` shows `OIDC_PROVIDERS` with Tessera.
`docs/development.md` and `README.md` where they mention the OIDC vars.

## Tests

The fake provider (`worker/tests/fake_upstream.mjs`) runs twice on two ports (two issuers, two keys). Cases: one
provider skips the chooser; two providers show the chooser in both flows; unknown provider id 400; first sign-in through
each provider binds; same provider with a different `sub` is refused; a provider removed from the config can no longer
sign anyone in (its rows stay, harmless); reset sign-in clears all rows; old single-provider vars still work; invalid `OIDC_PROVIDERS` gives the clear error page; MCP OAuth flow with
two providers ends in a working token; an id token from provider B presented in a flow started for provider A is
refused (issuer/audience mismatch).

## Out of scope

Mapping groups to brain roles, linking identities across providers by anything but the invited mail, removing the
Cloudflare Access setup (that is a deploy step).
