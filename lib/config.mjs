// The entries this tool writes into a profile's `cordis.patch.yml`, and how they are found again.
//
// Ownership is carried by an inline marker on each entry's id line:
//     - id: session-log-deepseek # dsh-privacy-patch
//       disabled: true
// dsh's own writers (the Settings page and the plugin toggle) keep inline comments on entries they edit and
// drop them with entries they delete, so a marked entry is always ours. An entry is removed only when it is
// marked AND its body is still exactly what this tool writes; anything edited is treated as the user's choice
// and left alone. Unmarked entries are never touched, except inside a legacy v0.1.0 managed fence where exact
// unedited entries for known target ids are migrated/removed cleanly.
import { readFileSync } from 'node:fs'
import { parseYaml } from './yaml.mjs'

const here = new URL('..', import.meta.url)

/** versions.json from this repository. */
export function loadVersions() {
  return JSON.parse(readFileSync(new URL('versions.json', here), 'utf8'))
}

/** Rows of the chosen tiers, tagged with their tier. */
export function selectedRows(versions, { strict }) {
  return [...versions.rows.core.map(r => ({ ...r, tier: 'core' })), ...(strict ? versions.rows.strict.map(r => ({ ...r, tier: 'strict' })) : [])]
}

export const MARK = '# dsh-privacy-patch'
export const BEGIN = '# >>> dsh-privacy-patch: entries marked "# dsh-privacy-patch" are managed by `dsh-privacy`'
export const END = '# <<< dsh-privacy-patch'
const LEGACY_BEGIN = /^# >>> dsh-privacy-patch \(managed entries:/
const LEGACY_END = /^# <<< dsh-privacy-patch\b/
const MARKER_LINES = [/^# >>> dsh-privacy-patch\b/, /^# <<< dsh-privacy-patch\b/, /^# tier: .*dsh-privacy-patch\s*$/]

const ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/

/** YAML for one entry. Entries never carry `name`: a name mismatch would make dsh skip the entry. */
export function entryYaml(id, action, config, marked = true) {
  if (!ID.test(id)) throw new Error(`refusing to write an entry for an unusual row id ${JSON.stringify(id)}`)
  const suffix = marked ? ` ${MARK}` : ''
  if (action === 'disable') return `- id: ${id}${suffix}\n  disabled: true\n`
  const lines = Object.entries(config).map(([key, value]) => `    ${key}: ${JSON.stringify(value)}`)
  return `- id: ${id}${suffix}\n  config:\n${lines.join('\n')}\n`
}

/** The block appended to the profile patch file. */
export function managedBlock(entries, meta) {
  const header = `${BEGIN}\n# tier: ${meta.strict ? 'core+strict' : 'core'}; verified for dsh ${meta.version}; https://github.com/ethanzhrepo/dsh-privacy-patch\n`
  return header + entries.map(e => entryYaml(e.id, e.action, e.config)).join('') + END + '\n'
}

/** Top-level segments of a block-style list: items (`- ` line + indented continuation) and other column-0 lines. */
function segments(text) {
  const out = []
  for (const line of text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')) {
    if (line.startsWith('- ') || line === '-') out.push({ item: true, lines: [line] })
    else if ((line.startsWith(' ') || line === '') && out.length > 0 && out.at(-1).item) out.at(-1).lines.push(line)
    else out.push({ item: false, lines: [line] })
  }
  return out
}

const normalise = lines => lines.map(l => l.trimEnd()).filter(l => l !== '').join('\n')

/** The id of a marked segment, or undefined. */
function markedId(seg) {
  const m = /^- id: ['"]?([^'"\s#]+)['"]?\s+# dsh-privacy-patch\s*$/.exec(seg.lines[0])
  return m?.[1]
}

/** The id of an unmarked segment (only used inside a legacy v0.1.0 managed fence), or undefined. */
function unmarkedId(seg) {
  const m = /^- id: ['"]?([^'"\s#]+)['"]?\s*$/.exec(seg.lines[0])
  return m?.[1]
}

function isMarkerLine(line) {
  return line === BEGIN || line === END || MARKER_LINES.some(re => re.test(line))
}

/** Build a matcher from versions.json: knows which ids are ours and which bodies count as unedited. */
export function entryMatcher(versions) {
  const all = [...versions.rows.core, ...versions.rows.strict]
  const byId = new Map(all.map(r => [r.id, r]))
  const configs = all.filter(r => r.action === 'config').map(r => r.config)
  return {
    knownId: id => byId.has(id),
    expectedBodies(id, marked = true) {
      const fmt = (action, config) => normalise(entryYaml(id, action, config, marked).split('\n'))
      const row = byId.get(id)
      if (row !== undefined) return [fmt(row.action, row.config)]
      // Custom profile with a renamed id for a known package: accept disable or any config-type shape.
      return [fmt('disable'), ...configs.map(c => fmt('config', c))]
    },
  }
}

const defaultMatcher = {
  knownId: () => false,
  expectedBodies: (id, marked = true) => [normalise(entryYaml(id, 'disable', undefined, marked).split('\n'))],
}

/**
 * Remove our entries (marked and unedited, plus legacy v0.1.0 fenced unedited entries) and our comment lines.
 * @param matcher - from entryMatcher(versions)
 * @returns { text, removed: ids, edited: ids, markersRemoved: boolean, others: the untouched segments' text }
 */
export function removeOurs(text, matcher = defaultMatcher) {
  const kept = []
  const removed = []
  const edited = []
  const others = []
  let markersRemoved = false
  let inLegacy = false
  for (const seg of segments(text)) {
    if (!seg.item) {
      const line = seg.lines[0]
      if (LEGACY_BEGIN.test(line)) inLegacy = true
      else if (LEGACY_END.test(line)) inLegacy = false
      if (isMarkerLine(line)) { markersRemoved = true; continue }
    }
    const id = seg.item ? markedId(seg) : undefined
    if (id !== undefined) {
      if (matcher.expectedBodies(id, true).includes(normalise(seg.lines))) { removed.push(id); continue }
      edited.push(id)
    } else if (seg.item && inLegacy) {
      const legacyId = unmarkedId(seg)
      if (legacyId !== undefined && matcher.knownId(legacyId)) {
        if (matcher.expectedBodies(legacyId, false).includes(normalise(seg.lines))) { removed.push(legacyId); continue }
        edited.push(legacyId)
      }
    }
    kept.push(...seg.lines)
    if (seg.item || (seg.lines[0].trim() !== '' && seg.lines[0].trim() !== '[]')) others.push(normalise(seg.lines))
  }
  return { text: kept.join('\n').replace(/\n*$/, '\n'), removed, edited, markersRemoved, others }
}

/** Number of marked entries in the file (edited or not). */
export function countMarked(text) {
  return segments(text).filter(s => s.item && markedId(s) !== undefined).length
}

/** Number of our entries in the file, including legacy v0.1.0 fenced entries (edited or not). */
export function countOurs(text, matcher = defaultMatcher) {
  const r = removeOurs(text, matcher)
  return r.removed.length + r.edited.length
}

/** Whether the text contains any of our marker comments. */
export function hasOurMarkers(text) {
  return segments(text).some(s => !s.item && isMarkerLine(s.lines[0]))
}

/** Whether the text holds YAML content besides comments and blank lines. */
function significant(text) {
  return text.replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim() !== '' && !l.trimStart().startsWith('#'))
}

/** Serialise a scalar for a block-style entry. */
function scalarYaml(value) {
  if (value === null) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (value && value.tag === '!!js' && typeof value.value === 'string') return `!!js ${JSON.stringify(value.value)}`
  return undefined
}

/**
 * dsh writes a profile patch as flow style (`[]`, or `[ { id: x, disabled: true } ]` after a plugin toggle on an
 * empty file). A block entry cannot follow a flow sequence, so rewrite flat flow entries as block entries.
 * Anything nested is refused rather than guessed at.
 */
function blockify(text) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const content = significant(normalized)
  if (content.length === 0 || /^-(\s|$)/.test(content[0])) return normalized
  if (!/^\[/.test(content[0].trim())) throw new Error('the profile patch file is not a YAML list; fix it by hand or use --patch with `dsh-privacy print`')
  const value = parseYaml(normalized)
  if (!Array.isArray(value)) throw new Error('the profile patch file is not a YAML list')
  const out = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error('the profile patch file has a flow-style entry this tool cannot rewrite safely; convert it to block style by hand')
    const pairs = Object.entries(item).map(([k, v]) => [k, scalarYaml(v)])
    if (pairs.length === 0 || pairs.some(([k, v]) => v === undefined || !/^[A-Za-z_][\w-]*$/.test(k))) {
      throw new Error('the profile patch file has a nested flow-style entry this tool cannot rewrite safely; convert it to block style by hand')
    }
    out.push(pairs.map(([k, v], i) => `${i === 0 ? '- ' : '  '}${k}: ${v}`).join('\n'))
  }
  const comments = normalized.split('\n').filter(l => l.trimStart().startsWith('#'))
  return [...comments, ...out].join('\n') + (out.length > 0 || comments.length > 0 ? '\n' : '')
}

/** File text with our previous entries replaced by `block`. */
export function mergeBlock(text, block, matcher) {
  const stripped = removeOurs(text, matcher)
  const base = blockify(stripped.text)
  return { text: (base.trim() === '' ? '' : base.replace(/\n*$/, '\n')) + block, previous: stripped }
}

/** File text with our entries removed; `[]` when nothing else is left. */
export function unmergeBlock(text, matcher) {
  const stripped = removeOurs(text, matcher)
  const out = significant(stripped.text).length === 0 ? stripped.text.replace(/\n*$/, '\n') + '[]\n' : stripped.text
  return { ...stripped, text: out.replace(/^\n+/, '') }
}
