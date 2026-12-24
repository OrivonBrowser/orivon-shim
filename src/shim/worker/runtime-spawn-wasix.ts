// Inside the Worker: runs a WASIX program on a kernel of its own (../wasix/), its files and sockets the page's orivon,
// the files the site serves its programs, and its input and output the page's ChildProcess streams.

import type { Orivon } from '../../contracts/capability-api.js'
import { setOrivon } from '../orivon-global.js'
import type { PathError } from '../wasi/fds.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import type { StoreFs } from '../fs/link-store.js'
import { E } from '../wasix/errno.js'
import { SIGKILL } from '../wasix/kernel/signals.js'
import { InputQueue } from '../wasix/kernel/input.js'
import { jobOf } from '../wasix/kernel/jobs/groups.js'
import { createKernel, type RunningKernel } from '../wasix/kernel/kernel.js'
import { createGuestWorker } from '../wasix/kernel/launch.js'
import { asksForNullChecks } from '../wasix/arena/null-checks.js'
import { asksForPreemption } from '../wasix/preempt-checks.js'
import { asksForCasts } from '../wasix/call-casts.js'
import { createMemory } from '../wasix/kernel/process.js'
import { programOf } from '../wasix/kernel/programs/index.js'
import { signalName } from '../wasix/signal-names.js'
import { terminalOf } from '../wasix/kernel/terminal.js'
import type { Process } from '../wasix/kernel/types.js'
import { subscribeToOthers } from '../fs/notices.js'
import { createOrivonClient } from './orivon-client.js'
import { OutputAcks, type ParentChannel } from './parent.js'
import { createPickedChannel } from './picked-client.js'
import type { SpawnProgram, SpawnStart, StreamName } from './protocol.js'
import { PipeReader } from './stdin-pipe.js'
import { ChildDescriptors } from './wasix-descriptors.js'
import { PipeInput } from './wasix-input.js'
import { stamp } from '../wasix/stamp.js'

/** Where a site's build lays the files of ../wasix/programs/ (../bundler/packaged-programs.ts). */
const PROGRAMS_FOLDER = '/orivon-programs/'

// The browser ends the Workers a Worker has told to end only while that Worker is alive: one that closes at once leaves
// them running, each with its program's memory.
const LINGER_MS = 100

const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'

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

/** Runs the program, then lingers: the caller closes this Worker as soon as this returns. */
export async function runThreaded (start: SpawnStart, program: Extract<SpawnProgram, { kind: 'threaded' }>, parent: ParentChannel, wasm: typeof WebAssembly): Promise<void> {
  await run(start, program, parent, wasm)
  await new Promise((resolve) => { setTimeout(resolve, LINGER_MS) })
}

async function run (start: SpawnStart, program: Extract<SpawnProgram, { kind: 'threaded' }>, parent: ParentChannel, wasm: typeof WebAssembly): Promise<void> {
  const fail = (message: string, code: string = 'ENOEXEC'): void => { parent.post({ type: 'failed', error: { name: 'Error', message, code } }) }
  if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) {
    fail(NOT_ISOLATED)
    return
  }
  const queued = new InputQueue()
  const acks = new OutputAcks()
  let kernel: RunningKernel | undefined
  let first: Process | undefined
  const descriptors = new ChildDescriptors(parent, start.pipes ?? [], start.ipc)
  const picks = createPickedChannel((call) => { parent.post(call) })
  parent.onMessage((message) => {
    if (message.type === 'stdin') queued.push(message.data)
    else if (message.type === 'stdin-end') queued.end()
    else if (message.type === 'ack') acks.ack(message.stream)
    else if (picks.receive(message) || descriptors.receive(message)) return
    else if (message.type === 'signal') {
      if (kernel === undefined || first === undefined) return
      // SIGKILL reaches the whole family, as ending this Worker would.
      if (message.signal === SIGKILL) { kernel.close(); return }
      // `process.kill(-pid)` reaches every process of a detached child's group, `child.kill` the one.
      const group = jobOf(first).pgid
      const to = message.group === true ? [...kernel.processes.values()].filter((each) => each.status === undefined && jobOf(each).pgid === group) : [first]
      for (const each of to) kernel.sendSignal(each, message.signal)
    } else if (message.type === 'resize' && kernel !== undefined) {
      terminalOf(kernel)?.resize({ columns: message.columns, rows: message.rows })
    }
  })
  // A copy crosses, never `data` itself: the guest's memory is shared and cannot be transferred.
  const sink = (stream: StreamName) => async (data: Uint8Array): Promise<void> => {
    const acked = acks.wait(stream)
    const copy = data.slice()
    parent.post({ type: 'output', stream, data: copy }, [copy.buffer])
    await acked
  }
  const orivon = createOrivonClient(start.orivon)
  // The link store (../fs/links.ts) reads the app's files through it, as the rest of `fs` does.
  if ((globalThis as { orivon?: unknown }).orivon === undefined) setOrivon(orivon as unknown as Orivon)
  const env = Object.entries(start.env).map(([key, value]) => `${key}=${value}`)
  try {
    kernel = createKernel({
      fs: picks.fs(orivon.fs as StoreFs),
      net: orivon.net as SocketNet | undefined,
      createWorker: createGuestWorker,
      fetchFile: siteFiles(self.location.origin),
      packagedFile: async (file) => await siteFiles(self.location.origin)(`${start.programs ?? PROGRAMS_FOLDER}${file}.gz`),
      input: start.stdinPipe === undefined ? queued : new PipeInput(new PipeReader(start.stdinPipe)),
      output: sink('stdout'),
      errors: sink('stderr'),
      terminal: start.terminal,
      ...(start.resources === undefined ? {} : { resources: start.resources }),
      watch: subscribeToOthers,
      // A Worker's own address is a blob: with no host name, so the site's is handed in.
      machine: { hostname: new URL(self.location.origin).hostname || 'localhost' },
      pid: start.pid ?? 1,
      ...(start.ppid === undefined ? {} : { parentPid: start.ppid }),
      wasm,
      casts: asksForCasts(env),
      nullChecks: asksForNullChecks(env),
      preempt: asksForPreemption(env, start.terminal !== undefined)
    })
    stamp('its kernel is made')
    const loaded = await programOf(kernel, program.path, program.bytes, program.prepared)
    stamp('compiled')
    const fresh = await kernel.withMemory(() => createMemory(loaded, wasm))
    first = kernel.run(loaded, start.args, env, start.preopens['.'] ?? '/', fresh)
    // A detached child leads a session, as Node's does; one in a terminal stays in the session that terminal controls.
    if (start.detached === true && start.terminal === undefined) jobOf(first).sid = first.pid
    descriptors.attach(kernel, first)
  } catch (error) {
    kernel?.close()
    if ((error as Partial<PathError>)?.errno === E.NOMEM) fail('the program cannot be started: there is no memory left for another one', 'ENOMEM')
    else fail(`the program cannot be started: ${String((error as Error)?.message ?? error)}`)
    return
  }
  parent.post({ type: 'started', takesSignals: true })
  let orphans = false
  const status = await Promise.race([kernel.ended, kernel.left.then((left) => { orphans = true; return left })])
  // A daemon may hold a pipe for good, so only a family that is over is waited for.
  if (!orphans) await descriptors.drained()
  // Nobody writes to a program that has ended: what still reads stdin hears its end.
  else queued.end()
  // The low 8 bits, as Node on Linux reports a child's status.
  const how = 'code' in status ? { code: status.code & 0xff, signal: null } : { code: null, signal: signalName(status.signal) }
  parent.post({ type: 'exit', ...how, ...(orphans ? { orphans } : {}) })
  if (!orphans) return
  await kernel.ended
  await descriptors.drained()
  parent.post({ type: 'gone' })
}
