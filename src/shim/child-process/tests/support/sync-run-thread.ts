// The thread a page's synchronous helper runs in, for tests: the helper's own file, with `orivon.fs` over a real folder,
// the messages of a forked child, and a site that serves no program.

import { parentPort, workerData } from 'node:worker_threads'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'

const port = parentPort!

void createRealDiskFs().then((disk) => {
  const scope = globalThis as unknown as Record<string, unknown>
  scope['orivon'] = disk.orivon
  scope['location'] = new URL('https://app.test/')
  scope['fetch'] = async () => new Response(null, { status: 404 })
  process.on = ((name: string, listener: (message: unknown) => void) => { if (name === 'message') port.on('message', listener); return process }) as typeof process.on
  Object.assign(process, { send: (message: unknown) => { port.postMessage(message); return true } })
  new Function((workerData as { helper: string }).helper)()
  port.postMessage({ root: disk.root })
})
