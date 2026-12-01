# Rules on every device

Your global Claude rules live in brain, and every device of yours has a local copy in `~/.claude/brain/rules.md` that your CLAUDE.md imports.

- `brain rules push <file>` signs the file on your device and uploads it. The signing key lies in Bitwarden, project `infra`; brain cannot read it and therefore cannot create a signature.
- A SessionStart hook runs `brain rules pull --hook`. It checks the signature and the version. Genuine and not older: the file is replaced, the previous one is kept as `rules.prev.md`, and the session is told to re-read it.
- **Anything else leaves the file untouched** and prints a warning: wrong signature, older version, empty or broken answer, brain or Bitwarden not reachable. The session always starts.
- Rules cannot be written through the MCP connection, so not from claude.ai either. Admins can read them, members cannot see them.
- claude.ai reads the rules with `rules_get`. It cannot check signatures, and it holds no credentials of yours.

Change your rules: edit a copy, `brain rules push <file>`. Other devices have them at their next session.

Hook scripts can be stored as text with `brain hooks push <name> <file>`. They are never installed by themselves.

The check needs the Bitwarden CLI `bws` on the device. A device without it keeps the rules it has.
