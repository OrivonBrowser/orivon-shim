// The threads of link-stress.test.ts. Started as a tab, a thread stands for a page: it has the disk itself, serves the
// orivon of the threads it starts, and in the tab whose page uses the shim it runs the loops as well. Started as a thread,
// it is a Worker of such a page, with nothing but the port to it.

import { parentPort, Worker, workerData, type MessagePort as NodePort } from 'node:worker_threads'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { createOrivonClient } from '../../../worker/orivon-client.js'
import { serveOrivon, type OrivonServer } from '../../../worker/orivon-server.js'
import { callsOf, stress, type Thread } from './link-stress-loops.js'

export interface StartThread {
  readonly start: Thread
  readonly blocking: boolean
  /** Whether the thread hears what other realms announce; one that does not finds out by asking. */
  readonly told: boolean
  readonly notes: NodePort
}

export interface StartTab {
  readonly root: string
  readonly file: string
  /** The page itself uses the shim, so it makes the changes of its threads and some of its own. */
  readonly page?: StartThread
}

const given = workerData as { tab: StartTab } | (StartThread & { port: MessagePort })
const globals = globalThis as { orivon?: unknown, BroadcastChannel?: unknown }

async function run ({ start, blocking, notes }: StartThread): Promise<void> {
  const fs = await import('../../fs.js')
  await stress(callsOf(fs, blocking), start, (note) => { notes.postMessage(note) })
  notes.postMessage({ over: true })
}

if ('tab' in given) {
  const { root, file, page } = given.tab
  const disk = await createRealDiskFs(root)
  globals.orivon = disk.orivon
  const threads = new Map<number, { worker: Worker, server: OrivonServer }>()
  parentPort?.on('message', (message: { thread?: StartThread, kill?: number }) => {
    if (message.thread !== undefined) {
      const { port1, port2 } = new MessageChannel()
      const server = serveOrivon(port1, disk.orivon)
      const worker = new Worker(file, { workerData: { ...message.thread, port: port2 }, transferList: [port2 as never, message.thread.notes] })
      threads.set(message.thread.start.number, { worker, server })
    }
    const ending = message.kill === undefined ? undefined : threads.get(message.kill)
    if (ending !== undefined) void ending.worker.terminate().then(async () => { await ending.server.dispose(); parentPort?.postMessage({ killed: message.kill }) })
  })
  if (page !== undefined) void run(page)
} else {
  globals.orivon = createOrivonClient(given.port)
  if (!given.told) globals.BroadcastChannel = undefined
  await run(given)
}
