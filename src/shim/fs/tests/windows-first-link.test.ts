// The first link a site makes, where Windows refuses to move the folder of the link store's token because somebody reads the token in it. In a file
// of its own: a realm that an earlier test of a file left behind may make that folder on the next test's disk.

import { readdirSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LINK_DIR } from '../store-keys.js'
import { start } from './support/held-disk.js'
import { unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  await unloadShim()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each([undefined, 'page'] as const)('the first link of a site, %s', (twin) => {
  it('is made where somebody reads the new token as its folder is moved into place', async () => {
    const on = await start(twin)
    await on.fs.promises.writeFile('a', 'text')
    on.refuse('rename', `${LINK_DIR}/t`, 2)
    await on.fs.promises.link('a', 'b')
    expect(on.refused()).toBe(2)
    expect(await on.fs.promises.readFile('b', 'utf8')).toBe('text')
    await vi.waitFor(() => { expect(readdirSync(on.at(`${LINK_DIR}/lock`))).toEqual(['free']) })
    expect(readdirSync(on.at(LINK_DIR)).filter((name) => name.startsWith('t'))).toEqual([])
  })
})
