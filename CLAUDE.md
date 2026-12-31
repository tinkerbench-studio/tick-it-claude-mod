# Working in the tick-it mod

This repository uses the `ways-of-working` plugin: tinkerbench-studio's shared practices, kept in tinkerbench-studio/ways-of-working so a rule is changed once. A shared skill is changed in that repository, not here; what is particular to this repository stays here and adds to the shared skill. The release this repository takes is the `ref` of the `tinkerbench-ways-of-working` marketplace in `.claude/settings.json`, and this file does not restate it.

Where a fact has its home, and which copies of it are held, is in `.claude/skills/one-home-for-a-fact/SKILL.md` (this repository's overlay on `ways-of-working:one-home-for-a-fact`).

## Before a ticket goes to review

Do these on the branch and fix what they find, then move the ticket to In review:

1. Run `claude plugin test .` (the hook tests in `tests/`) and `node --test checks/*.test.mjs` (the checks in `checks/`), the two CI runs.
2. For each command, tool, config key or behaviour the change alters, search `README.md` and `skills/` for its name and its old wording, and bring every copy into the same change.
3. Delete each new condition or registration once and see a test fail, then put it back. If no test fails, write one.

## Getting ways-of-working in a cloud session

A cloud session does not install the plugin from `.claude/settings.json`: it has it only when the environment's setup script runs `claude plugin marketplace add tinkerbench-studio/ways-of-working#<release>` and `claude plugin install ways-of-working@tinkerbench-ways-of-working`, `<release>` being the `ref` above (that repository's README, "In a cloud session"). Changing the setup script is a person's step.

If the `ways-of-working:<skill>` skills are missing, do not skip them: add tinkerbench-studio/ways-of-working to the session (`add_repo`, read access), check out that `ref`, and read `skills/<skill>/SKILL.md` from the clone for each skill the work needs. If it cannot be added, say which skills were not followed.
