# Kept copies

| File that holds the copy | The fact | Its home | Why not a pointer or a held copy |
| --- | --- | --- | --- |
| `checkAsListed` in `hooks/reviews.ts` (the README's "CI failing" bullet describes it) | How Tick-it normalises a check's name in `waitsOnBugs` | `normaliseCheck` in tinkerbench-studio/tick-it, `apps/mcp/src/ci-failure.ts` | The mod runs without that private repository, so nothing here can call the rule or compare with it |
