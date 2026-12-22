// A shell command line as the worker of a ChildProcess: the same messages a child's Worker sends, from the realm that
// started it, so output, `kill()`, `timeout`, `signal`, `maxBuffer` and the stdio modes are ChildProcess's own.

import { Buffer } from 'buffer'
import type { ChildProcess } from '../child-process/child.js'
import type { FromWorker, ToWorker, WorkerLike } from '../worker/protocol.js'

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

export function shellWorker (request: ShellRequest, startProgram: ProgramStarter): WorkerLike {
  const controller = new AbortController()
  const chunks: Uint8Array[] = []
  let ended = false
  let exited = false
  let sink: { write: (data: Uint8Array) => void, end: () => void } | undefined
  let finished: ((input: Uint8Array) => void) | undefined
  const post = (message: FromWorker): void => {
    if (!controller.signal.aborted) worker.onmessage?.({ data: message } as MessageEvent<FromWorker>)
  }
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage (message: ToWorker): void {
      if (message.type === 'stdin') {
        if (sink === undefined) chunks.push(message.data)
        else sink.write(message.data)
      } else if (message.type === 'stdin-end') {
        ended = true
        sink?.end()
        finished?.(Buffer.concat(chunks))
      }
    },
    // After the exit, what still runs is a job with its output sent elsewhere, which goes on.
    terminate (): void { if (!exited) controller.abort() }
  }
  const run = async (): Promise<void> => {
    post({ type: 'started' })
    const { runSession } = await import('./session.js')
    const status = await runSession(request, {
      write: (stream, data) => { post({ type: 'output', stream, data }) },
      readInput: async () => ended ? Buffer.concat(chunks) : await new Promise((done) => { finished = done }),
      feedInput: (next) => {
        sink = next
        for (const chunk of chunks.splice(0)) next.write(chunk)
        if (ended) next.end()
      },
      signal: controller.signal,
      startProgram
    })
    exited = true
    post({ type: 'exit', ...status })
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
