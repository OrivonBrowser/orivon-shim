// A WASIX program and all it starts, on a kernel of its own (../wasix/) inside a Worker: its files and sockets the page's
// orivon, the files the site serves its programs, and its input and output the page's streams. runtime-spawn-wasix.ts makes
// one for a `spawn`, wasix-held.ts one that is started before the page asks.

import type { StoreFs } from '../fs/link-store.js'
import { subscribeToOthers } from '../fs/notices.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { asksForNullChecks } from '../wasix/arena/null-checks.js'
import { asksForCasts } from '../wasix/call-casts.js'
import { asksForPreemption } from '../wasix/preempt-checks.js'
import { InputQueue } from '../wasix/kernel/input.js'
import { jobOf } from '../wasix/kernel/jobs/groups.js'
import { createKernel, type RunningKernel } from '../wasix/kernel/kernel.js'
import { createGuestWorker } from '../wasix/kernel/launch.js'
import { createMemory } from '../wasix/kernel/process.js'
import { terminalOf } from '../wasix/kernel/terminal.js'
import { SIGKILL } from '../wasix/kernel/signals.js'
import type { InputSource, Process, Program } from '../wasix/kernel/types.js'
import type { Brought } from '../wasix/kernel/vfs/made/brought.js'
import { signalName } from '../wasix/signal-names.js'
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

export type FamilyStart = Pick<SpawnStart, 'env' | 'preopens' | 'pipes' | 'ipc' | 'terminal' | 'programs' | 'resources' | 'pid' | 'ppid' | 'detached' | 'sockets' | 'devices'>

export interface FamilyFrom {
  readonly fs: StoreFs
  readonly net: SocketNet | undefined
  /** Descriptor 0; without it, the `stdin` messages. */
  readonly input?: InputSource | undefined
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

  constructor (start: FamilyStart, parent: ParentChannel) {
    this.#start = start
    this.#parent = parent
    this.#queued = new InputQueue((bytes) => { parent.post({ type: 'stdin-ack', bytes }) })
    this.#descriptors = new ChildDescriptors(parent, start.pipes ?? [], start.ipc)
    parent.onMessage((message) => {
      if (message.type === 'stdin') this.#queued.push(message.data)
      else if (message.type === 'stdin-end') this.#queued.end()
      else if (message.type === 'ack') this.#acks.ack(message.stream)
      else if (this.#descriptors.receive(message)) return
      else if (message.type === 'signal') this.#signal(message.signal, message.group === true)
      else if (message.type === 'resize' && this.#kernel !== undefined) terminalOf(this.#kernel)?.resize({ columns: message.columns, rows: message.rows })
    })
  }

  #signal (signal: number, whole: boolean): void {
    const first = this.#first
    if (this.#kernel === undefined || first === undefined) return
    // SIGKILL reaches the whole family, as ending this Worker would.
    if (signal === SIGKILL) { this.#kernel.close(); return }
    // `process.kill(-pid)` reaches every process of a detached child's group, `child.kill` the one.
    const group = jobOf(first).pgid
    const to = whole ? [...this.#kernel.processes.values()].filter((each) => each.status === undefined && jobOf(each).pgid === group) : [first]
    for (const each of to) this.#kernel.sendSignal(each, signal)
  }

  /** A copy crosses, never `data` itself: the guest's memory is shared and cannot be transferred. */
  #sink (stream: StreamName): (data: Uint8Array) => Promise<void> {
    return async (data) => {
      const acked = this.#acks.wait(stream)
      const copy = data.slice()
      this.#parent.post({ type: 'output', stream, data: copy }, [copy.buffer])
      await acked
    }
  }

  get #env (): string[] { return Object.entries(this.#start.env).map(([key, value]) => `${key}=${value}`) }

  /** Makes the kernel, on which nothing runs yet. */
  open ({ fs, net, input, brought }: FamilyFrom, wasm: typeof WebAssembly): RunningKernel {
    const start = this.#start
    const { origin } = self.location
    return this.#kernel = createKernel({
      fs,
      net,
      netNews: (news) => { this.#parent.post({ type: 'net-news', news }) },
      ...(start.sockets === undefined ? {} : { sockets: start.sockets }),
      ...(start.devices === undefined ? {} : { devices: start.devices }),
      createWorker: createGuestWorker,
      fetchFile: siteFiles(origin),
      brought,
      // `.gz` is the name in the package's own folder, which a developer may copy to the site by hand.
      packagedFile: async (file) => {
        const at = `${start.programs ?? PROGRAMS_FOLDER}${file}`
        return await siteFiles(origin)(`${at}.gzip`) ?? await siteFiles(origin)(`${at}.gz`)
      },
      input: input ?? this.#queued,
      output: this.#sink('stdout'),
      errors: this.#sink('stderr'),
      terminal: start.terminal,
      ...(start.resources === undefined ? {} : { resources: start.resources }),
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
  }

  /** Runs the first program. */
  async run (program: Program, args: readonly string[]): Promise<Process> {
    const start = this.#start
    const kernel = this.#kernel as RunningKernel
    const fresh = await kernel.withMemory(() => createMemory(program, kernel.options.wasm))
    const first = this.#first = kernel.run(program, args, this.#env, start.preopens['.'] ?? '/', fresh)
    // A detached child leads a session, as Node's does; one in a terminal stays in the session that terminal controls.
    if (start.detached === true && start.terminal === undefined) jobOf(first).sid = first.pid
    this.#descriptors.attach(kernel, first)
    return first
  }

  close (): void { this.#kernel?.close() }

  /** Tells the parent how the first program ended, and then when all it left running has. */
  async toEnd (): Promise<void> {
    const kernel = this.#kernel as RunningKernel
    let orphans = false
    const status = await Promise.race([kernel.ended, kernel.left.then((left) => { orphans = true; return left })])
    // A daemon may hold a pipe for good, so only a family that is over is waited for.
    if (!orphans) await this.#descriptors.drained()
    // Nobody writes to a program that has ended: what still reads stdin hears its end.
    else this.#queued.end()
    // The low 8 bits, as Node on Linux reports a child's status.
    const how = 'code' in status ? { code: status.code & 0xff, signal: null } : { code: null, signal: signalName(status.signal) }
    this.#parent.post({ type: 'exit', ...how, ...(orphans ? { orphans } : {}) })
    if (!orphans) return
    await kernel.ended
    await this.#descriptors.drained()
    this.#parent.post({ type: 'gone' })
  }
}
