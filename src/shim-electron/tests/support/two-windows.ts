// An app with a main window and one hidden window, started as a build starts it: the package's own classic scripts
// (the boot and the runtime script) built here, main and the hidden page bundled with the modules shared, and each
// window a realm of its own, as a browser's tab and its frame are (each happy-dom window has built-in classes of its
// own). The tab is given what the browser gives an app tab before its first script: Node's globals as the preload
// installs them, and an `orivon` made in the tab's realm. A frame is given nothing.
//
// What the test DOM lacks, each window takes from the test's realm: `MessageChannel` (Node's globals schedule
// `setImmediate` on one), `structuredClone` and a working `WritableStream` (the DOM's has no writer). A value any of
// those makes is of the test's realm and neither window's, so what a message or an IPC copy holds is proven in a
// browser, not here.

import esbuild from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { orivonShimPlugin, type BundleRole } from '../../../shim/bundler/esbuild-plugin.js'
import type { BootConfig } from '../../boot-contract.js'
import { BOOT_GLOBAL, type BootFunction } from '../../seams.js'
import { openPage, until, type HeldPage } from './held-page.js'
import { frameOf, withoutFrameLoading } from './hidden-page.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

/** What a browser gives an app tab before its first script, as its preload installs it: Node's globals, `Buffer` the `buffer` package's. */
const NODE_GLOBALS_ENTRY = `
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(join(ROOT, 'src/shim/globals.ts'))}
import bufferPackage from 'buffer/'
installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, globalThis)
Object.defineProperty(globalThis, 'Buffer', { value: bufferPackage.Buffer, writable: true, configurable: true, enumerable: false })
`

/**
 * The tab's `orivon`, made in the tab's realm as the browser's is: a grant of `fs`, the manifest, and files in memory
 * (`a.bin` holds three bytes). A file it has not fails as the browser's does, with an error of the tab's realm.
 */
export const TAB_ORIVON = `(() => {
  const files = new Map([['a.bin', new Uint8Array([1, 2, 3])]])
  const notFound = (path) => Object.assign(new Error('no such file: ' + path), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
  window.orivon = {
    version: 0,
    app: {
      manifest: async () => ({ orivonApiVersion: 0, id: 'com.example.two-windows', name: 'Two windows', version: '1.0.0', entry: 'index.html', capabilities: {} }),
      grants: async () => [{ id: '0', origin: 'http://site.test', capability: 'fs', patterns: [], grantedAt: 0 }],
      requestGrant: async () => false,
      onOpenUrl: () => () => {},
      requestSchemeHandler: async () => false,
      isSchemeHandler: async () => false
    },
    fs: {
      readFile: async (path) => { const data = files.get(path); if (data === undefined) throw notFound(path); return data.slice() },
      writeFile: async (path, data) => { files.set(path, data) },
      mkdir: async () => {},
      stat: async (path) => { throw notFound(path) },
      // The shim lists the folder of its symbolic links' entry files at its first path call: there is none.
      readdir: async (path) => { throw notFound(path) }
    }
  }
})()`

export interface Scripts {
  /** `electron/boot.js`. */
  readonly boot: string
  /** `electron/runtime.js`. */
  readonly runtime: string
  /** What the browser's preload runs in an app tab. */
  readonly nodeGlobals: string
}

async function bundle (entry: { file: string } | { source: string, dir: string }, plugins: esbuild.Plugin[]): Promise<string> {
  const options = 'file' in entry
    ? { entryPoints: [join(ROOT, entry.file)], absWorkingDir: ROOT }
    : { stdin: { contents: entry.source, resolveDir: entry.dir, loader: 'ts' as const }, absWorkingDir: ROOT }
  const built = await esbuild.build({ ...options, bundle: true, format: 'iife', platform: 'browser', target: 'es2023', write: false, logLevel: 'silent', plugins })
  return built.outputFiles[0]?.text ?? ''
}

/** The package's two classic scripts, as `scripts/build-dist.ts` builds them, and the preload's part. */
export async function buildScripts (): Promise<Scripts> {
  return {
    boot: await bundle({ file: 'src/shim-electron/boot.ts' }, [orivonShimPlugin()]),
    runtime: await bundle({ file: 'src/shim/bundler/shared-runtime.ts' }, [orivonShimPlugin()]),
    nodeGlobals: await bundle({ source: NODE_GLOBALS_ENTRY, dir: ROOT }, [])
  }
}

/** Each source as a build bundles a file of the app for a page with a boot: every module of the runtime is a stub that asks the runtime for it. */
export async function appBundles (sources: Readonly<Record<string, { source: string, role: BundleRole }>>): Promise<Record<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-two-windows-'))
  try {
    const out: Record<string, string> = {}
    for (const [name, { source, role }] of Object.entries(sources)) {
      writeFileSync(join(dir, name), source)
      const built = await esbuild.build({
        entryPoints: [join(dir, name)], absWorkingDir: dir, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
        plugins: [orivonShimPlugin({ modules: 'shared', role, dirname: 'main-folder' })]
      })
      out[name] = built.outputFiles[0]?.text ?? ''
    }
    return out
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export interface TwoWindows {
  readonly tab: HeldPage
  readonly frame: HeldPage
  /** What either window's scripts threw and nothing caught. */
  readonly errors: string[]
}

/** The platform the test DOM lacks, from the test's realm. */
function givePlatform (held: HeldPage): void {
  Object.assign(held.view, { MessageChannel, structuredClone, WritableStream })
}

function heard (held: HeldPage, errors: string[], name: string): void {
  held.view.addEventListener('error', (event) => { errors.push(`${name}: ${String((event as ErrorEvent).message)}`) })
}

/**
 * Starts the app: the tab at `config.pages[0]`, its boot run as a built page's first script, and then, once main's
 * window model has added the frame of window 2, the page that frame names, in a window whose parent is the tab, its
 * boot run the same way. `files` are the site's files, the runtime script among them. `tabScripts` run in the tab
 * after its `orivon`, to give that object more of the browser's surface.
 */
export async function openTwoWindows (config: BootConfig, scripts: Scripts, html: { tab: string, frame: string }, files: Readonly<Record<string, string>>, tabScripts: readonly string[] = []): Promise<TwoWindows> {
  const errors: string[] = []
  const site = { ...files, [config.runtime]: scripts.runtime }
  const tab = await openPage({ html: html.tab, files: site, url: `http://site.test/${config.pages[0]?.path ?? ''}` })
  withoutFrameLoading(tab)
  givePlatform(tab)
  heard(tab, errors, 'tab')
  tab.view.eval(scripts.nodeGlobals)
  tab.view.eval(TAB_ORIVON)
  for (const script of tabScripts) tab.view.eval(script)
  tab.view.eval(scripts.boot)
  ;(tab.global[BOOT_GLOBAL] as BootFunction)(config)
  tab.parsed()
  tab.loaded()

  await until('the frame of window 2', () => frameOf(tab, 2) !== null || errors.length > 0)
  const element = frameOf(tab, 2)
  if (element === null) throw new Error(`the tab made no frame: ${errors.join('; ')}`)
  const frame = await openPage({ html: html.frame, files: site, url: element.getAttribute('src') ?? '' })
  const frameView = frame.view
  Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.global })
  Object.defineProperty(frameView, 'frameElement', { configurable: true, value: element })
  // A browser gives a frame none of Node's globals; the test DOM gives every window Node's own `Buffer`.
  delete (frameView as { Buffer?: unknown }).Buffer
  givePlatform(frame)
  heard(frame, errors, 'frame')
  frame.view.eval(scripts.boot)
  ;(frame.global[BOOT_GLOBAL] as BootFunction)(config)
  frame.parsed()
  frame.loaded()
  return { tab, frame, errors }
}

/** Waits up to `ms` for `ready()`, which a start of two runtimes in the test DOM takes longer than `until`'s two seconds to answer. */
export async function within (what: string, ms: number, ready: () => boolean): Promise<void> {
  for (let waited = 0; !ready(); waited += 20) {
    if (waited >= ms) throw new Error(`still waiting after ${String(ms)} ms: ${what}`)
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
  }
}
