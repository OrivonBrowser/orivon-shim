// `BrowserView`, Electron's older way to put a page in a window, over `WebContentsView` as Electron has built it since
// version 30: the view holds one, and a window's `addBrowserView` adds that one to its `contentView`. The order, the
// errors and how `setAutoResize` moves a view with its window are what the facts cases `exports-names.cjs` and
// `exports-classes.cjs` record.

interface Rectangle { x: number, y: number, width: number, height: number }

interface ViewShape {
  setBounds (bounds: Rectangle): void
  getBounds (): Rectangle
  setBackgroundColor (color: string): void
}

interface WindowShape {
  readonly id: number
  readonly contentView: { addChildView (view: ViewShape): void, removeChildView (view: ViewShape): void }
  getContentSize (): number[]
}

export interface BrowserViewDeps {
  /** The `WebContentsView` of the window model. */
  readonly WebContentsView: new (options?: object) => ViewShape & { readonly webContents: unknown }
  /** The window class, whose prototype gets the calls that hold a view. */
  readonly BrowserWindow: { readonly prototype: object }
  /** The tab's realm, whose `resize` is the first window's. */
  readonly realm: { addEventListener?: ((type: string, listener: () => void) => void) | undefined }
}

interface Resize { width?: unknown, height?: unknown, horizontal?: unknown, vertical?: unknown }

interface Held {
  owner: WindowShape | undefined
  resize: Resize | undefined
  /** The bounds and the window's content size as `setAutoResize` or `setBounds` last saw them. */
  base: { bounds: Rectangle, size: [number, number] } | undefined
}

const HELD = Symbol('orivon.electron.browserView')

export function createBrowserViews (deps: BrowserViewDeps) {
  const attached = new Map<WindowShape, BrowserView[]>()
  const all = new Set<BrowserView>()
  let listening = false

  const sizeOf = (window: WindowShape): [number, number] => {
    const [width = 0, height = 0] = window.getContentSize()
    return [width, height]
  }

  const rebase = (view: BrowserView): void => {
    const held = view[HELD]
    if (held.owner !== undefined) held.base = { bounds: view.webContentsView.getBounds(), size: sizeOf(held.owner) }
  }

  const follow = (): void => {
    for (const view of all) {
      const { owner, resize, base } = view[HELD]
      if (owner === undefined || resize === undefined || base === undefined) continue
      const [width, height] = sizeOf(owner)
      const [baseWidth, baseHeight] = base.size
      const bounds = { ...base.bounds }
      if (resize.horizontal === true && baseWidth > 0) {
        bounds.x = Math.round(base.bounds.x * width / baseWidth)
        bounds.width = Math.round(base.bounds.width * width / baseWidth)
      } else if (resize.width === true) {
        bounds.width = base.bounds.width + width - baseWidth
      }
      if (resize.vertical === true && baseHeight > 0) {
        bounds.y = Math.round(base.bounds.y * height / baseHeight)
        bounds.height = Math.round(base.bounds.height * height / baseHeight)
      } else if (resize.height === true) {
        bounds.height = base.bounds.height + height - baseHeight
      }
      view.webContentsView.setBounds(bounds)
    }
  }

  class BrowserView {
    readonly webContentsView: ViewShape & { readonly webContents: unknown }
    readonly [HELD]: Held = { owner: undefined, resize: undefined, base: undefined }

    constructor (options: object = {}) {
      this.webContentsView = new deps.WebContentsView(options)
      all.add(this)
      ;(this.webContentsView.webContents as { once?: (event: string, run: () => void) => void }).once?.('destroyed', () => { all.delete(this) })
    }

    get webContents (): unknown { return this.webContentsView.webContents }
    get ownerWindow (): unknown { return this[HELD].owner ?? null }

    setBounds (bounds: Rectangle): void {
      this.webContentsView.setBounds(bounds)
      rebase(this)
    }

    getBounds (): Rectangle { return this.webContentsView.getBounds() }
    setBackgroundColor (color: string): void { this.webContentsView.setBackgroundColor(color) }

    setAutoResize (options: Resize): void {
      this[HELD].resize = { ...options }
      rebase(this)
      if (!listening) {
        listening = true
        deps.realm.addEventListener?.('resize', follow)
      }
    }
  }

  const listOf = (window: WindowShape): BrowserView[] => {
    let list = attached.get(window)
    if (list === undefined) attached.set(window, list = [])
    return list
  }

  const check = (view: unknown): BrowserView => {
    if (view instanceof BrowserView) return view
    throw new TypeError(`Error processing argument at index 0, conversion failure from ${String(view)}`)
  }

  const remove = (window: WindowShape, view: BrowserView): void => {
    const list = listOf(window)
    const at = list.indexOf(view)
    if (at === -1) return
    list.splice(at, 1)
    window.contentView.removeChildView(view.webContentsView)
    view[HELD].owner = undefined
  }

  const add = (window: WindowShape, view: BrowserView): void => {
    const owner = view[HELD].owner
    if (owner !== undefined && owner !== window) remove(owner, view)
    const list = listOf(window)
    if (!list.includes(view)) list.push(view)
    view[HELD].owner = window
    window.contentView.addChildView(view.webContentsView)
    rebase(view)
  }

  Object.assign(deps.BrowserWindow.prototype, {
    addBrowserView (this: WindowShape, view: unknown) { add(this, check(view)) },
    removeBrowserView (this: WindowShape, view: unknown) { remove(this, check(view)) },
    setBrowserView (this: WindowShape, view: unknown) {
      const next = view === null || view === undefined ? undefined : check(view)
      for (const held of [...listOf(this)]) remove(this, held)
      if (next !== undefined) add(this, next)
    },
    getBrowserView (this: WindowShape) {
      const list = listOf(this)
      if (list.length > 1) throw new Error('This BrowserWindow has multiple BrowserViews - use getBrowserViews() instead')
      return list[0] ?? null
    },
    getBrowserViews (this: WindowShape) { return [...listOf(this)] },
    setTopBrowserView (this: WindowShape, view: unknown) {
      const top = check(view)
      const list = listOf(this)
      const at = list.indexOf(top)
      if (at === -1) throw new Error('Given BrowserView is not attached to the window')
      list.splice(at, 1)
      list.push(top)
      this.contentView.addChildView(top.webContentsView)
    }
  })
  Object.assign(deps.BrowserWindow, {
    fromBrowserView: (view: unknown): unknown => (view as BrowserView | null)?.[HELD]?.owner ?? null
  })

  return { BrowserView }
}
