---
name: one-home-for-a-fact
description: The mod's additions to the shared one-home-for-a-fact skill, which gives a fact one home and makes every other statement of it a pointer, a held copy or a registered kept copy. Adds where a /tick-it command, a key of .tick-it/config.json, a skill, the plugin version, a hook and the pinned ways-of-working release have their home, what holds their copies, the copies still written by hand, and the register file. Use together with ways-of-working:one-home-for-a-fact when a change adds a sentence, list or table that restates one of those facts.
---

This is the mod's overlay on the shared skill `ways-of-working:one-home-for-a-fact` (`CLAUDE.md` says the repository uses the plugin). Follow that skill first: its order for choosing a home, its three kinds of other statement (a pointer, a held copy, a kept copy) and its rule that converting a copy already there is its own change. This file adds only what is particular to this repository.

## The homes

| Fact                                                  | Its home                                                                                                                                                | What holds the copies                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A `/tick-it` command and what it does                 | The `command.run` handler in `hooks/command.ts`                                                                                                         | `npm run copies:check` holds the name of a removed or renamed command; nothing holds what each does. `tests/command.test.tsx` runs the commands and does not read the README                                                                                                                                                           |
| A key of `.tick-it/config.json`                       | The code that reads it: `design.uiPaths` in `parseConfig` of `scripts/ui-evidence-check.mjs`, `design.requiredPictures` in `scripts/required-pictures.mjs` | `checks/screenshots.test.mjs` holds the reading of `design.uiPaths`, `checks/required-pictures.test.mjs` that of `design.requiredPictures`, and `checks/plugin-version.test.mjs` that `mergeChecks` is empty. `npm run copies:check` holds the name of a removed or renamed key; what the README says of each is held by nothing                         |
| A skill and its description                           | The front matter of `skills/<name>/SKILL.md`                                                                                                            | `checks/skills.test.mjs` holds phrases of the skills and of the README that describes them, not a description. A description repeated in the README is held by nothing                                                                                                                  |
| The plugin's version                                  | `version` in `.claude-plugin/plugin.json`                                                                                                               | `checks/contract-fixtures.test.mjs` holds `MOD_VERSION` in `hooks/state.ts` and `modVersion` in `tests/contract-fixtures.json` to it; `checks/plugin-version.test.mjs` holds the patterns of `.github/workflows/release.yml` that write those copies; `.claude/skills/version-raise/SKILL.md` says who raises it |
| The five complexity questions and what 0, 1 and 2 mean | The "Rate complexity" section of `skills/draft-ticket/SKILL.md`; the `complexity` field's names are those of the Tick-it server, in the tinkerbench-studio/tick-it repository | `checks/skills.test.mjs` holds the table and that `skills/plan-epic/SKILL.md` points to it; nothing holds it to the server's descriptions |
| A hook and what it guards                             | The `on(...)` call in `hooks/*.ts`, with `hooks/hooks.json` naming the module                                                                           | The test of that hook in `tests/` (`tests/guards.test.tsx`, `tests/backstops.test.tsx`, `tests/tool-hooks.no-size-limit.test.tsx`); `checks/submit-gate.test.mjs` holds that the one gate submits the mod's prompts. What the README says a hook guards is held by nothing                  |
| The ways-of-working release this repository takes     | The `ref` in `.claude/settings.json`                                                                                                                    | `checks/one-home-for-a-fact.test.mjs` holds that it is a release tag and that `CLAUDE.md` states no release                                                                                                                                                                             |
| What to run before a ticket goes to review | The steps of `.github/workflows/ci.yml` | `checks/before-review.test.mjs` holds that the section of `CLAUDE.md` names the two commands and that the workflow runs them. The copies in `README.md` and `.tick-it/skills/tests/SKILL.md` are held by nothing |
| The tests reviewer's checks and scope (a trial, TCM-228: the row goes with it) | `.tick-it/skills/tests/SKILL.md` | `checks/tests-haiku.test.mjs` holds the text `.tick-it/skills/tests-haiku/SKILL.md` carries of it and its scope lines |
| The stop codes the mod sends and the start lines it recognises | `STOP_CODES` and the `Tick-it session` expressions of `hooks/state.ts` | `checks/contract-fixtures.test.mjs` holds the calls and `sessionLines` of `tests/contract-fixtures.json` to them, and the copy of `sessionLines` in `tests/session-lines.test.tsx` to the file |

`npm run copies:check` (`scripts/copies-check.mjs`, in CI on every pull request) fails on a line of the README or a skill that still names a `/tick-it` command, mod tool or config key the change removed or renamed. It holds names only, not what a line says of them; `scripts/copies-allow.json` lists the lines that are right as they stand. `tests/copies-check.test.tsx` is not a hold on any copy: it tests how the mod runs a repository's `copies:check` script (`hooks/copies-check.ts`).

A fact that is not in this table gets its row in the change that first needs one.

## Copies still written by hand

These were here before the rule and are converted one at a time, each in its own change:

- The README's description of each `/tick-it` command and of the stewarding steps.
- The README's description of each key of `.tick-it/config.json` the mod reads, and of the `get_mod_config` fields.
- The README's description of each skill, and the numbers it gives for a hook's limits (`hooks/limits.ts`).

A change that touches one of them brings it up to date and does not convert it.

## The register of kept copies

The register is `.claude/skills/one-home-for-a-fact/kept-copies.md`. It has the columns the shared skill names.
