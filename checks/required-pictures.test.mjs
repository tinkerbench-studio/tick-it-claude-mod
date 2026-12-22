import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { MAX_ENTRIES, OverLimit, parseRequired, uncovered, uncoveredLines } from '../scripts/required-pictures.mjs'

const CHECK = new URL('../scripts/ui-evidence-check.mjs', import.meta.url).pathname
const REQUIRED = ['dark', 'light'].flatMap(v => [{ for: 'board', name: `board-${v}` }, { for: 'buttons', name: `buttons-${v}` }])
const OUTPUT = { touched: [{ kind: 'page', id: 'board', file: 'shots.mjs' }, { kind: 'story', id: 'buttons', file: 'b.stories.tsx' }], required: REQUIRED }

test('a picture covers a name as it is, with -before-after, or as a -before and -after pair, and one half does not', () => {
  const missing = pictures => uncovered(REQUIRED, pictures).map(r => r.name)
  assert.deepEqual(missing(['board-dark.png', 'board-light.png', 'buttons-dark.png', 'buttons-light.png']), [])
  assert.deepEqual(missing(['board-dark-before-after.png', 'board-light-before-after.png', 'buttons-dark.png', 'buttons-light.png']), [])
  assert.deepEqual(missing(['board-dark-before.png', 'board-dark-after.png', 'board-light.png', 'buttons-dark.png', 'buttons-light.png']), [])
  assert.deepEqual(missing(['board-dark-before.png', 'board-light.png', 'buttons-dark.png', 'buttons-light.png']), ['board-dark'])
  assert.deepEqual(uncoveredLines(uncovered(REQUIRED, ['board-dark.png', 'board-light.png', 'buttons-dark.png']), OUTPUT.touched), ['story buttons (b.stories.tsx) has no confirmed picture (needs buttons-light)'])
})

test('a value with spaces is the contract, and is shown as plain text; control characters are not the contract', () => {
  const spaced = { touched: [{ kind: 'story', id: 'a b', file: 'src/My Component.tsx' }], required: [{ for: 'a b', name: 'a b-dark' }] }
  assert.deepEqual(parseRequired(JSON.stringify(spaced)), spaced)
  assert.deepEqual(uncoveredLines(spaced.required, spaced.touched), ['story a b (src/My Component.tsx) has no confirmed picture (needs a b-dark)'])
  assert.deepEqual(uncoveredLines([{ for: 'x', name: 'n<b>`$' }]), ['x has no confirmed picture (needs n b)'])
  const bad = o => () => parseRequired(JSON.stringify(o))
  assert.throws(bad({ touched: [], required: [{ for: 'a\nb', name: 'n' }] }), /not the contract/)
})

/** A repository whose shared component changed, with a fake required-pictures command (a node file) that prints what it is given. */
function repo(command, output = OUTPUT) {
  const dir = mkdtempSync(join(tmpdir(), 'required-'))
  const files = {
    '.tick-it/config.json': JSON.stringify({ design: { uiPaths: ['ui/**'], requiredPictures: { command } } }),
    'ui/Button.tsx': 'export const Button = 1\n',
    'fake.mjs': `import { readFileSync } from 'node:fs'\nconst paths = readFileSync(0, 'utf8').split('\\n').filter(Boolean)\nif (!paths.includes('ui/Button.tsx')) { console.error('no Button in ' + paths); process.exit(4) }\nprocess.stdout.write(readFileSync('output.json'))\n`,
    'output.json': typeof output === 'string' ? output : JSON.stringify(output),
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'base')
  writeFileSync(join(dir, 'ui/Button.tsx'), 'export const Button = 2\n')
  return dir
}
const run = (dir, ...args) => spawnSync('node', [CHECK, 'TCK-9', '--base', 'main', ...args], { cwd: dir, encoding: 'utf8' })

test('--required-pictures over a shared-component diff names the touched stories and pages and each required picture with none', () => {
  const ran = run(repo(['node', 'fake.mjs']), '--required-pictures', '--pictures', 'board-dark.png,board-light.png,buttons-dark-before.png,buttons-dark-after.png')
  assert.equal(ran.status, 1)
  assert.match(ran.stdout, /touches 1 stories and 1 pages\n {2}page board\n {2}story buttons/)
  assert.match(ran.stderr, /story buttons \(b\.stories\.tsx\) has no confirmed picture \(needs buttons-light\)/)
  assert.doesNotMatch(ran.stderr, /board/)
})

test('--required-pictures fails naming the command when it cannot run, and passes a shell metacharacter literally', () => {
  // The argument reaches the command as it is: no shell reads it, so the command runs and the pictures it names are missing.
  const literal = run(repo(['node', 'fake.mjs', '; echo $HOME']), '--required-pictures', '--pictures', 'x.png')
  assert.equal(literal.status, 1)
  assert.match(literal.stdout, /touches 1 stories and 1 pages/)
  assert.match(literal.stderr, /needs board-dark, board-light/)
  const gone = run(repo(['no-such-design-tool', 'a; echo $HOME']), '--required-pictures', '--pictures', 'x.png')
  assert.equal(gone.status, 1)
  assert.match(gone.stderr, /the design\.requiredPictures command \(no-such-design-tool a; echo \$HOME\) could not say which pictures are required: /)
})

test('the command may run for 60 seconds by default', async () => {
  const { REQUIRED_TIMEOUT_MS } = await import('../scripts/required-pictures.mjs')
  assert.equal(REQUIRED_TIMEOUT_MS, 60_000)
})

test('an entry marked unchanged needs no picture, an unmarked one does, and unchanged must be a boolean', () => {
  const required = [{ for: 'board', name: 'board-dark', unchanged: true }, { for: 'buttons', name: 'buttons-dark' }]
  assert.deepEqual(uncovered(required, []).map(r => r.name), ['buttons-dark'])
  assert.deepEqual(parseRequired(JSON.stringify({ touched: [], required })).required, required)
  assert.throws(() => parseRequired(JSON.stringify({ touched: [], required: [{ for: 'a', name: 'n', unchanged: 'yes' }] })), /unchanged/)
})

// The size of the change that hit the old 500-entry cap: 577 stories and pages, three pictures each.
const BIG = {
  touched: Array.from({ length: 577 }, (_, i) => ({ kind: 'story', id: `story-${i}`, file: `ui/s${i}.stories.tsx` })),
  required: Array.from({ length: 577 }, (_, i) => ['dark', 'light', 'phone'].map(v => ({ for: `story-${i}`, name: `story-${i}-${v}` }))).flat(),
}
const given = required => required.map(r => `${r.name}.png`).join(',')

test('577 touched and 1731 required entries are read: all covered passes', () => {
  assert.equal(BIG.required.length, 1731)
  const ran = run(repo(['node', 'fake.mjs'], BIG), '--required-pictures', '--pictures', given(BIG.required))
  assert.equal(ran.status, 0, ran.stderr)
  assert.match(ran.stdout, /touches 577 stories and 0 pages/)
})

test('a refusal for many missing pictures is short and says how many are missing', () => {
  const ran = run(repo(['node', 'fake.mjs'], BIG), '--required-pictures', '--pictures', 'x.png')
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /1731 required pictures are missing, for 577 stories and pages/)
  assert.match(ran.stderr, /story story-9 \(/)
  assert.doesNotMatch(ran.stderr, /story story-10 \(/)
  assert.ok(ran.stderr.length < 2000, `${ran.stderr.length} characters`)
})

test('a story or page with many missing pictures names a few and counts the rest', () => {
  const missing = Array.from({ length: 8 }, (_, i) => ({ for: 'a', name: `a-${i}` }))
  assert.deepEqual(uncoveredLines(missing), ['8 required pictures are missing, for 1 stories and pages: only some are named here, and the design.requiredPictures command lists them all', 'a has no confirmed picture (needs a-0, a-1, a-2, a-3, a-4 and 3 more)'])
  assert.deepEqual(uncoveredLines(missing.slice(0, 5)), ['a has no confirmed picture (needs a-0, a-1, a-2, a-3, a-4)'])
})

test('at that size an entry marked unchanged needs no picture', () => {
  const marked = { ...BIG, required: BIG.required.map((r, i) => (i < 1728 ? { ...r, unchanged: true } : r)) }
  const ran = run(repo(['node', 'fake.mjs'], marked), '--required-pictures', '--pictures', 'x.png')
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /story story-576 .*needs story-576-dark, story-576-light, story-576-phone\)/)
  assert.doesNotMatch(ran.stderr, /story-575|are missing/)
  const rest = run(repo(['node', 'fake.mjs'], marked), '--required-pictures', '--pictures', given(BIG.required.slice(1728)))
  assert.equal(rest.status, 0, rest.stderr)
})

const listOf = n => Array.from({ length: n }, () => ({ for: 'a', name: 'n' }))

test('a list over the limit is refused with the count and the limit; one at the limit is read', () => {
  assert.equal(parseRequired(JSON.stringify({ touched: [], required: listOf(MAX_ENTRIES) })).required.length, 10_000)
  const touched = Array.from({ length: 10_001 }, () => ({ kind: 'story', id: 'a', file: 'f' }))
  assert.throws(() => parseRequired(JSON.stringify({ touched, required: [] })), e => e instanceof OverLimit && e.message === 'it lists 10001 touched entries, over the limit of 10000')
  const ran = run(repo(['node', 'fake.mjs'], { touched: [], required: listOf(10_001) }), '--required-pictures', '--pictures', 'x.png')
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /\(node fake\.mjs\) lists more than is read: it lists 10001 required entries, over the limit of 10000/)
  assert.doesNotMatch(ran.stderr, /not the contract|could not say/)
})

test('output over the byte limit is refused with the limit, not as output that could not be read', () => {
  const ran = run(repo(['node', 'fake.mjs'], 'x'.repeat((1 << 22) + 1)), '--required-pictures', '--pictures', 'x.png')
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /lists more than is read: its output is over the limit of 4194304 bytes/)
  assert.doesNotMatch(ran.stderr, /not the contract|not JSON|could not say/)
})
