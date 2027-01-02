import { expect, test } from 'claude-code/testing'

import { AUDIT_DIR } from '../hooks/log'
import { gaveVerdict, optionalOnly, readFindings, readVerdict } from '../hooks/reviews'
import { RUN, SKILLS, engine, finishTurn, reports, start, type Net } from './helpers'

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const ONLY_OPTIONAL = 'OPTIONAL: hooks/a.ts:3 rename this'
const FILE = `/home/me/${AUDIT_DIR}/acme__web-app/session-1.jsonl`
const noReview = (seen: { ticketCalls: { tool: string; args: unknown }[] }) => seen.ticketCalls.filter(c => c.tool === 'set_needs_human')

const toReview = async ($: Parameters<typeof start>[0] & { command: { run: (e: never) => Promise<unknown> } }) => {
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' } as never)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' } as never)
}

test('the reviewer prompt says VERDICT: changes only with a BLOCKING line, and clean for optional findings alone', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  expect(seen.spawned[0]?.prompt).toContain('End with "VERDICT: changes" only when you list a "BLOCKING:" line. When you list only "OPTIONAL:" findings, or none, end with "VERDICT: clean".')
})

test('optional findings alone with VERDICT: clean are a done run with 0 blocking', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: clean`))
  expect(seen.spawned).toHaveLength(1)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(seen.recorded.flat().some(r => (r as { status?: string }).status === 'failed')).toBe(false)
})

test('optional findings alone with VERDICT: changes are asked again with a correction, and a clean second answer settles the round', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  expect(seen.spawned).toHaveLength(2)
  const [first, second] = [seen.spawned[0]?.prompt ?? '', seen.spawned[1]?.prompt ?? '']
  expect(second).not.toBe(first)
  // The short turn holds the earlier answer and the correction, and none of the original prompt.
  expect(second).not.toContain(first)
  expect(second).not.toContain('End with "VERDICT: changes" only when you list')
  expect(second).toContain(`<earlier-answer>\n${ONLY_OPTIONAL}\nVERDICT: changes\n</earlier-answer>`)
  expect(second).toContain('Do not review again')
  expect(second).toContain('listed only OPTIONAL findings and no BLOCKING line')
  expect(second).toContain('end with "VERDICT: clean" if nothing is blocking, or list the BLOCKING line')
  await $.turn.complete(finishTurn('agent-2', `${ONLY_OPTIONAL}\nVERDICT: clean`))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(noReview(seen)).toEqual([])
})

test('a short turn that is still VERDICT: changes with no BLOCKING line is followed by one full run, and no more: the round stops with reviewer-no-verdict', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  expect(seen.spawned).toHaveLength(3)
  expect(seen.spawned[2]?.prompt).toBe(seen.spawned[0]?.prompt)
  expect(noReview(seen)).toEqual([])
  await $.turn.complete(finishTurn('agent-3', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  expect(seen.spawned).toHaveLength(3)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(noReview(seen).map(c => (c.args as { kind: string }).kind)).toEqual(['no-clean-round'])
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped' })
})

type Sent = { agentId?: string; status: string; optional?: number; findings?: { text: string }[]; verdicts?: { verdict: string }[] }
const lastSent = (seen: ReturnType<typeof engine>) => seen.recorded.flatMap(r => r.args.runs as Sent[]).filter(r => r.status === 'done').at(-1)

test('a corrected answer that is clean keeps the OPTIONAL findings of the earlier answer, though it does not repeat them', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `**OPTIONAL:** hooks/a.ts:3 rename this\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(lastSent(seen)).toMatchObject({ agentId: 'agent-2', optional: 1, findings: [{ text: expect.stringContaining('rename this') }] })
  expect(JSON.stringify(seen.recorded)).not.toContain('"kept"')
})

test('a corrected answer with a BLOCKING line reports its own OPTIONAL lines', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: hooks/a.ts:3 wrong\nVERDICT: changes'))
  expect(lastSent(seen)).toMatchObject({ agentId: 'agent-2', optional: 0 })
})

test('a correction the full run could not follow, run again for an incomplete round, keeps none of the earlier findings', async ($, on) => {
  // Both tries of the full run are refused: its model, then the alias `spawnOnModel` falls back to.
  let refusals = 0
  const net: Net = { recordExtra: { roundVerdict: { verdict: 'incomplete', skills: ['principal'] } } }
  const seen = engine(on, { lines: 10, refuse: () => (seen.spawned.length === 2 && refusals < 2 ? ((refusals += 1), 'busy') : undefined) }, true, PRINCIPAL, net)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  // The run again takes its agent from the list by description: agent-1's run has ended, so it is not listed.
  seen.unlisted = ['agent-1']
  await $.turn.complete(finishTurn('agent-2', 'No answer.'))
  expect(refusals).toBe(2)
  expect(seen.spawned).toHaveLength(3)
  net.recordExtra = {}
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  expect(lastSent(seen)).toMatchObject({ agentId: 'agent-3', optional: 0, findings: [] })
})

test('a full run after a short turn that failed keeps none of the earlier findings', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', 'No answer.'))
  await $.turn.complete(finishTurn('agent-3', 'VERDICT: clean'))
  expect(lastSent(seen)).toMatchObject({ agentId: 'agent-3', optional: 0, findings: [] })
})

test('a second answer with a BLOCKING line blocks the round whatever else it says', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', `BLOCKING: hooks/a.ts:3 wrong\n${ONLY_OPTIONAL}\nVERDICT: clean`))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(noReview(seen)).toEqual([])
})

// Each way a run fails is written to the audit log with why: the turn's end reason, the VERDICT found, and the clipped end of the answer.
for (const [name, turn, why] of [
  ['a reason other than answer', { ...finishTurn('agent-1', 'Checked the diff.\nVERDICT: clean'), reason: 'error' }, { reason: 'error', verdict: 'clean', answerEnd: 'Checked the diff. | VERDICT: clean' }],
  ['no VERDICT line', finishTurn('agent-1', 'Line one.\nI could not read the diff.'), { reason: 'answer', verdict: 'none', answerEnd: 'Line one. | I could not read the diff.' }],
  ['VERDICT: changes with no BLOCKING line', finishTurn('agent-1', 'Looks wrong.\nVERDICT: changes'), { reason: 'answer', verdict: 'changes', answerEnd: 'Looks wrong. | VERDICT: changes' }],
] as const) {
  test(`a run that failed for ${name} is logged with its reason, verdict and the end of its answer`, async ($, on) => {
    const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
    on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
    await toReview($)
    await $.turn.complete(turn as never)
    const entry = seen.audit.entries(FILE).find(e => e.event === 'run-failed')
    expect(entry).toMatchObject({ level: 'info', ticket: 'TCK-143', why: { round: 1, skill: 'principal', retry: false, ...why } })
  })
}

test('the answer end in the audit log is clipped and leaves a credential-shaped word out', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${'x '.repeat(400)}\nkey ghp_abcdefghijklmnopqrstuvwxyz0123456789 end`))
  const why = seen.audit.entries(FILE).find(e => e.event === 'run-failed')?.why as { answerEnd: string }
  expect(why.answerEnd.length).toBeLessThanOrEqual(300)
  expect(why.answerEnd).not.toContain('ghp_')
  expect(why.answerEnd).toContain('<omitted>')
})

test('"BLOCKING: none found." with VERDICT: clean is a clean review with no blocking line, and with VERDICT: changes and an OPTIONAL finding it is asked again once', () => {
  const none = 'BLOCKING: none found.'
  expect(readFindings(none).blocking).toHaveLength(0)
  expect(gaveVerdict(readVerdict(`${none}\nVERDICT: clean`), 'answer', readFindings(none).blocking.length)).toBe(true)
  const changes = `${none}\n${ONLY_OPTIONAL}\nVERDICT: changes`
  expect(gaveVerdict(readVerdict(changes), 'answer', 0)).toBe(false)
  expect(optionalOnly(changes, 'answer', readFindings(changes).blocking.length)).toBe(true)
})
