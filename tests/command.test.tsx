import { expect, test } from 'claude-code/testing'

import { RUN, engine, start, reports } from './helpers'
import type { Net, Seen } from './helpers'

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
  const calls = seen.ticketCalls.filter(c => /screenshot/.test(c.tool))
  expect(calls.map(c => c.tool)).toEqual(['presign_screenshot_upload', 'confirm_screenshot'])
  expect(calls[0]?.args).toEqual({ repository: 'acme/web-app', ticket: 'TCK-143', pictures: ['after.png', 'bad.png', 'before.png', 'gone.png'].map(name => ({ name, type: 'image/png' })) })
  expect(calls[1]?.args).toEqual({ repository: 'acme/web-app', ticket: 'TCK-143', names: ['after.png', 'before.png'] })
})

/** `count` pictures shots/p000.png and on, plus those named, and a fetch that accepts every PUT but a gone picture's. */
const many = (on: Parameters<typeof engine>[0], count: number, net: Net = {}, extra: string[] = []) => {
  const names = [...Array.from({ length: count }, (_, i) => `p${String(i).padStart(3, '0')}.png`), ...extra].sort()
  const seen = engine(on, { lines: 0, binary: Object.fromEntries(names.map(n => [`shots/${n}`, btoa('x')])) }, true, {}, net)
  const puts: string[] = []
  on('http.fetch', (_$, e) => {
    puts.push(e.url)
    const gone = e.url.includes('/gone')
    return { value: { status: gone ? 403 : 200, ok: !gone, headers: {}, text: '' } }
  })
  return { seen, names, puts }
}
const sizes = (seen: Seen) => seen.ticketCalls.filter(c => /screenshot/.test(c.tool)).map(c => `${c.tool.split('_')[0]} ${((c.args.pictures ?? c.args.names) as unknown[]).length}`)

test('/tick-it upload calls each screenshot tool once per 100 pictures', async ($, on) => {
  const { seen, puts } = many(on, 201)
  await start($)
  const text = (await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text
  expect(text).toContain('Uploaded 201 of 201 pictures to TCK-143.')
  expect(sizes(seen)).toEqual(['presign 100', 'confirm 100', 'presign 100', 'confirm 100', 'presign 1', 'confirm 1'])
  expect(puts.length).toBe(201)
})

test('/tick-it upload reads a batch answer too long for Claude Code from the file it is saved to', async ($, on) => {
  const { seen } = many(on, 101, { savedBatches: true })
  await start($)
  const text = (await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text
  expect(text).toContain('Uploaded 101 of 101 pictures to TCK-143.')
  expect(sizes(seen)).toEqual(['presign 100', 'confirm 100', 'presign 1', 'confirm 1'])
})

test('/tick-it upload names a picture confirm refuses, and one that would be stored over another', async ($, on) => {
  const { puts } = many(on, 0, {}, ['twin a.png', 'twin-a.png', 'unconfirmed.png'])
  await start($)
  const text = (await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text
  expect(text).toContain('Uploaded 1 of 3 pictures to TCK-143.')
  expect(text).toContain('twin a.png: uploaded and confirmed.')
  expect(text).toContain('twin-a.png: not uploaded, it would be stored over twin a.png: rename one of them.')
  expect(text).toContain('unconfirmed.png: not uploaded, confirm_screenshot: unconfirmed.png is not in storage yet.')
  expect(puts).toEqual(['https://store.example/twin a.png', 'https://store.example/unconfirmed.png'])
})

for (const tool of ['presign_screenshot_upload', 'confirm_screenshot']) {
  test(`/tick-it upload names every picture of a batch ${tool} refuses whole, with the reason`, async ($, on) => {
    const { seen, puts } = many(on, 2, { refuseBatch: tool })
    await start($)
    const text = (await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })).text
    expect(text).toContain('Uploaded 0 of 2 pictures to TCK-143.')
    for (const name of ['p000.png', 'p001.png']) expect(text).toContain(`${name}: not uploaded, ${tool}: No ticket TCK-143.`)
    expect(puts.length).toBe(tool === 'confirm_screenshot' ? 2 : 0)
    expect(seen.ticketCalls.some(c => c.tool === 'confirm_screenshot')).toBe(tool === 'confirm_screenshot')
  })
}

test('/tick-it upload with only pictures that stay unsent calls confirm_screenshot for none', async ($, on) => {
  const { seen } = many(on, 0, {}, ['bad.png', 'gone.png'])
  await start($)
  await $.command.run({ ...RUN, command: 'tick-it', args: 'upload TCK-143 shots' })
  expect(sizes(seen)).toEqual(['presign 2'])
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

const upload = ($: { tool: { call: (e: never) => Promise<unknown> } }, input: Record<string, unknown>) =>
  $.tool.call({ tool: 'mcp__tick-it__upload_pictures', tool_use_id: 'tu-upload', ...input } as never) as Promise<{ result?: string }>

test('session start registers the upload_pictures tool for Claude, with a required ticket and folder', async ($, on) => {
  const seen = engine(on, { lines: 0 })
  await start($)
  expect(seen.tools.find(t => t.name === 'upload_pictures')?.inputSchema).toMatchObject({ properties: { ticket: { type: 'string' }, folder: { type: 'string' } }, required: ['ticket', 'folder'] })
})

test('the upload_pictures tool uploads and confirms a folder, answering with the count alone when all are stored', async ($, on) => {
  const { seen, puts } = many(on, 101)
  await start($)
  expect((await upload($, { ticket: 'tck-143', folder: 'shots' })).result).toBe('Uploaded 101 of 101 pictures to TCK-143.')
  expect(sizes(seen)).toEqual(['presign 100', 'confirm 100', 'presign 1', 'confirm 1'])
  expect(puts.length).toBe(101)
})

test('the upload_pictures tool answers with one line for each failed picture and none for a stored one', async ($, on) => {
  many(on, 1, {}, ['bad.png', 'gone.png'])
  await start($)
  expect((await upload($, { ticket: 'TCK-143', folder: 'shots' })).result).toBe(
    ['Uploaded 1 of 3 pictures to TCK-143.', 'bad.png: not uploaded, presign_screenshot_upload: No such picture type.', 'gone.png: not uploaded, the PUT answered 403.'].join('\n'),
  )
})

test('the upload_pictures tool keeps the upload URL out of a failed PUT’s reason, on one line', async ($, on) => {
  engine(on, { lines: 0, binary: { 'shots/after.png': btoa('x') } })
  // A refusal's words reach the plugin as the error it catches, as a transport failure's message does.
  on('http.fetch', (_$, e) => ({ deny: `fetch failed for ${e.url}?X-Amz-Signature=secret\nsocket hang up` }) as never)
  await start($)
  const result = (await upload($, { ticket: 'TCK-143', folder: 'shots' })).result ?? ''
  expect(result).toContain('after.png: not uploaded, the PUT failed: ')
  expect(result).toContain('(url) socket hang up.')
  expect(result).not.toContain('https:')
  expect(result).not.toContain('secret')
  expect(result.split('\n').length).toBe(2)
})

for (const [what, input, why] of [
  ['no ticket', { folder: 'shots' }, 'name the ticket key, such as ABC-12, as a string'],
  ['a ticket that is not a string', { ticket: 143, folder: 'shots' }, 'name the ticket key, such as ABC-12, as a string'],
  ['a blank ticket', { ticket: ' ', folder: 'shots' }, 'name the ticket key, such as ABC-12, as a string'],
  ['no folder', { ticket: 'TCK-143' }, 'name the folder the pictures are in, as a string'],
  ['a folder that is not a string', { ticket: 'TCK-143', folder: ['shots'] }, 'name the folder the pictures are in, as a string'],
  ['a blank folder', { ticket: 'TCK-143', folder: '  ' }, 'name the folder the pictures are in, as a string'],
] as const) {
  test(`the upload_pictures tool given ${what} uploads nothing and says why`, async ($, on) => {
    const { seen, puts } = many(on, 1)
    await start($)
    expect((await upload($, input)).result).toBe(`Nothing uploaded: ${why}.`)
    expect(sizes(seen)).toEqual([])
    expect(puts).toEqual([])
  })
}

test('the upload_pictures tool takes a ticket key of any prefix, as /tick-it upload does', async ($, on) => {
  const { seen } = many(on, 1)
  await start($)
  expect((await upload($, { ticket: 'tickit-12', folder: 'shots' })).result).toBe('Uploaded 1 of 1 pictures to TICKIT-12.')
  expect(seen.ticketCalls.find(c => c.tool === 'presign_screenshot_upload')?.args.ticket).toBe('TICKIT-12')
})
