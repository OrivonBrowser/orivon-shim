// A WASIX program and all it starts, on a kernel of its own (../wasix/) inside a Worker: its files and sockets the page's
// orivon, the files the site serves its programs, and its input and output the page's streams. runtime-spawn-wasix.ts makes
// one for a `spawn`, wasix-held.ts one that is started before the page asks.

import type { StoreFs } from '../fs/link-store.js'
import { subscribeToOthers } from '../fs/notices.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { asksForNullChecks } from '../wasix/arena/null-checks.js'
import { asksForCasts } from '../wasix/call-casts.js'
import { asksForPreemption } from '../wasix/preempt-checks.js'
import { InputQueue } from '../wasix/kernel/input.js'
import { jobOf } from '../wasix/kernel/jobs/groups.js'
import { createKernel, type RunningKernel } from '../wasix/kernel/kernel.js'
import { createGuestWorker } from '../wasix/kernel/launch.js'
import { createMemory, pagesOf } from '../wasix/kernel/process.js'
import { terminalOf } from '../wasix/kernel/terminal.js'
import { SIGKILL } from '../wasix/kernel/signals.js'
import type { InputSource, Process, Program } from '../wasix/kernel/types.js'
import type { Brought } from '../wasix/kernel/vfs/made/brought.js'
import { vfsFor } from '../wasix/kernel/vfs/index.js'
import { removeLeft } from '../wasix/kernel/vfs/unnamed-left.js'
import { signalName } from '../wasix/signal-names.js'
import { locksOfBoth, type FarLocks } from './far-locks.js'
import { OutputAcks, type ParentChannel } from './parent.js'
import type { SpawnStart, StreamName } from './protocol.js'
import { ChildDescriptors } from './wasix-descriptors.js'

/** Where a site's build lays the files of ../wasix/programs/ (../bundler/packaged-programs.ts). */
const PROGRAMS_FOLDER = '/orivon-programs/'

/** The bytes at `path` on the site's own origin, or undefined where it serves none. */
function siteFiles (origin: string): (path: string) => Promise<Uint8Array | undefined> {
  return async (path) => {
    const url = new URL(path, origin)
    // `//host/x` would name another origin.
    if (url.origin !== origin) return undefined
    const response = await fetch(url).catch(() => undefined)
    return response?.ok === true ? new Uint8Array(await response.arrayBuffer()) : undefined
  }
}

export type FamilyStart = Pick<SpawnStart, 'env' | 'preopens' | 'pipes' | 'ipc' | 'terminal' | 'programs' | 'resources' | 'started' | 'pid' | 'ppid' | 'detached' | 'sockets' | 'devices'>

export interface FamilyFrom {
  readonly fs: StoreFs
  readonly net: SocketNet | undefined
  /** The way to the locks of the site's child host, for a kernel that may run in another partition (far-locks.ts). */
  readonly farLocks?: FarLocks | undefined
  /** Descriptor 0; without it, the `stdin` messages. */
  readonly input?: InputSource | undefined
  /** `fs` answers once the page asks for the program (wasix-held.ts), so the start waits for none of it. */
  readonly early?: boolean
  /** Files of the program's own outside the app's folder. */
  readonly brought?: Brought | undefined
}

/** Listens to the parent from the moment it is made, so that nothing sent while the program is made ready is missed. */
export class Family {
  readonly #parent: ParentChannel
  readonly #start: FamilyStart
  readonly #queued: InputQueue
  readonly #acks = new OutputAcks()
  readonly #descriptors: ChildDescriptors
  #kernel: RunningKernel | undefined
  #first: Process | undefined
  #fs: StoreFs | undefined
  #early = false
  /** Settles once the folder in `$TMPDIR` is there. */
  tmpdir: Promise<void> | undefined
  /** Rejects once the start is given up. */
  readonly givenUp: Promise<never>
  #giveUp: (reason: Error) => void = () => {}
  #left = false
  /** Streams the page closed before the program ran. */
  readonly #closed = new Set<StreamName>()

  constructor (start: FamilyStart, parent: ParentChannel) {
    this.#start = start
    this.#parent = parent
    this.givenUp = new Promise((_, reject) => { this.#giveUp = reject })
    this.givenUp.catch(() => {})
    this.#queued = new InputQueue((bytes) => { parent.post({ type: 'stdin-ack', bytes }) })
    parent.post({ type: 'stdin-ack', bytes: 0 })
    this.#descriptors = new ChildDescriptors(parent, start.pipes ?? [], start.ipc)
    parent.onMessage((message) => {
      if (message.type === 'stdin') this.#queued.push(message.data)
      else if (message.type === 'stdin-end') this.#queued.end()
      else if (message.type === 'ack') this.#acks.ack(message.stream)
      else if (message.type === 'output-closed') this.#unread(message.stream)
      else if (this.#descriptors.receive(message)) return
      else if (message.type === 'signal') this.#signal(message.signal, message.group === true)
      else if (message.type === 'leave') this.#leave()
      else if (message.type === 'resize' && this.#kernel !== undefined) terminalOf(this.#kernel)?.resize({ columns: message.columns, rows: message.rows })
    })
  }

  #signal (signal: number, whole: boolean): void {
    const first = this.#first
    if (this.#kernel === undefined || first === undefined) return
    // `process.kill(-pid)` reaches every process of the child's group, `child.kill` the one. SIGKILL to the group ends every
    // program of the family, the ones in groups of their own too: the page has no other way to reach those.
    if (whole && signal === SIGKILL) { this.#kernel.close(); return }
    const group = jobOf(first).pgid
    const to = whole ? [...this.#kernel.processes.values()].filter((each) => each.status === undefined && jobOf(each).pgid === group) : [first]
    for (const each of to) this.#kernel.sendSignal(each, signal)
  }

  #leave (): void {
    this.#left = true
    this.#kernel?.close()
    this.#giveUp(new Error('it was killed before it ran'))
  }

  /** The page closed its end of `stream`, before the program runs or after. */
  #unread (stream: StreamName): void {
    if (this.#first === undefined) this.#closed.add(stream)
    else this.#kernel?.breakOutput(stream)
  }

  /** The kernel hands over a buffer of its own; what else writes here (a stalled program's report) may not. */
  #sink (stream: StreamName): (data: Uint8Array) => Promise<void> {
    return async (data) => {
      const acked = this.#acks.wait(stream)
      const copy = data.byteLength === data.buffer.byteLength && data.buffer instanceof ArrayBuffer ? data as Uint8Array<ArrayBuffer> : data.slice()
      this.#parent.post({ type: 'output', stream, data: copy }, [copy.buffer])
      await acked
    }
  }

  get #env (): string[] { return Object.entries(this.#start.env).map(([key, value]) => `${key}=${value}`) }

  /** Makes the kernel, on which nothing runs yet. */
  open ({ fs, net, input, brought, farLocks, early = false }: FamilyFrom, wasm: typeof WebAssembly): RunningKernel {
    const start = this.#start
    const { origin } = self.location
    this.#fs = fs
    this.#early = early
    const locks = locksOfBoth((globalThis.navigator as { locks?: LockManager } | undefined)?.locks, farLocks)
    this.#kernel = createKernel({
      fs,
      net,
      netNews: (news) => { this.#parent.post({ type: 'net-news', news }) },
      ...(start.sockets === undefined ? {} : { sockets: start.sockets }),
      ...(start.devices === undefined ? {} : { devices: start.devices }),
      createWorker: createGuestWorker,
      fetchFile: siteFiles(origin),
      brought,
      ...(locks === undefined ? {} : { locks }),
      // `.gz` is the name in the package's own folder, which a developer may copy to the site by hand.
      packagedFile: async (file) => {
        const at = `${start.programs ?? PROGRAMS_FOLDER}${file}`
        return await siteFiles(origin)(`${at}.gzip`) ?? await siteFiles(origin)(`${at}.gz`)
      },
      input: input ?? this.#queued,
      output: this.#sink('stdout'),
      errors: this.#sink('stderr'),
      inputEnded: () => { this.#parent.post({ type: 'stdin-closed' }) },
      outputEnded: (stream) => { this.#parent.post({ type: 'output-end', stream }) },
      terminal: start.terminal,
      ...(start.resources === undefined ? {} : { resources: start.resources }),
      ...(start.started === undefined ? {} : { started: start.started }),
      watch: subscribeToOthers,
      // A Worker's own address is a blob: with no host name, so the site's is handed in.
      machine: { hostname: new URL(origin).hostname || 'localhost' },
      pid: start.pid ?? 1,
      ...(start.ppid === undefined ? {} : { parentPid: start.ppid }),
      wasm,
      casts: asksForCasts(this.#env),
      nullChecks: asksForNullChecks(this.#env),
      preempt: asksForPreemption(this.#env, start.terminal !== undefined)
    })
    if (this.#left) this.#kernel.close()
    return this.#kernel
  }

  /** Runs the first program. */
  async run (program: Program, args: readonly string[]): Promise<Process> {
    const start = this.#start
    const kernel = this.#kernel as RunningKernel
    // Node's tmpdir always exists and the site's files start empty: a program told it in $TMPDIR finds it too.
    if (start.env['TMPDIR'] === VIRTUAL_TMPDIR) this.tmpdir = this.#fs?.mkdir(VIRTUAL_TMPDIR.slice(VIRTUAL_ROOT.length + 1), { recursive: true }).then(() => {}, () => {})
    if (!this.#early) await this.tmpdir
    const fresh = await kernel.withMemory(() => createMemory(program, kernel.options.wasm), pagesOf(program))
    const first = this.#first = kernel.run(program, args, this.#env, start.preopens['.'] ?? '/', fresh)
    // A detached child leads a session, as Node's does; one in a terminal stays in the session that terminal controls.
    if (start.detached === true && start.terminal === undefined) jobOf(first).sid = first.pid
    // Any other is of its starter's group, as Linux's child is: it may call setsid. A terminal's first program leads its own.
    else if (start.terminal === undefined) jobOf(first).pgid = start.ppid ?? 1
    this.#descriptors.attach(kernel, first)
    void removeLeft(kernel, vfsFor(kernel))
    for (const stream of this.#closed) kernel.breakOutput(stream)
    return first
  }

  close (): void { this.#kernel?.close() }

  /** Settles once what was closed is over: at once where nothing had begun. */
  async closed (): Promise<void> { if (this.#first !== undefined) await this.#kernel?.ended }

  /**
   * Tells the parent how the first program ended, and then when all it left running has. What those write is told as it
   * comes, and the end of each stream once none of them holds it.
   */
  async toEnd (): Promise<void> {
    const kernel = this.#kernel as RunningKernel
    let orphans = false
    const status = await Promise.race([kernel.ended, kernel.left.then((left) => { orphans = true; return left })])
    // A daemon may hold a pipe for good, so only a family that is over is waited for.
    if (!orphans) await this.#descriptors.drained()
    // The low 8 bits, as Node on Linux reports a child's status.
    const how = 'code' in status ? { code: status.code & 0xff, signal: null } : { code: null, signal: signalName(status.signal) }
    this.#parent.post({ type: 'exit', ...how, ...(orphans ? { orphans } : {}) })
    if (!orphans) return
    await kernel.ended
    await this.#descriptors.drained()
    this.#parent.post({ type: 'gone' })
  }
}
