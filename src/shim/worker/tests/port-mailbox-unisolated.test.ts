import { afterEach, describe, expect, it, vi } from 'vitest'

describe('the port mailbox in a page with no SharedArrayBuffer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('loads, as the runtime of every built app carries it', async () => {
    vi.resetModules()
    vi.stubGlobal('SharedArrayBuffer', undefined)
    await expect(import('../port-mailbox.js')).resolves.toHaveProperty('Mailbox')
  })
})
