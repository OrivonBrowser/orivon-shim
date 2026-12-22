// What a `run()` stream is piped into, and what a thread of it is given: the reporters through `compose`, and the
// `--import` preloads and `--test-*` flags of `execArgv`.

import { Readable } from '../../polyfills/stream.js'
import { expect, it } from 'vitest'
import { spec } from '../reporters/index.js'

it('takes the events through compose(spec), as Node does', async () => {
  const events = [{ type: 'test:pass', data: { name: 'this should pass', nesting: 0, testNumber: 1, details: { duration_ms: 1, type: 'test' } } }]
  const composed = (Readable.from(events) as unknown as { compose: (stage: unknown) => { toArray: () => Promise<unknown[]> } }).compose(spec)
  expect((await composed.toArray()).map(String).join('')).toContain('this should pass')
})
