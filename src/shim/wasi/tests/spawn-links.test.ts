// The Worker of a spawned program has no `orivon` of its own, only the calls the page carries for it: the site's links
// are read through those.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostHarness } from './support/host-harness.js'

let h: HostHarness | undefined

afterEach(async () => {
  await h?.cleanup()
  h = undefined
  vi.resetModules()
})

describe('a host that is handed the fs and no orivon', () => {
  it('makes and follows links once the fs is named to the link store', async () => {
    const { createHostHarness } = await import('./support/host-harness.js')
    const { useLinkFs } = await import('../../fs/link-store.js')
    h = await createHostHarness()
    useLinkFs(h.disk.orivon.fs)
    await h.disk.orivon.fs.writeFile('target', new TextEncoder().encode('hello'))
    const target = h.put(128, 'target')
    expect(await h.call('path_symlink', 128, target, 3, 0, h.put(0, 'link'))).toBe(0)
    expect(await h.call('path_readlink', 3, 0, h.put(0, 'link'), 512, 64, 256)).toBe(0)
    expect(h.text(512, h.u32(256))).toBe('target')
  })
})
