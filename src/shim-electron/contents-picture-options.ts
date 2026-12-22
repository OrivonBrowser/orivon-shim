// What of a window's options its page's picture depends on, kept beside its `webContents`: `transparent`, and the
// `offscreen` of its `webPreferences`.

export interface PictureOptions {
  readonly transparent: boolean
  /** Set for an offscreen page; `scale` where its options give the pixels a point has. */
  readonly offscreen: { readonly scale: number | undefined } | undefined
}

const KEPT = Symbol.for('orivon.electron.pictureOptions')
const ORDINARY: PictureOptions = { transparent: false, offscreen: undefined }

export function keepPictureOptions (contents: object, preferences: { readonly offscreen?: unknown } | null | undefined, transparent = false): void {
  const { offscreen } = preferences ?? {}
  const given = typeof offscreen === 'object' && offscreen !== null ? offscreen as { deviceScaleFactor?: unknown } : undefined
  const scale = given?.deviceScaleFactor
  // orivon:locked-global -- `contents` is a `webContents` of the shim, never a page global
  Object.defineProperty(contents, KEPT, {
    configurable: true,
    value: { transparent, offscreen: offscreen === true || given !== undefined ? { scale: typeof scale === 'number' && scale > 0 ? scale : undefined } : undefined } satisfies PictureOptions
  })
}

export const pictureOptionsOf = (contents: object): PictureOptions => (contents as { [KEPT]?: PictureOptions })[KEPT] ?? ORDINARY
