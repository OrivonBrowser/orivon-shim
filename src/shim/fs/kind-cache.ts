// Whether a path this realm has met is a file or a folder, so that a Dirent of `readdirSync` can answer without a `stat`
// (a `stat` is a call of the origin's budget). An entry's kind changes only when it is removed or renamed away, which
// notices.ts hears in this realm and tells the other realms of over a channel (../origin-channel.ts). An empty file is not remembered:
// it may be a symbolic link the shim keeps (links.ts).

import type { FileStat } from '../../contracts/handles.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'

export type Kind = 'file' | 'dir'

const CHANNEL_NAME = 'orivon.fs.kinds'
/** Past this many paths the cache is emptied: a walk of a very large tree costs its stats again. */
const MOST = 20_000

const kinds = new Map<string, Kind>()
let channel: OriginChannel<string> | undefined
let attempted = false

function open (): OriginChannel<string> | undefined {
  if (attempted) return channel
  attempted = true
  if (typeof BroadcastChannel === 'undefined') return undefined
  channel = originChannel<string>(CHANNEL_NAME)
  channel.onmessage = ({ data }) => { dropUnder(data) }
  return channel
}

/** `confined` as the cache names it: no `./`, no doubled or trailing slash. */
function key (confined: string): string {
  return confined.split('/').filter((part) => part !== '' && part !== '.').join('/')
}

function dropUnder (gone: string): void {
  if (gone === '') { kinds.clear(); return }
  kinds.delete(gone)
  const inside = `${gone}/`
  for (const name of kinds.keys()) if (name.startsWith(inside)) kinds.delete(name)
}

export function rememberKind (confined: string, kind: Kind): void {
  open()
  if (kinds.size >= MOST) kinds.clear()
  kinds.set(key(confined), kind)
}

export function rememberStat (confined: string, stat: FileStat | undefined): void {
  if (stat?.isDirectory === true) rememberKind(confined, 'dir')
  else if (stat?.isFile === true && stat.size > 0) rememberKind(confined, 'file')
}

export function kindOf (confined: string): Kind | undefined {
  return kinds.get(key(confined))
}

/** `confined`, and what was inside it, is gone or renamed away. */
export function forgetKinds (confined: string): void {
  const gone = key(confined)
  dropUnder(gone)
  open()?.postMessage(gone)
}
