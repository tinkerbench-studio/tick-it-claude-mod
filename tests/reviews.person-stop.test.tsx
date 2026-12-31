import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PANE, RUN, SKILLS, STARTED, engine, finishTurn, reports, start, typed } from './helpers'
import type { Net, Seen } from './helpers'

// TCM-219: a stop by a person (the pane's s) is never replaced by a stop of the mod.
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const PRINCIPAL = { '.tick-it/skills/principal/SKILL.md': SKILLS['.tick-it/skills/principal/SKILL.md'] ?? '' }
const TESTS = { '.tick-it/skills/tests/SKILL.md': '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.' }
const HEAD = 'ab12'.repeat(10)
const UNSEEN = 'head 1234567 is one no review has seen. Run the review skills on it and record the round with record_runs.'
const BEHIND = 'Tick-it refused the done report: the open pull request conflicts with main or is behind it. Nothing was written.'

type Diff = Parameters<typeof engine>[1]
type World = { seen: Seen; net: Net; diff: Diff; pr: { ci: string }; press: () => Promise<void>; again: () => Promise<void>; pass: () => Promise<void>; stored: () => Stored; when: (matches: () => boolean) => void }
type Stored = { phase?: string; byPerson?: boolean; note?: string } | undefined

/** Waits for what the timer's look does, which nothing awaits: however long that takes on a loaded machine, not a fixed time. */
const until = async (matches: () => boolean) => {
  for (let n = 0; n < 400 && !matches(); n++) await new Promise(resolve => setTimeout(resolve, 10))
}

/** TCK-143 taken in a session Tick-it started and moved to review, its round 1 started. `when` presses s once, at the first moment its test matches. */
const reviewing = async ($: Ctx, on: On, skills: Record<string, string> = PRINCIPAL, ci = 'success'): Promise<World> => {
  const kept = new Map<string, unknown>()
  const diff: Diff = { lines: 10, kept }
  const pr = { number: 12, state: 'open', draft: false, ci, behind: false, headSha: HEAD }
  const net: Net = { pullRequests: [pr] }
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  let matches: (() => boolean) | undefined
  let press: () => Promise<void> = async () => undefined
  const pressWhenMatched = async () => {
    if (matches?.() !== true) return
    matches = undefined
    await press()
  }
  // The mod reads the environment between its steps, as it writes an audit entry.
  on('env.get', async (_$, e) => {
    if (e.name === 'TICK_IT_LOG_FILE') await pressWhenMatched()
    return { value: e.name === 'HOME' ? '/home/me' : undefined }
  })
  const seen = engine(on, diff, true, skills, net)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  press = () => ui.press({ key: 'stop-stewarding' })
  const pass = async () => {
    for (const one of waits.splice(0)) one()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  const stored = () => (kept.get('resume-state') as { steward?: Stored } | undefined)?.steward
  return { seen, net, diff, pr, press: () => press(), again: () => ui.press({ key: 'review-again' }), pass, stored, when: m => void (matches = m) }
}

const audited = (seen: Seen, text: string) => () => [...seen.audit.files.values()].some(f => f.text.includes(text))
const stopCodes = (seen: Seen) => reports(seen).flatMap(r => (r.stop === undefined ? [] : [(r.stop as { code: string }).code]))
const personsStop = { phase: 'stopped', byPerson: true, note: expect.stringMatching(/^Stopped after round \d; TCK-143 stays In review\.$/) }

// Each stop of the mod, with s pressed at the last point before it writes: `arrange` leads there and answers what shows the stop was reached.
const STOPS: [string, ($: Ctx, on: On) => Promise<{ world: World; reached: () => boolean }>][] = [
  ['no reviewer could be started after the CI wait', async ($, on) => {
    const world = await reviewing($, on, TESTS, 'pending')
    world.diff.refuse = () => 'no room'
    world.when(audited(world.seen, 'spawn-refused'))
    world.pr.ci = 'success'
    await world.pass()
    await until(audited(world.seen, 'spawn-refused'))
    // The refused write has no sign of its own: it is the next thing after that entry, with no call out before it.
    await new Promise(resolve => setTimeout(resolve, 100))
    return { world, reached: audited(world.seen, 'spawn-refused') }
  }],
  ['the CI wait reaching its time limit', async ($, on) => {
    const world = await reviewing($, on, TESTS, 'pending')
    world.when(audited(world.seen, 'stopped-ci-pending'))
    world.seen.advance(60 * 60_000)
    await world.pass()
    // The toast follows the write of the steward, refused or not.
    const told = () => world.seen.toasts.some(t => t.includes('is not reviewed'))
    await until(told)
    return { world, reached: () => told() && audited(world.seen, 'stopped-ci-pending')() }
  }],
  ['a repeated unseen-head answer', async ($, on) => {
    const world = await reviewing($, on)
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    world.net.reportAnswers = [{ instructions: [UNSEEN] }, {}]
    await $.turn.complete(finishTurn(undefined, 'Merged main and pushed.'))
    expect(world.seen.spawned).toHaveLength(2)
    // s is pressed while a report is on its way, and its answer is the same one for the same head.
    let pressed = false
    world.net.during = (tool, args) => {
      if (pressed || tool !== 'report_session' || args.status === 'stopped') return undefined
      pressed = true
      world.net.reportAnswers = [{ instructions: [UNSEEN] }]
      return world.press()
    }
    await $.turn.complete(finishTurn(undefined, 'Nothing changed.'))
    // It is not acted on, so no round follows it.
    return { world, reached: () => pressed && world.seen.spawned.length === 2 }
  }],
  ['a repeated refused done', async ($, on) => {
    const world = await reviewing($, on)
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    world.net.doneRefusal = BEHIND
    await $.turn.complete(finishTurn(undefined, 'Pushed.'))
    await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
    Object.assign(world.seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: 'Its latest session (s_abc12345) is reviewing, not done.' } })
    let pressed = false
    world.net.during = (tool, args) => {
      if (pressed || tool !== 'report_session' || args.status !== 'done') return undefined
      pressed = true
      return world.press()
    }
    await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
    return { world, reached: () => pressed }
  }],
  ['a held clean ticket', async ($, on) => {
    const world = await reviewing($, on)
    Object.assign(world.seen.server.find(t => t.key === 'TCK-143') ?? {}, { reviewState: { heldBack: 'No review has been recorded' } })
    let pressed = false
    world.when(() => (pressed ||= audited(world.seen, 'stopped-held-back')()))
    await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
    return { world, reached: () => pressed }
  }],
  // The stop reported for s holds the mod's prompts, and no resume is asked here: the three in a row that change nothing never come.
  ['Tick-it handing a next step at every turn end, as for the prompt-loop stop', async ($, on) => {
    const world = await reviewing($, on)
    world.net.skip = 30_000 // the gaps the mod leaves between its own prompts pass
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
    await world.press()
    const before = world.seen.submitted.length
    for (let n = 1; n <= 5; n++) {
      world.net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.` }]
      await $.turn.complete(finishTurn(undefined, `Nothing has changed ${n}.`))
    }
    return { world, reached: () => world.seen.submitted.length === before }
  }],
]

for (const [name, arrange] of STOPS) {
  test(`after s, ${name} leaves the person's stop as it was and reports no other stop`, async ($, on) => {
    const { world, reached } = await arrange($, on)
    expect(reached()).toBe(true)
    expect(world.stored()).toMatchObject(personsStop)
    expect(stopCodes(world.seen)).toEqual(['person-stopped'])
  })
}

test('a backstop stop after s leaves the steward’s byPerson and note as they were', async ($, on) => {
  const world = await reviewing($, on)
  await world.press()
  const before = world.stored()
  expect(before).toMatchObject(personsStop)
  world.net.reportAnswers = [{ halt: true }]
  await $.turn.complete(finishTurn(undefined, 'Turn 1.'))
  expect(stopCodes(world.seen)).toContain('halted')
  expect(world.stored()).toMatchObject({ byPerson: true, note: before?.note })
})

test('a resume Tick-it asks for after s submits its next step, and no other stop follows', async ($, on) => {
  const world = await reviewing($, on)
  world.net.skip = 30_000
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await world.press()
  world.net.reportAnswers = [{ resume: true, waitingOn: 'session', next: 'Do the thing.' }]
  await $.turn.complete(finishTurn(undefined, 'Left it.'))
  expect(world.seen.submitted.at(-1)).toContain('Do the thing.')
  const before = world.seen.submitted.length
  for (let n = 1; n <= 5; n++) {
    world.net.reportAnswers = [{ waitingOn: 'session', next: `Do thing ${n}.` }]
    await $.turn.complete(finishTurn(undefined, `Nothing has changed ${n}.`))
  }
  expect(world.seen.submitted).toHaveLength(before)
  expect(stopCodes(world.seen).filter(c => c !== 'person-stopped')).toEqual([])
  expect(world.stored()).toMatchObject({ phase: 'stopped', byPerson: true })
})

test('r starts a round after a person’s stop', async ($, on) => {
  const world = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await world.press()
  await world.again()
  await $.turn.complete(finishTurn(undefined, 'Nothing to fix.'))
  await $.turn.complete(finishTurn(undefined, 'Nothing to fix.'))
  expect(world.seen.spawned).toHaveLength(2)
  expect(world.stored()?.byPerson).toBeUndefined()
})

// What a person asks for a review again with: each starts a round, and one that cannot start says why in a stop of its own.
const AGAIN: [string, ($: Ctx) => Promise<unknown>][] = [
  ['/tick-it steward', async $ => $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })],
  ['/tick-it done', async $ => {
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  }],
  ['Claude’s own move to In review', async $ => {
    await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
    await $.tool.call({ tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-review', repository: 'acme/web-app', key: 'TCK-143', status: 'In review' } as never)
    await $.turn.complete(finishTurn(undefined, 'Built.'))
  }],
]

for (const [name, ask] of AGAIN) {
  test(`${name} starts a round after a person’s stop`, async ($, on) => {
    const world = await reviewing($, on)
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
    await world.press()
    await $.turn.complete(finishTurn(undefined, 'Left it.'))
    await ask($)
    expect(world.seen.spawned).toHaveLength(2)
    expect(world.stored()).toMatchObject({ phase: 'reviewing' })
    expect(world.stored()?.byPerson).toBeUndefined()
  })

  test(`${name} after a person’s stop, when no round can start, stops with its own reason`, async ($, on) => {
    const world = await reviewing($, on)
    await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
    await world.press()
    await $.turn.complete(finishTurn(undefined, 'Left it.'))
    world.diff.dirty = true
    await ask($)
    expect(world.seen.spawned).toHaveLength(1)
    expect(world.stored()).toMatchObject({ phase: 'stopped', note: expect.stringContaining('uncommitted') })
    expect(world.stored()?.byPerson).toBeUndefined()
  })
}

test('a person’s stop pressed as Tick-it asks for a review is not restarted by the mod’s own round', async ($, on) => {
  const world = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  let pressed = false
  world.net.during = (tool, args) => {
    if (pressed || tool !== 'report_session' || args.status === 'stopped') return undefined
    pressed = true
    world.net.reportAnswers = [{ instructions: [UNSEEN] }]
    return world.press()
  }
  await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-143' })
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  await $.turn.complete(finishTurn(undefined, 'Merged main.'))
  expect(pressed).toBe(true)
  expect(world.seen.spawned).toHaveLength(2)
  expect(world.stored()).toMatchObject(personsStop)
})

/** s pressed on TCK-143's review, the fix turn ended, and TCK-147 taken. */
const another = async ($: Ctx, on: On) => {
  const world = await reviewing($, on)
  await $.turn.complete(finishTurn('agent-1', 'BLOCKING: hooks/a.ts:1 wrong'))
  await world.press()
  await $.turn.complete(finishTurn(undefined, 'Left it.'))
  world.net.timeline = []
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  return world
}

test('a person’s stop on one ticket does not keep the mod from stopping another', async ($, on) => {
  const world = await another($, on)
  world.diff.dirty = true
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(world.stored()).toMatchObject({ ticket: 'TCK-147', phase: 'stopped', note: expect.stringContaining('uncommitted') })
})

test('a person’s stop on one ticket does not keep a reviewer of another from being run', async ($, on) => {
  const world = await another($, on)
  Object.assign(world.seen.server.find(t => t.key === 'TCK-147') ?? {}, { status: 'In review' })
  await $.tool.call({ tool: 'mcp__tick-it__rerun_reviewer', tool_use_id: 'tu-r', skill: 'principal' } as never)
  expect(world.seen.spawned.map(s => s.description)).toContain('tick-it review: principal on TCK-147, round 1')
})
