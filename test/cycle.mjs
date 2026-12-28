// Integration test against a real dsh: install → check → install --strict → check → uninstall on every shipped
// profile, each in its own throw-away DSH_HOME, and the profile patch file must end up byte-identical.
// Then the setup the README recommends: patches/strict.patch.yml as the global $DSH_HOME/cordis.patch.yml must pass `check`.
// Usage: node test/cycle.mjs [--dsh <path>] [--allow-unverified]
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshCommand } from '../lib/dsh.mjs'
import { SHIPPED } from '../lib/ops.mjs'

const argv = process.argv.slice(2)
const unverified = argv.includes('--allow-unverified')
const dsh = dshCommand(argv.includes('--dsh') ? argv[argv.indexOf('--dsh') + 1] : undefined)
const cli = fileURLToPath(new URL('../bin/dsh-privacy.mjs', import.meta.url))
const strictPatch = fileURLToPath(new URL('../patches/strict.patch.yml', import.meta.url))
// Nothing here should need the network; a dead proxy makes sure nothing uses it unnoticed.
const DEAD = 'http://127.0.0.1:9'

function run([file, ...pre], args, env) {
  return new Promise((resolve) => {
    const child = spawn(file, [...pre, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', c => { output += c })
    child.stderr.on('data', c => { output += c })
    child.once('error', error => resolve({ status: -1, output: error.message }))
    child.once('close', status => resolve({ status, output }))
  })
}

async function cycle(profile) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-privacy-cycle-'))
  try {
    const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: join(home, '.dsh'), HTTPS_PROXY: DEAD, HTTP_PROXY: DEAD, https_proxy: DEAD, http_proxy: DEAD }
    mkdirSync(env.DSH_HOME)
    const patch = join(env.DSH_HOME, 'profiles', profile, 'cordis.patch.yml')
    const read = () => existsSync(patch) ? readFileSync(patch, 'utf8') : undefined
    const created = await run(dsh, ['--profile', profile, '--dump-default-config'], env)
    if (created.status !== 0) return `dsh could not create the profile:\n${created.output}`
    const before = read()
    const common = ['--dsh', dsh.at(-1), ...(unverified ? ['--allow-unverified'] : [])]
    for (const args of [['install', profile], ['check', profile], ['install', profile, '--strict'], ['check', profile]]) {
      const r = await run([process.execPath, cli], [...args, ...common], env)
      if (r.status !== 0) return `\`${args.join(' ')}\` exited ${r.status}:\n${r.output}`
    }
    const r = await run([process.execPath, cli], ['uninstall', profile, '--dsh', dsh.at(-1)], env)
    if (r.status !== 0) return `\`uninstall ${profile}\` exited ${r.status}:\n${r.output}`
    if (read() !== before) return `uninstall did not restore cordis.patch.yml:\n${read()}`
    copyFileSync(strictPatch, join(env.DSH_HOME, 'cordis.patch.yml'))
    const g = await run([process.execPath, cli], ['check', profile, '--strict', ...common], env)
    if (g.status !== 0) return `\`check\` with only the global patch file exited ${g.status}:\n${g.output}`
    return undefined
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// cua-mcp has no target rows. On an unlisted version `check` cannot know that and fails by design, so skip it there.
const profiles = [...SHIPPED].filter(p => !(unverified && p === 'cua-mcp'))
const results = await Promise.all(profiles.map(async p => [p, await cycle(p)]))
for (const [profile, problem] of results) console.log(problem === undefined ? `ok      ${profile}` : `FAILED  ${profile}: ${problem}`)
process.exit(results.some(([, problem]) => problem !== undefined) ? 1 : 0)
