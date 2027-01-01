// The report_review tool (TCM-241): a reviewer reports its findings in a call instead of in lines of its answer.
// The input schema is not enforced by Claude Code, so a call is checked here field by field. Both ways of reporting
// are read into one shape, so everything after the read (the run, the fix, record_runs) is the same for both.
import type { FindingQuestion, ReportCall, ReviewRun } from '../types'
import { MAX_FINDING_TEXT, QUESTION_LIMITS } from './state'
import { parseFinding, readFindings, readImpact, readQuestions, readVerdict, readVerdicts, saysNothing } from './reviews'

const MAX_FILE = 500
const MAX_VERDICT_REASON = 500

const text = (max: number, description: string) => ({ type: 'string', maxLength: max, description })

export const REPORT_REVIEW_SPEC = {
  name: 'report_review',
  description: 'For tick-it’s review agents only: reports the review’s findings. Call it once, when the review is done, with "findings" and "earlier" (both empty when there is nothing to report). The verdict is worked out from them. A second call replaces the first.',
  inputSchema: {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            severity: { type: 'string', enum: ['blocking', 'optional'] },
            file: text(MAX_FILE, 'The file’s path.'),
            line: { type: 'integer', minimum: 1, description: 'The line in that file.' },
            text: text(MAX_FINDING_TEXT, 'What is wrong.'),
            impact: { type: 'string', enum: ['low', 'impacting'], description: 'A blocking finding only, and only when your rules let you mark low impact.' },
            question: {
              type: 'object',
              description: 'A blocking finding put as a question for a person.',
              properties: {
                headline: text(QUESTION_LIMITS.headline, 'The question.'),
                reason: text(QUESTION_LIMITS.reason, 'Why it is asked.'),
                options: {
                  type: 'array',
                  minItems: QUESTION_LIMITS.minOptions,
                  maxItems: QUESTION_LIMITS.maxOptions,
                  items: { type: 'object', properties: { label: text(QUESTION_LIMITS.label, 'The option.'), effect: text(QUESTION_LIMITS.effect, 'What choosing it does.'), action: { type: 'string', enum: ['fix', 'accept'] } }, required: ['label', 'effect', 'action'] },
                },
                recommended: text(QUESTION_LIMITS.label, 'One option’s label.'),
              },
              required: ['headline', 'reason', 'options'],
            },
          },
          required: ['severity', 'text'],
        },
      },
      earlier: {
        type: 'array',
        description: 'A verdict on each numbered earlier finding the prompt gave; empty when it gave none.',
        items: {
          type: 'object',
          properties: { number: { type: 'integer', minimum: 1 }, verdict: { type: 'string', enum: ['fixed', 'open', 'gone'] }, reason: text(MAX_VERDICT_REASON, 'One line.'), impact: { type: 'string', enum: ['low', 'impacting'] } },
          required: ['number', 'verdict'],
        },
      },
    },
    required: ['findings', 'earlier'],
  },
}

/** Why a call is refused. It names the field, never its value, which may be anything. */
class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why)
}

const objectOf = (value: unknown, at: string, keys: string[]): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse(`${at} must be an object`)
  if (Object.keys(value).some(k => !keys.includes(k))) return refuse(`${at} takes only ${keys.join(', ')}`)
  return value as Record<string, unknown>
}
const listOf = (value: unknown, at: string): unknown[] => (Array.isArray(value) ? value : refuse(`${at} must be a list`))
/** One line of text: a line break in it could read as a line of its own in the fix prompt. */
const lineOf = (value: unknown, at: string, max: number): string => {
  if (typeof value !== 'string') return refuse(`${at} must be text`)
  const one = value.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim()
  if (one === '') return refuse(`${at} is empty`)
  return one.length > max ? refuse(`${at} is over ${max} characters`) : one
}
const oneOf = <T extends string>(value: unknown, at: string, allowed: readonly T[]): T => (allowed.includes(value as T) ? (value as T) : refuse(`${at} must be one of ${allowed.join(', ')}`))
const numberOf = (value: unknown, at: string): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : refuse(`${at} must be a whole number from 1`))
const impactOf = (value: unknown, at: string) => (value === undefined ? undefined : oneOf(value, at, ['low', 'impacting'] as const))

const questionIn = (value: unknown, at: string): FindingQuestion => {
  const q = objectOf(value, at, ['headline', 'reason', 'options', 'recommended'])
  const options = listOf(q.options, `${at}.options`).map((o, i) => {
    const one = objectOf(o, `${at}.options[${i}]`, ['label', 'effect', 'action'])
    return { label: lineOf(one.label, `${at}.options[${i}].label`, QUESTION_LIMITS.label), effect: lineOf(one.effect, `${at}.options[${i}].effect`, QUESTION_LIMITS.effect), action: oneOf(one.action, `${at}.options[${i}].action`, ['fix', 'accept'] as const) }
  })
  if (options.length < QUESTION_LIMITS.minOptions || options.length > QUESTION_LIMITS.maxOptions) refuse(`${at}.options must be ${QUESTION_LIMITS.minOptions} or ${QUESTION_LIMITS.maxOptions} options`)
  const labels = new Set(options.map(o => o.label))
  if (labels.size !== options.length) refuse(`${at}.options must have different labels`)
  const recommended = q.recommended === undefined ? undefined : lineOf(q.recommended, `${at}.recommended`, QUESTION_LIMITS.label)
  if (recommended !== undefined && !labels.has(recommended)) refuse(`${at}.recommended must be one option’s label`)
  return { headline: lineOf(q.headline, `${at}.headline`, QUESTION_LIMITS.headline), reason: lineOf(q.reason, `${at}.reason`, QUESTION_LIMITS.reason), options, ...(recommended === undefined ? {} : { recommended }) }
}

/** The call's input as it is kept on a run, or why it is refused. `earlier` is the number of earlier findings the run was given. */
export function checkCall(input: { findings?: unknown; earlier?: unknown }, earlier: number): { call: ReportCall } | { refused: string } {
  try {
    const findings = listOf(input.findings, 'findings').map((value, i) => {
      const at = `findings[${i}]`
      const f = objectOf(value, at, ['severity', 'file', 'line', 'text', 'impact', 'question'])
      const severity = oneOf(f.severity, `${at}.severity`, ['blocking', 'optional'] as const)
      const file = f.file === undefined ? undefined : lineOf(f.file, `${at}.file`, MAX_FILE)
      const line = f.line === undefined ? undefined : numberOf(f.line, `${at}.line`)
      if (line !== undefined && file === undefined) refuse(`${at}.line needs ${at}.file`)
      // The marker a text report ends a line with is read here too, and left out of the text.
      const marked = readImpact(lineOf(f.text, `${at}.text`, MAX_FINDING_TEXT))
      if (marked.text === '') refuse(`${at}.text is empty`)
      const impact = impactOf(f.impact, `${at}.impact`) ?? marked.impact
      const question = f.question === undefined ? undefined : questionIn(f.question, `${at}.question`)
      return { severity, ...(file === undefined ? {} : { file }), ...(line === undefined ? {} : { line }), text: marked.text, ...(severity !== 'blocking' || impact === undefined ? {} : { impact }), ...(severity !== 'blocking' || question === undefined ? {} : { question }) }
    })
    const seen = new Set<number>()
    const verdicts = listOf(input.earlier, 'earlier').map((value, i) => {
      const at = `earlier[${i}]`
      const v = objectOf(value, at, ['number', 'verdict', 'reason', 'impact'])
      const number = numberOf(v.number, `${at}.number`)
      if (number > earlier) refuse(`${at}.number is no earlier finding the prompt gave (it gave ${earlier})`)
      if (seen.has(number)) refuse(`${at}.number is given twice`)
      seen.add(number)
      // As for a finding's text: the marker a FINDING line ends with is read from the reason too, and left out of it.
      const marked = v.reason === undefined ? undefined : readImpact(lineOf(v.reason, `${at}.reason`, MAX_VERDICT_REASON))
      const impact = impactOf(v.impact, `${at}.impact`) ?? marked?.impact
      return { number, verdict: oneOf(v.verdict, `${at}.verdict`, ['fixed', 'open', 'gone'] as const), ...(marked === undefined || marked.text === '' ? {} : { reason: marked.text }), ...(impact === undefined ? {} : { impact }) }
    })
    return { call: { findings, earlier: verdicts } }
  } catch (error) {
    if (error instanceof Refused) return { refused: error.message }
    throw error
  }
}

const lineFor = (f: ReportCall['findings'][number]) => `${f.severity.toUpperCase()}: ${f.file === undefined ? '' : `${f.file}${f.line === undefined ? '' : `:${f.line}`} `}${f.text}`

/** What a report says, whichever way it was made. `lines` are the reviewer's BLOCKING lines, and `verdict` what the report gives: a text report's last VERDICT line, a call's derived one. */
export type Reading = {
  lines: { blocking: string[]; optional: string[] }
  items: { blocking: (ReturnType<typeof parseFinding> & { question?: FindingQuestion })[]; optional: ReturnType<typeof parseFinding>[] }
  verdicts: NonNullable<ReviewRun['verdicts']>
  verdict: 'clean' | 'changes' | undefined
  /** Read from a report_review call, not from the answer's text. */
  called: boolean
}

const readText = (run: ReviewRun, answer: string): Reading => {
  const reported = readFindings(answer)
  // A corrected answer with nothing blocking keeps the lines of the answer it corrects, whether or not it repeats them (TCM-234).
  const optional = run.kept !== undefined && reported.blocking.length === 0 ? readFindings(run.kept).optional : reported.optional
  const questions = readQuestions(answer)
  return {
    lines: { blocking: reported.blocking, optional },
    items: { blocking: reported.blocking.map((l, i) => ({ ...parseFinding(l), ...(questions[i] === undefined ? {} : { question: questions[i] }) })), optional: optional.map(parseFinding) },
    verdicts: run.earlier === undefined ? [] : readVerdicts(run.kept === undefined ? answer : `${answer}\n${run.kept}`, run.earlier),
    verdict: readVerdict(answer),
    called: false,
  }
}

const readCall = (run: ReviewRun, call: ReportCall): Reading => {
  // A finding that only says nothing is wrong is none, as in a text report.
  const said = call.findings.filter(f => !saysNothing(lineFor(f)))
  const blocking = said.filter(f => f.severity === 'blocking')
  const kept = run.kept !== undefined && blocking.length === 0 ? readFindings(run.kept).optional : undefined
  const optional = said.filter(f => f.severity === 'optional')
  const named = call.earlier.flatMap(v => {
    const f = run.earlier?.[v.number - 1]
    return f === undefined ? [] : [{ ...(f.id === undefined ? {} : { finding: f.id }), ...(f.file === undefined ? {} : { file: f.file }), text: f.text, verdict: v.verdict, reason: v.reason ?? v.verdict, ...(v.impact === undefined ? {} : { impact: v.impact }) }]
  })
  const earlier = run.kept === undefined || run.earlier === undefined ? [] : readVerdicts(run.kept, run.earlier).filter(k => !named.some(n => n.file === k.file && n.text === k.text))
  const verdicts = [...named, ...earlier]
  return {
    lines: { blocking: blocking.map(lineFor), optional: kept ?? optional.map(lineFor) },
    items: { blocking, optional: kept?.map(parseFinding) ?? optional },
    verdicts,
    verdict: blocking.length > 0 || verdicts.some(v => v.verdict === 'open') ? 'changes' : 'clean',
    called: true,
  }
}

/** A run's report: its report_review call when it made one, else the text of its answer. A call that reads clean over a blocker written in the answer gives way to the text, so a call never turns a written blocker into a clean round. */
export function readReport(run: ReviewRun, answer: string, call: ReportCall | undefined): Reading {
  if (call === undefined) return readText(run, answer)
  const called = readCall(run, call)
  if (called.verdict !== 'clean') return called
  const written = readText(run, answer)
  return written.lines.blocking.length > 0 || written.verdicts.some(v => v.verdict === 'open') ? written : called
}

/** A call's findings as the lines of a text report, added to the saved report file, which would otherwise hold none of them. */
export const callLines = (reading: Reading): string =>
  [
    'Reported with report_review:',
    ...reading.lines.blocking,
    ...reading.lines.optional,
    ...reading.verdicts.map(v => `FINDING (${v.verdict}): ${v.file === undefined ? '' : `${v.file} `}${v.text}: ${v.reason}`),
    `VERDICT: ${reading.verdict}`,
  ].join('\n')
