# Playbook Skill

## Overview
The `playbook` skill turns what a session just worked out into a playbook someone can follow later. It checks for an existing one first, drafts what's missing, settles open questions with you, and publishes only if you ask.

## Features
- **Looks before it writes:** searches the project, a personal folder, installed skills and any folders you list.
- **No guesses:** anything the session didn't show is written as `[CONFIRM: …]`, and publishing stops while one is left.
- **Private details stop a publish:** the scan catches common forms of email addresses, home folders (POSIX and Windows), IP addresses, vendor tokens and private-key blocks, plus your own patterns and shell samples that don't say where they run. It catches patterns, not judgment, and an author can hide anything it misses — reread the draft before publishing.
- **Destinations you configure:** a GitHub gist, a Notion page, a blog's content folder, or paste-it-yourself steps for editors such as Substack's.
- **Safe to run again:** it updates the same published copy, and stops if someone edited that copy.

## Usage
Say `/playbook`, "write up how we did this", or "is there a playbook for this?". Settings go in `~/.config/playbook/config.yml`; [SKILL.md](../.claude/skills/playbook/SKILL.md) lists every key.

## Installation
Claude Code skill (`.claude/skills/playbook/`), mountable. It needs Node 20 or later. `gh` is needed for gists, and the `check-mermaid-artifact` skill for diagrams in Notion.

```bash
mise run install:claude-global playbook
```

That symlinks it, the same as:

```bash
ln -s "$PWD/.claude/skills/playbook" ~/.claude/skills/playbook
```
