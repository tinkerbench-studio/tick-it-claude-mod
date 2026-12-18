import { expect, test } from 'claude-code/testing'

import { AUDIT_DIR } from '../hooks/log'
import { gaveVerdict, optionalOnly, readFindings } from '../hooks/reviews'
import { RUN, SKILLS, engine, finishTurn, reports, start } from './helpers'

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
  expect(second.startsWith(first)).toBe(true)
  expect(second).toContain('listed only OPTIONAL findings and no BLOCKING line')
  expect(second).toContain('end with "VERDICT: clean" if nothing is blocking, or list the BLOCKING line')
  await $.turn.complete(finishTurn('agent-2', `${ONLY_OPTIONAL}\nVERDICT: clean`))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(noReview(seen)).toEqual([])
})

test('a second answer that is still VERDICT: changes with no BLOCKING line is failed and the round stops with reviewer-no-verdict', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  await $.turn.complete(finishTurn('agent-2', `${ONLY_OPTIONAL}\nVERDICT: changes`))
  expect(seen.spawned).toHaveLength(2)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(noReview(seen).map(c => (c.args as { kind: string }).kind)).toEqual(['no-clean-round'])
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped' })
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
  on('env.get', (_$, e) => ({ value: { HOME: '/home/me', TICK_IT_LOG: 'info', TICK_IT_LOG_FILE: '/var/log/tick-it.log' }[e.name] }))
  await toReview($)
  await $.turn.complete(finishTurn('agent-1', `${'x '.repeat(400)}\nkey ghp_abcdefghijklmnopqrstuvwxyz0123456789 GH_TOKEN=ghp_abc123 end`))
  const why = seen.audit.entries(FILE).find(e => e.event === 'run-failed')?.why as { answerEnd: string }
  expect(why.answerEnd.length).toBeLessThanOrEqual(300)
  expect(why.answerEnd).not.toContain('ghp_')
  expect(why.answerEnd).not.toContain('abc123')
  expect(seen.written.filter(w => w.path === '/var/log/tick-it.log').some(w => w.text.includes('run-failed'))).toBe(false)
  expect(why.answerEnd).toContain('<omitted>')
})

test('"BLOCKING: none found." with VERDICT: clean is a clean review with no blocking line, and with VERDICT: changes and an OPTIONAL finding it is asked again once', () => {
  const none = 'BLOCKING: none found.'
  expect(readFindings(none).blocking).toHaveLength(0)
  expect(gaveVerdict(`${none}\nVERDICT: clean`, 'answer', readFindings(none).blocking.length)).toBe(true)
  const changes = `${none}\n${ONLY_OPTIONAL}\nVERDICT: changes`
  expect(gaveVerdict(changes, 'answer', 0)).toBe(false)
  expect(optionalOnly(changes, 'answer', readFindings(changes).blocking.length)).toBe(true)
})
