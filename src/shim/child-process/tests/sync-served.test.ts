// The synchronous helper runs a child in a realm of its own, which runs none of the app's bundle: the addresses of the
// files the bundle holds (polyfills/page-file-url.ts) go over with the request, so `execFileSync(process.execPath,
// [script])` finds the child that was built for `script`.

import { describe, expect, it, vi } from 'vitest'
import { addServedAddresses, servedAddress } from '../../polyfills/page-file-url.js'
import { encodeReply } from '../../worker/sync-channel.js'

const asked: unknown[] = []
vi.mock('../../fs/sync-agent.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../fs/sync-agent.js')>(),
  pageRunner: () => (_fs: unknown, request: unknown) => { asked.push(request); return encodeReply({ pid: 2, stdout: null, stderr: null, status: 0, signal: null }) },
  startSyncAgent: () => {}
}))
vi.mock('../../fs/sync-orivon.js', () => ({ trySyncFs: () => ({}) }))

const SCRIPT = '/orivon/app/node_modules/shelljs/src/exec-child.js'
const ADDRESS = 'https://app.test/orivon-child/node_modules/shelljs/src/exec-child.mjs'

describe('a synchronous child', () => {
  it('is asked for with every served address the asking realm knows', async () => {
    addServedAddresses([[SCRIPT, ADDRESS]])
    const { spawnSyncOnPage } = await import('../sync-page.js')
    spawnSyncOnPage()!({ command: 'node', args: [SCRIPT], env: {}, maxBuffer: 1024 })
    expect(asked).toEqual([expect.objectContaining({ served: [[SCRIPT, ADDRESS]] })])
  })

  it('takes them in the helper before it starts', async () => {
    const { run } = await import('../sync-run.js')
    await run({ command: 'no-such-program', args: [], env: {}, maxBuffer: 1024, served: [['/orivon/app/other.js', ADDRESS]] })
    expect(servedAddress('/orivon/app/other.js')).toBe(ADDRESS)
  })
})
