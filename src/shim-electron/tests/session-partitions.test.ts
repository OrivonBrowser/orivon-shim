// Each partition is a session of its own, as in Electron: its own cookie store, `webRequest` hooks, user agent and
// storage clearing, and a window opened with `webPreferences.partition` or `session` is in that session. FreeTube keeps
// a second session for its PO token (`fromPartition('potoken')`), whose hooks must not replace main's. Every request
// leaves the shim's `http` for a server on this computer; the page's own `fetch` is a stand-in that refuses another
// origin as the browser's CORS check would.

import { afterEach, describe, expect, it } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const SITE = 'http://site.test'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

async function server (answer: Parameters<typeof serve>[0] = (request, response) => { response.end(`answer of ${String(request.url)}`) }): Promise<Served> {
  const made = await serve(answer)
  servers.push(made)
  return made
}

interface Page {
  readonly electron: ElectronModule
  readonly realm: RealmGlobal & { fetch: (input: unknown, init?: unknown) => Promise<Response> }
  /** The app's private files: path to text. */
  readonly files: Map<string, string>
}

/** A built app's page at `SITE`, whose runtime carries the shim's `http` with `granted` allowed, and a memory `fs` holding `files`. */
function page (granted: readonly Served[] = [], files = new Map<string, string>()): Page {
  const own = async (input: unknown): Promise<Response> => {
    const address = new URL(input instanceof Request ? input.url : String(input), `${SITE}/`)
    if (address.origin !== SITE) throw new TypeError('Failed to fetch')
    return new Response('from the site')
  }
  const { electron, global } = realPage({ fetch: own, location: new URL(`${SITE}/index.html`) as unknown as Location })
  const { layer } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const fs = {
    promises: {
      readFile: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        return text
      },
      writeFile: async (path: string, text: string) => { files.set(path, text) },
      // A store is written beside its file and renamed over it.
      rename: async (from: string, to: string) => { files.set(to, files.get(from) as string); files.delete(from) },
      mkdir: async () => undefined
    }
  }
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https, buffer: { Buffer }, fs }
  // The runtime script writes its slot after the parts are composed, as it does here.
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return { electron, realm: global as Page['realm'], files }
}

const HOUR = (): number => Date.now() / 1000 + 3600

describe('session.fromPartition', () => {
  it('answers a session of the partition\'s own, the same one for the same name; \'\' and \'persist:\' answer defaultSession', () => {
    const { session } = page().electron
    const potoken = session.fromPartition('potoken', { cache: false })
    expect(potoken).not.toBe(session.defaultSession)
    expect(session.fromPartition('potoken')).toBe(potoken)
    const kept = session.fromPartition('persist:potoken')
    expect([kept === potoken, kept === session.defaultSession, session.fromPartition('persist:potoken') === kept]).toEqual([false, false, true])
    expect([session.fromPartition(''), session.fromPartition('persist:')]).toEqual([session.defaultSession, session.defaultSession])
    expect([session.defaultSession.isPersistent(), kept.isPersistent(), potoken.isPersistent()]).toEqual([true, true, false])
  })

  it('a partition has its own cookies and user agent, and its own hooks: a hook on one never replaces the other\'s', async () => {
    const other = await server((request, response) => {
      response.writeHead(200, { 'set-cookie': `from${String(request.url).replace('/', '-')}=1; Path=/` })
      response.end('')
    })
    const { electron, realm } = page([other])
    void new electron.BrowserWindow({ webPreferences: { webSecurity: false } })
    const main = electron.session.defaultSession
    const potoken = electron.session.fromPartition('potoken', { cache: false })
    await main.cookies.set({ url: other.origin, name: 'main', value: '1' })
    await potoken.cookies.set({ url: other.origin, name: 'po', value: '1' })
    const mark = (name: string) => ({ requestHeaders }: { requestHeaders: Record<string, string> }, callback: (response: unknown) => void) => {
      callback({ requestHeaders: { ...requestHeaders, 'X-Hook': name } })
    }
    main.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, mark('main'))
    potoken.setUserAgent('PoToken/1.0')
    potoken.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, mark('potoken'))

    await realm.fetch(`${other.origin}/page`)
    await potoken.fetch(`${other.origin}/potoken`)
    expect(other.seen.map(({ url, headers }) => [url, headers.cookie, headers['x-hook'], headers['user-agent'] === 'PoToken/1.0'])).toEqual([
      ['/page', 'main=1', 'main', false],
      ['/potoken', 'po=1', 'potoken', true]
    ])
    expect([main.getUserAgent(), potoken.getUserAgent()]).toEqual(['', 'PoToken/1.0'])
    await expect(main.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'main' }, { name: 'from-page' }])
    await expect(potoken.cookies.get({ url: other.origin })).resolves.toMatchObject([{ name: 'po' }, { name: 'from-potoken' }])
  })

  it('clearStorageData of a partition empties its own store and leaves the default session\'s', async () => {
    const { session } = page().electron
    const potoken = session.fromPartition('potoken')
    await session.defaultSession.cookies.set({ url: 'https://example.com', name: 'main', value: '1' })
    await potoken.cookies.set({ url: 'https://example.com', name: 'po', value: '1' })
    await potoken.clearStorageData({ storages: ['cookies'] })
    await expect(potoken.cookies.get()).resolves.toEqual([])
    await expect(session.defaultSession.cookies.get()).resolves.toMatchObject([{ name: 'main' }])
  })

  it('a persist: partition keeps its expiring cookies in a folder of its own, back after a restart; one without persist: keeps none', async () => {
    const files = new Map<string, string>()
    const first = page([], files).electron.session
    for (const name of ['persist:potoken', 'potoken', 'persist:My Store/2']) {
      const each = first.fromPartition(name)
      await each.cookies.set({ url: 'https://example.com', name: `in ${name}`, value: '1', expirationDate: HOUR() })
      await each.cookies.flushStore()
    }
    expect([...files.keys()].sort()).toEqual([
      '/orivon/app/Partitions/my%20store%2F2/Network/Cookies.json',
      '/orivon/app/Partitions/potoken/Network/Cookies.json'
    ])

    const again = page([], files).electron.session
    await expect(again.fromPartition('persist:potoken').cookies.get()).resolves.toMatchObject([{ name: 'in persist:potoken' }])
    await expect(again.fromPartition('persist:My Store/2').cookies.get()).resolves.toMatchObject([{ name: 'in persist:My Store/2' }])
    await expect(again.fromPartition('potoken').cookies.get()).resolves.toEqual([])
    await expect(again.defaultSession.cookies.get()).resolves.toEqual([])
  })

  it('what the rows say of a session holds on a partition\'s: a permission handler is taken, a proxy is its own, a name Electron does not have is undefined', async () => {
    const potoken = page().electron.session.fromPartition('potoken') as Record<string, any>
    expect([potoken.setPermissionCheckHandler(() => false), potoken.setPermissionRequestHandler(() => {})]).toEqual([undefined, undefined])
    await potoken.setProxy({ proxyRules: 'http://127.0.0.1:1' })
    await expect(potoken.resolveProxy('http://far.invalid/')).resolves.toBe('PROXY 127.0.0.1:1')
    await expect(potoken.getCacheSize()).resolves.toBe(0)
    expect(potoken.anything).toBeUndefined()
    expect(potoken.on('will-download', () => {})).toBe(potoken)
  })
})

describe('a window in a session other than the default', () => {
  it('webPreferences.partition puts the window in that session: webContents.session, and its page\'s requests carry its cookies and pass its hooks', async () => {
    const other = await server()
    const { electron, realm } = page([other])
    const account = electron.session.fromPartition('persist:account')
    await account.cookies.set({ url: other.origin, name: 'account', value: '1' })
    await electron.session.defaultSession.cookies.set({ url: other.origin, name: 'main', value: '1' })
    const heard: string[] = []
    account.webRequest.onSendHeaders(({ webContentsId }: { webContentsId?: number }) => { heard.push(`account ${String(webContentsId)}`) })
    electron.session.defaultSession.webRequest.onSendHeaders(() => { heard.push('default') })

    const window = new electron.BrowserWindow({ webPreferences: { webSecurity: false, partition: 'persist:account' } })
    expect(window.webContents.session).toBe(account)
    await realm.fetch(`${other.origin}/page`)
    expect([other.seen.map(({ headers }) => headers.cookie), heard]).toEqual([['account=1'], [`account ${String(window.webContents.id)}`]])
  })

  it('webPreferences.session is that session, before any partition; with neither the window is in the default session', () => {
    const { electron } = page()
    const chosen = electron.session.fromPartition('chosen')
    const window = new electron.BrowserWindow({ webPreferences: { session: chosen, partition: 'persist:ignored' } })
    expect(window.webContents.session).toBe(chosen)
    expect(new (page().electron.BrowserWindow)().webContents.session).not.toBe(chosen)
    const plain = page().electron
    expect(new plain.BrowserWindow({ webPreferences: {} }).webContents.session).toBe(plain.session.defaultSession)
  })
})
