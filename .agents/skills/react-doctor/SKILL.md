---
name: react-doctor
description: Check React changes for security, performance, accessibility and correctness problems. Use before committing React code, or when asked to improve React code quality.
---

# React Doctor

Use the version installed in this repository. CI and the commit hook use the same one, offline. Do not run
`npx react-doctor@latest`: it is a different version with different rules and options, and it can contact an online
score service.

- **Staged changes:** `npm run quality:react-doctor:commit`
- **Whole app, as in CI:** `npm run quality:react-doctor:ci`

Fix errors before committing. Report warnings you leave in place.
