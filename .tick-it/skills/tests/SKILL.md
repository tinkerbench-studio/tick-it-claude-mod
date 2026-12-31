---
name: tests
base: tests
---

Run the checks, the same two CI runs: `node --test checks/*.test.mjs` (wording of the skills) and `claude plugin test .` (the hook tests in `tests/`). There is no linter; `tsconfig.json` extends the plugin's types, so report any type error the test run shows. If `claude` is not on the PATH, run the first command only.

- Where a test belongs: a change to a hook in `tests/<area>.<topic>.test.tsx` (use `tests/helpers.tsx`); a change to the wording a skill depends on in `checks/skills.test.mjs`.
- A criterion that only asks the README, or other prose no skill or hook reads, to say something needs no test, and a missing wording check for it is OPTIONAL at most. A wording check in `checks/skills.test.mjs` stays BLOCKING for wording a skill or hook depends on.
- OPTIONAL: an unanswered Tick-it call (the outbox path) that is not covered.
