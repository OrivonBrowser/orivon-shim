// `execFile('pg_ctl', ['start'])` in a site: the call is answered when the program ends, though the server it left runs
// on, and what that server writes afterwards is still taken.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from '../../fs/fs.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { execFile } from '../index.js'
import { openSite, PROGRAM, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

let site: Site

beforeEach(async () => {
  site = await openSite()
  site.served.set(PROGRAM, fixture('linux-programs', 'asyncify'))
})
afterEach(async () => { await site.close() })

describe.skipIf(!hasJspi)('a program that leaves a daemon', () => {
  it('has ended for the page, and the daemon runs on', async () => {
    const answer = await new Promise<string>((resolve, reject) => {
      execFile(PROGRAM, ['daemon'], (error, stdout) => { if (error === null) resolve(String(stdout)); else reject(error) })
    })
    expect(answer).toBe('server started\n')
    // The daemon now writes a mebibyte nobody reads, and says when it is through.
    await fs.promises.writeFile('stop', '')
    await vi.waitFor(async () => { await fs.promises.access('done') }, { timeout: 10_000 })
  }, 20_000)
})
