// Claude taking a ticket from a folder above its checkouts, in no repository (TCK-160).
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { BAND, engine, finishTurn, start } from './helpers'
import type { Workspace } from './helpers'

const WEB = '/work/web-app'
const SKILL = '---\nname: principal\n---\nCheck the tests prove each decision.'

const world = (on: On, cwd: string, checkouts: string[] = [WEB, '/work/other']) => {
  const all: Workspace['checkouts'] = {
    [WEB]: { origin: 'git@github.com:acme/web-app.git\n', head: 'ab12'.repeat(10), changed: ['app/a.ts'], skills: { '.tick-it/skills/principal/SKILL.md': SKILL } },
    '/work/other': { origin: 'git@github.com:acme/other.git\n', head: 'bb22'.repeat(10), changed: [], skills: {} },
    '/work/new': { origin: '', head: 'cc33'.repeat(10), changed: [], skills: {} },
  }
  const workspace: Workspace = { cwd, root: '/work', checkouts: Object.fromEntries(checkouts.map(path => [path, all[path]!])) }
  return engine(on, { lines: 4, changed: ['app/a.ts'], alsoServes: 'acme/other', workspace })
}
const update = (id: string, change: Record<string, unknown>) => ({ tool: 'mcp__Tick-It__update_ticket', tool_use_id: id, repository: 'acme/web-app', key: 'TCK-147', ...change }) as never
const TAKE = update('tu-1', { status: 'In progress', assignee: 'me' })

test('from a folder above the checkouts the ticket is taken, shown and stewarded in its own checkout', async ($, on) => {
  const seen = world(on, '/work')
  await start($)
  const taken = await $.tool.call(TAKE)
  const context = 'context' in taken ? (taken.context ?? []) : []
  expect(context[0]).toBe('tick-it: TCK-147 is yours.')
  expect(context[1]).toContain('Timeouts fall back to unvalidated')
  const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND })
  expect(await band.find({ type: 'Text', text: 'TCK-147' })).toBeDefined()
  await band.unmount()

  await $.tool.call(update('tu-2', { status: 'In review' }))
  await $.turn.complete(finishTurn(undefined, 'Done.'))
  expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
  expect(seen.spawned.map(a => a.cwd)).toEqual([WEB])
})

for (const [where, cwd, checkouts] of [
  ['above the checkouts with none of that repository', '/work', ['/work/other']],
  ['inside another repository’s checkout', '/work/other', [WEB, '/work/other']],
  ['inside a new repository with no origin', '/work/new', [WEB, '/work/new']],
] as const) {
  test(`${where}, the call is let through and nothing is taken`, async ($, on) => {
    const seen = world(on, cwd, [...checkouts])
    await start($)
    const calls = seen.ticketCalls.length
    const ran = await $.tool.call(TAKE)
    expect(ran).toMatchObject({ result: 'ok' })
    expect('context' in ran ? ran.context : undefined).toBeUndefined()
    expect(seen.ticketCalls.length).toBe(calls)
    const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND })
    expect(await band.find({ type: 'Text', text: 'TCK-147' })).toBeUndefined()
    await band.unmount()
  })
}

test('a take Tick-it refuses from above the checkouts holds no repository, so the next one is judged afresh', async ($, on) => {
  const seen = world(on, '/work')
  await start($)
  const ran = await $.tool.call(update('tu-1', { key: 'TCK-999', status: 'In progress', assignee: 'me' }))
  expect('context' in ran ? ran.context : undefined).toBeUndefined()
  const taken = await $.tool.call(TAKE)
  expect('context' in taken ? taken.context?.[0] : '').toBe('tick-it: TCK-147 is yours.')
  expect(seen.server.find(t => t.key === 'TCK-147')?.status).toBe('In progress')
})
