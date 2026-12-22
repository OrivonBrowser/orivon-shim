// The asynchronous `clipboard` and `ClipboardItem` against what a running Electron answered: the recorded case itself
// is run over this package's.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json'
import { ClipboardItem } from '../clipboard-item.js'
import { createClipboard, type ClipboardDeps } from '../clipboard.js'
import { createNativeImage } from '../native-image.js'

const require = createRequire(import.meta.url)

describe('clipboard beside Electron', () => {
  it('answers the recorded case as Electron does', async () => {
    const nativeImage = createNativeImage({ readFile: () => undefined })
    const document = Object.assign(new EventTarget(), { execCommand: () => false })
    const clipboard = createClipboard({ document, navigator: {} as ClipboardDeps['navigator'], images: nativeImage, electron: 44, warn: () => {} })
    const answers = await require('./facts/clipboard-items.cjs')({ clipboard, ClipboardItem, nativeImage })
    expect(answers).toEqual(facts.facts['clipboard-items'])
  })
})
