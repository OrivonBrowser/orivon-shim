import { expect, it } from 'vitest'
import { Liveness, trackScope } from '../liveness.js'

// A Node child waits for a digest and for a stream being read to its end; each holds the child until it settles.
it('WebCrypto and a body read hold the child while pending, and let go on either end', async () => {
  let idle = 0
  const liveness = new Liveness(() => { idle++ }, (run) => { setTimeout(run, 0) })
  let settle: (value: string) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const subtle = { digest: async () => await new Promise<string>((resolve) => { settle = resolve }) }
  class Body { async arrayBuffer (): Promise<string> { return await new Promise((_resolve, reject) => { fail = reject }) } }
  trackScope({ crypto: { subtle }, Response: Body }, liveness)
  const digest = subtle.digest()
  const read = new Body().arrayBuffer()
  expect(liveness.idle).toBe(false)
  settle('done')
  await expect(digest).resolves.toBe('done')
  expect(liveness.idle).toBe(false)
  fail(new Error('broken'))
  await expect(read).rejects.toThrow('broken')
  expect(liveness.idle).toBe(true)
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  expect(idle).toBe(1)
})
