// The mode `chmod` sets and the one a file or folder is made with, kept in the store (records.ts) since orivon.fs has no mode.
// Without one a file reads 0o644 and a folder 0o755, as Node's do under the usual umask 0o022, so only another mode is
// kept, and an app that asks for none pays nothing.

import { keyOf } from './store-keys.js'
import { recordOf, setRecord } from './records.js'

export const FILE_MODE = 0o644
export const FOLDER_MODE = 0o755
const PERMISSIONS = 0o7777

const number = (mode: unknown): number => typeof mode === 'string' ? parseInt(mode, 8) : mode as number

function umask (): number {
  const mask = (globalThis as { process?: { umask?: () => unknown } }).process?.umask?.()
  return typeof mask === 'number' ? mask : 0o022
}

/**
 * The mode a new file or folder is to keep, or `undefined` for the one it reads without: the `mode` of the call less the
 * umask. Node passes 0o666 (a folder 0o777) where the app gave none, which reads as the usual mode.
 */
export function creationMode (mode: unknown, directory: boolean): number | undefined {
  if (mode === undefined || mode === null) return undefined
  const asked = number(mode)
  if (!Number.isInteger(asked) || asked === (directory ? 0o777 : 0o666)) return undefined
  const kept = asked & ~umask() & PERMISSIONS
  return kept === (directory ? FOLDER_MODE : FILE_MODE) ? undefined : kept
}

/** The mode of a file or folder just made; its birth time is now. */
export function keepNewMode (identity: string, mode: number): void {
  setRecord(keyOf(identity), { mode, birthtimeMs: Date.now() })
}

/** `chmod` of what a stat found: the mode is kept, and the change time is now. The usual mode of a path with no record is kept by nothing. */
export function changeMode (identity: string, stat: { isDirectory: boolean, mtimeMs: number }, mode: unknown): void {
  const key = keyOf(identity)
  const record = recordOf(key)
  const bits = number(mode) & PERMISSIONS
  if (record === undefined && bits === (stat.isDirectory ? FOLDER_MODE : FILE_MODE)) return
  setRecord(key, { ...record, mode: bits, birthtimeMs: record?.birthtimeMs ?? stat.mtimeMs, ctimeMs: Date.now() })
}

/** `access`'s R_OK, W_OK and X_OK, as Node answers a normal user that owns the file: by the owner bits of its mode. */
export function permits (wanted: number, identity: string, directory: boolean): boolean {
  return (wanted & ~(modeOf(identity, directory) >> 6)) === 0
}

/** The mode `stat` answers for `identity`. */
export function modeOf (identity: string, directory: boolean): number {
  return (identity === '' ? undefined : recordOf(keyOf(identity))?.mode) ?? (directory ? FOLDER_MODE : FILE_MODE)
}
