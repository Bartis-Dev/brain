# Who may do what

| | Owner | Admin | Member |
|---|---|---|---|
| Read and write projects | all | all | assigned ones, read or write |
| Create projects, set git remotes, move entries | yes | yes | no |
| Entries without a project | yes | yes | not visible |
| Rules and hooks | from a device | read | not visible |
| Invite members, assign projects, grant shared secrets | yes | yes | no |
| Appoint or change admins, reset a sign-in | yes | no | no |
| Restore, revert, purge, keys | yes | no | no |
| Delete | any entry | any entry | own entries nobody else changed |

- The owner's addresses come from the deployment (`OWNER_EMAILS`). Nobody can claim a fresh brain by signing in first, and nobody can change the owner from inside.
- Rights are read on every request. Removing someone works at once, also for tokens and web sessions that are still valid.
- A foreign project, note, todo or file answers exactly like one that does not exist.
- Every row knows who created it and who changed it last; the history knows who made each change.

## Changing people in a chat

Claude can invite, change, remove, grant and revoke. Each of these tools needs two calls: the first changes nothing and returns a sentence saying what will happen plus a code. Claude shows you the sentence and asks; only after your yes it calls again with the code. The code is valid for 10 minutes, works once, and only for exactly this change by you; if the situation changed meanwhile, it is worthless.

**Do not allow these tools permanently in Claude.** The code protects against mistakes. A manipulated chat could make both calls itself, and then Claude's own permission prompt is what stops it.

The web UI does the same without codes. Every change is in its log.

## Identity

The first sign-in of an address is remembered with the provider's user id. If the same address later arrives with another id (a mail address that got a new owner), it is refused until the owner resets the sign-in.
