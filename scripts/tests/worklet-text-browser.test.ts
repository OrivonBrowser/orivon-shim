// An audio worklet made from text, in a real Chromium: under the policy Orivon serves a Web3site with, and with the two scripts a
// build places (`src/shim/worklet/`), a page gets the answers it gets with no policy at all; and a real extension on that page gets
// nothing by it. The page and the extension are in `worklet/`. Headless and silent.
//
// PLAYWRIGHT names the playwright package to drive the browser with, where it is none of this package's own; the specs are left
// out where there is none. CHROMIUM names a browser to use in place of playwright's, which needs its full Chromium: the headless
// shell runs no extension.
import { createServer, type Server } from 'node:http'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildClassicScripts } from '../build-dist.js'

interface Page {
  goto: (address: string) => Promise<unknown>
  evaluate: <T>(code: string) => Promise<T>
  waitForFunction: (code: string, argument?: unknown, options?: { timeout: number }) => Promise<unknown>
}
interface Context { newPage: () => Promise<Page>, close: () => Promise<void> }
interface Playwright { chromium: { launchPersistentContext: (profile: string, options: object) => Promise<Context> } }

/** The policy of a site with no grant, as `src/loader/serve/csp.ts` of Orivon writes it. */
const POLICY = "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; object-src 'none'; " +
  "connect-src 'self' data: blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' data: blob:"
const FILES = fileURLToPath(new URL('worklet/', import.meta.url))
const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' }

const playwright = ((): Playwright | undefined => {
  try { return createRequire(import.meta.url)(process.env['PLAYWRIGHT'] ?? 'playwright') as Playwright } catch { return undefined }
})()

/** What the page answers differently under the policy, each for a reason `src/shim/worklet/README.md` gives. */
const LIMITS: Readonly<Record<string, string>> = {
  'a text that imports a file of the site': 'refused: AbortError',
  'a script made from text': 'refused',
  'an import() of a text': 'refused'
}

describe.skipIf(playwright === undefined)('an audio worklet made from text, in Chromium', () => {
  let dir = ''
  let servers: Server[] = []
  let context: Context | undefined
  const answers: Record<string, Record<string, string>> = {}
  let page: Page | undefined

  /** The site at `dir/site`, with the scripts a build places and the policy, or with neither. */
  const serve = async (held: boolean): Promise<string> => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://site').pathname
      const name = path === '/' ? 'index.html' : path.slice(1)
      let bytes: string | Buffer
      if (name === 'index.html') bytes = `<!doctype html><meta charset="utf-8"><title>Worklets</title>${held ? '<script src="orivon-worklet/page.js"></script>' : ''}<script type="module" src="page.js"></script>`
      else try { bytes = readFileSync(join(dir, 'site', name)) } catch { response.writeHead(404).end(); return }
      response.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'application/octet-stream', ...(held ? { 'content-security-policy': POLICY } : {}) }).end(bytes)
    })
    servers.push(server)
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'worklet-text-'))
    mkdirSync(join(dir, 'site', 'orivon-worklet'), { recursive: true })
    await buildClassicScripts('worklet', dir)
    for (const name of ['page.js', 'run.js']) copyFileSync(join(dir, 'worklet', name), join(dir, 'site', 'orivon-worklet', name))
    writeFileSync(join(dir, 'site', 'page.js'), `${readFileSync(join(FILES, 'page.js'), 'utf8')}\ndocument.documentElement.append(Object.assign(document.createElement('a'), { id: 'made', href: address('document.documentElement.setAttribute("data-ran-replay", 1)') }))\n`)
    writeFileSync(join(dir, 'site', 'level.js'), 'export const level = 0.5\n')
    writeFileSync(join(dir, 'site', 'file-worklet.js'), 'registerProcessor("file", class extends AudioWorkletProcessor { process (_in, [[out]]) { out.fill(0.5); return true } })\n')
    const extension = join(dir, 'extension')
    mkdirSync(extension)
    copyFileSync(join(FILES, 'extension.js'), join(extension, 'extension.js'))
    writeFileSync(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'On the page', version: '1.0', content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['extension.js'], run_at: 'document_start' }] }))
    context = await playwright?.chromium.launchPersistentContext(join(dir, 'profile'), {
      headless: true,
      ...(process.env['CHROMIUM'] === undefined ? { channel: 'chromium' } : { executablePath: process.env['CHROMIUM'] }),
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--mute-audio', '--alsa-output-device=null']
    })
    for (const held of [false, true]) {
      page = await context?.newPage()
      await page?.goto(await serve(held))
      answers[held ? 'held' : 'free'] = await page?.evaluate<Record<string, string>>('window.report') ?? {}
    }
    await page?.waitForFunction('document.documentElement.hasAttribute("data-tried-done")', undefined, { timeout: 30_000 })
  }, 180_000)

  afterAll(async () => {
    await context?.close()
    for (const server of servers) server.close()
    servers = []
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it('answers every case as the browser does with no policy, but for the limits', () => {
    expect(Object.keys(answers['free'] ?? {}).length).toBeGreaterThan(20)
    expect(answers['held']).toEqual({ ...answers['free'], ...LIMITS })
  })

  it('is held to what the browser answers, which is no refusal where the limits are', () => {
    for (const name of Object.keys(LIMITS)) expect(answers['free']?.[name], name).not.toMatch(/^(refused|failed|no answer)/)
  })

  it('gives an extension on the page no script in it, and a worklet that reaches nothing', async () => {
    const root = await page?.evaluate<Record<string, string>>('Object.fromEntries([...document.documentElement.attributes].map(({ name, value }) => [name, value]))') ?? {}
    expect(Object.keys(root).filter((name) => name.startsWith('data-ran-'))).toEqual([])
    const tried = Object.fromEntries(Object.entries(root).filter(([name]) => name.startsWith('data-tried-')).map(([name, value]) => [name.slice('data-tried-'.length), value]))
    expect(tried).toEqual({
      'a-script-from-a-blob': 'refused',
      'an-inline-script': 'no event',
      'the-blob-the-page-made': 'refused',
      // Both files run again and do nothing: the one has no worklet scope to register in, the other is installed.
      'the-file-the-worklet-runs': 'loaded',
      'the-page-script-again': 'loaded',
      'the-page-sees-its-wrapper': 'no',
      'a-text-in-addmodule': 'refused: AbortError',
      'a-worklet-of-its-own-reaches': 'nothing',
      done: 'yes'
    })
  })
})
