// The runaway backstops' defaults, in one place (TCK-99). hooks/backstops.ts reads them; get_mod_config's optional `limits` field may override them.

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export const LIMITS = {
  /** Auto-prompts (the mod's own, not a person's) a session may submit in a rolling hour, then `prompt-rate`. */
  promptsPerHour: 10,
  /** The gap before the next auto-prompt, by how many were submitted in the hour already; the last one repeats. */
  gapsMs: [0, 30_000, 2 * MINUTE, 4 * MINUTE],
  /** The rolling window of the rate limit. */
  windowMs: HOUR,
  /** Unattended spend in US dollars (main-loop turns and review runs since the last typed prompt), then `spend-cap`. */
  spendCeilingUsd: 5,
  /** How long a merge-only session may run since the last typed prompt, then `time-limit`. */
  mergeOnlyMs: HOUR,
  /** How long a build session may run since the last typed prompt, then `time-limit`. */
  buildMs: 4 * HOUR,
}

export type Limits = typeof LIMITS
