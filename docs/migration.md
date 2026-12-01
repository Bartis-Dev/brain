# Move your existing knowledge in

In Claude Code, run the prompt `migrate` of your brain (type `/` and look for `migrate`). Only the owner has it.

1. Claude collects your global rules, memory, project CLAUDE.md files, docs and loose Markdown, read-only.
2. It shows a table: file, where it would go, or why it stays. Documentation inside a git repository stays there; brain gets a note that links it.
3. Files that look like they contain a secret are flagged and not transferred.
4. **You say yes** to what should go. Nothing is transferred before.
5. Notes are keyed by path, so a second run changes nothing.
6. Claude reads five notes back and compares. Nothing local is deleted.

Your global rules go a different way, because they are signed: `brain rules push ~/.claude/CLAUDE.md`, or answer yes in `brain setup`.

Not for brain: session transcripts, build output, code (that belongs into git), and anything with secrets. Encrypted archives belong into their own bucket, for example with rclone crypt; brain has no access to it.
