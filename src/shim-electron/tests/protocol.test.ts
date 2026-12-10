// `protocol`: a scheme an app registers is kept and never served.

import { describe, expect, it } from 'vitest'
import { createProtocol } from '../protocol.js'

describe('protocol', () => {
  it('registerSchemesAsPrivileged does nothing, before ready and after', () => {
    const protocol = createProtocol()
    expect(protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }])).toBeUndefined()
  })

  it('handle keeps the handler and never calls it; isProtocolHandled and unhandle follow what is kept', () => {
    const protocol = createProtocol()
    expect(protocol.isProtocolHandled('app')).toBe(false)
    expect(protocol.handle('app', () => { throw new Error('never called') })).toBeUndefined()
    expect([protocol.isProtocolHandled('app'), protocol.isProtocolHandled('other')]).toEqual([true, false])
    protocol.unhandle('app')
    expect(protocol.isProtocolHandled('app')).toBe(false)
  })

  it('any other member throws by name when called', () => {
    const protocol = createProtocol() as unknown as Record<string, (...args: unknown[]) => unknown>
    try { protocol.registerFileProtocol!('app', () => {}) } catch (error) {
      expect(error).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'protocol.registerFileProtocol' })
      return
    }
    throw new Error('nothing was thrown')
  })
})
