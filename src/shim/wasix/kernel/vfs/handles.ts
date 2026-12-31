// The real file handles of a family. The browser holds only so many open for a site, the page's own included (100,000, or
// 64 or 1,024 in an older one), and says so with `limit`: past that the one idle longest is given back and its file is
// opened again by its path when next used. A file that cannot be opened again (removed or replaced while open) keeps its
// handle, and one that turns out to be another file (size or time unlike what the family left, with no write of the
// family's own since) answers ESTALE.
//
// Calls made from here never go through the fs queue: a use of a handle is already inside it (host.ts), and a call that
// waited for a place there to reopen one would wait for itself.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { isLasting, isLimit, retryLimited } from '../../../limit-retry.js'
import { carriedOutBefore } from '../../../worker/call-deadline.js'
import type { WasiFs } from '../../../wasi/context.js'
import { isPickedPath } from '../picked/place.js'
import { fail, isErrno } from './errno.js'
import { ask } from './host.js'
import type { Node, Nodes } from './nodes.js'
import { onWindows } from './system.js'

/** Whether a refusal is the broker's budget of calls, and not its bound on open handles. */
const isBusy = (error: unknown): boolean => String((error as { message?: unknown }).message).includes('too frequently')

export class Handles {
  /** Real handles held, those being opened included. */
  #held = 0
  /** Opens on the way, which hold a place and have nothing to give back yet. */
  #opening = 0
  #tick = 0
  readonly #all = new Set<PooledHandle>()
  /** The names files are losing now, and how many calls take each away. */
  readonly #leaving = new Map<string, number>()
  #waiting: Array<() => void> = []

  /** `most` is learned from the first refusal where none is given. */
  constructor (readonly fs: WasiFs, readonly nodes: Nodes, public most: number = Number.POSITIVE_INFINITY) {}

  /** Opens `key` with `flags`, in a place made for it. EMFILE when there is none to be had. */
  async open (key: string, flags: string): Promise<PooledHandle> {
    await this.room(false)
    this.#opening++
    try {
      const handle = new PooledHandle(this, await this.openReal(key, flags), flags)
      this.#all.add(handle)
      return handle
    } catch (error) {
      this.#held--
      throw error
    } finally {
      this.#opening--
      this.wake()
    }
  }

  /** Opens a real handle in the place already taken for it, giving others back where the browser holds no more. */
  async openReal (key: string, flags: string): Promise<FileHandle> {
    const run = async (): Promise<FileHandle> => await this.fs.open(key, flags)
    let full = false
    for (;;) {
      try {
        const real = await run()
        // What the site may hold is what is held now, so the next one makes way before it is refused.
        if (full) this.most = Math.max(1, this.#held)
        return real
      } catch (error) {
        // A full disk is refused with the same code, and is none of the bound on handles.
        if (!isLimit(error) || isLasting(error)) throw error
        // A refusal for calls made too fast is waited out with every handle kept: one given back is lost where another
        // process writes the file meanwhile.
        if (isBusy(error)) return await ask(run)
        full = true
        if (await this.#giveBackOne()) continue
        if (this.#opening <= 1 && ![...this.#all].some((handle) => handle.inUse)) fail('EMFILE')
        await this.settled()
      }
    }
  }

  /** Takes a place. `anyway` is for a file that must be held or be lost: it may go past the most. */
  async room (anyway: boolean): Promise<void> {
    while (!anyway && this.#held >= this.most) {
      if (await this.#giveBackOne()) continue
      if (this.#opening === 0 && ![...this.#all].some((handle) => handle.inUse)) fail('EMFILE')
      await new Promise<void>((resolve) => { this.#waiting.push(resolve) })
    }
    this.#held++
  }

  async #giveBackOne (): Promise<boolean> {
    let idlest: PooledHandle | undefined
    for (const handle of this.#all) {
      if (handle.idle && (idlest === undefined || handle.used < idlest.used)) idlest = handle
    }
    if (idlest === undefined) return false
    await idlest.giveBack()
    return true
  }

  /** A place is free again. */
  freed (): void {
    this.#held--
    this.wake()
  }

  wake (): void {
    const waiting = this.#waiting
    this.#waiting = []
    for (const resolve of waiting) resolve()
  }

  async settled (): Promise<void> {
    await new Promise<void>((resolve) => { this.#waiting.push(resolve) })
  }

  next (): number { return ++this.#tick }

  forget (handle: PooledHandle): void { this.#all.delete(handle) }

  /** Whether a real handle is open on the file at `key`. */
  holds (key: string): boolean {
    return [...this.#all].some((handle) => handle.node?.key === key && !handle.givenBack)
  }

  /** Gives back the handles of every file inside `folder`, which are opened again when next used. False when there was none. */
  async giveBackIn (folder: string): Promise<boolean> {
    const inside = [...this.#all].filter((handle) => handle.node?.key?.startsWith(`${folder}/`) === true && !handle.givenBack)
    for (const handle of inside) {
      while (handle.inUse) await this.settled()
      if (!handle.givenBack) await handle.giveBack()
    }
    return inside.length > 0
  }

  /**
   * Gives back the handles on the file at `key` that are idle, on Windows, where they keep another file from taking the name. Each opens
   * whatever has the name when it is next used, so the name must stay the file's own, as a database's does (../../../sqlite/name-wanted.ts).
   */
  giveBackNamed (key: string): Promise<unknown> | undefined {
    return onWindows() ? Promise.allSettled([...this.#all].map((handle) => handle.idle && handle.node?.key === key && handle.giveBack(true))) : undefined
  }

  /**
   * The file at `key` is about to lose its name: whatever has it open holds it from here on, and writes where it is told, since a
   * handle is turned by opening the name again. Call the answer once the name is gone, or stays after all.
   */
  async pin (key: string): Promise<() => void> {
    this.#leaving.set(key, (this.#leaving.get(key) ?? 0) + 1)
    const open = [...this.#all].filter((handle) => handle.node?.key === key)
    for (const handle of open) await handle.pin()
    return () => {
      const others = (this.#leaving.get(key) ?? 1) - 1
      if (others > 0) this.#leaving.set(key, others)
      else this.#leaving.delete(key)
    }
  }

  /** The file at `key` may be another than the one its open files have, put there by a rename: they go on with the new one. `lookAt` asks the store, whatever is remembered. */
  async again (key: string, lookAt: (key: string) => Promise<FileStat>): Promise<void> {
    this.nodes.find(key)?.copy?.giveUp()
    for (const handle of [...this.#all]) if (handle.node?.key === key) await handle.again(lookAt)
  }

  /** Whether the file at `key` is losing that name at this moment. */
  leaves (key: string | undefined): boolean { return key !== undefined && this.#leaving.has(key) }
}

export class PooledHandle implements Pick<FileHandle, 'read' | 'write' | 'stat' | 'truncate' | 'sync' | 'close'> {
  node: Node | undefined
  used = 0
  #real: FileHandle | undefined
  #busy = 0
  /** Set while the real handle is being given back, opened again or swapped for one of another mode. */
  #changing: Promise<void> | undefined
  #left: FileStat | undefined
  /** The record's count of the family's changes when the handle was given back: another descriptor may write meanwhile. */
  #leftChanges: number | undefined
  #pinned = false
  #append = false
  #closed = false
  #users = 1
  readonly #readable: boolean
  readonly #writable: boolean

  constructor (readonly owner: Handles, real: FileHandle, flags: string) {
    this.#real = real
    this.#readable = flags.startsWith('r') || flags.includes('+')
    this.#writable = flags !== 'r'
    this.used = owner.next()
  }

  /** The record of the file it has open, which it is found by to open again. */
  adopt (node: Node): void {
    this.node = node
    this.owner.nodes.hold(node)
    this.owner.wake()
  }

  /** Being used, or still being opened: either way it may soon be one to give back. */
  get inUse (): boolean { return this.#busy > 0 || this.#changing !== undefined || this.node === undefined }
  get idle (): boolean { return this.#real !== undefined && !this.inUse && !this.#pinned && this.node?.key !== undefined }
  get givenBack (): boolean { return this.#real === undefined }

  async #use<T> (run: (real: FileHandle) => Promise<T>): Promise<T> {
    while (this.#changing !== undefined || this.#real === undefined) {
      if (this.#closed) fail('EBADF')
      if (this.#changing !== undefined) await this.#changing.catch(() => {})
      else await this.#change(async () => { await this.#reopen() })
    }
    this.#busy++
    this.used = this.owner.next()
    try {
      return await run(this.#real)
    } finally {
      this.#busy--
      this.owner.wake()
    }
  }

  async #change (run: () => Promise<void>): Promise<void> {
    const change = run().finally(() => {
      this.#changing = undefined
      this.owner.wake()
    })
    this.#changing = change
    await change
  }

  #flags (append: boolean): string {
    if (!this.#writable) return 'r'
    if (!append) return 'r+'
    return this.#readable ? 'a+' : 'a'
  }

  /** Another file was put in the place of the one it has open: that one is opened when next used. */
  async again (lookAt: (key: string) => Promise<FileStat>): Promise<void> {
    while (this.#changing !== undefined) await this.#changing.catch(() => {})
    const key = this.node?.key
    const real = this.#real
    // Given back already: the file it opens is not the one it left.
    if (real === undefined) this.#left = undefined
    if (key === undefined || real === undefined) return
    const mine = await retryLimited(async () => await real.stat())
    const there = await retryLimited(async () => await lookAt(key)).catch(() => undefined)
    if (there === undefined || (there.size === mine.size && there.mtimeMs === mine.mtimeMs)) return
    while (this.#busy > 0) await this.owner.settled()
    await this.giveBack()
    this.#left = undefined
  }

  /** `named` where another file may take the name meanwhile, which is then the one to open. */
  async giveBack (named = false): Promise<void> {
    await this.#change(async () => {
      const real = this.#real as FileHandle
      // Read first: a write on its way counts once more when it ends.
      this.#leftChanges = this.node?.changes
      this.#left = await retryLimited(async () => await real.stat())
      await real.close()
      if (named) this.#left = undefined
      this.#real = undefined
      this.owner.freed()
    })
  }

  async #reopen (): Promise<void> {
    const key = this.node?.key
    if (key === undefined) fail('ESTALE')
    await this.owner.room(this.#pinned)
    let real: FileHandle | undefined
    try {
      // `a` would make a file that is gone.
      if (this.#append) await retryLimited(async () => await this.owner.fs.stat(key))
      real = await this.owner.openReal(key, this.#flags(this.#append))
      const opened = real
      const stat = await retryLimited(async () => await opened.stat())
      const left = this.#left
      // The person's own programs write in what they picked: the file there now is the one.
      if (left !== undefined && !isPickedPath(key) && this.node?.changes === this.#leftChanges && (stat.size !== left.size || stat.mtimeMs !== left.mtimeMs)) fail('ESTALE')
      this.#real = real
    } catch (error) {
      await real?.close().catch(() => {})
      this.owner.freed()
      // Another of the file's names went meanwhile, and took its bytes back from the hidden file they were in.
      if (isErrno(error, 'ENOENT') && this.node?.key !== undefined && this.node.key !== key) return await this.#reopen()
      if (isErrno(error, 'ENOENT') || isErrno(error, 'EISDIR')) fail('ESTALE')
      if (isLimit(error) && !isLasting(error)) fail('EMFILE')
      throw error
    }
  }

  async pin (): Promise<void> {
    this.#pinned = true
    // One another writer has already replaced is lost either way.
    await this.#use(async () => {}).catch(() => {})
    // Once the name is gone an append handle cannot be turned back, and it writes nowhere but at the end. None is turned to
    // append while its name goes (`Handles.leaves`), so one that is being turned now is the last.
    while (this.#changing !== undefined) await this.#changing.catch(() => {})
    await this.appending(false).catch(() => {})
  }

  /**
   * Makes the real handle one that writes at the end of the file, or one that writes where it is told. Where its name no
   * longer leads to it the handle stays as it was, and false says so.
   */
  async appending (append: boolean): Promise<boolean> {
    if (append === this.#append) return true
    if (append && this.owner.leaves(this.node?.key)) return false
    await this.#use(async () => {})
    // Another writer may be turning it at this moment: one change at a time, and nothing to do where it did the same.
    while (this.#changing !== undefined) await this.#changing.catch(() => {})
    if (append === this.#append) return true
    await this.#change(async () => {
      while (this.#busy > 0) await this.owner.settled()
      const key = this.node?.key
      const old = this.#real
      if (key === undefined || (append && this.owner.leaves(key))) return
      // Given back meanwhile: it opens again in the mode asked for, and that looks at what has the name.
      if (old === undefined) {
        this.#append = append
        return
      }
      for (;;) {
        const changes = this.node?.changes
        const mine = await retryLimited(async () => await old.stat())
        const there = await retryLimited(async () => await this.owner.fs.stat(key)).catch(() => undefined)
        if (there === undefined || !there.isFile) return
        if (there.size >= mine.size) break
        // Other writers only add to it, so a shorter one is another file, unless the family cut it between the two looks.
        if (this.node?.changes === changes) return
      }
      const turned = await retryLimited(async () => await this.owner.fs.open(key, this.#flags(append))).catch((error: unknown) => {
        // It went since it was looked at.
        if (isErrno(error, 'ENOENT')) return undefined
        throw error
      })
      if (turned === undefined) return
      this.#real = turned
      this.#append = append
      await old.close()
    })
    return this.#append === append
  }

  /** A write under a database's lock is refused where it would be carried out when the lock may be another's. */
  async #inTime<T> (run: () => Promise<T>): Promise<T> {
    const deadline = this.node?.lockedBy?.deadline
    return await (deadline === undefined ? run() : carriedOutBefore(deadline, run))
  }

  read (opts: { position: number, length: number }): Promise<Uint8Array> {
    return this.#use((real) => real.read(opts))
  }

  write (opts: { position: number, data: Uint8Array }): Promise<number> {
    return this.#use((real) => this.#inTime(() => real.write(opts)))
  }

  /**
   * Writes at the end of the file, or where it is told, with the handle held to that way of writing until the bytes are out:
   * an appending one puts them at the end whatever the position. Undefined where the handle cannot be made to append.
   */
  async writeAs (append: boolean, opts: { position: number, data: Uint8Array }): Promise<number | undefined> {
    for (;;) {
      const written = await this.#use(async (real) => (this.#append === append ? await this.#inTime(async () => await real.write(opts)) : undefined))
      if (written !== undefined) return written
      if (await this.appending(append)) continue
      if (append) return undefined
      // Its name leads to another file now. The end of this one is no place for these bytes.
      fail('ESTALE')
    }
  }

  stat (): Promise<FileStat> {
    return this.#use((real) => real.stat())
  }

  async truncate (length: number): Promise<void> {
    // Windows sets no length through a handle that may only add to the file, which on Linux is one like any other.
    while (this.#append && onWindows() && await this.appending(false)) { /* An append may have turned it back. */ }
    await this.#use(async (real) => { await real.truncate(length) })
  }

  async sync (): Promise<void> {
    if (!this.#writable && onWindows()) await this.#syncByName()
    else await this.#use(async (real) => { await real.sync() })
  }

  /** `fsync` of a file open to read, which Windows refuses: it goes through a handle that may write, for as long as it takes. */
  async #syncByName (): Promise<void> {
    const key = this.node?.key
    if (key === undefined) return
    let real: FileHandle
    try {
      real = await retryLimited(async () => await this.owner.fs.open(key, 'r+'))
    } catch (error) {
      // Where nobody here may write the file, nothing of theirs is on its way to it.
      if (isLimit(error)) throw error
      return
    }
    try {
      await real.sync()
    } finally {
      await real.close()
    }
  }

  /** One more open file uses it. */
  share (): void { this.#users++ }

  async close (): Promise<void> {
    if (--this.#users > 0) return
    // A call that comes after this finds the file closed: it is not opened again.
    this.#closed = true
    await this.#changing?.catch(() => {})
    const real = this.#real
    this.#real = undefined
    this.owner.forget(this)
    if (this.node !== undefined) this.owner.nodes.letGo(this.node)
    if (real === undefined) return
    try {
      await real.close()
    } finally {
      this.owner.freed()
    }
  }
}
