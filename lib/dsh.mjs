// Locate and run the dsh CLI.
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * The dsh command to run: `--dsh <path>` or $DSH_BIN, otherwise `dsh` on PATH.
 * A path ending in `.js` / `.mjs` / `.cjs` (a source checkout's `apps/cli/lib/bin.js`) runs through the current node.
 */
export function dshCommand(explicit) {
  const target = explicit ?? process.env.DSH_BIN ?? 'dsh'
  return /\.(c|m)?js$/.test(target) ? [process.execPath, target] : [target]
}

/** Run dsh synchronously and capture its output. Arguments are passed as an array; no shell is involved. */
export function runDsh(cmd, args, options = {}) {
  const [file, ...pre] = cmd
  const result = spawnSync(file, [...pre, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: options.env ?? process.env,
    cwd: options.cwd,
    timeout: options.timeout ?? 120_000,
  })
  if (result.error) throw new Error(`cannot run ${cmd.join(' ')}: ${result.error.message}`)
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** Start dsh in the background (probes). */
export function startDsh(cmd, args, options = {}) {
  const [file, ...pre] = cmd
  return spawn(file, [...pre, ...args], { env: options.env ?? process.env, cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
}

/** The installed dsh version, e.g. `0.2.3-alpha.2`. */
export function dshVersion(cmd, env) {
  const { status, stdout, stderr } = runDsh(cmd, ['--version'], { env })
  const version = stdout.trim().split(/\s+/).pop()
  if (status !== 0 || !version) throw new Error(`\`dsh --version\` failed: ${stderr.trim() || stdout.trim()}`)
  return version
}

/** The composed config of a profile, as `dsh --profile <name> --dump-config` prints it. */
export function dumpConfig(cmd, profile, env, { defaults = false } = {}) {
  const r = runDsh(cmd, ['--profile', profile, defaults ? '--dump-default-config' : '--dump-config'], { env })
  if (r.status !== 0) throw new Error(`\`dsh --profile ${profile} ${defaults ? '--dump-default-config' : '--dump-config'}\` failed: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`)
  return r
}

/** Same rule as dsh's resolveProfileDir (packages/boot/app-boot/src/profile.ts). */
export function validProfileName(name) {
  return typeof name === 'string' && name !== '' && !name.includes('/') && !name.includes('\\')
    && name !== '.' && name !== '..' && name !== 'node_modules' && !name.startsWith('-')
}

/** $DSH_HOME, resolved like dsh does: a blank value falls back to ~/.dsh, and a leading `~` is expanded. */
export function dshHome(env = process.env) {
  const value = env.DSH_HOME
  const selected = value !== undefined && value.trim().length > 0 ? value : join(homedir(), '.dsh')
  return resolve(selected === '~' ? homedir() : selected.startsWith('~/') || selected.startsWith('~\\') ? join(homedir(), selected.slice(2)) : selected)
}

/** Directory of one profile. Throws on names dsh would reject. */
export function profileDir(profile, env = process.env) {
  if (!validProfileName(profile)) throw new Error(`invalid profile name ${JSON.stringify(profile)}`)
  return join(dshHome(env), 'profiles', profile)
}
