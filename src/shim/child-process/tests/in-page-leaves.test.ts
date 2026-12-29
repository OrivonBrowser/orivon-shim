// What a page has read of its programs is let go of when the page is: its document may outlive it in the renderer.

import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { broughtFile } from '../in-page.js'
import { spawn } from '../index.js'
import { fetched, openPage, removeSite, served, setUpSite, sha256 } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const program = fixture('brought-files')
const data = new TextEncoder().encode('the data\n')
const heard: Array<(event: { persisted?: boolean }) => void> = []

beforeAll(async () => {
  await setUpSite()
  served.set('/brought.wasm', program)
  served.set('/own.pack', data)
}, 60_000)
beforeEach(async () => {
  await openPage()
  vi.stubGlobal('addEventListener', (type: string, listener: (event: { persisted?: boolean }) => void) => { if (type === 'pagehide') heard.push(listener) })
})
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

/** The addresses of the site that one start has asked for. */
async function asksFor (): Promise<string[]> {
  fetched.length = 0
  const child = spawn('/brought.wasm', ['args'], { inPage: { sha256: sha256(program), archives: [{ url: '/own.pack', sha256: sha256(data), files: [{ path: '/usr/lib/brought/data.txt', offset: 0, size: data.length }] }] } })
  child.stdout?.resume()
  await once(child, 'close')
  return fetched.map((url) => new URL(url, 'http://x').pathname).filter((path) => path === '/brought.wasm' || path === '/own.pack').sort()
}

it('hears of its end from the first file it reads, whether or not a program was started', async () => {
  fetched.length = 0
  const read = async (): Promise<unknown> => await broughtFile({ sha256: sha256(program), files: [{ path: '/data.txt', url: '/own.pack', sha256: sha256(data) }] }, '/data.txt')
  expect(await read()).toEqual(data)
  expect(heard).toHaveLength(1)
  // One of the app's own by that name.
  heard[0]?.({})
  await read()
  expect(fetched).toEqual(['/own.pack'])
  heard[0]?.({ persisted: false })
  await read()
  expect(fetched).toEqual(['/own.pack', '/own.pack'])
  heard[0]?.({ persisted: false })
})

it('keeps what it read for its next start, and nothing once it is gone for good', async () => {
  expect(await asksFor()).toEqual(['/brought.wasm', '/own.pack'])
  expect(await asksFor()).toEqual([])
  expect(heard).toHaveLength(1)
  heard[0]?.({ persisted: true })
  expect(await asksFor()).toEqual([])
  heard[0]?.({ persisted: false })
  expect(await asksFor()).toEqual(['/brought.wasm', '/own.pack'])
})

it('lets go of what a start has read that still waits for the browser, and reads it anew if it is there after all', async () => {
  heard[0]?.({ persisted: false })
  let answers = (): void => {}
  const { orivon } = globalThis as unknown as { orivon: { app?: object } }
  vi.stubGlobal('orivon', { ...orivon, app: { ...orivon.app, undeclaredResources: async () => { await new Promise<void>((resolve) => { answers = resolve }) } } })
  const asked = asksFor()
  await vi.waitFor(() => { expect(fetched).toContain('/own.pack') })
  await new Promise((resolve) => { setTimeout(resolve, 200) })
  heard[0]?.({ persisted: false })
  answers()
  expect(await asked).toEqual(['/brought.wasm', '/brought.wasm', '/own.pack', '/own.pack'])
})
