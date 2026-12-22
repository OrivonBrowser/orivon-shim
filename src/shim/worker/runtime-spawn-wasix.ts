// Inside the Worker: runs a WASIX program on a kernel of its own (../wasix/), its files and sockets the page's orivon,
// the files the site serves its programs, and its input and output the page's ChildProcess streams.

import type { Orivon } from '../../contracts/capability-api.js'
import { setOrivon } from '../orivon-global.js'
import type { WasiFs } from '../wasi/context.js'
import type { PathError } from '../wasi/fds.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { E } from '../wasix/errno.js'
import { InputQueue } from '../wasix/kernel/input.js'
import { createKernel, type RunningKernel } from '../wasix/kernel/kernel.js'
import { createGuestWorker } from '../wasix/kernel/launch.js'
import { programOf } from '../wasix/kernel/programs/index.js'
import { signalName } from '../wasix/signal-names.js'
import { terminalOf } from '../wasix/kernel/terminal.js'
import { createOrivonClient } from './orivon-client.js'
import { OutputAcks, type ParentChannel } from './parent.js'
import type { SpawnProgram, SpawnStart, StreamName } from './protocol.js'
import { PipeReader } from './stdin-pipe.js'
import { PipeInput } from './wasix-input.js'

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

export async function runThreaded (start: SpawnStart, program: Extract<SpawnProgram, { kind: 'threaded' }>, parent: ParentChannel, wasm: typeof WebAssembly): Promise<void> {
  const fail = (message: string, code: string = 'ENOEXEC'): void => { parent.post({ type: 'failed', error: { name: 'Error', message, code } }) }
  if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) {
    fail(NOT_ISOLATED)
    return
  }
  const queued = new InputQueue()
  const acks = new OutputAcks()
  let kernel: RunningKernel | undefined
  parent.onMessage((message) => {
    if (message.type === 'stdin') queued.push(message.data)
    else if (message.type === 'stdin-end') queued.end()
    else if (message.type === 'ack') acks.ack(message.stream)
    else if (message.type === 'signal') {
      const first = kernel?.processes.values().next().value
      if (first !== undefined) kernel?.sendSignal(first, message.signal)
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
  try {
    kernel = createKernel({
      fs: orivon.fs as WasiFs,
      net: orivon.net as SocketNet | undefined,
      createWorker: createGuestWorker,
      fetchFile: siteFiles(self.location.origin),
      input: start.stdinPipe === undefined ? queued : new PipeInput(new PipeReader(start.stdinPipe)),
      output: sink('stdout'),
      errors: sink('stderr'),
      terminal: start.terminal,
      pid: start.pid ?? 1,
      wasm
    })
    const loaded = await programOf(kernel, program.path, program.bytes, program.prepared)
    kernel.run(loaded, start.args, Object.entries(start.env).map(([key, value]) => `${key}=${value}`), start.preopens['.'] ?? '/')
  } catch (error) {
    kernel?.close()
    if ((error as Partial<PathError>)?.errno === E.NOMEM) fail('the program cannot be started: there is no memory left for another one', 'ENOMEM')
    else fail(`the program cannot be started: ${String((error as Error)?.message ?? error)}`)
    return
  }
  parent.post({ type: 'started', takesSignals: true })
  const status = await kernel.ended
  // The low 8 bits, as Node on Linux reports a child's status.
  if ('code' in status) parent.post({ type: 'exit', code: status.code & 0xff, signal: null })
  else parent.post({ type: 'exit', code: null, signal: signalName(status.signal) })
}
