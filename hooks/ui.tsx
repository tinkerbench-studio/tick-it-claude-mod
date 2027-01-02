import type { MilestoneView, TicketStatus } from '../types'
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { PANE, TICKET_PANE, groupsOf, COLOR } from './state'
import { checkoutLine, linkTickets, boardStops, heldUntil, nextToTake, pickMilestone, nextMilestone, milestoneLine, milestoneOf, findCurrent, readTicket, itemCounts, waitedFor, pullRequestLine, startSession, fixCi, rerunFailed, openPullRequest } from './board'
import { progressOf } from './progress'
import type { Progress } from './progress'
import { take, submitPrompt } from './work'
import { backstopLine } from './backstops'
import { madeHere, repositoryHere, checkoutOf } from './tickit'
import { hereRuns, reviewAgain, stopStewarding, summarise, reviewLine, findingRows, keptSpendPart, keptAfterMergeLine } from './reviews'

// Declared in this file: the engine reads an atom only where it is written (a module cannot use one imported from state.ts).
const tickets = atom({ plugin: 'tick-it', key: 'tickets' } as const, [])
const listedIn = atom({ plugin: 'tick-it', key: 'listedIn' } as const, null as string | null)
const current = atom({ plugin: 'tick-it', key: 'current' } as const, null)
const boardError = atom({ plugin: 'tick-it', key: 'boardError' } as const, null)
const diffLines = atom({ plugin: 'tick-it', key: 'diffLines' } as const, null)
/** The roadmap, in order, as list_milestones answers it; empty when the repository has none or Tick-it could not be asked. */
const milestones = atom({ plugin: 'tick-it', key: 'milestones' } as const, [] as MilestoneView[])
/** The milestone the board shows, by title; the first one when it is null or no longer on the roadmap. */
const shownMilestone = atom({ plugin: 'tick-it', key: 'shownMilestone' } as const, null as string | null)
const pullRequest = atom({ plugin: 'tick-it', key: 'pullRequest' } as const, null)
const steward = atom({ plugin: 'tick-it', key: 'steward' } as const, null)
/** Whether the stewarding pane lists the round's optional findings; they stay behind a key until asked for. */
const showOptional = atom({ plugin: 'tick-it', key: 'showOptional' } as const, false)
/** The link to the session last started from the ticket pane. */
const sessionLink = atom({ plugin: 'tick-it', key: 'sessionLink' } as const, null as { ticket: string; href: string } | null)
const startedSession = atom({ plugin: 'tick-it', key: 'started' } as const, null)
const takenIn = atom({ plugin: 'tick-it', key: 'takenIn' } as const, null as { ticket: string; repository: string; local?: string } | null)
const reviewNext = atom({ plugin: 'tick-it', key: 'reviewNext' } as const, null)
const reviews = atom({ plugin: 'tick-it', key: 'reviews' } as const, [])
const approvalsTaken = atom({ plugin: 'tick-it', key: 'approvalsTaken' } as const, [] as string[])
/** The ticket the ticket pane shows, by key; the taken ticket when it is null or no longer on the board. */
const viewed = atom({ plugin: 'tick-it', key: 'viewed' } as const, null as string | null)

const viewTicket = async ($: EngineInterface, id: string) => {
  // A slim row has no description, acceptance or links, and a ticket read whole may have changed since: it is read again when opened. If Tick-it cannot say, the cached ticket is shown as it is.
  await readTicket($, id).catch(() => undefined)
  await update($, viewed, () => id)
  await $.ui.open({ id: TICKET_PANE, title: id })
}

const wakes = atom({ plugin: 'tick-it', key: 'wakes' } as const, null as string | null)
const watchedPullRequest = atom({ plugin: 'tick-it', key: 'watchedPullRequest' } as const, null as number | null)

/** The failing output's colour, on both surfaces' tinted ground (the ModTicket and DeskTicket boards). */
const FAILING_TEXT = '#F4A08F'

const STATUS_COLOR: Partial<Record<TicketStatus, string>> = { 'In progress': COLOR.accent, 'In review': COLOR.warn, 'Ready to merge': COLOR.ok }

/** Where the session's ticket stands, from what the mod holds: no call to Tick-it or GitHub. */
async function progressNow($: EngineInterface, turnRuns: boolean): Promise<Progress | undefined> {
  const taken = await findCurrent($)
  const s = await read($, steward)
  const next = await read($, reviewNext)
  if (taken === undefined && s === null && next === null) return undefined
  const about = taken?.id ?? next ?? s?.ticket
  const known = (await read($, tickets)).find(t => t.id === about)
  const open = known?.approvals?.find(a => a.state === 'open')
  const waited = open === undefined ? '' : waitedFor(open.askedAt, await $.clock.now())
  const spend = s === null ? undefined : await keptSpendPart($, s.ticket)
  // Claude waiting for an agent it started is still at work, not waiting for the person.
  const isWorking = turnRuns || (taken !== undefined && (await $.agent.list().catch(() => [])).some(a => a.status === 'running'))
  // The stewarded ticket's runs from its own repository, wherever the shell is now: another's may hold the same key.
  const held = await read($, takenIn)
  const of = s === null ? undefined : held?.ticket === s.ticket ? held.repository : await repositoryHere($)
  const pr = await read($, pullRequest)
  const running = await read($, wakes)
  const watched = await read($, watchedPullRequest)
  return progressOf({
    taken,
    stewarded: known,
    steward: s,
    reviewNext: next,
    started: await read($, startedSession),
    runs: s === null ? [] : (await read($, reviews)).filter(r => r.ticket === s.ticket && madeHere(r, of)),
    pullRequest: pr !== null && pr.ticket === about ? pr : null,
    lines: await read($, diffLines),
    ...(spend === undefined ? {} : { spend: spend.text }),
    isWorking,
    ...(running === null ? {} : { wakes: running }),
    ...(watched === null ? {} : { watched }),
    ...(waited === '' ? {} : { approvalAsked: waited }),
  })
}

export const registerUi: Register = on => {
  // The notice of how a round ended (TCK-164, notice.ts), in full: left to itself the engine draws a named row's first line only, cut to the width.
  on('ui.render', { plugin: 'tick-it', component: 'round' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text dimColor wrap="wrap">{e.props.text}</Text>
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const p = await progressNow($, e.props.isWorking)
    if (p === undefined) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    // One row however narrow: only the detail gives way, and the button keeps its place on the right.
    return (
      <Box flexDirection="row" gap={1}>
        <Box flexDirection="row" gap={1} flexGrow={1} flexShrink={1} minWidth={0}>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            <Text color={COLOR[p.tone]}>{p.mark}</Text>
            <Button key="ticket" plain onPress={() => void viewTicket($, p.ticket)}>
              <Text bold>{p.ticket}</Text>
            </Button>
            <Text bold color={COLOR[p.tone]}>{p.step}</Text>
          </Box>
          <Box flexShrink={1} minWidth={0}>
            <Text color={COLOR.dim} wrap="truncate-end">{p.detail}</Text>
          </Box>
          {p.keep !== undefined && (
            <Box flexShrink={0}>
              <Text color={COLOR.dim}>{`· ${p.keep}`}</Text>
            </Box>
          )}
        </Box>
        <Box flexShrink={0}>
          {p.button === 'board' && <Button key="board" label="Board" onPress={() => void $.ui.open({ id: PANE, title: 'Tick-it' })} />}
          {p.button === 'continue' && <Button key="continue" label="Continue" onPress={async () => void (await submitPrompt($, `Carry on with ${p.ticket}.`, { kind: 'band-continue', person: true }))} />}
          {p.button === 'ticket' && <Button key="open-ticket" label="Open ticket" onPress={() => void viewTicket($, p.ticket)} />}
          {p.button === 'review' && <Button key="review-again" label="Review again" onPress={async () => void $.ui.toast(await reviewAgain($))} />}
        </Box>
      </Box>
    )
  })

  // A ticket written in a reply becomes a link that opens its pane. A summary row, or a reply that names none, is drawn as it was.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const list = await read($, tickets)
    const { text, hrefs } = linkTickets(e.props.text, list)
    if (hrefs.length === 0) return next(e)
    const { Box, Text, Markdown } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1}>
        {e.props.isFirstOfReply && <Text>●</Text>}
        <Box flexGrow={1} flexDirection="column">
          <Markdown
            key="tickets"
            text={text}
            pressableLinks={hrefs}
            onLinkPress={link => {
              const t = list.find(one => one.url === link.href)
              if (t !== undefined) void viewTicket($, t.id)
            }}
          />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, tickets)
    const taken = await read($, current)
    const problem = await read($, boardError)
    const s = await read($, steward)
    const stewarded = s === null ? [] : (await hereRuns($)).filter(r => r.ticket === s.ticket)
    const optionalShown = await read($, showOptional)
    const pr = await read($, pullRequest)
    const spend = s === null ? undefined : await keptSpendPart($, s.ticket)
    const afterMerge = s === null ? undefined : await keptAfterMergeLine($, s.ticket)
    const backstop = await backstopLine($)
    const rows = s === null ? [] : findingRows(stewarded, s.round, optionalShown)
    const planned = await read($, milestones)
    const roadmap = boardStops(planned, list)
    const milestone = pickMilestone(roadmap, await read($, shownMilestone))
    const epics = milestone === undefined ? undefined : new Set(milestone.epics.map(epic => epic.id))
    const shown = epics === undefined ? list : list.filter(t => (t.epicId !== undefined || !planned.some(m => m.title === milestone?.title)) && epics.has(t.epicId))
    const optionalCount = s === null ? 0 : stewarded.filter(r => r.round === s.round).reduce((n, r) => n + (r.optional ?? 0), 0)

    return (
      <Box flexDirection="column" gap={1}>
        {milestone !== undefined && (
          <Box key="milestone" flexDirection="row" gap={1} flexWrap="wrap">
            <Text color={COLOR.accent}>◇</Text>
            <Text bold>{milestoneLine(milestone)}</Text>
            {roadmap.length > 1 && <Button key="milestone-next" label="m next milestone" onPress={async () => void (await update($, shownMilestone, () => nextMilestone(roadmap, milestone.title)))} />}
          </Box>
        )}
        {problem !== null && <Text color={COLOR.warn}>{`Could not read the board: ${problem}.`}</Text>}
        <Text color={COLOR.dim}>Press a ticket to take it.</Text>
        {nextToTake(list) !== undefined && <Text key="next-to-take" color={COLOR.dim} wrap="truncate-end">{`Next to take: ${nextToTake(list)?.id}`}</Text>}
        {s !== null && (
          <Box key="steward" flexDirection="column">
            <Text bold>
              Stewarding {s.ticket}{' '}
              <Text color={COLOR.dim}>
                {`round ${s.round}/${s.maxRounds}`}
                {spend !== undefined && <Text color={COLOR[spend.tone]}>{` · ${spend.text}`}</Text>}
                {` · ${s.phase}`}
              </Text>
            </Text>
            {afterMerge !== undefined && <Text key="after-merge" color={COLOR.dim}>{afterMerge}</Text>}
            {backstop !== undefined && <Text key="backstop" color={COLOR.dim}>{backstop}</Text>}
            {stewarded.map(r => (
              <Text key={`review-${r.agentId}`} color={r.status === 'running' ? COLOR.dim : undefined}>
                {reviewLine(r).trim()}
              </Text>
            ))}
            <Text color={COLOR.dim}>{`Review agents: ${summarise(stewarded)}`}</Text>
            {rows.map((f, i) => (
              <Text key={`finding-${i}`} color={f.severity === 'blocking' && f.note !== true ? COLOR.warn : COLOR.dim}>
                {f.text}
              </Text>
            ))}
            {s.note !== undefined && <Text color={COLOR.dim}>{s.note}</Text>}
            {s.recommendation !== undefined && <Text key="recommendation">{s.recommendation}</Text>}
            {s.tickitStopped !== undefined && <Text color={COLOR.warn}>{s.tickitStopped}</Text>}
            {s.waitingOn !== undefined && <Text color={COLOR.dim}>{`Tick-it: waiting on ${s.waitingOn}.`}</Text>}
            {s.carriedOver !== undefined && <Text color={COLOR.dim}>{s.carriedOver}</Text>}
            <Box key="steward-actions" flexDirection="row" gap={1}>
              <Button key="review-again" label="r review again now" onPress={async () => void $.ui.toast(await reviewAgain($))} />
              <Button key="optional-findings" label={`o ${optionalShown ? 'hide' : 'show'} optional (${optionalCount})`} onPress={async () => void (await update($, showOptional, v => !v))} />
              <Button key="stop-stewarding" label="s stop stewarding" onPress={async () => void $.ui.toast(await stopStewarding($))} />
            </Box>
          </Box>
        )}
        {taken !== null && pr !== null && (
          <Box key="pr-actions" flexDirection="row" gap={1}>
            {pr.ci === 'failure' && <Button key="fix-ci" label="f Fix with Claude" onPress={async () => void $.ui.toast(await fixCi($))} />}
            <Button key="rerun-ci" label="r Re-run failed" onPress={async () => void $.ui.toast(await rerunFailed($))} />
            <Button key="open-pr" label="g Open PR on GitHub" onPress={async () => void $.ui.toast(await openPullRequest($))} />
          </Box>
        )}
        <Box key="table" flexDirection="column">
          <Box key="table-head" flexDirection="row" gap={1}>
            <Box width={11}>
              <Text color={COLOR.dim}>KEY</Text>
            </Box>
            <Box flexGrow={1}>
              <Text color={COLOR.dim}>TICKET</Text>
            </Box>
            <Box width={4}>
              <Text color={COLOR.dim}>SIZE</Text>
            </Box>
            <Box width={14}>
              <Text color={COLOR.dim}>STATUS</Text>
            </Box>
          </Box>
          {shown.length === 0 && <Text color={COLOR.dim}>none</Text>}
          {groupsOf(shown).flatMap(status =>
            shown
              .filter(t => t.status === status)
              .map(t => (
                <Box key={`row-${t.id}`} flexDirection="row" gap={1}>
                  <Box width={11}>
                    <Button key={`open-${t.id}`} plain onPress={() => void viewTicket($, t.id)}>
                      <Text bold color={t.id === taken ? COLOR.accent : undefined}>{`${t.id === taken ? '◆ ' : '  '}${t.id}`}</Text>
                    </Button>
                  </Box>
                  <Box flexGrow={1} flexDirection="column">
                    <Button
                      key={t.id}
                      plain
                      onPress={async () => {
                        const took = await take($, t.id, (await read($, listedIn)) ?? undefined)
                        const checkout = typeof took === 'string' ? null : await checkoutOf($)
                        $.ui.toast(typeof took === 'string' ? `tick-it: ${took}` : `tick-it: took ${took.id}. ${checkout !== null && 'why' in checkout ? `${checkoutLine(checkout)} ` : ''}Its brief is with Claude.`)
                      }}
                    >
                      {t.title}
                    </Button>
                    <Text color={COLOR.dim} wrap="truncate-end">{t.epic}</Text>
                    {heldUntil(t) !== undefined && <Text key={`held-${t.id}`} color={COLOR.warn} wrap="truncate-end">{`Waiting until ${heldUntil(t)}`}</Text>}
                  </Box>
                  <Box width={4}>
                    <Text>{t.size}</Text>
                  </Box>
                  <Box width={14}>
                    <Text color={STATUS_COLOR[t.status] ?? COLOR.dim}>{t.status}</Text>
                  </Box>
                </Box>
              )),
          )}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: TICKET_PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Markdown } = $.ui.resolve(e)
    const board = await read($, tickets)
    const taken = await read($, current)
    const id = (await read($, viewed)) ?? taken
    const t = board.find(one => one.id === id)
    if (t === undefined) return <Text color={COLOR.dim}>No ticket is shown.</Text>
    // The pull request and the diff read are those of the session's ticket: the one taken, or the one it stewards. The actions act on the taken one only.
    const mine = t.id === taken
    const s = await read($, steward)
    const ours = mine || s?.ticket === t.id
    const found = ours ? await read($, pullRequest) : null
    const pr = found?.ticket === t.id ? found : null
    const lines = ours ? await read($, diffLines) : null
    // The boards draw the terminal in characters and the app in its own controls.
    const inTerminal = e.surface === 'terminal'
    const failing = pr?.ci === 'failure' ? (pr.failedChecks ?? []) : []
    const milestone = milestoneOf(await read($, milestones), t)
    const link = await read($, sessionLink)
    // Another ticket: pressing it shows that ticket here; one off the board links to its page, built from this ticket's.
    const ref = (key: string) => {
      const other = board.find(one => one.id === key)
      if (other !== undefined) {
        return (
          <Box key={`ref-${key}`} flexDirection="row" gap={1}>
            <Button key={`ref-${key}-open`} plain onPress={() => void viewTicket($, key)}>
              <Text bold color={COLOR.accent}>{key}</Text>
            </Button>
            <Text wrap="truncate-end">{other.title}</Text>
            <Text color={STATUS_COLOR[other.status] ?? COLOR.dim}>{other.status}</Text>
          </Box>
        )
      }
      const href = t.url?.replace(t.id, key)
      return (
        <Text key={`ref-${key}`}>{href === undefined ? key : <Link key={`ref-${key}-link`} href={href} label={key} />}</Text>
      )
    }
    const section = (name: string, rows: unknown) => (
      <Box key={`section-${name}`} flexDirection="column">
        {inTerminal ? (
          <Text color={COLOR.dim}>{name}</Text>
        ) : (
          <Text color={COLOR.dim} size="footnote" weight="semibold">
            {name}
          </Text>
        )}
        {rows as never}
      </Box>
    )
    const card = inTerminal ? {} : { borderStyle: 'round', borderColor: '#3A3934', paddingX: 1 }
    // The terminal writes each action's key before its words; the app leaves it to the hotkey.
    const actionLabel = (hotkey: string, words: string) => (inTerminal ? `${hotkey}: ${words}` : words)
    const waitingOn = t.blockedBy ?? []
    const blocks = t.blocks ?? []
    const labels = t.labels ?? []
    // The open request, and the latest answered one (open first). Read only: answering is on the Tick-it ticket page. A reply without approvals (an older Tick-it) draws nothing.
    const open = (t.approvals ?? []).find(a => a.state === 'open')
    // An answer the session has taken (the hand-off of TCK-44) is no longer shown: Claude has it.
    const handed = await read($, approvalsTaken)
    const answered = (t.approvals ?? []).find(a => a.state !== 'open' && !handed.includes(`ar_${a.id}`))
    const request = (a: typeof open) => (a === undefined || t.url === undefined ? undefined : `${t.url}#ar_${a.id}`)

    return (
      <Box flexDirection="column" gap={1}>
        <Box key="head" flexDirection="column">
          {inTerminal ? (
            <Text bold>
              {t.id} {t.title}
            </Text>
          ) : (
            <Text size="heading" weight="semibold">
              {t.id} {t.title}
            </Text>
          )}
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            <Text color={STATUS_COLOR[t.status] ?? COLOR.dim}>{t.status}</Text>
            <Text color={COLOR.dim}>{[t.size, t.epic, ...(milestone === undefined ? [] : [milestone])].join(' · ')}</Text>
          </Box>
          {heldUntil(t) !== undefined && <Text key="held" color={COLOR.warn} wrap="truncate-end">{`Waiting until ${heldUntil(t)}`}</Text>}
          {pr !== null && (
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              <Text color={pr.ci === 'failure' ? COLOR.over : pr.ci === 'success' ? COLOR.ok : COLOR.dim}>{`${pullRequestLine(pr)}${pr.queued ? ' · in merge queue' : ''}${pr.conflicting ? ' · conflicting' : ''}`}</Text>
              <Text color={COLOR.dim}>{lines === null ? `est. ${t.size}` : `${lines} lines · est. ${t.size}`}</Text>
            </Box>
          )}
          <Box flexDirection="row" gap={2}>
            {t.url !== undefined && <Link key="ticket-link" href={t.url} label="Open in Tick-it" />}
          </Box>
          {!mine && !(s?.ticket === t.id && s.phase !== 'stopped') && !['Done', 'Superseded', 'Dropped'].includes(t.status) && (
            <Box flexDirection="row" gap={2}>
              <Button key="start-session" hotkey="t" label={inTerminal ? 't Start a session on this ticket' : 'Start a session on this ticket'} onPress={async () => void $.ui.toast(await startSession($, t.id))} />
              {link?.ticket === t.id && <Link key="session-link" href={link.href} label="Open the new session" />}
            </Box>
          )}
        </Box>
        {failing.length > 0 &&
          section(
            'FAILING CHECKS',
            <Box key="failing-checks" flexDirection="column" gap={inTerminal ? 0 : 1}>
              {failing.map((check, i) => (
                <Box key={`check-${i}`} flexDirection="column">
                  <Text bold color={inTerminal ? COLOR.over : FAILING_TEXT} wrap="wrap">
                    {check.name}
                  </Text>
                  {check.lines.length > 0 && (
                    <Box flexDirection="row">
                      {inTerminal && <Box width={1} flexShrink={0} backgroundColor={COLOR.over} />}
                      <Box flexDirection="column" flexGrow={1} paddingX={1} backgroundColor={inTerminal ? '#1E1513' : '#2E1612'} {...(inTerminal ? {} : { mono: true })}>
                        {check.lines.map((line, j) => (
                          <Text key={`check-${i}-line-${j}`} color={FAILING_TEXT} wrap="wrap">
                            {line}
                          </Text>
                        ))}
                      </Box>
                    </Box>
                  )}
                </Box>
              ))}
              {pr?.failedMore !== undefined && <Text color={COLOR.dim}>{`and ${pr.failedMore} more failed`}</Text>}
            </Box>,
          )}
        {mine && pr !== null && (
          <Box key="pr-actions" flexDirection="row" gap={1} flexWrap="wrap">
            {pr.ci === 'failure' && <Button key="fix-ci" hotkey="f" variant="primary" label={actionLabel('f', 'Fix with Claude')} onPress={async () => void $.ui.toast(await fixCi($))} />}
            <Button key="rerun-ci" hotkey="r" label={actionLabel('r', 'Re-run failed')} onPress={async () => void $.ui.toast(await rerunFailed($))} />
            <Button key="open-pr" hotkey="g" label={actionLabel('g', 'Open PR on GitHub')} onPress={async () => void $.ui.toast(await openPullRequest($))} />
          </Box>
        )}
        {open !== undefined &&
          section(
            'WAITING FOR APPROVAL',
            <Box key="approval-open" flexDirection="column" {...card}>
              <Text bold wrap="wrap">{open.subject}</Text>
              <Text color={COLOR.dim} wrap="wrap">{itemCounts(open)}</Text>
              <Text wrap="wrap">{`Who may answer: ${open.reviewer}`}</Text>
              {open.staleReason === null ? <Text key="approval-waiting">{`Waiting ${waitedFor(open.askedAt, Date.now())}`}</Text> : <Text key="approval-stale" color={COLOR.warn} wrap="wrap">{`Changed since asked: ${open.staleReason}`}</Text>}
              {request(open) !== undefined && <Link key="approval-link" href={request(open) as string} label="Open the request in Tick-it" />}
            </Box>,
          )}
        {answered !== undefined &&
          section(
            'APPROVAL ANSWERED',
            <Box key="approval-answered" flexDirection="column" {...card}>
              <Text bold wrap="wrap">{answered.subject}</Text>
              <Text>{`Decision: ${answered.state}`}</Text>
              <Text>{`Asked of: ${answered.reviewer}`}</Text>
              {answered.answeredBy != null && <Text key="approval-answered-by">{`Answered by: ${answered.answeredBy}`}</Text>}
              {answered.answeredAt != null && <Text key="approval-answered-at">{`Answered at: ${answered.answeredAt}`}</Text>}
              {answered.questions.map(q => (
                <Text key={`approval-q-${q.id}`} wrap="wrap">{`${q.text} → ${q.answer ?? 'no answer'}`}</Text>
              ))}
              {request(answered) !== undefined && <Link key="approval-answered-link" href={request(answered) as string} label="Open the request in Tick-it" />}
            </Box>,
          )}
        {waitingOn.length > 0 && section('WAITING ON', waitingOn.map(ref))}
        {blocks.length > 0 && section('BLOCKS', blocks.map(ref))}
        {t.description !== undefined && section('DESCRIPTION', <Markdown key="description" text={t.description} />)}
        {t.acceptanceItems !== undefined
          ? section(
              'ACCEPTANCE',
              <Box key="acceptance" flexDirection="column">
                {t.acceptanceItems.map(item => (
                  <Box key={`check-item-${item.id}`} flexDirection="row" gap={1}>
                    <Box flexShrink={0}>
                      <Text color={item.checked ? COLOR.ok : COLOR.dim}>{inTerminal ? (item.checked ? '[✓]' : '[ ]') : item.checked ? '☑' : '☐'}</Text>
                    </Box>
                    <Box flexShrink={1} minWidth={0}>
                      <Text wrap="wrap">{item.text}</Text>
                    </Box>
                  </Box>
                ))}
              </Box>,
            )
          : t.acceptance.length > 0 && section('ACCEPTANCE', <Markdown key="acceptance" text={t.acceptance.map(a => `- ${a}`).join('\n')} />)}
        {labels.length > 0 && section('LABELS', <Text>{labels.join(' · ')}</Text>)}
      </Box>
    )
  })
}
