// The lock folder's protocol (lock-protocol.ts) for a realm whose file calls block: each step is done when its call answers.

import type { SqliteFile, SqliteFiles } from './files.js'
import { pause } from './lock-timing.js'
import { FolderProtocol, type Step } from './lock-protocol.js'
import { webLocks } from './realm-lock.js'
import { hasEnded, lastCallsLeft, ownRealm } from './realm-presence.js'

export { takenOver } from './lock-protocol.js'

/** Runs a step to its end: what a call answered is its value already, and what it threw went to the step as it was made. */
function now<T> (step: Step<T>): T {
  let at = step.next()
  while (at.done !== true) at = step.next(at.value)
  return at.value
}

const joined = new Set<FolderLock>()
let exitHooked = false

/** A realm that ends on its own lets go of what it holds, as a process that exits does. */
function hookExit (): void {
  if (exitHooked) return
  exitHooked = true
  // A page that reloads or closes lets go too, after its posted writes are settled (fs/sync-agent.ts heard it first): a
  // journal it leaves is played back by the next opener. One kept for going back keeps its lock.
  const page = globalThis as unknown as { document?: unknown, addEventListener?: (name: string, listener: (event: { persisted?: boolean }) => void) => void }
  if (page.document !== undefined) page.addEventListener?.('pagehide', (event) => { if (event.persisted !== true) for (const lock of [...joined]) lock.leave() })
  const host = (globalThis as unknown as { process?: { once?: (event: string, listener: () => void) => void } }).process
  host?.once?.('exit', () => { for (const lock of [...joined]) lock.leave() })
}

export class FolderLock {
  readonly #folder: FolderProtocol

  constructor (files: SqliteFiles, database: string, keptOut: () => void) {
    this.#folder = new FolderProtocol({
      files: files as SqliteFiles & { open (path: string, mode: 'read' | 'readwrite' | 'create', ofLock: true): SqliteFile },
      pause,
      run: (step) => { try { now(step()) } catch { /* the file calls are gone */ } },
      own: ownRealm,
      hasEnded,
      lastCallsLeft,
      locks: webLocks,
      joined: () => { hookExit(); joined.add(this) },
      left: () => { joined.delete(this) },
      keptOut
    }, database)
  }

  get active (): boolean { return this.#folder.active }
  get current (): boolean { return this.#folder.current }
  get company (): boolean { return this.#folder.company }
  get deadline (): number { return this.#folder.deadline }

  asWriter (make: () => void): void { now(this.#folder.asWriter(make)) }
  share (): false | { readonly changed: boolean, readonly replaced: boolean, readonly moved: boolean } { return now(this.#folder.share()) }
  ended (): boolean { return now(this.#folder.ended()) }
  moved (): boolean { return now(this.#folder.moved()) }
  replaced (): void { now(this.#folder.replaced()) }
  forget (): void { now(this.#folder.forget()) }
  unshare (): void { now(this.#folder.unshare()) }
  reserve (reserved: boolean): boolean { return now(this.#folder.reserve(reserved)) }
  exclude (graceMs?: number): boolean { return now(this.#folder.exclude(graceMs)) }
  admit (): void { now(this.#folder.admit()) }
  hold (): void { now(this.#folder.hold()) }
  hasCompany (): boolean { return now(this.#folder.hasCompany()) }
  alone (): boolean { return now(this.#folder.alone()) }
  unreserve (): void { now(this.#folder.unreserve()) }
  reservedElsewhere (): boolean { return now(this.#folder.reservedElsewhere()) }
  /** Asked before every write under the lock: most often nothing has to be looked at. */
  verify (): boolean { return this.#folder.fresh || now(this.#folder.verify()) }
  leave (): void { now(this.#folder.leave()) }
}
