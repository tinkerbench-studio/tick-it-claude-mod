import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
// A review stops through one function (stopReview, TCM-223), so that no stop goes without its stop code, its notice and the dropping of what was queued.
// This fails on a `phase` given 'stopped', and on a `report` call or `status` given 'stopped', anywhere else in hooks/.
// It reads the source, not the types: a 'stopped' held in a variable first is not seen.

const STOP = { file: 'reviews.ts', function: 'stopReview' }

// A function is the innermost `function name` around the line; a new exception is one more entry, with why it is not stopReview.
const EXCEPTIONS = [
  { file: 'turn.ts', function: 'endMergeOnly', reason: 'A merge-only end: the session has no review to stop, only itself.' },
  { file: 'turn.ts', function: 'reportGivenBack', reason: 'Giving a ticket back: the session ends with no review of the ticket to stop.' },
  { file: 'work.ts', function: 'finish', reason: 'Giving a ticket back (put back in Ready): the session ends with no review of the ticket to stop.' },
  { file: 'turn.ts', function: 'reportStillStopped', reason: 'Re-reporting an already stopped session, to hear a resume.' },
  { file: 'reviews.ts', function: 'checkIn', reason: 'Re-reporting an already stopped steward, to hear a resume.' },
  { file: 'backstops.ts', function: 'stopWith', reason: 'The backstop stop: it holds the mod’s prompts, keeps what is queued and leaves the review as it was.' },
]

const PUNCTUATION = ['===', '!==', '...', '=>', '==', '!=', '??', '?.', '||', '&&']
const COMPARE = new Set(['===', '!==', '==', '!='])
const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])

/** The source as tokens, without comments: enough of TypeScript and JSX for what is read here. */
function tokens(source) {
  const out = []
  const templates = []
  let depth = 0
  let line = 1
  let i = 0
  const push = (type, text) => out.push({ type, text, line })
  // Reads template text up to its end or its next `${`.
  const template = () => {
    while (i < source.length && source[i] !== '`') {
      if (source.startsWith('${', i)) {
        templates.push(depth)
        depth++
        push('punct', '{')
        i += 2
        return
      }
      if (source[i] === '\\') i++
      if (source[i] === '\n') line++
      i++
    }
    i++
  }
  while (i < source.length) {
    const c = source[i]
    const rest = source.slice(i, i + 3)
    if (c === '\n') line++
    if (/\s/.test(c)) i++
    else if (rest.startsWith('//')) i = (source.indexOf('\n', i) + 1 || source.length + 1) - 1
    else if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', i + 2)
      line += source.slice(i, end).split('\n').length - 1
      i = end + 2
    } else if (c === '`') {
      push('string', '`')
      i++
      template()
    } else if (c === '}' && templates.at(-1) === depth - 1) {
      templates.pop()
      depth--
      push('punct', '}')
      i++
      template()
    } else {
      // A quote or slash that does not close on its line is JSX text or a division, not the start of a literal.
      const last = out.at(-1)
      const regexHere = c === '/' && (last === undefined || (last.type === 'punct' && ![')', ']', '}', '<'].includes(last.text)) || ['return', 'typeof', 'case'].includes(last.text))
      // An apostrophe straight after a letter is JSX text (can't), though another quote follows on the line.
      const literal = (c === "'" || c === '"') && !/[A-Za-z]/.test(source[i - 1] ?? '') ? /^(['"])(?:\\.|(?!\1)[^\\\n])*\1/.exec(source.slice(i)) : c === '/' && regexHere ? /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(source.slice(i)) : null
      const word = /^[A-Za-z_$0-9]+/.exec(source.slice(i))
      if (literal !== null) {
        push(c === '/' ? 'regex' : 'string', c === '/' ? literal[0] : literal[0].slice(1, -1))
        i += literal[0].length
      } else if (word !== null) {
        push('word', word[0])
        i += word[0].length
      } else {
        const punct = PUNCTUATION.find(p => source.startsWith(p, i)) ?? c
        if (punct === '{') depth++
        if (punct === '}') depth--
        push('punct', punct)
        i += punct.length
      }
    }
  }
  return out
}

/** The index of the bracket closing the one at `open`. */
function closing(all, open) {
  let depth = 0
  for (let i = open; i < all.length; i++) {
    if (OPEN.has(all[i].text) && all[i].type === 'punct') depth++
    if (CLOSE.has(all[i].text) && all[i].type === 'punct' && --depth === 0) return i
  }
  return all.length
}

/** Each `function name` with the tokens of its body, past a return type that has braces of its own. */
function functions(all) {
  const found = []
  all.forEach((t, at) => {
    if (t.text !== 'function' || all[at + 1]?.type !== 'word') return
    let i = at + 2
    while (all[i] !== undefined && all[i].text !== '(') i++
    let angle = 0
    for (i = closing(all, i) + 1; i < all.length; i++) {
      const text = all[i].text
      if (text === '<') angle++
      else if (text === '>') angle--
      else if (text === '{' && angle === 0 && ![':', '|', '&', '=>'].includes(all[i - 1].text)) break
      else if (OPEN.has(text)) i = closing(all, i)
    }
    found.push({ name: all[at + 1].text, from: i, to: closing(all, i) })
  })
  return found
}

/** The tokens of the expression starting at `from`, up to the `,`, `;` or bracket that ends it. */
function expression(all, from) {
  let i = from
  for (; i < all.length; i++) {
    const { type, text } = all[i]
    if (type !== 'punct') continue
    if (OPEN.has(text)) i = closing(all, i)
    else if (CLOSE.has(text) || text === ',' || text === ';') break
  }
  return all.slice(from, i)
}

/** Whether the expression can be 'stopped': the string is in it other than as a side of a comparison. */
const canBeStopped = part => part.some((t, i) => t.type === 'string' && t.text === 'stopped' && !COMPARE.has(part[i - 1]?.text) && !COMPARE.has(part[i + 1]?.text))

/** Every place a source writes or reports a stop, with the function it is in. */
function stops(file, source) {
  const all = tokens(source)
  const braces = all.reduce((n, t) => n + (t.type !== 'punct' ? 0 : t.text === '{' ? 1 : t.text === '}' ? -1 : 0), 0)
  assert.equal(braces, 0, `${file}: its braces do not pair up as read, so its functions cannot be told apart`)
  const named = functions(all)
  const found = []
  all.forEach((t, i) => {
    let kind
    if ((t.text === 'phase' || t.text === 'status') && [':', '='].includes(all[i + 1]?.text) && canBeStopped(expression(all, i + 2))) kind = t.text === 'phase' ? 'write' : 'report'
    if (t.text === 'report' && all[i + 1]?.text === '(' && all[i - 1]?.text !== 'function' && all[i - 1]?.text !== '.') {
      const first = expression(all, i + 2)
      if (canBeStopped(expression(all, i + 3 + first.length))) kind = 'report'
    }
    if (kind === undefined) return
    const inside = named.filter(f => f.from < i && i < f.to).at(-1)
    found.push({ file, function: inside?.name ?? '(no function)', line: t.line, kind })
  })
  return found
}

const same = (a, b) => a.file === b.file && a.function === b.function
const outside = found => found.filter(s => !same(s, STOP) && !EXCEPTIONS.some(e => same(e, s))).map(s => `hooks/${s.file}:${s.line}: a stop ${s.kind === 'write' ? 'written' : 'reported'} in ${s.function}, not through ${STOP.function}`)

const HOOKS = new URL('../hooks/', import.meta.url)
const inHooks = readdirSync(HOOKS, { recursive: true })
  .filter(name => /\.tsx?$/.test(name))
  .flatMap(name => stops(name, readFileSync(new URL(name, HOOKS), 'utf8')))

test('hooks/ stops a review only through the one stop function', () => {
  assert.deepEqual(outside(inHooks), [])
})

test('the one stop function and each exception still stops, and each exception says why', () => {
  for (const entry of [STOP, ...EXCEPTIONS]) assert.ok(inHooks.some(s => same(s, entry)), `${entry.file} ${entry.function} stops nothing: take it off the list`)
  for (const entry of EXCEPTIONS) assert.ok(entry.reason?.length > 0, entry.function)
})

const found = body => outside(stops('new.ts', `export async function elsewhere($: EngineInterface, s: Steward): Promise<{ ok: boolean }> {\n${body}\n}`))

test('a direct stopped steward write fails', () => {
  for (const body of [
    "await setSteward($, { ...s, phase: 'stopped', note })",
    "await update($, steward, v => (v === null ? v : { ...v, 'phase': 'stopped' as const }))",
    "now.phase = 'stopped'",
    "await setSteward($, { ...s, phase: failed ? 'stopped' : 'done' })",
    "const why = `stopped: ${await setSteward($, { ...s, phase: 'stopped' })}`",
  ])
    assert.deepEqual(found(body), ['hooks/new.ts:2: a stop written in elsewhere, not through stopReview'], body)
})

test('a direct stop report fails', () => {
  for (const body of [
    "await report($, 'stopped', note, true)",
    "await report($, ended ? 'done' : 'stopped', note)",
    "await callTickit($, REPORT_TOOL, { session, status: 'stopped' })",
  ])
    assert.deepEqual(found(body), ['hooks/new.ts:2: a stop reported in elsewhere, not through stopReview'], body)
})

test('an edit that only changes the note or fixing of a stopped steward passes', () => {
  for (const body of [
    "await update($, steward, v => (v?.phase === 'stopped' ? { ...v, note: 'stopped by you' } : v))",
    "await update($, steward, v => (v === null ? v : { ...v, fixing: false }))",
    "if (s.phase === 'stopped') await setSteward($, { ...s, note })",
    "await report($, 'done', s.phase === 'stopped' ? s.note : undefined)",
    "await report($, s.phase === 'stopped' ? 'done' : 'working', s.note)",
    "await setSteward($, { ...s, phase: 'stopped' !== s.phase ? s.phase : 'done' })",
    "// phase: 'stopped'\nreturn <Text>can't {s.phase !== 'stopped' && <Button />}</Text>",
  ])
    assert.deepEqual(found(body), [], body)
})

test('an exception covers its own function, not the next one in its file', () => {
  const source = "async function stopWith($) {\n  await report($, 'stopped', a)\n}\nasync function other($) {\n  await report($, 'stopped', a)\n}"
  assert.deepEqual(outside(stops('backstops.ts', source)), ['hooks/backstops.ts:5: a stop reported in other, not through stopReview'])
})
