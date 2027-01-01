import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { namesOf } from '../scripts/copies-check.mjs'

const root = new URL('..', import.meta.url).pathname
const read = path => readFileSync(join(root, path), 'utf8')

const BASE = {
  'hooks/command.ts': "switch (verb) {\n  case 'board': {\n  }\n  case 'drop':\n    return\n}\n",
  'hooks/trail.ts': "if (first.toLowerCase() === 'why') return\n",
  'hooks/session-hooks.ts': "await $.tool\n  .register({\n    name: 'rerun_reviewer',\n  })\n",
  'hooks/ui-evidence.ts': 'export type PictureRule = { when: string; name: string; why?: string }\nexport type RequiredPictures = { command: string }\nexport type Design = { uiPaths: string; checklist: string; requiredPictures?: RequiredPictures }\n',
  'hooks/upload-reports.ts': "export async function stewardSetting($: E, repository: string, key: 'uploadReports' | 'quiet' | 'fixHelper'): Promise<boolean> {}\n",
  'skills/retro/SKILL.md': '# Retro\n',
  'README.md': [
    '# Mod',
    'Type `/tick-it drop` to give it back.',
    'Read `/tick-it log why`.',
    'Claude calls `mcp__tick-it__rerun_reviewer`.',
    'Set `design.uiPaths` in the config.',
    '{ "checklist": [] }',
    'With `steward.quiet`, nothing starts.',
    'Run `/tick-it:retro <epic>`.',
    '`/tick-it board` opens it, and the dropdown is drop-shaped.',
  ].join('\n'),
  'skills/upload/SKILL.md': 'The `uiPaths` globs.\n',
  '.tick-it/skills/tests/SKILL.md': 'Try `/tick-it drop`.\n',
}

/** A repository with BASE on main, a branch off it, and the check's own script; `change` edits the working tree. */
function repo(change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'copies-'))
  const write = (path, text) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  for (const [path, text] of Object.entries(BASE)) write(path, text)
  for (const path of ['package.json', 'scripts/copies-check.mjs']) write(path, read(path))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'work')
  const edit = (path, from, to) => {
    const text = readFileSync(join(dir, path), 'utf8')
    assert.ok(text.includes(from), `${path} has no ${from}`)
    write(path, text.replace(from, to))
  }
  change({ dir, write, edit, git })
  return dir
}

/** npm run copies:check in the repository, against its own main. */
const run = dir => spawnSync('npm', ['run', '--silent', 'copies:check', '--', 'main'], { cwd: dir, encoding: 'utf8' })
const hits = ran => ran.stderr.split('\n').filter(Boolean).map(line => line.split(' ').slice(0, 2).join(' '))

const REMOVALS = [
  ['a removed command', ({ edit }) => edit('hooks/command.ts', "case 'drop':", "case 'give-back':"), ['.tick-it/skills/tests/SKILL.md:1: `/tick-it', 'README.md:2: `/tick-it']],
  ['a removed log subcommand', ({ edit }) => edit('hooks/trail.ts', "'why'", "'causes'"), ['README.md:3: `/tick-it']],
  ['a renamed mod tool', ({ edit }) => edit('hooks/session-hooks.ts', 'rerun_reviewer', 'run_again'), ['README.md:4: `rerun_reviewer`']],
  ['a renamed design key, in full and on its own', ({ edit }) => edit('hooks/ui-evidence.ts', 'uiPaths', 'screenPaths'), ['README.md:5: `design.uiPaths`', 'skills/upload/SKILL.md:1: `design.uiPaths`']],
  ['a removed design key named in JSON', ({ edit }) => edit('hooks/ui-evidence.ts', 'checklist: string; ', ''), ['README.md:6: `design.checklist`']],
  ['a removed steward key', ({ edit }) => edit('hooks/upload-reports.ts', " | 'quiet'", ''), ['README.md:7: `steward.quiet`']],
  ['a removed skill', ({ dir }) => rmSync(join(dir, 'skills/retro'), { recursive: true }), ['README.md:8: `/tick-it:retro`']],
  ['a renamed skill, committed', ({ dir, git }) => { renameSync(join(dir, 'skills/retro'), join(dir, 'skills/look-back')); git('add', '-A'); git('commit', '-qm', 'rename') }, ['README.md:8: `/tick-it:retro`']],
]

for (const [what, change, expected] of REMOVALS) {
  test(`${what} still named in the README or a skill fails, naming file and line`, () => {
    const ran = run(repo(change))
    assert.equal(ran.status, 1, ran.stderr)
    assert.deepEqual(hits(ran).sort(), expected)
  })
}

test('a change that removes or renames no name exits zero and prints nothing', () => {
  const ran = run(
    repo(({ edit }) => {
      edit('hooks/command.ts', "case 'drop':", "case 'drop':\n  case 'add':")
      edit('hooks/ui-evidence.ts', 'checklist: string;', 'checklist: string; workflow: string;')
      edit('README.md', '# Mod', '# The mod')
    }),
  )
  assert.equal(ran.status, 0, ran.stderr)
  assert.equal(ran.stderr, '')
})

test('a removed name whose every copy is brought up to date exits zero', () => {
  const ran = run(
    repo(({ edit }) => {
      edit('hooks/session-hooks.ts', 'rerun_reviewer', 'run_again')
      edit('README.md', 'rerun_reviewer', 'run_again')
    }),
  )
  assert.equal(ran.status, 0, ran.stderr)
})

test('a line the allow list holds is left out, and only that file and name', () => {
  const ran = run(
    repo(({ edit, write }) => {
      edit('hooks/command.ts', "case 'drop':", "case 'give-back':")
      write('scripts/copies-allow.json', JSON.stringify([{ file: 'README.md', name: '/tick-it drop', reason: 'says what it was' }]))
    }),
  )
  assert.deepEqual(hits(ran), ['.tick-it/skills/tests/SKILL.md:1: `/tick-it'])
})

test('an allow list that cannot be read, or an entry with no reason, is a check that could not run (2)', () => {
  for (const [text, said] of [
    ['nope', /is not valid JSON/],
    [JSON.stringify([{ file: 'README.md', name: 'x' }]), /must be a list/],
  ]) {
    const ran = run(repo(({ write }) => write('scripts/copies-allow.json', text)))
    assert.equal(ran.status, 2)
    assert.match(ran.stderr, said)
  }
})

test("the names are found in this repository's own code, so a removal of one is seen", () => {
  const paths = execFileSync('git', ['ls-files', 'hooks', 'skills'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  const names = namesOf(Object.fromEntries(paths.map(path => [path, read(path)])))
  for (const name of ['/tick-it take', '/tick-it done', '/tick-it log why', '/tick-it:plan-epic', 'rerun_reviewer', 'name_memories', 'upload_pictures', 'design.uiPaths', 'design.checklist', 'design.pictures.when', 'design.requiredPictures.command', 'steward.quiet', 'steward.uploadReports']) assert.ok(names.has(name), `${name} is not read from the code`)
})

test('CI runs copies:check on every pull request, against its base branch with the history to find the merge base', () => {
  const ci = read('.github/workflows/ci.yml')
  assert.match(ci, /^ {2}pull_request:\n {2}push:/m)
  assert.match(ci, /fetch-depth: 0/)
  assert.match(ci, /if: \$\{\{ !cancelled\(\) && github\.event_name == 'pull_request' \}\}\n {8}env:\n {10}BASE_REF: \$\{\{ format\('origin\/\{0\}', github\.base_ref\) \}\}\n {8}run: npm run copies:check -- "\$BASE_REF"/)
})
