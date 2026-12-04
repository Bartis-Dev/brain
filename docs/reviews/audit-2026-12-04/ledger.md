# Audit 2026-12-04 - ledger

Owner decisions (2026-12-04): full audit of brain (and claude-manager in its own repo), started without further questions. Shape confirmed earlier: one finder per unit (Opus for B1-B3, Sonnet for the web app), batched verification by Opus, fixes by Sonnet, at most 10 agents per workflow. Stop rule: a unit is done when a round finds no critical or important issue in it; minors fixed in one pass at the end. Push and deploy: the owner asked for it at the end of the work.

## Units
| id | tier | lines | clean rounds | status |
|---|---|---|---|---|
| B1-mcp-rights | standard (Opus) | ~0.9k + migrations | 0 | open |
| B2-signin-dashboard | standard (Opus) | ~0.8k | 0 | open |
| B3-secrets-files-backup-cli | standard (Opus) | ~2.3k | 0 | open |
| B4-web | standard (Sonnet) | ~2.1k | 0 | open |

Left out: `worker/tests` (test code), `scripts/put-token.py`, `scripts/owner-mails.py` (one-time setup helpers).

## Runs (one line each, newest last)

## Rulings and deferred findings
