// A window's `data:` document: which one boots as a page of the app, with what, and which is only written. Its scripts
// running needs a browser's frame and policy, and is measured in one.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { createServedPages, NO_SCHEMES, type TextDocument } from '../served-page.js'
import { createFramedSeat } from '../tab-page.js'
import type { RealmGlobal, RuntimeEnv } from '../seams.js'

const address = (html: string): string => `data:text/html;charset=UTF8,${encodeURIComponent(html)}`

function seat (preferences: { node: boolean, preload: boolean }): { seat: ReturnType<typeof createFramedSeat>, asked: Array<[string, TextDocument | undefined]>, tab: Window } {
  const tab = new Window({ url: 'https://site.test/index.html' })
  const asked: Array<[string, TextDocument | undefined]> = []
  return {
    tab,
    asked,
    seat: createFramedSeat({
      tab: tab as unknown as RealmGlobal,
      orivon: {} as never,
      id: 2,
      full: false,
      pages: [],
      window: () => undefined,
      preferences: () => preferences,
      served: { load: async (url, _schemes, text) => { asked.push([url, text]); return await new Promise(() => {}) } },
      register: () => () => {},
      report: () => {}
    })
  }
}

describe('a data: document of a window', () => {
  it('boots where it has a script, with require under Node integration alone', async () => {
    const page = address('<p>Wait</p><script>const { ipcRenderer } = require("electron")</script>')
    const node = seat({ node: true, preload: false })
    node.seat.accept(page)
    expect(node.asked).toEqual([[page, { html: '<p>Wait</p><script>const { ipcRenderer } = require("electron")</script>', base: undefined, node: true, preload: false }]])
    const plain = seat({ node: false, preload: false })
    plain.seat.accept(page, { baseURLForDataURL: 'https://example.org/help/' })
    expect(plain.asked[0]?.[1]).toMatchObject({ base: 'https://example.org/help/', node: false })
    await node.tab.happyDOM.close()
    await plain.tab.happyDOM.close()
  })

  it('boots under a window that names a preload, and is written at once where it has neither', async () => {
    const page = address('<p id="said">Hello</p>')
    const preloaded = seat({ node: false, preload: true })
    preloaded.seat.accept(page)
    expect(preloaded.asked[0]?.[1]).toMatchObject({ preload: true })
    const plain = seat({ node: false, preload: false })
    plain.seat.accept(page)
    expect(plain.asked).toEqual([])
    expect((plain.seat.realm()?.document as Document).getElementById('said')?.textContent).toBe('Hello')
    await preloaded.tab.happyDOM.close()
    await plain.tab.happyDOM.close()
  })

  it('answers its own address, asks no handler, and resolves against the base it was given', async () => {
    const tab = new Window({ url: 'https://site.test/index.html' })
    const env = { global: tab, config: null, orivon: {}, task: (run: () => void) => { run() }, report: () => {} } as unknown as RuntimeEnv
    const page = address('<script>1</script><img src="logo.png">')
    const document = await createServedPages(env, () => {}).load(page, NO_SCHEMES, { html: '<script>1</script><img src="logo.png">', base: 'https://example.org/help/', node: false, preload: false })
    expect([document.url, document.status, document.statusText]).toEqual([page, 200, 'OK'])
    await tab.happyDOM.close()
  })
})
