// The mode `chmod` sets and the one a file or folder is made with. The disk holds what it takes of a `chmod` (the owner can
// still read and write, and search a folder) and `stat` says it; the store (records.ts) keeps any other, the mode a file is
// made with wherever the disk made it with another (the system's umask), and everything on a browser whose `stat` says no
// mode. A kept mode wins over the disk's. With neither a file reads 0o644 and a folder 0o755, as Node's do under the usual
// umask 0o022, so an app that asks for none pays nothing.

import { keyOf } from './store-keys.js'
import { onlyRepeats, recordOf, setRecord, type FileRecord } from './records.js'
import { onWindows } from './host-system.js'

export const FILE_MODE = 0o644
export const FOLDER_MODE = 0o755
const PERMISSIONS = 0o7777

const number = (mode: unknown): number => typeof mode === 'string' ? parseInt(mode, 8) : mode as number

function umask (): number {
  const mask = (globalThis as { process?: { umask?: () => unknown } }).process?.umask?.()
  return typeof mask === 'number' ? mask : 0o022
}

/** The mode a file or folder reads with when nothing says otherwise. */
export const usualMode = (directory: boolean): number => directory ? FOLDER_MODE : FILE_MODE

/**
 * The mode the app asked a new file or folder to have, less the umask, or `undefined` where it asked for none. Node passes
 * 0o666 (a folder 0o777) where the app gave none.
 */
export function creationMode (mode: unknown, directory: boolean): number | undefined {
  if (mode === undefined || mode === null) return undefined
  const asked = number(mode)
  if (!Number.isInteger(asked) || asked === (directory ? 0o777 : 0o666)) return undefined
  return asked & ~umask() & PERMISSIONS
}

/**
 * The mode of a file or folder just made; its birth time is now. The usual mode is kept by nothing where `disk`, a stat of
 * what was made, answers it too.
 */
export function keepNewMode (identity: string, mode: number, disk?: { readonly mode?: number | undefined }, directory = false): void {
  if (mode === usualMode(directory) && (diskModeOf(disk) ?? mode) === mode) return
  setRecord(keyOf(identity), { mode, birthtimeMs: Date.now() })
}

/** What the disk says of a stat's mode: nothing where the system has no permission bits and answers 0o666 whatever was set. */
export function diskModeOf (stat: { readonly mode?: number | undefined } | undefined): number | undefined {
  return onWindows() ? undefined : stat?.mode
}

/** The bits `chmod` asks for. */
export const modeBits = (mode: unknown): number => number(mode) & PERMISSIONS

/**
 * `chmod` of what a stat found, `written` being the stat after the disk was asked for it: the mode is kept where the disk
 * does not say it, and the change time is now. The usual mode of a path with no record is kept by nothing.
 */
export function changeMode (identity: string, stat: { isDirectory: boolean, mtimeMs: number, mode?: number | undefined }, mode: unknown, written: { mtimeMs: number, mode?: number | undefined } = stat): void {
  const key = keyOf(identity)
  const record = recordOf(key)
  const bits = modeBits(mode)
  const held = diskModeOf(written)
  const usual = stat.isDirectory ? FOLDER_MODE : FILE_MODE
  if (record === undefined && bits === usual && (held === undefined || held === bits)) return
  const { mode: _replaced, ...rest } = record ?? {}
  const next: FileRecord = { ...rest, ...(held === bits ? {} : { mode: bits }), birthtimeMs: record?.birthtimeMs ?? stat.mtimeMs, ctimeMs: Date.now() }
  setRecord(key, onlyRepeats(next, written.mtimeMs) ? null : next)
}

/** `access`'s R_OK, W_OK and X_OK, as Node answers a normal user that owns the file: by the owner bits of its mode. */
export function permits (wanted: number, identity: string, stat: { readonly isDirectory: boolean, readonly mode?: number | undefined }): boolean {
  return (wanted & ~(modeOf(identity, stat.isDirectory, stat) >> 6)) === 0
}

/** The mode `stat` answers for `identity`, whose disk stat is `stat`. */
export function modeOf (identity: string, directory: boolean, stat?: { readonly mode?: number | undefined }): number {
  return (identity === '' ? undefined : recordOf(keyOf(identity))?.mode) ?? diskModeOf(stat) ?? (directory ? FOLDER_MODE : FILE_MODE)
}
