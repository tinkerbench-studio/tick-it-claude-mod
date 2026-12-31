import { expect, test } from 'claude-code/testing'

import { askVerdict, readQuestions } from '../hooks/register'
import { RUN, engine, finishTurn, start, PRINCIPAL, STARTED, typed } from './helpers'

const HEADLINE = 'Headline: The last page is never read'
const REASON = 'Reason: The loop stops one page early.'
const FIX = 'Option (fix): Read it — the list is whole'
const ACCEPT = 'Option (accept): Leave it — the last page stays unread'
const block = (lines: string[]) => ['BLOCKING: src/a.ts:3 Off by one', ...lines.map(l => `  ${l}`), 'VERDICT: changes'].join('\n')

const QUESTION = {
  headline: 'The last page is never read',
  reason: 'The loop stops one page early.',
  options: [
    { label: 'Read it', effect: 'the list is whole', action: 'fix' },
    { label: 'Leave it', effect: 'the last page stays unread', action: 'accept' },
  ],
  recommended: 'Read it',
}

/** The findings record_runs was given for the one reviewer's answer. */
const sent = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], answer: string) => {
  const seen = engine(on, { lines: 10 }, true, PRINCIPAL)
  await start($)
  await $.prompt.submit(typed(STARTED.replace('TCK-151', 'TCK-143')))
  await $.command.run({ ...RUN, command: 'tick-it', args: 'done' })
  await $.turn.complete(finishTurn('agent-1', answer))
  return seen.recorded.flatMap(c => c.args.runs).filter(r => r.findings !== undefined)
}

test('the question under a BLOCKING line is sent with that finding and left out of its text', async ($, on) => {
  const runs = await sent($, on, block([HEADLINE, REASON, FIX, ACCEPT, 'Recommended: Read it']))
  expect(runs).toHaveLength(1)
  expect(runs[0]!.findings).toEqual([{ severity: 'blocking', file: 'src/a.ts', line: 3, text: 'Off by one', question: QUESTION }])
})

test('lines that make no valid question send the finding without one, and the run is recorded', async ($, on) => {
  const runs = await sent($, on, block([HEADLINE, REASON, FIX]))
  expect(runs).toHaveLength(1)
  expect(runs[0]!.findings).toEqual([{ severity: 'blocking', file: 'src/a.ts', line: 3, text: 'Off by one' }])
})

const read = (lines: string[]) => readQuestions(block(lines))[0]

test('readQuestions takes a question at its limits, with no recommendation and in the markdown a model writes', () => {
  expect(read([HEADLINE, REASON, FIX, ACCEPT])).toEqual({ ...QUESTION, recommended: undefined })
  expect(read([`- **Headline:** The last page is never read`, '', `**Reason**: The loop stops one page early.`, '- **Option (fix):** Read it - the list is whole', '- Option (Accept): Leave it – the last page stays unread', 'Recommended: Read it'])).toEqual(QUESTION)
  const long = { headline: 'h'.repeat(200), reason: 'r'.repeat(1000), label: 'l'.repeat(100), effect: 'e'.repeat(500) }
  expect(read([`Headline: ${long.headline}`, `Reason: ${long.reason}`, `Option (fix): ${long.label} — ${long.effect}`, ACCEPT, FIX])?.options).toHaveLength(3)
})

test('readQuestions leaves out a question Tick-it would refuse, each for one reason', () => {
  const whole = [HEADLINE, REASON, FIX, ACCEPT]
  const without = (line: string) => whole.filter(l => l !== line)
  const swapped = (from: string, to: string) => whole.map(l => (l === from ? to : l))
  const refused: string[][] = [
    without(HEADLINE),
    without(REASON),
    without(ACCEPT),
    [...whole, 'Option (fix): Third — a', 'Option (fix): Fourth — b'],
    [...whole, HEADLINE],
    [...whole, REASON],
    [...whole, 'Recommended: Read it', 'Recommended: Read it'],
    [...whole, 'Recommended: Rewrite it'],
    [...whole, 'Option (accept): Read it — again'],
    [...whole, 'Option (defer): Later — a follow-up'],
    [...whole, 'Option (fix): No effect'],
    swapped(HEADLINE, `Headline: ${'h'.repeat(201)}`),
    swapped(HEADLINE, 'Headline:'),
    swapped(REASON, `Reason: ${'r'.repeat(1001)}`),
    swapped(FIX, `Option (fix): ${'l'.repeat(101)} — the list is whole`),
    swapped(FIX, `Option (fix): Read it — ${'e'.repeat(501)}`),
  ]
  for (const lines of refused) expect({ lines, question: read(lines) }).toEqual({ lines, question: undefined })
})

test('readQuestions keeps each question with its own BLOCKING line', () => {
  const answer = ['BLOCKING: none.', 'BLOCKING: a.ts:1 first', 'some prose', ...[HEADLINE, REASON, FIX, ACCEPT].map(l => `  ${l}`), 'BLOCKING: a.ts:2 second', ...[HEADLINE, REASON, FIX, ACCEPT].map(l => `  ${l}`), 'VERDICT: changes'].join('\n')
  expect(readQuestions(answer)).toEqual([undefined, { ...QUESTION, recommended: undefined }])
  // Question lines that follow other text are not this finding's.
  expect(read(['some prose', HEADLINE, REASON, FIX, ACCEPT])).toBeUndefined()
})

test('a reviewer asked for its verdict alone is asked to keep the question lines', () => {
  expect(askVerdict('BLOCKING: x')).toContain('keep the lines written under each "BLOCKING:" line')
})
