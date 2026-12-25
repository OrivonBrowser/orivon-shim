// `child.kill('SIGKILL')` of a WASIX program with processes of its own: they end through its kernel, and no guest
// Worker is left.

import { readdirSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWindowForTests } from '../host-client.js'
import { spawn } from '../index.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { guestsAlive, openSite, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

const programs = new URL('../../wasix/programs/', import.meta.url)
let site: Site

beforeEach(async () => {
  site = await openSite()
  for (const name of readdirSync(programs)) {
    if (name.endsWith('.gz')) site.served.set(`/orivon-programs/${name}`, new Uint8Array(readFileSync(new URL(name, programs))))
  }
})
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
})
