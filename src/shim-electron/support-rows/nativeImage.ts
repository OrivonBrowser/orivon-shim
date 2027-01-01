// The support rows of `nativeImage`.

import { ELSEWHERE, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Images in memory: PNG and JPEG, at each scale factor'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('nativeImage', 'both')('works', 'createMenuSymbol', 'Answers an empty image, as Electron on Linux does.', ''),
  ...of('nativeImage', 'both')('works', 'createEmpty', 'As in Electron.', 'as in Electron'),
  ...of('nativeImage', 'both')('different', 'createFromBitmap createFromBuffer createFromDataURL', 'PNG and JPEG are read and written in JavaScript: the bytes `toPNG` and `toJPEG` write are not Electron\'s, and `resize` is close to ' +
    'Electron\'s but not the same to the pixel. An interlaced PNG with fewer than 8 bits a channel reads as an empty image.', 'encodes and resizes in JavaScript', { level: 'partial', limit: 'An interlaced PNG with fewer than 8 bits per channel reads as an empty image.', fix: 'can' }),
  ...of('nativeImage', 'both')('different', 'createFromPath', 'Reads the app\'s own files through `fs`, the `@2x` and other scales beside them. PNG and JPEG are read in JavaScript, as `createFromBuffer` ' +
    'does.', 'encodes and resizes in JavaScript', { permission: 'fs', level: 'partial', limit: 'An interlaced PNG with fewer than 8 bits per channel reads as an empty image.', fix: 'can' }),
  ...of('nativeImage', 'both')('works', 'createFromNamedImage', 'Answers an empty image, as Electron on Linux does.', 'empty, as on Linux'),
  ...of('nativeImage', 'both')('inert', 'createThumbnailFromPath', 'Is `undefined`, as in Electron on Linux.', 'undefined, as on Linux',
    { ...ELSEWHERE })
]
