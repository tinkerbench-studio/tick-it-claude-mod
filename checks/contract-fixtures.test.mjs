import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
// tests/contract-fixtures.json is what Tick-it's CI checks against the server's tool schemas. These keep it complete: every tool the hooks call has a recorded call, and every answer belongs to a call.
const fixtures = JSON.parse(readFileSync(new URL('../tests/contract-fixtures.json', import.meta.url), 'utf8'))
const source = readdirSync(new URL('../hooks/', import.meta.url))
  .filter(f => f.endsWith('.ts') || f.endsWith('.tsx'))
  .map(f => readFileSync(new URL(`../hooks/${f}`, import.meta.url), 'utf8'))
  .join('\n')

test('every Tick-it tool the hooks call has a recorded call', () => {
  const called = new Set(fixtures.calls.map(c => c.tool))
  const named = [...source.matchAll(/(?:callTickit|sendTickit)\(\$, '([a-z_]+)'/g)].map(m => m[1])
  for (const constant of ['AGENTS_TOOL', 'RECORD_TOOL', 'REPORT_TOOL']) {
    const value = new RegExp(`${constant} = '([a-z_]+)'`).exec(source)?.[1]
    assert.ok(value, `${constant} not found`)
    named.push(value)
  }
  for (const tool of named) assert.ok(called.has(tool), `${tool} is called by the hooks but has no call in tests/contract-fixtures.json`)
})

test('every recorded answer is for a recorded call', () => {
  const called = new Set(fixtures.calls.map(c => c.tool))
  for (const a of fixtures.answers) assert.ok(called.has(a.tool), `${a.tool} has an answer but no call`)
})

test("the version sent with get_mod_config is the plugin's version, and the fixture records it", () => {
  const plugin = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'))
  const state = readFileSync(new URL('../hooks/state.ts', import.meta.url), 'utf8')
  assert.equal(/MOD_VERSION = '([^']+)'/.exec(state)?.[1], plugin.version)
  const call = fixtures.calls.find(c => c.tool === 'get_mod_config')
  assert.equal(call.args.modVersion, plugin.version)
})

test('the get_mod_config answer records notice, which the mod reads and shows', () => {
  const answer = fixtures.answers.find(a => a.tool === 'get_mod_config').answer
  assert.ok('notice' in answer, 'notice is missing from the get_mod_config answer')
  assert.match(source, /v\.notice/)
})

test('the get_mod_config answer records reviewRoundBound, which the mod reads, and the README no longer says it is left out', () => {
  const answer = fixtures.answers.find(a => a.tool === 'get_mod_config').answer
  assert.ok('reviewRoundBound' in answer, 'reviewRoundBound is missing from the get_mod_config answer')
  assert.match(source, /v\.reviewRoundBound/)
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.doesNotMatch(readme, /reviewRoundBound` is left out/)
})

test('the board is read slim and get_ticket names the parts it reads (a reply over 50,000 characters never reaches the mod)', () => {
  const lists = fixtures.calls.filter(c => c.tool === 'list_tickets')
  assert.ok(lists.length > 0)
  for (const c of lists) assert.equal(c.args.slim, true, 'list_tickets must be called with slim: true')
  const gets = fixtures.calls.filter(c => c.tool === 'get_ticket')
  assert.ok(gets.some(c => Array.isArray(c.args.include) && c.args.include.length === 0), 'get_ticket include: [] is not recorded')
  for (const c of gets) assert.ok(Array.isArray(c.args.include), 'every get_ticket call records include')
})

test("a record_runs run carries no repository: the repository is the call's own field", () => {
  const call = fixtures.calls.find(c => c.tool === 'record_runs')
  assert.ok(typeof call.args.repository === 'string')
  for (const run of call.args.runs) assert.ok(!('repository' in run), `${run.agentId} carries a repository of its own`)
  // tests/outbox.repositories.test.tsx cannot read the fixture: it holds the call's keys itself, which must be the fixture's.
  const hook = readFileSync(new URL('../tests/outbox.repositories.test.tsx', import.meta.url), 'utf8')
  const listed = JSON.parse(/FIXTURE_CALL_KEYS = (\[.*\])/.exec(hook)[1].replaceAll("'", '"'))
  assert.deepEqual([...listed].sort(), Object.keys(call.args).sort())
})

const stateSource = readFileSync(new URL('../hooks/state.ts', import.meta.url), 'utf8')
const stopCodes = () => {
  const block = /export const STOP_CODES = \{([\s\S]*?)\n\} as const/.exec(stateSource)
  assert.ok(block, 'STOP_CODES not found in hooks/state.ts')
  return [...block[1].matchAll(/: '([a-z-]+)',/g)].map(m => m[1])
}
/** Every regular expression hooks/state.ts exports, by name. */
const expressions = () => [...stateSource.matchAll(/^export const (\w+) = \/(.+)\/([a-z]*)$/gm)].map(([, name, body, flags]) => ({ name, source: new RegExp(body).source, flags }))

test('each stop code the hooks can send has exactly one stopped report_session call recorded', () => {
  const recorded = fixtures.calls.filter(c => c.tool === 'report_session' && c.args.status === 'stopped').map(c => c.args.stop?.code)
  assert.deepEqual([...recorded].sort(), [...stopCodes()].sort())
})

test('no hook writes a stop code as a bare string where it sends or compares one', () => {
  const codes = stopCodes()
  const written = [...source.matchAll(/(?:\bcode\??(?:\s*[!=]==|:)|(?:stopWith|stopByMod|checked)\([^'`)\n]*,)\s*'([a-z-]+)'/g)].map(m => m[1]).filter(c => codes.includes(c))
  assert.deepEqual(written, [], 'use STOP_CODES from hooks/state.ts')
})

test('report() and stopWith() take a stop code of the list', () => {
  assert.match(source, /export type StopReport = \{ code: StopCode;/)
  assert.match(source, /function stopWith\(\$: EngineInterface, code: StopCode,/)
  assert.match(source, /function stopByMod\(\$: EngineInterface, s: Steward, code: StopCode,/)
})

test('stopReview() takes the stop code and the need in every call, `null` for none', () => {
  assert.match(source, /export type StopWhy = \{ code: null; need: null \} \| \(Omit<StopReport, 'need'> & \{ need: NonNullable<StopReport\['need'\]> \| null \}\)/)
  assert.match(source, /function stopReview\(\$: EngineInterface, s: Omit<Steward, 'phase' \| 'note'> \| null, note: string, why: StopWhy,/)
})

test('every recorded start-line pattern is the source of an expression hooks/state.ts exports, used with the m flag', () => {
  const exported = new Map(expressions().map(e => [e.source, e.flags]))
  for (const entry of fixtures.sessionLines) {
    assert.ok(entry.patterns.length > 0, `${entry.kind} has no pattern`)
    for (const pattern of entry.patterns) assert.equal(exported.get(pattern), 'm', `${entry.kind}: ${pattern} is not an m-flagged expression of hooks/state.ts`)
  }
  assert.deepEqual([...new Set(fixtures.sessionLines.map(e => e.kind))].sort(), ['build', 'continue', 'merge-only', 'untracked'])
})

test('every start-line expression and the merge-only marker of hooks/state.ts is in an entry', () => {
  // A start line is one of the lines Tick-it opens a session with: an expression that reads "Tick-it session".
  const lines = expressions().filter(e => e.source.includes('Tick-it session'))
  assert.ok(lines.some(e => e.name === 'MERGE_ONLY_MARKER'), 'MERGE_ONLY_MARKER not found')
  const recorded = new Set(fixtures.sessionLines.flatMap(e => e.patterns))
  for (const e of lines) assert.ok(recorded.has(e.source), `${e.name} is in no sessionLines entry`)
})

test("the hook test's copy of sessionLines is the recorded one", () => {
  const hook = readFileSync(new URL('../tests/session-lines.test.tsx', import.meta.url), 'utf8')
  assert.deepEqual(JSON.parse(/FIXTURE_SESSION_LINES = (\[.*\])/.exec(hook)[1]), fixtures.sessionLines)
})
