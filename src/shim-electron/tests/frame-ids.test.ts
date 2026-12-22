// One frame has one id, read from `webFrame` in the frame and from `webFrameMain` in main.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import type { IpcMainLike, RealmGlobal } from '../seams.js'
import { createWebFrame } from '../web-frame.js'
import { createMainFrame, createWebFrameMain, type FrameOwner } from '../web-frame-main.js'

let next = 40

async function make () {
  const view = new DomWindow({ url: 'https://app.example/index.html' }) as unknown as RealmGlobal
  const document = view.document as unknown as Document
  document.body.innerHTML = '<iframe></iframe>'
  const id = ++next
  const owner: FrameOwner = {
    id, page: () => view, url: () => 'https://app.example/index.html', destroyed: () => false, send: () => {}, postMessage: () => {},
    ipc: () => ({}) as IpcMainLike, execute: async () => undefined, reload: () => {}, videoFrame: () => {}
  }
  const main = createMainFrame(owner)
  const element = document.querySelector('iframe') as HTMLIFrameElement
  const child = element.contentWindow as unknown as RealmGlobal
  // happy-dom leaves `frameElement` out, which a browser sets.
  Object.defineProperty(child, 'frameElement', { value: element, configurable: true })
  return { view, child, main, id }
}

describe('frame ids', () => {
  it('are the same from the frame and from main, and find the frame both ways', async () => {
    const { view, child, main, id } = await make()
    const [inner] = main.frames
    const top = createWebFrame(view)
    const sub = createWebFrame(child)
    expect([top.routingId, top.frameToken]).toEqual([main.routingId, main.frameToken])
    expect([sub.routingId, sub.frameToken]).toEqual([inner!.routingId, inner!.frameToken])
    expect(top.routingId).toBe(id)
    expect([top.findFrameByRoutingId(inner!.routingId) === sub, top.findFrameByToken(inner!.frameToken) === sub]).toEqual([true, true])
    expect([sub.findFrameByRoutingId(main.routingId) === top, top.findFrameByRoutingId(main.routingId) === top]).toEqual([true, true])
    const module = createWebFrameMain(() => [main]) as { fromId: (p: number, r: number) => unknown, fromFrameToken: (p: number, t: string) => unknown }
    expect([module.fromId(id, sub.routingId) === inner, module.fromFrameToken(id, sub.frameToken) === inner]).toEqual([true, true])
  })
})
