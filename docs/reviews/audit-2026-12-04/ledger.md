# Audit 2026-12-04 - ledger

Owner decisions (2026-12-04): full audit of brain (and claude-manager in its own repo), started without further questions. Shape confirmed earlier: one finder per unit (Opus for B1-B3, Sonnet for the web app), batched verification by Opus, fixes by Sonnet, at most 10 agents per workflow. Stop rule: a unit is done when a round finds no critical or important issue in it; minors fixed in one pass at the end. Push and deploy: the owner asked for it at the end of the work.

## Units
| id | tier | lines | clean rounds | status |
|---|---|---|---|---|
| B1-mcp-rights | standard (Opus) | ~0.9k + migrations | 2 | done |
| B2-signin-dashboard | standard (Opus) | ~0.8k | 1 | done |
| B3-secrets-files-backup-cli | standard (Opus) | ~2.3k | 2 | done |
| B4-web | standard (Sonnet, then Opus) | ~2.1k | 1 | done |

Left out: `worker/tests` (test code), `scripts/put-token.py`, `scripts/owner-mails.py` (one-time setup helpers).

## Runs (one line each, newest last)
- 2026-12-04 run 1 (wf_6e608e2f-d54, 6 agents, 0.90M tokens, 6 min): 0 critical, 0 important, 8 minor confirmed + 0 contested, 2 rejected (R1-03, R1-04); verify mode batched (2 Opus). Clean for critical+important: all four units.
- 2026-12-04 fix 1 (wf_99c02c8b-3b9, 3 themes, Sonnet, 0.33M tokens): 0430dba (R1-01, R1-02, R1-05, R1-06), ad2e6aa (R1-07, R1-08), 4f25579 (R1-09, R1-10, docs/security.md); lead hardened the scrub marker in 6248005 (old numeric markers sorted after dates as text). Checks pass.
- 2026-12-04 run 2, regression check of fix 1 (wf_73e399ae-a3f, 4 agents, 0.48M tokens, 2 min): 0 critical, 1 important (R2-03, regression from the R1-10 fix), 3 minor confirmed (R2-01, R2-02, R2-04). Fixed by the lead in 53d4c76 with a new test for R2-01; full suite and restore test pass.
- 2026-12-04 run 3 on B4 and all worker fixes (wf_8bf323d1-da2, 3 agents, Opus, 0.39M tokens, 3 min): 0 critical, 0 important, 2 minor confirmed (R3-01, R3-02, both from the R2-04 fix). Worker fixes reported clean. Fixed by the lead (reload after all changes settle plus a 5 s window, failed reload keeps the shown data, edit input capped at 2000); browser smoke test on the local stack: default project, check-off count, offline keeps the page, no console errors.
- Result: all four units met the stop rule (no critical or important in their last round); all confirmed minors fixed.

## Rulings and deferred findings
- R1-03 rejected: secret_index_list for admins is intended (names only, rights.md does not reserve them for the owner).
- R1-04 rejected: todo text has no version check by design; history keeps the overwritten text.
