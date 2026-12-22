import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Net } from './helpers'

import { AUDIT_DIR } from '../hooks/log'
import { PANE, PRINCIPAL, RUN, SKILLS, engine, finishTurn, start, STARTED, typed } from './helpers'

// Each reviewer's whole answer is saved beside the session's audit file (TCK-163).
type Ctx = Parameters<Parameters<typeof test>[1]>[0]

const FOLDER = `/home/me/${AUDIT_DIR}/acme__web-app`
const report = (name: string) => `${FOLDER}/session-1/${name}.md`

/** /tick-it done on TCK-143, round 1's reviewers running: agent-1 is principal, agent-2 security. */
const done = async ($: Ctx, on: On, skills: Record<string, string> = SKILLS) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const seen = engine(on, { lines: 10 }, true, skills)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  return seen
}
type Seen = ReturnType<typeof engine>
const saved = (seen: Seen, path: string) => seen.audit.files.get(path)?.text
const reportFiles = (seen: Seen) => seen.audit.paths().filter(p => p.endsWith('.md'))
const entries = (seen: Seen) => seen.audit.entries(`${FOLDER}/session-1.jsonl`)

const ANSWER = 'Checked:\n\n  1. the diff, line by line\n\nBLOCKING: a.ts:1 wrong\nOPTIONAL: b.ts:2 rename\nVERDICT: changes'

test('the whole answer is in a file named by ticket, round and skill, and the audit entry holds its path', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', ANSWER))
  expect(saved(seen, report('TCK-143-r1-principal'))).toBe(ANSWER)
  expect(entries(seen).find(e => e.event === 'report-saved')).toMatchObject({ ticket: 'TCK-143', why: { round: 1, skill: 'principal', report: 'session-1/TCK-143-r1-principal.md' } })
  // The path stays here: the run sent to Tick-it does not carry it.
  const runs = seen.recorded.flatMap(r => r.args.runs)
  expect(runs.length).toBeGreaterThan(0)
  expect(runs.some(r => 'report' in r)).toBe(false)
})

test('a second run of the same reviewer in a round does not overwrite the first', async ($, on) => {
  const seen = await done($, on, PRINCIPAL)
  await $.turn.complete(finishTurn('agent-1', 'I looked.'))
  // No verdict: the reviewer is run again in the same round.
  expect(seen.spawned).toHaveLength(2)
  await $.turn.complete(finishTurn('agent-2', 'All read.\nVERDICT: clean'))
  expect(saved(seen, report('TCK-143-r1-principal'))).toBe('I looked.')
  expect(saved(seen, report('TCK-143-r1-principal-2'))).toBe('All read.\nVERDICT: clean')
})

test('a word shaped like a credential is replaced in the saved file, the rest kept as written', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'token ghp_abc123def and KEY=sk-live-1234,\n  ("AKIAABCDEFGH") github_pat_11AA xoxb-1-2 eyJhbGci.x.y\ntask-runner and risk-assessment stay\nVERDICT: clean'))
  expect(saved(seen, report('TCK-143-r1-principal'))).toBe('token <omitted> and <omitted>\n  <omitted> <omitted> <omitted> <omitted>\ntask-runner and risk-assessment stay\nVERDICT: clean')
})

test('a temporary key id, an encoded token, a private key, a bearer value and a URL password are replaced too', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', 'ASIAABCDEFGH q%3Dghp_abc "x\\nghp_abc"\n-----BEGIN RSA PRIVATE KEY-----\nMIIfake\n-----END RSA PRIVATE KEY-----\nAuthorization: Bearer abcdefghijklmnop1234\nhttps://bot:hunter2@example.com/x\nVERDICT: clean'))
  expect(saved(seen, report('TCK-143-r1-principal'))).toBe('<omitted> <omitted> <omitted>\n<omitted>\nAuthorization: Bearer <omitted>\nhttps://bot:<omitted>@example.com/x\nVERDICT: clean')
})

test('a reviewer asked only for its verdict line keeps its full report: the fix prompt names that file', async ($, on) => {
  const seen = await done($, on, PRINCIPAL)
  await $.turn.complete(finishTurn('agent-1', 'Checked the diff.\nOPTIONAL: b.ts:2 rename'))
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  expect(saved(seen, report('TCK-143-r1-principal-2'))).toBeDefined()
  expect(seen.submitted[0]).toContain(`- [principal] ${report('TCK-143-r1-principal')}`)
  expect(seen.submitted[0]).not.toContain('principal-2')
})

test('a reviewer run again in full does not keep the failed run\'s report', async ($, on) => {
  const seen = await done($, on, PRINCIPAL)
  await $.turn.complete(finishTurn('agent-1', 'I looked.'))
  seen.failReports = true
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  expect(seen.submitted[0]).toContain('a.ts:1 wrong')
  expect(seen.submitted[0]).not.toContain('.md')
})

test('a reviewer run again for an incomplete round does not keep the earlier run\'s report', async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  const net: Net = { recordExtra: { roundVerdict: { verdict: 'incomplete', skills: ['principal'] } } }
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL, net)
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'take TCK-143' })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.spawned).toHaveLength(2)
  seen.failReports = true
  net.recordExtra = { roundVerdict: 'blocked' }
  await $.turn.complete(finishTurn('agent-2', 'BLOCKING: a.ts:1 wrong\nVERDICT: changes'))
  expect(seen.submitted[0]).toContain('a.ts:1 wrong')
  expect(seen.submitted[0]).not.toContain('.md')
})

test('a late answer of a run already ended is saved, and an empty answer makes no file', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', '  \n '))
  expect(reportFiles(seen)).toEqual([])
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  // agent-2's run has ended: what it says after is kept too.
  await $.turn.complete(finishTurn('agent-2', 'One more thing.\nVERDICT: clean'))
  expect(saved(seen, report('TCK-143-r1-security-2'))).toBe('One more thing.\nVERDICT: clean')
})

test('the fix prompt names the report of each reviewer with a blocking finding, and no other', async ($, on) => {
  const seen = await done($, on)
  await $.turn.complete(finishTurn('agent-1', ANSWER))
  await $.turn.complete(finishTurn('agent-2', 'Nothing here.\nVERDICT: clean'))
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain(`- [principal] ${report('TCK-143-r1-principal')}`)
  expect(seen.submitted[0]).not.toContain('TCK-143-r1-security')
})

test('a report that cannot be written is logged, and the round still settles: to a fix, naming no file', async ($, on) => {
  const seen = await done($, on)
  seen.failReports = true
  await $.turn.complete(finishTurn('agent-1', ANSWER))
  await $.turn.complete(finishTurn('agent-2', 'VERDICT: clean'))
  expect(reportFiles(seen)).toEqual([])
  expect(entries(seen).filter(e => e.event === 'report-not-saved')[0]).toMatchObject({ level: 'warn', ticket: 'TCK-143', why: { skill: 'principal', round: 1 } })
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('a.ts:1 wrong')
  expect(seen.submitted[0]).not.toContain('.md')
})

test('a report that cannot be written does not keep a clean round from Done', async ($, on) => {
  const seen = await done($, on, PRINCIPAL)
  seen.failReports = true
  await $.turn.complete(finishTurn('agent-1', 'VERDICT: clean'))
  expect(seen.server.find(t => t.key === 'TCK-143')?.status).toBe('Done')
})

test('findings left unsent by a stopped CI wait are fixed with their report named', async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  // Every timer waits until the test lets its minute pass.
  const waits: (() => void)[] = []
  on('clock.every', () => new Promise<{ value: undefined }>(resolve => void waits.push(() => resolve({ value: undefined }))) as never)
  const tests = '---\nname: tests\ndescription: Runs the checks\nmodel: claude-sonnet-5-5\n---\nRead the CI result.'
  const seen = engine(on, { lines: 10 }, true, { ...PRINCIPAL, '.tick-it/skills/tests/SKILL.md': tests }, { pullRequests: [{ number: 12, state: 'open', draft: false, ci: 'pending', behind: false, headSha: 'ab12'.repeat(10) }] })
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', ANSWER))
  seen.advance(60 * 60_000)
  for (const pass of waits.splice(0)) pass()
  await new Promise(resolve => setTimeout(resolve, 30))
  const ui = await $.ui.mount({ plugin: 'tick-it', surface: 'terminal', ...PANE })
  await ui.press({ key: 'review-again' })
  expect(seen.submitted.at(-1)).toContain('a.ts:1 wrong')
  expect(seen.submitted.at(-1)).toContain(`- [principal] ${report('TCK-143-r1-principal')}`)
})
