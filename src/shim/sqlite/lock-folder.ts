// The lock between realms (threads, forked children): a folder `<database>.lock`
// made by `mkdir` without `recursive`, which only one caller wins, as SQLite's
// own `unix-dotfile` VFS does. The holder names itself with a folder inside it,
// and beats by rewriting a file there. A holder is taken for dead when its
// beat is older than `staleMs`, or sooner when its Web Lock was seen held and
// then came free. README.md, Locks, says what that leaves different from Node.

import type { SqliteFiles } from './files.js'
import { lockTiming, pause } from './lock-timing.js'

const WANT = 'want-'
const POLL_MS = [2, 5, 10, 20, 25]

const holderName = (id: string): string => `orivon-sqlite-holder:${id}`

function randomId (): string {
  return [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

interface Locks {
  request (name: string, callback: (lock: unknown) => unknown): Promise<unknown>
  request (name: string, options: { mode: 'shared', ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>
}

const webLocks = (): Locks | undefined => (globalThis as unknown as { navigator?: { locks?: Locks } }).navigator?.locks ?? undefined

let self: string | undefined

/** This realm's holder name. Its Web Lock is held until the realm ends, so another realm can see that it did. */
function holderId (): string {
  if (self === undefined) {
    self = randomId()
    void webLocks()?.request(holderName(self), async () => await new Promise(() => {}))?.catch(() => {})
  }
  return self
}

const held = new Set<FolderLock>()
let exitHooked = false

/** A realm that ends on its own lets go of what it holds, as a process that exits does. */
function hookExit (): void {
  if (exitHooked) return
  exitHooked = true
  // A page that reloads or closes lets go too, after its posted writes are settled (fs/sync-agent.ts heard it first): a
  // journal it leaves is played back by the next opener. One kept for going back keeps its lock.
  const page = globalThis as unknown as { document?: unknown, addEventListener?: (name: string, listener: (event: { persisted?: boolean }) => void) => void }
  if (page.document !== undefined) page.addEventListener?.('pagehide', (event) => { if (event.persisted !== true) for (const lock of [...held]) lock.release() })
  const host = (globalThis as unknown as { process?: { once?: (event: string, listener: () => void) => void } }).process
  host?.once?.('exit', () => { for (const lock of [...held]) lock.release() })
}

export class FolderLock {
  readonly #files: SqliteFiles
  readonly #folder: string
  #held = false
  #beaten = 0
  #looked = 0
  #timer: ReturnType<typeof setInterval> | undefined
  readonly #seenAlive = new Set<string>()
  #probing = false

  constructor (files: SqliteFiles, database: string) {
    this.#files = files
    this.#folder = `${database}.lock`
  }

  get held (): boolean {
    return this.#held
  }

  #mark (id: string): string {
    return `${this.#folder}/${id}`
  }

  /** Takes the folder. Unless this is the busy handler trying again, another realm's short hold is waited out first. */
  acquire (retry: boolean): boolean {
    hookExit()
    if (this.#try()) return true
    if (!retry) {
      const until = performance.now() + lockTiming.graceMs
      for (let turn = 0; performance.now() < until; turn++) {
        pause(POLL_MS[Math.min(turn, POLL_MS.length - 1)] as number)
        if (this.#try()) return true
      }
    }
    return false
  }

  #try (): boolean {
    const id = holderId()
    if (!this.#files.makeFolder(this.#folder)) {
      if (!this.#clearIfDead()) return false
      if (!this.#files.makeFolder(this.#folder)) return false
    }
    this.#files.makeFolder(this.#mark(id))
    this.#held = true
    this.#beaten = this.#looked = performance.now()
    held.add(this)
    this.#timer = setInterval(() => { this.verify(true) }, Math.max(lockTiming.staleMs / 4, 1))
    ;(this.#timer as unknown as { unref?: () => void }).unref?.()
    return true
  }

  /** Asks the holder to give the folder up, and clears it when the holder is dead. */
  #clearIfDead (): boolean {
    let names: readonly string[]
    try {
      names = this.#files.list(this.#folder)
    } catch {
      return true // Gone while we looked.
    }
    const holder = names.find((name) => !name.startsWith(WANT))
    if (holder === undefined) {
      // Made and never marked, or half released: only its age tells.
      const modified = this.#files.modified(this.#folder)
      if (modified === undefined) return true
      return Date.now() - modified > lockTiming.staleMs && this.#remove()
    }
    const mark = this.#mark(holder)
    if (this.#stale(`${mark}/beat`, mark)) return this.#clear(holder)
    this.#probe(holder)
    const wanted = `${WANT}${holderId()}`
    if (!names.includes(wanted)) {
      try { this.#files.touch(`${this.#folder}/${wanted}`) } catch { /* released meanwhile */ }
    }
    return false
  }

  #stale (path: string, fallback?: string): boolean {
    const modified = this.#files.modified(path) ?? (fallback === undefined ? undefined : this.#files.modified(fallback))
    return modified === undefined || Date.now() - modified > lockTiming.staleMs
  }

  /** Removing the holder's own mark succeeds for one caller only, so two that judge one holder dead cannot remove each other's lock. */
  #clear (holder: string): boolean {
    try {
      this.#files.removeFolder(this.#mark(holder))
    } catch {
      return false
    }
    return this.#remove()
  }

  #remove (): boolean {
    try {
      this.#files.removeFolder(this.#folder)
      return true
    } catch {
      return false
    }
  }

  /**
   * A holder whose Web Lock was once seen held, and is free now, has died. One never seen held may belong to
   * another lock manager, and only its beat judges it. The answer arrives on a later turn of the event loop.
   * Shared, so that two realms looking at once do not take each other for the holder.
   */
  #probe (holder: string): void {
    const locks = webLocks()
    if (locks === undefined || this.#probing) return
    this.#probing = true
    void locks.request(holderName(holder), { mode: 'shared', ifAvailable: true }, (lock) => {
      this.#probing = false
      if (lock === null) this.#seenAlive.add(holder)
      else if (this.#seenAlive.delete(holder)) {
        try { this.#clear(holder) } catch { /* no file calls left here */ }
      }
    }).catch(() => { this.#probing = false })
  }

  /**
   * False when the folder was taken from this realm, which only a holder silent for `staleMs` can be: what it
   * read may be stale, so it must write nothing. Beats when a quarter of that has passed.
   */
  verify (now = false): boolean {
    if (!this.#held) return false
    if (!now && performance.now() - this.#beaten <= lockTiming.staleMs / 4) return true
    const mark = this.#mark(holderId())
    try {
      if (this.#files.modified(mark) === undefined) { this.#forget(); return false }
      this.#files.touch(`${mark}/beat`)
      this.#beaten = performance.now()
    } catch {
      this.#forget()
      return false
    }
    return true
  }

  /** Whether another realm asked for the folder, asked at most every `lookMs`. */
  wanted (): boolean {
    if (performance.now() - this.#looked < lockTiming.lookMs) return false
    this.#looked = performance.now()
    try {
      return this.#files.list(this.#folder).some((name) => name.startsWith(WANT))
    } catch {
      return false
    }
  }

  /** Gives the folder to the realm that asked: released, and left free until it is taken or a moment passes. */
  yield (): void {
    this.release()
    for (let waited = 0; waited < lockTiming.lookMs && this.#files.modified(this.#folder) === undefined; waited += 5) pause(5)
  }

  release (): void {
    if (!this.#held) return
    // A folder taken from this realm is another's now, and is left alone.
    const mine = this.verify()
    this.#forget()
    if (mine) this.#remove()
  }

  #forget (): void {
    this.#held = false
    held.delete(this)
    clearInterval(this.#timer)
  }
}
