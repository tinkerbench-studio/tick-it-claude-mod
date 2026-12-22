import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { brief } from '../hooks/register'
import { BAND, MERGE_ONLY, RUN, COMPOSE, SKILLS, engine, finishTurn, start, STARTED, typed, reports, UI_FILES, DESIGN_CONFIG, DESIGN_CHECKLIST } from './helpers'
import type { Workspace } from './helpers'

test('Claude taking a ticket itself is /tick-it take: the brief, then progress to its session, then the review agents', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  const taken = await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  const context = 'context' in taken ? (taken.context ?? []) : []
  expect(context[0]).toBe('tick-it: TCK-147 is yours.')
  expect(context[1]).toContain('Timeouts fall back to unvalidated')
  const composed = await $.prompt.compose(COMPOSE)
  expect(composed.sections.some(s => s.id === 'tick-it:brief' && s.text.includes('TCK-147'))).toBe(true)
  await $.turn.complete(finishTurn(undefined, 'Wrapped the client.'))
  expect(reports(seen).at(-1)).toMatchObject({ session: 's_taken12345', status: 'working', summary: 'Wrapped the client.' })
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/web-app', key: 'TCK-147', status: 'In review' } as never)
  await $.turn.complete(finishTurn(undefined, 'Done.'))
  expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
})

test('Claude taking a ticket in another repository is left alone', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  await start($)
  const calls = seen.ticketCalls.length
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/other', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief')).toBe(false)
})

test('a ticket Claude moved to In review where the hook did not see it is stewarded when the turn ends', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  // Moved on Tick-it with no tool.call the mod heard.
  seen.server.find(t => t.key === 'TCK-147')!.status = 'In review'
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(seen.ticketCalls.filter(c => c.tool === 'update_ticket').at(-1)?.args).toMatchObject({ key: 'TCK-147', status: 'In review', changedLines: 12 })
  expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
})

test('a UI change moved to In review where the hook did not see it is refused at the turn end, and Claude is told what is missing', async ($, on) => {
  const seen = engine(on, { lines: 12, numstatZ: UI_FILES }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }, { config: DESIGN_CONFIG })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  seen.server.find(t => t.key === 'TCK-147')!.status = 'In review'
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(seen.spawned).toEqual([])
  expect(seen.submitted.some(t => t.includes('changes the UI') && t.includes('has no confirmed picture in Tick-it'))).toBe(true)
  // The same refusal at the next turn end is not sent again.
  const sent = seen.submitted.length
  await $.turn.complete(finishTurn(undefined, 'Still no pictures.'))
  expect(seen.submitted.length).toBe(sent)
})

test('Claude moving another ticket, or its own somewhere else, is left alone', async ($, on) => {
  const seen = engine(on, { lines: 40 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.prompt.submit(typed(STARTED))
  const calls = seen.ticketCalls.length
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In review' } as never)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/web-app', key: 'TCK-151', title: 'Saved cards' } as never)
  expect(seen.ticketCalls.length).toBe(calls)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(seen.spawned).toEqual([])
})

const takeBrief = async ($: Parameters<typeof start>[0] & { tool: { call: (e: never) => Promise<unknown> }; prompt: { compose: (e: never) => Promise<{ sections: { id: string; text: string }[] }> } }) => {
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  return (await $.prompt.compose(COMPOSE as never)).sections.find(s => s.id === 'tick-it:brief')?.text ?? ''
}

test("the brief a taken ticket gets carries the repository's design.checklist, fetched from Tick-it, when it touches its design.uiPaths", async ($, on) => {
  const mine = engine(on, { lines: 12 }, true, {}, { config: DESIGN_CONFIG })
  mine.server.find(t => t.key === 'TCK-147')!.acceptance = ['Edit apps/web/src/pages.tsx']
  await start($)
  const brief = await takeBrief($ as never)
  expect(brief.match(/^- UI evidence: /gm)).toHaveLength(DESIGN_CHECKLIST.length)
  for (const line of DESIGN_CHECKLIST) expect(brief).toContain(`- ${line}`)
  expect(brief).toContain("deliver them as this repository's design workflow (docs/design-system.md) and its ux-evidence review skill describe")
  expect(brief).not.toMatch(/drawing-board|canvas-sync/)
})

test("a ticket gets no checklist when it touches none of the repository's design.uiPaths, or the repository sets no checklist", async ($, on) => {
  const set = engine(on, { lines: 12 }, true, {}, { config: [{ branch: 'main', design: { uiPaths: ['src/ui/**'], checklist: DESIGN_CHECKLIST } }] })
  set.server.find(t => t.key === 'TCK-147')!.acceptance = ['Edit apps/web/src/pages.tsx']
  await start($)
  expect(await takeBrief($ as never)).not.toContain('UI evidence')
})

test('with no design section, the brief of a ticket naming any page or story carries no checklist: the mod has none of its own', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  seen.server.find(t => t.key === 'TCK-147')!.acceptance = ['Edit apps/web/src/pages.tsx', 'Add a state to components.stories.tsx']
  await start($)
  expect(await takeBrief($ as never)).not.toContain('UI evidence')
})

test('Claude moving a same-key ticket of another repository to In review leaves the taken ticket alone', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  const calls = seen.ticketCalls.length
  const ran = await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/other', key: 'TCK-147', status: 'In review' } as never)
  expect(ran).not.toHaveProperty('deny')
  expect(seen.server.find(t => t.key === 'TCK-147')?.status).toBe('In progress')
  expect(seen.ticketCalls.slice(calls).map(c => c.tool)).not.toContain('link_pull_request')
  // The call goes on as Claude made it (the test harness runs no real call): the mod sends no update_ticket of its own, with changed lines or a pull request.
  expect(seen.ticketCalls.slice(calls).filter(c => c.tool === 'update_ticket')).toEqual([])
  const reported = reports(seen).length
  expect(seen.ticketCalls.slice(calls).filter(c => c.tool === 'report_session')).toEqual([])
  await $.turn.complete(finishTurn(undefined, 'Done.'))
  // The turn-end heartbeat is 'working'; nothing for the taken ticket says reviewing, done or stopped.
  expect(reports(seen).slice(reported).filter(r => r.status !== 'working')).toEqual([])
  expect(seen.ticketCalls.slice(calls).filter(c => c.tool === 'update_ticket' || c.tool === 'link_pull_request')).toEqual([])
  expect(seen.spawned).toEqual([])
})

test('Claude moving its ticket to In review with the repository in another letter case still finishes it', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' })
  await start($)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'Acme/Web-App', key: 'TCK-147', status: 'In review' } as never)
  await $.turn.complete(finishTurn(undefined, 'Done.'))
  expect(seen.ticketCalls.filter(c => c.tool === 'update_ticket').at(-1)?.args).toMatchObject({ key: 'TCK-147', status: 'In review', changedLines: 12 })
  expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
})

test('a merge-only message takes the ticket without moving its status or assignee, where a start line would move it back to In progress (TCK-97)', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  const ticket = seen.server.find(t => t.key === 'TCK-151')
  if (ticket !== undefined) ticket.status = 'In review'
  await start($)
  await $.prompt.submit(typed(MERGE_ONLY))
  expect(seen.server.find(t => t.key === 'TCK-151')).toMatchObject({ status: 'In review', assignee: null })
  expect(seen.ticketCalls.filter(c => c.tool === 'update_ticket')).toEqual([])
})

/** A shell in /work, which is in no repository, above the checkouts given (TCK-160). */
const above = (on: On, checkouts: string[] = ['web-app', 'other']) => {
  const shell: Workspace = {
    cwd: '/work',
    root: '/work',
    checkouts: Object.fromEntries(
      checkouts.map(name => [
        `/work/${name}`,
        { origin: `git@github.com:acme/${name}.git\n`, head: 'aa11'.repeat(10), changed: ['app/cards.ts'], skills: { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' } },
      ]),
    ),
  }
  return { seen: engine(on, { lines: 12, changed: ['app/cards.ts'], workspace: shell, alsoServes: 'acme/other' }), shell }
}

const TAKE = { tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' } as never

test('from a folder above the checkouts, Claude’s take gives the brief and the band, and In review starts round 1 in the checkout', async ($, on) => {
  const { seen } = above(on)
  await start($)
  const taken = (await $.tool.call(TAKE)) as { context?: string[] }
  expect(taken.context?.[0]).toBe('tick-it: TCK-147 is yours.')
  expect(taken.context?.[1]).toContain('Timeouts fall back to unvalidated')
  // The changed lines are in the line the band says while a turn runs (TCK-159).
  const band = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...BAND, props: { ...BAND.props, isWorking: true } })
  expect(await band.find({ key: 'ticket' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: /12 lines/ })).toBeDefined()
  await band.unmount()
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/web-app', key: 'TCK-147', status: 'In review' } as never)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  expect(seen.spawned.map(a => a.description)).toEqual(['tick-it review: principal on TCK-147, round 1'])
  expect(seen.spawned.map(a => a.cwd)).toEqual(['/work/web-app'])
})

// Two repositories can share a key prefix, and a finished stewarding of the same key would hide the repository the new take names.
test('after stewarding a ticket, the same key of another checkout below is taken in its own repository', async ($, on) => {
  const { seen } = above(on)
  await start($)
  await $.tool.call({ ...(TAKE as object), repository: 'acme/other' } as never)
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-2', repository: 'acme/other', key: 'TCK-147', status: 'In review' } as never)
  await $.turn.complete(finishTurn(undefined, 'Built it.'))
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  const reopened = seen.server.find(t => t.key === 'TCK-147')!
  expect(reopened.status).toBe('Done')
  reopened.status = 'Ready'
  const before = seen.ticketCalls.length
  const again = (await $.tool.call(TAKE)) as { context?: string[] }
  expect(again.context?.[0]).toBe('tick-it: TCK-147 is yours.')
  expect(seen.ticketCalls.slice(before).filter(c => c.tool === 'get_ticket').map(c => c.args.repository)).not.toContain('acme/other')
})

test('with no checkout of the repository below the folder, Claude’s take is let through and nothing is taken', async ($, on) => {
  const { seen } = above(on, ['other'])
  await start($)
  const calls = seen.ticketCalls.length
  const ran = (await $.tool.call(TAKE)) as { result?: unknown; context?: string[] }
  expect(ran.result).toBe('ok')
  expect(ran.context).toBeUndefined()
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief')).toBe(false)
})

test('from inside another repository’s checkout, Claude’s take of one beside it is left alone', async ($, on) => {
  const { seen, shell } = above(on)
  shell.cwd = '/work/other'
  await start($)
  const calls = seen.ticketCalls.length
  await $.tool.call(TAKE)
  expect(seen.ticketCalls.length).toBe(calls)
  expect((await $.prompt.compose(COMPOSE)).sections.some(s => s.id === 'tick-it:brief')).toBe(false)
})

test('with a ticket in hand, a take from above of another checkout’s ticket is left alone', async ($, on) => {
  const { seen } = above(on)
  await start($)
  await $.tool.call(TAKE)
  const calls = seen.ticketCalls.length
  await $.tool.call({ ...(TAKE as object), repository: 'acme/other', key: 'TCK-148' } as never)
  expect(seen.ticketCalls.length).toBe(calls)
})
