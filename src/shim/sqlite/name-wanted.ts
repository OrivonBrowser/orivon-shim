// Windows puts no file in the place of one that is open. A page that holds a database whole commits so (page-database-files.ts),
// so whoever has the database open gives it back when asked here, and opens it again, by its name, at its next call. Asked over a
// channel of the site: a page that blocks can still post, and a realm hears it at its next turn. On other systems nothing is
// asked and nobody listens. A leaf: the kernel of the site's programs has it too.

import { onWindows } from '../fs/host-system.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'

/** Runs `listener` with the path of each database whose name is wanted, until what is answered is closed. */
export function hearsWanted (listener: (path: string) => void): OriginChannel<string> | undefined {
  if (!onWindows() || typeof BroadcastChannel === 'undefined') return undefined
  const channel = originChannel<string>('orivon.sqlite.name-wanted')
  channel.onmessage = ({ data }) => { listener(data) }
  return channel
}

let asks: OriginChannel<string> | undefined

/** Opens the way to ask by, some time before it is used: this realm hears only at its next turn who listens outside its partition. */
export function mayWantNames (): void { asks ??= hearsWanted(() => {}) }

/** Asks every other realm that has the database at `path` open to give it back. */
export function wantName (path: string): void { asks?.postMessage(path) }

/** A commit that found its database open elsewhere for as long as it could wait. Nothing was changed: SQLite is told that the database is locked. */
export class NameHeld extends Error {
  readonly code = 'EBUSY'
}
