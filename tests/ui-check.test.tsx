import { expect, test } from 'claude-code/testing'

import { RUN, engine, start, STARTED, typed, finishReview, UI_FILES, BOARD_FILES, PIC, DESIGN_CONFIG, REQUIRED_COMMAND, REQUIRED_CONFIG } from './helpers'

/** The repository's design section, which the gate reads: without it nothing is a UI change. */
const DESIGNED = { config: DESIGN_CONFIG }

const inReview = (seen: ReturnType<typeof engine>) => seen.ticketCalls.some(c => c.tool === 'update_ticket' && c.args.status === 'In review')
const looked = (seen: ReturnType<typeof engine>) => seen.ticketCalls.filter(c => c.tool === 'list_screenshots')

test('a UI change whose ticket has no confirmed picture is refused, naming the upload steps and not saying to commit', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const moved = await finishReview($ as never)
  expect(moved.deny).toContain('TCK-151 has no confirmed picture in Tick-it')
  expect(moved.deny).toContain('mcp__tick-it__upload_pictures')
  expect(moved.deny).toContain('presign_screenshot_upload')
  expect(moved.deny).toContain('confirm_screenshot')
  // The repository's own workflow doc, never a tool or command of the mod's.
  expect(moved.deny).toContain("This repository's design workflow (docs/design-system.md) says how to make them")
  expect(moved.deny).toContain('rather than writing a screenshot script of your own')
  expect(moved.deny).not.toMatch(/drawing-board|npm run|storybook|design-canvas/i)
  expect(moved.deny).toContain('never committed')
  expect(moved.deny).not.toContain('docs/change-screenshots')
  expect(looked(seen)[0]?.args).toMatchObject({ repository: 'acme/web-app', ticket: 'TCK-151' })
  expect(inReview(seen)).toBe(false)
})

test('a UI change with a confirmed picture passes with no committed file and whatever the description says', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [PIC], gh: () => ({ exitCode: 1, stdout: '', stderr: 'no pull requests found' }) }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(inReview(seen)).toBe(true)
})

test('the gate runs no git or gh command to look for pictures', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [PIC] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  seen.processes.length = 0
  await finishReview($ as never)
  expect(seen.processes.filter(p => /ls-tree|ls-files|--ignored|body|change-screenshots|design-canvas/.test(p) && p !== 'git ls-files --others --exclude-standard -z')).toEqual([])
  // The only gh call left is the pull request number /tick-it done records, never its description.
  expect(seen.processes.filter(p => p.startsWith('gh ') && p !== 'gh pr view --json number')).toEqual([])
})

test('a canvas board change with no board-beside-story picture is refused, naming how to take and upload them', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: [PIC] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const moved = await finishReview($ as never)
  // The rule is the repository's design.pictures: its name glob and its why, said as given.
  expect(moved.deny).toContain('This branch changes design/canvas/boards/Board.map.json, so this repository asks for a picture named board-beside-story-*, and list_screenshots shows none.')
  expect(moved.deny).toContain('Run the board shots and copy each to board-beside-story-<Board>.png.')
  expect(moved.deny).not.toMatch(/drawing-board|npm run|design-canvas/i)
  expect(moved.deny).not.toContain('has no confirmed picture')
  expect(inReview(seen)).toBe(false)
})

test('a canvas board change passes when list_screenshots shows a board-beside-story picture', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: [PIC, { key: 'acme/web-app/TCK-151/abc', name: 'board-beside-story-Board.png' }] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(inReview(seen)).toBe(true)
})

test('a canvas board change whose pictures are not named board-beside-story is still refused', async ($, on) => {
  engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: [PIC, { key: 'acme/web-app/TCK-151/x', name: 'picker-side-by-side.png' }] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toContain('board-beside-story-*')
})

test('a change that touches no UI path is never refused for pictures and Tick-it is not asked', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: `1\t0\tapps/mcp/src/store.ts\0`, pictures: [] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(looked(seen)).toEqual([])
  expect(inReview(seen)).toBe(true)
})

/** A UI change whose gate cannot run: refused with the reason, and the ticket not moved. */
const refusedFor = async ($: Parameters<typeof start>[0], seen: ReturnType<typeof engine>, ...reasons: string[]) => {
  await start($)
  await $.prompt.submit(typed(STARTED))
  const moved = await finishReview($ as never)
  expect(moved.deny).toContain('TCK-151 cannot go to review: the UI evidence check could not run, because')
  for (const reason of reasons) expect(moved.deny).toContain(reason)
  expect(moved.deny).not.toContain('has no confirmed picture')
  expect(inReview(seen)).toBe(false)
}

const SAVED = '/home/u/.claude/projects/-repo/s1/tool-results/toolu_plugin_1.txt'
/** The two notes Claude Code 2.1.356 gives a plugin in place of a long reply. */
const persisted = (path: string) => `<persisted-output>\nOutput too large (82.4KB). Full output saved to: ${path}\n\nPreview (first 2KB):\n{"screenshots":[\n...\n</persisted-output>`
const overTokens = (path: string) => `Error: result (314,197 characters) exceeds maximum allowed tokens. Output has been saved to ${path}.\nFormat: JSON with schema: {screenshots: [{...}]}`

/** 150 confirmed pictures as list_screenshots answers them, a presigned URL on each; `last` names the 150th. */
const manyPictures = (last: string) =>
  JSON.stringify({
    screenshots: Array.from({ length: 150 }, (_, i) => {
      const name = i === 149 ? last : `page-${i}-before-after.png`
      return { key: `acme/web-app/TCK-151/${name}`, name, type: 'image/png', size: 1000, url: `https://store.example/${name}?X-Amz-Signature=${'a'.repeat(400)}` }
    }),
  })

for (const [kind, note] of [['persisted-output', persisted], ['token limit', overTokens]] as const) {
  test(`with 150 confirmed pictures behind the ${kind} note a change that has what it needs goes to review`, async ($, on) => {
    const answer = manyPictures('board-beside-story-Board.png')
    expect(answer.length).toBeGreaterThan(50_000)
    const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: { note: note(SAVED) }, files: { [SAVED]: answer } }, true, {}, DESIGNED)
    await start($)
    await $.prompt.submit(typed(STARTED))
    expect((await finishReview($ as never)).deny).toBeUndefined()
    expect(inReview(seen)).toBe(true)
  })

  test(`with 150 confirmed pictures behind the ${kind} note a missing board picture is still refused`, async ($, on) => {
    const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: { note: note(SAVED) }, files: { [SAVED]: manyPictures('page-149.png') } }, true, {}, DESIGNED)
    await start($)
    await $.prompt.submit(typed(STARTED))
    const moved = await finishReview($ as never)
    expect(moved.deny).toContain('asks for a picture named board-beside-story-*')
    expect(moved.deny).not.toContain('has no confirmed picture')
    expect(moved.deny).not.toContain('could not run')
    expect(inReview(seen)).toBe(false)
  })
}

// Each path, and where it leads once resolved: an answer waits at both, so a note that were followed would let the move through.
for (const [path, leadsTo] of [
  ['/etc/passwd', '/etc/passwd'],
  ['/home/u/.claude/projects/-repo/tool-results/../../secrets.json', '/home/u/.claude/projects/secrets.json'],
  ['tool-results/answer.txt', '/repo/tool-results/answer.txt'],
] as const) {
  test(`a saved-reply note naming ${path} is not read`, async ($, on) => {
    const answer = manyPictures('a.png')
    const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: { note: persisted(path) }, files: { [path]: answer, [leadsTo]: answer } }, true, {}, DESIGNED)
    await refusedFor($, seen, "the ticket's pictures could not be listed (list_screenshots)", 'too large for Claude Code to pass on whole')
  })
}

test('when the saved answer cannot be read the move is refused as too large', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: { note: overTokens(SAVED) } }, true, {}, DESIGNED)
  await refusedFor($, seen, "the ticket's pictures could not be listed (list_screenshots)", 'too large for Claude Code to pass on whole')
})

test('when list_screenshots answers with an error the move is refused, naming the reason', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: 'unreachable' }, true, {}, DESIGNED)
  await refusedFor($, seen, "the ticket's pictures could not be listed (list_screenshots)", 'Tick-it is down')
})

test('when Tick-it cannot be reached for list_screenshots the move is refused, naming the reason', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: 'throws' }, true, {}, DESIGNED)
  await refusedFor($, seen, "the ticket's pictures could not be listed (list_screenshots)", 'could not reach Tick-it')
})

test('when there is no token for list_screenshots the move is refused, naming the reason', async ($, on) => {
  const net: { connected?: boolean; config: unknown[] } = { config: DESIGN_CONFIG }
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [] }, true, {}, net)
  await start($)
  await $.prompt.submit(typed(STARTED))
  // The first answer holds the design; then the person is signed out.
  await finishReview($ as never)
  net.connected = false
  const moved = await finishReview($ as never)
  expect(moved.deny).toContain("the ticket's pictures could not be listed (list_screenshots)")
  expect(moved.deny).toContain('not connected to Tick-it')
  expect(moved.deny).not.toContain('has no confirmed picture')
  expect(inReview(seen)).toBe(false)
})

test('when list_screenshots answers with no list the move is refused, saying the answer could not be read', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: 'odd' }, true, {}, DESIGNED)
  await refusedFor($, seen, 'the answer from list_screenshots could not be read', 'it had no list of pictures')
})

test('when the design settings cannot be read and none was held the move is refused, naming why', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [PIC] }, true, {}, { instructions: 'unreachable' })
  await refusedFor($, seen, "the repository's design settings could not be read", 'Tick-it is down')
  expect(looked(seen)).toEqual([])
})

test('when git cannot list the changed files the move is refused, naming the reason', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [PIC], failDiff: true }, true, {}, DESIGNED)
  await refusedFor($, seen, 'git could not list the changed files', "git diff against the ticket's base failed")
  expect(looked(seen)).toEqual([])
})

test('a directory that is not a GitHub repository is not checked, even when git cannot list the changes', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [], failDiff: true, origin: 'ssh://example.com/x' }, true, {}, { instructions: 'unreachable' })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(looked(seen)).toEqual([])
})

test('/tick-it steward refuses a UI change with no pictures for the ticket being built', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const stewarded = (await $.command.run({ ...RUN, command: 'tick-it', args: 'steward TCK-151' })) as { text: string }
  expect(stewarded.text).toContain('has no confirmed picture in Tick-it')
  expect(inReview(seen)).toBe(false)
})

test('/tick-it done refuses a UI change with no pictures too, and the ticket stays taken', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [] }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const done = (await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })) as { text: string }
  expect(done.text).toContain('has no confirmed picture in Tick-it')
  expect(inReview(seen)).toBe(false)
})

test("the gate uses the repository's design.uiPaths: a path of theirs is checked", async ($, on) => {
  const config = [{ branch: 'main', design: { uiPaths: ['src/ui/**'] } }]
  const mine = engine(on, { lines: 5, numstatZ: `1\t0\tsrc/ui/menu.tsx\0`, pictures: [] }, true, {}, { config })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toContain('TCK-151 has no confirmed picture in Tick-it')
  expect(inReview(mine)).toBe(false)
})

test("the gate lets a path through that the repository's design.uiPaths does not list", async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [] }, true, {}, { config: [{ branch: 'main', design: { uiPaths: ['src/ui/**'] } }] })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(looked(seen)).toEqual([])
  expect(inReview(seen)).toBe(true)
})

test('a repository with no design section is never asked for pictures, and Tick-it is not asked for them', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: [] })
  await start($)
  await $.prompt.submit(typed(STARTED))
  expect((await finishReview($ as never)).deny).toBeUndefined()
  expect(looked(seen)).toEqual([])
  expect(inReview(seen)).toBe(true)
})

test('a design section with no picture rules asks for one picture of a UI change, and its refusal names no workflow it does not have', async ($, on) => {
  const seen = engine(on, { lines: 5, numstatZ: BOARD_FILES, pictures: [] }, true, {}, { config: [{ branch: 'main', design: { uiPaths: ['apps/web/src/**', 'design/**'] } }] })
  await start($)
  await $.prompt.submit(typed(STARTED))
  const moved = await finishReview($ as never)
  expect(moved.deny).toContain('TCK-151 has no confirmed picture in Tick-it')
  expect(moved.deny).toContain("This repository's ux-evidence review skill says what they show")
  expect(moved.deny).not.toContain('board-beside-story')
  expect(moved.deny).not.toContain('design workflow (')
  expect(inReview(seen)).toBe(false)
})

const REQUIRED = {
  touched: [{ kind: 'story', id: 'pages-buttons--plain', file: 'apps/web/src/design/buttons.stories.tsx' }, { kind: 'page', id: 'board', file: 'scripts/page-shots.mjs' }],
  required: ['dark', 'light', 'phone'].flatMap(v => [{ for: 'board', name: `board-${v}` }, { for: 'pages-buttons--plain', name: `story-pages-buttons--plain-${v}` }]),
}
const answer = (stdout: unknown, exitCode = 0, stderr = '') => ({ exitCode, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr })
const pic = (name: string) => ({ key: `acme/web-app/TCK-151/${name}.png`, name: `${name}.png` })
const gate = async ($: never, on: never, required: ReturnType<typeof answer> | 'hang', pictures: string[] = [], ran: { argv: string[]; stdin: unknown; timeoutMs?: unknown }[] = []) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: pictures.map(pic), required, ran }, true, {}, { config: REQUIRED_CONFIG })
  await start($)
  await ($ as never as { prompt: { submit: (m: unknown) => Promise<unknown> } }).prompt.submit(typed(STARTED))
  return { moved: await finishReview($ as never), seen }
}

test('the gate runs the requiredPictures command as an argument list, a shell metacharacter in it passed literally, the changed paths one per line on stdin', async ($, on) => {
  const ran: { argv: string[]; stdin: unknown; timeoutMs?: unknown }[] = []
  await gate($ as never, on as never, answer(REQUIRED), ['board-dark'], ran)
  expect(ran).toHaveLength(1)
  expect(ran[0]?.argv).toEqual(REQUIRED_COMMAND)
  expect(ran[0]?.stdin).toBe('apps/web/src/pages.tsx\n')
  expect(ran[0]?.timeoutMs).toBe(60_000)
})

test('the gate refuses naming each required picture with no confirmed one, and a partly covered story names only what it lacks', async ($, on) => {
  const { moved, seen } = await gate($ as never, on as never, answer(REQUIRED), ['board-dark', 'board-light', 'story-pages-buttons--plain-dark'])
  expect(moved.deny).toContain('page board (scripts/page-shots.mjs) has no confirmed picture (needs board-phone)')
  expect(moved.deny).toContain('story pages-buttons--plain (apps/web/src/design/buttons.stories.tsx) has no confirmed picture (needs story-pages-buttons--plain-light, story-pages-buttons--plain-phone)')
  expect(moved.deny).not.toContain('needs board-dark')
  expect(inReview(seen)).toBe(false)
})

const WORKFLOW = "This repository's design workflow (docs/design-system.md) says how to make them"
const ELSE = '. If a step cannot run, report the command and its error on the ticket rather than writing a screenshot script of your own.'
const withDesign = (design: Record<string, unknown>) => [{ branch: 'main', design: { ...REQUIRED_CONFIG[0]!.design, ...design } }]
const refusalWith = async ($: never, on: never, config: unknown[], required = answer(REQUIRED)) => {
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [pic('board-dark')], required }, true, {}, { config })
  await start($)
  await ($ as never as { prompt: { submit: (m: unknown) => Promise<unknown> } }).prompt.submit(typed(STARTED))
  const { deny } = await finishReview($ as never)
  expect(inReview(seen)).toBe(false)
  return deny as string
}

const COMPARE = "First run the repository's comparison on the before and after pictures: an entry it marks unchanged needs no upload."

test('a refusal for a missing required picture says to compare first and that an unchanged entry needs no upload', async ($, on) => {
  const deny = await refusalWith($ as never, on as never, withDesign({}))
  expect(deny).toContain("First run the repository's comparison on the before and after pictures")
  expect(deny).toContain('an entry it marks unchanged needs no upload')
})

test('a refusal for a missing required picture says requiredPictures.why and names design.workflow, once', async ($, on) => {
  const deny = await refusalWith($ as never, on as never, withDesign({ requiredPictures: { command: REQUIRED_COMMAND, why: 'Run design-tool shots and upload each.' } }))
  expect(deny.endsWith(`)\nFor the required pictures: ${COMPARE} Run design-tool shots and upload each. ${WORKFLOW}${ELSE}`)).toBe(true)
  expect(deny.split('For the required pictures:')).toHaveLength(2)
})

test('with no requiredPictures.why and no design.workflow the refusal says where else to look', async ($, on) => {
  const deny = await refusalWith($ as never, on as never, withDesign({ workflow: undefined }))
  expect(deny.endsWith(`)\nFor the required pictures: ${COMPARE} This repository's ux-evidence review skill says what they show${ELSE}`)).toBe(true)
})

test('a requiredPictures command that could not say adds nothing about making pictures', async ($, on) => {
  const deny = await refusalWith($ as never, on as never, withDesign({ requiredPictures: { command: REQUIRED_COMMAND, why: 'Run design-tool shots and upload each.' } }), answer('', 3, 'no config'))
  expect(deny).toContain('it exited with 3: no config')
  expect(deny).not.toContain('For the required pictures')
  expect(deny).not.toContain('Run design-tool shots')
})

test('a picture covers a required name as it is, with -before-after, or as a -before and -after pair', async ($, on) => {
  const names = ['dark', 'light', 'phone']
  const covered = [...names.map(v => `board-${v}`), ...names.map(v => `story-pages-buttons--plain-${v}-before-after`)]
  expect((await gate($ as never, on as never, answer(REQUIRED), covered)).moved.deny).toBeUndefined()
})

const BASE = ['board-dark', 'board-light', 'board-phone']
const PAIR = ['story-pages-buttons--plain-dark', 'story-pages-buttons--plain-light', 'story-pages-buttons--plain-phone'].flatMap(n => [`${n}-before`, `${n}-after`])
test('a -before and -after pair covers a required name', async ($, on) => {
  expect((await gate($ as never, on as never, answer(REQUIRED), [...BASE, ...PAIR])).moved.deny).toBeUndefined()
})

test('one half of a -before and -after pair does not cover a required name', async ($, on) => {
  const half = (await gate($ as never, on as never, answer(REQUIRED), [...BASE, ...PAIR.slice(1)])).moved
  expect(half.deny).toContain('needs story-pages-buttons--plain-dark)')
})

test('a listed story that compare reports unchanged needs no picture, and a listed story that changed still does', async ($, on) => {
  const required = { ...REQUIRED, required: REQUIRED.required.map(r => (r.for === 'pages-buttons--plain' ? { ...r, unchanged: true } : r)) }
  // The page has its pictures; the unchanged story has none and is not refused.
  expect((await gate($ as never, on as never, answer(required), BASE)).moved.deny).toBeUndefined()
})

test('a ticket with no picture at all is not refused when every listed entry is unchanged, and is when one is not', async ($, on) => {
  const all = { ...REQUIRED, required: REQUIRED.required.map(r => ({ ...r, unchanged: true })) }
  expect((await gate($ as never, on as never, answer(all), [])).moved.deny).toBeUndefined()
})

test('a ticket with no picture is still refused for having none when the listed entries are not all unchanged', async ($, on) => {
  const some = { ...REQUIRED, required: REQUIRED.required.map(r => (r.for === 'board' ? { ...r, unchanged: true } : r)) }
  expect((await gate($ as never, on as never, answer(some), [])).moved.deny).toContain('TCK-151 has no confirmed picture in Tick-it')
})

test('a listed story that changed is refused for its missing picture while an unchanged one beside it is not named', async ($, on) => {
  const required = { ...REQUIRED, required: REQUIRED.required.map(r => (r.for === 'board' ? { ...r, unchanged: true } : r)) }
  const { moved, seen } = await gate($ as never, on as never, answer(required), [])
  expect(moved.deny).toContain('story pages-buttons--plain (apps/web/src/design/buttons.stories.tsx) has no confirmed picture')
  expect(moved.deny).not.toContain('page board')
  expect(inReview(seen)).toBe(false)
})

const NOTHING = { touched: [], required: [] }

test('a ticket with no picture is not refused for having none when the command lists nothing', async ($, on) => {
  const { moved, seen } = await gate($ as never, on as never, answer(NOTHING), [])
  expect(moved.deny).toBeUndefined()
  expect(inReview(seen)).toBe(true)
})

test('a ticket with no picture is still refused when the command lists a touched entry and no required one', async ($, on) => {
  const { moved, seen } = await gate($ as never, on as never, answer({ touched: REQUIRED.touched, required: [] }), [])
  expect(moved.deny).toContain('TCK-151 has no confirmed picture in Tick-it')
  expect(inReview(seen)).toBe(false)
})

test('a design.pictures rule that matches a changed path still asks for its picture when the command lists nothing', async ($, on) => {
  const rule = { when: ['apps/web/src/**'], name: 'board-beside-story-*' }
  const deny = await refusalWith($ as never, on as never, withDesign({ pictures: [rule] }), answer(NOTHING))
  expect(deny).toContain('this repository asks for a picture named board-beside-story-*')
  expect(deny).not.toContain('has no confirmed picture')
})

test('with no requiredPictures command the design.pictures rules apply unchanged and no command runs', async ($, on) => {
  const ran: { argv: string[]; stdin: unknown; timeoutMs?: unknown }[] = []
  const seen = engine(on, { lines: 5, numstatZ: UI_FILES, pictures: [], required: answer(REQUIRED), ran }, true, {}, DESIGNED)
  await start($)
  await $.prompt.submit(typed(STARTED))
  const moved = await finishReview($ as never)
  expect(moved.deny).toContain('TCK-151 has no confirmed picture in Tick-it')
  expect(moved.deny).not.toContain('requiredPictures')
  expect(ran).toEqual([])
  expect(inReview(seen)).toBe(false)
})

const cannot = (why: string) => `(design-tool required-pictures --for a; echo $HOME) could not say which pictures are required: ${why}`
const refused = async ($: never, on: never, required: ReturnType<typeof answer> | 'hang', why: string) => {
  const { moved, seen } = await gate($, on, required, ['board-dark'])
  expect(moved.deny).toContain(cannot(why))
  expect(inReview(seen)).toBe(false)
}

test('a command that exits non-zero refuses the move naming the command and why', async ($, on) => {
  await refused($ as never, on as never, answer('', 3, 'no config'), 'it exited with 3: no config')
})

test('a command that does not finish in time refuses the move naming the command and why', async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'TICK_IT_REQUIRED_TIMEOUT_MS' ? '50' : undefined }))
  await refused($ as never, on as never, 'hang', 'it did not finish in 50 ms')
})

test('a command that prints output that is not the contract refuses the move naming the command and why', async ($, on) => {
  await refused($ as never, on as never, answer('{"touched": 1}'), 'its output is not the contract: a touched list of kind, id and file, and a required list of for and name')
})

test('a command whose output is not JSON refuses the move naming the command and why', async ($, on) => {
  await refused($ as never, on as never, answer(''), 'its output is not JSON')
})

// The size of the change that hit the old 500-entry cap: 577 stories and pages, three pictures each.
const BIG = {
  touched: Array.from({ length: 577 }, (_, i) => ({ kind: 'story', id: `story-${i}`, file: `ui/s${i}.stories.tsx` })),
  required: Array.from({ length: 577 }, (_, i) => ['dark', 'light', 'phone'].map(v => ({ for: `story-${i}`, name: `story-${i}-${v}` }))).flat(),
}

test('577 touched and 1731 required entries are read: with every picture confirmed the move goes through', async ($, on) => {
  expect(BIG.required.length).toBe(1731)
  const { moved, seen } = await gate($ as never, on as never, answer(BIG), BIG.required.map(r => r.name))
  expect(moved.deny).toBeUndefined()
  expect(inReview(seen)).toBe(true)
})

test('a refusal for many missing pictures is short and says how many are missing', async ($, on) => {
  const { moved, seen } = await gate($ as never, on as never, answer(BIG), ['board-dark'])
  expect(moved.deny).toContain('1731 required pictures are missing, for 577 stories and pages')
  expect(moved.deny).toContain('story story-9 (')
  expect(moved.deny).not.toContain('story story-10 (')
  expect(moved.deny!.length).toBeLessThan(2000)
  expect(inReview(seen)).toBe(false)
})

test('at that size an entry marked unchanged needs no picture, and the three unmarked ones do', async ($, on) => {
  const marked = { ...BIG, required: BIG.required.map((r, i) => (i < 1728 ? { ...r, unchanged: true } : r)) }
  const { moved } = await gate($ as never, on as never, answer(marked), ['board-dark'])
  expect(moved.deny).toContain('needs story-576-dark, story-576-light, story-576-phone)')
  expect(moved.deny).not.toContain('story-575')
})

const tooMuch = async ($: never, on: never, required: ReturnType<typeof answer>, why: string) => {
  const { moved, seen } = await gate($, on, required, ['board-dark'])
  expect(moved.deny).toContain(`(design-tool required-pictures --for a; echo $HOME) lists more than the gate reads: ${why}.`)
  expect(moved.deny).not.toContain('not the contract')
  expect(moved.deny).not.toContain('could not say')
  expect(inReview(seen)).toBe(false)
}

test('a list over the limit refuses the move with the count and the limit', async ($, on) => {
  const required = Array.from({ length: 10_001 }, () => ({ for: 'a', name: 'n' }))
  await tooMuch($ as never, on as never, answer({ touched: [], required }), 'it lists 10001 required entries, over the limit of 10000')
})

test('output the engine cut refuses the move with the limit', async ($, on) => {
  await tooMuch($ as never, on as never, { ...answer('{"touched": ['), isStdoutTruncated: true } as never, 'its output is over the limit of 4194304 bytes')
})

const timeoutAsked = async ($: never, on: never, value: string) => {
  on('env.get' as never, ((_$: unknown, e: { name: string }) => ({ value: e.name === 'TICK_IT_REQUIRED_TIMEOUT_MS' ? value : undefined })) as never)
  const ran: { argv: string[]; stdin: unknown; timeoutMs?: unknown }[] = []
  await gate($, on, answer(REQUIRED), [], ran)
  return ran[0]?.timeoutMs
}

test('a timeout override above the cap is cut to 5 minutes', async ($, on) => {
  expect(await timeoutAsked($ as never, on as never, '999999999')).toBe(300_000)
})

test('a timeout override that is not a positive number leaves the 60 seconds', async ($, on) => {
  expect(await timeoutAsked($ as never, on as never, '-5')).toBe(60_000)
})
