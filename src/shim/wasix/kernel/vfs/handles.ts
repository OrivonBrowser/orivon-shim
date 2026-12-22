// The real file handles of a family. The browser gives a site 64 of them, the page's own included, and a program may hold
// 1024 descriptors, so at most `LIMITS.fileHandles` are real: past that the one idle longest is given back and its file is
// opened again by its path when next used. A file that cannot be opened again (removed or replaced while open) keeps its
// handle, and one that turns out to be another file (size or time unlike what the family left) answers ESTALE.
//
// Calls made from here never go through the fs queue: a use of a handle is already inside it (host.ts), and a call that
// waited for a place there to reopen one would wait for itself.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { isLimit, retryLimited } from '../../../limit-retry.js'
import type { WasiFs } from '../../../wasi/context.js'
import { LIMITS } from '../limits.js'
import { fail, isErrno } from './errno.js'
import { ask } from './host.js'
import type { Node, Nodes } from './nodes.js'

export class Handles {
  /** Real handles held, those being opened included. */
  #held = 0
  /** Opens on the way, which hold a place and have nothing to give back yet. */
  #opening = 0
  #tick = 0
  readonly #all = new Set<PooledHandle>()
  #waiting: Array<() => void> = []

  constructor (readonly fs: WasiFs, readonly nodes: Nodes, readonly most: number = LIMITS.fileHandles) {}

  /** Opens `key` with `flags`, in a place made for it. ENFILE when there is none to be had. */
  async open (key: string, flags: string): Promise<PooledHandle> {
    await this.room(false)
    this.#opening++
    try {
      const handle = new PooledHandle(this, await this.#openFirst(key, flags), flags)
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

  async #openFirst (key: string, flags: string): Promise<FileHandle> {
    const run = async (): Promise<FileHandle> => await this.fs.open(key, flags)
    try {
      return await run()
    } catch (error) {
      if (!isLimit(error)) throw error
      // Others of the site hold handles too: one of ours makes way, and only then is it the call budget to wait for.
      await this.#giveBackOne()
      try {
        return await ask(run)
      } catch (again) {
        if (isLimit(again)) fail('ENFILE')
        throw again
      }
    }
  }

  /** Takes a place. `anyway` is for a file that must be held or be lost: it may go past the most. */
  async room (anyway: boolean): Promise<void> {
    while (!anyway && this.#held >= this.most) {
      if (await this.#giveBackOne()) continue
      if (this.#opening === 0 && ![...this.#all].some((handle) => handle.inUse)) fail('ENFILE')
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

  /** What the handle `by` just changed is what those given back must find again. */
  async changed (by: PooledHandle): Promise<void> {
    const others = [...this.#all].filter((handle) => handle !== by && handle.node === by.node && handle.givenBack)
    if (others.length === 0) return
    const stat = await by.stat()
    for (const handle of others) handle.expect(stat)
  }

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

  /** The file at `key` is about to lose its name: whatever has it open holds it from here on. */
  async pin (key: string): Promise<void> {
    const open = [...this.#all].filter((handle) => handle.node?.key === key)
    for (const handle of open) await handle.pin()
  }
}

export class PooledHandle implements Pick<FileHandle, 'read' | 'write' | 'stat' | 'truncate' | 'sync' | 'close'> {
  node: Node | undefined
  used = 0
  #real: FileHandle | undefined
  #busy = 0
  /** Set while the real handle is being given back, opened again or swapped for one of another mode. */
  #changing: Promise<void> | undefined
  #left: FileStat | undefined
  #pinned = false
  #append = false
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

  expect (stat: FileStat): void { this.#left = stat }

  async #use<T> (run: (real: FileHandle) => Promise<T>): Promise<T> {
    while (this.#changing !== undefined || this.#real === undefined) {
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

  async giveBack (): Promise<void> {
    await this.#change(async () => {
      const real = this.#real as FileHandle
      this.#left = await retryLimited(async () => await real.stat())
      await real.close()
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
      real = await retryLimited(async () => await this.owner.fs.open(key, this.#flags(this.#append)))
      const opened = real
      const stat = await retryLimited(async () => await opened.stat())
      const left = this.#left
      if (left !== undefined && (stat.size !== left.size || stat.mtimeMs !== left.mtimeMs)) fail('ESTALE')
      this.#real = real
    } catch (error) {
      await real?.close().catch(() => {})
      this.owner.freed()
      // Another of the file's names went meanwhile, and took its bytes back from the hidden file they were in.
      if (isErrno(error, 'ENOENT') && this.node?.key !== undefined && this.node.key !== key) return await this.#reopen()
      if (isErrno(error, 'ENOENT') || isErrno(error, 'EISDIR')) fail('ESTALE')
      if (isLimit(error)) fail('ENFILE')
      throw error
    }
  }

  async pin (): Promise<void> {
    this.#pinned = true
    // One another writer has already replaced is lost either way.
    await this.#use(async () => {}).catch(() => {})
  }

  /**
   * Makes the real handle one that writes at the end of the file, or one that writes where it is told. Where its name no
   * longer leads to it the handle stays as it was, and false says so.
   */
  async appending (append: boolean): Promise<boolean> {
    if (append === this.#append) return true
    await this.#use(async () => {})
    await this.#change(async () => {
      while (this.#busy > 0) await this.owner.settled()
      const key = this.node?.key
      const old = this.#real
      if (key === undefined || old === undefined) return
      const mine = await retryLimited(async () => await old.stat())
      const there = await retryLimited(async () => await this.owner.fs.stat(key)).catch(() => undefined)
      // Other writers only add to it, so a shorter one is another file.
      if (there === undefined || !there.isFile || there.size < mine.size) return
      this.#real = await retryLimited(async () => await this.owner.fs.open(key, this.#flags(append)))
      this.#append = append
      await old.close()
    })
    return this.#append === append
  }

  async read (opts: { position: number, length: number }): Promise<Uint8Array> {
    return await this.#use(async (real) => await real.read(opts))
  }

  async write (opts: { position: number, data: Uint8Array }): Promise<number> {
    return await this.#use(async (real) => await real.write(opts))
  }

  async stat (): Promise<FileStat> {
    return await this.#use(async (real) => await real.stat())
  }

  async truncate (length: number): Promise<void> {
    await this.#use(async (real) => { await real.truncate(length) })
  }

  async sync (): Promise<void> {
    await this.#use(async (real) => { await real.sync() })
  }

  async close (): Promise<void> {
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
