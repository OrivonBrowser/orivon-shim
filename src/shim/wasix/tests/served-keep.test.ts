// The program a kernel was started with is not asked of the site again, which may hold its gzip copy alone.

import { expect, it } from 'vitest'
import { Served } from '../kernel/programs/served.js'

it('answers the path it was given without a request', async () => {
  const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])
  const asked: string[] = []
  const served = new Served(async (path) => { asked.push(path); return undefined })
  served.keep('/plugins/app.wasm', bytes)
  expect(await served.find('/plugins/app.wasm')).toEqual({ path: '/plugins/app.wasm', bytes })
  expect(asked).toEqual([])
})

it('answers it still after any number of names that are not there', async () => {
  const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])
  const served = new Served(async () => undefined)
  served.keep('/usr/bin/tool', bytes)
  for (let at = 0; at < 600; at++) await served.find(`/usr/bin/other${String(at)}`)
  expect(await served.find('/usr/bin/tool')).toEqual({ path: '/usr/bin/tool', bytes })
})
