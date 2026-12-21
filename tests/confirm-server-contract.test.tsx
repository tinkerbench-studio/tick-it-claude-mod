/**
 * Confirmation only, not for merging as it stands: how the mod reads the first message the Tick-it server really fires for a merge-only session.
 * Each test asserts what happens today, so a pass confirms the finding.
 */
import { expect, test } from 'claude-code/testing'

import { MERGE_LINE, START_LINE } from '../hooks/state'
import { SERVER_MERGE_ONLY_MESSAGE } from './confirm-merge-only-message'
import { engine, finishTurn, reports, start, typed, type Net } from './helpers'

const SESSION = START_LINE.exec(SERVER_MERGE_ONLY_MESSAGE)?.[1] ?? ''
const MOD_LINE = `Tick-it session ${SESSION}: merge-only TCK-151 in acme/web-app.`
const CARRIED: Net['pullRequests'] = [{ number: 12, state: 'open', draft: false, ci: 'success', reviewCarriedOver: true }]
const REPORT = 'mcp__plugin_tick-it_tickit__report_session'

const run = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], first: string) => {
  const seen = engine(on, { lines: 0 }, true, {}, { pullRequests: CARRIED })
  on('tool.check', () => ({ decision: 'allow' as const }))
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) ticket.status = 'In review'
  await start($)
  await $.prompt.submit(typed(first))
  const afterTaking = { status: seen.server.find(t => t.key === 'TCK-151')?.status, moves: seen.ticketCalls.filter(c => c.tool === 'update_ticket').map(c => c.args.status) }
  const ownReport = (await $.tool.check({ tool: REPORT, input: { session: SESSION, status: 'done' } })).decision
  await $.turn.complete(finishTurn(undefined, 'Merged main in.'))
  return { afterTaking, ownReport, reported: reports(seen).map(r => r.status), spawned: seen.spawned.length }
}

test("the server's message carries the marker and a work on line, and no line the mod reads as merge-only", () => {
  expect(SERVER_MERGE_ONLY_MESSAGE).toContain('Tick-it session kind: merge-only.')
  expect(START_LINE.test(SERVER_MERGE_ONLY_MESSAGE)).toBe(true)
  expect(MERGE_LINE.test(SERVER_MERGE_ONLY_MESSAGE)).toBe(false)
})

test("the control: with the mod's own merge-only line the ticket stays In review, Claude may report, and the turn ends done", async ($, on) => {
  expect(await run($, on, MOD_LINE)).toEqual({ afterTaking: { status: 'In review', moves: [] }, ownReport: 'allow', reported: ['working', 'done'], spawned: 0 })
})

test("with the server's real message the mod takes the session as a build", async ($, on) => {
  const got = await run($, on, SERVER_MERGE_ONLY_MESSAGE)
  console.log(`CONFIRM-MERGE-ONLY ${JSON.stringify(got)}`)
  expect(got.afterTaking).toEqual({ status: 'In progress', moves: ['In progress'] })
  expect(got.ownReport).toBe('deny')
  expect(got.reported).not.toEqual(['working', 'done'])
})

// The third finding: what the mod reports when a merge-only session's review does not carry over. Reached with the mod's own merge-only line, because the server's real
// message is taken as a build today (above); once that is fixed, this is what a real merge-only session does.
const HEAD = 'feedc0de4567890abc123def4567890abc1283ab'
const NOT_CARRIED: Net['pullRequests'] = [{ number: 12, state: 'open', draft: false, ci: 'success', reviewCarriedOver: false, headSha: HEAD }]
/** What the server's brief asks of the session (mergeOnlyText, step 5; tinkerbench-studio/tick-it#TCK-1912): stopped with the code review-needed and the head, and no need. */
const BRIEF_REPORT = { repository: 'acme/web-app', session: SESSION, status: 'stopped', summary: 'Merged main; the review does not carry over', stop: { code: 'review-needed', head: HEAD } }

const notCarried = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], own: boolean) => {
  const seen = engine(on, { lines: 0 }, true, {}, { pullRequests: NOT_CARRIED })
  on('tool.check', () => ({ decision: 'allow' as const }))
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) ticket.status = 'In review'
  await start($)
  await $.prompt.submit(typed(MOD_LINE))
  let ownReport: string | undefined
  if (own) {
    ownReport = (await $.tool.check({ tool: REPORT, input: BRIEF_REPORT })).decision
    await $.tool.call({ tool: REPORT, tool_use_id: 'tu-own', ...BRIEF_REPORT } as never)
  }
  await $.turn.complete(finishTurn(undefined, 'Merged main in.'))
  const sent = reports(seen) as { status?: string; stop?: { code?: string; head?: string }; needsHuman?: { kind?: string } }[]
  return { ownReport, sent: sent.map(r => ({ status: r.status, code: r.stop?.code, head: r.stop?.head, need: r.needsHuman?.kind })) }
}

test('review not carried over: the mod reports stopped with the code other and a need for a person, never review-needed', async ($, on) => {
  const got = await notCarried($, on, false)
  console.log(`CONFIRM-REVIEW-NEEDED mod ${JSON.stringify(got)}`)
  expect(got.sent.at(-1)).toEqual({ status: 'stopped', code: 'other', head: HEAD, need: 'session-stopped' })
  expect(got.sent.map(r => r.code)).not.toContain('review-needed')
})

test("review not carried over: Claude's own review-needed report is allowed, and the mod still sends its own stop with a need after it", async ($, on) => {
  const got = await notCarried($, on, true)
  console.log(`CONFIRM-REVIEW-NEEDED own-then-mod ${JSON.stringify(got)}`)
  expect(got.ownReport).toBe('allow')
  expect(got.sent.at(-1)).toEqual({ status: 'stopped', code: 'other', head: HEAD, need: 'session-stopped' })
})
