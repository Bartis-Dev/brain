# Set up your own brain

You need a Cloudflare account with a domain, Node.js, Python 3 and, for the CLI, Go. Claude can do every step except the ones marked **you**.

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

## 2. Sign-in provider

Any OpenID Connect provider works (`OIDC_ISSUER`, `OIDC_CLIENT_ID`, secret `OIDC_CLIENT_SECRET`). Both redirect addresses are needed: `https://<your brain>/callback` and `https://<your brain>/dashboard/callback`.

Default: Cloudflare Access with a mail code. Zero Trust > Access > Applications > SaaS > OIDC, name `brain login`, scopes `openid email`, the two redirect addresses. The issuer is `https://<team>.cloudflareaccess.com/cdn-cgi/access/sso/oidc/<client id>`.

- With `OIDC_TRUST_EMAIL` = `0` the provider must send `email_verified: true`. Set it to `1` **only** for a provider that leaves this claim out and whose login method proves the address, like the Access mail code.
- **Who may reach the sign-in page:** the Access policy. brain itself decides who is a member, so "everyone" is safe for the content, but every stranger who signs in uses one of your Zero Trust seats (check your plan's limit). The scripts here therefore list addresses.

```bash
npx wrangler secret put OIDC_CLIENT_SECRET
npx wrangler deploy
```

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
