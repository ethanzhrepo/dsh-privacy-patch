#!/usr/bin/env node
// dsh-privacy: turn off data that DeepSeek Harness (dsh) sends beyond the model request itself.
// Usage: see README.md, or run `dsh-privacy help`.
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dshCommand, dshHome } from '../lib/dsh.mjs'
import { loadVersions, managedBlock } from '../lib/config.mjs'
import { writeAtomic } from '../lib/files.mjs'
import { Failure, check, install, uninstall } from '../lib/ops.mjs'
import { probe } from '../lib/probe.mjs'

const HELP = `dsh-privacy — turn off dsh session-log upload, telemetry and similar data egress

  dsh-privacy install <profile> [--strict]   turn the uploads off in that profile (verified on dsh's composed config)
  dsh-privacy check <profile> [--strict]     verify, after every dsh upgrade
  dsh-privacy uninstall <profile>            remove only what this tool wrote
  dsh-privacy probe [--strict] [--template headless,web]
                                             end-to-end test in a throw-away directory against local fakes
  dsh-privacy print [--strict]               print a patch file for \`dsh --patch <file>\` (no version check)
  dsh-privacy pin-anonymous-id | unpin-anonymous-id
                                             optional: replace $DSH_HOME/.anonymous-user-id with a shared value

options:
  --dsh <path>          dsh executable, or a source checkout's apps/cli/lib/bin.js (default: $DSH_BIN, then \`dsh\`)
  --allow-unverified    run against a dsh version not listed in versions.json
DSH_HOME is honoured like dsh itself (default ~/.dsh).`

const PINNED_ID = '00000000-0000-4000-8000-000000000000'
const RESTART = 'dsh processes that are already running keep their old settings: restart them.'

function fail(message, code = 1) {
  console.error(`dsh-privacy: ${message}`)
  process.exit(code)
}
process.on('uncaughtException', error => fail(error.message, error instanceof Failure ? error.code : 1))

function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) fail(`${a} needs a value`)
      return v
    }
    if (a === '--strict') opts.strict = true
    else if (a === '--allow-unverified') opts.allowUnverified = true
    else if (a === '--dsh') opts.dsh = value()
    else if (a === '--template') opts.templates = value().split(',').filter(Boolean)
    else if (a === '-h') opts._.push('--help')
    else if (a.startsWith('--')) fail(`unknown option ${a}`)
    else opts._.push(a)
  }
  return opts
}

const warn = message => console.error(`dsh-privacy: warning: ${message}`)

function needProfile(opts) {
  if (opts._[1] === undefined) fail('missing <profile>')
  return opts._[1]
}

function doInstall(opts, versions) {
  const profile = needProfile(opts)
  const r = install(dshCommand(opts.dsh), profile, process.env, versions, { strict: opts.strict === true, allowUnverified: opts.allowUnverified, warn })
  if (r.entries.length === 0) console.log(`dsh-privacy: no target rows to patch in profile "${profile}"`)
  else console.log(`dsh-privacy: installed ${r.entries.length} entries (${opts.strict ? 'core+strict' : 'core'}) into ${r.file}`)
  if (r.saved) console.log(`  previous file saved as ${r.saved}`)
  for (const id of r.edited) console.log(`  note: an earlier "${id}" entry was edited outside dsh-privacy; it was left in place`)
  console.log(r.after.lines.join('\n'))
  console.log(`dsh-privacy: OK. ${RESTART}`)
}

function doCheck(opts, versions) {
  const profile = needProfile(opts)
  const r = check(dshCommand(opts.dsh), profile, process.env, versions, { strict: opts.strict === true, allowUnverified: opts.allowUnverified, warn })
  console.log(`dsh ${r.version}, profile "${profile}", tier ${r.strict ? 'core+strict' : 'core'}:`)
  console.log(r.lines.join('\n'))
  if (r.state === undefined) console.log('  no install record in this profile (checked the tier given on the command line)')
  const idFile = join(dshHome(), '.anonymous-user-id')
  const id = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : undefined
  console.log(`  anonymous id: ${id === PINNED_ID ? 'pinned to the shared value' : id === undefined ? 'not created yet' : 'per-install random id (sent as a request header)'}`)
  console.log('  note: settings passed with `dsh --patch` at launch are not visible to this check')
  if (!r.ok) fail('NOT protected: see the lines above')
  console.log('dsh-privacy: OK')
}

function doUninstall(opts, versions) {
  const profile = needProfile(opts)
  const r = uninstall(dshCommand(opts.dsh), profile, process.env, versions, { warn })
  if (r.removed.length === 0 && r.edited.length === 0 && !r.cleaned) return console.log('dsh-privacy: nothing of ours in this profile')
  console.log(`dsh-privacy: removed ${r.removed.length} entries${r.saved ? `; previous file saved as ${r.saved}` : ''}`)
  for (const id of r.edited) console.log(`  note: the "${id}" entry was edited outside dsh-privacy; it was left in place`)
  console.log(`dsh-privacy: ${RESTART}`)
}

function doPrint(opts, versions) {
  const rows = [...versions.rows.core, ...(opts.strict ? versions.rows.strict : [])]
  const latest = Object.keys(versions.versions)[0]
  process.stdout.write(managedBlock(rows.map(r => ({ id: r.id, action: r.action, config: r.config })), { strict: opts.strict, version: latest }))
  console.error('dsh-privacy: printed the default row ids. Without `install` there is no version check and no verification; profiles that lack some rows print a harmless `patch: entry … not found`.')
}

function pin(unpin) {
  const file = join(dshHome(), '.anonymous-user-id')
  const original = `${file}.dsh-privacy-original`
  if (unpin) {
    if (!existsSync(original)) return console.log('dsh-privacy: no saved original id; delete the file to get a fresh random one')
    renameSync(original, file)
    return console.log(`dsh-privacy: restored the original id in ${file}`)
  }
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && !existsSync(original) && readFileSync(file, 'utf8').trim() !== PINNED_ID) writeAtomic(original, readFileSync(file, 'utf8'))
  writeAtomic(file, `${PINNED_ID}\n`)
  console.log(`dsh-privacy: ${file} now holds the shared value ${PINNED_ID}`)
}

const opts = parseArgs(process.argv.slice(2))
const versions = loadVersions()
switch (opts._[0]) {
  case 'install': doInstall(opts, versions); break
  case 'check': doCheck(opts, versions); break
  case 'uninstall': doUninstall(opts, versions); break
  case 'print': doPrint(opts, versions); break
  case 'probe': if (!(await probe(dshCommand(opts.dsh), versions, opts))) process.exit(1); break
  case 'pin-anonymous-id': pin(false); break
  case 'unpin-anonymous-id': pin(true); break
  case undefined: case 'help': case '--help': console.log(HELP); break
  default: fail(`unknown command ${opts._[0]}\n\n${HELP}`)
}
