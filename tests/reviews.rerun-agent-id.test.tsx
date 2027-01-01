import { expect, test } from 'claude-code/testing'

import { RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }

// TCM-243: every run of a reviewer in a round has the same description, so a spawn that gives no agentId is found by the one no saved run has.
test('a reviewer run again for an incomplete round gets the new agent id, not an earlier run\'s, when the spawn gives none', async ($, on) => {
  // The heartbeat's timer stays pending.
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const net: Net = {}
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  seen.spawnWithoutId = true
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // No VERDICT line: asked for it in a second run, so the reviewer has two earlier runs.
  await $.turn.complete(finishTurn('agent-1', 'OPTIONAL: hooks/a.ts:3 rename this'))
  net.recordExtra = { roundVerdict: { verdict: 'incomplete', skills: ['principal'] } }
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(3)
  expect(new Set(seen.spawned.map(s => s.description)).size).toBe(1)
  // The third run's report is recorded only if the mod knows it by its own id.
  net.recordExtra = { roundVerdict: 'clean' }
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  expect(seen.recorded.flatMap(r => r.args.runs).map(r => r.agentId)).toContain('agent-3')
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
})
