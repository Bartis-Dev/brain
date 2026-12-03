# Join somebody else's brain

You need the address and an invitation to your mail. There is nothing to install for the knowledge.

1. claude.ai: Settings > Connectors > Add custom connector, URL `https://<their brain>/mcp`. Give it a name you will recognise, then sign in with the invited address.
   Claude Code: `claude mcp add --transport http --scope user <name> https://<their brain>/mcp`, then `/mcp` to sign in.
2. Done. Ask Claude "what is in this brain?".

You see only the projects assigned to you. Everything you write needs one of those projects. A joined brain brings no rules, hooks or settings to your device, and your CLAUDE.md is not touched.

## Working in a repository of theirs

```bash
brain login https://<their brain>
brain pin --brain https://<their brain>     # inside the repository
```

The pin says that **you** agree that this repository belongs to that brain. Without it Claude asks before writing, because a brain could claim any repository.

## Secrets

If the owner granted you shared secrets: `brain run --project <slug> -- <command>` starts the command with the values as environment variables. See [secrets.md](secrets.md).

## Deleting and leaving

In the web UI (`https://<their brain>/dashboard`) you can delete entries that nobody else has changed. The owner can restore them for 30 days. To leave, remove the connector, run `brain logout https://<their brain>`, and ask the owner to remove you.
