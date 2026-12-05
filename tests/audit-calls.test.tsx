import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { AUDIT_DIR } from '../hooks/log'
import { PRINCIPAL_ONLY, RUN, STARTED, engine, finishTurn, start, typed } from './helpers'
import type { Net } from './helpers'

// TCK-112: the audit trail names each call to Tick-it with its answer's decision fields, each prompt's kind and why (never its text), and each turn end with the answer it acted on.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const FILE = `/home/me/${AUDIT_DIR}/acme__web-app/session-1.jsonl`
const TOKEN = 'ghp_FAKEtokenFAKEtokenFAKEtoken123456'

const begin = async ($: Ctx, on: On, net: Net = {}) => {
  net.skip ??= 30_000
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, { lines: 10 }, true, {}, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  return seen
}
const entries = (seen: ReturnType<typeof engine>) => seen.audit.entries(FILE)
const calls = (seen: ReturnType<typeof engine>) => entries(seen).filter(e => e.event === 'tickit-call' && (e.why as { tool: string }).tool === 'report_session')

test('a call that succeeds logs tickit-call with the tool, ok, the duration and the answer\'s decision fields, and nothing of its text', async ($, on) => {
  const net: Net = { reportAnswers: [{ status: 'reviewing', next: `Do the thing ${TOKEN}.`, sessionStopped: { code: 'budget' }, reviewCarriedOver: true, roundVerdict: 'clean' }] }
  const seen = await begin($, on, net)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(calls(seen).at(-1)).toMatchObject({ level: 'info', why: { tool: 'report_session', ok: true, ms: expect.any(Number), status: 'reviewing', next: 'given', sessionStopped: 'budget', reviewCarriedOver: true, roundVerdict: 'clean' } })
})

test('a call Tick-it refuses logs ok refused, and one that gets no answer logs ok unreached, each with its duration and no text of the failure', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  const before = calls(seen).length
  net.reportFails = 1
  await $.turn.complete(finishTurn(undefined, 'One.'))
  expect(calls(seen).slice(before)).toMatchObject([{ level: 'warn', why: { tool: 'report_session', ok: 'refused', ms: expect.any(Number) } }])
  expect(JSON.stringify(entries(seen))).not.toContain('Tick-it is down')
})

test('a call that gets no answer logs ok unreached', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  const before = calls(seen).length
  net.connected = false
  await $.turn.complete(finishTurn(undefined, 'One.'))
  expect(calls(seen).slice(before)).toMatchObject([{ level: 'warn', why: { tool: 'report_session', ok: 'unreached', ms: expect.any(Number) } }])
  expect(JSON.stringify(entries(seen))).not.toContain('needs you to sign in')
})

test('a turn end logs turn-ended with its report and status, and its cause is the seq of the Tick-it answer it acted on', async ($, on) => {
  const seen = await begin($, on)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const all = entries(seen)
  const ended = all.filter(e => e.event === 'turn-ended').at(-1)
  expect(ended).toMatchObject({ why: { report: 'sent', status: 'working', prompt: 'none' } })
  const cause = all.find(e => e.seq === ended?.cause)
  expect(cause).toMatchObject({ event: 'tickit-call', why: { tool: 'report_session' } })
})

test('a turn end that sends no report says why, and a prompt it submits or holds logs its kind and why but never its text', async ($, on) => {
  const net: Net = { reportAnswers: [{ waitingOn: 'session', next: `Next step ${TOKEN}.` }] }
  const seen = await begin($, on, net)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn(undefined, 'Nothing changed.'))
  const all = entries(seen)
  const sent = all.find(e => e.event === 'prompt-submitted' && (e.why as { kind: string }).kind === 'turn-end')
  expect(sent).toMatchObject({ why: { kind: 'turn-end', why: 'gate-open' } })
  expect(all.filter(e => e.event === 'turn-ended').some(e => (e.why as { prompt: string }).prompt === 'turn-end')).toBe(true)
  expect(JSON.stringify(entries(seen))).not.toContain('Next step')
})

test('a turn end that changed nothing sends no working report and logs report skipped with why no-progress', async ($, on) => {
  const seen = await begin($, on)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  const before = calls(seen).length
  await $.turn.complete(finishTurn(undefined, 'Nothing changed.'))
  expect(calls(seen)).toHaveLength(before)
  const ended = entries(seen).filter(e => e.event === 'turn-ended').at(-1)
  expect(ended).toMatchObject({ why: { report: 'skipped', reportWhy: 'no-progress', prompt: 'none' } })
})

const edit = ($: Ctx, n: number) => $.tool.call({ tool: 'NotebookEdit', tool_use_id: `w${n}`, notebook_path: '/repo/a.ipynb' } as never)
const lastEnded = (seen: ReturnType<typeof engine>) => entries(seen).filter(e => e.event === 'turn-ended').at(-1)

test('a turn that made progress inside the report interval logs report skipped with why throttled', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  // The fake clock moves a second a read: slowed to 10 ms, the turn ends well inside REPORT_EVERY_MS of the last working report.
  net.skip = -990
  await $.turn.complete(finishTurn(undefined, 'One.'))
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Two.'))
  expect(lastEnded(seen)).toMatchObject({ why: { report: 'skipped', reportWhy: 'throttled', status: 'working' } })
})

test('a turn end after Tick-it halted the session logs report skipped with why stopped', async ($, on) => {
  const net: Net = {}
  const seen = await begin($, on, net)
  net.reportAnswers = [{ halt: { reason: 'released' } }]
  await $.turn.complete(finishTurn(undefined, 'One.'))
  await edit($, 1)
  await $.turn.complete(finishTurn(undefined, 'Two.'))
  expect(lastEnded(seen)).toMatchObject({ why: { report: 'skipped', reportWhy: 'stopped' } })
})

test('a prompt the gate holds back logs prompt-held with its kind and why, never its text', async ($, on) => {
  const net: Net = { skip: 1_000 }
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL_ONLY, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // The same instruction for the same head and changed lines is not submitted twice.
  for (let n = 0; n < 3; n++) {
    net.reportAnswers = [{ waitingOn: 'session', next: `Step ${n} ${TOKEN}.` }]
    await $.turn.complete(finishTurn(undefined, `Nothing changed ${n}.`))
    seen.advance(61_000)
  }
  const held = entries(seen).filter(e => e.event === 'prompt-held')
  expect(held[0]).toMatchObject({ why: { kind: 'turn-end', why: 'gap' } })
  expect(entries(seen).filter(e => e.event === 'turn-ended').some(e => (e.why as { promptResult: string }).promptResult === 'held-gap')).toBe(true)
  expect(JSON.stringify(entries(seen))).not.toContain('Step ')
})

test('no token, header or argument text is in any entry a session writes', async ($, on) => {
  const net: Net = { reportAnswers: [{ next: `Use ${TOKEN}`, summary: TOKEN }], doneRefusal: `Refused ${TOKEN}`, instructions: `Authorization: Bearer ${TOKEN}` }
  const seen = await begin($, on, net)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn(undefined, `Used ${TOKEN} to build it.`))
  expect(entries(seen).length).toBeGreaterThan(3)
  const text = [...seen.audit.files.values()].map(f => f.text).join('\n')
  expect(text).not.toContain('ghp_')
  expect(text).not.toContain('Bearer')
  expect(text).not.toContain('acme/web-app/')
})
