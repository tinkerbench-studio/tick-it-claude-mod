---
name: acceptance
base: acceptance
---

- A change to behaviour in `hooks/` or `skills/` is expected to change its test in `tests/` or `checks/` and the matching section of `README.md`; a changed type is expected to change `types/index.d.ts`. Those files are not a finding.
- The plugin version (`.claude-plugin/plugin.json`, `hooks/state.ts`, `tests/contract-fixtures.json`) is raised by the release job after the merge (a release on demand; a merge itself only publishes a prerelease tag), not by a pull request. A version change in a pull request is OPTIONAL at most, and a missing raise is not a finding.
