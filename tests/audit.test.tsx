import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { AUDIT_DIR, KEEP_ENTRIES, KEEP_SESSIONS, log, saveReport } from '../hooks/log'
import type { EngineInterface } from 'claude-code'

import { RUN, SKILLS, auditStore, engine, start, STARTED, typed } from './helpers'

/** The log settings a test sets: the home folder the audit trail is under, and TICK_IT_LOG and TICK_IT_LOG_FILE as it likes (change `env` mid-test). */
const settings = (on: On, env: Record<string, string> = {}) => {
  const set: Record<string, string> = { HOME: '/home/me', ...env }
  on('env.get', (_$, e) => ({ value: set[e.name] }))
  return set
}

/** The engine as `log()` sees it, for a test that calls it directly: an in-memory file system, the settings a test changes between calls, and a clock that moves one second a call. */
const fakeEngine = (env: Record<string, string> = {}) => {
  const state = { env: { HOME: '/home/me', ...env } as Record<string, string | undefined>, session: 'session-1', origin: 'git@github.com:Acme/Web-App.git', failWrites: false, written: [] as { path: string; text: string }[] }
  const audit = auditStore()
  let now = 0
  const $ = {
    env: { get: async (name: string) => state.env[name] },
    session: { id: async () => state.session },
    clock: { now: async () => (now += 1000) },
    state: { get: async () => ({ value: null }), set: async () => ({ value: undefined }) },
    process: { run: async () => ({ exitCode: 0, stdout: `${state.origin}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }) },
    fs: {
      exists: async (path: string) => audit.files.has(path),
      read: async (path: string) => audit.files.get(path)?.text ?? '',
      list: async (path: string) => audit.list(path),
      remove: async (path: string) => void audit.files.delete(path),
      write: async (path: string, text: string) => {
        if (state.failWrites) throw new Error('EACCES')
        if (path.includes('/audit/')) audit.write(path, text)
        else state.written.push({ path, text })
      },
    },
  } as unknown as EngineInterface
  return { $, state, audit }
}

const FILE = `/home/me/${AUDIT_DIR}/acme__web-app/session-1.jsonl`

test('with TICK_IT_LOG unset, a debug-era decision (round-started) is written to the session audit file with its why', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  settings(on)
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  const entries = seen.audit.entries(FILE)
  const started = entries.find(e => e.event === 'round-started')
  expect(started).toMatchObject({ level: 'debug', ticket: 'TCK-151', tickitSession: 's_abc12345', why: { round: 1, why: 'done-command', skills: 'principal,security' } })
  expect(started?.at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/)
  expect(entries.find(e => e.event === 'ticket-taken')).toBeDefined()
  expect(seen.written).toEqual([])
})

test('the file is under the lower-cased owner__name and the Claude Code session id: two repositories and two sessions write apart', async (_$, _on) => {
  const { $, state, audit } = fakeEngine()
  state.session = 'session-a'
  await log($, 'info', 'one')
  state.session = 'session-b'
  await log($, 'info', 'two')
  state.origin = 'https://github.com/Acme/Other-App.git'
  await log($, 'info', 'three')
  state.session = 'session-a'
  await log($, 'info', 'four')
  const dir = `/home/me/${AUDIT_DIR}`
  expect(audit.paths()).toEqual([`${dir}/acme__other-app/session-a.jsonl`, `${dir}/acme__other-app/session-b.jsonl`, `${dir}/acme__web-app/session-a.jsonl`, `${dir}/acme__web-app/session-b.jsonl`])
  expect(audit.entries(`${dir}/acme__other-app/session-a.jsonl`).map(e => e.event)).toEqual(['four'])
  expect(audit.entries(`${dir}/acme__web-app/session-a.jsonl`).map(e => e.event)).toEqual(['one'])
})

test('Tick-it calls made together are each logged once, each with its own seq', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map(name => log($, 'info', `call-${name}`)))
  const all = audit.entries(FILE)
  expect(all.map(e => e.event).sort()).toEqual(['call-a', 'call-b', 'call-c', 'call-d', 'call-e'])
  expect(all.map(e => e.seq).sort()).toEqual([1, 2, 3, 4, 5])
})

test('a session file keeps its newest 2,000 entries: the 2,001st drops the first', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  for (let i = 1; i <= KEEP_ENTRIES + 1; i++) await log($, 'info', `e${i}`)
  const kept = audit.entries(FILE)
  expect(kept).toHaveLength(KEEP_ENTRIES)
  expect(kept[0]).toMatchObject({ seq: 2, event: 'e2' })
  expect(kept.at(-1)).toMatchObject({ seq: KEEP_ENTRIES + 1, event: `e${KEEP_ENTRIES + 1}` })
})

test('pruning a session file removes its report files, and leaves the kept sessions their own', async (_$, _on) => {
  const { $, state, audit } = fakeEngine()
  const dir = `/home/me/${AUDIT_DIR}/acme__web-app`
  for (let i = 0; i < KEEP_SESSIONS; i++) {
    state.session = `s${i}`
    await log($, 'info', 'x')
  }
  for (const report of ['s0/TCK-1-r1-principal.md', 's0/TCK-1-r1-principal-2.md', 's1/TCK-1-r1-principal.md']) audit.write(`${dir}/${report}`, 'report')
  state.session = 's20'
  await log($, 'info', 'first of the 21st')
  expect(audit.paths().filter(p => p.endsWith('.md'))).toEqual([`${dir}/s1/TCK-1-r1-principal.md`])
  expect(audit.paths()).not.toContain(`${dir}/s0.jsonl`)
})

test('a report that cannot be removed keeps its audit file, for a later new session to try again', async (_$, _on) => {
  const { $, state, audit } = fakeEngine()
  const dir = `/home/me/${AUDIT_DIR}/acme__web-app`
  for (let i = 0; i < KEEP_SESSIONS; i++) {
    state.session = `s${i}`
    await log($, 'info', 'x')
  }
  audit.write(`${dir}/s0/TCK-1-r1-principal.md`, 'report')
  const remove = $.fs.remove
  $.fs.remove = async (path: string) => {
    if (path.endsWith('.md')) throw new Error('EACCES')
    return remove(path)
  }
  state.session = 's20'
  await log($, 'info', 'first of the 21st')
  expect(audit.paths()).toContain(`${dir}/s0.jsonl`)
})

test('two reports of one name saved at once go to two files', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  const run = { ticket: 'TCK-1', round: 1, skill: 'principal' }
  await Promise.all([saveReport($, run, 'first'), saveReport($, run, 'second')])
  expect(audit.paths().filter(p => p.endsWith('.md')).map(p => audit.files.get(p)?.text).sort()).toEqual(['first', 'second'])
})

test('the entry for a report that cannot be written keeps the home folder out', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  const write = $.fs.write
  $.fs.write = async (path: string, text: string) => {
    if (path.endsWith('.md')) throw new Error(`EACCES: permission denied, open '${path}'`)
    return write(path, text)
  }
  await saveReport($, { ticket: 'TCK-1', round: 1, skill: 'principal' }, 'x')
  const entry = audit.entries(FILE).find(e => e.event === 'report-not-saved')
  expect(JSON.stringify(entry)).toContain("open '~/")
  expect(JSON.stringify(entry)).not.toContain('/home/me')
})

test('a repository folder keeps the newest 20 session files: the 21st session removes the oldest on its first write', async (_$, _on) => {
  const { $, state, audit } = fakeEngine()
  const dir = `/home/me/${AUDIT_DIR}/acme__web-app`
  for (let i = 0; i < KEEP_SESSIONS; i++) {
    state.session = `s${i}`
    await log($, 'info', 'x')
  }
  expect(audit.paths()).toHaveLength(KEEP_SESSIONS)
  state.session = 's0'
  await log($, 'info', 'again') // An older session writing on: nothing is removed.
  expect(audit.paths()).toHaveLength(KEEP_SESSIONS)
  state.session = 's20'
  await log($, 'info', 'first of the 21st')
  expect(audit.paths()).toHaveLength(KEEP_SESSIONS)
  // s0 was written most recently of the first twenty, so the oldest is s1.
  expect(audit.paths()).not.toContain(`${dir}/s1.jsonl`)
  expect(audit.paths()).toContain(`${dir}/s0.jsonl`)
  expect(audit.paths()).toContain(`${dir}/s20.jsonl`)
})

test('why and the top-level values pass cleanField: a title, a path with spaces, a 200-character string and a token-shaped value are written as <omitted>', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  await log($, 'info', 'cleaned', { ticket: 'Saved card picker', title: 'Saved card picker', path: '/home/me/my project/a.ts', long: 'x'.repeat(200), token: 'ghp_abcdef0123456789', fine: 'no-skills', n: 3, ok: false })
  const [entry] = audit.entries(FILE)
  expect(entry?.ticket).toBe('<omitted>')
  expect(entry?.why).toEqual({ title: '<omitted>', path: '<omitted>', long: '<omitted>', token: '<omitted>', fine: 'no-skills', n: 3, ok: false })
})

test('seq counts from 1 in the session, cause is written only when the caller passes one, and log() returns the seq', async (_$, _on) => {
  const { $, audit } = fakeEngine()
  const first = await log($, 'info', 'first')
  const second = await log($, 'info', 'second', {}, { cause: first })
  expect([first, second]).toEqual([1, 2])
  const [a, b] = audit.entries(FILE)
  expect(a).toMatchObject({ seq: 1 })
  expect(a).not.toHaveProperty('cause')
  expect(b).toMatchObject({ seq: 2, cause: 1 })
})

test('detail-only entries are written at TICK_IT_LOG=debug and only then', async (_$, _on) => {
  const { $, state, audit } = fakeEngine()
  expect(await log($, 'debug', 'detail', {}, { detail: true })).toBe(0)
  await log($, 'debug', 'decision')
  expect(audit.entries(FILE).map(e => e.event)).toEqual(['decision'])
  state.env.TICK_IT_LOG = 'debug'
  expect(await log($, 'debug', 'detail', {}, { detail: true })).toBe(2)
  expect(audit.entries(FILE).map(e => e.event)).toEqual(['decision', 'detail'])
})

test('with TICK_IT_LOG_FILE set the plain-text line is also written there, as today; unset, no text file is written', async (_$, _on) => {
  const { $, state, audit } = fakeEngine({ TICK_IT_LOG: 'info', TICK_IT_LOG_FILE: '/var/log/tick-it.log' })
  await log($, 'info', 'taken', { ticket: 'TCK-1', why: 'x' })
  await log($, 'debug', 'below-level', { ticket: 'TCK-1' })
  expect(state.written.map(t => t.path)).toEqual(['/var/log/tick-it.log'])
  expect(state.written[0]?.text).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z info taken ticket=TCK-1 why=x\n$/)
  expect(audit.entries(FILE).map(e => e.event)).toEqual(['taken', 'below-level'])
  delete state.env.TICK_IT_LOG_FILE
  await log($, 'info', 'again')
  expect(state.written).toHaveLength(1)
})

test('a write that fails never throws and never stops the hook', async ($, on) => {
  const seen = engine(on, { lines: 10 }, true, SKILLS)
  settings(on, { TICK_IT_LOG_FILE: '/var/log/tick-it.log' })
  seen.failWrites = true
  await start($)
  await $.prompt.submit(typed(STARTED))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  expect(seen.spawned.length).toBeGreaterThan(0)
  expect(seen.audit.paths()).toEqual([])
})

test('a write that throws, an unwritable home and a corrupt file never throw; a corrupt file loses only its bad lines', async (_$, _on) => {
  const { $, state, audit } = fakeEngine({ TICK_IT_LOG_FILE: '/var/log/tick-it.log' })
  state.failWrites = true
  expect(await log($, 'error', 'x')).toBe(0)
  state.failWrites = false
  audit.write(FILE, 'not json\n{"seq":7}\n{broken')
  expect(await log($, 'info', 'after-corrupt')).toBe(8)
  expect(audit.entries(FILE).at(-1)).toMatchObject({ seq: 8, event: 'after-corrupt' })
  delete state.env.HOME
  expect(await log($, 'info', 'no-home')).toBe(0)
})
