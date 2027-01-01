// A program started before the page asks for it, and held before it runs anything of the app's. What a program does until
// then is the same at every start, and for a large one it is most of the time to its first line.
//
// A program says that it can be held in a custom section, `orivon.waits`, whose text is the option it takes for that. It is
// started as `<name> <option> <order> <file> <bytes>`: it makes itself ready to run `<file>`, whose bytes it reads at `<bytes>`, and
// runs none of it; then it reads `<order>` to its end, and goes on as if it had been started with the command line that is
// written there, as JSON. `<order>` and `<bytes>` are descriptors' paths, and a read of the first is answered once the page has
// asked. A program with no such section is not started ahead.
//
// Until then the page hears nothing of the program, and the program can ask nothing of the page, whose thread is busy with the
// app's own start: a call for the app's files waits. A `spawn` it was not started for, or one it did not live to see, starts another
// in the same Worker, where the two share what this realm holds of the site's links (../fs/links.ts): so what the held one waits for is
// answered in every case, also where it is let go.

import { type FarLocks, locksAtHome } from './far-locks.js'
import { FAR_LOCKS } from './symbols.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { servedFilesFs, type Later } from './served-files-fs.js'
import type { StoreFs } from '../fs/link-store.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { stamp } from '../wasix/stamp.js'
import { Changes } from '../wasix/kernel/changes.js'
import type { RunningKernel } from '../wasix/kernel/kernel.js'
import { programOf } from '../wasix/kernel/programs/index.js'
import type { Prepared } from '../wasix/kernel/programs/prepare.js'
import type { InputSource, Process } from '../wasix/kernel/types.js'
import { BytesFile, LateFile } from '../wasix/kernel/vfs/file.js'
import { Right } from '../wasix/kernel/vfs/positioned.js'
import type { ParentChannel } from './parent.js'
import { sameEnv } from './same-env.js'
import type { FromWorker, HeldStart, ServedFile, SpawnStart, StreamName, ToWorker } from './protocol.js'
import { Family } from './wasix-family.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'

const SECTION = 'orivon.waits'
/** Descriptors no program comes to by counting up, for the file it is held on and, after it, the ones read for it. All are gone once it goes on. */
const ORDER_FD = 1000
const pathOf = (fd: number): string => `/dev/fd/${String(fd)}`

/** The option a program is held with, or undefined for one that cannot be. */
export function waitOption (module: WebAssembly.Module, wasm: typeof WebAssembly): string | undefined {
  const [section] = wasm.Module.customSections(module, SECTION)
  return section === undefined ? undefined : new TextDecoder().decode(section)
}

/** Standard input, whose source is known once the page has asked. */
class LateInput extends Changes implements InputSource {
  #from: InputSource | undefined
  get available (): number { return this.#from?.available ?? 0 }
  get ended (): boolean { return this.#from?.ended ?? false }
  take (max: number): Uint8Array { return this.#from?.take(max) ?? new Uint8Array(0) }
  attach (from: InputSource): void {
    this.#from = from
    from.onChange(() => { this.changed() })
    this.changed()
  }
}

/**
 * The page, which hears what a program says from `tell` on, all that was said before included. A program writes on once its
 * output was taken, so what it writes until then is taken here, and the page's word for it goes no further.
 */
class LateParent implements ParentChannel {
  readonly #taken: Record<StreamName, number> = { stdout: 0, stderr: 0 }
  readonly #handlers: Array<(message: ToWorker) => void> = []
  #said: Array<readonly [FromWorker, Transferable[]]> = []
  #parent: ParentChannel | undefined

  post (message: FromWorker, transfer: Transferable[] = []): void {
    if (this.#parent !== undefined) { this.#parent.post(message, transfer); return }
    this.#said.push([message, transfer])
    if (message.type !== 'output') return
    const { stream } = message
    this.#taken[stream]++
    queueMicrotask(() => { this.#hear({ type: 'ack', stream }) })
  }

  #hear (message: ToWorker): void { for (const handler of this.#handlers) handler(message) }

  onMessage (handler: (message: ToWorker) => void): void { this.#handlers.push(handler) }

  /** From here on it hears the page. What it said meanwhile waits for `tell`. */
  listen (parent: ParentChannel): void {
    parent.onMessage((message) => {
      if (message.type === 'ack' && this.#taken[message.stream] > 0) this.#taken[message.stream]--
      else this.#hear(message)
    })
  }

  tell (parent: ParentChannel): void {
    this.#parent = parent
    for (const [message, transfer] of this.#said) parent.post(message, transfer)
    this.#said = []
  }
}

/** What the page has, once it is there; a call made before that waits for it. */
class Late<T extends object> {
  #is: T | undefined
  #tell: (is: T) => void = () => {}
  readonly #known = new Promise<T>((resolve) => { this.#tell = resolve })
  readonly members: T = new Proxy({} as T, {
    get: (_, name) => {
      if (this.#is !== undefined) return Reflect.get(this.#is, name) as unknown
      return async (...args: unknown[]): Promise<unknown> => await (Reflect.get(await this.#known, name) as (...args: unknown[]) => unknown)(...args)
    },
    has: (_, name) => this.#is === undefined || name in this.#is
  })

  attach (is: T): void {
    this.#is = is
    this.#tell(is)
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export interface Ready { readonly bytes: Uint8Array, readonly made: Prepared }

/** Whether `start` asks for what was started as `held`. */
export function asksFor ({ program, args, env, preopens, pid, ppid, pipes, ipc, terminal, detached, programs, filesAhead, sockets, devices, archives }: SpawnStart, held: HeldStart): boolean {
  return program.kind === 'threaded' && program.placed !== true && archives === undefined && program.path === held.path && program.key === held.key && same(args.slice(0, held.args.length), held.args) && sameEnv(env, held.env) &&
    same(preopens, held.preopens) && pid === held.pid && ppid === held.ppid && same(pipes ?? [], held.pipes ?? []) && filesAhead === true &&
    ipc === undefined && terminal === undefined && detached === undefined && programs === undefined && sockets === undefined && devices === undefined
}

/** What the page that asked brings: `fs` is the one its kernel is to read. */
export interface Page { readonly orivon: Orivon, readonly fs: StoreFs, readonly input: InputSource | undefined, readonly folder: string, readonly later?: Later | undefined }

export class Held {
  readonly #family: Family
  readonly #kernel: RunningKernel
  readonly #first: Process
  readonly #parent: LateParent
  readonly #input: LateInput
  readonly #order: LateFile
  readonly #answer: (order: Uint8Array) => void
  readonly #fs: Late<StoreFs>
  readonly #net: Late<SocketNet>
  readonly #files: readonly ServedFile[]
  readonly #meetLocks: (locks: FarLocks) => void

  /** Undefined for a program that cannot be held. */
  static async start (start: HeldStart, { bytes, made }: Ready, files: readonly ServedFile[], wasm: typeof WebAssembly): Promise<Held | undefined> {
    const option = waitOption(made.module, wasm)
    if (option === undefined) {
      stamp('not held: the program does not say how')
      return undefined
    }
    const fs = new Late<StoreFs>()
    const net = new Late<SocketNet>()
    const parent = new LateParent()
    const input = new LateInput()
    // Where the program is told of one of the files, it finds it at a descriptor.
    const descriptors = new Map(files.map(({ path }, at) => [`${VIRTUAL_ROOT}/${path}`, pathOf(ORDER_FD + 1 + at)]))
    const env = Object.fromEntries(Object.entries(start.env).map(([name, value]) => [name, descriptors.get(value) ?? value]))
    const [name, file] = start.args
    const bytesAt = file === undefined ? undefined : descriptors.get(file)
    // Whether the file a path names is the program's own is known once the page's files can be looked at (`startedAs`).
    if (name === undefined || file === undefined || bytesAt === undefined || name.includes('/')) return undefined
    const family = new Family({ ...start, env }, parent)
    let meet!: (locks: FarLocks) => void
    const met = new Promise<FarLocks>((resolve) => { meet = resolve })
    const kernel = family.open({ fs: fs.members, net: net.members, input, early: true, farLocks: { isHome: async () => await (await met).isHome(), take: async (name, wait) => await (await met).take(name, wait), yields: async (name) => await (await met).yields(name) } }, wasm)
    try {
      const program = await programOf(kernel, start.path, bytes, made)
      let answer!: (order: Uint8Array) => void
      const order = new LateFile(new Promise((resolve) => { answer = resolve }), 1n, 0, Right.FD_READ)
      const first = await family.run(program, [name, option, pathOf(ORDER_FD), file, bytesAt])
      // Before it has made a call.
      void first.fds.set(ORDER_FD, order)
      for (const [at, given] of files.entries()) void first.fds.set(ORDER_FD + 1 + at, new BytesFile(given.bytes, BigInt(at + 2), 0, Right.FD_READ))
      stamp('held')
      return new Held(family, kernel, first, parent, input, order, answer, fs, net, files, meet)
    } catch (error) {
      kernel.close()
      throw error
    }
  }

  private constructor (family: Family, kernel: RunningKernel, first: Process, parent: LateParent, input: LateInput, order: LateFile, answer: (order: Uint8Array) => void, fs: Late<StoreFs>, net: Late<SocketNet>, files: readonly ServedFile[], meetLocks: (locks: FarLocks) => void) {
    this.#family = family
    this.#kernel = kernel
    this.#first = first
    this.#parent = parent
    this.#input = input
    this.#order = order
    this.#answer = answer
    this.#fs = fs
    this.#net = net
    this.#files = files
    this.#meetLocks = meetLocks
  }

  /** From here on the page answers what it asks, and what it has asked. */
  #meet ({ files, resources }: SpawnStart, { orivon, fs, folder, later }: Page): void {
    if (resources !== undefined) this.#kernel.allow(resources)
    this.#fs.attach(servedFilesFs(fs, [...files ?? [], ...this.#files], folder, later))
    this.#net.attach(orivon.net as unknown as SocketNet)
    this.#meetLocks((orivon as { [FAR_LOCKS]?: FarLocks })[FAR_LOCKS] ?? locksAtHome)
  }

  /** Ends it for a `start` that asks for something else. */
  letGo (start: SpawnStart, page: Page): void {
    stamp('the held program is let go: something else is asked for')
    this.#kernel.close()
    this.#meet(start, page)
  }

  /** Has it go on as `start` says, which asks for it. False, with nothing of it left, where it did not get as far. */
  async goOn (start: SpawnStart, page: Page, parent: ParentChannel): Promise<boolean> {
    const lives = this.#kernel.processes.size !== 0
    this.#meet(start, page)
    if (!lives) {
      stamp('the held program had left before it was asked for')
      return false
    }
    if (page.input !== undefined) this.#input.attach(page.input)
    this.#parent.listen(parent)
    await this.#family.tmpdir
    this.#answer(new TextEncoder().encode(JSON.stringify(start.args)))
    const goesOn = await Promise.race([this.#order.readOut.then(() => true), this.#kernel.ended.then(() => false)])
    if (!goesOn) {
      stamp('the held program left as it was asked for')
      return false
    }
    stamp('the held program goes on')
    // What `/proc` says of it. Not before: a program that has not started yet reads its own there.
    ;(this.#first as { args: readonly string[] }).args = start.args
    await Promise.all([ORDER_FD, ...this.#files.map((_, at) => ORDER_FD + 1 + at)].map(async (fd) => { if (this.#first.fds.get(fd) !== undefined) await this.#first.fds.close(fd) }))
    return true
  }

  /** Once the page has been told that the program runs. */
  tell (parent: ParentChannel): void { this.#parent.tell(parent) }

  async toEnd (): Promise<void> { await this.#family.toEnd() }
}
