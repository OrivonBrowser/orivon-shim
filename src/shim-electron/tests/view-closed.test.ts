import { describe, expect, it } from 'vitest'
import { dropGone } from '../realm-mark.js'
import { createViews, type ViewDeps } from '../web-contents-view.js'
import type { PageSeat } from '../window-load.js'
import type { WebContents } from '../web-contents.js'

describe('a view whose webContents was closed', () => {
  it('is no longer among the views, and its seat holds no page', async () => {
    let seat!: PageSeat
    const made = { id: 2 } as unknown as WebContents
    const views = createViews({
      tab: {}, listed: [], contents: (given: PageSeat) => { seat = given; return made }, windows: () => [], created: () => {}, task: () => {}, report: () => {}
    } as unknown as ViewDeps)
    void new views.WebContentsView()
    expect(views.contents()).toEqual([made])
    seat.close!()
    expect([views.contents(), seat.host(), seat.realm()]).toEqual([[], undefined, undefined])
    await expect(seat.whenHost()).rejects.toThrow('closed')
  })

  it('leaves no frame\'s window in a list of pages once it is gone', () => {
    const open = { realm: {} }
    const pages = [open, { realm: { closed: true } }]
    dropGone(pages, (page) => page.realm)
    expect(pages).toEqual([open])
  })
})
