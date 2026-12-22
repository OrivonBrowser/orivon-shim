// `protocol.registerSource`: a scheme served from directories, by route, with no handler of the app's.

import { describe, expect, it } from 'vitest'
import { createProtocol, schemeTable } from '../protocol.js'

const FILES: Record<string, string> = { '/app/web/index.html': '<p>home</p>', '/app/web/a.js': 'a', '/app/assets/b.css': 'b', '/app/secret': 's' }

function protocol (): ReturnType<typeof createProtocol> {
  return createProtocol({
    page: async () => new Response(), http: async () => new Response(), bytes: (data) => data, origin: () => undefined, isReady: () => true,
    fs: () => ({ readFile: async (path: string) => { const text = FILES[path]; if (text === undefined) throw new Error('ENOENT'); return new TextEncoder().encode(text) } })
  })
}

const source = {
  routes: [
    { source: { type: 'directory', root: '/app/web' } },
    { match: { path: '/static/' }, source: { type: 'directory', root: '/app/assets', headers: { 'x-kept': '1' } } }
  ]
}

describe('protocol.registerSource', () => {
  it('serves the file of the longest matching route, with its type', async () => {
    const module = protocol()
    module.registerSource('app', source)
    const serve = schemeTable(module)!.serve
    const home = await serve(new Request('app://host/'))
    expect([await home.text(), home.headers.get('content-type')]).toEqual(['<p>home</p>', 'text/html'])
    const style = await serve(new Request('app://host/static/b.css'))
    expect([await style.text(), style.headers.get('x-kept')]).toEqual(['b', '1'])
    expect(module.getSource('app')).toBe(source)
    expect(module.isProtocolHandled('app')).toBe(true)
  })

  it('fails as a missing file what leaves the root, is not there or is not read', async () => {
    const module = protocol()
    module.registerSource('app', source)
    const serve = schemeTable(module)!.serve
    for (const address of ['app://host/static/..%2Fsecret', 'app://host/static/%2E%2E/%2E%2E/secret', 'app://host/none']) {
      await expect(serve(new Request(address)), address).rejects.toThrow('ERR_FILE_NOT_FOUND')
    }
    await expect(serve(new Request('app://host/a.js', { method: 'POST' }))).rejects.toThrow('ERR_FILE_NOT_FOUND')
  })

  it('a scheme has one handler or source, and unhandle removes either', () => {
    const module = protocol()
    module.registerSource('app', source)
    expect(() => module.handle('app', () => new Response())).toThrow('Failed to register')
    expect(() => module.registerSource('other', { routes: [{ source: { type: 'directory', root: 'relative' } }] })).toThrow(TypeError)
    module.unhandle('app')
    expect(module.getSource('app')).toBeNull()
  })
})
