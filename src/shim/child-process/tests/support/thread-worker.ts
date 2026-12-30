// A Worker stand-in that runs the generated Worker runtime in a real worker_threads thread, so a child can block in
// Atomics.wait while this thread, its parent, goes on. The child's module is loaded from a file in place of the app's
// address.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { runtimeSource } from '../../../worker/tests/support/runtime-source.js'
import type { FromWorker, ToWorker, WorkerLike } from '../../../worker/protocol.js'

/** Where the modules of the children are, and the folder their runtime is written to. */
export const threadFolder = { path: '' }

export const PREAMBLE = `import { parentPort as __orivonTestPort } from 'node:worker_threads'
const __orivonTestScope = globalThis
delete globalThis.process
__orivonTestScope.self = globalThis
__orivonTestScope.postMessage = (message, transfer) => __orivonTestPort.postMessage(message, transfer)
__orivonTestScope.close = () => {}
const __orivonTestEvents = new EventTarget()
__orivonTestScope.addEventListener = __orivonTestEvents.addEventListener.bind(__orivonTestEvents)
__orivonTestScope.location = new URL('https://app.test/')
__orivonTestPort.on('message', (data) => __orivonTestScope.onmessage?.({ data }))
`

let written = ''

function runtimeFile (): string {
  const file = join(threadFolder.path, 'runtime.mjs')
  if (written !== file) writeFileSync(file, PREAMBLE + runtimeSource)
  return (written = file)
}

export function createThreadWorker (): WorkerLike {
  const thread = new Worker(runtimeFile(), { stderr: false })
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage (message: ToWorker, transfer: readonly unknown[] = []) {
      const url = 'url' in message ? pathToFileURL(join(threadFolder.path, new URL(message.url as string).pathname)).href : undefined
      thread.postMessage(url === undefined ? message : { ...message, url }, transfer as never)
    },
    terminate () { void thread.terminate() }
  }
  thread.on('message', (data: FromWorker) => { worker.onmessage?.({ data } as MessageEvent<FromWorker>) })
  thread.on('error', (error) => { worker.onerror?.({ message: String(error.stack ?? error), preventDefault () {} } as ErrorEvent) })
  return worker
}
