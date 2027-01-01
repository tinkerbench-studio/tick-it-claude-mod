---
name: security
base: security
labels: security
changes: input, secrets, agents, access-control, dependencies, infrastructure
---

- What this repository takes in and reaches: `/tick-it` command arguments, ticket ids, branch names and file paths (in a shell command or a path); Tick-it's answers, review output, and the text of tickets, pull requests and review runs; files; the shell (`git`, `gh`); other services.
- BLOCKING: a secret, key or token in a note or file sent to Tick-it (`/tick-it attach` sends a file: check what it can reach).
- BLOCKING: the refusal of the model's own `record_runs` and `report_review_agents` calls is missing or can be got round.
