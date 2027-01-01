import { expect, test } from 'claude-code/testing'

import { buildRulesLines, parseSkill, withBase } from '../hooks/register'
import { RUN, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

const OWN = '.tick-it/skills/security/SKILL.md'
const skill = (front: string) => ({ [OWN]: `---\nname: security\n${front}\n---\nBLOCKING: input used unchecked.` })
// Of M and L, and of api/auth only: the ticket is XS and changes api/a.ts, so neither runs it.
const NARROW = 'sizes: M, L\npaths: api/auth/**\nlabels: security'

const AGENTS = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'report_review_agents').at(-1)?.args.agents as { labels: string[] }[]
const runs = (seen: ReturnType<typeof engine>) => seen.recorded.flatMap(r => r.args.runs) as { skill?: string; trigger?: string; notApplicable?: string }[]
const label = (seen: ReturnType<typeof engine>, ...labels: string[]) => {
  Object.assign(seen.server.find(t => t.key === 'TCK-143')!, { labels })
}
const done = async ($: Parameters<typeof start>[0], seen: ReturnType<typeof engine>, ...labels: string[]) => {
  label(seen, ...labels)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  return $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
}
const finish = ($: { turn: { complete: (e: never) => Promise<unknown> } }, seen: ReturnType<typeof engine>, n: number, answer: string) => $.turn.complete(finishTurn(seen.spawned[n]?.agentId, answer, 'claude-sonnet-5-5') as never)

test('labels are read from the front matter as a line, an inline list or a block list, lowercased and without comments', () => {
  const read = (front: string) => parseSkill('security', `---\n${front}\n---\nx`)
  expect(read('labels: Security, auth # why').labels).toEqual(['security', 'auth'])
  expect(read('labels: ["security", auth]').labels).toEqual(['security', 'auth'])
  expect(read('labels: # why\n  - security # a\n  - auth').labels).toEqual(['security', 'auth'])
  expect(read('labels:').labels).toBeUndefined()
  const many = Array.from({ length: 21 }, (_, i) => `l${i}`)
  const odd = read(`labels: ${'x'.repeat(31)}, ${many.join(', ')}`)
  expect(odd.labels).toEqual(many.slice(0, 20))
  expect(odd.unknownLabels).toEqual(['x'.repeat(31), 'l20'])
})

test('labels are reported to Tick-it with report_review_agents', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, skill('labels: security, auth'))
  await start($)
  expect(AGENTS(seen)[0]?.labels).toEqual(['security', 'auth'])
})

test('a base’s labels apply when the skill has none, and the skill’s own win', () => {
  const base = parseSkill('security', '---\nlabels: security\n---\nbase')
  expect(withBase(parseSkill('security', '---\nbase: security\n---\nown'), base).labels).toEqual(['security'])
  expect(withBase(parseSkill('security', '---\nbase: security\nlabels: auth\n---\nown'), base).labels).toEqual(['auth'])
})

test('a ticket carrying a listed label runs the reviewer outside its sizes and paths, recorded with trigger label', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['api/a.ts'] }, true, skill(NARROW))
  await done($, seen, 'security')
  expect(seen.spawned).toHaveLength(1)
  await finish($, seen, 0, 'VERDICT: clean')
  expect(runs(seen).find(r => r.skill === 'security')?.trigger).toBe('label')
})

test('a ticket with no listed label is not reviewed outside the skill’s sizes', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, skill(NARROW))
  await done($, seen, 'ux')
  expect(seen.spawned).toHaveLength(0)
})

test('a label runs a skill of the ticket’s size whose paths match nothing, recorded with trigger label', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['api/a.ts'] }, true, skill('paths: api/auth/**\nlabels: security'))
  await done($, seen, 'security')
  expect(seen.spawned).toHaveLength(1)
  await finish($, seen, 0, 'VERDICT: clean')
  expect(runs(seen).find(r => r.skill === 'security')?.trigger).toBe('label')
})

test('a run started for what the change touches is recorded with trigger change, also when a label matches', async ($, on) => {
  const seen = engine(on, { lines: 10, numstatZ: '3\t0\tapi/login.ts\0' }, true, skill('sizes: M, L\nchanges: authentication\nlabels: security'))
  await done($, seen, 'security')
  await finish($, seen, 0, 'VERDICT: clean')
  expect(runs(seen).find(r => r.skill === 'security')?.trigger).toBe('change')
})

test('a labelled skill within its sizes and paths records no trigger', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, skill('labels: security'))
  await done($, seen, 'security')
  await finish($, seen, 0, 'VERDICT: clean')
  const run = runs(seen).find(r => r.skill === 'security')
  expect(run).toBeDefined()
  expect(run?.trigger).toBeUndefined()
})

const BLOCKED = 'BLOCKING: api/a.ts:1 broken\nVERDICT: changes'
const triggers = (seen: ReturnType<typeof engine>) => runs(seen).filter(r => r.skill === 'security' && r.notApplicable === undefined).map(r => r.trigger)

test('a reviewer kept on by its open finding after a fix left its paths is recorded with trigger change', async ($, on) => {
  const diff = { lines: 10, changed: ['api/a.ts'] }
  const seen = engine(on, diff, true, skill('paths: api/**'))
  await done($, seen)
  await finish($, seen, 0, BLOCKED)
  diff.changed = ['docs/x.md']
  await $.turn.complete(finishTurn(undefined, 'Fixed.') as never)
  await finish($, seen, 1, 'VERDICT: clean')
  expect(triggers(seen)).toEqual([undefined, 'change'])
})

test('a reviewer a label started keeps trigger label while its finding is open, though the label is removed', async ($, on) => {
  const seen = engine(on, { lines: 10, changed: ['api/a.ts'] }, true, skill(NARROW))
  await done($, seen, 'security')
  await finish($, seen, 0, BLOCKED)
  label(seen)
  await $.turn.complete(finishTurn(undefined, 'Fixed.') as never)
  await finish($, seen, 1, 'VERDICT: clean')
  expect(triggers(seen)).toEqual(['label', 'label'])
})

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': '---\nname: principal\n---\nCheck it.' }

test('a label added between rounds starts the reviewer in the next round', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { ...PRINCIPAL, ...skill(NARROW) })
  await done($, seen)
  expect(seen.spawned).toHaveLength(1)
  await finish($, seen, 0, 'BLOCKING: api/a.ts:1 broken\nVERDICT: changes')
  label(seen, 'security')
  await $.turn.complete(finishTurn(undefined, 'Fixed.') as never)
  expect(seen.spawned.map(s => s.description).filter(d => d.includes('security') && d.includes('round 2'))).toHaveLength(1)
})

const EARLIER = 'cafe1234'.repeat(5)
const agent = (skill: string) => ({ skill, blocking: 0, optional: 0, verdicts: [], headSha: EARLIER })
// A round already recorded, and a head that only merged the base since: Tick-it carries the review over.
const carriedOver = (...skills: string[]): Net => ({
  timeline: [{ type: 'review', round: 1, at: '2026-11-01T10:00:00Z', pastLimit: false, pastBudget: false, agents: skills.map(agent) }],
  pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'success', behind: false, reviewCarriedOver: true }],
})

test('a label added since the last round starts its reviewer though the head only merged the base', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { ...PRINCIPAL, ...skill(NARROW) }, carriedOver('principal'))
  await done($, seen, 'security')
  expect(seen.spawned.map(s => s.description).filter(d => d.includes('security'))).toHaveLength(1)
})

test('a labelled reviewer that already reviewed the ticket leaves a carried-over round as it is', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { ...PRINCIPAL, ...skill(NARROW) }, carriedOver('principal', 'security'))
  await done($, seen, 'security')
  expect(seen.spawned).toHaveLength(0)
})

test('a labelled reviewer that was clean is not carried forward on its paths alone', async ($, on) => {
  const diff = { lines: 10, changed: ['api/a.ts'], since: ['api/a.ts'] }
  const seen = engine(on, diff, true, { ...PRINCIPAL, ...skill('paths: api/auth/**\nlabels: security') })
  await done($, seen, 'security')
  const at = seen.spawned.findIndex(s => s.description.includes('security'))
  await finish($, seen, at, 'VERDICT: clean')
  await finish($, seen, 1 - at, 'BLOCKING: api/a.ts:1 broken\nVERDICT: changes')
  await $.turn.complete(finishTurn(undefined, 'Fixed.') as never)
  expect(seen.spawned.map(s => s.description).filter(d => d.includes('security') && d.includes('round 2'))).toHaveLength(1)
})

test('the brief takes the build rules of a skill a label of the ticket runs', () => {
  const skills = [{ folder: 'security', skill: parseSkill('security', '---\nsizes: M, L\nlabels: security\n---\n## Build rules\nBind every value.') }]
  const t = { id: 'TCK-143', title: 't', epic: 'e', size: 'XS' as const, status: 'Ready' as const, acceptance: [] }
  expect(buildRulesLines(t, skills)).toEqual([])
  expect(buildRulesLines({ ...t, labels: ['security'] }, skills).join('\n')).toContain('Bind every value.')
})
