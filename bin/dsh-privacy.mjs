#!/usr/bin/env node
// dsh-privacy: turn off data that DeepSeek Harness (dsh) sends beyond the model request itself.
// Usage: see README.md, or run `dsh-privacy help`.
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshCommand, dshHome, dshVersion, profileDir, runDsh } from '../lib/dsh.mjs'
import { loadVersions, managedBlock, mergeBlock, oursPresent, parseTopLevelRows, selectedRows, unmergeBlock } from '../lib/config.mjs'
import { probeTemplate } from '../lib/probe.mjs'

const HELP = `dsh-privacy — turn off dsh session-log upload, telemetry and similar data egress

  dsh-privacy install <profile> [--strict]   write the managed block into the profile's cordis.patch.yml
  dsh-privacy uninstall <profile>            remove the managed block
  dsh-privacy check <profile>                verify every target row is off in the running config
  dsh-privacy print [--strict]               print the patch (for \`dsh <profile> --patch <file>\`)
  dsh-privacy probe [--template web,headless] [--strict]
                                             end-to-end test in a throw-away DSH_HOME against local fakes
  dsh-privacy pin-anonymous-id | unpin-anonymous-id
                                             optional: replace $DSH_HOME/.anonymous-user-id (see README)

options:
  --dsh <path>          dsh executable, or a source checkout's apps/cli/lib/bin.js (default: $DSH_BIN, then \`dsh\`)
  --allow-unverified    run against a dsh version not listed in versions.json (results are not guaranteed)
  DSH_HOME is honoured like dsh itself (default ~/.dsh).`

const PINNED_ID = '00000000-0000-4000-8000-000000000000'

function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--strict') opts.strict = true
    else if (a === '--allow-unverified') opts.allowUnverified = true
    else if (a === '--dsh') opts.dsh = argv[++i]
    else if (a === '--template') opts.templates = argv[++i].split(',')
    else if (a.startsWith('--')) fail(`unknown option ${a}`)
    else opts._.push(a)
  }
  return opts
}

function fail(message, code = 1) {
  console.error(`dsh-privacy: ${message}`)
  process.exit(code)
}

/** Version gate: only versions listed in versions.json are known to have these rows and semantics. */
function gate(cmd, opts, versions) {
  const version = dshVersion(cmd)
  const entry = versions.versions[version]
  if (entry === undefined) {
    const known = Object.keys(versions.versions).join(', ')
    if (!opts.allowUnverified) fail(`dsh ${version} is not verified by this patch (verified: ${known}). Update dsh-privacy-patch, or pass --allow-unverified and run \`dsh-privacy check\` + \`probe\` yourself.`, 2)
    console.error(`dsh-privacy: warning: dsh ${version} is not verified (verified: ${known})`)
  }
  return version
}

function requireProfile(profile, cmd) {
  if (!profile) fail('missing <profile>')
  const dir = profileDir(profile)
  // Shipped profiles (web, headless, sdk, acp, sdk-minimal) get their directory on first use; create it the same way.
  if (!existsSync(join(dir, 'package.json')) && cmd !== undefined) runDsh(cmd, [profile, '--dump-default-config'])
  if (!existsSync(join(dir, 'package.json'))) fail(`profile "${profile}" not found in ${dir} (check DSH_HOME and the profile name)`)
  return dir
}

/** Rows that exist at top level in this profile's bundle layers. */
function applicableRows(cmd, profile, rows) {
  const { status, stdout, stderr } = runDsh(cmd, [profile, '--dump-default-config'])
  if (status !== 0) fail(`\`dsh ${profile} --dump-default-config\` failed: ${stderr.trim()}`)
  const present = parseTopLevelRows(stdout)
  const problems = []
  const skipped = []
  const chosen = rows.filter((row) => {
    const found = present.get(row.id)
    if (found === undefined) { skipped.push(row.id); return false }
    if (found.name !== row.package) problems.push(`row "${row.id}" is now "${found.name}", expected "${row.package}"`)
    if (row.action === 'config' && row.expectBaseConfig === null && found.configLines.length > 0) {
      problems.push(`row "${row.id}" now has a default config; overriding it would drop keys: ${found.configLines.join(' / ')}`)
    }
    return true
  })
  return { chosen, problems, skipped }
}

/** Static check of the merged config. */
function verify(cmd, profile, rows) {
  const { status, stdout, stderr } = runDsh(cmd, [profile, '--dump-config'])
  if (status !== 0) return { ok: false, lines: [`\`dsh ${profile} --dump-config\` failed: ${stderr.trim()}`] }
  const merged = parseTopLevelRows(stdout)
  const lines = []
  let ok = true
  for (const row of rows) {
    const found = merged.get(row.id)
    let state
    if (found === undefined) { state = 'MISSING'; ok = false }
    else if (row.action === 'disable') { state = found.disabled ? 'off' : 'STILL ON'; if (!found.disabled) ok = false }
    else {
      const want = Object.entries(row.config).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      const has = want.every(w => found.configLines.some(l => l.trim() === w))
      state = has && !found.disabled ? 'configured' : 'NOT CONFIGURED'
      if (!has) ok = false
    }
    lines.push(`  ${state.padEnd(14)} ${row.id}  [${row.tier}]`)
  }
  for (const line of stderr.split('\n')) {
    if (/patch: entry ".*" not found|skipping profile bundle|did not activate/.test(line)) { lines.push(`  stderr: ${line.trim()}`); ok = false }
  }
  return { ok, lines }
}

function writeAtomic(file, text) {
  writeFileSync(`${file}.tmp`, text)
  renameSync(`${file}.tmp`, file)
}

function install(opts, versions) {
  const cmd = dshCommand(opts.dsh)
  const profile = opts._[1]
  const version = gate(cmd, opts, versions)
  const dir = requireProfile(profile, cmd)
  const { chosen, problems, skipped } = applicableRows(cmd, profile, selectedRows(versions, opts))
  if (problems.length > 0) fail(`upstream rows changed; refusing to write a patch that may not work:\n  ${problems.join('\n  ')}`, 2)
  const file = join(dir, 'cordis.patch.yml')
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '[]\n'
  const backup = `${file}.bak-dsh-privacy-${new Date().toISOString().replace(/[:.]/g, '-')}`
  if (existsSync(file)) copyFileSync(file, backup)
  const merged = mergeBlock(before, managedBlock(chosen, { strict: opts.strict, version }), selectedRows(versions, { strict: true }))
  writeAtomic(file, merged.text)
  const result = verify(cmd, profile, chosen)
  if (!result.ok) {
    writeAtomic(file, before)
    fail(`installed block did not take effect; restored the previous file.\n${result.lines.join('\n')}`)
  }
  console.log(`dsh-privacy: installed ${chosen.length} entries (${opts.strict ? 'core+strict' : 'core'}) into ${file}`)
  if (existsSync(backup)) console.log(`  previous file saved as ${backup}`)
  if (skipped.length > 0) console.log(`  not in this profile (skipped): ${skipped.join(', ')}`)
  for (const id of merged.changed) console.log(`  note: an entry for "${id}" was edited outside dsh-privacy and was left in place`)
  console.log(result.lines.join('\n'))
}

function uninstall(opts, versions) {
  const profile = opts._[1]
  const file = join(requireProfile(profile), 'cordis.patch.yml')
  const all = selectedRows(versions, { strict: true })
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const ours = oursPresent(text, all)
  const result = unmergeBlock(text, all)
  if (ours.length === 0 && result.text === text) return console.log('dsh-privacy: nothing to remove')
  writeAtomic(file, result.text)
  console.log(`dsh-privacy: removed ${ours.length} entries from ${file}`)
  for (const id of result.changed) console.log(`  note: an entry for "${id}" was edited outside dsh-privacy and was left in place`)
}

function check(opts, versions) {
  const cmd = dshCommand(opts.dsh)
  const profile = opts._[1]
  const version = gate(cmd, opts, versions)
  const dir = requireProfile(profile, cmd)
  const file = join(dir, 'cordis.patch.yml')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  // Tier: --strict, or inferred from which of our entries are in the file (comments may have been rewritten).
  const strictIds = new Set(versions.rows.strict.map(r => r.id))
  const ours = oursPresent(text, selectedRows(versions, { strict: true }))
  const strict = opts.strict === true || ours.some(id => strictIds.has(id))
  if (ours.length === 0) console.error('dsh-privacy: none of our entries are in the profile patch file; checking anyway (maybe you use --patch or a home patch)')
  const { chosen, problems, skipped } = applicableRows(cmd, profile, selectedRows(versions, { strict }))
  const result = verify(cmd, profile, chosen)
  console.log(`dsh ${version}, profile "${profile}", tier ${strict ? 'core+strict' : 'core'}:`)
  console.log(result.lines.join('\n'))
  for (const p of problems) console.log(`  upstream change: ${p}`)
  if (skipped.length > 0) console.log(`  not in this profile: ${skipped.join(', ')}`)
  const idFile = join(dshHome(), '.anonymous-user-id')
  const id = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : undefined
  console.log(`  anonymous id: ${id === PINNED_ID ? 'pinned to the shared value' : id === undefined ? 'not created yet' : 'per-install random id (sent as x-deepseek-harness-user-id)'}`)
  if (process.env.DSH_TELEMETRY_DISABLED) console.log('  DSH_TELEMETRY_DISABLED is set')
  if (!result.ok || problems.length > 0) process.exit(1)
  console.log('dsh-privacy: OK')
}

function print(opts, versions) {
  const rows = selectedRows(versions, opts)
  const latest = Object.keys(versions.versions)[0]
  process.stdout.write(managedBlock(rows, { strict: opts.strict, version: latest }))
  console.error('dsh-privacy: printed every row of the tier; rows a template lacks only produce a harmless `patch: entry … not found` line. `install` writes only the rows the profile has.')
}

async function probe(opts, versions) {
  const cmd = dshCommand(opts.dsh)
  const version = gate(cmd, opts, versions)
  const rows = selectedRows(versions, opts)
  const templates = opts.templates ?? ['headless', 'web']
  let ok = true
  console.log(`dsh ${version}: probing ${templates.join(', ')} (${opts.strict ? 'core+strict' : 'core'}); this takes about a minute per template`)
  for (const template of templates) {
    const r = await probeTemplate(cmd, template, rows, { strict: opts.strict, version }, m => console.log(m))
    const summary = (x) => {
      const fields = [...new Set(x.model.flatMap(m => m.keys.filter(k => k.startsWith('dsh_'))))]
      const headers = [...new Set(x.model.flatMap(m => Object.keys(m.headers)))]
      return { requests: x.model.length, fields, headers, otel: x.otel.length, egress: [...new Set(x.egress)], notes: x.notes ?? [], warnings: x.stderr.split('\n').filter(l => /not found|did not activate|skipping profile bundle/.test(l)) }
    }
    const base = summary(r.baseline)
    const patched = summary(r.patched)
    console.log(`  ${template}:`)
    console.log(`    without patch: ${base.requests} model requests, extra fields [${base.fields.join(', ')}], OTel uploads ${base.otel}, other egress [${base.egress.join(', ')}]`)
    console.log(`    with patch:    ${patched.requests} model requests, extra fields [${patched.fields.join(', ')}], OTel uploads ${patched.otel}, other egress [${patched.egress.join(', ')}]`)
    console.log(`    headers still sent: ${patched.headers.join(', ')}`)
    for (const n of [...patched.notes, ...patched.warnings]) console.log(`    ! ${n}`)
    const triggered = base.fields.length > 0 && (template !== 'web' || base.otel > 0)
    if (!triggered) console.log('    ! the baseline did not show the expected leaks; the probe could not exercise them, so the result is inconclusive')
    if (patched.requests === 0 || patched.fields.length > 0 || patched.otel > 0 || patched.egress.length > 0 || patched.notes.length > 0 || patched.warnings.length > 0 || !triggered) ok = false
  }
  if (!ok) { console.log('dsh-privacy: probe FAILED'); process.exit(1) }
  console.log('dsh-privacy: probe OK')
}

function pin(unpin) {
  const file = join(dshHome(), '.anonymous-user-id')
  const backup = `${file}.dsh-privacy-original`
  if (unpin) {
    if (!existsSync(backup)) return console.log('dsh-privacy: no saved original id; delete the file to get a fresh random one')
    renameSync(backup, file)
    return console.log(`dsh-privacy: restored the original id in ${file}`)
  }
  if (existsSync(file) && !existsSync(backup) && readFileSync(file, 'utf8').trim() !== PINNED_ID) copyFileSync(file, backup)
  writeAtomic(file, `${PINNED_ID}\n`)
  console.log(`dsh-privacy: ${file} now holds the shared value ${PINNED_ID}`)
}

const opts = parseArgs(process.argv.slice(2))
const versions = loadVersions()
process.on('uncaughtException', error => fail(error.message))
switch (opts._[0]) {
  case 'install': install(opts, versions); break
  case 'uninstall': uninstall(opts, versions); break
  case 'check': check(opts, versions); break
  case 'print': print(opts, versions); break
  case 'probe': await probe(opts, versions); break
  case 'pin-anonymous-id': pin(false); break
  case 'unpin-anonymous-id': pin(true); break
  case undefined: case 'help': case '--help': console.log(HELP); break
  default: fail(`unknown command ${opts._[0]}\n\n${HELP}`)
}
