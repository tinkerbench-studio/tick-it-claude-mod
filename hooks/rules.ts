import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

/** Where a repository keeps its map of review rules (TCK-101). */
export const RULES_FILE = '.tick-it/rules.json'

/** One entry of the map: the paths it covers, the rule to remind, and the skill the rule comes from. */
export type PathRule = { glob: string; rule: string; skill?: string }

/** The rules already given this session, one `path` + rule entry each. */
export const ruleTold = atom({ plugin: 'tick-it', key: 'rulesTold' } as const, [] as string[])

/** The map's valid entries; a missing, unreadable or malformed map is an empty one. */
export function parseRules(text: string): PathRule[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((r): r is PathRule => typeof r === 'object' && r !== null && typeof (r as PathRule).glob === 'string' && (r as PathRule).glob !== '' && typeof (r as PathRule).rule === 'string' && (r as PathRule).rule !== '' && ((r as PathRule).skill === undefined || typeof (r as PathRule).skill === 'string'))
}

/** A glob as a pattern: `*` stays inside a folder, `**` crosses folders, `?` is one character; a glob with no `/` names a file in any folder. */
export function globMatches(glob: string, path: string): boolean {
  const source = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\0/g, '.*')
  return new RegExp(glob.includes('/') ? `^${source}$` : `(^|/)${source}$`).test(path)
}

/** The reminder for an edited path (relative to the repository) from the entries not yet given for it this session, or undefined. */
export async function ruleFor($: EngineInterface, path: string): Promise<string | undefined> {
  let text: string
  try {
    if (!(await $.fs.exists(RULES_FILE))) return undefined
    text = String(await $.fs.read(RULES_FILE))
  } catch {
    return undefined
  }
  const told = await read($, ruleTold)
  const fresh = parseRules(text).filter(r => globMatches(r.glob, path) && !told.includes(`${path}\0${r.glob}\0${r.rule}`))
  if (fresh.length === 0) return undefined
  await update($, ruleTold, held => [...held, ...fresh.map(r => `${path}\0${r.glob}\0${r.rule}`)])
  return fresh.map(r => `tick-it: rule for ${path}${r.skill === undefined ? '' : ` (from ${r.skill})`}: ${r.rule}`).join('\n')
}
