## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on llopezin/que-comemos, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Before pushing

Run `pnpm check` (format check, lint, typecheck, tests) before every push. There are no pre-commit hooks, and CI is the gate. Merge a PR only when `gh pr checks` shows `static`, `test` and `build` all green. This is a convention: the private repo's plan has no branch protection.
