// A killed program with processes of its own: they end with the built-in shell, which is one program in the page. Those of
// a WASIX program go on, as on Linux, until their group is killed. No guest Worker is left.

import { readdirSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWindowForTests } from '../host-client.js'
import { type ChildProcess, spawn } from '../index.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { guestsAlive, openSite, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ workersGone: async () => {}, createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

const programs = new URL('../../wasix/programs/', import.meta.url)
let site: Site

beforeEach(async () => {
  site = await openSite()
  for (const name of readdirSync(programs)) {
    if (name.endsWith('.gz')) site.served.set(`/orivon-programs/${name}`, new Uint8Array(readFileSync(new URL(name, programs))))
  }
})
const DASH = '/bin/dash.wasm'
const guestsLeft = async (count: number): Promise<void> => { await vi.waitFor(() => { expect(guestsAlive()).toBe(count) }, { timeout: 5000 }) }

/** A shell that is a program itself, with three of its own running. */
async function family (options: object = {}): Promise<{ child: ChildProcess, events: string[], closed: Promise<void> }> {
  site.served.set(DASH, new Uint8Array(gunzipSync(readFileSync(new URL('dash.wasm.gz', programs)))))
  const child = spawn(DASH, ['-c', 'sleep 60 & sleep 60 & sleep 60 & echo ready; wait'], options)
  const events: string[] = []
  child.on('exit', (code, signal) => { events.push(`exit ${String(code)} ${String(signal)}`) })
  const closed = new Promise<void>((resolve) => { child.on('close', () => { events.push('close'); resolve() }) })
  await new Promise((resolve) => { child.stdout?.once('data', resolve) })
  return { child, events, closed }
}

afterEach(async () => {
  useWindowForTests()
  await site.close()
})

/** A shell with five sleeping children, killed once they run. */
async function killOne (): Promise<{ code: number | null, signal: string | null }> {
  const child = spawn('sh', ['-c', 'for i in 1 2 3 4 5; do sleep 60 & done; echo ready; wait'])
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once('data', () => { resolve() })
    child.once('close', () => { reject(new Error('ended before it was ready')) })
  })
  const ended = new Promise<{ code: number | null, signal: string | null }>((resolve) => { child.once('exit', (code, signal) => { resolve({ code, signal }) }) })
  expect(child.kill('SIGKILL')).toBe(true)
  return await ended
}

describe.skipIf(!hasJspi)('a killed program with processes of its own', () => {
  it('ends with the signal and leaves no Worker', async () => {
    for (let i = 0; i < 6; i++) expect(await killOne()).toEqual({ code: null, signal: 'SIGKILL' })
    await vi.waitFor(() => { expect(guestsAlive()).toBe(0) }, { timeout: 5000 })
  }, 60_000)

  it('leaves the others running where a WASIX program alone is killed, until its group is', async () => {
    const { child, events, closed } = await family()
    expect(child.kill('SIGKILL')).toBe(true)
    await new Promise((resolve) => { child.once('exit', resolve) })
    expect(child.kill()).toBe(false)
    const group = -(child.pid as number)
    expect(site.process.kill?.(group, 0)).toBe(true)
    expect(events).toEqual(['exit null SIGKILL'])
    site.process.kill?.(group, 'SIGTERM')
    await closed
    expect(events).toEqual(['exit null SIGKILL', 'close'])
    // As on Linux, the output closes a moment before the last process is taken from its group.
    await vi.waitFor(() => { expect(() => site.process.kill?.(group, 0)).toThrow('ESRCH') })
    await guestsLeft(0)
  }, 60_000)

  it('ends all of them where its group is killed', async () => {
    const { child, events, closed } = await family({ detached: true })
    site.process.kill?.(-(child.pid as number), 'SIGKILL')
    await closed
    expect(events).toEqual(['exit null SIGKILL', 'close'])
    await guestsLeft(0)
  }, 60_000)
})
