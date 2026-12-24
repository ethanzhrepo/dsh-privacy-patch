// File writes that keep permissions, follow symlinks, and never leave a half-written file.
import { randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** Permission bits of an existing file, or 0600 for a new one. */
function modeOf(file) {
  return existsSync(file) ? statSync(file).mode & 0o777 : 0o600
}

/** The file to actually write: a symlinked patch file is written through to its target, keeping the link. */
function target(file) {
  return existsSync(file) && lstatSync(file).isSymbolicLink() ? realpathSync(file) : file
}

/** Replace a file atomically, keeping its permission bits. */
export function writeAtomic(file, text, mode) {
  const real = target(file)
  const bits = mode ?? modeOf(real)
  const tmp = join(dirname(real), `.${basename(real)}.dsh-privacy-${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, text, { mode: bits, flag: 'wx' })
    chmodSync(tmp, bits)
    renameSync(tmp, real)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

/** Copy a file to `<file>.bak-dsh-privacy-<time>`, keeping its mode; keep only the newest three such backups. */
export function backup(file) {
  if (!existsSync(file)) return undefined
  const real = target(file)
  const copy = `${real}.bak-dsh-privacy-${new Date().toISOString().replace(/[:.]/g, '-')}`
  copyFileSync(real, copy)
  chmodSync(copy, modeOf(real))
  const prefix = `${basename(real)}.bak-dsh-privacy-`
  const old = readdirSync(dirname(real)).filter(n => n.startsWith(prefix)).sort().slice(0, -3)
  for (const name of old) rmSync(join(dirname(real), name), { force: true })
  return copy
}

/** Install record next to the profile patch: tier, dsh version, and which target rows the user had already disabled. */
const STATE = '.dsh-privacy.json'

export function readState(dir) {
  const file = join(dir, STATE)
  if (!existsSync(file)) return undefined
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

export function writeState(dir, state) {
  writeAtomic(join(dir, STATE), JSON.stringify(state, null, 2) + '\n', 0o600)
}

export function removeState(dir) {
  rmSync(join(dir, STATE), { force: true })
}
