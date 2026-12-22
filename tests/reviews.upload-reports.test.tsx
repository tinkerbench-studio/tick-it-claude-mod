import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Net } from './helpers'

import { AUDIT_DIR } from '../hooks/log'
import { PANE, PRINCIPAL, RUN, STARTED, engine, finishTurn, start, typed } from './helpers'

// With steward.uploadReports, the session's audit file and the ticket's reports go to the ticket when stewarding or the session ends (TCK-167).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const FOLDER = `/home/me/${AUDIT_DIR}/acme__web-app`
const ON = '{ "steward": { "uploadReports": true } }'
const AUDIT = 'session-1.jsonl'
const REPORT = 'session-1-TCK-143-r1-principal.md'

const setUp = async ($: Ctx, on: On, config: string | undefined, net: Net = {}) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('session.end', () => ({ sessionId: 's' }) as never)
  on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
  const seen = engine(on, { lines: 10 }, true, { ...PRINCIPAL, ...(config === undefined ? {} : { '.tick-it/config.json': config }) }, net)
  await start($)
  return seen
}
type Seen = ReturnType<typeof engine>
/** TCK-143 built and moved to In review: round 1's reviewer (agent-1) is running. */
const review = async ($: Ctx) => {
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
}
const clean = ($: Ctx) => $.turn.complete(finishTurn('agent-1', 'Checked.\nVERDICT: clean'))
const end = ($: Ctx) => $.session.end({ reason: 'exit' } as never)
const names = (seen: Seen) => seen.attachments.map(a => a.name).sort()
const called = (seen: Seen, tool: string) => seen.ticketCalls.filter(c => c.tool === tool)
const failures = (seen: Seen) => seen.audit.entries(`${FOLDER}/${AUDIT}`).filter(e => e.event === 'upload-failed')

test('when the ticket is Done, the audit file and the reports are on the ticket', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  expect(seen.attachments).toEqual([])
  await clean($)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(names(seen)).toEqual([REPORT, AUDIT].sort())
  expect(seen.attachments.every(a => a.ticket === 'TCK-143')).toBe(true)
  expect(seen.attachments.find(a => a.name === REPORT)?.text).toBe('Checked.\nVERDICT: clean')
  expect(seen.attachments.find(a => a.name === AUDIT)?.text).toContain('"event"')
})

test('when stewarding is stopped, the audit file and the reports are on the ticket', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  expect(seen.attachments).toEqual([])
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  expect(names(seen)).toEqual([REPORT, AUDIT].sort())
})

test('when the session ends in the middle of a review, what there is goes to the ticket', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  await end($)
  expect(names(seen)).toEqual([AUDIT])
})

test('a session Tick-it started uploads when it reports stopped', async ($, on) => {
  const seen = await setUp($, on, ON)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  expect(seen.attachments.map(a => [a.ticket, a.name]).sort()).toEqual([['TCK-151', 'session-1-TCK-151-r1-principal.md'], ['TCK-151', AUDIT]])
})

for (const [label, config] of [
  ['no config file', undefined],
  ['no steward section', '{ "mergeChecks": [] }'],
  ['uploadReports false', '{ "steward": { "uploadReports": false } }'],
  ['quiet alone', '{ "steward": { "quiet": true } }'],
  ['quiet with uploadReports false', '{ "steward": { "quiet": true, "uploadReports": false } }'],
  ['uploadReports not a boolean', '{ "steward": { "uploadReports": "true" } }'],
  ['a file that is not JSON', '{ "steward": '],
] as const) {
  test(`nothing is uploaded with ${label}`, async ($, on) => {
    const seen = await setUp($, on, config)
    await review($)
    await clean($)
    await end($)
    expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
    expect(called(seen, 'add_attachment')).toEqual([])
    expect(called(seen, 'list_attachments')).toEqual([])
  })
}

test('stopping, then finishing, then ending twice leaves one copy of each file, the audit file the newest', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'stop-stewarding' })
  const first = seen.attachments.find(a => a.name === AUDIT)!
  await ui.press({ key: 'review-again' })
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  await $.turn.complete(finishTurn('agent-2', 'Checked.\nVERDICT: clean'))
  await end($)
  await end($)
  expect(names(seen)).toEqual(['session-1-TCK-143-r1-principal.md', 'session-1-TCK-143-r2-principal.md', AUDIT].sort())
  expect(seen.attachments.find(a => a.name === AUDIT)!.id).not.toBe(first.id)
  // A report never changes, so it was added once.
  expect(called(seen, 'add_attachment').filter(c => c.args.name === REPORT)).toHaveLength(1)
})

test('a file already on the ticket from an earlier process is not added again, and a file on a note or another name is left alone', async ($, on) => {
  const seen = await setUp($, on, ON)
  seen.attachments.push({ id: 'old', ticket: 'TCK-143', name: REPORT, size: 'Checked.\nVERDICT: clean'.length, text: '' }, { id: 'mine', ticket: 'TCK-143', name: 'notes.md', size: 1, text: 'x' })
  await review($)
  await clean($)
  expect(called(seen, 'add_attachment').map(c => c.args.name)).toEqual([AUDIT])
  expect(seen.attachments.map(a => a.id)).toEqual(expect.arrayContaining(['old', 'mine']))
  expect(called(seen, 'remove_attachment')).toEqual([])
})

test('a refused upload is logged, and the ticket is still Done with no need set', async ($, on) => {
  const seen = await setUp($, on, ON, { attachRefusal: '25 attachments is the most for a ticket.' })
  await review($)
  await clean($)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(called(seen, 'set_needs_human')).toEqual([])
  expect(failures(seen).map(e => e.why.file).sort()).toEqual([REPORT, AUDIT].sort())
  expect(failures(seen)[0]?.why.why).toContain('25 attachments')
})

test('when the ticket\'s files cannot be listed nothing is added, so no copy can be doubled, and the failure is logged', async ($, on) => {
  const seen = await setUp($, on, ON, { listAttachmentsFails: true })
  await review($)
  await clean($)
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(called(seen, 'add_attachment')).toEqual([])
  expect(failures(seen)[0]?.why.why).toContain('Tick-it is down')
})

test('a report over 3 MB is logged and left out, and the others go', async ($, on) => {
  const seen = await setUp($, on, ON)
  await review($)
  await $.turn.complete(finishTurn('agent-1', `${'word '.repeat(600_001)}\nVERDICT: clean`))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
  expect(names(seen)).toEqual([AUDIT])
  expect(failures(seen)).toMatchObject([{ why: { file: REPORT, why: 'it is over 3 MB' } }])
})

test('with no Tick-it session to report, the end of stewarding still uploads', async ($, on) => {
  const seen = await setUp($, on, ON, { noSession: true })
  await review($)
  await clean($)
  expect(called(seen, 'report_session')).toEqual([])
  expect(names(seen)).toEqual([REPORT, AUDIT].sort())
})
