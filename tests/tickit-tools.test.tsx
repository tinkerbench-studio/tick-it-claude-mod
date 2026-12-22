// Tick-it's tools under every name a session gives them (TCK-161).
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { BAND, engine, finishTurn, start, PRINCIPAL_ONLY } from './helpers'

const ID = '2d5c2c0f-a406-4aec-82f0-9378724d470d'
const SERVERS = ['Tick_It', 'Tick-It', 'claude_ai_Tick_It', 'plugin_tick-it_tickit', ID]
const OWN = ['record_runs', 'report_session', 'report_review_agents']

/** The session's tools: the server's, `names` of them. */
const listing = (on: On, server: string, names: string[]) => on('tool.list', () => ({ value: names.map(name => ({ name: `mcp__${server}__${name}`, description: name, mcp: true })) }))
const update = (server: string, id: string, change: Record<string, unknown>) => ({ tool: `mcp__${server}__update_ticket`, tool_use_id: id, repository: 'acme/web-app', key: 'TCK-147', ...change }) as never

for (const server of SERVERS) {
  test(`a ticket Claude takes through mcp__${server}__update_ticket is taken, shown in the band and stewarded`, async ($, on) => {
    const seen = engine(on, { lines: 12 }, true, PRINCIPAL_ONLY)
    listing(on, server, ['update_ticket', ...OWN])
    await start($)
    const taken = await $.tool.call(update(server, 'tu-1', { status: 'In progress', assignee: 'me' }))
    const context = 'context' in taken ? (taken.context ?? []) : []
    expect(context[0]).toBe('tick-it: TCK-147 is yours.')
    expect(context[1]).toContain('Timeouts fall back to unvalidated')
    const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND })
    expect(await band.find({ type: 'Text', text: 'TCK-147' })).toBeDefined()
    await band.unmount()
    await $.tool.call(update(server, 'tu-2', { status: 'In review' }))
    await $.turn.complete(finishTurn(undefined, 'Done.'))
    expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
  })

  test(`the guard refuses Claude the mod's own tools on ${server}`, async ($, on) => {
    engine(on, { lines: 12 })
    listing(on, server, ['update_ticket', ...OWN])
    await start($)
    for (const tool of OWN) expect((await $.tool.check({ tool: `mcp__${server}__${tool}`, input: {} })).decision).toBe('deny')
  })
}

test('update_ticket on a server that is not Tick-it is left alone, whichever of its tools share a name', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  listing(on, 'tracker', ['update_ticket', 'record_runs'])
  on('tool.check', () => ({ decision: 'allow' as const }))
  await start($)
  const calls = seen.ticketCalls.length
  const ran = await $.tool.call(update('tracker', 'tu-1', { status: 'In progress', assignee: 'me' }))
  expect('context' in ran ? ran.context : undefined).toBeUndefined()
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.tool.check({ tool: 'mcp__tracker__record_runs', input: {} })).decision).toBe('allow')
})

test('a tool list that cannot be read leaves a server with no Tick-it in its name alone', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  on('tool.list', () => {
    throw new Error('no list')
  })
  await start($)
  const calls = seen.ticketCalls.length
  await $.tool.call(update(ID, 'tu-1', { status: 'In progress', assignee: 'me' }))
  expect(seen.ticketCalls.length).toBe(calls)
})
