// A realm of cased-realms.test.ts in a thread of its own: a Worker the page serves (`port`), or another tab with an
// `orivon` of its own over the same disk (`root`). It runs in synchronous code from its first turn to its last.

import { parentPort, workerData } from 'node:worker_threads'
import { type Disk, foldingDisk } from '../../../tests/support/folding-disk.js'
import { createOrivonClient } from '../../../worker/orivon-client.js'

const { port, root, platform, kind, turns, me } = workerData as { port?: MessagePort, root: string, platform: string, kind: Disk, turns: Int32Array, me: number }
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { platform } })
;(globalThis as unknown as { orivon: unknown }).orivon = port === undefined ? foldingDisk(kind, true, root).orivon : createOrivonClient(port)

const PAIRS = 60

void import('../../fs.js').then((fs) => {
  const said: unknown[] = []
  const at = (turn: number): void => { for (let now = Atomics.load(turns, 0); now < turn; now = Atomics.load(turns, 0)) Atomics.wait(turns, 0, now) }
  const over = (turn: number): void => { Atomics.store(turns, 0, turn); Atomics.notify(turns, 0) }
  if (me === 1) {
    at(1)
    fs.writeFileSync('d/name', 'one')
    said.push(fs.existsSync('d/name'), fs.existsSync('d/Name'))
    over(2)
    // The page has renamed it to `Name` meanwhile, and this thread has read no message since.
    at(3)
    said.push(fs.existsSync('d/name'), fs.existsSync('d/Name'))
    fs.writeFileSync('d/name', 'two')
    over(4)
  }
  at(5)
  for (let pair = 0; pair < PAIRS; pair++) fs.writeFileSync(`d/race/${me === 1 ? 'n' : 'N'}${String(pair)}`, `${String(me)} ${String(pair)}`)
  if (me === 2) {
    fs.renameSync('d/tab', 'd/Tab')
  }
  parentPort?.postMessage(said)
  // The channel of the tab is read on until the page has heard it.
  setTimeout(() => { process.exit(0) }, 1000)
}, (error: unknown) => { parentPort?.postMessage(String((error as Error).stack)) })
