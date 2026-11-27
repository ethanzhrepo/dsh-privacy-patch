// Read dsh's composed config and write the managed patch block.
import { readFileSync } from 'node:fs'

const here = new URL('..', import.meta.url)

/** versions.json from this repository. */
export function loadVersions() {
  return JSON.parse(readFileSync(new URL('versions.json', here), 'utf8'))
}

/**
 * Parse the top-level rows of `dsh <profile> --dump-config` / `--dump-default-config` output.
 * Only column-0 `- id:` entries are rows the patch can address; nested copies (inside groups or
 * preset `config.plugins`) are indented and are ignored on purpose.
 * @returns Map id → { name, disabled, configLines }
 */
export function parseTopLevelRows(yaml) {
  const rows = new Map()
  let current
  let inConfig = false
  for (const line of yaml.split('\n')) {
    const start = /^- id: ['"]?([^'"\s]+)['"]?\s*$/.exec(line)
    if (start) {
      current = { name: undefined, disabled: false, configLines: [] }
      rows.set(start[1], current)
      inConfig = false
      continue
    }
    if (/^\S/.test(line)) { current = undefined; continue }
    if (current === undefined) continue
    const name = /^ {2}name: ['"]?([^'"]+?)['"]?\s*$/.exec(line)
    if (name) current.name = name[1]
    if (/^ {2}disabled: true\s*$/.test(line)) current.disabled = true
    if (/^ {2}config:/.test(line)) { inConfig = true; continue }
    if (/^ {2}\S/.test(line)) inConfig = false
    if (inConfig && line.trim() !== '') current.configLines.push(line.slice(4))
  }
  return rows
}

/** Rows of the chosen tiers. */
export function selectedRows(versions, { strict }) {
  return [...versions.rows.core.map(r => ({ ...r, tier: 'core' })), ...(strict ? versions.rows.strict.map(r => ({ ...r, tier: 'strict' })) : [])]
}

/** YAML for one patch entry. Entries never carry `name`: a name mismatch would make dsh skip the entry. */
function entryYaml(row) {
  if (row.action === 'disable') return `- id: ${row.id}\n  disabled: true\n`
  const lines = Object.entries(row.config).map(([key, value]) => `    ${key}: ${JSON.stringify(value)}`)
  return `- id: ${row.id}\n  config:\n${lines.join('\n')}\n`
}

export const BEGIN = '# >>> dsh-privacy-patch (managed entries: change them through `dsh-privacy`, not by hand)'
export const END = '# <<< dsh-privacy-patch'
const TIER = /^# tier: .*dsh-privacy-patch\s*$/

/** The managed block for the given rows. The markers are for humans; removal never relies on them. */
export function managedBlock(rows, meta) {
  const header = `${BEGIN}\n# tier: ${meta.strict ? 'core+strict' : 'core'}; verified for dsh ${meta.version}; https://github.com/ethanzhrepo/dsh-privacy-patch\n`
  return header + rows.map(entryYaml).join('') + END + '\n'
}

/**
 * Split a block-style YAML list into top-level segments: items (a `- ` line plus its indented
 * continuation) and other column-0 lines (comments, `[]`).
 */
function segments(text) {
  const out = []
  for (const line of text.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('- ')) out.push({ item: true, lines: [line] })
    else if ((line.startsWith(' ') || line === '') && out.length > 0 && out.at(-1).item) out.at(-1).lines.push(line)
    else out.push({ item: false, lines: [line] })
  }
  return out
}

const normalise = lines => lines.map(l => l.trimEnd()).filter(l => l !== '').join('\n').replace(/["']/g, '')

/**
 * Remove the entries this tool wrote, recognised by content (id and body exactly as generated),
 * plus its marker comments. dsh's own settings writer may insert rows between the markers or
 * reformat the file, so the markers are never used as boundaries. An entry of ours that someone
 * changed is no longer recognised and is left in place (reported by the caller).
 */
export function removeOurs(text, allRows) {
  const ours = new Set(allRows.map(r => normalise(entryYaml(r).split('\n'))))
  const ids = new Set(allRows.map(r => r.id))
  const kept = []
  const changed = []
  for (const seg of segments(text)) {
    if (seg.item && ours.has(normalise(seg.lines))) continue
    if (!seg.item && (seg.lines[0] === BEGIN || seg.lines[0] === END || TIER.test(seg.lines[0]))) continue
    if (seg.item) {
      const id = /^- id: ['"]?([^'"\s]+)/.exec(seg.lines[0])?.[1]
      if (id !== undefined && ids.has(id)) changed.push(id)
    }
    kept.push(...seg.lines)
  }
  return { text: kept.join('\n').replace(/\n*$/, '\n'), changed }
}

/** Ids of our entries currently in the file. */
export function oursPresent(text, allRows) {
  const byBody = new Map(allRows.map(r => [normalise(entryYaml(r).split('\n')), r.id]))
  return segments(text).filter(s => s.item && byBody.has(normalise(s.lines))).map(s => byBody.get(normalise(s.lines)))
}

/** Whether the text holds YAML content besides comments and blank lines. */
function significant(text) {
  return text.split('\n').filter(l => l.trim() !== '' && !l.trimStart().startsWith('#'))
}

/**
 * Merge the managed block into a profile `cordis.patch.yml`.
 * dsh writes new profiles with a flow-style `[]`; a block sequence cannot follow it, so `[]` is dropped.
 * Any other flow-style content is refused rather than guessed at.
 */
export function mergeBlock(text, block, allRows) {
  const { text: base, changed } = removeOurs(text, allRows)
  const content = significant(base)
  if (content.length === 1 && content[0].trim() === '[]') {
    return { text: base.replace(/^\s*\[\]\s*$/m, '').replace(/\n*$/, '\n') + block, changed }
  }
  if (content.length > 0 && !/^-\s/.test(content[0])) {
    throw new Error('the profile patch file is not a block-style YAML list (lines starting with "- "); convert it or use --patch with `dsh-privacy print`')
  }
  return { text: (significant(base).length === 0 && base.trim() === '' ? '' : base.replace(/\n*$/, '\n')) + block, changed }
}

/** Inverse of mergeBlock: drop our entries, restoring `[]` when nothing else is left. */
export function unmergeBlock(text, allRows) {
  const { text: base, changed } = removeOurs(text, allRows)
  return { text: significant(base).length === 0 ? base.replace(/\n*$/, '\n') + '[]\n' : base, changed }
}
