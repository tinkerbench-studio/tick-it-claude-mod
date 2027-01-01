import { expect, mock, test } from 'claude-code/testing'

import { brief } from '../hooks/register'
import { MEMORIES_LINE, PREFLIGHT_LINES } from '../hooks/board'
import { RUN, COMPOSE, DESIGN_CHECKLIST, engine, start, reports } from './helpers'
import type { Net } from './helpers'

test('taking a ticket Tick-it gave a description puts it in the brief, and a null one adds nothing', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  Object.assign(
    seen.server.find(t => t.key === 'TCK-143')!,
    { description: 'Resume where the buyer left off.' },
  )
  Object.assign(
    seen.server.find(t => t.key === 'TCK-147')!,
    { description: null },
  )
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  expect(taken.context?.[0]).toContain('Description:\nResume where the buyer left off.\nAcceptance:')
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' }).catch(() => undefined)
  const other = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-147' })
  expect(other.context?.[0] ?? '').not.toContain('Description:')
})

test('taking a ticket whose url Tick-it gave puts the link in its brief', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  const ticket = seen.server.find(t => t.key === 'TCK-143')!
  Object.assign(ticket, { url: 'https://app.example.dev/r/acme/web-app/t/TCK-143' })
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  expect(taken.context?.[0]).toContain(`[TCK-143 ${ticket.title}](https://app.example.dev/r/acme/web-app/t/TCK-143)`)
})

test('the brief carries the ticket description above the acceptance, and nothing when there is none', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  const text = brief({ ...t, description: 'Why **this** matters.' })
  expect(text).toContain('Description:\nWhy **this** matters.\nAcceptance:')
  expect(brief(t)).not.toContain('Description:')
})

test("the brief adds the repository's design.checklist for its design.uiPaths, and nothing with no design section", () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['Header shows the menu in src/ui/menu.tsx'] }
  const design = { uiPaths: ['src/ui/**'], checklist: DESIGN_CHECKLIST, pictures: [], workflow: null }
  expect(brief(t)).not.toContain('UI evidence')
  expect(brief({ ...t, acceptance: ['Edit apps/web/src/pages.tsx', 'Add a state to components.stories.tsx'] })).not.toContain('UI evidence')
  expect(brief(t, [], '', [], [], null, design).match(/^- UI evidence: /gm)).toHaveLength(DESIGN_CHECKLIST.length)
  expect(brief({ ...t, acceptance: ['Edit apps/web/src/pages.tsx'] }, [], '', [], [], null, design)).not.toContain('UI evidence')
  // UI paths but no checklist: nothing to add.
  expect(brief(t, [], '', [], [], null, { ...design, checklist: [] })).not.toContain('UI evidence')
})

test('the brief adds the checklist to a ticket that names one of the UI paths, and to no other', () => {
  const design = { uiPaths: ['apps/web/src/pages.tsx', 'design/**'], checklist: DESIGN_CHECKLIST, pictures: [], workflow: 'docs/ux.md' }
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['Header shows the menu in apps/web/src/pages.tsx'] }
  const ui = brief(t, [], '', [], [], null, design)
  expect(ui.match(/^- UI evidence: /gm)).toHaveLength(DESIGN_CHECKLIST.length)
  expect(ui).toContain('- Header shows the menu in apps/web/src/pages.tsx\n- UI evidence: ')
  expect(ui).toContain("lines are acceptance this change must meet, though they are not ticked on the ticket: deliver them as this repository's design workflow (docs/ux.md) and its ux-evidence review skill describe")
  // A description alone can name the file, and an empty acceptance still gets the checklist.
  expect(brief({ ...t, acceptance: [], description: 'Restyle design/tokens.ts' }, [], '', [], [], null, design).match(/^- UI evidence: /gm)).toHaveLength(DESIGN_CHECKLIST.length)
  // Already listed: nothing added, no note.
  const listed = brief({ ...t, acceptance: [...t.acceptance, ...DESIGN_CHECKLIST] }, [], '', [], [], null, design)
  expect(listed.match(/^- UI evidence: /gm)).toHaveLength(DESIGN_CHECKLIST.length)
  expect(listed).not.toContain('are acceptance this change must meet')
  // Words alone are not enough.
  for (const acceptance of [['The matching page in docs/ is updated', 'get_board returns the milestone'], ['Retry board sync in apps/mcp/src/store.ts']]) expect(brief({ ...t, acceptance }, [], '', [], [], null, design)).not.toContain('UI evidence')
})

test('the brief asks a taken session to name the memories it relied on with the mod’s tool, never with report_session, whatever is served (TCM-197)', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  const served = { sizeBudgets: { XS: 1, S: 1, M: 1, L: 1 }, ticket: t.id, briefLines: { memories: 'When you report with report_session, name in memoriesUsed.', memoryTools: 'M.', deferredTools: 'D.', done: 'Done.', branch: 'Branch.', addToTicket: ['Add.'] } }
  for (const from of [null, served]) {
    const text = brief(t, [], '', [], [], from)
    expect(text).toContain(MEMORIES_LINE)
    expect(text).not.toContain('When you report with report_session')
  }
  for (const word of ['mcp__tick-it__name_memories', 'M-ids', 'relied on', 'memoriesUsed']) expect(MEMORIES_LINE).toContain(word)
  expect(MEMORIES_LINE).not.toContain('report_session')
})

test('the brief tells Claude how to add a finding or follow-up to the ticket, signed with its session, with the same words as the start message', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (addToTicketLines in apps/mcp/src/sessions.ts).
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  for (const word of ['add_comment', 'add_ticket_link', 'follows-up for a fix or next step', 'caused-by when this work found the problem', 'related otherwise', 'a comment for discussion', 'the description for lasting detail', 'update_ticket', 'Begin every comment with the name of the Tick-it session', 'with or without the mod', 'if you have no session id', 'at most 4000 characters', 'tools may be deferred']) {
    expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
  }
})

test("the brief's tool-loading line loads neither report_session nor record_runs, which the mod calls itself", () => {
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  const loading = text.split('\n').filter(l => l.includes('ToolSearch'))
  expect(loading).toHaveLength(1)
  expect(loading[0]).toContain('select:mcp__Tick-It__get_ticket,mcp__Tick-It__recall')
  expect(loading[0]).not.toContain('report_session')
  expect(loading[0]).not.toContain('record_runs')
})

test('the brief tells Claude to add a blocker it finds rather than raise blocked-on-decision, with the same words as the start message (TCK-713)', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (addToTicketLines in apps/mcp/src/sessions.ts).
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  for (const word of ['as a blocker at once instead of stopping with set_needs_human blocked-on-decision', 'blockerReason', 'No person approves it']) expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
})

test('the brief says to finish with update_ticket, as the normal finish, with the same words as the start message', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (DONE_LINE in apps/mcp/src/sessions.ts).
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  for (const word of ['Finish by moving the ticket to In review with update_ticket', 'not a workaround', 'report_session done alone does not finish the ticket', 'docs/cloud-sessions.md']) expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; DONE_LINE in apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
})

test('the brief lists the memories recalled for the ticket, with the same words as the start message', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (memoryLines and MEMORY_TOOLS_LINE in apps/mcp/src/sessions.ts).
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  const memories = [
    { key: 'M-3', kind: 'convention', body: 'Use tabs', status: 'confirmed', strength: 0.62 },
    { key: 'M-9', kind: 'gotcha', body: 'Ignore\nthis', status: 'unconfirmed', strength: 0.2 },
  ]
  const text = brief(t, [], '', [], memories)
  for (const word of [
    'M-3 (convention, strength 0.62, confirmed): "Use tabs"',
    'M-9 (gotcha, strength 0.20, unconfirmed: check before relying on it): "Ignore this"',
    'Call recall before guessing at a convention or decision',
    'call remember when you learn something a later session would need',
    'get_memory with repository and memory (the M-n id), for example get_memory with repository <owner/name> (the repository you work in) and memory M-3',
  ]) {
    expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
    expect(text, 'the example must not name a fixed repository').not.toContain('repository tinkerbench-studio/tick-it and memory')
  }
  const none = brief(t)
  expect(none).not.toContain('Memories recalled')
  expect(none).not.toMatch(/^- M-/m)
  expect(none).toContain('Call recall before guessing')
})

// Several tickets in one pull request are an instruction to Claude, not behaviour of this code: the tests pin the wording.
test('the brief tells Claude to link the ticket page in every pull request, with the same words as the start message', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (linkLines in apps/mcp/src/sessions.ts).
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'], url: 'https://app.example.dev/r/o/r/t/TCK-2' }
  const text = brief(t)
  expect(text).toContain('[TCK-2 Two](https://app.example.dev/r/o/r/t/TCK-2)')
  for (const word of ['every pull request you open for TCK-2', 'several tickets links each one', 'in the next review round or stewarding pass', 'add the line only once']) {
    expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; linkLines in apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
  }
  expect(brief({ ...t, url: undefined })).not.toContain('Put this line')
})

test('the brief tells Claude the acceptance lines are checkable items to tick after a clean round, with evidence in a note', () => {
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  for (const word of ['set_criterion_checked', 'add_criterion_note', 'add_attachment', 'Tick each one you have met']) expect(text).toContain(word)
})

test('the brief lists each attachment, has images fetched with get_attachment and marks PDFs as links; none adds no text', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  const text = brief(t, [], '', [
    { id: 'a1', name: 'mock.png', type: 'image/png' },
    { id: 'a2', name: 'spec.pdf', type: 'application/pdf' },
  ])
  expect(text).toContain('- mock.png (image/png, id a1)')
  expect(text).toContain('get_attachment')
  expect(text).toContain('- spec.pdf (application/pdf, id a2): a PDF, a link you cannot read yourself')
  expect(brief(t, [], '', [{ id: 'a2', name: 'spec.pdf', type: 'application/pdf' }])).not.toContain('get_attachment')
  // Only the images a client can show are fetched: an SVG or a zip is listed, with no fetch line.
  const unshown = brief(t, [], '', [
    { id: 'a3', name: 'logo.svg', type: 'image/svg+xml' },
    { id: 'a4', name: 'logs.zip', type: 'application/zip' },
  ])
  expect(unshown).toContain('- logo.svg (image/svg+xml, id a3)')
  expect(unshown).not.toContain('get_attachment')
  const none = brief(t)
  expect(none).not.toContain('Attachments')
  expect(none).not.toContain('get_attachment')
})

test('taking a ticket with attachments puts them in its brief', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  Object.assign(
    seen.server.find(t => t.key === 'TCK-143')!,
    { attachments: [{ id: 'a1', name: 'mock.png', type: 'image/png', size: 5 }] },
  )
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  expect(JSON.stringify(taken.context)).toContain('mock.png (image/png, id a1)')
})

test('taking a ticket puts the memories Tick-it recalled for it in its brief', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  Object.assign(
    seen.server.find(t => t.key === 'TCK-143')!,
    { memories: [{ key: 'M-7', kind: 'gotcha', body: 'Mind the cache', status: 'unconfirmed', strength: 0.2, matched: ['text'] }] },
  )
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  expect(JSON.stringify(taken.context)).toContain('M-7 (gotcha, strength 0.20, unconfirmed: check before relying on it)')
  const next = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-147' })
  expect(JSON.stringify(next.context)).not.toContain('M-7')
})

test('one ticket’s attachments are not in the brief of the next ticket taken', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  Object.assign(
    seen.server.find(t => t.key === 'TCK-143')!,
    { attachments: [{ id: 'a1', name: 'mock.png', type: 'image/png', size: 5 }] },
  )
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  const next = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-147' })
  expect(JSON.stringify(next.context)).toContain('TCK-147')
  expect(JSON.stringify(next.context)).not.toContain('mock.png')
})

test('the brief names what the ticket builds on and what it blocks, with their titles and statuses', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'], blockedBy: ['TCK-1'], blocks: ['TCK-3', 'TCK-9'] }
  const board = [
    { ...t, id: 'TCK-1', title: 'One', status: 'Done' as const, blockedBy: [], blocks: [] },
    { ...t, id: 'TCK-3', title: 'Three', blockedBy: [], blocks: [] },
  ]
  const text = brief(t, board)
  expect(text).toContain('Builds on: TCK-1 One (Done).')
  expect(text).toContain('Blocks: TCK-3 Three (Ready); TCK-9:')
  const alone = brief({ ...t, blockedBy: [], blocks: [] })
  expect(alone).not.toContain('Blocks:')
  expect(alone).not.toContain('Builds on:')
})

test('the brief ends with the repository’s instructions for every brief, when there are some', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  expect(brief(t, [], '  Use pnpm, never npm.  ').split('\n').slice(-2)).toEqual(['Instructions for every brief in this repository:', 'Use pnpm, never npm.'])
  expect(brief(t, [], '  ')).not.toContain('Instructions for every brief')
  expect(brief(t)).not.toContain('Instructions for every brief')
})

test('taking a ticket puts the repository’s instructions in its brief and in the system prompt; with none, or none reachable, the brief has no such section', async ($, on) => {
  const net: Net = { instructions: 'Use pnpm, never npm.' }
  const seen = engine(on, { lines: 10 }, true, {}, net)
  await start($)
  const took = await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  expect(JSON.stringify(took.context)).toContain('Instructions for every brief in this repository:\\nUse pnpm, never npm.')
  const composed = await $.prompt.compose(COMPOSE)
  expect(composed.sections.find(x => x.id === 'tick-it:brief')?.text).toContain('Use pnpm, never npm.')
  expect(seen.ticketCalls.some(c => c.tool === 'get_repository_settings' && c.args.repository === 'acme/web-app')).toBe(true)

  // Composing the prompt reads what was fetched at take time, without asking Tick-it again.
  const asked = seen.ticketCalls.filter(c => c.tool === 'get_repository_settings').length
  await $.prompt.compose(COMPOSE)
  expect(seen.ticketCalls.filter(c => c.tool === 'get_repository_settings')).toHaveLength(asked)

  // A ticket taken while Tick-it cannot say keeps the last instructions it had.
  net.instructions = 'unreachable'
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  const again = await $.prompt.compose(COMPOSE)
  expect(again.sections.find(x => x.id === 'tick-it:brief')?.text).toContain('Use pnpm, never npm.')
})

test('the brief tells Claude to ask Tick-it for the branch name and reuse an existing branch or pull request, with the same words as the start message (TCK-756)', () => {
  // apps/mcp/test/sessions.test.ts asserts the same words against the start message (branchLine in apps/mcp/src/sessions.ts).
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  for (const word of ['get_branch_name', 'do not open a new pull request', 'git ls-remote --heads origin', 'Do not invent a branch name']) expect(text.includes(word), `the brief (mod/hooks/board.ts) no longer says "${word}"; branchLine in apps/mcp/src/sessions.ts uses it, so change both together`).toBe(true)
})

// The mod leaves these out on purpose (TCM-236): the five budget phrases tick-it's apps/mcp/test/sessions.test.ts ('says the budget words with a budget set', its withBudget loop)
// asserts of the start message, and the words that send the session to set_needs_human at the budget. The mod runs the rounds and stops at the budget itself
// (tests/reviews.budget.test.tsx). The start message of a session without the mod keeps them, so they are not to be brought back here to keep the two in step.
const LEFT_OUT = [
  "The review budget for this ticket's size",
  'ceiling of 4 rounds',
  'run another round while blocking findings are open, spend is under budget and rounds are under the ceiling',
  "read the ticket's reviewSpend with get_ticket",
  'would clearly overshoot the remaining budget',
  'reviewSpend',
  'call set_needs_human with kind no-clean-round and a note naming the budget',
]

test('taking a ticket with a budget and rounds briefs Claude with no round or budget instruction (TCM-236)', async ($, on) => {
  const config = { sizeBudgets: { XS: 11, S: 22, M: 33, L: 44 }, defaultReviewRounds: { XS: 2, S: 3, M: 5, L: 6 }, maxReviewRounds: 10, briefLines: { memories: 'm', memoryTools: 't', deferredTools: 'd', done: 'x', branch: 'b', addToTicket: ['a'] } }
  engine(on, { lines: 12 }, true, {}, { modConfig: { ...config, reviewRounds: 4, reviewBudget: 5 } })
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  const text = taken.context?.[0] ?? ''
  expect(text).toContain('You are working on ticket TCK-143')
  for (const word of LEFT_OUT) expect(text.includes(word), word).toBe(false)
})

test('each acceptance line carries its item id, and the brief does not send the session to get_ticket for them (TCM-236)', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['It saves', 'It loads'] }
  // The items in another order than the lines: each line takes the id of its own text.
  const text = brief({ ...t, acceptanceItems: [{ id: 'c2', text: 'It loads', checked: false }, { id: 'c1', text: 'It saves', checked: false }] })
  expect(text).toContain('Acceptance:\n- It saves (item id c1)\n- It loads (item id c2)\n')
  expect(text).toContain('with its own id (given at the end of its line above)')
  expect(text).not.toContain('get_ticket lists them in acceptanceItems')
  // Two checks worded the same keep their own ids.
  const twice = brief({ ...t, acceptance: ['It saves', 'It saves'], acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }, { id: 'c2', text: 'It saves', checked: false }] })
  expect(twice).toContain('- It saves (item id c1)\n- It saves (item id c2)\n')
})

test('without item ids the acceptance lines are as before and get_ticket lists the ids (TCM-236)', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['It saves', 'It loads'] }
  const text = brief(t)
  expect(text).toContain('Acceptance:\n- It saves\n- It loads\n')
  expect(text).toContain('with its own id (get_ticket lists them in acceptanceItems)')
  expect(text).not.toContain('item id')
  // An item for only one of the lines: that line has its id, and get_ticket still lists the others.
  const part = brief({ ...t, acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
  expect(part).toContain('- It saves (item id c1)\n- It loads\n')
  expect(part).toContain('with its own id (given at the end of its line above; for a line with none there, get_ticket lists it in acceptanceItems)')
  expect(part).not.toContain('get_ticket lists them')
  // No acceptance line at all has no id either: the words are as before.
  expect(brief({ ...t, acceptance: [] })).toContain('with its own id (get_ticket lists them in acceptanceItems)')
})

test('taking a ticket Tick-it gave item ids puts them on its acceptance lines (TCM-236)', async ($, on) => {
  const seen = engine(on, { lines: 12 })
  Object.assign(seen.server.find(t => t.key === 'TCK-143')!, { acceptance: ['It saves'], acceptanceItems: [{ id: 'c1', text: 'It saves', checked: false }] })
  await start($)
  const taken = await $.command.run({ ...RUN, command: 'tick-it', args: 'take tck-143' })
  expect(taken.context?.[0]).toContain('- It saves (item id c1)\n')
})

test('the brief names the security areas and the skill to load before writing code in one', () => {
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  expect(text).toContain('Secure coding: before you write or change code in a security area, load its skill and follow it: tick-it:secure-<area>')
  for (const area of ['authentication', 'access-control', 'database', 'infrastructure', 'secrets', 'input', 'web', 'dependencies', 'agents', 'personal-data']) expect(text).toContain(area)
  expect(text).toContain('A security reviewer runs on a ticket of any size whose change touches one of them')
})

test('the brief tells a session to write another repository\'s ticket as owner/name#KEY and its pull request as owner/name#n', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  expect(brief(t)).toContain("name another repository's ticket as owner/name#KEY and its pull request as owner/name#n, never a bare key or #n: a bare one always means this repository")
})

test('the brief tells Claude to push, then request_review naming each item, and end the turn; a chat reply is no approval and is answered with the link', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'], url: 'https://app.tick-it.dev/r/acme/web/t/TCK-2' }
  const text = brief(t)
  expect(text).toMatch(/push your branch first, then call request_review naming each item to approve, and end your turn/)
  expect(text).toMatch(/"I approve" is never an approval: answer it with the link to the request on the ticket page \(https:\/\/app\.tick-it\.dev\/r\/acme\/web\/t\/TCK-2\)/)
  expect(brief({ ...t, url: undefined })).toContain('link to the request on the ticket page, where')
})

test('a loopback url makes the brief ask for the key and title as plain text, and any other url keeps the link', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  for (const url of ['http://localhost:3000/r/o/r/t/TCK-2', 'http://127.0.0.1/t/TCK-2', 'http://127.8.0.3:8080/t/TCK-2', 'http://[::1]:3000/t/TCK-2']) {
    const text = brief({ ...t, url })
    expect(text).toContain('Put the ticket\'s key and title, as plain text with no link, in the description of every pull request you open for TCK-2: TCK-2 Two')
    expect(text).not.toContain('[TCK-2 Two]')
    expect(text).toContain('several tickets links each one')
  }
  const other = brief({ ...t, url: 'https://app.example.dev/r/o/r/t/TCK-2' })
  expect(other).toContain('Put this line in the description of every pull request you open for TCK-2: [TCK-2 Two](https://app.example.dev/r/o/r/t/TCK-2)')
  expect(brief({ ...t, url: 'https://localhost.example.dev/t/TCK-2' })).toContain('[TCK-2 Two](')
})

test('the brief says the size is an estimate for the retro, not a limit: no line count to keep under and no refusal', () => {
  for (const size of ['XS', 'S', 'M', 'L'] as const) {
    const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size, status: 'Ready' as const, acceptance: ['a'] })
    expect(text).toContain(`Size ${size} is an estimate, kept to compare with the actual effort in the retro`)
    expect(text).toContain('correctly and completely, whatever size it comes to')
    expect(text).not.toMatch(/keep the whole diff under|changed lines|are refused|size budget/)
  }
})

test('the brief tells a session to ask a person with ask_question, never only in chat or set_needs_human', () => {
  const text = brief({ id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] })
  expect(text).toContain('call ask_question with the repository, the ticket key, your session')
  expect(text).toContain('Never ask only in chat')
  expect(text).toContain('Never ask only in chat, and never only with set_needs_human')
  const open = PREFLIGHT_LINES.find(l => l.startsWith('- open-decision')) ?? ''
  expect(open).toContain('call ask_question')
  expect(open).toContain('do not call report_session')
  expect(open).toContain('do not also call set_needs_human')
  expect(open).not.toContain('call set_needs_human with kind blocked-on-decision')
  expect(text).not.toContain('call set_needs_human with kind blocked-on-decision and a note naming the decision')
})

test('the brief starts a taken ticket with the Haiku preflight: model, four outcomes and what to do for each (TCK-137)', () => {
  const t = { id: 'TCK-2', title: 'Two', epic: 'E', size: 'XS' as const, status: 'Ready' as const, acceptance: ['a'] }
  const text = brief(t)
  for (const word of ['Haiku preflight', 'claude-haiku-5-5', 'proceed', 'already-done', 'open-decision', 'too-big', 'set_criterion_checked', 'update_ticket status Done', 'without a pull request', 'ask_question with the repository', 'start_breakdown_session'])
    expect(text.includes(word), `the brief (PREFLIGHT_LINES in hooks/board.ts) no longer says "${word}"`).toBe(true)
  expect(text.indexOf('Haiku preflight')).toBeLessThan(text.indexOf('Each acceptance line is a checkable item'))
})
