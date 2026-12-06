import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { AUDIT_DIR } from '../hooks/log'
import { RUN, engine, start } from './helpers'

const DIR = `/home/me/${AUDIT_DIR}/acme__web-app`
const FILE = `${DIR}/session-1.jsonl`
const entry = (seq: number, event: string, extra: Record<string, unknown> = {}) => JSON.stringify({ at: `2026-12-01T10:00:${String(seq).padStart(2, '0')}.000Z`, seq, level: 'info', event, why: {}, ...extra })
const home = (on: On) => on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
const setup = async ($: Parameters<Parameters<typeof test>[1]>[0], on: On, files: Record<string, string[]> = {}) => {
  const seen = engine(on, { lines: 0 })
  home(on)
  await start($)
  // Starting reads Tick-it, and each call is an entry (TCK-112): the files a test reads are the ones it seeds after.
  seen.audit.files.clear()
  for (const [name, lines] of Object.entries(files)) seen.audit.write(`${DIR}/${name}.jsonl`, `${lines.join('\n')}\n`)
  const log = async (args = '') => (await $.command.run({ ...RUN, command: 'tick-it', args: `log ${args}`.trim() })).text
  return { seen, log }
}
const MANY = Array.from({ length: 25 }, (_, i) => entry(i + 1, `e${i + 1}`))

test('log prints the newest 20 entries as readable lines, or the newest n', async ($, on) => {
  const { log } = await setup($, on, { 'session-1': MANY })
  const lines = (await log()).split('\n')
  expect(lines).toHaveLength(20)
  expect(lines[0]).toBe('#6 2026-12-01T10:00:06.000Z info e6')
  expect(lines.at(-1)).toContain('#25 ')
  expect((await log('2')).split('\n')).toEqual([lines.at(-2), lines.at(-1)])
})

test('log filters by --ticket, --event and --level, and says so when nothing matches', async ($, on) => {
  const { log } = await setup($, on, { 'session-1': [entry(1, 'a', { ticket: 'TCK-1' }), entry(2, 'b', { ticket: 'TCK-2', level: 'warn', why: { why: 'x' } }), entry(3, 'a', { ticket: 'TCK-2', cause: 2 })] })
  expect((await log('--ticket tck-2')).split('\n')).toEqual(['#2 2026-12-01T10:00:02.000Z warn b ticket=TCK-2 why=x', '#3 2026-12-01T10:00:03.000Z info a ticket=TCK-2 cause=#2'])
  expect(await log('--event b')).toContain('#2 ')
  expect(await log('--event b')).not.toContain('#3 ')
  expect(await log('--level warn')).toBe('#2 2026-12-01T10:00:02.000Z warn b ticket=TCK-2 why=x')
  expect(await log('--ticket TCK-9')).toBe('No entry matches.')
})

test('log with an invalid number or flag prints the usage line', async ($, on) => {
  const { log } = await setup($, on, { 'session-1': MANY })
  for (const args of ['0', '-3', 'abc', '5 6', '--level loud', '--ticket'])
    expect(await log(args)).toMatch(/^Usage: \/tick-it log \[n\]/)
})

test('log why prints the latest round, prompt or stop entry and its three-step cause chain', async ($, on) => {
  const { log } = await setup($, on, { 'session-1': [entry(1, 'start-line'), entry(2, 'ticket-taken', { cause: 1 }), entry(3, 'round-started', { cause: 2 }), entry(4, 'outbox-send')] })
  const lines = (await log('why')).split('\n')
  expect(lines.map(l => l.split(' ')[0])).toEqual(['#3', '#2', '#1'])
})

test('log why for an entry with no cause prints it alone and says it is the root', async ($, on) => {
  const { log } = await setup($, on, { 'session-1': [entry(1, 'prompt-submitted')] })
  expect(await log('why')).toBe('#1 2026-12-01T10:00:01.000Z info prompt-submitted\nIt has no cause: it is the root.')
})

test('log why follows a cause chain for at most 20 entries', async ($, on) => {
  const chain = Array.from({ length: 30 }, (_, i) => entry(i + 1, i === 29 ? 'backstop-stop' : 'x', i === 0 ? {} : { cause: i }))
  const { log } = await setup($, on, { 'session-1': chain })
  const lines = (await log('why')).split('\n')
  expect(lines).toHaveLength(20)
  expect(lines[0]).toContain('#30 ')
})

test('log sessions lists the kept sessions newest first, and log <n> --session reads one; an unknown id is refused naming log sessions', async ($, on) => {
  const { log } = await setup($, on, {
    'session-1': [entry(1, 'a', { ticket: 'TCK-1' }), entry(2, 'b', { ticket: 'TCK-2', at: '2026-12-02T10:00:00.000Z' })],
    old: [entry(1, 'c', { at: '2026-11-01T10:00:00.000Z' })],
  })
  expect(await log('sessions')).toBe('session-1  tickets=TCK-1,TCK-2  first 2026-12-01T10:00:01.000Z  last 2026-12-02T10:00:00.000Z  entries 2\nold  tickets=none  first 2026-11-01T10:00:00.000Z  last 2026-11-01T10:00:00.000Z  entries 1')
  expect(await log('1 --session old')).toBe('#1 2026-11-01T10:00:00.000Z info c')
  expect(await log('1 --session ../x')).toBe('No kept session ../x. /tick-it log sessions lists them.')
})

test('log attach sends this session’s audit file through attach, and is refused with the attach reason', async ($, on) => {
  const { seen, log } = await setup($, on, { 'session-1': [entry(1, 'a')] })
  expect(await log('attach tck-143 note1')).toBe(`Attached session-1.jsonl (application/octet-stream, ${(entry(1, 'a') + '\n').length} bytes) to note note1 on TCK-143.`)
  expect(seen.ticketCalls.filter(c => c.tool === 'add_attachment')[0]?.args).toMatchObject({ ticket: 'TCK-143', note: 'note1', name: 'session-1.jsonl' })
  expect(await log('attach TCK-404 note1')).toMatch(/^Could not attach session-1\.jsonl: .*No ticket TCK-404/)
  expect(await log('attach TCK-143')).toMatch(/^Usage: \/tick-it log/)
  expect(seen.ticketCalls.filter(c => c.tool === 'add_attachment').map(c => c.args.ticket)).toEqual(['TCK-143', 'TCK-404'])
})

test('with no audit file yet, every form says no entry has been written in this session', async ($, on) => {
  const { seen, log } = await setup($, on)
  for (const args of ['', '5 --ticket TCK-1', 'why', 'sessions', 'attach TCK-143 note1']) expect(await log(args)).toBe('No entry has been written in this session.')
  expect(seen.ticketCalls.filter(c => c.tool === 'add_attachment')).toEqual([])
})
