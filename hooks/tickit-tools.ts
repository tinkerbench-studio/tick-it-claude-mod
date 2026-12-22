import type { EngineInterface } from 'claude-code'
import { AGENTS_TOOL, RECORD_TOOL, REPORT_TOOL } from './state'

/** A server named for Tick-it, however the session spells it: `Tick-It`, `Tick_It`, `plugin_tick-it_tickit`, `claude_ai_Tick_It`. */
const NAMED = /tick[-_ ]?it/i

/** The tools that only Tick-it's server has together: a server whose name is a connector id is known by them. */
const OWN_TOOLS = [RECORD_TOOL, REPORT_TOOL, AGENTS_TOOL]

/** Matches the tool names to ask `isTickitTool` about: these tools on any MCP server. A hook on one of Tick-it's tools uses both (TCK-161). */
export const onAnyServer = (...tools: string[]): RegExp => new RegExp(`^mcp__.+__(?:${tools.join('|')})$`)

/**
 * Whether a tool Claude calls is on Tick-it's server. A cloud session may name the connector's tools `mcp__Tick-It__*`,
 * `mcp__Tick_It__*` or `mcp__<connector id>__*`, and the name can change when the session restarts, so the name alone does
 * not say (TCK-161). `$.tool.list` holds the tools Claude has not loaded yet too.
 */
export async function isTickitTool($: EngineInterface, tool: string): Promise<boolean> {
  const server = /^mcp__(.+)__/.exec(tool)?.[1]
  if (server === undefined) return false
  if (NAMED.test(server)) return true
  const listed = new Set((await $.tool.list().catch(() => [])).map(t => t.name))
  return OWN_TOOLS.every(own => listed.has(`mcp__${server}__${own}`))
}
