// `spawn('pg_ctl', ['start'])` in a site: 'exit' comes when the program ends, though the server it left runs on, and
// 'close' once that server, which holds the program's stdout, has ended too: so `execFile` is answered then, as Node's is.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from '../../fs/fs.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { execFile, spawn } from '../index.js'
import { openSite, PROGRAM, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ workersGone: async () => {}, createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

let site: Site

beforeEach(async () => {
  site = await openSite()
  site.served.set(PROGRAM, fixture('linux-programs', 'asyncify'))
})
afterEach(async () => { await site.close() })

describe.skipIf(!hasJspi)('a program that leaves a daemon', () => {
  it('has ended for the page while the daemon runs on, and holds the streams until that ends', async () => {
    let answer: string | undefined
    const child = execFile(PROGRAM, ['daemon'], { maxBuffer: 1 << 22 }, (error, stdout) => { answer = String(error ?? stdout) })
    await new Promise((resolve) => { child.once('exit', resolve) })
    expect(child.exitCode).toBe(0)
    expect(answer).toBeUndefined()
    // The daemon now writes a mebibyte, and says when it is through.
    await fs.promises.writeFile('stop', '')
    await vi.waitFor(async () => { await fs.promises.access('done') }, { timeout: 10_000 })
    await vi.waitFor(() => { expect(answer?.length).toBe('server started\n'.length + (1 << 20)) }, { timeout: 10_000 })
  }, 30_000)

  it('is ended by the number of its group, and its next write is told where nobody reads', async () => {
    const child = spawn(PROGRAM, ['daemon'])
    const events: string[] = []
    child.on('exit', () => { events.push('exit') })
    const closed = new Promise<void>((resolve) => { child.on('close', () => { events.push('close'); resolve() }) })
    await new Promise((resolve) => { child.once('exit', resolve) })
    expect(child.kill()).toBe(false)
    const pid = child.pid as number
    expect(site.process.kill?.(-pid, 0)).toBe(true)
    expect(events).toEqual(['exit'])
    expect(site.process.kill?.(-pid, 'SIGKILL')).toBe(true)
    await closed
    expect(events).toEqual(['exit', 'close'])
    // Its streams close as it ends, a moment before nobody has its number any more, as on Linux.
    await vi.waitFor(() => { expect(() => site.process.kill?.(-pid, 0)).toThrow('ESRCH') }, { timeout: 10_000 })
  }, 30_000)
})
