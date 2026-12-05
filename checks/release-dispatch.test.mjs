import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// Run with: node --test checks/*.test.mjs
const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
const top = workflow.split(/^jobs:\n/m)
const header = top[0]
const jobs = top[1].split(/^ {2}(?=[a-z-]+:\n)/m).filter(Boolean)
const dispatch = jobs.find(j => /^dispatch:/.test(j)) ?? ''
const release = jobs.find(j => /^release:/.test(j)) ?? ''
const inputsBlock = /^ {2}workflow_dispatch:\n {4}inputs:\n((?: {6,}.*\n)+)/m.exec(header)?.[1] ?? ''

test('workflow_dispatch has the inputs part (a choice), sha and release, and the run is named by release', () => {
  assert.ok(/^ {6}part:\n(?: {8}.*\n)*? {8}type: choice\n(?: {8}.*\n)*? {8}options: \[patch, minor, major\]/m.test(inputsBlock), 'part is not a choice of patch, minor, major')
  for (const name of ['sha', 'release']) assert.match(inputsBlock, new RegExp(`^ {6}${name}:\\n(?: {8}.*\\n)*? {8}required: false`, 'm'), `${name} is not an optional input`)
  assert.match(header, /^run-name: .*inputs\.release/m)
})

test('the dispatched job has the four refusals, each before the commit step', () => {
  assert.ok(dispatch, 'no dispatch job')
  const commit = dispatch.indexOf('git commit')
  assert.ok(commit > 0, 'the dispatched job no longer commits')
  for (const words of ['!= "refs/heads/main"', 'is not main\'s head', 'Refused: nothing under hooks/, skills/, types/ or .claude-plugin/plugin.json changed', 'already exists']) {
    const at = dispatch.indexOf(words)
    assert.ok(at >= 0, `the dispatched job no longer refuses with ${words}`)
    assert.ok(at < commit, `${words} comes after the commit`)
  }
  assert.equal((dispatch.match(/^ {12}exit 1$/gm) ?? []).length, 5)
})

test('the dispatched job raises with version-raise by part, tags and cuts the latest full release', () => {
  for (const words of ['version-raise@3b62017c96ef699ebedcd21924707f313a96e8f0', 'part: ${{ inputs.part }}', 'git commit -am "Raise the plugin version to $VERSION"', 'git push origin HEAD:main', 'gh release create "v$VERSION"', '--generate-notes', '--latest', '--prerelease=false']) assert.ok(dispatch.includes(words), `the dispatched job no longer has ${words}`)
})

test('the inputs reach the steps only through env, never inside a command line', () => {
  for (const input of ['sha', 'part', 'release']) {
    for (const line of dispatch.split('\n')) {
      if (!line.includes(`inputs.${input}`)) continue
      assert.match(line, /^\s+(?:[A-Z_]+|part|with): .*\$\{\{|^\s+(?:[A-Z_]+|part): \$\{\{/, `inputs.${input} is not an env or with value: ${line}`)
    }
  }
  const runs = dispatch.split(/^ {8}run: \|\n/m).slice(1).map(r => r.split(/^ {6}- /m)[0])
  for (const body of runs) assert.ok(!body.includes('${{'), 'a run script interpolates an expression')
})

test('the dispatched job shares the push job\'s concurrency group', () => {
  const group = j => /concurrency:\n {6}group: (\S+)\n {6}cancel-in-progress: false/.exec(j)?.[1]
  assert.equal(group(dispatch), 'release')
  assert.equal(group(dispatch), group(release))
})
