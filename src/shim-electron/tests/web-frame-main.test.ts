// `mainFrame` and `webFrameMain`: one object per frame of the app's pages.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import type { IpcMainLike, RealmGlobal } from '../seams.js'
import { createMainFrame, createWebFrameMain, type FrameOwner } from '../web-frame-main.js'

function make () {
  const view = new DomWindow({ url: 'https://app.example/index.html', settings: { enableIframePageLoading: true } }) as unknown as RealmGlobal
  const owner: FrameOwner = {
    id: 1,
    page: () => view,
    url: () => 'file:///orivon/app/index.html',
    destroyed: () => false,
    send: vi.fn(),
    postMessage: vi.fn(),
    ipc: () => ({}) as IpcMainLike,
    execute: vi.fn(async () => 'ran'),
    reload: vi.fn(),
    videoFrame: vi.fn(),
    print: vi.fn(async (_options: unknown, frame?: () => RealmGlobal | undefined) => frame === undefined ? 'page' : frame())
  }
  const main = createMainFrame(owner)
  return { view, document: view.document as unknown as Document, owner, main }
}

describe('the main frame', () => {
  it('answers as the webContents does', async () => {
    const { main, owner } = make()
    expect([main.url, main.origin, main.parent, main.top === main, main.routingId, main.processId, main.detached]).toEqual(['file:///orivon/app/index.html', 'file://', null, true, 1, 1, false])
    main.send('a', 1)
    expect(owner.send).toHaveBeenCalledWith('a', 1)
    await expect(main.executeJavaScript('1')).resolves.toBe('ran')
    expect(main.reload()).toBe(true)
  })

  it('prints its own page, and a frame of it that frame\'s', async () => {
    const { document, main } = make()
    document.body.innerHTML = '<iframe></iframe><iframe data-orivon-electron-print></iframe>'
    expect(main.frames).toHaveLength(1)
    expect([await main.printToPDF({}), await main.frames[0]?.printToPDF({})]).toEqual(['page', document.querySelector('iframe')?.contentWindow])
  })

  it('has one frame object for each iframe of the page, and none for the shim\'s own', () => {
    const { document, main } = make()
    document.body.innerHTML = '<iframe name="inner"></iframe><iframe data-orivon-electron-window="2"></iframe>'
    const [frame, ...rest] = main.frames
    expect([rest.length, frame === main.frames[0], frame?.name, frame?.parent === main, frame?.top === main]).toEqual([0, true, 'inner', true, true])
    expect(main.framesInSubtree).toEqual([main, frame])
    const found = createWebFrameMain(() => [main]) as { fromId: (p: number, r: number) => unknown, fromFrameToken: (p: number, t: string) => unknown }
    expect([found.fromId(1, frame?.routingId ?? 0) === frame, found.fromId(1, 1) === main, found.fromId(9, 1), found.fromFrameToken(1, 'none')]).toEqual([true, true, undefined, null])
    document.querySelector('iframe')?.remove()
    expect([frame?.detached, main.frames]).toEqual([true, []])
  })
})
