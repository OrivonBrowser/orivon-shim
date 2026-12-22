import { Window } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import { createOpenPath, type OpenPathDeps } from '../open-path.js'

function page () {
  const window = new Window({ url: 'http://site.test/' })
  let shadow: ShadowRoot | undefined
  const attach = window.Element.prototype.attachShadow
  window.Element.prototype.attachShadow = function (this: never, init) {
    const root = attach.call(this, init)
    shadow = root as unknown as ShadowRoot
    return root
  }
  const paths = createOpenPath({
    open: vi.fn(),
    fs: () => ({
      stat: async (path) => { if (path !== '/orivon/app/kept.txt') throw new Error('ENOENT'); return { isFile: () => true } },
      readFile: async () => new Uint8Array([1, 2, 3])
    }),
    realm: window as unknown as OpenPathDeps['realm'],
    theme: () => ({ shouldUseDarkColors: false, on: () => {}, removeListener: () => {} })
  })
  return { paths, shadow: () => shadow }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

describe('shell.showItemInFolder', () => {
  it('says the file is kept inside the app and offers a copy', async () => {
    const { paths, shadow } = page()
    paths.showItemInFolder('/orivon/app/kept.txt')
    await settle()
    expect(shadow()?.textContent).toContain('kept.txt is kept inside this app')
    expect([...shadow()!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Save a copy', 'Close'])
  })

  it('shows nothing for a path that is not there', async () => {
    const { paths, shadow } = page()
    paths.showItemInFolder('/orivon/app/none')
    await settle()
    expect(shadow()).toBeUndefined()
  })
})
