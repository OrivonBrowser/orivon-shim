import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import http2, * as http2Namespace from '../http2.js'

const real = createRequire(import.meta.url)('node:http2') as { constants: Record<string, string | number> }

describe('http2', () => {
  it('carries Node\'s constants, the names http2-wrapper and undici destructure as they load', () => {
    expect(http2.constants).toEqual(real.constants)
    expect(http2Namespace.constants.HTTP2_HEADER_STATUS).toBe(':status')
    expect(http2.constants.HTTP2_METHOD_CONNECT).toBe('CONNECT')
    expect(http2.constants.NGHTTP2_NO_ERROR).toBe(0)
  })

  it('spreads like the real module: http2-wrapper does `...http2`', () => {
    const spread = { ...http2 }
    expect(spread.constants).toBe(http2.constants)
    expect(typeof spread.sensitiveHeaders).toBe('symbol')
  })

  it('has every function of Node\'s module, under Node\'s names, and fails a bad call as Node does', () => {
    const module = http2 as unknown as Record<string, { name: string } & ((...args: unknown[]) => unknown)>
    const node = real as unknown as typeof module
    for (const name of ['connect', 'createServer', 'createSecureServer', 'performServerHandshake', 'Http2ServerRequest', 'Http2ServerResponse']) {
      expect(typeof module[name], name).toBe('function')
      expect(module[name]!.name, name).toBe(node[name]!.name)
    }
    expect((http2Namespace as unknown as typeof module).connect).toBe(module.connect)
    const codeOf = (run: () => unknown): unknown => { try { run(); return 'no throw' } catch (error) { return (error as { code?: unknown }).code } }
    for (const call of [(m: typeof module) => m.connect!('ftp://example.org'), (m: typeof module) => m.createServer!(1), (m: typeof module) => m.connect!('http://example.org', 1)]) {
      expect(codeOf(() => call(module))).toBe(codeOf(() => call(node)))
    }
  })

  it('answers the three functions that only read and write SETTINGS frames, which http2-settings.test.ts holds to Node', () => {
    expect(http2.getDefaultSettings().enablePush).toBe(true)
    expect(http2.getPackedSettings({ enablePush: false })!.length).toBe(6)
    expect(http2.getUnpackedSettings(Buffer.from([0, 2, 0, 0, 0, 0]))).toEqual({ enablePush: false })
    expect(http2Namespace.getPackedSettings).toBe(http2.getPackedSettings)
  })
})
