# Troubleshooting

| What you see | Why | What to do |
|---|---|---|
| "... is not invited to this brain" | the mail is not a member | use the invited address; the owner checks `/dashboard/people` |
| Access says you have no permission, before brain's page | the Access policy does not list the address | owner: `scripts/owner-mails.py --invite <address>` or the Access dashboard |
| "used before with a different identity" | the provider's user id changed | owner: reset the sign-in in `/dashboard/people` |
| "has not verified this mail address" | the provider does not send `email_verified: true` | a provider that proves addresses another way: `"trust_email": true` for it in `OIDC_PROVIDERS` (old setup: `OIDC_TRUST_EMAIL` = `1`) |
| "Sign-in is not set up correctly" | `OIDC_PROVIDERS` or a provider secret is wrong | the page names the problem; fix the var or `wrangler secret put OIDC_SECRET_<ID>` and deploy |
| "could not be verified" | the id token's issuer, audience or signature does not match the provider chosen | check `issuer` and `client_id` of that provider in `OIDC_PROVIDERS` |
| Sign-in fails right after creating the Access application | its addresses answered 404 for a while when we created them by API | wait a minute and save the application again |
| "This page has expired" | the consent page works once, for 10 minutes, in one browser | start connecting again |
| "at version 4, not 3" | somebody else changed it meanwhile | read it again, merge, save |
| "this looks like it contains a secret value" | the filter found a key format | store only the name; a false alarm needs other wording |
| Too many attempts (429) | 60 per minute | wait a minute |
| `brain run`: "is already set here" | the variable exists in your shell | unset it first |
| `brain run`: "refused: a secret named ..." | the name could change how programs run | the owner renames the secret |
| "brain rules not refreshed" | see the reason in the line; your cached rules stay in force | "signature is WRONG" means somebody other than you may have changed them: look at `/dashboard/log` |
| bws works in the shell but not here | bws keeps the server per token | `bws_server` in `~/.config/brain/config.json`, EU `https://vault.bitwarden.eu` |
| Start page: "Failed: secrets canary" | Bitwarden is down or changed its protocol, or the token was revoked | `wrangler tail brain-secrets`, then `scripts/put-token.py` |
