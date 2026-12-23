import { expect, test } from 'claude-code/testing'

import { MAX_MEMORIES_USED, NAME_MEMORIES_TOOL, memoriesKey } from '../hooks/state'
import { SKILLS, engine, finishTurn, reports, start, STARTED, typed } from './helpers'
import type { Seen } from './helpers'

/** A turn end a minute on: a working report sooner than that is held back. */
const endTurn = async ($: { turn: { complete: (e: never) => Promise<unknown> } }, seen: Seen) => {
  seen.advance(60_000)
  await $.turn.complete(finishTurn(undefined, 'Built it.') as never)
}
const name = ($: { tool: { call: (e: never) => Promise<unknown> } }, memories: unknown) =>
  $.tool.call({ tool: NAME_MEMORIES_TOOL, tool_use_id: 'tu-mem', memories } as never) as Promise<{ result?: string }>
/** Each timer the mod sets (the heartbeat) stays pending. */
const timers = (on: Parameters<typeof engine>[0]) => on('clock.every', () => new Promise<{ value: undefined }>(() => undefined) as never)
const taken = async ($: Parameters<typeof start>[0] & { prompt: { submit: (e: never) => Promise<unknown> } }) => {
  await start($)
  await $.prompt.submit(typed(STARTED) as never)
}

test('session start registers the tool a taken session names its memories with (TCM-197)', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await start($)
  expect(seen.tools.find(t => t.name === 'name_memories')?.inputSchema).toMatchObject({ properties: { memories: { type: 'array' } }, required: ['memories'] })
})

test('the memories a taken session names are sent as memoriesUsed on the report the mod makes, each once', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await taken($)
  const before = reports(seen).length
  expect((await name($, ['M-3', 'm-12', 'M-3'])).result).toContain('M-3, M-12')
  await name($, ['M-7'])
  await endTurn($, seen)
  const sent = reports(seen).slice(before)
  expect(sent.length).toBeGreaterThan(0)
  for (const report of sent) expect(report.memoriesUsed).toEqual(['M-3', 'M-12', 'M-7'])
})

test('the report of a move to In review carries the memories named before it', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await taken($)
  await name($, ['M-3'])
  const before = reports(seen).length
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-151', status: 'In review' } as never)
  expect(reports(seen).slice(before).find(r => r.status === 'reviewing')?.memoriesUsed).toEqual(['M-3'])
})

test('a report Tick-it does not take loses no memory: the next one sends them again', async ($, on) => {
  timers(on)
  const net = { reportFails: 0 }
  const seen = engine(on, { lines: 10 }, true, SKILLS, net)
  await taken($)
  await name($, ['M-3'])
  net.reportFails = 1
  await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-151', status: 'In review' } as never)
  const before = reports(seen).length
  await endTurn($, seen)
  const sent = reports(seen).slice(before)
  expect(sent.length).toBeGreaterThan(0)
  expect(sent[0]?.memoriesUsed).toEqual(['M-3'])
})

test('a report of a session that named no memory has no memoriesUsed, and another session’s names are left out', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10, stored: { [memoriesKey('s_other999')]: ['M-9'] } }, true, SKILLS)
  await taken($)
  await endTurn($, seen)
  expect(reports(seen).length).toBeGreaterThan(0)
  for (const report of reports(seen)) expect(report).not.toHaveProperty('memoriesUsed')
})

test('names a session saved before a resume are still sent', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10, stored: { [memoriesKey('s_abc12345')]: ['M-4'] } }, true, SKILLS)
  await taken($)
  await endTurn($, seen)
  expect(reports(seen).at(-1)?.memoriesUsed).toEqual(['M-4'])
})

test('what is not an M-id is left out and said, and no more than report_session takes are kept', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await taken($)
  expect((await name($, ['the cache one', 'M-0'])).result).toContain('Nothing kept')
  expect((await name($, 'M-3')).result).toContain('Nothing kept')
  expect((await name($, ['M-1', 'memory 2'])).result).toContain('Left out, not an M-id: MEMORY 2')
  const many = Array.from({ length: MAX_MEMORIES_USED }, (_, i) => `M-${i + 2}`)
  expect((await name($, many)).result).toContain(`Left out, over ${MAX_MEMORIES_USED}: M-${MAX_MEMORIES_USED + 1}`)
  await endTurn($, seen)
  const sent = reports(seen).at(-1)?.memoriesUsed as string[]
  expect(sent).toHaveLength(MAX_MEMORIES_USED)
  expect(sent[0]).toBe('M-1')
})

test('with no Tick-it session the tool says nothing is kept', async ($, on) => {
  timers(on)
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  await start($)
  expect((await name($, ['M-3'])).result).toContain('no Tick-it session')
  expect(reports(seen)).toHaveLength(0)
})
