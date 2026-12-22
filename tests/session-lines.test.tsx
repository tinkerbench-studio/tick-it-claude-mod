/**
 * TCK-151: the start lines tests/contract-fixtures.json records as sessionLines are the ones the hooks act on, as the kinds it gives them.
 */
import { expect, test } from 'claude-code/testing'

import { SERVER_MERGE_ONLY_MESSAGE } from './confirm-merge-only-message'
import { PRINCIPAL_ONLY, engine, finishTurn, reports, start, typed } from './helpers'

// A test cannot import the JSON file, so this is its sessionLines; checks/contract-fixtures.test.mjs fails when the two differ.
const FIXTURE_SESSION_LINES = [{"kind": "merge-only", "patterns": ["^[ \\t]*Tick-it session (s_[a-z0-9]{8,40}): work on ([A-Z]{3}-[1-9]\\d*) in ([A-Za-z0-9-]+\\/[A-Za-z0-9._-]+)\\.$", "^[ \\t]*Tick-it session kind: merge-only\\.$"]}, {"kind": "build", "patterns": ["^[ \\t]*Tick-it session (s_[a-z0-9]{8,40}): work on ([A-Z]{3}-[1-9]\\d*) in ([A-Za-z0-9-]+\\/[A-Za-z0-9._-]+)\\.$"]}, {"kind": "continue", "patterns": ["^[ \\t]*Tick-it session (s_[a-z0-9]{8,40}): continue ([A-Z]{3}-[1-9]\\d*) in ([A-Za-z0-9-]+\\/[A-Za-z0-9._-]+)\\.$"]}, {"kind": "untracked", "patterns": ["^[ \\t]*Tick-it session (s_[a-z0-9]{8,40}): (?:break down|analyse suggestions of|check) ([A-Z]{3}-[1-9]\\d*)(?: after deploy)? in ([A-Za-z0-9-]+\\/[A-Za-z0-9._-]+)\\.$"]}]

/** The reading the file gives: the first entry whose patterns all match, each with the m flag. */
const kindOf = (message: string) => FIXTURE_SESSION_LINES.find(entry => entry.patterns.every(p => new RegExp(p, 'm').test(message)))?.kind

/** What the hooks did with a first message, for a ticket in `status`, up to the end of its first turn. */
const run = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], message: string, status: 'Ready' | 'In review', carried = false) => {
  const seen = engine(on, { lines: 40 }, true, PRINCIPAL_ONLY, carried ? { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'success', reviewCarriedOver: true }] } : {})
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) ticket.status = status
  await start($)
  await $.prompt.submit(typed(message))
  const taken = reports(seen).length > 0
  const after = ticket?.status
  await $.turn.complete(finishTurn(undefined, 'Finished the turn.'))
  return { taken, status: after, moves: seen.ticketCalls.filter(c => c.tool === 'update_ticket').length, reviewers: seen.spawned.length, last: (reports(seen).at(-1) as { status?: string } | undefined)?.status }
}

test('a build message by the recorded entries moves the ticket to In progress', async ($, on) => {
  const message = 'Tick-it session s_abc12345: work on TCK-151 in acme/web-app.\nRecord the stop codes'
  expect(kindOf(message)).toBe('build')
  expect(await run($, on, message, 'Ready')).toMatchObject({ taken: true, status: 'In progress' })
})

test('a continue message by the recorded entries is held without moving the ticket, and is reviewed as its turn ends', async ($, on) => {
  const message = 'Tick-it session s_abc12345: continue TCK-151 in acme/web-app.\nMerge main in.'
  expect(kindOf(message)).toBe('continue')
  expect(await run($, on, message, 'In review')).toMatchObject({ taken: true, status: 'In review', moves: 0, reviewers: 1 })
})

test("Tick-it's real merge-only message is merge-only by the recorded entries: held without moving, no reviewer, ended done", async ($, on) => {
  expect(kindOf(SERVER_MERGE_ONLY_MESSAGE)).toBe('merge-only')
  expect(await run($, on, SERVER_MERGE_ONLY_MESSAGE, 'In review', true)).toEqual({ taken: true, status: 'In review', moves: 0, reviewers: 0, last: 'done' })
})

for (const line of [
  'Tick-it session s_abc12345: break down TCK-151 in acme/web-app.',
  'Tick-it session s_abc12345: analyse suggestions of TCK-151 in acme/web-app.',
  'Tick-it session s_abc12345: check TCK-151 after deploy in acme/web-app.',
]) {
  test(`an untracked message by the recorded entries takes no ticket: ${line}`, async ($, on) => {
    expect(kindOf(line)).toBe('untracked')
    expect(await run($, on, line, 'Ready')).toEqual({ taken: false, status: 'Ready', moves: 0, reviewers: 0, last: undefined })
  })
}

test('a message no recorded entry matches takes no ticket', async ($, on) => {
  const message = 'The first line reads: Tick-it session s_abc12345: work on TCK-151 in acme/web-app.'
  expect(kindOf(message)).toBeUndefined()
  expect(await run($, on, message, 'Ready')).toEqual({ taken: false, status: 'Ready', moves: 0, reviewers: 0, last: undefined })
})
