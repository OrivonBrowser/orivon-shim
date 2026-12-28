// Every form a program names a script by, for `fork`, `new Worker` and `node <file>`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { type ChildProcess, fork, spawn } from '../index.js'
import { moduleAddress } from '../module-address.js'
import { Worker } from '../thread.js'
import { forkModules, threadModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN, href: `${ORIGIN}/` })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => forkModules.has(url) && !url.endsWith('gone.js') ? new Response('', { headers: { 'content-type': 'text/javascript' } }) : new Response(null, { status: 404 }))
  ;(globalThis as unknown as Record<symbol, Map<string, string>>)[Symbol.for('orivon.shim.served')] = new Map([['/orivon/app/built.js', `${ORIGIN}/orivon-child/built.mjs`]])
})

afterEach(async () => {
  vi.unstubAllGlobals()
  delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.served')]
  forkModules.clear()
  threadModules.clear()
  await disk.cleanup()
})

const FORMS: ReadonlyArray<[string, string | URL, string]> = [
  ['a relative path', './x.js', `${ORIGIN}/x.js`],
  ['an absolute path below the app', '/orivon/app/x.js', `${ORIGIN}/x.js`],
  ['a file: URL of one', new URL('file:///orivon/app/x.js'), `${ORIGIN}/x.js`],
  ['a bundled target', '/orivon/app/built.js', `${ORIGIN}/orivon-child/built.mjs`]
]

function ended (child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => { child.on('error', () => {}).on('close', resolve) })
}

describe('the script a program names', () => {
  it.each(FORMS)('is loaded by fork from %s', async (_name, path, url) => {
    let ran = false
    forkModules.set(url, () => { ran = true })
    expect(await ended(fork(path as string))).toBe(0)
    expect(ran).toBe(true)
  })

  it.each(FORMS.filter(([name]) => name !== 'a bundled target'))('is loaded by spawn of node from %s', async (_name, path, url) => {
    if (path instanceof URL) return
    let ran = false
    forkModules.set(url, () => { ran = true })
    expect(await ended(spawn('node', [path]))).toBe(0)
    expect(ran).toBe(true)
  })

  it.each(FORMS)('is loaded by new Worker from %s', async (_name, path, url) => {
    let ran = false
    threadModules.set(url, () => { ran = true })
    const worker = new Worker(path)
    expect(await new Promise((resolve) => worker.on('exit', resolve))).toBe(0)
    expect(ran).toBe(true)
  })

  it('fails as Node does where nothing is there', async () => {
    const refuse = (): never => { throw new TypeError('Failed to fetch dynamically imported module') }
    threadModules.set(`${ORIGIN}/gone.js`, refuse)
    const worker = new Worker('/orivon/app/gone.js')
    const error = await new Promise<{ code?: string, message: string }>((resolve) => worker.on('error', resolve))
    expect([error.code, error.message]).toEqual(['MODULE_NOT_FOUND', "Cannot find module '/orivon/app/gone.js'"])
  })

  it('is run from the site\'s folder by a thread, where the program wrote it', async () => {
    const fs = await import('../../fs/promises.js')
    await fs.default.writeFile('/orivon/app/written.js', "require('worker_threads').parentPort.postMessage(__filename)")
    const worker = new Worker('/orivon/app/written.js')
    const exit = await new Promise((resolve) => worker.on('error', (error) => resolve(String(error))).on('exit', resolve))
    expect(String(exit)).not.toContain('Failed to fetch')
  })
})

describe('a page address the build knows stands for a script', () => {
  it('is loaded from where the script was bundled, and any other page address from itself', () => {
    const served = ((globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.served')] ??= new Map()) as Map<string, string>
    served.set('https://app.test/w.js', 'https://app.test/orivon-child/src/w.mjs')
    const at = (href: string): unknown => { const { url, built } = moduleAddress(new URL(href), undefined, 'https://app.test', 'worker_threads.Worker', 'a thread'); return [url, built] }
    expect(at('https://app.test/w.js')).toEqual(['https://app.test/orivon-child/src/w.mjs', true])
    expect(at('https://app.test/other.js')).toEqual(['https://app.test/other.js', false])
    served.delete('https://app.test/w.js')
  })
})
