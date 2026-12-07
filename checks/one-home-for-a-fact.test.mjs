import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
// Holds the ways-of-working pin, the rules file that says the mod uses it, and the overlay it points to.
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const OVERLAY = '.claude/skills/one-home-for-a-fact/SKILL.md'
// Named by the overlay as not written yet: the first change that keeps a copy makes it.
const NOT_YET = new Set(['.claude/skills/one-home-for-a-fact/kept-copies.md'])
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

/** The `ref` of the ways-of-working marketplace in the settings file. */
export const refOf = settings => JSON.parse(settings).extraKnownMarketplaces?.['tinkerbench-ways-of-working']?.source?.ref
/** A release number written in the rules file: v0.5.0, 0.5.0 or a tag with a prerelease part. */
export const releaseIn = text => /\bv?\d+\.\d+\.\d+(?:-[\w.]+)?\b/.exec(text)?.[0]
/** The files and folders a text names in backticks (a path with a slash; no glob, placeholder, line or URL). */
export const pathsIn = text =>
  [...text.matchAll(/`([^`\s]+)`/g)].map(m => m[1].replace(/:\d+$/, '')).filter(p => /^[.\w-][\w./-]*$/.test(p) && p.includes('/') && !/^\d/.test(p))

test('.claude/settings.json pins the ways-of-working marketplace to a release tag and enables the plugin', () => {
  const settings = read('.claude/settings.json')
  const ref = refOf(settings)
  assert.match(String(ref), RELEASE_TAG, `the ref is ${ref}, not a release tag such as v0.5.0`)
  assert.equal(JSON.parse(settings).enabledPlugins['ways-of-working@tinkerbench-ways-of-working'], true)
})

test('refOf and the tag pattern refuse a branch, a short name and a missing ref', () => {
  const pinned = ref => JSON.stringify({ extraKnownMarketplaces: { 'tinkerbench-ways-of-working': { source: { ref } } } })
  for (const bad of ['main', 'v0.5', '0.5.0', 'v0.5.0-pre.1', undefined]) assert.doesNotMatch(String(refOf(pinned(bad))), RELEASE_TAG)
  assert.match(refOf(pinned('v0.5.0')), RELEASE_TAG)
})

test('CLAUDE.md says the mod uses the plugin, that a shared skill is changed in the shared repository, and that the ref is the release', () => {
  const rules = read('CLAUDE.md')
  for (const words of ['uses the `ways-of-working` plugin', 'tinkerbench-studio/ways-of-working', 'is changed in that repository, not here', 'the `ref` of the `tinkerbench-ways-of-working` marketplace in `.claude/settings.json`']) assert.ok(rules.includes(words), `CLAUDE.md no longer says "${words}"`)
})

test('CLAUDE.md states no ways-of-working release number, and releaseIn finds one', () => {
  assert.equal(releaseIn(read('CLAUDE.md')), undefined, 'CLAUDE.md states a release number: the ref in .claude/settings.json is the one place')
  for (const text of ['takes v0.5.0', 'takes 0.5.0', 'v0.5.0-pre.1']) assert.ok(releaseIn(text), text)
})

test('CLAUDE.md points to the overlay', () => {
  assert.ok(read('CLAUDE.md').includes(`\`${OVERLAY}\``), `CLAUDE.md no longer names ${OVERLAY}`)
})

test('the overlay names the shared skill, says to follow it first, names the register and lists the copies written by hand', () => {
  const overlay = read(OVERLAY)
  for (const words of ['`ways-of-working:one-home-for-a-fact`', 'Follow that skill first', '## Copies still written by hand', '`.claude/skills/one-home-for-a-fact/kept-copies.md`']) assert.ok(overlay.includes(words), `the overlay no longer says "${words}"`)
  assert.ok(!/ways-of-working-one-home-for-a-fact/.test(overlay), 'the overlay names the shared skill by its package name')
})

test('every file or folder the overlay and CLAUDE.md name exists, except the register not written yet', () => {
  const missing = [...pathsIn(read(OVERLAY)), ...pathsIn(read('CLAUDE.md'))].filter(p => !NOT_YET.has(p) && !existsSync(new URL(`../${p}`, import.meta.url)))
  assert.deepEqual(missing, [], `named but missing: ${missing.join(', ')}`)
})

test('pathsIn finds a missing path and skips a glob, a placeholder and a command', () => {
  const found = pathsIn('`checks/nope.test.mjs`, `skills/<name>/SKILL.md:12`, `/tick-it`, `hooks/command.ts:30`, `checks/*.test.mjs`')
  assert.deepEqual(found, ['checks/nope.test.mjs', 'hooks/command.ts'])
})
