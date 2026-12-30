// A site that serves a program (../../../wasix/tests/fixtures/held-program.c) and the files a start gives it, and the page
// that runs it with `spawn`'s `inPage` in plain Node: the kernel and its guests in `node:worker_threads`, the app's files in
// a real folder. A test mocks `worker/launch.js` with `newKernel`.

import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { fixture } from '../../../wasix/tests/support/fixture.js'
import { buildGuest } from '../../../wasix/tests/support/guest-bundle.mjs'
import { enableEngineFeatures, guestFile } from '../../../wasix/tests/support/run-program.js'
import { NodeKernelWorker } from '../../../worker/tests/support/kernel-worker.js'
import type { ToWorker } from '../../../worker/protocol.js'
import type { InPageOption } from '../../in-page-option.js'

export const ORIGIN = 'https://app.test'
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export const program = fixture('held-program')
export const data = new TextEncoder().encode('the file')
export const extra = new TextEncoder().encode('its bytecode')
export const PROGRAM = '/tool.wasm'
export const DATA = '/orivon/app/tool.data'

let guest = ''
export let root = ''
/** Kernels' Workers not yet terminated. */
export let live = 0
/** The paths the page has asked of the site. */
export const fetched: string[] = []
/** The kernels' Workers that were made. */
export const kernels: Worker[] = []
/** What each kernel's Worker was started with. */
export const spawns: Array<Extract<ToWorker, { type: 'spawn' }>> = []
export const served = new Map<string, Uint8Array>([[PROGRAM, program], ['/files/tool.data', data], ['/files/extra', extra]])

/** The program's option as a start of it names it: with the file it is told to run, unless `files` says otherwise. */
export const inPage = (files: NonNullable<InPageOption['files']> = [{ path: DATA, url: '/files/tool.data', sha256: sha256(data) }], of: Uint8Array = program): InPageOption =>
  ({ sha256: sha256(of), files })

/** With `fail`, no Worker has the memory to make a digest. */
export const digests = { fail: false }

/** Terminating a kernel's thread ends its guests' with it. */
class CountedWorker extends NodeKernelWorker {
  #gone = false
  constructor (window: boolean) {
    super(ORIGIN, guest, Object.fromEntries([...served].map(([path, bytes]) => [`${ORIGIN}${path}`, bytes])), window)
    live++
  }

  override postMessage (message: ToWorker, transfer?: Transferable[]): void {
    if (message.type === 'spawn') spawns.push(message)
    if (message.type === 'digest' && digests.fail) { queueMicrotask(() => { this.onmessage?.({ data: { type: 'digest', id: message.id } }) }); return }
    super.postMessage(message, transfer)
  }

  override terminate (): void {
    if (!this.#gone) { this.#gone = true; live-- }
    super.terminate()
  }
}

export const newKernel = (_name?: string, _wasix?: boolean, window = false): Worker => {
  const made = new CountedWorker(window) as unknown as Worker
  kernels.push(made)
  return made
}

export async function setUpSite (): Promise<void> {
  enableEngineFeatures()
  guest = guestFile(await buildGuest(esbuild))
  root = mkdtempSync(join(tmpdir(), 'orivon-program-site-'))
}

export function removeSite (): void {
  rmSync(root, { recursive: true, force: true })
}

/** Makes this realm a page of the site: its address, its `orivon` over the app's folder, and what it fetches. */
export async function openPage (): Promise<Orivon> {
  const orivon = (await createRealDiskFs(root)).orivon as Orivon
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', orivon)
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url, ORIGIN).pathname
    fetched.push(path)
    const body = served.get(path)
    return body === undefined ? new Response('', { status: 404 }) : new Response(body.slice(), path.endsWith('.wasm') ? { headers: { 'content-type': 'application/wasm' } } : {})
  })
  return orivon
}
