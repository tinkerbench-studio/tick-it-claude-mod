#!/usr/bin/env node
/**
 * Lists the lines that still name a /tick-it command, mod tool or config key this change removed or renamed:
 * `npm run copies:check [-- <branch>]`, against the merge base of HEAD and the branch (origin/main when not given).
 *
 * The names are read from the code, at the merge base and again in the working tree, so no list is kept by hand:
 * - commands: the `case` verbs of hooks/command.ts, the `log` subcommands of hooks/trail.ts and the plugin's skills (/tick-it:<name>)
 * - mod tools: each `tool.register({ name })` in hooks/
 * - config keys of .tick-it/config.json: the fields of the Design, PictureRule and RequiredPictures types (hooks/ui-evidence.ts)
 *   and the keys stewardSetting takes (hooks/upload-reports.ts)
 * A name that was there and is gone is one the change removed or renamed. Each line of the README or a skill that still names it
 * is printed as file:line. A line that is right as it stands is listed in scripts/copies-allow.json as
 * { "file", "name", "reason" }, with the name as printed.
 *
 * Exits 0 when nothing is stale, 1 when it printed hits, 2 when it could not run (no merge base, a bad allow file).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOW = 'scripts/copies-allow.json'
/** Where a copy of a name lives: the README, the plugin's skills and the repository's own. */
const SEARCHED = /^(?:README\.md$|skills\/|\.claude\/skills\/|\.tick-it\/skills\/)/
/** Where the names are read from. */
const SOURCES = /^(?:hooks\/.*\.tsx?|skills\/[^/]+\/SKILL\.md)$/

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const all = (text, pattern) => [...text.matchAll(pattern)].map(m => m[1])

/** The names the sources ({ path: text }) define, as a map of the name as printed to its kind. */
export function namesOf(sources) {
  const of = path => sources[path] ?? ''
  const names = new Map()
  for (const verb of all(of('hooks/command.ts'), /^\s*case '([a-z-]+)':/gm)) names.set(`/tick-it ${verb}`, 'command')
  for (const verb of all(of('hooks/trail.ts'), /first\.toLowerCase\(\) === '([a-z-]+)'/g)) names.set(`/tick-it log ${verb}`, 'command')
  for (const [path, text] of Object.entries(sources)) {
    const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1]
    if (skill !== undefined) names.set(`/tick-it:${skill}`, 'command')
    for (const tool of all(text, /\btool\s*\.register\(\{\s*name: '([a-z_]+)'/g)) names.set(tool, 'tool')
  }
  for (const [type, prefix] of [
    ['Design', 'design'],
    ['PictureRule', 'design.pictures'],
    ['RequiredPictures', 'design.requiredPictures'],
  ]) {
    const body = new RegExp(`^export type ${type} = \\{(.*)\\}\\s*$`, 'm').exec(of('hooks/ui-evidence.ts'))?.[1] ?? ''
    for (const field of all(body, /(?:^|;)\s*(\w+)\??:/g)) names.set(`${prefix}.${field}`, 'config key')
  }
  const steward = /function stewardSetting\([^)]*\bkey: ([^)]*)\)/.exec(of('hooks/upload-reports.ts'))?.[1] ?? ''
  for (const key of all(steward, /'(\w+)'/g)) names.set(`steward.${key}`, 'config key')
  return names
}

/** How a line names a removed name. */
export function patternOf(name, kind) {
  if (name.startsWith('/tick-it:')) return new RegExp(`${escape(name.slice(1))}(?![\\w-])`)
  if (kind === 'command') return new RegExp(`${name.split(' ').map(escape).join('\\s+')}(?![\\w-])`)
  if (kind === 'tool') return new RegExp(`(?:mcp__tick-it__|(?<!\\w))${escape(name)}(?!\\w)`)
  // A config key: in full, as `leaf` in backticks or "leaf": in JSON, and a camelCase leaf (one no English sentence holds) on its own.
  const leaf = name.slice(name.lastIndexOf('.') + 1)
  const bare = /[a-z][A-Z]/.test(leaf) ? `|(?<!\\w)${leaf}(?!\\w)` : ''
  return new RegExp(`(?<![\\w.])${escape(name)}(?!\\w)|\`${leaf}\`|"${leaf}"\\s*:${bare}`)
}

/** What is wrong with the allow list: it is a list of entries, each with a file, a name and a reason. */
function allowProblem(allow) {
  const filled = value => typeof value === 'string' && value.trim() !== ''
  if (Array.isArray(allow) && allow.every(e => filled(e?.file) && filled(e?.name) && filled(e?.reason))) return undefined
  return `${ALLOW} must be a list of { "file", "name", "reason" } entries, none of them empty.`
}

/** The lines to print for a change: before and after are the sources at each side, files the searched files ({ path, text }). */
export function check({ before, after, files, allow = [] }) {
  const now = namesOf(after)
  const removed = [...namesOf(before)].filter(([name]) => !now.has(name))
  const problems = []
  for (const [name, kind] of removed) {
    const pattern = patternOf(name, kind)
    for (const { path, text } of files)
      text.split('\n').forEach((line, index) => {
        if (pattern.test(line) && !allow.some(e => e.file === path && e.name === name))
          problems.push(`${path}:${index + 1}: \`${name}\` is a ${kind} this change removed or renamed; bring this line up to date, or list it in ${ALLOW} with a reason.`)
      })
  }
  return problems
}

/** Runs the check on a checkout, against the merge base of HEAD and the branch. */
export function run(root, branch = 'origin/main') {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] })
  const list = (...args) => git(...args).split('\0').filter(Boolean)
  const from = git('merge-base', branch, 'HEAD').trim()
  const here = list('ls-files', '-z', '--cached', '--others', '--exclude-standard').filter(path => existsSync(join(root, path)))
  const read = path => readFileSync(join(root, path), 'utf8')
  const sourcesOf = (paths, textOf) => Object.fromEntries(paths.filter(path => SOURCES.test(path)).map(path => [path, textOf(path)]))
  let allow
  try {
    allow = existsSync(join(root, ALLOW)) ? JSON.parse(read(ALLOW)) : []
  } catch (error) {
    throw new Error(`${ALLOW} is not valid JSON: ${error.message}`)
  }
  const bad = allowProblem(allow)
  if (bad !== undefined) throw new Error(bad)
  return check({
    before: sourcesOf(list('ls-tree', '-r', '-z', '--name-only', from), path => git('show', `${from}:${path}`)),
    after: sourcesOf(here, read),
    files: here.filter(path => SEARCHED.test(path)).map(path => ({ path, text: read(path) })),
    allow,
  })
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let problems
  try {
    problems = run(process.cwd(), process.argv[2] || 'origin/main')
  } catch (error) {
    console.error(`copies:check could not run: ${error.message}\nIt needs the branch it compares with (git fetch origin main), or another one as its argument.`)
    process.exit(2)
  }
  for (const problem of problems) console.error(problem)
  process.exit(problems.length > 0 ? 1 : 0)
}
