import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const workflow = read('.github/workflows/release.yml')
const jobs = workflow.split(/^jobs:\n/m)[1].split(/^ {2}(?=[a-z-]+:\n)/m).filter(Boolean)
const pin = '@3b62017c96ef699ebedcd21924707f313a96e8f0 # v1.3.0'
// The push job pins the release with the prerelease mode (tinkerbench-studio/github-actions v1.5.0, TCK-2).
const prereleasePin = '@cd518020986828e67199a61aa47e24069967cc26 # v1.5.0'
const uses = (job, action, at = pin) => job.includes(`uses: tinkerbench-studio/github-actions/${action}${at}`)
/** The copies a job passes to its action, one entry a line, from the `copies: |` block. */
const copiesOf = job => (/^ {10}copies: \|\n((?: {12}.*\n)+)/m.exec(job)?.[1] ?? '').split('\n').map(l => l.trim()).filter(Boolean)
const check = jobs.find(j => /^ {4}name: Plugin version$/m.test(j))
const release = jobs.find(j => /^release:/.test(j))

test('release.yml checks a pull request with version-check in a job named Plugin version', () => {
  assert.ok(check, 'no job is named Plugin version')
  assert.ok(uses(check, 'version-check'), 'the Plugin version job does not run version-check at the pin')
  assert.match(check, /fetch-depth: 0/)
})

test('the push job writes a prerelease with version-raise at its pin, commits on the merge, tags, pushes the tag only, one run at a time', () => {
  assert.ok(release, 'no release job')
  assert.ok(uses(release, 'version-raise', prereleasePin), 'the release job does not run version-raise at the prerelease pin')
  for (const words of ['/hooks/**', '/skills/**', '/types/**', '/.claude-plugin/plugin.json', 'before: ${{ github.event.before }}', 'prerelease: pre', 'ref: ${{ github.sha }}', 'fetch-tags: true', 'group: release', 'cancel-in-progress: false', 'git commit -am "Prerelease v$VERSION"', 'git tag "v$VERSION"', 'git push origin "refs/tags/v$VERSION"', 'gh release create "v$VERSION"']) assert.ok(release.includes(words), `release job no longer has ${words}`)
})

test('every step that commits, tags or releases runs only when the raise wrote a version, so a merge of other paths tags nothing', () => {
  const steps = release.split(/^ {6}- /m).slice(1)
  const acting = steps.filter(s => /git commit|git tag|gh release|git push/.test(s))
  assert.equal(acting.length, 1)
  assert.match(acting[0], /^ {8}if: steps\.raise\.outputs\.raised == 'true'$/m)
})

test("the push job checks main's head is the merge after the push and fails when it is not", () => {
  const push = release.indexOf('git push')
  const check = release.indexOf('git fetch origin main')
  assert.ok(push > 0 && check > push, 'the head check is not after the push')
  assert.match(release.slice(check), /FETCH_HEAD\)" != "\$MERGE"[\s\S]*exit 1/)
})

test('a prerelease build: its three copies, written by the release job, agree, and get_mod_config sends that version as modVersion', () => {
  // Build the prerelease tree in memory: each copy of the real files, rewritten to 0.50.44-pre.2 by the pattern release.yml names.
  const version = '0.50.44-pre.2'
  const built = Object.fromEntries(copiesOf(check).map(line => {
    const [file, pattern] = line.split(/\s+(.*)/s)
    const text = read(file)
    if (!pattern) return [file, JSON.parse(text).version === undefined ? text : { ...JSON.parse(text), version }]
    const found = new RegExp(pattern).exec(text)
    return [file, text.replace(found[0], found[0].replace(found[1], version))]
  }))
  const plugin = built['.claude-plugin/plugin.json']
  const state = /MOD_VERSION = '([^']+)'/.exec(built['hooks/state.ts'])[1]
  const fixture = JSON.parse(built['tests/contract-fixtures.json']).calls.find(c => c.tool === 'get_mod_config')
  assert.deepEqual([plugin.version, state, fixture.args.modVersion], [version, version, version])
  // The mod sends MOD_VERSION, whatever it holds, as modVersion to get_mod_config.
  assert.match(read('hooks/tickit.ts'), /'get_mod_config', .*modVersion: MOD_VERSION\b/)
})

test('the scripts the shared actions replaced are gone', () => {
  for (const file of ['scripts/raise-version.mjs', 'scripts/plugin-version.mjs']) assert.ok(!existsSync(new URL(`../${file}`, import.meta.url)), `${file} is back`)
})

test('the copies release.yml names are the same in both jobs and agree in the repository, each pattern matching its file once', () => {
  const copies = copiesOf(check)
  assert.equal(copies.length, 3)
  assert.deepEqual(copiesOf(release), copies)
  const versions = copies.map(line => {
    const [file, pattern] = line.split(/\s+(.*)/s)
    const text = read(file)
    if (!pattern) return JSON.parse(text).version
    const found = [...text.matchAll(new RegExp(pattern, 'g'))]
    assert.equal(found.length, 1, `${file}: ${pattern} matches ${found.length} times`)
    return found[0][1]
  })
  versions.forEach((v, i) => assert.match(String(v), /^\d+\.\d+\.\d+(-pre\.\d+)?$/, `${copies[i]} has no version`))
  assert.equal(new Set(versions).size, 1, `the copies disagree: ${versions}`)
})

test('.tick-it/config.json has no Plugin version merge rule and the skill it used to resolve with is the flow description', () => {
  assert.deepEqual(JSON.parse(read('.tick-it/config.json')).mergeChecks, [])
})

test('the README says a pull request leaves the version and a merge publishes a prerelease tag', () => {
  const readme = read('README.md')
  for (const words of ['A pull request leaves `version` as it is', 'the release job (`.github/workflows/release.yml`) commits `<next patch of the last full release>-pre.<n>` on top of the merge', 'tags that commit `v<version>-pre.<n>`', 'main keeps the last full release']) assert.ok(readme.includes(words), `README no longer says "${words}"`)
})

test("a dispatched release raises from the last full release, whatever prereleases there are: the README's example, asserted", () => {
  const bump = (version, part) => {
    const [major, minor, patch] = version.split('.').map(Number)
    return { patch: [major, minor, patch + 1], minor: [major, minor + 1, 0], major: [major + 1, 0, 0] }[part].join('.')
  }
  const example = /After `v0\.50\.43`, `v0\.50\.44-pre\.1` and `v0\.50\.44-pre\.2`, a dispatched release with part `patch` releases `(\S+)` and with part `minor` releases `(\S+)`/.exec(read('README.md'))
  assert.ok(example, "the README's example is missing")
  assert.deepEqual([example[1], example[2]], [bump('0.50.43', 'patch'), bump('0.50.43', 'minor')])
  assert.deepEqual([example[1], example[2]], ['0.50.44', '0.51.0'])
  // The dispatched job finds the last full release by leaving the prerelease tags out.
  const lastFull = tags => tags.filter(t => !/^v\d+\.\d+\.\d+-/.test(t)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  assert.equal(lastFull(['v0.50.43', 'v0.50.44-pre.1', 'v0.50.44-pre.2']), 'v0.50.43')
  assert.ok(read('.github/workflows/release.yml').includes("grep -Ev '^v[0-9]+\\.[0-9]+\\.[0-9]+-'"), 'the dispatched job no longer leaves prerelease tags out')
})

test('the push job never commits to main and releases only as a prerelease that is not the latest', () => {
  assert.ok(!/HEAD:main|origin main\b.*push|push.*origin main\b/.test(release.replace('git fetch origin main', '')), 'the push job pushes to main')
  assert.ok(!/git push origin(?! "refs\/tags\/)/.test(release), 'the push job pushes something other than the tag')
  const creates = release.split('\n').filter(l => l.includes('gh release create'))
  assert.ok(creates.length > 0)
  for (const l of creates) {
    assert.match(l, / --prerelease( |$)/)
    assert.match(l, / --latest=false( |$)/)
  }
})
