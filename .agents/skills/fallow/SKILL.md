---
name: fallow
description: Find unused code, duplication, circular dependencies and complexity in this JavaScript and TypeScript codebase. Use when asked to check code health, clean up code, or run or configure Fallow.
---

# Fallow

Read `node_modules/fallow/skills/fallow/SKILL.md` and follow it. It ships with the installed Fallow, so it always
matches the version this repository uses. If it is missing, run `npm ci` first. Don't copy it here.

Repository commands:

- **Staged changes, as in the commit hook:** `npm run quality:fallow:commit`
- **Release baselines, as in CI:** `npm run quality:fallow:release`

Use `npx --no-install fallow` for anything else, and never a globally installed or `@latest` version.
`.fallowrc.json` treats routes and scripts as entry points and counts tests as callers, so check for real callers
before calling code used.
