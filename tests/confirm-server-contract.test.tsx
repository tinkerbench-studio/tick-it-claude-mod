/**
 * TCK-150: how the mod reads the first message the Tick-it server really fires for a merge-only session, and the marker line that names it.
 */
import { expect, test } from 'claude-code/testing'

import { LIMITS } from '../hooks/limits'
import { MERGE_ONLY_MARKER } from '../hooks/state'
import { SERVER_MERGE_ONLY_MESSAGE } from './confirm-merge-only-message'
import { MERGE_ONLY, PRINCIPAL_ONLY, engine, finishTurn, reports, start, typed, type Net } from './helpers'

type Ctx = Parameters<Parameters<typeof test>[1]>[0]
type On = Parameters<Parameters<typeof test>[1]>[1]

const SESSION = 's_73718b7e30f543028ff1'
const MARKER = 'Tick-it session kind: merge-only.'
const CARRIED: Net['pullRequests'] = [{ number: 12, state: 'open', draft: false, ci: 'success', reviewCarriedOver: true }]
const REPORT = 'mcp__plugin_tick-it_tickit__report_session'

/** A session started with `first`, its ticket In review and someone's. */
const begin = async ($: Ctx, on: On, first: string, net: Net = { pullRequests: CARRIED }) => {
  const seen = engine(on, { lines: 0 }, true, PRINCIPAL_ONLY, net)
  on('tool.check', () => ({ decision: 'allow' as const }))
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) Object.assign(ticket, { status: 'In review', assignee: 'someone' })
  await start($)
  await $.prompt.submit(typed(first))
  return seen
}
const ticketOf = (seen: ReturnType<typeof engine>) => seen.server.find(t => t.key === 'TCK-151')
const moves = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'update_ticket')

test("Tick-it's real merge-only message takes the ticket without changing its status or assignee, with no update_ticket call", async ($, on) => {
  const seen = await begin($, on, SERVER_MERGE_ONLY_MESSAGE)
  expect(reports(seen)).toMatchObject([{ session: SESSION, status: 'working' }])
  expect(ticketOf(seen)).toMatchObject({ status: 'In review', assignee: 'someone' })
  expect(moves(seen)).toEqual([])
})

for (const [name, pullRequests, last] of [
  ['the review carries over', CARRIED, 'done'],
  ['the review does not carry over', [{ number: 12, state: 'open', draft: false, ci: 'success', reviewCarriedOver: false }], 'stopped'],
  ['the pull request cannot be read', 'unreachable', 'stopped'],
] as const) {
  test(`the turn of a session with Tick-it's real message ends ${last} when ${name}, never working, with no review`, async ($, on) => {
    const seen = await begin($, on, SERVER_MERGE_ONLY_MESSAGE, { pullRequests: pullRequests as Net['pullRequests'] })
    await $.turn.complete(finishTurn(undefined, 'Merged main in.'))
    expect(reports(seen).map(r => r.status)).toEqual(['working', last])
    if (last === 'stopped') expect(reports(seen).at(-1)).toMatchObject({ needsHuman: { kind: 'session-stopped' } })
    expect(seen.spawned).toEqual([])
  })
}

test("Claude may report the session of Tick-it's real message itself, and a report naming another session is denied", async ($, on) => {
  await begin($, on, SERVER_MERGE_ONLY_MESSAGE)
  const report = async (session: string) => (await $.tool.check({ tool: REPORT, input: { session, status: 'done' } })).decision
  expect(await report(SESSION)).toBe('allow')
  expect(await report('s_other1234')).toBe('deny')
})

const PAYLOAD = (indent: string) =>
  `[SCHEDULED TASK]\n<routine-fire-payload>\nThe following was supplied by the caller.\n\n${MERGE_ONLY.split('\n').map(l => indent + l).join('\n')}\n</routine-fire-payload>`

for (const [name, indent] of [['spaces', '    '], ['tabs', '\t\t']] as const) {
  test(`the marker indented by ${name} inside a routine-fire-payload block makes the session merge-only`, async ($, on) => {
    expect(MERGE_ONLY_MARKER.test(PAYLOAD(indent))).toBe(true)
    const seen = await begin($, on, PAYLOAD(indent))
    expect(reports(seen)).toHaveLength(1)
    expect(ticketOf(seen)).toMatchObject({ status: 'In review', assignee: 'someone' })
    expect(moves(seen)).toEqual([])
  })
}

const START = 'Tick-it session s_abc12345: work on TCK-151 in acme/web-app.'

for (const [name, text] of [
  ['mid-line in a sentence', `${START}\nThe marker reads ${MARKER}`],
  ['followed by more words', `${START}\n${MARKER} is the marker.`],
  ['after a quote mark', `${START}\n> ${MARKER}`],
  ['absent', `${START}\nSaved card picker in checkout`],
] as const) {
  test(`a start message with the marker ${name} is a build session`, async ($, on) => {
    expect(MERGE_ONLY_MARKER.test(text)).toBe(false)
    const seen = await begin($, on, text)
    expect(ticketOf(seen)?.status).toBe('In progress')
    expect(moves(seen).map(c => c.args.status)).toEqual(['In progress'])
  })
}

test('a message with the marker and no start line takes no ticket', async ($, on) => {
  const seen = await begin($, on, `Merge main in.\n${MARKER}`)
  expect(ticketOf(seen)).toMatchObject({ status: 'In review', assignee: 'someone' })
  expect(moves(seen)).toEqual([])
  expect(reports(seen)).toEqual([])
})

test('a session recognised by the marker stops with time-limit once the merge-only limit has passed since the last typed prompt', async ($, on) => {
  const seen = await begin($, on, SERVER_MERGE_ONLY_MESSAGE)
  const stops = () => reports(seen).filter(r => r.stop !== undefined)
  seen.advance(LIMITS.mergeOnlyMs - 60_000)
  await $.turn.complete(finishTurn(undefined, 'Still merging.'))
  expect(stops()).toEqual([])
  seen.advance(2 * 60_000)
  await $.turn.complete(finishTurn(undefined, 'Still merging.'))
  // The time-limit stop is the only one, and nothing follows it.
  expect(reports(seen).at(-1)).toMatchObject({ status: 'stopped', stop: { code: 'time-limit' } })
  expect(stops()).toMatchObject([{ status: 'stopped', stop: { code: 'time-limit' }, needsHuman: { kind: 'session-stopped' } }])
})
