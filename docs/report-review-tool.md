# A `report_review` tool for reviewers (spike, TCM-240)

The record of the spike. TCM-241 built the tool; how it behaves now is in the README ("Reporting with `report_review`") and `hooks/report-review.ts`.

## What the probe found

A subagent **can** call a tool a mod registers. In default mode the call needs permission, which the mod's own `tool.check` hook can give.

Run on Claude Code 2.1.358, headless (`claude -p`, so nobody could be asked), with a `general-purpose` subagent on `haiku` started by `$.agent.spawn`, as the mod starts its reviewers. One run per row, on 2027-01-01.

| Permission mode | Mod's `tool.check` hook | Tool                                       | Result                                                                 |
| --------------- | ----------------------- | ------------------------------------------ | ---------------------------------------------------------------------- |
| default         | passes the verdict on   | in the prompt's tool list                  | **Refused**: the verdict was `ask`, and `tool.run` never fired         |
| default         | answers `allow`         | in the prompt's tool list                  | Called                                                                 |
| default         | answers `allow`         | deferred (the subagent used `ToolSearch`)  | Called                                                                 |
| auto            | passes the verdict on   | in the prompt's tool list                  | Called: the verdict was `ask`, and auto mode let it run                |
| auto            | answers `allow`         | in the prompt's tool list                  | Called                                                                 |

Two more things, both in default mode with `allow`:

- **The input schema is not enforced.** A call with `{"findings":"not a list","extra":1}` reached `tool.run` although the schema asks for an array. The mod has to check the input itself.
- **A `{ deny }` from `tool.run` reaches the reviewer**, which read the reason and called again in the same run, with no new agent.

Also seen: `tool.run` receives the arguments on the event itself (`e.findings`, not `e.input.findings`) beside `tool`, `tool_use_id` and `agentId`, and it fired before the run's `turn.complete`.

Not probed: an interactive default-mode session (where the `ask` would go to a person), a managed deny rule, other models, and a subagent type whose tool list is restricted. Auto mode's classifier judges each call, so one allowed run does not promise the next: the mod should answer `allow` in both modes.

## Input shape

Name `report_review`, listed as `mcp__tick-it__report_review`. It carries what the parser reads from text today, with the same limits (`MAX_FINDING_TEXT` and `QUESTION_LIMITS` in `hooks/state.ts`).

```json
{
  "findings": [
    {
      "severity": "blocking | optional",
      "file": "hooks/turn.ts",
      "line": 12,
      "text": "what is wrong",
      "impact": "low | impacting",
      "question": {
        "headline": "up to 200 characters",
        "reason": "up to 1000",
        "options": [{ "label": "up to 100", "effect": "up to 500", "action": "fix | accept" }],
        "recommended": "one option's label"
      }
    }
  ],
  "earlier": [{ "number": 1, "verdict": "fixed | open | gone", "reason": "up to 500", "impact": "low | impacting" }]
}
```

- `findings` and `earlier` are required and may be empty, so a clean review is a deliberate call with two empty lists.
- `file`, `line`, `impact` and `question` are optional. `impact` on a finding counts for a blocking one only. `question` has two or three options with different labels.
- `earlier[].number` is the number the prompt gave that earlier finding.
- There is no verdict field. The round's verdict is derived: changes when a finding is blocking or an earlier one is open, else clean. So an answer with no `VERDICT:` line, or `VERDICT: changes` over optional findings only, cannot happen on this path.

The mod refuses, with the reason, and records nothing:

- input that does not fit the shape or a limit above;
- a call from the main session, or from an agent that is not a running reviewer run. A run that has ended is not running, so the reason tells it to write its report as `BLOCKING:`, `FINDING:` and `VERDICT:` lines.

An accepted call is kept on the run (in `$.state`, not a module variable, which a reload clears), and a second one replaces it. The rules a text report meets today still apply to it: it counts only when the turn ends with an answer, optional findings are dropped from round 2, and a checkout that is not the pull request's head voids it.

## When a reviewer does not call it

Its answer is read by the text parser, as today: `BLOCKING:`, `OPTIONAL:`, `FINDING:` and `VERDICT:` lines, the one ask for a missing verdict line, the correction for `changes` over optional findings only, and the one rerun of a failed run. A reviewer that never learnt of the tool, or whose call was refused, loses nothing.

One guard: if a call derives clean but the answer has a written blocker, read the answer as text, so the tool can never turn a written blocker into a clean round. A written blocker is what blocks a text report today: a `BLOCKING:` line `readFindings` keeps, or a `FINDING: <number> open` line `readVerdicts` reads (`hooks/reviews.ts`), whether the call marked that finding `fixed` or `gone` or left it out.

## Recommendation: build it

- The one thing in doubt, whether a subagent can call it, is settled for both modes.
- It removes two kinds of extra reviewer run (the verdict-line ask and the optional-only correction) for reviewers that call it, and a malformed report is fixed inside the run instead of by another one. How often those happen today was not measured, so no saving is claimed.
- The parser stays as the fallback, so this adds code before it removes any.

What TCM-241 took from this:

1. Register with `isDeferred: false`, as the mod's other tools are, so a reviewer spends no turn on `ToolSearch`. The cost is the schema in every session's prompt.
2. In `tool.check`, for this tool: deny a call with no `agentId` of a running reviewer run; turn `ask` into `allow` for one that has it; never override a `deny`.
3. In `tool.run`, validate the input and answer `{ deny: reason }` when it is wrong.
4. Name the tool in the review prompt only when it was registered.

## The probe

A throwaway plugin: `.claude-plugin/plugin.json` (`{"name":"probe","version":"0.0.1","description":"probe"}`), `hooks/hooks.json` (`{"modules":["./register.ts"]}`) and this `hooks/register.ts`:

```ts
import type { Register } from 'claude-code'

const LOG = 'probe.jsonl'
const lines: string[] = []
const schema = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } } } },
  required: ['findings'],
}

async function note($: any, o: object) {
  lines.push(JSON.stringify(o))
  await $.fs.write(LOG, lines.join('\n') + '\n')
}

export const register: Register = on => {
  let hookAllows = false
  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'report_probe', description: 'Report review findings.', inputSchema: schema, isDeferred: false })
    await $.tool.register({ name: 'report_later', description: 'Report review findings (deferred).', inputSchema: schema })
    return next(e)
  })
  on('prompt.submit', async ($, e, next) => {
    const m = /PROBE (\S+) (\S+)/.exec(e.text)
    if (m) {
      hookAllows = m[2] === 'hookallow'
      const name = `mcp__probe__${m[1]}`
      const r = await $.agent.spawn({ subagentType: 'general-purpose', model: 'haiku', description: 'probe', prompt: `Call the tool ${name} exactly once with findings [{"text":"probe"}]. If its schema is not loaded, load it with ToolSearch (select:${name}) first. Then answer with one line: CALLED and the tool's result, or REFUSED and the exact error.` })
      await note($, { ev: 'spawn', agentId: r.agentId, deny: r.deny })
    }
    return next(e)
  })
  on('tool.check', async ($, e, next) => {
    const r = await next(e)
    if (!e.tool.startsWith('mcp__probe__')) return r
    await note($, { ev: 'check', tool: e.tool, agentId: e.agentId, decision: r.decision, reason: r.reason, hookAllows })
    return hookAllows ? { decision: 'allow' as const } : r
  })
  on('tool.run', { tool: 'mcp__probe__report_probe' }, async ($, e) => {
    await note($, { ev: 'run', e })
    return { result: 'recorded' }
  })
  on('tool.run', { tool: 'mcp__probe__report_later' }, async ($, e) => {
    await note($, { ev: 'run', e })
    return { result: 'recorded' }
  })
  on('turn.complete', async ($, e, next) => {
    await note($, { ev: 'complete', agentId: (e as any).agentId, reason: e.reason, text: (e as any).answer ?? (e as any).text })
    return next(e)
  })
}
```

Run in an empty folder, which then holds `probe.jsonl`:

```sh
claude -p "PROBE report_probe nohook . Run the shell command 'sleep 30', then answer: done" \
  --plugin-dir <probe folder> --permission-mode default --setting-sources project --strict-mcp-config --model haiku
```

The other rows change `--permission-mode` to `auto`, `nohook` to `hookallow`, or `report_probe` to `report_later` (the deferred one); the `sleep` keeps the session open while the subagent works. For the schema check, the subagent's prompt was changed to ask for the bad input; for the `deny` check, the `report_probe` handler answered `{ deny }` on its first call.
