# Secrets

Optional. Bitwarden Secrets Manager stays the only place that holds values. brain holds names, who may use them, and who did.

## Projects in Bitwarden

| Project | Who reads it |
|---|---|
| `infra` | only your own devices |
| `apps` | only your own devices |
| `shared` | your devices, and the Worker `brain-secrets` |

Nothing in the cloud can read `infra` or `apps`. Put a secret into `shared` only if somebody else should be able to use it.

## Set up

```bash
cd secrets && cp wrangler.example.jsonc wrangler.jsonc     # ids; US accounts change the two addresses
npx --prefix ../worker wrangler d1 create brain-secrets
../worker/node_modules/.bin/wrangler d1 migrations apply brain-secrets --remote
../worker/node_modules/.bin/wrangler deploy
```

Then add the `services` line to `worker/wrangler.jsonc` and deploy the brain Worker.

**You**, in the Bitwarden web vault: create a machine account `brain`, give it **read** access to `shared` and nothing else, create an access token. Enter it yourself:

```bash
python scripts/put-token.py
```

The script refuses a token that can see any other project. The Worker has no address of its own; only the brain Worker can call it.

## Use

Ask Claude, or look at `/dashboard/secrets`:

1. "Link the shared secret db-password to project shop."
2. "Give Dana the secrets of project shop." This grants what is linked at that moment. A secret linked later is not shared by itself.
3. Dana: `brain login https://<your brain>`, then `brain run --project shop -- npm start`.

`db-password` becomes `DB_PASSWORD`. From a brain you do not own, every new name must be accepted once with `brain allow`, after you looked at it. The CLI refuses names that change how programs run (`PATH`, `NODE_OPTIONS`, `GIT_*`, proxies and many more) and never replaces a variable that is already set. Values are not written to disk and there is no command that prints them.

## Taking a secret away

Revoking stops the next fetch. **It does not make anybody forget a value.** The answer lists every name the person has ever fetched: rotate those. Removing a person, or taking a project from them, revokes as well.

## When Bitwarden does not answer

You get an error; nothing is cached anywhere. Bitwarden offers no supported way to read from a Worker, so `brain-secrets` implements the protocol of Bitwarden's own clients and that may change. The nightly run reads one secret as a canary and the start page of the web UI shows a failure. Fallback if it ever breaks for good: use `bws` with a machine account per person.
