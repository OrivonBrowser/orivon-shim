// A child or thread whose script is held until something it needs has loaded (fs/sync-hold.ts): the runtime waits for
// it, so it does not end before its first line, and what that line throws ends it as an uncaught error does.

import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { type OrivonServer, serveOrivon } from '../orivon-server.js'
import type { ParentChannel } from '../parent.js'
import type { FromWorker } from '../protocol.js'
import { type ForkScope, runFork } from '../runtime-fork.js'

const HELD = Symbol.for('orivon.shim.sync-held')
let disk: RealDiskFs | undefined
let server: OrivonServer | undefined

afterEach(async () => {
  await server?.dispose()
  await disk?.cleanup()
})

async function run (program: (scope: ForkScope) => Promise<unknown>): Promise<{ posts: FromWorker[], url: unknown }> {
  disk = await createRealDiskFs()
  const channel = new MessageChannel()
  server = serveOrivon(channel.port1, disk.orivon)
  const posts: FromWorker[] = []
  const parent: ParentChannel = { post: (message) => { posts.push(message) }, onMessage: () => {} }
  const scope = Object.assign(new EventTarget(), {
    setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis),
    close: () => {}
  }) as unknown as ForkScope
  await runFork({ type: 'fork', url: 'https://app.test/child.js', argv: ['node', '/child.js'], env: {}, cwd: '/orivon/app', serialization: 'json', orivon: channel.port2 }, parent, scope, async () => {
    ;(scope as unknown as Record<symbol, unknown>)[HELD] = program(scope)
  })
  return { posts, url: (scope as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.script-url')] }
}

describe('a held program', () => {
  it('runs before the child ends, which knows where its script is served', async () => {
    let ran = false
    const { posts, url } = await run(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      ran = true
    })
    expect(ran).toBe(true)
    expect(url).toBe('https://app.test/child.js')
    await expect.poll(() => posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null })
  })

  it('ends the child with code 1 when its first line throws', async () => {
    const { posts } = await run(async () => { throw new Error('first line') })
    expect(posts).toContainEqual({ type: 'exit', code: 1, signal: null })
  })
})
