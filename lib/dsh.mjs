// Locate and run the dsh CLI.
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The dsh command to run: `--dsh <path>` or $DSH_BIN, otherwise `dsh` on PATH.
 * A path ending in `.js` / `.mjs` (a source checkout's `apps/cli/lib/bin.js`) runs through the current node.
 */
export function dshCommand(explicit) {
  const target = explicit ?? process.env.DSH_BIN ?? 'dsh'
  return /\.(c|m)?js$/.test(target) ? [process.execPath, target] : [target]
}

/** Run dsh synchronously and capture its output. */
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

/** Start dsh in the background (used for the Web server in probes). */
export function startDsh(cmd, args, options = {}) {
  const [file, ...pre] = cmd
  return spawn(file, [...pre, ...args], { env: options.env ?? process.env, cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
}

/** The installed dsh version, e.g. `0.2.3-alpha.2`. */
export function dshVersion(cmd) {
  const { status, stdout, stderr } = runDsh(cmd, ['--version'])
  const version = stdout.trim().split(/\s+/).pop()
  if (status !== 0 || !version) throw new Error(`\`dsh --version\` failed: ${stderr.trim() || stdout.trim()}`)
  return version
}

/** $DSH_HOME, defaulting to ~/.dsh like dsh itself. */
export function dshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME !== '' ? env.DSH_HOME : join(homedir(), '.dsh')
}

/** Directory of one profile. */
export function profileDir(profile, env = process.env) {
  return join(dshHome(env), 'profiles', profile)
}
