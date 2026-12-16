import { expect, test } from 'claude-code/testing'

import { preReviewLine } from '../hooks/register'
import { RUN, PRINCIPAL_ONLY, engine, start, finishTurn, UI_FILES, REQUIRED_COMMAND, REQUIRED_CONFIG } from './helpers'

const HEAD = 'ab12'.repeat(10)
const OTHER = 'cd34'.repeat(10)
const COPIES = { 'package.json': JSON.stringify({ scripts: { 'copies:check': 'node scripts/copies-check.mjs' } }), 'node_modules/.bin/npm': '' }
const NO_SCRIPT = { 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }), 'node_modules/.bin/npm': '' }
const NAMES = ['dark', 'light', 'phone'].flatMap(v => [`board-${v}`, `story-pages-buttons--plain-${v}`])
const REQUIRED = { touched: [{ kind: 'page', id: 'board', file: 'scripts/page-shots.mjs' }, { kind: 'story', id: 'pages-buttons--plain', file: 'a.stories.tsx' }], required: NAMES.map(name => ({ for: name.startsWith('board') ? 'board' : 'pages-buttons--plain', name })) }
const picture = (name: string) => ({ key: `acme/web-app/TCK-143/${name}.png`, name: `${name}.png` })
const COPIES_LINE = preReviewLine('npm run copies:check', HEAD)
const PICTURES_LINE = preReviewLine(REQUIRED_COMMAND.join(' '), HEAD)

/** Takes TCK-143 and moves it to review with /tick-it done: the first reviewer prompt is what the round sent. Moving HEAD between the move and the round is `after`. */
const review = async ($: Parameters<typeof start>[0], on: Parameters<typeof engine>[0], diff: Parameters<typeof engine>[1], files: Record<string, string>, extra: Parameters<typeof engine>[4] = {}) => {
  const seen = engine(on, diff, true, { ...PRINCIPAL_ONLY, ...files }, extra)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}

test('after a passing copies:check on head H the reviewer prompt for H carries its line, worded once in preReviewLine', async ($, on) => {
  const seen = await review($, on, { lines: 10, copies: { exitCode: 0, stdout: '', stderr: '' }, headNow: HEAD }, COPIES)
  expect(COPIES_LINE).toBe(`Pre-review check (npm run copies:check) passed on ${HEAD}: do not run it again.`)
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).toContain(COPIES_LINE)
})

test('a reviewer prompt for a different head than the one the check ran on carries no line', async ($, on) => {
  const diff = { lines: 10, copies: { exitCode: 0, stdout: '', stderr: '' }, headNow: HEAD }
  const seen = await review($, on, diff, COPIES)
  const first = seen.spawned.length
  expect(seen.spawned[0]?.prompt).toContain(COPIES_LINE)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: wrong'))
  diff.headNow = OTHER
  await $.turn.complete(finishTurn(undefined, 'Fixed.'))
  expect(seen.spawned.length).toBeGreaterThan(first)
  for (const s of seen.spawned.slice(first)) expect(s.prompt).not.toContain('Pre-review check')
})

test('a copies:check that cannot run gives no copies:check line', async ($, on) => {
  const seen = await review($, on, { lines: 10, copies: 'throw' as const, headNow: HEAD }, COPIES)
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).not.toContain('copies:check')
})

test('a copies:check that fails (the move is refused) gives no copies:check line', async ($, on) => {
  const seen = await review($, on, { lines: 10, copies: { exitCode: 1, stdout: 'hit', stderr: '' }, headNow: HEAD }, COPIES)
  expect(seen.spawned).toHaveLength(0)
  expect(seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'In review')).toBe(false)
})

test('a repository with no copies:check script gives no copies:check line', async ($, on) => {
  const seen = await review($, on, { lines: 10, headNow: HEAD }, NO_SCRIPT)
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).not.toContain('copies:check')
})

test('a repository with no package.json gives no copies:check line', async ($, on) => {
  const seen = await review($, on, { lines: 10, headNow: HEAD }, {})
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).not.toContain('copies:check')
})

const DESIGNED = { config: REQUIRED_CONFIG }
const ui = (required: unknown, pictures: string[]) => ({ lines: 10, numstatZ: UI_FILES, pictures: pictures.map(picture), required: { exitCode: 0, stdout: JSON.stringify(required), stderr: '' }, headNow: HEAD })

test('after requiredPictures reports nothing missing on head H the prompt for H carries its line', async ($, on) => {
  const seen = await review($, on, ui(REQUIRED, NAMES), {}, DESIGNED)
  expect(PICTURES_LINE).toBe(`Pre-review check (${REQUIRED_COMMAND.join(' ')}) passed on ${HEAD}: do not run it again.`)
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).toContain(PICTURES_LINE)
})

test('with pictures missing the move is refused and no line is added', async ($, on) => {
  const seen = await review($, on, ui(REQUIRED, NAMES.slice(1)), {}, DESIGNED)
  expect(seen.spawned).toHaveLength(0)
})

test('with no requiredPictures command no pictures line is added', async ($, on) => {
  const seen = await review($, on, { lines: 10, numstatZ: UI_FILES, pictures: [picture('a')], headNow: HEAD }, {}, { config: [{ branch: 'main', design: { uiPaths: ['apps/web/src/**'] } }] })
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).not.toContain('Pre-review check')
})

test('a change touching no UI path has not run the command, so no pictures line is added', async ($, on) => {
  const seen = await review($, on, { lines: 10, headNow: HEAD }, {}, DESIGNED)
  expect(seen.spawned.length).toBeGreaterThan(0)
  for (const s of seen.spawned) expect(s.prompt).not.toContain('Pre-review check')
})
