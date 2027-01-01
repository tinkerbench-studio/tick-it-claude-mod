import { expect, test } from 'claude-code/testing'

import { count } from '../hooks/register'
import { RUN, SKILLS, engine, finishTurn, start } from './helpers'
import type { Net } from './helpers'

test('taking, finishing and dropping move the ticket on Tick-it first', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(seen.server.find(t => t.key === 'TCK-147')).toMatchObject({ status: 'In progress', assignee: 'maddiecs84' })
  // Taking another gives the first back.
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  expect(seen.server.find(t => t.key === 'TCK-147')).toMatchObject({ status: 'Ready', assignee: null })
  const dropped = await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  expect(dropped.text).toBe('TCK-151 put back in Ready.')
  expect(seen.server.find(t => t.key === 'TCK-151')).toMatchObject({ status: 'Ready', assignee: null })
})

test('done sends the changed lines since the ticket was taken, counted from the commit it was taken at', async ($, on) => {
  const seen = engine(on, { lines: 612 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const base = 'ab12'.repeat(10)
  expect(seen.processes).toContain(`git diff --numstat ${base}`)
  expect(seen.ticketCalls.find(c => c.tool === 'update_ticket' && c.args.status === 'In review')?.args).toEqual({
    repository: 'acme/web-app',
    key: 'TCK-151',
    status: 'In review',
    changedLines: 612,
    changedFiles: [{ path: 'api/a.ts', lines: 612 }],
  })
  // Dropping sends no count, and the next ticket counts from its own start.
  seen.processes.length = 0
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  expect(seen.ticketCalls.at(-1)?.args).toEqual({ repository: 'acme/web-app', key: 'TCK-147', status: 'Ready', assignee: null })
  // The one commit read for the new ticket; the brief's skills lookup (TCK-100) reads the top of the repository too.
  expect(seen.processes.filter(p => p.startsWith('git rev-parse') && !p.includes('--show-toplevel') && !p.includes('--abbrev-ref'))).toHaveLength(1)
})

test('done records the branch and the open pull request, and a clean round then waits for the merge', async ($, on) => {
  const seen = engine(on, { lines: 10, pr: 42 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.ticketCalls.find(c => c.tool === 'link_pull_request')?.args).toEqual({ repository: 'acme/web-app', key: 'TCK-143', branch: 'tck-151-picker', number: 42 })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(seen.toasts.at(-1)).toContain('were clean')
  expect(seen.toasts.at(-1)).toContain("TCK-143's pull request #42 is still open: it moves to Done when it merges.")
  expect(seen.toasts.at(-1)).not.toContain('try again')
  expect(seen.processes).toContain('gh pr ready 42')
  expect(seen.ticketCalls.find(c => c.tool === 'set_needs_human')?.args).toMatchObject({ key: 'TCK-143', kind: 'review-pull-request', note: expect.stringContaining('#42') })
})

test('a clean round with autoMerge on flags no one for the open pull request', async ($, on) => {
  const seen = engine(on, { lines: 10, pr: 42 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, { autoMerge: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('In review')
  expect(seen.processes).toContain('gh pr ready 42')
  expect(seen.ticketCalls.some(c => c.tool === 'set_needs_human')).toBe(false)
})

test('a clean round flags the open pull request with autoMerge off', async ($, on) => {
  const seen = engine(on, { lines: 10, pr: 42 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, { autoMerge: false })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.ticketCalls.find(c => c.tool === 'set_needs_human')?.args).toMatchObject({ key: 'TCK-143', kind: 'review-pull-request', note: expect.stringContaining('#42') })
})

test('a clean round flags the open pull request when the settings cannot be read', async ($, on) => {
  const net: { instructions?: string } = {}
  const seen = engine(on, { lines: 10, pr: 42 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // The UI gate needs the settings to move to review, so they fail only after the move.
  net.instructions = 'unreachable'
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.ticketCalls.find(c => c.tool === 'set_needs_human')?.args).toMatchObject({ key: 'TCK-143', kind: 'review-pull-request', note: expect.stringContaining('#42') })
})

test('a clean round with no open pull request marks no need', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.ticketCalls.some(c => c.tool === 'set_needs_human')).toBe(false)
})

test('a link_pull_request that fails is kept and sent again on sync', async ($, on) => {
  const net: Net = { linkRefused: true }
  const seen = engine(on, { lines: 10, pr: 42 }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const links = () => seen.ticketCalls.filter(c => c.tool === 'link_pull_request')
  expect(links()).toHaveLength(1)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(links()).toHaveLength(2)
  net.linkRefused = false
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(links()).toHaveLength(3)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(links()).toHaveLength(3)
  expect(links()[2]?.args).toEqual({ repository: 'acme/web-app', key: 'TCK-143', branch: 'tck-151-picker', number: 42 })
})

test('a newer link for the same ticket replaces a waiting one', async ($, on) => {
  const net: Net = { linkRefused: true }
  const diff: { lines: number; pr?: number } = { lines: 10 }
  const seen = engine(on, diff, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  // With a review skill the ticket stays In review (finished work is not taken again).
  // The pull request is opened, and the second link fails too: it replaces the first.
  diff.pr = 42
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  net.linkRefused = false
  const links = () => seen.ticketCalls.filter(c => c.tool === 'link_pull_request')
  const before = links().length
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(
    links()
      .slice(before)
      .map(c => c.args),
  ).toEqual([{ repository: 'acme/web-app', key: 'TCK-143', branch: 'tck-151-picker', number: 42 }])
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(links()).toHaveLength(before + 1)
})

test('a link_pull_request Tick-it answers with an error is not sent again', async ($, on) => {
  const net: Net = { linkRejected: true }
  const seen = engine(on, { lines: 10, pr: 42 }, true, {}, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'sync' })
  expect(seen.ticketCalls.filter(c => c.tool === 'link_pull_request')).toHaveLength(1)
})

test('done without gh still records the branch', async ($, on) => {
  const seen = engine(on, { lines: 10 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.ticketCalls.find(c => c.tool === 'link_pull_request')?.args).toEqual({ repository: 'acme/web-app', key: 'TCK-143', branch: 'tck-151-picker' })
})

const PAGE = 'https://app.example.dev/r/acme/web-app/t/TCK-143'
const LOCAL_PAGE = 'http://localhost:3000/r/acme/web-app/t/TCK-143'
const LINE = `[TCK-143 Persist checkout step in session](${PAGE})`
const PLAIN = 'TCK-143 Persist checkout step in session'

/** Takes TCK-143, which Tick-it gave `url`, and finishes it on a branch whose open pull request has `body`; `patch` fails the edit. */
const finishWithBody = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], body: string | null, o: { url?: string | null; pr?: number; patch?: 'refused' | 'throws' } = {}) => {
  const pull = { body, edits: [] as unknown[] }
  const gh = (argv: string[], stdin?: string) => {
    if (argv[1] !== 'api') return undefined
    if (argv[3] === 'GET') return { exitCode: 0, stdout: JSON.stringify([{ number: 42, body: pull.body }]), stderr: '' }
    const sent = JSON.parse(stdin ?? '{}') as { body: string }
    pull.edits.push({ path: argv[4], ...sent })
    if (o.patch === 'throws') throw new Error('gh api failed to start')
    if (o.patch === 'refused') return { exitCode: 1, stdout: '', stderr: 'HTTP 422' }
    pull.body = sent.body
    return { exitCode: 0, stdout: '{}', stderr: '' }
  }
  const seen = engine(on, { lines: 10, gh, ...(o.pr === undefined ? {} : { pr: o.pr }) })
  const ticket = seen.server.find(t => t.key === 'TCK-143') as { url?: string }
  if (o.url !== null) ticket.url = o.url ?? PAGE
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return { seen, pull }
}
const linked = (seen: { ticketCalls: { tool: string; args: unknown }[] }) => seen.ticketCalls.find(c => c.tool === 'link_pull_request')?.args

test("a recorded pull request without the ticket's link line gets it once, after the rest of the body", async ($, on) => {
  const { seen, pull } = await finishWithBody($, on, 'Summary\r\n\r\n- one  ')
  expect(pull.edits).toEqual([{ path: 'repos/acme/web-app/pulls/42', body: `Summary\r\n\r\n- one  \n\n${LINE}` }])
  expect(seen.processes).toContain('gh api -X GET repos/acme/web-app/pulls -f head=acme:tck-151-picker -f state=open')
  // With no number from gh pr view (a cloud session refuses it), the one read here still names the pull request.
  expect(linked(seen)).toMatchObject({ number: 42 })
})

for (const [what, body, expected] of [['an empty body becomes the link line alone', null, LINE], ['a body ending in a newline gets one blank line before the link line', 'Summary\n', `Summary\n\n${LINE}`]] as const) {
  test(what, async ($, on) => {
    const { pull } = await finishWithBody($, on, body, { pr: 42 })
    expect(pull.edits).toEqual([{ path: 'repos/acme/web-app/pulls/42', body: expected }])
  })
}

for (const [what, url, line] of [['linked', PAGE, LINE], ['plain, for a loopback url,', LOCAL_PAGE, PLAIN]] as const) {
  test(`a body that already has the ${what} line is not edited`, async ($, on) => {
    const { seen, pull } = await finishWithBody($, on, `Summary\n\n${line}\n`, { url })
    expect(pull.edits).toEqual([])
    expect(linked(seen)).toMatchObject({ number: 42 })
  })
}

test('a loopback url adds the key and title with no link', async ($, on) => {
  const { pull } = await finishWithBody($, on, 'Summary', { url: LOCAL_PAGE })
  expect(pull.edits).toEqual([{ path: 'repos/acme/web-app/pulls/42', body: `Summary\n\n${PLAIN}` }])
})

test('a ticket with no url leaves the body alone', async ($, on) => {
  const { pull } = await finishWithBody($, on, 'Summary', { url: null })
  expect(pull.edits).toEqual([])
})

for (const patch of ['refused', 'throws'] as const) {
  test(`an edit that is ${patch} leaves the body as it was, and the ticket still goes to review`, async ($, on) => {
    const { seen, pull } = await finishWithBody($, on, 'Summary', { patch })
    expect(pull.edits).toHaveLength(1)
    expect(pull.body).toBe('Summary')
    expect(seen.ticketCalls.some(c => c.tool === 'update_ticket' && (c.args as { status?: string }).status === 'In review')).toBe(true)
    expect(linked(seen)).toMatchObject({ branch: 'tck-151-picker', number: 42 })
  })
}
