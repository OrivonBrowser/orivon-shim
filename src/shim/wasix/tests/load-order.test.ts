// Two files of the kernel that say when what was read is old, each as the first of the kernel that a bundle comes to. Where
// their imports go round, the constant of the one is not there yet when the other is evaluated, and the bundle does not load.

import { expect, it, vi } from 'vitest'

it.each(['fresh', 'seen'])('%s loads as the first file of the kernel', async (first) => {
  vi.resetModules()
  await (first === 'fresh' ? import('../kernel/vfs/fresh.js') : import('../kernel/vfs/seen.js'))
  const { MAX_AGE_MS } = await import('../kernel/vfs/fresh.js')
  const { LINK_LIFE_MS } = await import('../kernel/vfs/seen.js')
  expect(MAX_AGE_MS).toBe(20)
  expect(LINK_LIFE_MS).toBe(MAX_AGE_MS)
})
