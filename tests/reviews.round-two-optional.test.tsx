import { expect, test } from 'claude-code/testing'

import { reviewPrompt } from '../hooks/register'
import { RUN, SKILLS, engine, finishTurn, start } from './helpers'

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const ticket = { id: 'TCK-1', title: 't', epic: 'e', size: 'XS', acceptance: [] } as never
const skill = { name: 'principal', body: 'Rules.' } as never
const ASKS_OPTIONAL = 'starting "BLOCKING:" or "OPTIONAL:"'

test('the round 1 prompt still offers OPTIONAL lines', () => {
  const p = reviewPrompt(ticket, skill, 1)
  expect(p).toContain(ASKS_OPTIONAL)
  expect(p).toContain('When you list only "OPTIONAL:" findings, or none, end with "VERDICT: clean".')
})

for (const round of [2, 3]) {
  test(`the round ${round} prompt asks for BLOCKING findings only and has no OPTIONAL instruction`, () => {
    const p = reviewPrompt(ticket, skill, round)
    expect(p).toContain('Report BLOCKING findings only')
    expect(p).toContain('Do not write OPTIONAL lines.')
    expect(p).toContain('End with "VERDICT: clean" when none is blocking.')
    expect(p).not.toContain(ASKS_OPTIONAL)
    expect(p).not.toContain('When you list only "OPTIONAL:" findings')
  })
}

const toRoundTwo = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> }; turn: { complete: (e: never) => Promise<unknown> } }, on: never, first: string) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' } as never)
  await $.turn.complete(finishTurn('agent-1', first) as never)
  await $.turn.complete(finishTurn(undefined, 'Fixed.') as never)
  return seen
}

test('an OPTIONAL line in a round 2 answer is not stored, and the BLOCKING line and verdict are read', async ($, on) => {
  const seen = await toRoundTwo($ as never, on as never, 'BLOCKING: hooks/a.ts:1 wrong\nVERDICT: changes')
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: hooks/a.ts:2 still wrong\nOPTIONAL: hooks/b.ts:3 rename this\nVERDICT: changes'))
  const run = seen.recorded.flatMap(r => r.args.runs).filter(r => r.round === 2).at(-1) as { blocking: number; optional: number; findings: { severity: string; text: string }[] }
  expect(run.blocking).toBe(1)
  expect(run.optional).toBe(0)
  expect(run.findings.map(i => i.severity)).toEqual(['blocking'])
  expect(JSON.stringify(seen.submitted)).not.toContain('rename this')
})

test('a round 2 answer with no findings and VERDICT: clean is a clean review', async ($, on) => {
  const seen = await toRoundTwo($ as never, on as never, 'BLOCKING: hooks/a.ts:1 wrong\nVERDICT: changes')
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
})

test('a clean corrected answer in round 2 keeps the earlier FINDING verdict and stores no OPTIONAL line', async ($, on) => {
  const seen = await toRoundTwo($ as never, on as never, 'BLOCKING: hooks/a.ts:1 wrong\nVERDICT: changes')
  await $.turn.complete(finishTurn('agent-2', 'FINDING: 1 fixed the check is there\nOPTIONAL: hooks/b.ts:3 rename this\nVERDICT: changes'))
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  const run = seen.recorded.flatMap(r => r.args.runs).filter(r => r.round === 2).at(-1) as { agentId: string; optional: number; verdicts: { verdict: string }[] }
  expect(run).toMatchObject({ agentId: 'agent-3', optional: 0, verdicts: [{ verdict: 'fixed' }] })
})

test('a round 2 answer with only an OPTIONAL line and VERDICT: changes is still asked again with the correction', async ($, on) => {
  const seen = await toRoundTwo($ as never, on as never, 'BLOCKING: hooks/a.ts:1 wrong\nVERDICT: changes')
  await $.turn.complete(finishTurn('agent-2', 'OPTIONAL: hooks/b.ts:3 rename this\nVERDICT: changes'))
  expect(seen.spawned.at(-1)?.prompt).toContain('listed only OPTIONAL findings and no BLOCKING line')
})
