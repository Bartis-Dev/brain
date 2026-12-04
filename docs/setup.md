# Set up your own brain

You need a Cloudflare account with a domain and the **Workers Paid** plan (5 USD a month; on the Free plan's 10 ms CPU per request, MCP calls from fresh Worker instances and the nightly backup get cut off), Node.js, Python 3 and, for the CLI, Go. Claude can do every step except the ones marked **you**.

## 1. Resources

```bash
cd worker && npm ci
npx wrangler d1 create brain
npx wrangler kv namespace create brain-oauth
npx wrangler r2 bucket create brain-files
npx wrangler r2 bucket create brain-backup
cp wrangler.example.jsonc wrangler.jsonc      # fill in ids, address and names; gitignored
npx wrangler d1 migrations apply brain --remote
```

Without secrets, leave the `services` line out. With secrets, deploy `secrets/` first: [secrets.md](secrets.md).

## 2. Sign-in providers

brain signs people in through any OpenID Connect provider, and through several at once. Set `OIDC_PROVIDERS` in `wrangler.jsonc` (a JSON list, in the order of the chooser) and one Worker secret per provider:

```jsonc
"OIDC_PROVIDERS": [
  { "id": "tessera", "name": "Tessera", "issuer": "https://id.example.com", "client_id": "CLIENT_ID" },
  { "id": "access", "name": "Cloudflare Access", "issuer": "https://<team>.cloudflareaccess.com/cdn-cgi/access/sso/oidc/<client id>", "client_id": "CLIENT_ID", "trust_email": true }
]
```

```bash
npx wrangler secret put OIDC_SECRET_TESSERA     # OIDC_SECRET_<ID>: the id upper-cased, "-" becomes "_"
npx wrangler secret put OIDC_SECRET_ACCESS
npx wrangler deploy
```

| Field | Meaning |
|---|---|
| `id` | `a-z`, `0-9`, `-`, up to 32 characters, unique. Names the secret and the `?p=` of the sign-in link. |
| `name` | Shown on the chooser. |
| `issuer` | Exactly the `issuer` of the provider's discovery document. `https`, or `http` on localhost. Unique. |
| `client_id` | The id of the client you created there. |
| `trust_email` | Default `false`: the provider must send `email_verified: true`. `true` **only** for a provider that leaves this claim out and whose login proves the address, like the Access mail code. |

With one provider, sign-in goes straight to it. With several, a plain page lists them: `/dashboard/login` for the dashboard, and the consent page for Claude apps (one "Connect with ..." button per provider). A provider id only ever travels in state brain stored itself (server-side for Claude apps, a cookie bound to this browser for the dashboard), never in the callback address.

Every provider needs both redirect addresses: `https://<your brain>/callback` and `https://<your brain>/dashboard/callback`. brain asks for the scopes `openid email`, uses the code flow with PKCE (S256) and `client_secret_post`.

Old setups with `OIDC_ISSUER`, `OIDC_CLIENT_ID`, secret `OIDC_CLIENT_SECRET` and `OIDC_TRUST_EMAIL` keep working as one provider with the id `default` as long as `OIDC_PROVIDERS` is unset. If `OIDC_PROVIDERS` is set, those four are ignored. A broken `OIDC_PROVIDERS` (bad JSON, duplicate id, missing field or secret) makes the sign-in pages answer with a generic error and writes the reason to the Worker log (`wrangler tail`); keys, existing tokens and the nightly run are not affected.

### Tessera

In the Tessera admin UI create a client: confidential (it gets a secret, shown once), PKCE required, redirect URIs the two addresses above. Scopes `openid email` are enough; Tessera sends `email_verified: true`, so no `trust_email`. The issuer is the address of your Tessera, for example `https://id.bartis.dev`. Put the client secret into `OIDC_SECRET_<ID>` without it passing through a chat or a file.

### Pocket ID

Create an OIDC client in the admin UI: not a public client, PKCE on, the two callback URLs. The issuer is the address of your Pocket ID. If sign-in answers "has not verified this mail address", mark the user's mail as verified there; use `trust_email` only if the provider never sends the claim.

### Cloudflare Access

Zero Trust > Access > Applications > SaaS > OIDC, name `brain login`, scopes `openid email`, the two redirect addresses. The issuer is `https://<team>.cloudflareaccess.com/cdn-cgi/access/sso/oidc/<client id>`. With the mail code as login method set `"trust_email": true`. **Who may reach the sign-in page** is the Access policy: brain itself decides who is a member, so "everyone" is safe for the content, but every stranger who signs in uses one of your Zero Trust seats (check your plan's limit). The scripts here therefore list addresses.

### Trust

Every configured provider may vouch for any invited mail: whoever controls that mail at any one of them gets in. brain is as strong as the weakest provider you list. Keep only the strongest one once you have moved. Never list a provider whose users can change their own mail address without the provider proving it (some directory services allow this): anyone there could sign in as any invited person who has not used that provider yet, the owner included.

### Moving from one provider to another

1. Add the new provider next to the old one (`OIDC_PROVIDERS`, its secret), deploy. Both show on the chooser.
2. Everybody signs in once through the new provider. The first sign-in of an invited mail pins that provider's user id for the mail; the old pin stays. Check `/dashboard/people`: each person shows the providers they have signed in with.
3. Remove the old provider from `OIDC_PROVIDERS` and deploy, **then** delete its secret (`wrangler secret delete` deploys at once; deleting first would leave the old config without its secret and stop every sign-in until the next deploy). Its pins stay in the database and are harmless; nobody can sign in through it any more. Sessions and Claude app connections made through it stay valid until they expire. If you remove a provider because it was compromised, also use "Reset sign-in" for every person (`/dashboard/people`), which ends their sessions and connections.

A pin per provider means a changed user id at one provider is refused until the owner resets the sign-in (`/dashboard/people`, "Reset sign-in" clears the pins of every provider).

### Your addresses

**You:** set your addresses. All of them are the same person, the owner. Until this is done nobody can sign in.

```bash
export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...
BRAIN_OWNER_EMAILS="you@example.com you@work.example.com" python scripts/owner-mails.py
```

## 3. Connect Claude

**You:** claude.ai > Settings > Connectors > Add custom connector, URL `https://<your brain>/mcp`, sign in with your mail. This also covers the phone. Claude Code gets it through `brain setup`.

## 4. Each of your devices

```bash
cd cli && go build -o brain . && ./brain setup https://<your brain>
```

`setup` signs in, then asks before every single change: Bitwarden token, signing key, your rules, CLAUDE.md, the SessionStart hook, the MCP entry. It keeps a dated copy of each file it changes. Put the binary somewhere permanent first, because the hook points at it.

## 5. Move your knowledge in

[migration.md](migration.md)

## Updating

```bash
npx wrangler d1 export brain --remote --output backup.sql
npx wrangler d1 migrations apply brain --remote && npx wrangler deploy
```
