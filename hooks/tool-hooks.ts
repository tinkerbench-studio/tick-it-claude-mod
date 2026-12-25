import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { TicketSize } from '../types'
import { SIZES, REQUEST_REVIEW_TOOL, ASK_TOOL, STOP_CODES } from './state'
import { areaNudge, touchedAreas } from './security-areas'
import { ruleFor } from './rules'
import { log } from './log'
import { repositoryHere, originHere, checkoutBelow, freshBriefOf, sameRepository, runThere, resultText, callTickit } from './tickit'
import { findCurrent, save, showStatus } from './board'
import { setSteward } from './reviews'
import { heardSessionStopped, refreshDiff, take, finishedByClaude, report, noteQuestion, noteFailedQuestion, takeSession, noteTakeSession } from './work'
import { isTickitTool, onAnyServer } from './tickit-tools'

/** Whether ask_question's result says the person filled its form, so the answer came back in the call (`form: 'answered'`). */
const answeredInCall = (result: unknown): boolean => {
  try {
    return (JSON.parse(resultText(result)) as { form?: unknown } | null)?.form === 'answered'
  } catch {
    return false
  }
}

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)

/** What Claude left running or scheduled at its last stop, and the pull request it subscribed to: the band reads both (ui.tsx). */
const wakes = atom({ plugin: 'tick-it', key: 'wakes' } as const, null as string | null)
const watchedPullRequest = atom({ plugin: 'tick-it', key: 'watchedPullRequest' } as const, null as number | null)

/** The security areas Claude has been pointed at for the ticket being worked on: each is named once. */
const nudged = atom({ plugin: 'tick-it', key: 'securityNudged' } as const, { ticket: '', areas: [] } as { ticket: string; areas: string[] })

/** The nudge for an edit that lands in a security area not yet named for this ticket, or undefined. */
async function nudgeFor($: EngineInterface, ticket: string, file: string, text: string): Promise<string | undefined> {
  // The areas read a path within the repository: a folder above it named "auth" says nothing about the file.
  const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'])
  const root = top.exitCode === 0 ? top.stdout.trim() : ''
  const path = root !== '' && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  const held = await read($, nudged)
  const told = held.ticket === ticket ? held.areas : []
  const fresh = touchedAreas([{ path, lines: text }])
    .map(t => t.area)
    .filter(area => !told.includes(area))
  if (fresh.length === 0) return undefined
  await update($, nudged, () => ({ ticket, areas: [...told, ...fresh] }))
  return areaNudge(fresh)
}

/** A tool that writes ran in the turn now running. */
const wrote = atom({ plugin: 'tick-it', key: 'wrote' } as const, false)

/** What the turn running has done since the last heartbeat (TCK-136): read and sent by work.ts. */
const askingCalls = atom({ plugin: 'tick-it', key: 'askingCalls' } as const, 0)
const heartbeat = atom({ plugin: 'tick-it', key: 'heartbeat' } as const, { toolCalls: 0, filesWritten: 0, commands: 0, sentAt: 0, refused: false })

/** Whether Tick-it has the ticket In progress; false when it cannot say. */
async function inProgress($: EngineInterface, repository: string, key: string) {
  const got = await callTickit($, 'get_ticket', { repository, key, include: [] }).catch(() => undefined)
  return got?.ok === true && (got.value.ticket as { status?: unknown } | undefined)?.status === 'In progress'
}

export const registerTools: Register = on => {
  // Edit tracking: an edit is never refused or delayed for the ticket's size (TCK-133). The size is an estimate.
  on('tool.call', async ($, e, next) => {
    // A tool that writes: the plugin-prompt loop breaker counts only turns that wrote nothing (TCK-98).
    const writes = e.tool === 'Edit' || e.tool === 'Write' || (e.tool as string) === 'MultiEdit' || (e.tool as string) === 'NotebookEdit'
    if (writes) await update($, wrote, () => true)
    // Counts for the heartbeat (TCK-136): every tool call, each write, each shell command. Counting never refuses or delays a call.
    await update($, heartbeat, v => ({ ...v, toolCalls: v.toolCalls + 1, filesWritten: v.filesWritten + (writes ? 1 : 0), commands: v.commands + (e.tool === 'Bash' ? 1 : 0) })).catch(() => undefined)
    if (e.tool !== 'Edit' && e.tool !== 'Write' && (e.tool as string) !== 'MultiEdit') return next(e)
    const t = await findCurrent($)
    if (t === undefined) return next(e)

    const input = e as unknown as { old_string: string; new_string: string; content: string; edits?: { old_string: string; new_string: string }[] }
    const edits = e.tool === 'MultiEdit' ? (input.edits ?? []) : [{ old_string: input.old_string, new_string: input.new_string }]
    const ran = await next(e)
    await refreshDiff($)
    // The first edit of the ticket that lands in a security area names the skill to follow there: once per area, so the reviewer finds less.
    const nudge = await nudgeFor($, t.id, e.file_path, e.tool === 'Write' ? e.content : edits.map(x => `${x.old_string}\n${x.new_string}`).join('\n')).catch(() => undefined)

    return nudge === undefined || !('result' in ran) || ran.isError === true ? ran : { ...ran, context: [...(ran.context ?? []), nudge] }
  }).catch(($, e, next) => next(e))

  // The rule a repository's map (.tick-it/rules.json) gives for an edited path, once per path per session (TCK-101). With no map it does nothing.
  on('tool.call', { tool: /^(Edit|Write)$/ }, async ($, e, next) => {
    const ran = await next(e)
    if (!('result' in ran) || ran.isError === true) return ran
    const file = (e as unknown as { file_path?: unknown }).file_path
    if (typeof file !== 'string') return ran
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'])
    const root = top.exitCode === 0 ? top.stdout.trim() : ''
    const rule = await ruleFor($, root !== '' && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file)
    return rule === undefined ? ran : { ...ran, context: [...(ran.context ?? []), rule] }
  }).catch(($, e, next) => next(e))

  // Claude asking for an approval on the ticket taken: once Tick-it has the request the session is waiting, and says so. Claude's record_approval is not touched here: Tick-it answers it (a refusal for want of approvals:answer) and Claude sees that as it is.
  on('tool.call', { tool: onAnyServer(REQUEST_REVIEW_TOOL) }, async ($, e, next) => {
    if (!(await isTickitTool($, e.tool))) return next(e)
    const input = e as { key?: unknown; repository?: unknown }
    const ran = await next(e)
    if (!('result' in ran) || ran.isError === true) return ran
    const taken = await read($, current)
    if (typeof input.key !== 'string' || taken === null || input.key.toUpperCase() !== taken || !sameRepository(input.repository, await repositoryHere($)) || (await read($, startedSession))?.ticket !== taken) return ran
    await report($, 'waiting', `Asked for approval on ${taken}; waiting for the answer.`, true)
    return ran
  })

  // What wakes a stopped session with no person: the band says to wait for it, not to type.
  on('classic.Stop', async ($, e, next) => {
    const task = e.background_tasks?.[0]
    const cron = e.session_crons?.length ? 'a scheduled wake-up' : undefined
    await update($, wakes, () => task?.description || task?.type || cron || null)
    return next(e)
  })

  on('tool.call', { tool: onAnyServer('subscribe_pr_activity', 'unsubscribe_pr_activity') }, async ($, e, next) => {
    const ran = await next(e)
    const { pullNumber } = e as { pullNumber?: unknown }
    if (!('result' in ran) || ran.isError === true || typeof pullNumber !== 'number') return ran
    // A subscribe that says another agent already watches the pull request succeeds, but its events never come here.
    const subscribed = e.tool.endsWith('__subscribe_pr_activity') && !/already watching/i.test(resultText(ran.result))
    await update($, watchedPullRequest, held => (subscribed ? pullNumber : held === pullNumber ? null : held))
    return ran
  })

  // Claude asking a person a question: once Tick-it has it with no answer yet, the turn's end reports the session done (turn.ts), as the session may not report for itself. A call that ends as an error may have stored it all the same (a form nobody filled in time).
  on('tool.call', { tool: onAnyServer(ASK_TOOL) }, async ($, e, next) => {
    if (!(await isTickitTool($, e.tool))) return next(e)
    await update($, askingCalls, n => n + 1)
    const ran = await Promise.resolve(next(e)).finally(() => update($, askingCalls, n => n - 1))
    if (!('result' in ran)) return ran
    if (ran.isError !== true) await noteQuestion($, (e as { session?: unknown }).session, answeredInCall(ran.result))
    else await noteFailedQuestion($, e as { repository?: unknown; key?: unknown; session?: unknown; text?: unknown }, resultText(ran.result))
    return ran
  })

  // Tick-it's answer to a criterion tick or note may say its session is stopped (sessionStopped): Claude is told, so it does not say the ticket will merge.
  on('tool.call', { tool: onAnyServer('set_criterion_checked', 'add_criterion_note') }, async ($, e, next) => {
    if (!(await isTickitTool($, e.tool))) return next(e)
    const ran = await next(e)
    if (!('result' in ran) || ran.isError === true) return ran
    // A tick Tick-it took shows in the ticket pane without waiting for the ticket to be read again.
    const { criterion, checked } = e as { criterion?: unknown; checked?: unknown }
    if (typeof criterion === 'string' && typeof checked === 'boolean') {
      await update($, tickets, list => list.map(one => (one.acceptanceItems?.some(i => i.id === criterion) === true ? { ...one, acceptanceItems: one.acceptanceItems.map(i => (i.id === criterion ? { ...i, checked } : i)) } : one)))
    }
    try {
      await heardSessionStopped($, JSON.parse(resultText(ran.result)))
    } catch {
      // An answer that is not JSON says nothing of the session.
    }
    return ran
  })

  // Claude's own set_needs_human decide-finding during a fix round (the recommendation to accept a repeated finding, TCK-119) is the stop: Tick-it has the need, the steward stops and asks no further round.
  on('tool.call', { tool: onAnyServer('set_needs_human') }, async ($, e, next) => {
    if (!(await isTickitTool($, e.tool))) return next(e)
    const input = e as { key?: unknown; repository?: unknown; kind?: unknown; note?: unknown }
    const ran = await next(e)
    if (!('result' in ran) || ran.isError === true || typeof input.note !== 'string' || input.kind !== 'decide-finding' || typeof input.key !== 'string' || !sameRepository(input.repository, await repositoryHere($))) return ran
    const s = await read($, steward)
    if (s === null || s.phase !== 'fixing' || s.ticket !== input.key.toUpperCase()) return ran
    await log($, 'debug', 'round-settled', { ticket: s.ticket, round: s.round, outcome: 'stopped-recommend-accepted' })
    const rev = await runThere($, ['git', 'rev-parse', 'HEAD']).catch(() => undefined)
    const head = rev !== undefined && rev.exitCode === 0 ? rev.stdout.trim() : ''
    await setSteward($, { ...s, phase: 'stopped', stoppedBy: 'mod', note: `Claude recommends accepting a finding after round ${s.round}; no further round until a person decides.` }, { code: STOP_CODES.decideFinding, round: s.round, ...(head === '' ? {} : { head }), need: { kind: 'decide-finding', note: input.note } })
    return ran
  })

  // Claude moving a ticket itself with update_ticket: taking it (In progress,
  // assignee me), as when asked in plain words, is /tick-it take; finishing it
  // (In review) is /tick-it done. One hook for both, matched by the tool alone.
  on('tool.call', { tool: onAnyServer('update_ticket') }, async ($, e, next) => {
    if (!(await isTickitTool($, e.tool))) return next(e)
    const input = e as { key?: unknown; repository?: unknown; status?: unknown; assignee?: unknown }
    if (input.status === 'In review') return finishedByClaude($, e, next)
    // A take (TCK-182): assignee me on a ticket that is or becomes In progress. It goes on naming this session's Tick-it session.
    const { key, repository } = input
    const takes =
      input.assignee === 'me' && typeof key === 'string' && typeof repository === 'string' && (input.status === 'In progress' || (input.status === undefined && (await inProgress($, repository, key))))
    const send = async () => {
      if (!takes) return next(e)
      const ran = await next({ ...e, session: await takeSession($, repository, key) } as typeof e)
      if (!('result' in ran) || ran.isError === true) return ran
      try {
        const { session } = JSON.parse(resultText(ran.result)) as { session?: unknown }
        if (typeof session === 'string') await noteTakeSession($, repository, key, session)
      } catch {
        // An answer that is not JSON names no session.
      }
      return ran
    }
    const resized = (e as { size?: unknown }).size
    if (typeof input.key === 'string' && typeof resized === 'string' && (SIZES as string[]).includes(resized) && sameRepository(input.repository, await repositoryHere($)) && (await read($, current)) === input.key.toUpperCase()) {
      const ran = await send()
      if (!('result' in ran) || ran.isError === true) return ran
      await save(
        $,
        (await read($, tickets)).map(one => (one.id === input.key?.toString().toUpperCase() ? { ...one, size: resized as TicketSize } : one)),
      )
      await showStatus($)
      return ran
    }
    if (input.status !== 'In progress' || input.assignee !== 'me') return send()
    // With no ticket in hand, the shell's own repository may be taken from too: a stopped stewarding's hold does not stand in the way (as for /tick-it take).
    // So may a repository checked out directly below a shell folder that is in no repository.
    const inHand = await read($, current)
    const ours =
      sameRepository(input.repository, await repositoryHere($)) ||
      (inHand === null && (sameRepository(input.repository, await originHere($)) || (typeof input.repository === 'string' && (await checkoutBelow($, input.repository)) !== undefined)))
    if (typeof input.key !== 'string' || !ours || inHand === input.key.toUpperCase()) return send()
    const t = await take($, input.key, String(input.repository))
    const ran = await send()
    if (typeof t === 'string' || !('result' in ran) || ran.isError === true) return ran
    await showStatus($)
    return { ...ran, context: [...(ran.context ?? []), `tick-it: ${t.id} is yours.`, await freshBriefOf($, t)] }
  })
}
