// A destroyed window and its `webContents`, as Electron leaves them.

import { describe, expect, it } from 'vitest'
import { refuseDestroyed } from '../destroyed.js'
import { EventEmitter } from '../emitter.js'

class Contents extends EventEmitter {
  readonly id = 1
  send (): string { return 'sent' }
  isDestroyed (): boolean { return true }
  override on (event: string, listener: (...args: unknown[]) => void): this { super.on(event, listener); return this }
}

describe('a destroyed object', () => {
  it('refuses its methods and stays an emitter whose values are read', () => {
    const contents = new Contents()
    refuseDestroyed(contents)
    expect(() => contents.send()).toThrow(new TypeError('Object has been destroyed'))
    let heard = 0
    contents.on('x', () => { heard++ })
    contents.emit('x')
    expect([contents.isDestroyed(), contents.id, heard]).toEqual([true, 1, 1])
  })
})
