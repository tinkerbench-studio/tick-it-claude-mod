import { expect, test } from 'claude-code/testing'

import { COMPOSE, PANE, PRINCIPAL_ONLY, RUN, engine, finishTurn, start, typed } from './helpers'

const NAME = 'tck-147-timeouts'
const named = { branch: NAME, use: null }
const withPr = { branch: NAME, use: NAME, branches: [{ name: NAME, pullRequest: { number: 12, state: 'open' } }] }
const TAKE = { tool: 'mcp__plugin_tick-it_tickit__update_ticket', tool_use_id: 'tu-1', repository: 'acme/web-app', key: 'TCK-147', status: 'In progress', assignee: 'me' }
const INSTRUCTION = 'Before you create a branch for TCK-147'

/** Claude's take: what it was told with the result, and the brief in the system prompt. */
const taken = async ($: any) => {
  await start($)
  const ran = await $.tool.call(TAKE as never)
  const brief: string = (await $.prompt.compose(COMPOSE as never)).sections.find((s: { id: string }) => s.id === 'tick-it:brief')?.text ?? ''
  return { context: (ran.context ?? []).join('\n') as string, brief }
}

const git = (seen: { processes: string[] }) => seen.processes.filter(p => /^git (status|fetch|ls-remote|checkout)\b/.test(p))
const moved = (seen: { processes: string[] }) => seen.processes.filter(p => p.startsWith('git checkout'))
const inProgress = (seen: { server: { key: string; status: string }[] }) => seen.server.find(t => t.key === 'TCK-147')?.status

test('a take checks out the branch of the open pull request get_branch_name names, and the brief drops the branch instruction', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, {}, { branchName: withPr })
  const { context, brief } = await taken($)
  expect(seen.ticketCalls.filter(c => c.tool === 'get_branch_name').map(c => c.args)).toEqual([{ repository: 'acme/web-app', key: 'TCK-147' }])
  expect(git(seen)).toEqual(['git status --porcelain', `git fetch origin ${NAME}`, `git checkout -b ${NAME} --no-track FETCH_HEAD`])
  for (const text of [context, brief]) {
    expect(text).toContain(`checked out its branch ${NAME}`)
    expect(text).toContain('open pull request #12')
    expect(text.includes(INSTRUCTION)).toBe(false)
  }
})

test('a branch already on origin under the ticket’s name is reused', async ($, on) => {
  const seen = engine(on, { lines: 0, remoteBranches: { [NAME]: 'ab12'.repeat(10) } }, true, {}, { branchName: named })
  const { brief } = await taken($)
  expect(git(seen).slice(1)).toEqual([`git ls-remote --heads origin refs/heads/${NAME}`, `git fetch origin ${NAME}`, `git checkout -b ${NAME} --no-track FETCH_HEAD`])
  expect(brief).toContain(`checked out its branch ${NAME}`)
})

test('with no branch anywhere, the take creates it from origin’s default branch', async ($, on) => {
  const seen = engine(on, { lines: 0, remoteBranches: {} }, true, {}, { branchName: named })
  const { brief } = await taken($)
  expect(git(seen).slice(2)).toEqual(['git fetch origin HEAD', `git checkout -b ${NAME} --no-track FETCH_HEAD`])
  expect(brief).toContain(`created the branch ${NAME}`)
  expect(brief.includes(INSTRUCTION)).toBe(false)
})

test('a local branch not on origin is checked out, not created again', async ($, on) => {
  const seen = engine(on, { lines: 0, remoteBranches: {}, localBranch: { [NAME]: 'ahead' } }, true, {}, { branchName: named })
  await taken($)
  expect(moved(seen)).toEqual([`git checkout ${NAME}`])
})

test('a local branch behind origin is fast-forwarded to it', async ($, on) => {
  const seen = engine(on, { lines: 0, localBranch: { [NAME]: 'behind' } }, true, {}, { branchName: withPr })
  await taken($)
  expect(moved(seen)).toEqual([`git checkout -B ${NAME} --no-track FETCH_HEAD`])
})

test('a local branch ahead of origin keeps its commits', async ($, on) => {
  const seen = engine(on, { lines: 0, localBranch: { [NAME]: 'ahead' } }, true, {}, { branchName: withPr })
  await taken($)
  expect(moved(seen)).toEqual([`git checkout ${NAME}`])
})

test('a local branch that has diverged from origin is not checked out', async ($, on) => {
  const seen = engine(on, { lines: 0, localBranch: { [NAME]: 'diverged' } }, true, {}, { branchName: withPr })
  const { brief } = await taken($)
  expect(moved(seen)).toEqual([])
  expect(brief).toContain('have each commits the other has not')
  expect(brief).toContain(INSTRUCTION)
})

test('with uncommitted changes nothing is checked out, and the take says why', async ($, on) => {
  const seen = engine(on, { lines: 0, dirty: true }, true, {}, { branchName: withPr })
  const { context, brief } = await taken($)
  expect(git(seen)).toEqual(['git status --porcelain'])
  expect(context).toContain('checked out no branch when TCK-147 was taken: the working tree has uncommitted changes.')
  expect(brief).toContain(INSTRUCTION)
  expect(inProgress(seen)).toBe('In progress')
})

test('/tick-it take says why nothing was checked out', async ($, on) => {
  engine(on, { lines: 0, dirty: true }, true, {}, { branchName: withPr })
  await start($)
  const ran = await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  expect(ran.text).toContain('the working tree has uncommitted changes')
})

test('when the name lookup fails the ticket is taken, no git command moves the tree and the instruction stays', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, {}, { branchName: 'unreachable' })
  const { context, brief } = await taken($)
  expect(context).toContain('TCK-147 is yours')
  expect(inProgress(seen)).toBe('In progress')
  expect(git(seen)).toEqual([])
  expect(brief).toContain('the branch name could not be looked up')
  expect(brief).toContain(INSTRUCTION)
})

test('when the fetch fails the ticket is taken, nothing is checked out and the instruction stays', async ($, on) => {
  const seen = engine(on, { lines: 0, failFetch: true }, true, {}, { branchName: withPr })
  const { context, brief } = await taken($)
  expect(context).toContain('TCK-147 is yours')
  expect(inProgress(seen)).toBe('In progress')
  expect(moved(seen)).toEqual([])
  expect(brief).toContain('git fetch failed')
  expect(brief).toContain(INSTRUCTION)
})

test('when the checkout fails the ticket is taken and the instruction stays', async ($, on) => {
  const seen = engine(on, { lines: 0, failCheckout: true }, true, {}, { branchName: withPr })
  const { context, brief } = await taken($)
  expect(context).toContain('TCK-147 is yours')
  expect(inProgress(seen)).toBe('In progress')
  expect(brief).toContain('git checkout failed: error: untracked files would be overwritten.')
  expect(brief).toContain(INSTRUCTION)
})

test('a branch name git could read as an option is not used', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, {}, { branchName: { branch: '--force', use: null } })
  const { brief } = await taken($)
  expect(git(seen)).toEqual([])
  expect(brief).toContain(INSTRUCTION)
})

test('the mod never passes force, to get_branch_name or to git, whatever the branch is like', async ($, on) => {
  const seen = engine(on, { lines: 0, localBranch: { [NAME]: 'behind' } }, true, {}, { branchName: withPr })
  await taken($)
  for (const call of seen.ticketCalls.filter(c => c.tool === 'get_branch_name')) expect('force' in call.args).toBe(false)
  expect(seen.processes.filter(p => /(^| )(--force\S*|-f)( |$)/.test(p))).toEqual([])
})

test('when origin cannot be listed, nothing is checked out and the instruction stays', async ($, on) => {
  const seen = engine(on, { lines: 0 }, true, {}, { branchName: named })
  const { brief } = await taken($)
  expect(moved(seen)).toEqual([])
  expect(brief).toContain('git ls-remote failed')
  expect(brief).toContain(INSTRUCTION)
})

test('when git status fails, nothing is checked out and the instruction stays', async ($, on) => {
  const seen = engine(on, { lines: 0, failStatus: true }, true, {}, { branchName: withPr })
  const { brief } = await taken($)
  expect(moved(seen)).toEqual([])
  expect(brief).toContain('git status failed')
  expect(brief).toContain(INSTRUCTION)
})

test('a git command that cannot be started leaves the ticket taken and the instruction in place', async ($, on) => {
  const seen = engine(on, { lines: 0, during: argv => (argv[1] === 'status' ? Promise.reject(new Error('git did not start')) : undefined) }, true, {}, { branchName: withPr })
  const { context, brief } = await taken($)
  expect(context).toContain('TCK-147 is yours')
  expect(moved(seen)).toEqual([])
  expect(brief).toContain(INSTRUCTION)
})

test('a merged pull request of the branch is not called open', async ($, on) => {
  const merged = { branch: NAME, use: null, branches: [{ name: NAME, pullRequest: { number: 12, state: 'merged' } }] }
  engine(on, { lines: 0, remoteBranches: { [NAME]: 'ab12'.repeat(10) } }, true, {}, { branchName: merged })
  const { brief } = await taken($)
  expect(brief).toContain(`checked out its branch ${NAME}`)
  expect(brief.includes('open pull request #')).toBe(false)
})

test('a take while a review is under way leaves the checkout to the reviewers', async ($, on) => {
  const seen = engine(on, { lines: 12 }, true, PRINCIPAL_ONLY, { branchName: withPr })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned.length).toBe(1)
  const before = moved(seen).length
  const ran = await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-151' })
  expect(moved(seen).length).toBe(before)
  expect(ran.text).toContain('a review is under way in this checkout')
})

test('a ticket taken again by a continue line gets the branch instruction back', async ($, on) => {
  // With no session answered by the take, a later continue line is still read.
  engine(on, { lines: 0 }, true, {}, { branchName: withPr, noSession: true })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-147' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'drop' })
  await $.prompt.submit(typed('Tick-it session s_abc12345: continue TCK-147 in acme/web-app.'))
  const brief = (await $.prompt.compose(COMPOSE)).sections.find(s => s.id === 'tick-it:brief')?.text ?? ''
  expect(brief).toContain(INSTRUCTION)
  expect(brief.includes('checked out its branch')).toBe(false)
})

test('a take from the board pane says why nothing was checked out', async ($, on) => {
  const seen = engine(on, { lines: 0, dirty: true }, true, {}, { branchName: withPr })
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'board' })
  const board = await $.ui.mount({ plugin: 'tick-it', surface: 'desktop', ...PANE })
  await board.press({ key: 'TCK-147' })
  expect(seen.toasts.at(-1)).toContain('the working tree has uncommitted changes')
  await board.unmount()
})
