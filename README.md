<p align="center"><img src="web/src/assets/brain-mark.svg" width="96" alt="brain logo"></p>

<h1 align="center">brain</h1>

<p align="center">A shared memory for you and Claude: projects, decisions, todos and notes, on your own Cloudflare account.<br>No server to run, no hardware to keep alive. Connect it to Claude once and reach your projects from anywhere.</p>

---

One place, on your own Cloudflare account, for everything you and Claude need to remember: projects, decisions, todos, notes, roadmaps, work state, files and your working rules. Reachable from claude.ai, the phone and Claude Code. You connect once and then only chat.

## Why

> I built brain because my projects were scattered over chats, notes and folders, and every new Claude session started from zero. Now each project has one place with its purpose, the current state of work, the next step, todos, a roadmap and the decisions behind it. Claude reads and updates it on its own, and I see the same state in a web dashboard. It runs on Cloudflare, so it does not depend on a server or a PC of mine being up, and I can pick up any project from the browser, the phone or the desktop. *- [Bartis](https://bartis.me)*

## What you get

- **Every project at a glance.** Purpose, repositories, what is being worked on, the next step, todos per project, a roadmap in phases, notes and files. A dashboard in light and dark shows it all; Claude keeps it current.
- **Claude everywhere.** brain is a remote MCP server. Add it once as a connector in claude.ai (web, desktop, mobile) and with `claude mcp add` in Claude Code; every session can read and write the same projects. With Claude Code's Remote Control you can drive a session on your own machine from the browser or the phone, and it finds the same context there; [claude-manager](https://github.com/Bartis-Dev/claude-manager) keeps that Remote Control server running on Windows, Linux or macOS.
- **Easy to share.** Invite people by mail and give them single projects, read or write. They sign in through your sign-in provider, for example with a passkey in Tessera ID.
- **Little to maintain.** One Worker, D1, R2 and KV on Cloudflare. No server, no container, no database to patch or back up by hand.

## Works with Tessera ID

brain signs people in through any OpenID Connect provider, and several at once. It pairs well with [Tessera ID](https://github.com/Bartis-Dev/tessera-id), a small passkey-only identity provider in the spirit of Pocket ID that runs on Cloudflare Workers and D1 as well. Together you get passkey sign-in and a shared project memory without a single server of your own. Pocket ID and Cloudflare Access work too; see [docs/setup.md](docs/setup.md).

## What it costs

Measured on a real deployment (December 2026): Tessera ID stays well inside the Workers Free plan (median 0.4 ms, p99 under 7 ms of the 10 ms CPU per request). brain uses more: a warm request takes a few milliseconds, but the first request in a fresh Worker instance takes 20 to 30 ms, and the nightly backup writes the whole database at once. brain therefore **needs Workers Paid (5 USD a month)**; D1, R2 and KV usage of a personal brain stays inside their free allowances.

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
