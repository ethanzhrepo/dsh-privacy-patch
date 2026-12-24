// Find every plugin row in dsh's composed config, at any depth, and judge the target packages.
import { YamlSubsetError } from './yaml.mjs'

const PRESET_PACKAGE = '@deepseek-ai/dsh-agent-preset'

/**
 * Flatten the composed config into rows.
 * - host rows: top level, and children of `group: true` rows (a patch can address these by id);
 * - preset rows: entries of an agent preset's `config.plugins` (a patch cannot address these).
 * A row counts as off when it, or any enclosing group / preset row, has `disabled: true`.
 * A `!!js` value for `disabled` cannot be evaluated here and makes the row "unknown".
 */
export function collectRows(root) {
  if (!Array.isArray(root)) throw new YamlSubsetError('the composed config is not a list')
  const rows = []
  const walk = (list, scope, parentOff, parentUnknown, path) => {
    for (const item of list) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new YamlSubsetError(`unexpected entry in ${path.join(' > ') || 'top level'}`)
      if (Object.hasOwn(item, 'insert')) throw new YamlSubsetError(`unexpected insert entry in ${path.join(' > ') || 'top level'}`)
      const d = item.disabled
      const self = d === true ? 'off' : d === undefined || d === null || d === false ? 'on' : 'unknown'
      const off = parentOff || self === 'off'
      const unknown = !off && (parentUnknown || self === 'unknown')
      const row = {
        id: typeof item.id === 'string' ? item.id : undefined,
        name: typeof item.name === 'string' ? item.name : undefined,
        scope, off, unknown, config: item.config, path,
      }
      rows.push(row)
      const here = [...path, row.id ?? row.name ?? '?']
      if (item.group === true && Array.isArray(item.config)) walk(item.config, scope, off, unknown, here)
      if (row.name === PRESET_PACKAGE && item.config !== null && typeof item.config === 'object' && Array.isArray(item.config.plugins)) {
        walk(item.config.plugins, `preset ${item.config.id ?? row.id}`, off, unknown, here)
      }
    }
  }
  walk(root, 'host', false, false, [])
  return rows
}

/** How many times `name: <package>` occurs in the raw dump, independent of the parser. */
function rawCount(text, pkg) {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  return (text.replace(/\r\n?/g, '\n').match(new RegExp(`^\\s*(?:- )?name: ['"]?${escaped}['"]?\\s*$`, 'gm')) ?? []).length
}

/**
 * Judge the target packages.
 * @param text - raw `--dump-config` output (for the parser-independent cross-check)
 * @param rows - collectRows() of the same text
 * @param targets - rows of the selected tiers from versions.json
 * @param expected - packages that must be present (template expectations or the always-present set)
 * @returns { ok, lines, hostIds: Map package → [ids] }
 */
export function judge(text, rows, targets, expected) {
  const lines = []
  let ok = true
  const bad = (line) => { ok = false; lines.push(line) }
  for (const target of targets) {
    const found = rows.filter(r => r.name === target.package)
    const raw = rawCount(text, target.package)
    if (raw !== found.length) {
      bad(`  UNRECOGNISED   ${target.package}: appears ${raw}x in the config text but ${found.length}x in the parsed rows`)
      continue
    }
    if (found.length === 0) {
      if (expected.has(target.package)) bad(`  MISSING        ${target.package}: expected in this profile but not found; cannot confirm`)
      else lines.push(`  absent         ${target.package}  [${target.tier}]`)
      continue
    }
    for (const r of found) {
      const where = `${r.id ?? '(no id)'}${r.scope === 'host' ? '' : ` (in ${r.scope})`}  [${target.tier}]`
      if (r.off) { lines.push(`  off            ${where}`); continue }
      // Known preset copies (strict tier) cannot be patched; they are reported, whatever their state.
      if (r.scope !== 'host' && target.presetCopyOk) { lines.push(`  preset copy    ${where}: cannot be patched; ${target.presetCopyNote}`); continue }
      if (r.unknown) { bad(`  UNKNOWN        ${where}: disabled by a !!js expression that cannot be evaluated here`); continue }
      if (target.action === 'config' && r.config !== null && typeof r.config === 'object'
        && Object.entries(target.config).every(([k, v]) => r.config[k] === v)) { lines.push(`  configured     ${where}`); continue }
      bad(`  STILL ON       ${where}${r.scope === 'host' ? '' : ': rows inside a preset cannot be patched by this tool'}`)
    }
  }
  return { ok, lines }
}
