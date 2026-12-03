# brain

One place, on your own Cloudflare account, for everything you and Claude need to remember: projects, decisions, todos, notes, roadmaps, work state, files and your working rules. Reachable from claude.ai, the phone and Claude Code. You connect once and then only chat.

- **Yours.** One deployment is one brain. No SaaS, no shared server.
- **Share single projects.** Invite people by mail; they see only the projects you assign, read or write.
- **Join others.** Own a brain and be a member of several more at the same time. Nothing crosses over by itself.
- **Secrets stay in Bitwarden.** brain decides who may use which shared secret. Values never appear in a chat; they reach a program only through `brain run`. Optional.
- **Signed rules.** Your global Claude rules live here, signed on your device. A changed or older copy is refused.
- **Nothing is lost.** Every change keeps its history and author, nightly backups, a tested restore.

## How it fits together

```
claude.ai / phone ──┐  OAuth, scope brain
Claude Code ────────┼──> Worker "brain" ── D1 (knowledge, people, rights)
web UI ─────────────┘        │          ├─ R2 (files)   ├─ R2 (backups)
brain CLI ─ scope secrets ───┘          └─ KV (sign-ins)
                             └ service binding ─> Worker "brain-secrets" ─> Bitwarden, one project, read only
your devices ── bws with your own token ─> Bitwarden, all projects
```

## Documentation

| For | Read |
|---|---|
| Setting up your own brain | [docs/setup.md](docs/setup.md) |
| Joining somebody else's brain | [docs/joining.md](docs/joining.md) |
| Who may do what | [docs/rights.md](docs/rights.md) |
| Owning one and joining several | [docs/several-brains.md](docs/several-brains.md) |
| Shared secrets and `brain run` | [docs/secrets.md](docs/secrets.md) |
| Rules on every device | [docs/rules.md](docs/rules.md) |
| Moving your existing notes in | [docs/migration.md](docs/migration.md) |
| Backup and restore | [docs/backup.md](docs/backup.md) |
| What is protected and what is not | [docs/security.md](docs/security.md) |
| Working on the code | [docs/development.md](docs/development.md) |
| When something does not work | [docs/troubleshooting.md](docs/troubleshooting.md) |

## Layout

| Path | What |
|---|---|
| `worker/` | MCP endpoint, OAuth server, web dashboard (`/dashboard`), CLI API, nightly backup |
| `secrets/` | the private Worker that reads Bitwarden (optional) |
| `cli/` | the `brain` command, Go, one binary |
| `scripts/` | owner steps and restore |

Status: private, not yet released. No licence has been chosen.
