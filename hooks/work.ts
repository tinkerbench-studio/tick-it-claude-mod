import { atom, read, update } from 'claude-code'
import type { EngineInterface, ToolCallInput, ToolCallResult } from 'claude-code'
import type { BranchCheckout, PendingLink, PendingStop, StartedSession, Ticket, TicketStatus } from '../types'
import { patchFiles } from './security-areas'
import type { ChangedFile } from './security-areas'
import { BREAKDOWN_SUGGESTION, STARTED_KEY, REPORT_EVERY_MS, answeredIds, REPORT_TOOL, APPROVAL_MESSAGE, QUESTION_ANSWER, SKILLS_DIR, EMPTY_TREE, UNLINKED_KEY, STOPS_KEY, FILE_TYPES, MAX_FILES, MAX_PATH, MAX_FILE_LINES, STOP_CODES, MAX_MEMORIES_USED, memoriesKey, SAFE_BRANCH } from './state'
import type { StopCode } from './state'
import { sendTickit, callTickit, boundLimit, repositoryHere, originHere, checkoutBelow, sameRepository, checkoutDir, noCheckoutText, pathThere, runThere } from './tickit'
import type { Called } from './tickit'
import { findCurrent, changeTicket, showStatus, save, fromRemote, readTicket, heldUntil, linkLine } from './board'
import type { RemoteTicket } from './board'
import { findSkills, setSteward, stopReview, hereRuns } from './reviews'
import { reportAgents } from './outbox'
import { uiEvidenceRefusal } from './ui-check'
import { TESTABLE_UI_FILE } from '../scripts/ui-paths.mjs'
import { runCopiesCheck, copiesRefusal, copiesNote } from './copies-check'
import { keepCopies, keepPictures } from './pre-checks'
import { log, noteTurn } from './log'
import { fileToAttach, uploadReports } from './upload-reports'
import { saveResume } from './resume'
import { admit, enforce, heardHalt, noteSent, stoppedBy, typedPrompt } from './backstops'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const takenIn = atom({ plugin: 'tick-it', key: 'takenIn' } as const, null as { ticket: string; repository: string; local?: string } | null)
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)
const diffLines = atom({ plugin: 'tick-it', key: 'diffLines' } as const, null)
/** The session Tick-it started this one as: set by its first message, reported to as the work goes on. */
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
/** The Tick-it session this Claude Code session has per ticket, by takeSlot: from a start or continue line, and from each take Tick-it answered. */
const takeSessions = atom({ plugin: 'tick-it', key: 'takeSessions' } as const, {} as Record<string, string>)
const breakdownSession = atom({ plugin: 'tick-it', key: 'breakdown' } as const, null)
const branchCheckout = atom({ plugin: 'tick-it', key: 'branchCheckout' } as const, null as BranchCheckout | null)
/** The commit the current ticket was taken at; what measureBase makes of it is where the change starts. */
const baseCommit = atom({ plugin: 'tick-it', key: 'baseCommit' } as const, null)
/** Whether it was taken with the default branch checked out: its change then starts at the taken commit, not at the merge base. */
const takenOnDefault = atom({ plugin: 'tick-it', key: 'takenOnDefault' } as const, false)
const pullRequest = atom({ plugin: 'tick-it', key: 'pullRequest' } as const, null)
const pullRequestError = atom({ plugin: 'tick-it', key: 'pullRequestError' } as const, null)
const pendingInstructions = atom({ plugin: 'tick-it', key: 'pendingInstructions' } as const, [] as string[])
/** Stop reports Tick-it has not taken yet, sent again with the outbox. */
// ask_question calls still running (their form is showing): Tick-it has the question by then (TCK-169).
const askingCalls = atom({ plugin: 'tick-it', key: 'askingCalls' } as const, 0)
const unsentStops = atom({ plugin: 'tick-it', key: 'unsentStops' } as const, [] as PendingStop[])
/** A report_session answer carried a resume instruction: the next check-in acts on it. */
const resumeAsked = atom({ plugin: 'tick-it', key: 'resumeAsked' } as const, false)
/** A ticket Claude moved to In review itself: its review agents start when the turn ends. */
const reviewNext = atom({ plugin: 'tick-it', key: 'reviewNext' } as const, null)
/** Whether a turn is running: set when a prompt is submitted, cleared when the main loop's turn ends. */
const turnRunning = atom({ plugin: 'tick-it', key: 'turnRunning' } as const, false)
/** Approval answers that reached the session while no turn was running: submitted as a prompt by the approval timer, or handed to Claude with a prompt typed first, once. */
const approvalAnswers = atom({ plugin: 'tick-it', key: 'approvalAnswers' } as const, [] as string[])
const approvalsTaken = atom({ plugin: 'tick-it', key: 'approvalsTaken' } as const, [] as string[])
/** Tick-it answered a report with the unseen-head instruction: the mod starts the review round itself at the turn's end (TCK-94), and the instruction is not handed to Claude. */
const unseenHead = atom({ plugin: 'tick-it', key: 'unseenHead' } as const, false)
/** The prompt the mod submitted to start the turn now running (with the head and changed lines it began at), so the turn's end can tell a plugin prompt from one a person typed (TCK-98). */
const pluginPrompt = atom({ plugin: 'tick-it', key: 'pluginPrompt' } as const, null as { text: string; head: string; lines: number; started?: boolean } | null)
/** The last prompt the mod submitted, with the head and changed lines then: the same text is not submitted again until one of them changes or a person types (TCK-98). */
const lastPrompt = atom({ plugin: 'tick-it', key: 'lastPrompt' } as const, null as { text: string; head: string; lines: number } | null)
/** Consecutive plugin-prompt turns that changed nothing, and whether the mod has stopped (the loop breaker, or any stopped report): no prompt is submitted until a person types or Tick-it asks to resume. */
const promptLoop = atom({ plugin: 'tick-it', key: 'promptLoop' } as const, { count: 0, stopped: false })
/** Tick-it said this session is stopped: the notice is the last prompt the mod submits, and the session is stopped (no prompt, no working report) from then on until a person types or Tick-it asks to resume (TCK-98). */
const haltAfterNotice = atom({ plugin: 'tick-it', key: 'haltAfterNotice' } as const, false)
/** The instructions already handed over (or acted on) for a head while nothing changed: what is kept is the kind, the head and the text, so a repeat is told apart from a new commit or answer. */
const handedOver = atom({ plugin: 'tick-it', key: 'handedOver' } as const, [] as string[])
/** link_pull_request calls Tick-it has not taken yet: sent again with the outbox. */
const unlinked = atom({ plugin: 'tick-it', key: 'unlinked' } as const, [])
/** The ticket whose clean round is settling (heldAfterClean, hooks/reviews.ts): no report says this session is at work on it, or its done would be overwritten before Tick-it's hold is read (TCK-181). */
const settling = atom({ plugin: 'tick-it', key: 'settling' } as const, null as string | null)
/** Done and stopped reports on their way to Tick-it: the started session still shows the status before them, which the heartbeat must not send after them (TCK-181). */
const closing = atom({ plugin: 'tick-it', key: 'closing' } as const, 0)

/** Whether a report_session call is the breakdown session's own: the mod reports for every other session. */
export async function reportsForItself($: Parameters<typeof read>[0], input: unknown) {
  const own = (await read($, breakdownSession)) ?? ((s: StartedSession | null) => (s?.mergeOnly === true ? s : null))(await read($, startedSession))
  return own !== null && typeof input === 'object' && input !== null && (input as { session?: unknown }).session === own.id
}

/** A file's text, or '' when it cannot be read (missing, over the read limit). Read directly: no outside command. */
export async function readText($: EngineInterface, path: string): Promise<string> {
  try {
    const text = await $.fs.read(path)
    return typeof text === 'string' ? text : ''
  } catch {
    return ''
  }
}

/** Attaches a file (a screenshot, a log) to a note on a ticket's acceptance check with add_attachment; what happened, as a line. */
export async function attachFile($: EngineInterface, ticket: string, note: string, path: string): Promise<string> {
  const repository = await repositoryHere($)
  if (repository === undefined) return 'This folder has no GitHub origin remote, so tick-it does not know where to attach it.'
  const file = await fileToAttach($, path)
  if ('why' in file) return `Could not attach ${path}: ${file.why}.`
  const { name, type, size, content } = file
  const sent = await callTickit($, 'add_attachment', { repository, ticket, note, name, type, content })
  return sent.ok ? `Attached ${name} (${type}, ${size} bytes) to note ${note} on ${ticket}.` : `Could not attach ${name}: ${sent.why}.`
}

const PICTURE_TYPES = ['png', 'jpg', 'jpeg', 'gif', 'webp']
const MAX_PICTURE_BYTES = 4 * 1024 * 1024
/** The most pictures one call of presign_screenshot_upload or confirm_screenshot takes. */
const UPLOAD_BATCH = 100

type Picture = { name: string; type: string; content: string }
type BatchEntry = { name?: unknown; error?: unknown; url?: unknown; headers?: unknown; key?: unknown; confirmed?: unknown }

/** The upload_pictures tool: uploadPictures as /tick-it upload runs it, its input checked, answering with the count and the failures only. */
export async function uploadPicturesTool($: EngineInterface, input: { ticket?: unknown; folder?: unknown }): Promise<string> {
  const { ticket, folder } = input
  if (typeof ticket !== 'string' || ticket.trim() === '') return 'Nothing uploaded: name the ticket key, such as ABC-12, as a string.'
  if (typeof folder !== 'string' || folder.trim() === '') return 'Nothing uploaded: name the folder the pictures are in, as a string.'
  // Which keys exist is Tick-it's to say, as for the command: no key shape is checked here.
  return uploadPictures($, ticket.trim().toUpperCase(), folder, true)
}

/** The entries of a batch answer by the picture name each carries. */
const byName = (value: Record<string, unknown>) =>
  new Map((Array.isArray(value.pictures) ? (value.pictures as (BatchEntry | null)[]) : []).flatMap(p => (typeof p?.name === 'string' ? [[p.name, p] as const] : [])))

/**
 * Uploads the picture files directly in a folder to a ticket in one step, up to UPLOAD_BATCH at a time: one
 * presign_screenshot_upload for the batch, a PUT of each file to the url given for it (with its headers), then one
 * confirm_screenshot for those stored. A picture that fails at any step is named with why and is not confirmed; the
 * others go on. What happened, as lines: the count, then a line for each picture, or with `failuresOnly` for each failed
 * one only (the upload_pictures tool, whose answer goes into the model's context). No line carries a URL: a reason can
 * quote a presigned one, which is a credential.
 */
export async function uploadPictures($: EngineInterface, ticket: string, dir: string, failuresOnly = false): Promise<string> {
  const repository = await repositoryHere($)
  if (repository === undefined) return 'This folder has no GitHub origin remote, so tick-it does not know where to upload to.'
  let names: string[]
  try {
    names = (await $.fs.list(dir)).filter(f => f.kind === 'file' && !f.isLink && PICTURE_TYPES.includes(f.name.split('.').pop()?.toLowerCase() ?? '')).map(f => f.name).sort()
  } catch (error) {
    return `Could not read ${dir}: ${error instanceof Error ? error.message : 'it cannot be listed'}.`
  }
  if (names.length === 0) return `No picture files (png, jpg, gif, webp) in ${dir}.`
  const lines = new Map<string, string>()
  let done = 0
  const failed = (name: string, why: string) => lines.set(name, `${name}: not uploaded, ${why.replace(/https?:\/\/\S+/g, '(url)').replace(/\.$/, '')}.`.replace(/[\r\n]+/g, ' '))

  const upload = async (batch: Picture[]) => {
    const presigned = await callTickit($, 'presign_screenshot_upload', { repository, ticket, pictures: batch.map(({ name, type }) => ({ name, type })) })
    if (!presigned.ok) {
      for (const { name } of batch) failed(name, `presign_screenshot_upload: ${presigned.why}`)
      return
    }
    const answers = byName(presigned.value)
    // Two names can be made the same safe name in storage, where the second PUT would replace the first.
    const taken = new Map<string, string>()
    const stored: string[] = []
    for (const { name, content } of batch) {
      const { url, headers, key, error } = answers.get(name) ?? { error: 'it gave no answer for this picture' }
      if (typeof error === 'string') {
        failed(name, `presign_screenshot_upload: ${error}`)
        continue
      }
      if (typeof url !== 'string' || !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/])/.test(url)) {
        failed(name, 'presign_screenshot_upload gave no https url')
        continue
      }
      if (typeof key === 'string') {
        const other = taken.get(key)
        if (other !== undefined) {
          failed(name, `it would be stored over ${other}: rename one of them`)
          continue
        }
        taken.set(key, name)
      }
      const sent = await $.http.fetch(url, { method: 'PUT', headers: typeof headers === 'object' && headers !== null ? (headers as Record<string, string>) : {}, body: { base64: content } }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
      if (sent instanceof Error) {
        failed(name, `the PUT failed: ${sent.message}`)
        continue
      }
      if (!sent.ok) {
        failed(name, `the PUT answered ${sent.status}`)
        continue
      }
      stored.push(name)
    }
    if (stored.length === 0) return
    const confirmed = await callTickit($, 'confirm_screenshot', { repository, ticket, names: stored })
    if (!confirmed.ok) {
      for (const name of stored) failed(name, `confirm_screenshot: ${confirmed.why}`)
      return
    }
    const checked = byName(confirmed.value)
    for (const name of stored) {
      const answer = checked.get(name)
      if (answer?.confirmed !== true) {
        failed(name, `confirm_screenshot: ${typeof answer?.error === 'string' ? answer.error : 'it did not say this picture was confirmed'}`)
        continue
      }
      done++
      if (!failuresOnly) lines.set(name, `${name}: uploaded and confirmed.`)
    }
  }

  let batch: Picture[] = []
  for (const name of names) {
    const type = FILE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'
    let content: string
    try {
      content = (await $.fs.read(`${dir.replace(/\/+$/, '')}/${name}`, { as: 'bytes' })).base64
    } catch (error) {
      failed(name, error instanceof Error ? error.message : 'it cannot be read')
      continue
    }
    if (content === '') {
      failed(name, 'it is empty')
      continue
    }
    if ((content.length * 3) / 4 > MAX_PICTURE_BYTES) {
      failed(name, 'it is over 4 MB')
      continue
    }
    batch.push({ name, type, content })
    if (batch.length === UPLOAD_BATCH) {
      await upload(batch)
      batch = []
    }
  }
  if (batch.length > 0) await upload(batch)
  return [`Uploaded ${done} of ${names.length} pictures to ${ticket}.`, ...names.flatMap(name => lines.get(name) ?? [])].join('\n')
}

/** Lines in a text, as wc -l counts them, and a last line with no newline too. */
export const lineCount = (text: string) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0))

/**
 * Changed lines of the ticket's change (from measureBase), untracked files included, or null when they cannot be counted.
 * Never throws: a count that cannot be made must not stop a ticket moving or its review.
 */
export async function measureDiff($: EngineInterface): Promise<number | null> {
  try {
    return await countDiff($)
  } catch {
    return null
  }
}

/** The remote's default branch (origin/HEAD, origin/main, origin/master, the first that has a merge base with HEAD) and that merge base, or null when there is none. */
export async function defaultBase($: EngineInterface): Promise<{ ref: string; sha: string } | null> {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master']) {
    const mb = await runThere($, ['git', 'merge-base', 'HEAD', ref]).catch(() => undefined)
    const sha = mb?.exitCode === 0 ? mb.stdout.trim() : ''
    if (/^[0-9a-f]{40}$/.test(sha)) return { ref, sha }
  }
  return null
}

/** The merge base of HEAD and the remote's default branch, or null when there is none. */
export async function mergeBaseOfDefault($: EngineInterface): Promise<string | null> {
  return (await defaultBase($))?.sha ?? null
}

/** Whether `commit` is `of` or one of its ancestors. */
async function isAncestor($: EngineInterface, commit: string, of: string): Promise<boolean> {
  return (await runThere($, ['git', 'merge-base', '--is-ancestor', commit, of]).catch(() => undefined))?.exitCode === 0
}

/**
 * The commit the ticket's change is measured against: the merge base of HEAD and the default branch, so the commits the
 * branch already held when the ticket was taken are counted and what a merge of the base brought in is not. A ticket
 * taken on the default branch is measured from the commit it was taken at while HEAD holds it and it is ahead of the
 * merge base (local commits of that branch are not the ticket's). With no merge base, the taken commit; HEAD when no
 * commit was recorded either.
 */
export async function measureBase($: EngineInterface): Promise<string> {
  const taken = await read($, baseCommit)
  const mb = await mergeBaseOfDefault($)
  if (mb === null) return taken ?? 'HEAD'
  if (taken === null || mb === taken || !(await read($, takenOnDefault))) return mb
  if (await isAncestor($, taken, mb)) return mb
  return (await isAncestor($, taken, 'HEAD')) ? taken : mb
}

/** Records where the ticket just taken starts from: the commit checked out, and whether its branch is the default one. */
async function recordBase($: EngineInterface) {
  const head = await runThere($, ['git', 'rev-parse', 'HEAD'])
  await update($, baseCommit, () => (head.exitCode === 0 && /^[0-9a-f]{40}$/.test(head.stdout.trim()) ? head.stdout.trim() : null))
  const branch = await runThere($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined)
  const onDefault = branch?.exitCode === 0 && (await defaultBranches($)).includes(branch.stdout.trim())
  await update($, takenOnDefault, () => onDefault)
}

/** `git diff <args>` against the ticket's base. The empty tree stands in only for a repository with no HEAD; any other failure gives null. */
async function diffAgainstBase($: EngineInterface, args: string[]) {
  const tracked = await runThere($, [...args, await measureBase($)])
  if (tracked.exitCode === 0) return tracked
  // A repository with no commit yet has no HEAD: what it tracks is all new.
  const head = await runThere($, ['git', 'rev-parse', '--verify', 'HEAD'])
  return head.exitCode === 0 ? null : await runThere($, [...args, EMPTY_TREE])
}

/** `git diff --numstat` (with `-z` for the per-file rows) against the ticket's base, or null when it cannot be had. */
export async function numstat($: EngineInterface, z = false): Promise<string | null> {
  const tracked = await diffAgainstBase($, z ? ['git', 'diff', '--numstat', '-z'] : ['git', 'diff', '--numstat'])
  return tracked !== null && tracked.exitCode === 0 ? tracked.stdout : null
}

/**
 * Rows of `git diff --numstat -z`: `added TAB removed TAB path NUL`, and for a
 * rename `added TAB removed TAB NUL old NUL new NUL`. Paths come raw, never quoted.
 */
export const numstatFiles = (out: string): Map<string, number> => {
  const files = new Map<string, number>()
  const parts = out.split('\0')
  const num = (n: string) => (/^\d+$/.test(n) ? Number(n) : 0)
  for (let i = 0; i < parts.length; i++) {
    const [added, removed, ...name] = (parts[i] ?? '').split('\t')
    if (added === undefined || removed === undefined || name.length === 0) continue
    let path = name.join('\t')
    if (path === '') {
      // A rename: the next two entries are the old and the new path.
      path = parts[i + 2] ?? ''
      i += 2
    }
    if (path !== '') files.set(path, (files.get(path) ?? 0) + num(added) + num(removed))
  }

  return files
}

/**
 * Lines added plus removed since a commit (the working tree against it, untracked files included), or null when they
 * cannot be counted: a commit HEAD no longer holds (a rewritten history), a binary file, or a git call or read that failed.
 * Never throws.
 */
export async function linesSince($: EngineInterface, sha: string): Promise<number | null> {
  try {
    if (!(await isAncestor($, sha, 'HEAD'))) return null
    const diff = await runThere($, ['git', 'diff', '--numstat', '--no-renames', '-z', sha])
    if (diff.exitCode !== 0 || diff.isStdoutTruncated) return null
    const others = await runThere($, ['git', 'ls-files', '--others', '--exclude-standard', '-z', '--', ':/'])
    if (others.exitCode !== 0 || others.isStdoutTruncated) return null
    let total = 0
    for (const row of diff.stdout.split('\0').filter(r => r !== '')) {
      // A binary file's row counts `-` for both.
      const counts = /^(\d+)\t(\d+)\t/.exec(row)
      if (counts === null) return null
      total += Number(counts[1]) + Number(counts[2])
    }
    for (const file of others.stdout.split('\0').filter(f => f !== '')) {
      const text = await $.fs.read(await pathThere($, file))
      if (typeof text !== 'string' || text.includes('\0')) return null
      total += lineCount(text)
    }
    return total
  } catch {
    return null
  }
}

/** The untracked files, or null when git cannot list them. */
export async function untrackedFiles($: EngineInterface): Promise<string[] | null> {
  const others = await runThere($, ['git', 'ls-files', '--others', '--exclude-standard', '-z'])
  if (others.exitCode !== 0) return null
  return others.stdout
    .split('\0')
    .filter(f => f !== '')
    .slice(0, 200)
}

export async function countDiff($: EngineInterface): Promise<number | null> {
  const tracked = await numstat($)
  const untracked = await untrackedFiles($)
  if (tracked === null || untracked === null) return null
  let total = 0
  for (const row of tracked.split('\n')) {
    const [added, removed] = row.split('\t')
    if (added !== undefined && /^\d+$/.test(added)) total += Number(added)
    if (removed !== undefined && /^\d+$/.test(removed)) total += Number(removed)
  }
  for (const file of untracked) total += lineCount(await readText($, await pathThere($, file)))
  // No change here is not a count of the ticket's: a checkout without it (a fresh branch at the default branch) would replace the count measured earlier with 0.
  return total === 0 ? null : total
}

/**
 * Lines changed per file, from the same base and files as measureDiff, within
 * what update_ticket accepts (the largest files first when there are too many,
 * no path that is too long). Never throws: files that cannot be listed are
 * none, and must not stop a ticket moving or its review.
 */
export async function measureFiles($: EngineInterface): Promise<{ path: string; lines: number }[]> {
  try {
    const files = numstatFiles((await numstat($, true)) ?? '')
    for (const file of (await untrackedFiles($)) ?? []) files.set(file, lineCount(await readText($, await pathThere($, file))))

    return [...files]
      .filter(([path]) => path.length <= MAX_PATH)
      .map(([path, lines]) => ({ path, lines: Math.min(lines, MAX_FILE_LINES) }))
      .sort((a, b) => b.lines - a.lines)
      .slice(0, MAX_FILES)
  } catch {
    return []
  }
}

/** How much of an untracked file is read for the words that put a change in a security area. */
const MAX_AREA_TEXT = 200_000

/**
 * The files the ticket changed, each with its changed lines: from the same base and files as measureFiles.
 * A file whose lines cannot be read (a binary, a patch git cut short) still counts by its path. Never throws:
 * a change that cannot be read touches nothing, and must not stop a review.
 */
export async function changedContent($: EngineInterface): Promise<ChangedFile[]> {
  try {
    const args = ['git', 'diff', '-U0', '--no-color', '--no-ext-diff']
    const patch = await diffAgainstBase($, args)
    const files = new Map(patchFiles(patch !== null && patch.exitCode === 0 ? patch.stdout : '').map(f => [f.path, f.lines]))
    for (const path of numstatFiles((await numstat($, true)) ?? '').keys()) if (!files.has(path)) files.set(path, '')
    for (const file of (await untrackedFiles($)) ?? []) files.set(file, (await readText($, await pathThere($, file))).slice(0, MAX_AREA_TEXT))

    return [...files].map(([path, lines]) => ({ path, lines }))
  } catch {
    return []
  }
}

/** The changedLines of an update or a report: left out, not sent as 0, when there is no count. */
const changedLinesOf = (lines: number | null) => (lines === null ? {} : { changedLines: lines })

export async function refreshDiff($: EngineInterface) {
  const lines = await measureDiff($)
  await update($, diffLines, () => lines)
  await showStatus($)
}

/** What Tick-it answered a report with for the session to do, such as resolving a merge conflict. */
export const instructionsOf = (sent: Called): string[] => (sent.ok && Array.isArray(sent.value.instructions) ? sent.value.instructions.filter((i): i is string => typeof i === 'string') : [])

/** Why the mod stopped (the typed stop of report_session) and the need that goes with it, in the same call. */
export type StopReport = { code: StopCode; skills?: string[]; round?: number; head?: string; failure?: 'run-failed' | 'no-verdict-line'; need?: { kind: 'no-clean-round' | 'session-stopped' | 'decide-finding'; note: string } }

async function saveStops($: EngineInterface, list: PendingStop[]) {
  await update($, unsentStops, () => list)
  await $.store.set(STOPS_KEY, list)
}

/** What Tick-it's answer to a report asks of the session: a resume is noted for the next check-in, and instructions (such as resolving a merge conflict) wait for the turn's end, since submitting from inside a hook would wait on the turn the hook holds. */
async function takeAnswer($: EngineInterface, sent: Called, status?: StartedSession['status']) {
  if (resumeIn(sent)) await update($, resumeAsked, () => true)
  let instructions = instructionsOf(sent).filter(i => !/^resume\b/i.test(i))
  // The unseen-head instruction is never handed to Claude, which may not record runs; the answer to a report that stops the session is not judged again, which is how the loop ends.
  const unseen = instructions.filter(i => UNSEEN_HEAD.test(i))
  instructions = instructions.filter(i => !unseen.includes(i))
  const asking = (await read($, startedSession))?.asked !== undefined
  // Nothing that answers a stopped report queues a breakdown suggestion, a stop sent again from the kept ones included (TCM-220).
  if (status === 'stopped') instructions = instructions.filter(i => !i.startsWith(BREAKDOWN_SUGGESTION))
  if (instructions.some(i => QUESTION_ANSWER.test(i))) await setAsked($, undefined)
  // An approval answer, or a question's, that arrives with no turn running is shown and kept: the approval timer (watchApproval) submits it as a prompt, and a prompt typed first carries it.
  const answers = (await read($, turnRunning)) ? [] : instructions.filter(i => APPROVAL_MESSAGE.test(i) || QUESTION_ANSWER.test(i))
  if (answers.length > 0) {
    $.ui.toast(`tick-it: ${answers.map(a => a.split('\n').find(line => APPROVAL_MESSAGE.test(line)) ?? a).join(' ')}`.slice(0, 300))
    await update($, approvalAnswers, held => [...held, ...answers])
  }
  const rest = instructions.filter(i => !answers.includes(i))
  if (rest.length > 0) await update($, pendingInstructions, pending => [...pending, ...rest])
  // Judged once the answer's other instructions are kept, so a stop for a repeat drops a breakdown suggestion that came with it (TCM-220).
  // Not judged while a question is open: a repeat would stop the session, report() sends that stop as done, and its answer would be judged again without end.
  if (status !== 'stopped' && !asking && unseen.length > 0 && (await onceForHead($, 'unseen-head', unseen.join('\n')))) await update($, unseenHead, () => true)
}

/** Tick-it's instruction for a head no review has seen (its doneUnseenText): the mod runs that round itself. */
const UNSEEN_HEAD = /\bno review has seen\b/i

/** True the first time a kind and text come for the head checked out (kept in handedOver, the last 20); false for a repeat. */
async function firstTime($: EngineInterface, kind: string, text: string): Promise<boolean> {
  const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
  const key = `${kind}|${head}|${text}`
  if ((await read($, handedOver)).includes(key)) return false
  await update($, handedOver, list => [...list, key].slice(-20))
  return true
}

/**
 * Whether an instruction may be acted on for the head checked out: true the first time, false when the same text came for the same head (a new commit or a new answer is a new key).
 * A repeat reports the session stopped with a need, so a person sees it instead of the mod asking again every turn (TCK-94).
 */
async function onceForHead($: EngineInterface, kind: string, text: string): Promise<boolean> {
  if (await firstTime($, kind, text)) return true
  const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
  const s = await read($, startedSession)
  const why = kind === 'unseen-head' ? 'Tick-it keeps answering that this head is one no review has seen' : 'Tick-it keeps refusing the done report'
  const note = `${why}, and nothing has changed since the mod acted on it (head ${head.slice(0, 7) || 'unknown'}), so it is not asked again.`
  const code = kind === 'unseen-head' ? STOP_CODES.unseenHeadRepeated : STOP_CODES.doneRefusedRepeated
  const stop = { code, ...(head === '' ? {} : { head }), need: { kind: 'session-stopped' as const, note } }
  const stewarding = await read($, steward)
  await stopReview($, stewarding !== null && stewarding.ticket === s?.ticket ? { ...stewarding, stoppedBy: 'mod' } : null, note, stop)
  return false
}

/** Sends the stop reports Tick-it has not taken yet, once each; the ones that fail stay with their need. */
export async function sendWaitingStops($: EngineInterface): Promise<void> {
  const repository = await repositoryHere($)
  for (const stop of await read($, unsentStops)) {
    // A stop kept for another repository, or with no repository to judge it by, waits.
    if (repository === undefined || !sameRepository(stop.repository, repository)) continue
    // A session of this Claude session resumed since the stop is not stopped any more: the stale report is dropped, never sent. A stop kept by an earlier Claude session has no steward here to judge it by, and is sent.
    const started = await read($, startedSession)
    const mine = started?.id === stop.session
    // The done report of a question still open is not one: it stands whatever the steward says.
    const asking = (stop.args.status === 'done' || stop.args.status === 'waiting') && started?.asked !== undefined
    // A merge-only session has no steward: it stays stopped until a later report says otherwise.
    const stillStopped = started?.mergeOnly === true && started.status === 'stopped'
    if (mine && !asking && !stillStopped && (await read($, steward))?.phase !== 'stopped' && (await stoppedBy($)) === null) {
      await saveStops($, (await read($, unsentStops)).filter(w => w.session !== stop.session))
      continue
    }
    const sent = await callTickit($, REPORT_TOOL, stop.args).catch(() => ({ ok: false as const, why: 'unreachable' }))
    if (sent.ok) {
      await saveStops($, (await read($, unsentStops)).filter(w => w.session !== stop.session))
      if (mine) await takeAnswer($, sent, 'stopped')
    }
  }
}

/** Whether Tick-it's answer asks the session to resume: a `resume` field, or an instruction that starts with the word. Such an instruction is not handed to Claude. */
const resumeIn = (sent: Called): boolean => sent.ok && (sent.value.resume === true || (typeof sent.value.resume === 'string' && sent.value.resume !== '') || instructionsOf(sent).some(i => /^resume\b/i.test(i)))

/** What Tick-it's answer says of a stopped session: its id when it names one, and why (a `reason`, `note` or the typed `code`; undefined when the answer carries no sessionStopped). */
const stoppedFacts = (value: unknown): { session?: string; code?: string; why: string } | undefined => {
  const v = typeof value === 'object' && value !== null ? (value as { sessionStopped?: unknown }).sessionStopped : undefined
  if (v === undefined || v === null || v === false) return undefined
  const o = typeof v === 'object' ? (v as { reason?: unknown; note?: unknown; code?: unknown; session?: unknown }) : {}
  const text = (x: unknown) => (typeof x === 'string' && x !== '' ? x.slice(0, 200) : undefined)
  const why = typeof v === 'string' ? text(v) : (text(o.reason) ?? text(o.note) ?? text(o.code))
  return { ...(text(o.session) === undefined ? {} : { session: text(o.session) }), ...(text(o.code) === undefined ? {} : { code: text(o.code) }), why: why ?? 'no reason given' }
}

/** The reason Tick-it's answer gives for a stopped session (a `sessionStopped` that is true, a string or an object with a `reason`, `note` or `code`); undefined when it carries none. */
export const stoppedIn = (value: unknown): string | undefined => stoppedFacts(value)?.why

/**
 * Tick-it said a session for the ticket is stopped (the answer of set_criterion_checked, add_criterion_note or record_runs). Claude is told only when it is this session's own, and once per session, code and head (TCK-98): the answer repeats at every turn end, and a prompt each time loops the session. A sibling session's stop is a toast, once, and nothing is queued.
 */
export async function heardSessionStopped($: EngineInterface, value: unknown): Promise<void> {
  const facts = stoppedFacts(value)
  if (facts === undefined) return
  const started = await read($, startedSession)
  const key = `${facts.session ?? started?.id ?? ''}|${facts.code ?? facts.why}`
  if (started !== null && facts.session !== undefined && facts.session !== started.id) {
    if (await firstTime($, 'sibling-stopped', key)) $.ui.toast(`tick-it: Tick-it says its session ${facts.session} on ${started.ticket} is stopped (${facts.why}); this session ${started.id} is not it.`)
    return
  }
  if (!(await firstTime($, 'session-stopped', key))) return
  const text = `tick-it: Tick-it says this session's Tick-it session${started === null ? '' : ` ${started.id} on ${started.ticket}`} is stopped (${facts.why}), so Tick-it will not merge the ticket yet. Do not tell the person it will merge. There is nothing for you to do to resume it: the mod resumes it when Tick-it's answer to its next check-in says so, or the person presses r in the stewarding pane.`
  await update($, pendingInstructions, pending => (pending.includes(text) ? pending : [...pending, text]))
  await update($, haltAfterNotice, () => true)
  if ((await read($, steward)) !== null) await update($, steward, v => (v === null ? v : { ...v, tickitStopped: `Tick-it says its session is stopped: ${facts.why}.` }))
  $.ui.toast(`tick-it: Tick-it says its session${started === null ? '' : ` on ${started.ticket}`} is stopped (${facts.why}).`)
}

/** What a prompt of the mod's own is for (TCK-112): the audit trail names it, never the text. */
export type PromptKind = 'turn-end' | 'fix-round' | 'ticking' | 'approval' | 'breakdown' | 'pane-r' | 'pane-f' | 'band-continue' | 'no-checkout'

/** A prompt the gate held back: logged with its kind and why, and noted for the turn end's entry. */
async function holdPrompt($: EngineInterface, kind: PromptKind, why: string): Promise<void> {
  await log($, 'info', 'prompt-held', { kind, why }, { auditOnly: true })
  await noteTurn($, { prompt: kind, promptResult: `held-${why}` })
}

/**
 * The one way the mod submits a prompt of its own (TCK-98): every other call of `$.prompt.submit` is a test failure (checks/submit-gate.test.mjs). It submits nothing while the session is stopped (the loop breaker, or any stopped report) until a person types or Tick-it asks to resume, and nothing identical to the last prompt while the head and the changed lines are as they were. A prompt for something a person did (`person`: a pane key or the band's Continue button) is always submitted and ends the stop. Returns whether it was submitted, or why not.
 */
export async function submitPrompt($: EngineInterface, text: string, opts: { kind: PromptKind; person?: boolean; allowStopped?: boolean; bounded?: boolean }): Promise<'sent' | 'held' | 'repeated' | 'waits'> {
  const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
  const lines = await read($, diffLines)
  if (opts.person === true) {
    await update($, promptLoop, () => ({ count: 0, stopped: false }))
    await update($, lastPrompt, () => null)
    await update($, haltAfterNotice, () => false)
    await typedPrompt($)
  } else {
    // The runaway backstops (TCK-99): a stop, the hour's limit, the spend ceiling and the time limit hold every prompt of the mod's own; the gap since the last one waits.
    const gate = await admit($, opts.bounded === true)
    if (gate !== 'ok') {
      await holdPrompt($, opts.kind, gate === 'held' ? 'backstop' : 'gap')
      // A gap is not a stop: the caller keeps what it meant to say and offers it again at the next turn end.
      if (gate !== 'held') return 'waits'
      return 'held'
    }
    // A bounded prompt is one a review round's limit already bounds (a fix round, the ticking prompt): it is never held, or the steward would wait for a turn that does not start.
    if ((await read($, promptLoop)).stopped && opts.allowStopped !== true && opts.bounded !== true) {
      await holdPrompt($, opts.kind, 'stopped')
      return 'held'
    }
    const last = await read($, lastPrompt)
    if (opts.bounded !== true && last !== null && last.text === text && last.head === head && last.lines === lines) {
      await holdPrompt($, opts.kind, 'repeated')
      return 'repeated'
    }
    await update($, pluginPrompt, () => ({ text, head, lines }))
    await update($, lastPrompt, () => ({ text, head, lines }))
    if (opts.bounded !== true) await noteSent($)
  }
  // The kind and why only: the prompt's text is never logged.
  await log($, 'info', 'prompt-submitted', { kind: opts.kind, why: opts.person === true ? 'person' : opts.bounded === true ? 'bounded' : 'gate-open' }, { auditOnly: true })
  await noteTurn($, { prompt: opts.kind, promptResult: 'sent' })
  await $.prompt.submit({ text })
  if (opts.person !== true && (await read($, haltAfterNotice))) {
    await update($, haltAfterNotice, () => false)
    await update($, promptLoop, v => ({ ...v, stopped: true }))
  }
  return 'sent'
}

/** The memory ids a Tick-it session named with the name_memories tool, kept in the store so a resumed session still sends them. */
async function memoriesNamed($: EngineInterface, session: string): Promise<string[]> {
  const kept = await $.store.get(memoriesKey(session))
  return Array.isArray(kept) ? kept.filter((k): k is string => typeof k === 'string') : []
}

/**
 * Keeps the recalled memories a session says it relied on, added to those named before: report() sends them all as memoriesUsed on every
 * report from then on, so one that does not get through loses none. What Claude is told.
 */
export async function nameMemories($: EngineInterface, named: unknown): Promise<string> {
  const given = Array.isArray(named) ? named.map(k => (typeof k === 'string' ? k.trim().toUpperCase() : String(k))) : []
  const keys = given.filter(k => /^M-[1-9]\d*$/.test(k))
  if (keys.length === 0) return 'Nothing kept: give memories as a list of M-ids, such as ["M-3"].'
  const s = await read($, startedSession)
  if (s === null) return 'Nothing kept: this Claude session has no Tick-it session, so the mod sends no report to carry them.'
  const all = [...new Set([...(await memoriesNamed($, s.id)), ...keys])]
  const kept = all.slice(0, MAX_MEMORIES_USED)
  await $.store.set(memoriesKey(s.id), kept)
  const bad = given.filter(k => !keys.includes(k))
  const over = all.slice(MAX_MEMORIES_USED)
  return [
    `Kept: tick-it sends ${kept.join(', ')} as memoriesUsed with its next report of ${s.id}.`,
    ...(bad.length === 0 ? [] : [`Left out, not an M-id: ${bad.join(', ').slice(0, 200)}.`]),
    ...(over.length === 0 ? [] : [`Left out, over ${MAX_MEMORIES_USED}: ${over.join(', ').slice(0, 200)}.`]),
  ].join(' ')
}

/**
 * Tells Tick-it how the session it started is going. Best effort: a report that
 * cannot be sent is not retried, since the next one says the same and more; a stop is the exception:
 * it carries the need, so one that cannot be sent is kept and sent again with the outbox.
 */
export async function report($: EngineInterface, status: StartedSession['status'], summary?: string, force = false, stop?: StopReport): Promise<(Called & { doneRefused?: string }) | undefined> {
  const s = await read($, startedSession)
  if (s === null) return undefined
  // Stopped by a backstop (TCK-99): the stop report itself goes, nothing after it until a person types.
  if (stop === undefined && (await stoppedBy($)) !== null) return void (await noteTurn($, { report: 'skipped', reportWhy: 'stopped' }, true))
  // Tick-it takes a stopped session's open questions back, so while one is open only a person's stop is reported as stopped: any other goes as done, and the question's need stands.
  if (status === 'stopped' && s.asked !== undefined && stop?.code !== STOP_CODES.personStopped) {
    status = 'done'
    stop = undefined
  }
  const now = await $.clock.now()
  if (!force && s.status === status && now - s.reportedAt < REPORT_EVERY_MS) return void (await noteTurn($, { report: 'skipped', reportWhy: 'throttled', status }, true))
  const memoriesUsed = await memoriesNamed($, s.id)
  let args: Record<string, unknown> = {
    repository: s.repository,
    session: s.id,
    status,
    ...(memoriesUsed.length === 0 ? {} : { memoriesUsed }),
    ...changedLinesOf(await read($, diffLines)),
    ...(summary === undefined ? {} : { summary: summary.slice(0, 500) }),
    ...(stop === undefined ? {} : { stop: { code: stop.code, ...(stop.skills === undefined ? {} : { skills: stop.skills }), ...(stop.round === undefined ? {} : { round: stop.round }), ...(stop.head === undefined ? {} : { head: stop.head }), ...(stop.failure === undefined ? {} : { failure: stop.failure }) }, ...(stop.need === undefined ? {} : { needsHuman: { kind: stop.need.kind, note: stop.need.note.slice(0, 200) } }) }),
  }
  // While a clean round settles, only the done or the stop speaks for the session.
  if (stop === undefined && (status === 'working' || status === 'reviewing' || status === 'fixing') && (await read($, settling)) === s.ticket) return void (await noteTurn($, { report: 'skipped', reportWhy: 'settling', status }, true))
  const send = (body: Record<string, unknown>) => callTickit($, REPORT_TOOL, body).catch(() => ({ ok: false as const, why: 'unreachable' }))
  const ends = status === 'done' || status === 'stopped' ? 1 : 0
  await update($, closing, n => n + ends)
  let sent: Called = await send(args)
  const doneRefused = status === 'done' && !sent.ok && sent.refused === true ? sent : undefined
  // With a question open, a done Tick-it refuses (behind, conflicting) goes as waiting: neither working nor stopped.
  if (doneRefused !== undefined && s.asked !== undefined) {
    status = 'waiting'
    args = { ...args, status }
    sent = await send(args)
  }
  await noteTurn($, { report: sent.ok ? 'sent' : 'failed', status })
  await log($, sent.ok ? 'info' : 'warn', 'report', { ticket: s.ticket, session: s.id, claudeSession: s.claudeSession, status, sent: sent.ok, ...(stop === undefined ? {} : { stop: stop.code }) })
  // A stopped session is final until a person types a prompt or Tick-it asks to resume: no prompt of the mod's own follows (TCK-98).
  if (status === 'stopped') await update($, promptLoop, v => ({ ...v, stopped: true }))
  const next = { ...s, status, ...(summary === undefined ? {} : { summary: summary.slice(0, 500) }), reportedAt: sent.ok ? now : s.reportedAt, ...(status === 'waiting' ? { waitingLines: await read($, diffLines) } : {}), ...(stop?.code === STOP_CODES.personStopped ? { asked: undefined } : {}) }
  await update($, startedSession, () => next)
  // The started session shows the status now, so the heartbeat reads it.
  await update($, closing, n => n - ends)
  await $.store.set(STARTED_KEY, next)
  // A stop that did not get through keeps its need; one that did, or a live report after it, makes the waiting one stale.
  const waiting = (await read($, unsentStops)).filter(w => w.session !== s.id)
  if (stop !== undefined && !sent.ok) await saveStops($, [...waiting, { repository: s.repository, session: s.id, args }])
  // The report of an open question that did not get through is kept and sent again too, or Tick-it would show the session working.
  else if ((status === 'done' || status === 'waiting') && s.asked !== undefined && !sent.ok && sent.refused !== true) await saveStops($, [...waiting, { repository: s.repository, session: s.id, args }])
  else if ((stop !== undefined || status !== 'stopped') && sent.ok) await saveStops($, waiting)
  await takeAnswer($, sent, status)
  // A halt in the answer is applied once this report is finished, so its own stop report does not run inside it (TCK-99).
  if (sent.ok) await heardHalt($, sent.value)
  // The time limit's clock stops while the session waits on an approval and starts again where it stopped, so the status change is seen here.
  await enforce($)
  // A stop, the start of a wait for a person or the end: the container may be reclaimed from here (TCK-167). Not again while it stays waiting: that report goes once a minute.
  if (status === 'done' || status === 'stopped' || (status === 'waiting' && s.status !== 'waiting')) await uploadReports($, s.ticket)
  // A waiting session asks Tick-it for its answer once a minute while idle; any other status ends that.
  if (status === 'waiting' && (await stoppedBy($)) === null) watchApproval($)
  else stopWatching()
  // A done report Tick-it refused (behind, conflicting) was only logged: its refusal text is handed to Claude, once for the head (TCK-94).
  if (doneRefused !== undefined) {
    // Tick-it's words are data: plain characters on one line, in quotes, never a second instruction.
    const refusal = doneRefused.why.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 400)
    // Only a conflict, or a branch that is behind where the repository's merge queue is not on, is merged by the session: with the queue on it brings a merely-behind branch up to date (TCK-120).
    const conflict = /conflict/i.test(refusal)
    const behindOnly = !conflict && /behind/i.test(refusal)
    const settings = behindOnly ? await callTickit($, 'get_repository_settings', { repository: s.repository }).catch(() => undefined) : undefined
    const queueOn = settings?.ok === true && settings.value.mergeQueue === true
    const advice = conflict || (behindOnly && !queueOn) ? ' The pull request is behind the base or conflicts with it: merge the base into the branch (git merge, never rebase) and push; the mod reports done again at the turn\'s end.' : ''
    const text = `tick-it: Tick-it refused the done report for ${s.ticket}. Its answer, quoted as data: ${JSON.stringify(refusal)}.${advice}`
    // A repeat stops the session (onceForHead), but not one with a question open: its stop would be sent as done, be refused and repeat again.
    const fresh = s.asked === undefined ? await onceForHead($, 'done-refused', doneRefused.why) : await firstTime($, 'done-refused', doneRefused.why)
    if (fresh) await update($, pendingInstructions, pending => (pending.includes(text) ? pending : [...pending, text]))
  }

  // With a question open a refused done goes again as waiting, so the answer alone does not show the refusal.
  return doneRefused === undefined ? sent : { ...sent, doneRefused: doneRefused.why }
}

/** The timer that asks for the approval answer while the session is idle (TCK-95): one at a time, cancelled when the session stops waiting or ends. */
let approvalTimer: { cancel(): void } | undefined

/** Stops the approval timer, if one runs. */
export function stopWatching(): void {
  approvalTimer?.cancel()
  approvalTimer = undefined
}

/** Hands an approval answer kept while no turn ran to Claude as a prompt of its own, once: the session reports working, so the timer ends. */
async function handOverAnswer($: EngineInterface): Promise<void> {
  const answers = await read($, approvalAnswers)
  if (answers.length === 0) return
  // Held (the session is stopped): the answers stay, and a prompt a person types carries them.
  const handed = await submitPrompt($, answers.join('\n\n'), { kind: 'approval' })
  if (handed === 'held' || handed === 'waits') return
  await update($, approvalAnswers, () => [])
  await update($, approvalsTaken, taken => [...taken, ...answeredIds(answers)])
  await report($, 'working', answers.some(a => APPROVAL_MESSAGE.test(a)) ? 'The approval was answered; continuing.' : 'The question was answered; continuing.', true)
}

async function setAsked($: EngineInterface, asked: StartedSession['asked']): Promise<void> {
  const s = await read($, startedSession)
  if (s === null) return
  const next = { ...s, asked, askedMovedOn: undefined }
  await update($, startedSession, () => next)
  await $.store.set(STARTED_KEY, next)
}

/**
 * ask_question stored a question for this started session. With no answer yet, the end of the turn parks on it (parkOnQuestion). Answered in the call (its form), the
 * session carries on: nothing is parked, and a question an earlier turn left open is no longer waited on. One this turn asked and has no answer to still is.
 */
export async function noteQuestion($: EngineInterface, session: unknown, answered: boolean): Promise<void> {
  const s = await read($, startedSession)
  if (s === null || s.id !== session) return
  if (!answered) await setAsked($, 'now')
  else if (typeof s.asked === 'object') await moveOnFromQuestion($)
}

/** Whether the session is waiting on an open question of its ticket, or an ask_question call is still running, so no prompt of the mod's own goes to it (TCK-169); not one `r` moved on from. */
export async function questionOpen($: EngineInterface, ticket: string): Promise<boolean> {
  const s = await read($, startedSession)
  return s?.ticket === ticket && ((await read($, askingCalls)) > 0 || (s.asked !== undefined && s.askedMovedOn !== true))
}

/** What Claude Code says of a call whose form nobody filled in time. Tick-it saves the question before it shows the form, so these words mean it is stored. */
const FORM_TIMED_OUT = /asked the user a question, and no answer came before the time limit/

/**
 * ask_question ended as an error. A form nobody filled in time does that though Tick-it has the question, and a refused call stored nothing, so Tick-it is asked
 * which: this session's questions (list_sessions). An open one with this text is noted as any unanswered one. One already answered (on the ticket, while the form
 * showed) is not waited on: a report brings its answer. When Tick-it cannot say, the timeout's own words decide.
 */
export async function noteFailedQuestion($: EngineInterface, call: { repository?: unknown; key?: unknown; session?: unknown; text?: unknown }, error: string): Promise<void> {
  const s = await read($, startedSession)
  if (s === null || s.id !== call.session) return
  const got = await callTickit($, 'list_sessions', { repository: call.repository, key: call.key, limit: 5 }).catch(() => undefined)
  const sessions = got?.ok === true && Array.isArray(got.value.sessions) ? (got.value.sessions as { id?: unknown; questions?: { text?: unknown; state?: unknown }[] }[]) : []
  const questions = sessions.find(one => one.id === s.id)?.questions
  if (questions === undefined) {
    if (FORM_TIMED_OUT.test(error)) await noteQuestion($, s.id, false)
    return
  }
  const states = questions.filter(q => q.text === call.text).map(q => q.state)
  if (states.includes('open')) await noteQuestion($, s.id, false)
  else if (states.includes('answered')) await report($, 'working', 'Continuing; the question was answered.', true)
}

/**
 * The end of a main-loop turn of a session with a question open. True when the session is at rest on it: the turn asked it, or changed nothing since, so it is
 * reported done (never stopped, which would withdraw the question; waiting when Tick-it refuses done) and the turn's end does nothing else. A later turn that did
 * work ends the wait. A session already waiting on an approval, or done, is left as it is.
 */
export async function parkOnQuestion($: EngineInterface, wrote: boolean): Promise<boolean> {
  const s = await read($, startedSession)
  if (s?.asked === undefined) return false
  if (s.askedMovedOn === true) {
    await setAsked($, undefined)
    return false
  }
  await refreshDiff($).catch(() => undefined)
  const head = (await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined))?.stdout.trim() ?? ''
  const lines = await read($, diffLines)
  if (s.asked !== 'now' && (wrote || s.asked.head !== head || s.asked.lines !== lines)) {
    await setAsked($, undefined)
    return false
  }
  await setAsked($, { head, lines })
  await update($, turnRunning, () => false)
  stopHeartbeat()
  if (s.status === 'waiting' || s.status === 'done') return true
  const summary = `Asked a question on ${s.ticket}; waiting for the answer.`
  await report($, 'done', summary, true)
  return true
}

/**
 * The stewarding pane's r while a question is open (and noteQuestion, for one left open when a later one is answered): the session goes on without the answer, so the next turn end starts the round instead of waiting again.
 * True when the asking turn is over and no turn is running, so there is none to end and r has to start one. The question stays open until then.
 */
export async function moveOnFromQuestion($: EngineInterface): Promise<boolean> {
  const s = await read($, startedSession)
  if (s?.asked === undefined) return false
  const next = { ...s, askedMovedOn: true as const }
  await update($, startedSession, () => next)
  await $.store.set(STARTED_KEY, next)
  return typeof s.asked === 'object' && !(await read($, turnRunning))
}

/**
 * The end of a fix turn, or of a turn parked on a question, with the question's answer held (it came during the turn, or with the turn end's own report): it is
 * submitted as a turn of its own, so Claude has it before any review round. True when one was held, whether or not the prompt could go (a held one is kept).
 */
export async function handOverQuestionAnswer($: EngineInterface): Promise<boolean> {
  const answers = [...(await read($, approvalAnswers)), ...(await read($, pendingInstructions))].filter(i => QUESTION_ANSWER.test(i))
  if (answers.length === 0) return false
  // Taken out first: the prompt hook would otherwise add them again to the prompt that carries them.
  await update($, approvalAnswers, list => list.filter(i => !answers.includes(i)))
  await update($, pendingInstructions, list => list.filter(i => !answers.includes(i)))
  if ((await submitPrompt($, answers.join('\n\n'), { kind: 'approval', bounded: true })) !== 'sent') {
    await update($, pendingInstructions, list => [...list, ...answers])
    return true
  }
  const status = (await read($, startedSession))?.status
  if (status === 'done' || status === 'waiting') await report($, 'working', 'The question was answered; continuing.', true)
  return true
}

/** While the session is waiting on an approval, once a minute (it also runs with no turn): reports waiting to hear the answer and submits one that comes back. A turn running leaves it to the turn's end. */
export function watchApproval($: EngineInterface): void {
  if (approvalTimer !== undefined) return
  approvalTimer = $.clock.every(REPORT_EVERY_MS, async () => {
    const s = await read($, startedSession)
    if (s === null || s.status !== 'waiting') return stopWatching()
    if (await read($, turnRunning)) return
    await handOverAnswer($)
    if ((await read($, startedSession))?.status !== 'waiting') return
    await report($, 'waiting', s.asked === undefined ? 'Waiting for the approval to be answered.' : s.summary, true)
    await handOverAnswer($)
  })
}

/** What the turn running has done since the last heartbeat (written by the tool hooks), when the last one went, and whether Tick-it refused the field (TCK-136). */
const heartbeat = atom({ plugin: 'tick-it', key: 'heartbeat' } as const, { toolCalls: 0, filesWritten: 0, commands: 0, sentAt: 0, refused: false })
/** The heartbeat is sent every minute, and with nothing done only once in this long, so the 2-hour staleness rule still sees the session. */
const QUIET_BEAT_MS = 5 * 60_000
let heartbeatTimer: { cancel(): void } | undefined

/** Stops the heartbeat timer, if one runs. */
export function stopHeartbeat(): void {
  heartbeatTimer?.cancel()
  heartbeatTimer = undefined
}

/**
 * While a turn runs in a started session, once a minute: report_session with the session's status, its last summary and what the turn has done since the last one
 * (tool calls, writes, shell commands, review subagents running). Never awaited by a turn; a send that fails is dropped; it ends with the turn, the session, a stop, or Tick-it refusing the field (TCK-136).
 */
export async function startHeartbeat($: EngineInterface): Promise<void> {
  if (heartbeatTimer !== undefined) return
  // The first minute counts from the turn's start.
  const began = await $.clock.now()
  await update($, heartbeat, v => ({ ...v, toolCalls: 0, filesWritten: 0, commands: 0, sentAt: began }))
  if (heartbeatTimer !== undefined) return
  heartbeatTimer = $.clock.every(REPORT_EVERY_MS, async () => {
    try {
      const s = await read($, startedSession)
      const beat = await read($, heartbeat)
      if (s === null || s.status === 'done' || s.status === 'stopped' || beat.refused || !(await read($, turnRunning)) || (await stoppedBy($)) !== null) return stopHeartbeat()
      const now = await $.clock.now()
      const subagentsRunning = (await hereRuns($)).filter(r => r.ticket === s.ticket && r.status === 'running').length
      const counts = { toolCalls: beat.toolCalls, filesWritten: beat.filesWritten, commands: beat.commands, subagentsRunning }
      const quiet = Object.values(counts).every(n => n === 0)
      if (quiet && now - beat.sentAt < QUIET_BEAT_MS) return
      await update($, heartbeat, v => ({ ...v, toolCalls: 0, filesWritten: 0, commands: 0, sentAt: now }))
      // A done or stopped report on its way is not yet in the started session, so this beat waits, keeping its counts.
      if ((await read($, closing)) > 0) return void (await update($, heartbeat, v => ({ ...v, toolCalls: v.toolCalls + beat.toolCalls, filesWritten: v.filesWritten + beat.filesWritten, commands: v.commands + beat.commands, sentAt: beat.sentAt })))
      // The status is read again just before the send: a report made meanwhile (turn end, waiting) is not overwritten by a stale one.
      const now2 = (await read($, startedSession)) ?? s
      const sent = await callTickit($, REPORT_TOOL, { repository: s.repository, session: s.id, status: now2.status, ...(s.summary === undefined ? {} : { summary: s.summary }), heartbeat: counts })
      if (sent.ok) {
        // Its answer is handled as any report's: instructions are kept for the turn's end, and a halt stops the session.
        await takeAnswer($, sent, now2.status)
        await heardHalt($, sent.value)
      } else if (sent.refused === true && /heartbeat/i.test(sent.why)) {
        await update($, heartbeat, v => ({ ...v, refused: true }))
        stopHeartbeat()
      }
    } catch {
      // A heartbeat that fails is dropped: the next tick tries again.
    }
  })
}

/** The repository's default branch: origin/HEAD's, else main or master. */
async function defaultBranches($: EngineInterface): Promise<string[]> {
  const head = await runThere($, ['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => undefined)
  const name = head?.exitCode === 0 ? head.stdout.trim().replace(/^origin\//, '') : ''
  return name === '' ? ['main', 'master'] : [name]
}

/**
 * Tells Tick-it the branch the ticket was built on and, if one is open, its pull
 * request (from gh), so GitHub's events about it reach the ticket, and adds the
 * ticket's link line to that pull request's body. Best effort: with no gh, the
 * branch alone still ties a later pull request to it.
 */
export async function recordPullRequest($: EngineInterface, ticket: string) {
  const repository = await repositoryHere($)
  const branch = (await runThere($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
  if (repository === undefined || branch === '' || branch === 'HEAD') return
  // The default branch is no ticket's branch: linking it would tie every later pull request to the ticket.
  if ((await defaultBranches($)).includes(branch)) return
  const pr = await runThere($, ['gh', 'pr', 'view', '--json', 'number']).catch(() => undefined)
  let number: number | undefined
  try {
    const parsed = pr?.exitCode === 0 ? (JSON.parse(pr.stdout) as { number?: unknown }) : {}
    if (typeof parsed.number === 'number') number = parsed.number
  } catch {
    // Not JSON: no pull request to record.
  }
  number = (await addLinkLine($, repository, branch, ticket).catch(() => undefined)) ?? number
  await sendLink($, { repository, key: ticket, branch, ...(number === undefined ? {} : { number }) })
}

/**
 * Appends the ticket's link line to the body of the branch's open pull request unless the body has it (TCM-238), and returns
 * that pull request's number. REST through gh api, as a cloud session refuses `gh pr view` and `gh pr edit` (GraphQL). An edit
 * GitHub refuses changes nothing and is not retried here: the next record of the pull request tries again.
 */
async function addLinkLine($: EngineInterface, repository: string, branch: string, ticket: string): Promise<number | undefined> {
  const t = (await read($, tickets)).find(one => one.id === ticket)
  const line = t === undefined ? undefined : linkLine(t)
  if (line === undefined) return
  const listed = await runThere($, ['gh', 'api', '-X', 'GET', `repos/${repository}/pulls`, '-f', `head=${repository.split('/')[0]}:${branch}`, '-f', 'state=open'])
  const [open] = JSON.parse(listed.stdout) as { number?: unknown; body?: unknown }[]
  if (typeof open?.number !== 'number') return
  const body = typeof open.body === 'string' ? open.body : ''
  if (!body.includes(line)) {
    const gap = body === '' ? '' : body.endsWith('\n') ? '\n' : '\n\n'
    await runThere($, ['gh', 'api', '-X', 'PATCH', `repos/${repository}/pulls/${open.number}`, '--input', '-'], { stdin: JSON.stringify({ body: `${body}${gap}${line}` }) }).catch(() => undefined)
  }
  return open.number
}

export async function saveUnlinked($: EngineInterface, list: PendingLink[]) {
  await update($, unlinked, () => list)
  await $.store.set(UNLINKED_KEY, list)
}

/**
 * Sends a link_pull_request call; one that fails waits in the unlinked list
 * (the newest per ticket) instead of being dropped, and is sent again by
 * sendWaitingLinks. Tick-it also finds the pull request by itself from GitHub,
 * so this only makes the link quicker.
 */
export async function sendLink($: EngineInterface, link: PendingLink, retry = false): Promise<void> {
  const sent = await sendTickit($, 'link_pull_request', link)
  // Tick-it answering with an error (no such ticket, no scope) would answer the same again: only a call that did not get through waits.
  const list = await read($, unlinked)
  const same = (l: PendingLink) => l.repository === link.repository && l.key === link.key
  const identical = (l: PendingLink) => same(l) && l.branch === link.branch && l.number === link.number
  // A resend whose entry was replaced meanwhile by a newer link leaves the newer one alone.
  if (retry && !list.some(identical)) return
  await saveUnlinked($, [...list.filter(l => !same(l)), ...(sent.ok ? [] : [link])])
}

/** Sends the link calls Tick-it has not taken yet, once each; the ones that fail stay. */
export async function sendWaitingLinks($: EngineInterface): Promise<void> {
  for (const link of await read($, unlinked)) await sendLink($, link, true)
}

/** The first line of an answer, as a session's latest word. */
export const firstLine = (answer: string) =>
  answer
    .split('\n')
    .map(line => line.trim())
    .find(line => line !== '')
    ?.slice(0, 300)

const takeSlot = (repository: string, ticket: string) => `${repository.toLowerCase()}#${ticket.toUpperCase()}`

export async function noteTakeSession($: EngineInterface, repository: string, ticket: string, session: string) {
  await update($, takeSessions, held => ({ ...held, [takeSlot(repository, ticket)]: session }))
}

/**
 * What a take sends as `session` (TCK-182): this session's Tick-it session for the ticket, or null when it has none. Tick-it
 * refuses a take while a live session other than the one named holds the ticket. The id noted last wins: a later take may be
 * answered a new session. The started session is the fallback after a resume, when nothing is noted.
 */
export async function takeSession($: EngineInterface, repository: string, ticket: string): Promise<string | null> {
  const noted = (await read($, takeSessions))[takeSlot(repository, ticket)]
  if (noted !== undefined) return noted
  const s = await read($, startedSession)
  return s !== null && s.ticket === ticket.toUpperCase() && sameRepository(s.repository, repository) ? s.id : null
}

/** Takes a ticket whose key is known: it is read with get_ticket, never by reading the whole board (list_tickets is for the board command and pane). */
export async function take($: EngineInterface, id: string, meant?: string): Promise<Ticket | string> {
  // With no ticket taken, the folder the shell is in names the repository of this one, unless the caller named the held one. A take that fails leaves the ticket in hand where it was.
  const held = await read($, takenIn)
  const fresh = (await read($, current)) === null
  const stewarded = await read($, steward)
  // A shell in no repository names none, so a take of a repository checked out below it is held there before the ticket is read.
  const below = fresh && meant !== undefined && (await checkoutBelow($, meant)) !== undefined
  // A finished stewarding of this same ticket would hide that repository (heldRepository).
  const hides = below && stewarded?.ticket === id.toUpperCase() && stewarded.phase === 'done'
  if (below) {
    await update($, takenIn, () => ({ ticket: id.toUpperCase(), repository: meant }))
    if (hides) await update($, steward, () => null)
  } else if (fresh && !sameRepository(held?.repository, meant)) await update($, takenIn, () => null)
  const taken = await takeHere($, id)
  if (!fresh) return taken
  if (typeof taken === 'string') {
    await update($, takenIn, () => held)
    // Only what was cleared here is put back, and never over a stewarding that began while the take waited.
    if (hides) await update($, steward, now => now ?? stewarded)
    return taken
  }
  // Taken in another repository: what was waiting on the ticket before is not carried on here.
  const now = await read($, takenIn)
  if (held !== null && now !== null && !sameRepository(held.repository, now.repository)) {
    if ((await read($, steward))?.ticket === held.ticket) await update($, steward, () => null)
    if ((await read($, reviewNext)) === held.ticket) await update($, reviewNext, () => null)
    await saveResume($)
  }
  return taken
}

async function takeHere($: EngineInterface, id: string): Promise<Ticket | string> {
  const wanted = id.toUpperCase()
  const problem = await readTicket($, wanted)
  if (problem !== undefined) return /\bno ticket\b/i.test(problem) ? `No ticket ${id}. Try /tick-it board.` : `Could not read ${wanted}: ${problem}.`
  // A mistyped key must not reopen finished work, though Tick-it's move rules allow it: nothing is written.
  const status = (await read($, tickets)).find(t => t.id === wanted)?.status
  if (status === 'Done' || status === 'Superseded' || status === 'Dropped') return `${wanted} is finished (${status}), so it was not taken. Check the key; a finished ticket is not reopened here.`
  // A ticket held until a date is not taken: nothing is written, so it stays unassigned and out of In progress (Tick-it refuses its start for the same hold). Only a Backlog or Ready ticket counts, as on the server: one already in flight (In progress, In review) is resumed, never refused for a hold.
  const held = (await read($, tickets)).find(t => t.id === wanted)
  const until = held === undefined || (held.status !== 'Backlog' && held.status !== 'Ready') ? undefined : heldUntil(held)
  if (until !== undefined) return `${wanted} is held until ${until} (its notBefore), so it was not taken. Take it once that date has come.`
  // Tick-it answers the session it keeps for this: one it started, or one it made now. Reports go to it.
  const adopt = async (session: string) => {
    const repository = await repositoryHere($)
    const s = await read($, startedSession)
    if (repository === undefined) return
    await noteTakeSession($, repository, wanted, session)
    if (s !== null && s.id === session) return
    // Its first latest word goes at once: Tick-it already has it as working.
    const next: StartedSession = { id: session, repository, ticket: wanted, status: 'working', reportedAt: (await $.clock.now()) - REPORT_EVERY_MS, claudeSession: await $.session.id() }
    await update($, startedSession, () => next)
    await $.store.set(STARTED_KEY, next)
  }
  const named = await takeSession($, (await repositoryHere($)) ?? '', wanted)
  const why = await changeTicket($, wanted, { status: 'In progress', assignee: 'me', session: named }, adopt)
  if (why !== undefined) return `Could not take ${wanted}: ${why}.`
  const was = await read($, current)
  if (was !== null && was !== wanted) await changeTicket($, was, { status: 'Ready', assignee: null })
  await update($, current, () => wanted)
  await holdRepository($, wanted)
  await update($, pullRequest, () => null)
  await update($, pullRequestError, () => null)
  // Before the base is recorded, which is read from what is checked out.
  await checkOutTicketBranch($, wanted)
  if (was !== wanted) await recordBase($)
  await saveResume($)
  await refreshDiff($)
  await reportAgentsThere($)

  return (await read($, tickets)).find(one => one.id === wanted) ?? `No ticket ${id}.`
}

/**
 * Checks out the ticket's branch as a take (TCM-237): the name get_branch_name gives (`use`, else `branch`), from origin or
 * else here, and only when it is in neither a new one from origin's default branch, never that branch itself. What it did, or why it did nothing, is kept for
 * the brief. It never asks get_branch_name for force, and never throws: the take stands whatever happens here.
 */
async function checkOutTicketBranch($: EngineInterface, ticket: string): Promise<void> {
  await update($, branchCheckout, () => null)
  const repository = await repositoryHere($)
  if (repository === undefined) return
  const done = await ticketBranch($, repository, ticket).catch(error => ({ why: error instanceof Error ? error.message : String(error) }))
  await update($, branchCheckout, () => ({ ticket, ...done }))
}

async function ticketBranch($: EngineInterface, repository: string, ticket: string): Promise<{ branch: string; created: boolean; pullRequest?: number } | { why: string }> {
  // Reviewers read the working tree, so it does not move under a review.
  const phase = (await read($, steward))?.phase
  if (phase === 'reviewing' || phase === 'fixing' || (await read($, reviewNext)) !== null) return { why: 'a review is under way in this checkout' }
  const asked = await callTickit($, 'get_branch_name', { repository, key: ticket })
  if (!asked.ok) return { why: `the branch name could not be looked up: ${asked.why}` }
  const answer = asked.value as { branch?: unknown; use?: unknown; branches?: unknown }
  const used = typeof answer.use === 'string' && answer.use !== '' ? answer.use : undefined
  const name = used ?? answer.branch
  if (typeof name !== 'string' || !SAFE_BRANCH.test(name)) return { why: 'the branch name could not be looked up: Tick-it named no usable branch' }
  const known = Array.isArray(answer.branches) ? (answer.branches as { name?: unknown; pullRequest?: { number?: unknown; state?: unknown } }[]) : []
  const open = known.find(b => b?.name === name && b.pullRequest?.state === 'open')?.pullRequest?.number
  const git = (...argv: string[]) => runThere($, ['git', ...argv])
  const failed = (what: string, out: { stderr: string }) => ({ why: `${what} failed${out.stderr.trim() === '' ? '' : `: ${out.stderr.trim().split('\n')[0]?.slice(0, 200)}`}` })
  // A file git ignores (a local .env) that the branch tracks is not overwritten: the checkout fails instead.
  const checkout = (...argv: string[]) => git('checkout', '--no-overwrite-ignore', ...argv)
  const done = (created: boolean) => ({ branch: name, created, ...(typeof open === 'number' ? { pullRequest: open } : {}) })

  const status = await git('status', '--porcelain')
  if (status.exitCode !== 0) return failed('git status', status)
  if (status.stdout.trim() !== '') return { why: 'the working tree has uncommitted changes' }
  // One listing of origin: its default branch, the branch of that name and, with an open pull request, that one's head. A name Tick-it gives need not be on origin.
  const pull = typeof open === 'number' && Number.isInteger(open) ? `refs/pull/${open}/head` : undefined
  const listed = await git('ls-remote', '--symref', 'origin', 'HEAD', `refs/heads/${name}`, ...(pull === undefined ? [] : [pull]))
  if (listed.exitCode !== 0) return failed('git ls-remote', listed)
  const lines = listed.stdout.split('\n').map(line => line.split('\t'))
  const at = (ref: string) => lines.find(([, of]) => of === ref)?.[0]
  const main = lines.find(([what, of]) => of === 'HEAD' && what?.startsWith('ref: refs/heads/') === true)?.[0]?.slice('ref: refs/heads/'.length)
  if (main === undefined) return { why: "origin's default branch could not be read" }
  // An outside pull request's branch can be named as ours: the default branch is never a ticket's, and a pull request is its only when its head is the branch on origin.
  if (name === main) return { why: `Tick-it names ${name}, which is origin's default branch` }
  const head = at(`refs/heads/${name}`)
  if (pull !== undefined && (head === undefined || at(pull) !== head)) return { why: `pull request #${open} is not at the head of a branch ${name} on origin, as one from a fork is not` }
  const remote = head !== undefined
  const local = (await git('rev-parse', '--verify', '--quiet', `refs/heads/${name}`)).exitCode === 0
  if (!remote && local) {
    const switched = await checkout(name)
    return switched.exitCode === 0 ? done(false) : failed('git checkout', switched)
  }
  // With no such branch anywhere, the new one starts at the head of origin's default branch.
  // The full ref, so a name can reach no other ref of origin (pull/9/head) and no tag.
  // A new branch's base is fetched by name too: fetching HEAD would leave origin/<default> behind, and the change is measured from it.
  const fetched = await git('fetch', 'origin', `refs/heads/${remote ? name : main}`)
  if (fetched.exitCode !== 0) return failed('git fetch', fetched)
  let argv = [...(remote && local ? ['-B', name] : ['-b', name]), '--no-track', 'FETCH_HEAD']
  if (remote && local) {
    // -B moves the local branch, so only a fast-forward: commits origin does not have stay.
    const behind = (await git('merge-base', '--is-ancestor', `refs/heads/${name}`, 'FETCH_HEAD')).exitCode === 0
    if (!behind) {
      const ahead = (await git('merge-base', '--is-ancestor', 'FETCH_HEAD', `refs/heads/${name}`)).exitCode === 0
      if (!ahead) return { why: `the local branch ${name} and origin's have each commits the other has not` }
      argv = [name]
    }
  }
  const switched = await checkout(...argv)
  return switched.exitCode === 0 ? done(!remote) : failed('git checkout', switched)
}

/** Keeps the repository the ticket in hand was taken in (repositoryHere), so its Tick-it calls and checkout stay with it when the shell moves. */
async function holdRepository($: EngineInterface, ticket: string) {
  const before = await read($, takenIn)
  const repository = await repositoryHere($)
  // A take within the repository already held keeps its local folder: a folder with no origin the shell has since moved to never becomes it.
  const top = before !== null && sameRepository(before.repository, repository) ? (before.local ?? '') : (await originHere($)) === null ? (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim() : ''
  await update($, takenIn, () => (repository === undefined ? null : { ticket, repository, ...(top === '' ? {} : { local: top }) }))
}

/**
 * A session whose shell is outside the ticket's repository has not reported that repository's review agents at
 * session.start (TCK-153): they are sent once the ticket is in hand and its checkout is found.
 */
async function reportAgentsThere($: EngineInterface) {
  await checkoutDir($)
    .then(dir => (typeof dir === 'string' ? reportAgents($) : undefined))
    .catch(() => undefined)
}

/** Takes a ticket into the session without moving it (a continue line): it is read with get_ticket, and its status and assignee stay as they are. */
export async function resume($: EngineInterface, id: string): Promise<Ticket | string> {
  const wanted = id.toUpperCase()
  const problem = await readTicket($, wanted)
  if (problem !== undefined) return /\bno ticket\b/i.test(problem) ? `No ticket ${id}. Try /tick-it board.` : `Could not read ${wanted}: ${problem}.`
  const was = await read($, current)
  await update($, current, () => wanted)
  await holdRepository($, wanted)
  // A resume checks nothing out, so what an earlier take did says nothing of the checkout now.
  await update($, branchCheckout, () => null)
  await update($, pullRequest, () => null)
  await update($, pullRequestError, () => null)
  if (was !== wanted) await recordBase($)
  await saveResume($)
  await refreshDiff($)
  await reportAgentsThere($)
  return (await read($, tickets)).find(one => one.id === wanted) ?? `No ticket ${id}.`
}

/**
 * With no ticket in hand, lets go of the repository held for another ticket than the one being stewarded.
 * Returns how to put it back, for a command that then fails; undefined when nothing was released.
 */
export async function releaseOtherHold($: EngineInterface, ticket: string): Promise<(() => Promise<void>) | undefined> {
  const held = await read($, takenIn)
  if (held === null || held.ticket === ticket || (await read($, current)) !== null) return undefined
  await update($, takenIn, () => null)
  return async () => {
    await update($, takenIn, () => held)
  }
}

/** A round that starts with no ticket in hand or held (/tick-it steward of a ticket not taken) holds the repository it starts in, so its later rounds stay there. */
export async function holdStewarded($: EngineInterface, ticket: string) {
  if ((await read($, current)) === null && (await read($, takenIn))?.ticket !== ticket) await holdRepository($, ticket)
}

/** Lets go of the ticket in hand's repository as it is given back or finished. A stewarding of another ticket still under way was using it, so it keeps it. */
export async function releaseHold($: EngineInterface) {
  const s = await read($, steward)
  await update($, takenIn, held => (held !== null && s !== null && s.phase !== 'done' && s.ticket !== held.ticket ? { ...held, ticket: s.ticket } : null))
}

/**
 * /tick-it drop with no ticket in hand: lets go of the repository a stopped stewarding still holds, with that stewarding.
 * Undefined when nothing is held; a review running or waiting to start keeps its repository.
 */
export async function letGo($: EngineInterface): Promise<string | undefined> {
  const held = await read($, takenIn)
  if (held === null || (await read($, current)) !== null) return undefined
  const s = await read($, steward)
  const mine = s?.ticket === held.ticket ? s : null
  if (mine?.phase === 'done') return undefined
  if (mine?.phase === 'reviewing' || mine?.phase === 'fixing' || (await read($, reviewNext)) === held.ticket) return `${held.ticket} is being reviewed, so it keeps its repository. Stop the review first (the pane's stop button), then /tick-it drop.`
  await update($, takenIn, () => null)
  if (mine !== null) await update($, steward, () => null)
  await saveResume($)
  await showStatus($)
  return `Let go of ${held.ticket}: the folder the shell is in names the repository again.`
}

/** The per-file lines sent with a move to review; nothing when there are none, so the areas stay as they were. */
export async function changedFiles($: EngineInterface, status: TicketStatus) {
  const files = status === 'In review' ? await measureFiles($) : []
  return files.length > 0 ? { changedFiles: files } : {}
}

/** The refusal for the current ticket's UI change that lacks its pictures, or undefined. */
export async function uiRefusal($: EngineInterface, ticket: string): Promise<string | undefined> {
  const paths = await changedPaths($)
  const ran: { required?: string } = {}
  const refusal = await uiEvidenceRefusal($, ticket, paths, typeof paths === 'string' ? [] : await storyContent($, paths), ran)
  await keepPictures($, ticket, refusal === undefined ? ran.required : undefined)
  return refusal
}

/** The changed paths, or why git cannot list them: the UI gate refuses on a change it cannot see (measureFiles alone gives none then). */
async function changedPaths($: EngineInterface): Promise<string[] | string> {
  try {
    if ((await numstat($, true)) === null) return "git diff against the ticket's base failed"
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return (await measureFiles($)).map(f => f.path)
}

/** The changed lines of the ticket, read only when a story or .storybook/ file changed (the only files that can be test-only): any other change reads no patch. */
async function storyContent($: EngineInterface, paths: readonly string[]) {
  return paths.some(p => TESTABLE_UI_FILE.test(p)) ? changedContent($) : []
}

/** The current ticket's copies:check as the steward command needs it: the refusal when it fails, or the note when it could not run; neither when it passed or there is none. */
export async function copiesGate($: EngineInterface, ticket: string): Promise<{ refusal?: string; note?: string }> {
  const copies = await runCopiesCheck($)
  await keepCopies($, ticket, copies.kind === 'passed')
  if (copies.kind === 'failed') return { refusal: copiesRefusal(ticket, copies.output) }
  return copies.kind === 'unrun' ? { note: copiesNote(copies.why) } : {}
}

export async function finish($: EngineInterface, status: TicketStatus): Promise<string> {
  const t = await findCurrent($)
  if (t === undefined) return 'No ticket taken. Try /tick-it board or /tick-it take <id>.'
  let copiesUnrun: string | undefined
  // A UI change goes to review with its before/after pictures, or not at all: the reviewer would only send it back.
  if (status === 'In review') {
    // Without the ticket's checkout the change cannot be measured or reviewed, so the ticket is not moved (TCK-148).
    if ((await checkoutDir($)) === null) return `${t.id} is still yours and was not moved to In review: ${await noCheckoutText($)} Then move it to In review again.`
    const missing = await uiRefusal($, t.id)
    if (missing !== undefined) return missing
    // The repository's own stale-copy check (its package.json copies:check script) must pass: a failure refuses the move and changes nothing. A check that cannot run is only said, with the move.
    const copies = await copiesGate($, t.id)
    if (copies.refusal !== undefined) return copies.refusal
    copiesUnrun = copies.note
  }
  // Going to review, the ticket's changed lines go with it, for estimate against actual. They are kept too, so the report that follows says the same.
  let measured: Record<string, unknown> = {}
  if (status !== 'Ready') {
    const lines = await measureDiff($)
    await update($, diffLines, () => lines)
    measured = { ...changedLinesOf(lines), ...(await changedFiles($, status)) }
  }
  const why = await changeTicket($, t.id, status === 'Ready' ? { status, assignee: null } : { status, ...measured })
  if (why !== undefined) return `${t.id} is still yours: ${why}.`
  await update($, current, () => null)
  await update($, baseCommit, () => null)
  // A ticket given back is no longer in hand: the shell's folder names the repository again.
  if (status === 'Ready') await releaseHold($)
  await saveResume($)
  await showStatus($)
  if ((await read($, startedSession))?.ticket === t.id) {
    await report($, status === 'In review' ? 'reviewing' : 'stopped', status === 'In review' ? `Moved to In review.` : 'Put back in Ready.', true)
  }

  return status === 'In review' ? `${t.id} moved to In review.${copiesUnrun === undefined ? '' : `\n${copiesUnrun}`}` : `${t.id} put back in Ready.`
}

/**
 * Claude finishing the ticket itself (update_ticket to In review), as a
 * session Tick-it started does with no one there to type /tick-it done, is
 * /tick-it done: the mod moves it with its changed lines and pull request, and
 * its review agents start when the turn ends.
 */
export async function finishedByClaude($: EngineInterface, e: ToolCallInput, next: (e: ToolCallInput) => Promise<ToolCallResult>): Promise<ToolCallResult> {
  const input = e as { key?: unknown; repository?: unknown; status?: unknown }
  // The same key in another repository is another ticket (GitHub names are case-insensitive).
  if (!sameRepository(input.repository, await repositoryHere($))) return next(e)
  const t = await findCurrent($)
  if (input.status === 'In review' && typeof input.key === 'string' && t === undefined) return fixAfterStop($, input.key.toUpperCase(), e, next)
  if (input.status !== 'In review' || typeof input.key !== 'string' || t === undefined || input.key.toUpperCase() !== t.id) return next(e)
  // A merge-only session starts no review: its turn ends with done or stopped (TCK-97).
  const own = await read($, startedSession)
  if (own?.mergeOnly === true && own.ticket === t.id) return next(e)
  let unrun: string | undefined
  try {
    await recordPullRequest($, t.id)
    const moved = await finish($, 'In review')
    if ((await read($, current)) !== null) {
      // TCK-111: Claude's own move to In review is refused because the mod has done it.
      await log($, 'debug', 'tool-denied', { tool: e.tool, why: 'in-review-is-the-mods', ticket: t.id })
      return { deny: `tick-it: ${moved}` }
    }
    unrun = moved.split('\n').find(line => line.includes('could not run'))
  } catch (error) {
    // The turn's end looks again: Tick-it will have the ticket In review once Claude's own call runs.
    await report($, 'working', `Could not take ${t.id} to review yet: ${error instanceof Error ? error.message : String(error)}`.slice(0, 450), true)
    return next(e)
  }
  await update($, reviewNext, () => t.id)
  await saveResume($)
  if ((await read($, startedSession))?.ticket === t.id) await report($, 'reviewing', `Claude moved ${t.id} to In review; its review agents start when this turn ends.`, true)
  const ran = await next(e)
  if (!('result' in ran) || ran.isError === true) return ran
  const skills = (await findSkills($)).length
  return {
    ...ran,
    context: [...(ran.context ?? []), ...(unrun === undefined ? [] : [`tick-it: ${unrun}`]), skills === 0 ? `tick-it: ${t.id} is In review. There are no review skills in ${SKILLS_DIR}, so when this turn ends it goes to Done without review.` : `tick-it: ${t.id} is In review. When this turn ends tick-it runs its review agents; their blocking findings come back to you to fix.`],
  }
}

/**
 * Claude moving a ticket to In review again after the mod stopped stewarding it
 * itself (the round limit or the review budget): the fix it pushed is reviewed
 * once, when the turn ends, and the outcome is reported. A stop the person
 * pressed (no stoppedBy) is left alone, as is a stop after that one review (afterStop: a person is asked), as is any ticket not being stewarded.
 */
async function fixAfterStop($: EngineInterface, key: string, e: ToolCallInput, next: (e: ToolCallInput) => Promise<ToolCallResult>): Promise<ToolCallResult> {
  const s = await read($, steward)
  // A round waiting for the checkout starts by itself at the turn's end, with all its rounds.
  if (s === null || s.phase !== 'stopped' || s.stoppedBy !== 'mod' || s.afterStop === true || s.noCheckout === true || s.ticket !== key) return next(e)
  // The same key in another repository is another ticket.
  const given = (e as { repository?: unknown }).repository
  if (typeof given === 'string' && !sameRepository(given, await repositoryHere($))) return next(e)
  const ran = await next(e)
  if (!('result' in ran) || ran.isError === true) return ran
  // The state may have changed while Tick-it answered (the stop button, r): only the stop the mod made is carried on.
  const now = await read($, steward)
  if (now === null || now.phase !== 'stopped' || now.stoppedBy !== 'mod' || now.ticket !== key) return ran
  // The ticket is already In review with its changed lines and UI evidence from the first move: only its pull request is recorded again, as the fix may have opened one.
  await recordPullRequest($, key).catch(() => undefined)
  await setSteward($, { ticket: key, round: now.round, phase: 'fixing', maxRounds: Math.max(now.maxRounds, now.round + 1), ticking: false, ...(now.bugWait === true ? {} : { afterStop: true }), note: `Reviewing the fix made after stewarding stopped: round ${now.round + 1} starts when this turn ends.` })
  if (now.bugWait === true) return { ...ran, context: [...(ran.context ?? []), `tick-it: stewarding of ${key} waited on a bug. Round ${now.round + 1} starts when this turn ends.`] }
  // Past a send-back's bound no reviewer starts (startRound), and the turn's end stops again and asks a person.
  if (now.round > ((await boundLimit($, key)) ?? Infinity)) return { ...ran, context: [...(ran.context ?? []), `tick-it: stewarding of ${key} had stopped, and the review rounds its send-back allows are used: its fix is not reviewed, and a person is asked when this turn ends.`] }
  return { ...ran, context: [...(ran.context ?? []), `tick-it: stewarding of ${key} had stopped. Its fix is reviewed once when this turn ends (round ${now.round + 1}); if that still has blocking findings it stops again and a person is asked.`] }
}

/** Whether Tick-it said the head is one no review has seen: read once, the mod then starts the round itself. */
export async function takeUnseenHead($: EngineInterface): Promise<boolean> {
  const asked = await read($, unseenHead)
  if (asked) await update($, unseenHead, () => false)
  return asked
}
