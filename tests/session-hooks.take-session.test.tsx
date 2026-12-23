import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { RUN, COMPOSE, engine, finishTurn, reports, start, STARTED, typed } from './helpers'

/** What a take says it is (TCK-182): `session` on every take, the mod's own and Claude's. */

const UPDATE = 'mcp__plugin_tick-it_tickit__update_ticket'
const HELD = 'TCK-151 is already held by live session s_other99999, started by maddiecs84.'

/** The calls Claude made, as they reached Tick-it; each is answered with `session` when one is given. */
const claudeCalls = (on: On, session?: string) => {
  const calls: Record<string, unknown>[] = []
  on('tool.call', { tool: UPDATE }, (_$, e) => {
    calls.push({ ...(e as unknown as Record<string, unknown>) })
    return { result: [{ type: 'text', text: JSON.stringify(session === undefined ? {} : { session }) }] } as never
  })
  return calls
}

const claudeTakes = ($: { tool: { call: (e: never) => Promise<unknown> } }, key: string, over: Record<string, unknown> = {}) =>
  $.tool.call({ tool: UPDATE, tool_use_id: 'tu-take', repository: 'acme/web-app', key, status: 'In progress', assignee: 'me', ...over } as never)

const takes = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'update_ticket' && c.args.status === 'In progress').map(c => c.args)

test('the take of a session Tick-it started names the s_… id of its start message', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect(takes(seen)).toEqual([{ repository: 'acme/web-app', key: 'TCK-151', status: 'In progress', assignee: 'me', session: 's_abc12345' }])
})

test('the take of a session with no Tick-it session for the ticket sends null, and a later one the id that take was answered', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(takes(seen)).toEqual([{ repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me', session: null }])
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(takes(seen).at(-1)).toMatchObject({ session: 's_taken12345' })
})

test('a session started for one ticket takes another with null, and its own again with its start id', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(takes(seen).at(-1)).toMatchObject({ key: 'TCK-147', session: null })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  expect(takes(seen).at(-1)).toMatchObject({ key: 'TCK-151', session: 's_abc12345' })
  // TCK-151's session is the started one now: TCK-147's answered id is still the one it names.
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(takes(seen).at(-1)).toMatchObject({ key: 'TCK-147', session: 's_taken12345' })
})

test('a take Claude makes itself carries the started session’s id, whatever it gave', async ($, on) => {
  const calls = claudeCalls(on)
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await claudeTakes($ as never, 'TCK-151', { session: 's_other99999' })
  await claudeTakes($ as never, 'tck-151', { repository: 'Acme/Web-App', session: null })
  expect(calls.map(c => c.session)).toEqual(['s_abc12345', 's_abc12345'])
  expect(takes(seen)).toHaveLength(1)
})

test('once a later take is answered another session, takes name that one, not the started one', async ($, on) => {
  const calls = claudeCalls(on, 's_newer12345')
  const seen = engine(on, { lines: 0 })
  await start($)
  await $.prompt.submit(typed(STARTED))
  await claudeTakes($ as never, 'TCK-151')
  await claudeTakes($ as never, 'TCK-151')
  expect(calls.map(c => c.session)).toEqual(['s_abc12345', 's_newer12345'])
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  expect(takes(seen).at(-1)).toMatchObject({ session: 's_newer12345' })
})

test('a take Claude makes with no Tick-it session carries null, and one after the mod’s take carries the id that take was answered', async ($, on) => {
  const calls = claudeCalls(on)
  const seen = engine(on, { lines: 0 })
  await start($)
  // Another repository: the mod takes nothing, and has no session for that ticket.
  await claudeTakes($ as never, 'TCK-147', { repository: 'acme/other', session: 's_other99999' })
  expect(calls.at(-1)).toHaveProperty('session', null)
  expect(takes(seen)).toEqual([])
  await claudeTakes($ as never, 'TCK-147')
  expect(takes(seen).at(-1)).toMatchObject({ session: null })
  expect(calls.at(-1)).toMatchObject({ session: 's_taken12345' })
})

test('a take Claude makes of a ticket the mod does not take names the session an earlier one was answered', async ($, on) => {
  const calls = claudeCalls(on, 's_theirs1234')
  engine(on, { lines: 0 })
  await start($)
  await claudeTakes($ as never, 'TCK-147', { repository: 'acme/other' })
  await claudeTakes($ as never, 'TCK-147', { repository: 'acme/other' })
  expect(calls.map(c => c.session)).toEqual([null, 's_theirs1234'])
})

test('a start line the mod does not take still names its session on the take Claude makes', async ($, on) => {
  const calls = claudeCalls(on)
  const seen = engine(on, { lines: 0 })
  seen.origin = 'git@github.com:acme/other.git\n'
  await start($)
  await $.prompt.submit(typed(STARTED))
  await claudeTakes($ as never, 'TCK-151')
  expect(calls.map(c => c.session)).toEqual(['s_abc12345'])
})

test('a resumed session takes its ticket again with the id it had started', async ($, on) => {
  const calls = claudeCalls(on)
  engine(on, { lines: 0, stored: { 'started-session': { id: 's_saved12345', repository: 'acme/web-app', ticket: 'TCK-151', status: 'working', reportedAt: 0, claudeSession: 'session-1' } } })
  await start($)
  await claudeTakes($ as never, 'TCK-151', { repository: 'acme/web-app' })
  expect(calls.map(c => c.session)).toEqual(['s_saved12345'])
})

test('assignee alone is a take of a ticket In progress and carries the session; of a Ready one it is none, and goes as made', async ($, on) => {
  const calls = claudeCalls(on)
  engine(on, { lines: 0 })
  await start($)
  await claudeTakes($ as never, 'TCK-144', { status: undefined })
  await claudeTakes($ as never, 'TCK-143', { status: undefined })
  expect(calls[0]).toHaveProperty('session', null)
  expect(calls[1]).not.toHaveProperty('session')
})

test('a resize that also takes the ticket in hand carries the session', async ($, on) => {
  const calls = claudeCalls(on)
  engine(on, { lines: 0 })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await claudeTakes($ as never, 'TCK-147', { size: 'M' })
  expect(calls.map(c => c.session)).toEqual(['s_taken12345'])
})

test('a start line’s take refused because another session holds the ticket adopts no session, reports nothing and shows the refusal', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  const ticket = seen.server.find(t => t.key === 'TCK-151')!
  Object.assign(ticket, { refuseHold: HELD })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect(seen.contexts.join('\n')).toContain(`tick-it could not take TCK-151: Could not take TCK-151: ${HELD}`)
  await $.turn.complete(finishTurn(undefined, 'Stopped there.'))
  expect(reports(seen)).toEqual([])
  expect(seen.recorded).toEqual([])
  expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief')).toBe(false)
  expect(ticket).toMatchObject({ status: 'Ready', assignee: null })
})

test('/tick-it take refused because another session holds the ticket shows the refusal and reports nothing', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  Object.assign(seen.server.find(t => t.key === 'TCK-151')!, { refuseHold: HELD })
  await start($)
  const ran = await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  expect('text' in ran ? ran.text : '').toContain(HELD)
  await $.turn.complete(finishTurn(undefined, 'Stopped there.'))
  expect(reports(seen)).toEqual([])
})
