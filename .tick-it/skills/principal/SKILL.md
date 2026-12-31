---
name: principal
base: principal
---

- BLOCKING: a break with this repository's conventions: hooks live in `hooks/` and register through `hooks/register.tsx`; state is kept in `atom`s declared in the file that reads them (see the comment in `hooks/outbox.ts`); shared constants live in `hooks/state.ts`; Tick-it's tools are called through `sendTickit` in `hooks/tickit.ts`; every move happens on Tick-it first.
- Pay attention to Tick-it calls that can fail or time out: they should wait in the outbox and be sent again, not be lost or block a move.
- The public interfaces here are the `/tick-it` commands, the hooks, the skills' wording, the types in `types/index.d.ts` and the plugin manifest: their callers, tests and `README.md` change with them.
- The plugin version (`.claude-plugin/plugin.json`, `hooks/state.ts`, `tests/contract-fixtures.json`) is raised by the release job after the merge (a release on demand; a merge itself only publishes a prerelease tag), not by a pull request. A version change in a pull request is OPTIONAL at most, and a missing raise is not a finding, whatever `release.yml` says about the version.
