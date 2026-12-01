# Several brains at once

| | Your own brain | A joined brain |
|---|---|---|
| What belongs in it | everything worth keeping | results for the projects you were given |
| Entry in your global CLAUDE.md | yes, only after you agreed in `brain setup` | never |
| Rules from it | apply everywhere | apply nowhere |
| Migration | offered | not offered |

## How Claude decides where something goes

1. It reads the working folder's git remotes and asks every connected brain with `project_find`.
2. Exactly one match in your own brain, or in a joined brain you pinned this repository to: that one.
3. No match, several, or a joined brain that is not pinned: Claude asks you.
4. Without a folder (claude.ai, phone) only a project you name counts. Otherwise Claude asks.

`overview` always begins with the brain's name, its owner and your role, so two connected brains stay apart.

## What enforces this

The server: you can only write to projects you were given, and every write names one. **What the server cannot know** is whether the text really belongs there. That part is an instruction to Claude, and Claude follows instructions usually, not always.

## Pins

```bash
brain pin --brain https://brain.example.com   # this repository belongs to that brain
brain pin --list
brain pin --remove
```

Pins live on the device in `~/.config/brain/config.json`. `brain run` uses them too.
