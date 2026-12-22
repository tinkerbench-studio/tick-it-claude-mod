// The pictures a repository's design tool says a change needs: the command in design.requiredPictures of its
// .tick-it/config.json ({ command: [argv], why? }) is run with the changed paths one per line on stdin and prints
// { "touched": [{ "kind": "story"|"page", "id", "file" }], "required": [{ "for": "<id>", "name": "<base>-<variant>", "unchanged"?: true }] }.
// An entry with "unchanged": true is one the design tool's compare reports as "no visible change" (ui:compare): it needs no picture.
// The mod assumes no design tool or path: it runs the command and checks the uploads against what it lists.
// Shared by the gate (hooks/ui-check.ts) and scripts/ui-evidence-check.mjs.

/** How long the command may run before the gate counts it as one that could not run. */
export const REQUIRED_TIMEOUT_MS = 60_000
/** The longest a timeout override may ask for. */
export const REQUIRED_TIMEOUT_MAX_MS = 300_000

/** A value the command names (an id, a file, a picture name, spaces and non-ASCII allowed): short, no control characters; shown in a refusal only through plain(). */
const text = v => typeof v === 'string' && /^[^\x00-\x1f\x7f]{1,200}$/.test(v)
/** The most entries either list may have: the two lists at this length still fit in MAX_OUTPUT_BYTES with names of everyday length. */
export const MAX_ENTRIES = 10_000
/** The most bytes of the command's output that are read: what the engine keeps of $.process.run's. */
export const MAX_OUTPUT_BYTES = 1 << 22
/** A refusal names this many stories and pages, and this many pictures of each; the rest are counted. */
const SHOWN_LINES = 10
const SHOWN_NAMES = 5

/** The command answered, but with more than is read: the message gives how much and the limit. */
export class OverLimit extends Error {}

/** What a command or the system said, cut to plain characters and 100 long: it is shown in a refusal, never read as an instruction. */
export const plain = said => String(said).replace(/[^A-Za-z0-9_.:#/,-]+/g, ' ').trim().slice(0, 100)

/** The command's output as the contract, or an Error saying what is wrong with it. */
export function parseRequired(output) {
  let raw
  try {
    raw = JSON.parse(output)
  } catch {
    throw new Error('its output is not JSON')
  }
  for (const which of ['touched', 'required']) {
    const count = Array.isArray(raw?.[which]) ? raw[which].length : 0
    if (count > MAX_ENTRIES) throw new OverLimit(`it lists ${count} ${which} entries, over the limit of ${MAX_ENTRIES}`)
  }
  const list = (v, keys) => Array.isArray(v) && v.every(e => e !== null && typeof e === 'object' && keys.every(k => text(e[k])))
  if (raw === null || typeof raw !== 'object' || !list(raw.touched, ['kind', 'id', 'file']) || !list(raw.required, ['for', 'name']) || !raw.touched.every(t => t.kind === 'story' || t.kind === 'page'))
    throw new Error('its output is not the contract: a touched list of kind, id and file, and a required list of for and name')
  if (!raw.required.every(r => r.unchanged === undefined || typeof r.unchanged === 'boolean'))
    throw new Error('its output is not the contract: a required entry\'s unchanged is true or false')
  return { touched: raw.touched, required: raw.required }
}

export const commandText = command => command.join(' ')

/** The required entries no picture covers: a picture covers a name as it is, with -before-after, or as a -before and an -after pair. An entry marked unchanged (compare says "no visible change") needs none. */
export function uncovered(required, pictures) {
  const have = new Set(pictures.map(p => p.replace(/\.(png|jpe?g|gif|webp)$/i, '')))
  return required.filter(({ name, unchanged }) => unchanged !== true && !(have.has(name) || have.has(`${name}-before-after`) || (have.has(`${name}-before`) && have.has(`${name}-after`))))
}

/**
 * One line a touched story or page with missing pictures: the story or page, and the names it lacks. Only the first few of
 * either are named; when any is left out, a first line says how many pictures are missing and for how many stories and pages.
 */
export function uncoveredLines(missing, touched = []) {
  const names = new Map()
  for (const m of missing) names.set(m.for, [...(names.get(m.for) ?? []), m.name])
  const lines = [...names].slice(0, SHOWN_LINES).map(([id, needs]) => {
    const one = touched.find(t => t.id === id)
    const rest = needs.length > SHOWN_NAMES ? ` and ${needs.length - SHOWN_NAMES} more` : ''
    return `${one ? `${one.kind} ${plain(id)} (${plain(one.file)})` : plain(id)} has no confirmed picture (needs ${needs.slice(0, SHOWN_NAMES).map(plain).join(', ')}${rest})`
  })
  if (names.size <= SHOWN_LINES && [...names.values()].every(n => n.length <= SHOWN_NAMES)) return lines
  return [`${missing.length} required pictures are missing, for ${names.size} stories and pages: only some are named here, and the design.requiredPictures command lists them all`, ...lines]
}
