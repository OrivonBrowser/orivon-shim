// `ImageView`: a view that draws a `nativeImage` as `views::ImageView` does, at its own size in the middle of the view.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { createNativeImage } from '../native-image.js'
import { createPlatformExports } from '../platform-exports.js'
import { createViews } from '../web-contents-view.js'
import type { BrowserWindowLike, RealmGlobal } from '../seams.js'

function make () {
  const tab = new DomWindow({ url: 'http://site.test/' }) as unknown as RealmGlobal
  const window = {} as BrowserWindowLike
  const views = createViews({
    tab, listed: [], windows: () => [window], first: () => window, task: (run: () => void) => { run() }, report: () => {},
    area: () => ({ x: 0, y: 0, width: 400, height: 300, z: 1, shown: true, opacity: 1, inert: false }),
    sizeOf: () => ({ width: 400, height: 300 })
  } as unknown as Parameters<typeof createViews>[0])
  const { ImageView } = createPlatformExports(tab as never, views.View) as { ImageView: new () => InstanceType<typeof views.View> & { setImage: (image: unknown) => void } }
  const document = tab.document as unknown as Document
  const painted = (): HTMLElement[] => Array.from(document.documentElement.querySelectorAll('div'))
  return { views, window, ImageView, painted }
}

const image = createNativeImage({ readFile: () => undefined }).createFromBitmap(new Uint8Array(2 * 3 * 4).fill(255), { width: 2, height: 3 })

describe('ImageView', () => {
  it('draws the image at its own size in the middle, and follows setBounds', () => {
    const { views, window, ImageView, painted } = make()
    const view = new ImageView()
    views.contentViewOf(window).addChildView(view)
    view.setBounds({ x: 10, y: 20, width: 100, height: 50 })
    view.setImage(image)
    const [element] = painted()
    const style = (name: string): string => element!.style.getPropertyValue(name)
    expect([style('left'), style('width'), style('background-size'), style('background-position'), style('background-repeat')]).toEqual(['10px', '100px', '2px 3px', 'center center', 'no-repeat'])
    expect(style('background-image')).toContain('data:image/png;base64,')
    view.setBounds({ x: 30, y: 20, width: 60, height: 50 })
    expect([style('left'), style('width')]).toEqual(['30px', '60px'])
  })

  it('draws nothing of an empty image and refuses what is no image', () => {
    const { views, window, ImageView, painted } = make()
    const view = new ImageView()
    views.contentViewOf(window).addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 10, height: 10 })
    view.setImage(createNativeImage({ readFile: () => undefined }).createEmpty())
    expect(painted()).toEqual([])
    expect(() => { view.setImage('x') }).toThrow(TypeError)
  })
})
