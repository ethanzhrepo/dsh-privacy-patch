// install / check / uninstall, shared by the CLI and the probe.
// Every decision is made on dsh's own composed config (`--dump-config`), never on what this tool believes it wrote.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshVersion, dumpConfig, profileDir, runDsh } from './dsh.mjs'
import { parseYaml } from './yaml.mjs'
import { collectRows, judge } from './rows.mjs'
import { countOurs, entryMatcher, hasOurMarkers, managedBlock, mergeBlock, removeOurs, selectedRows, unmergeBlock } from './config.mjs'
import { backup, readState, removeState, writeAtomic, writeState } from './files.mjs'

export class Failure extends Error {
  constructor(message, code = 1) { super(message); this.code = code }
}

export const SHIPPED = new Set(['web', 'headless', 'sdk', 'sdk-preset', 'acp', 'sdk-minimal', 'cua-mcp'])

/** Only versions listed in versions.json are known to have these rows and semantics. */
export function gate(cmd, env, versions, allowUnverified, warn = () => {}) {
  const version = dshVersion(cmd, env)
  if (versions.versions[version] === undefined) {
    const known = Object.keys(versions.versions).join(', ')
    if (!allowUnverified) throw new Failure(`dsh ${version} is not verified by this tool (verified: ${known}). Update dsh-privacy-patch, or pass --allow-unverified and judge the results of check and probe yourself.`, 2)
    warn(`dsh ${version} is not verified (verified: ${known}); results are not guaranteed`)
  }
  return version
}

/** The profile directory; a shipped profile that was never used gets its directory created by dsh. */
export function ensureProfile(cmd, profile, env) {
  let dir
  try { dir = profileDir(profile, env) } catch (e) { throw new Failure(e.message) }
  if (!existsSync(join(dir, 'package.json')) && SHIPPED.has(profile)) runDsh(cmd, ['--profile', profile, '--dump-default-config'], { env })
  if (!existsSync(join(dir, 'package.json'))) throw new Failure(`profile "${profile}" not found in ${dir} (check DSH_HOME and the profile name)`)
  return dir
}

/** Read and judge the composed config. `template` names the shipped template whose rows must be present. */
export function analyse(cmd, profile, env, versions, { strict, version, template }) {
  const dump = dumpConfig(cmd, profile, env)
  let rows
  try { rows = collectRows(parseYaml(dump.stdout)) } catch (e) { throw new Failure(`cannot read dsh's composed config safely (${e.message}); refusing to guess`) }
  const targets = selectedRows(versions, { strict })
  const tpl = template ?? (SHIPPED.has(profile) ? profile : undefined)
  const expected = new Set()
  if (tpl !== undefined && versions.versions[version] !== undefined && Object.hasOwn(versions.templates, tpl)) {
    for (const pkg of versions.templates[tpl]) if (targets.some(t => t.package === pkg)) expected.add(pkg)
  } else {
    for (const pkg of versions.alwaysPresent) expected.add(pkg)
  }
  return { text: dump.stdout, stderr: dump.stderr, rows, targets, expected, ...judge(dump.stdout, rows, targets, expected) }
}

/** Target rows a patch can address, and the problems that make a protection impossible. */
function plan(a) {
  const entries = new Map()
  const problems = []
  for (const t of a.targets) {
    for (const r of a.rows.filter(row => row.name === t.package)) {
      if (r.scope !== 'host') {
        if (!t.presetCopyOk && !r.off) problems.push(`${t.package} runs inside ${r.scope}; rows inside a preset cannot be turned off by this tool`)
        continue
      }
      if (r.id === undefined) { problems.push(`a ${t.package} row has no id and cannot be patched`); continue }
      if (t.action === 'config' && r.config !== null && typeof r.config === 'object') {
        const own = Object.keys(r.config).filter(k => !Object.hasOwn(t.config, k))
        if (own.length > 0) { problems.push(`row "${r.id}" has its own settings (${own.join(', ')}); this tool would overwrite them, so set ${Object.keys(t.config).join(', ')} there yourself`); continue }
      }
      entries.set(r.id, { id: r.id, action: t.action, config: t.config })
    }
  }
  return { entries: [...entries.values()], problems }
}

/**
 * Install: append marked entries for every addressable target row, verify on the composed config, roll back on
 * any failure or signal.
 */
export function install(cmd, profile, env, versions, { strict, allowUnverified, template, warn = () => {} }) {
  const version = gate(cmd, env, versions, allowUnverified, warn)
  const dir = ensureProfile(cmd, profile, env)
  const file = join(dir, 'cordis.patch.yml')
  const matcher = entryMatcher(versions)
  const original = existsSync(file) ? readFileSync(file, 'utf8') : '[]\n'
  const before = analyse(cmd, profile, env, versions, { strict, version, template })
  const { entries, problems } = plan(before)
  if (problems.length > 0) throw new Failure(`cannot protect this profile:\n  ${problems.join('\n  ')}`)
  // Rows the user had already turned off themselves: uninstall must leave these off. Only measurable on a clean file.
  const state = readState(dir)
  const allTargets = selectedRows(versions, { strict: true })
  const preDisabled = countOurs(original, matcher) === 0
    ? before.rows.filter(r => r.scope === 'host' && r.off && r.id !== undefined && allTargets.some(t => t.package === r.name)).map(r => r.id)
    : state?.preDisabled ?? null
  if (entries.length === 0) {
    if (!before.ok) throw new Failure(`no addressable target rows found, yet the composed config did not pass check:\n${before.lines.join('\n')}`)
    writeState(dir, { tool: 'dsh-privacy-patch', strict: strict === true, dshVersion: version, preDisabled, entries: [] })
    return { file, version, entries, saved: undefined, edited: [], after: before }
  }
  const merged = mergeBlock(original, managedBlock(entries, { strict, version }), matcher)
  const saved = backup(file)
  const restore = () => writeAtomic(file, original)
  // Everything below is synchronous and the file is replaced atomically. With a listener installed, a Ctrl-C /
  // SIGTERM / SIGHUP does not cut the install short: it finishes (verified, or rolled back) first. Skip adding
  // a listener if the caller (e.g. probe) already installed one.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    if (process.listenerCount(s) === 0) {
      process.once(s, signal => process.exit(signal === 'SIGINT' ? 130 : signal === 'SIGHUP' ? 129 : 143))
    }
  }
  let after
  try {
    writeAtomic(file, merged.text)
    after = analyse(cmd, profile, env, versions, { strict, version, template })
    if (!after.ok) throw new Failure(`the entries were written but dsh's composed config still has uploads on; restored the previous file.\n${after.lines.join('\n')}`)
  } catch (error) {
    restore()
    throw error instanceof Failure ? error : new Failure(`${error.message}; restored the previous file`)
  }
  writeState(dir, { tool: 'dsh-privacy-patch', strict: strict === true, dshVersion: version, preDisabled, entries: entries.map(e => e.id) })
  return { file, version, entries, saved, edited: merged.previous.edited, after }
}

/** Check: judge the composed config for the recorded (or requested) tier. */
export function check(cmd, profile, env, versions, { strict, allowUnverified, template, warn = () => {} }) {
  const version = gate(cmd, env, versions, allowUnverified, warn)
  const dir = ensureProfile(cmd, profile, env)
  const state = readState(dir)
  const tier = strict === true || state?.strict === true
  return { version, strict: tier, state, ...analyse(cmd, profile, env, versions, { strict: tier, version, template }) }
}

/**
 * Uninstall: remove only marked, unedited entries (plus legacy v0.1.0 fenced entries); refuse if anything else
 * would change; afterwards, rows the user had turned off before installing must still be off, otherwise roll back.
 */
export function uninstall(cmd, profile, env, versions, { warn = () => {} }) {
  let dir
  try { dir = profileDir(profile, env) } catch (e) { throw new Failure(e.message) }
  if (!existsSync(join(dir, 'package.json'))) throw new Failure(`profile "${profile}" not found in ${dir}`)
  const file = join(dir, 'cordis.patch.yml')
  const matcher = entryMatcher(versions)
  const state = readState(dir)
  const original = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (countOurs(original, matcher) === 0 && !hasOurMarkers(original)) {
    removeState(dir)
    return { removed: [], edited: [], cleaned: false }
  }
  const result = unmergeBlock(original, matcher)
  const othersAfter = removeOurs(result.text, matcher).others
  if (JSON.stringify(othersAfter) !== JSON.stringify(result.others)) throw new Failure('removing the managed entries would change other entries; nothing was changed. Remove the "# dsh-privacy-patch" entries by hand.')
  const saved = backup(file)
  writeAtomic(file, result.text)
  try {
    const a = analyse(cmd, profile, env, versions, { strict: true, version: undefined })
    const reopened = (state?.preDisabled ?? []).filter(id => a.rows.some(r => r.scope === 'host' && r.id === id && !r.off))
    if (reopened.length > 0) {
      writeAtomic(file, original)
      throw new Failure(`uninstalling would turn back on rows you had turned off yourself (${reopened.join(', ')}); restored the previous file`)
    }
  } catch (error) {
    if (error instanceof Failure && /turn back on/.test(error.message)) throw error
    warn(`could not re-read the composed config after uninstalling (${error.message}); only managed entries were removed`)
  }
  removeState(dir)
  return { removed: result.removed, edited: result.edited, cleaned: result.markersRemoved, saved }
}
