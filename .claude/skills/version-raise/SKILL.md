---
name: version-raise
description: How the plugin version is raised, by a release on demand and never on a pull request or a merge
---

A pull request never changes the plugin version. Leave `version` in `.claude-plugin/plugin.json`, `MOD_VERSION` in `hooks/state.ts` and the `modVersion` of the `get_mod_config` call in `tests/contract-fixtures.json` as they are, whatever the change: the `Plugin version` check (the shared `version-check` action) fails a pull request that changes any of the three, and passes one that changes `hooks/`, `skills/`, `types/` or `plugin.json` with the version as it is.

After a merge to main that changed one of those paths, the release job (`.github/workflows/release.yml`) runs the shared `version-raise` action in prerelease mode, which writes the three copies as `<next patch of the last full release>-pre.<n>` (`0.50.44-pre.2`), commits that on top of the merge (not to main), tags the commit `v<version>-pre.<n>`, pushes the tag only and creates a prerelease on GitHub. main keeps the last full release's version.

A release is cut on demand, with a part (patch, minor or major), by dispatching the Release workflow (the `dispatch` job) from Tick-it or by hand: it raises main's three copies from the last full release, commits that and tags that commit `v<version>`. Run `node --test checks/*.test.mjs` before changing the copies.
