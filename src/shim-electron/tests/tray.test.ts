// `Tray`: constructing one shows no icon, and its events never fire.

import { describe, expect, it } from 'vitest'
import { Tray } from '../tray.js'

describe('Tray', () => {
  it('is constructed from any image and keeps a listener that is never called', () => {
    const tray = new Tray('/orivon/app/icon.png')
    const other = new Tray({ isEmpty: () => true }, 'a-guid')
    expect(tray.on('click', () => { throw new Error('never') })).toBe(tray)
    expect([tray.listenerCount('click'), other.listenerCount('click')]).toEqual([1, 0])
  })
})
