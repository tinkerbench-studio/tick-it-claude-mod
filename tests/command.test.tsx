import { expect, test } from 'claude-code/testing'

import { RUN, engine, start, reports } from './helpers'
import type { Net } from './helpers'

test('/tick-it add creates the ticket on Tick-it', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  const added = await $.command.run({ ...RUN, command: 'tick-it', args: 'add S Rate limit the login route' })
  expect(added.text).toBe('Added TCK-205 Rate limit the login route (S).')
  expect(seen.server.at(-1)).toMatchObject({ title: 'Rate limit the login route', size: 'S' })
})

test('/tick-it attach sends a file to a note, as base64 with its name and type, text and binary alike', async ($, on) => {
  const png = btoa('\x89PNG\r\n\x1a\n\x00\xff')
  const seen = engine(on, { lines: 0, untracked: { 'run.log': 'ok ✓\nfailed: 0\n', 'report.json': '{"a":1}', 'my notes/a  b.txt': 'x' }, binary: { 'shots/shot.png': png } })
  await start($)
  const attached = await $.command.run({ ...RUN, command: 'tick-it', args: 'attach tck-143 note1 run.log' })
  expect(attached.text).toBe('Attached run.log (text/plain, 17 bytes) to note note1 on TCK-143.')
  const sent = () => seen.ticketCalls.filter(c => c.tool === 'add_attachment')
  expect(sent()[0]?.args).toMatchObject({ repository: 'acme/web-app', ticket: 'TCK-143', note: 'note1', name: 'run.log', type: 'text/plain' })
  expect(new TextDecoder().decode(Uint8Array.from(atob(String(sent()[0]?.args.content)), c => c.charCodeAt(0)))).toBe('ok ✓\nfailed: 0\n')
  await $.command.run({ ...RUN, command: 'tick-it', args: 'attach TCK-143 note1 report.json' })
  expect(sent()[1]?.args).toMatchObject({ name: 'report.json', type: 'application/json' })
  const shot = await $.command.run({ ...RUN, command: 'tick-it', args: 'attach TCK-143 note1 shots/shot.png' })
  expect(shot.text).toBe('Attached shot.png (image/png, 10 bytes) to note note1 on TCK-143.')
  expect(sent()[2]?.args).toMatchObject({ name: 'shot.png', type: 'image/png', content: png })
  await $.command.run({ ...RUN, command: 'tick-it', args: 'attach TCK-143 note1 my notes/a  b.txt' })
  expect(sent()[3]?.args).toMatchObject({ name: 'a  b.txt', type: 'text/plain' })
})

test('/tick-it attach says what is wrong: no arguments, an empty file, one over 3 MB', async ($, on) => {
  const seen = engine(on, { lines: 0, untracked: { 'empty.log': '' }, binary: { 'big.bin': btoa('x'.repeat(3_000_001)) } })
  await start($)
  const run = async (args: string) => (await $.command.run({ ...RUN, command: 'tick-it', args })).text
  expect(await run('attach TCK-143')).toBe('Usage: /tick-it attach <id> <note> <file>')
  expect(await run('attach TCK-143 note1 empty.log')).toBe('Could not attach empty.log: it is empty.')
  expect(await run('attach TCK-143 note1 big.bin')).toBe('Could not attach big.bin: it is over 3 MB.')
  expect(seen.ticketCalls.filter(c => c.tool === 'add_attachment')).toEqual([])
})

test('/tick-it attach reports Tick-it being unreachable, sending nothing', async ($, on) => {
  const net: Net = { connected: true }
  const seen = engine(on, { lines: 0, untracked: { 'run.log': 'x' } }, true, {}, net)
  await start($)
  net.connected = false
  expect((await $.command.run({ ...RUN, command: 'tick-it', args: 'attach TCK-143 note1 run.log' })).text).toContain('Could not attach run.log: not connected to Tick-it')
  expect(seen.ticketCalls.filter(c => c.tool === 'add_attachment')).toEqual([])
})

test('/tick-it with no known command lists the upload-screenshots skill beside the other skills', async ($, on) => {
  engine(on, { lines: 0 })
  await start($)
  const usage = await $.command.run({ ...RUN, command: 'tick-it', args: '' })
  expect(usage.text).toContain('/tick-it:upload-screenshots <id> <dir>')
  expect(usage.text).toContain('/tick-it:review-agents')
})

test('/tick-it upload presigns, PUTs and confirms each picture in a folder, and names one that fails', async ($, on) => {
  const png = btoa('\x89PNG\r\n\x1a\n')
  const seen = engine(on, { lines: 0, binary: { 'shots/after.png': png, 'shots/before.png': png, 'shots/bad.png': png, 'shots/gone.png': png } })
  const puts: { url: string; method?: string; headers?: Record<string, string>; body: unknown }[] = []
  on('http.fetch', (_$, e) => {
    puts.push({ url: e.url, method: e.init?.method, headers: e.init?.headers, body: e.init?.body })
    return { value: { status: e.url.endsWith('gone.png') ? 403 : 200, ok: !e.url.endsWith('gone.png'), headers: {}, text: '' } }
  })
  await start($)
  const text = (await $.command.run({ ...RUN, command: 'tick-it', args: 'upload tck-143 shots' })).text
  expect(text).toContain('Uploaded 2 of 4 pictures to TCK-143.')
  expect(text).toContain('after.png: uploaded and confirmed.')
  expect(text).toContain('bad.png: not uploaded, presign_screenshot_upload: No such picture type.')
  expect(text).toContain('gone.png: not uploaded, the PUT answered 403.')
  expect(puts.map(p => p.url)).toEqual(['https://store.example/after.png', 'https://store.example/before.png', 'https://store.example/gone.png'])
  expect(puts[0]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'image/png' }, body: { base64: png } })
  const calls = seen.ticketCalls.map(c => `${c.tool} ${String(c.args.name)}`)
  expect(calls.filter(c => /^(presign|confirm)/.test(c))).toEqual(['presign_screenshot_upload after.png', 'confirm_screenshot after.png', 'presign_screenshot_upload bad.png', 'presign_screenshot_upload before.png', 'confirm_screenshot before.png', 'presign_screenshot_upload gone.png'])
})

test('/tick-it upload refuses a plain http url from a remote host, putting nothing', async ($, on) => {
  const png = btoa('\x89PNG\r\n\x1a\n')
  const seen = engine(on, { lines: 0, binary: { 'shots/plain.png': png } })
  const puts: string[] = []
  on('http.fetch', (_$, e) => {
    puts.push(e.url)
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  await start($)
  expect((await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text).toContain('plain.png: not uploaded, presign_screenshot_upload gave no https url.')
  expect(puts).toEqual([])
  expect(seen.ticketCalls.some(c => c.tool === 'confirm_screenshot')).toBe(false)
})

test('/tick-it upload with no folder, or a folder with no pictures, uploads nothing', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  expect((await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143' })).text).toBe('Usage: /tick-it upload <id> <picture folder>')
  expect((await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text).toBe('No picture files (png, jpg, gif, webp) in shots.')
  expect(seen.ticketCalls.filter(c => /screenshot/.test(c.tool))).toEqual([])
})
