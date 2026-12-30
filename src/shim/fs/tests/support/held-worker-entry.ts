// A Worker the page serves, for windows-held.test.ts: it makes each call it is sent on its own `fs` and says how that ended.

import { parentPort, workerData } from 'node:worker_threads'
import { createOrivonClient } from '../../../worker/orivon-client.js'

const { port } = workerData as { port: MessagePort }
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { platform: 'Win32' } })
;(globalThis as unknown as { orivon: unknown }).orivon = createOrivonClient(port)

type Calls = Record<string, (...args: string[]) => unknown>

void import('../../fs.js').then((fs) => {
  parentPort?.on('message', ({ name, args }: { name: string, args: string[] }) => {
    const call = name.endsWith('Sync') ? (fs as unknown as Calls)[name] : (fs.promises as unknown as Calls)[name]
    void (async () => { await call?.(...args) })().then(() => { parentPort?.postMessage({}) }, (error: { code?: string }) => { parentPort?.postMessage({ code: error.code ?? String(error) }) })
  })
  parentPort?.postMessage('ready')
})
