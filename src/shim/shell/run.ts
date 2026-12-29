// A shell command line as the worker of a ChildProcess: the same messages a child's Worker sends, from the realm that
// started it, so output, `kill()`, `timeout`, `signal`, `maxBuffer` and the stdio modes are ChildProcess's own.

import { Buffer } from 'buffer'
import type { ChildProcess } from '../child-process/child.js'
import type { FromWorker, ToWorker, WorkerLike } from '../worker/protocol.js'
import { signalName } from '../wasix/signal-names.js'
import type { Input, Left } from './pipe.js'

/** Starts one program of the app, or `node`, without a shell. */
export type ProgramStarter = (name: string, args: readonly string[], options: { cwd: string, env: Record<string, string> }) => ChildProcess

export interface ShellRequest {
  readonly script: string
  /** Arguments of the first command that are never parsed: a utility spawned with its argument list. */
  readonly argv?: readonly string[]
  readonly shell: 'sh' | 'bash'
  /** The shell's path as the caller named it, which its messages carry. */
  readonly spelled: string
  /** `$0`. */
  readonly argv0: string
  /** The line number a message carries. */
  readonly line: number
  readonly cwd: string
  readonly env: Record<string, string>
}

type Sink = Parameters<Input['feedInput']>[0]

export function shellWorker (request: ShellRequest, startProgram: ProgramStarter): WorkerLike {
  const controller = new AbortController()
  /** What was written and no command has taken: a writer waits past a pipe's worth of it, as it does with a real one. */
  const chunks: Uint8Array[] = []
  /** Set once the input is read whole, so that all of it is taken as it comes. */
  let reading = false
  let ended = false
  let exited = false
  /** What the line left running. */
  const left = new Set<Left>()
  let held = true
  let sink: Sink | undefined
  let finished: ((input: Uint8Array) => void) | undefined
  const post = (message: FromWorker): void => {
    if (!controller.signal.aborted) worker.onmessage?.({ data: message } as MessageEvent<FromWorker>)
  }
  const took = (data: Uint8Array): void => { post({ type: 'stdin-ack', bytes: data.length }) }
  const give = (to: Sink, data: Uint8Array): void => { to.write(data, () => { took(data) }) }
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage (message: ToWorker): void {
      if (message.type === 'stdin') {
        if (sink !== undefined) give(sink, message.data)
        else {
          chunks.push(message.data)
          if (reading) took(message.data)
        }
      } else if (message.type === 'stdin-end') {
        ended = true
        sink?.end()
        finished?.(Buffer.concat(chunks))
      } else if (message.type === 'signal' && exited) for (const one of [...left]) one.kill(signalName(message.signal))
    },
    // After the exit, what still runs is a job with its output sent elsewhere, which goes on.
    terminate (): void {
      if (exited) return
      controller.abort()
      for (const one of [...left]) one.kill('SIGKILL')
    }
  }
  /** The end of the output once nothing left holds it, and of the line once nothing is left. */
  const told = (): void => {
    if (!exited) return
    if (held && ![...left].some((one) => one.holds)) {
      held = false
      post({ type: 'output-end', stream: 'stdout' })
      post({ type: 'output-end', stream: 'stderr' })
    }
    if (left.size === 0) post({ type: 'gone' })
  }
  const run = async (): Promise<void> => {
    post({ type: 'started' })
    const { runSession } = await import('./session.js')
    const status = await runSession(request, {
      write: (stream, data) => { post({ type: 'output', stream, data }) },
      readInput: async () => {
        if (!reading) for (const chunk of chunks) took(chunk)
        reading = true
        return ended ? Buffer.concat(chunks) : await new Promise((done) => { finished = done })
      },
      feedInput: (next) => {
        sink = next
        for (const chunk of chunks.splice(0)) if (reading) next.write(chunk, () => {}); else give(next, chunk)
        if (ended) next.end()
      },
      signal: controller.signal,
      leave: (one) => {
        left.add(one)
        void one.done.catch(() => {}).then(() => { left.delete(one); told() })
      },
      startProgram
    })
    exited = true
    post({ type: 'exit', ...status, ...(left.size > 0 ? { orphans: true as const, heard: true as const } : {}) })
    if (left.size > 0) told()
  }
  // After attach() has set onmessage and sent what was written before the worker existed.
  queueMicrotask(() => {
    run().catch((error: unknown) => {
      post({ type: 'output', stream: 'stderr', data: Buffer.from(`${request.spelled}: ${String((error as Error)?.message ?? error)}\n`) })
      post({ type: 'exit', code: 2, signal: null })
    })
  })
  return worker
}
