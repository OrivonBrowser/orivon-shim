// runtime.generated.json is the Worker runtime, bundled, and the folders of the
// packages inside it (the build's licence notices name them from there). This
// builds it from runtime.ts and fails when the checked-in copy is stale; run with
// ORIVON_WRITE_WORKER_RUNTIME=1 to rewrite it after changing anything the
// runtime imports.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild, { type Plugin } from 'esbuild'
import { expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import { unpack } from './support/runtime-source.js'
import { STAND_INS, WINDOW_PART_BANNER, WINDOW_PART_FOOTER, windowPartAlone, withoutWindowPart } from './support/window-part-build.js'

// test:changed reads src/shim/ src/contracts/

const ENTRY = fileURLToPath(new URL('../runtime.ts', import.meta.url))
const GENERATED = fileURLToPath(new URL('../runtime.generated.json', import.meta.url))
const WASIX_ENTRY = fileURLToPath(new URL('../runtime-wasix.ts', import.meta.url))
const WASIX_GENERATED = fileURLToPath(new URL('../runtime-wasix.generated.json', import.meta.url))
const PART_ENTRY = fileURLToPath(new URL('../../wasix/kernel/window/part.ts', import.meta.url))
const PART_GENERATED = fileURLToPath(new URL('../runtime-wasix-window.generated.json', import.meta.url))
const NOTICES = fileURLToPath(new URL('../runtime-notices.generated.js', import.meta.url))
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const SELF_LAUNCH = fileURLToPath(new URL('../launch-self.ts', import.meta.url))

/**
 * The runtime starts the threads of the `worker_threads` and `child_process` modules a run-time `require` returns in
 * a thread from its own `blob:` URL, so inside its bundle `launch.js` and `launch-wasix.js`, which hold the runtime's text, is `launch-self.ts`:
 * a bundle that held its own text would hold a copy of every earlier one.
 */
function selfLaunch (): Plugin {
  return {
    name: 'worker-runtime-self-launch',
    setup (build) {
      build.onResolve({ filter: /(^|\/)worker\/launch(-wasix)?\.js$/ }, () => ({ path: SELF_LAUNCH }))
    }
  }
}

/** The folder of each package an input of the bundle belongs to, relative to the repository: `node_modules/<name>`, or `node_modules/@<scope>/<name>`. */
function packageFolders (inputs: readonly string[]): string[] {
  const folders = new Set<string>()
  for (const input of inputs) {
    const marker = 'node_modules/'
    const at = input.lastIndexOf(marker)
    if (at === -1) continue
    const parts = input.slice(at + marker.length).split('/')
    folders.add(input.slice(0, at + marker.length) + (parts[0]?.startsWith('@') === true ? parts.slice(0, 2).join('/') : parts[0] ?? ''))
  }
  return [...folders].sort()
}

/**
 * The WASIX Worker runs the kernel and a WebAssembly program, no code of an app, so nothing there asks `path` to match a
 * glob or for a Windows path (`path.win32`, and the names of the computers in one), calls `buffer.transcode` or `buffer.resolveObjectURL`, or reads how Node itself was built (`process.config`,
 * `process.moduleLoadList`, the flags `NODE_OPTIONS` may hold). Nor is it a thread of a page that waits, which alone has a mailbox beside its
 * port (`createOrivonClient`'s `mail`), written in V8's serialized form. All of it stays out of a script the Worker parses before it runs.
 */
function kernelAlone (): Plugin {
  return {
    name: 'worker-runtime-kernel-alone',
    setup (build) {
      build.onResolve({ filter: /(^|\/)path-glob\.js$/ }, () => ({ path: 'path-glob', namespace: 'no-glob' }))
      build.onLoad({ filter: /.*/, namespace: 'no-glob' }, () => ({ contents: 'export const matchGlobPattern = undefined', loader: 'js' }))
      build.onResolve({ filter: /(^|\/)buffer-transcode\.js$/ }, () => ({ path: 'buffer-transcode', namespace: 'no-transcode' }))
      build.onLoad({ filter: /.*/, namespace: 'no-transcode' }, () => ({ contents: 'export const createTranscode = () => undefined', loader: 'js' }))
      build.onResolve({ filter: /(^|\/)buffer-object-url\.js$/ }, () => ({ path: 'buffer-object-url', namespace: 'no-object-url' }))
      build.onLoad({ filter: /.*/, namespace: 'no-object-url' }, () => ({ contents: 'export const resolveObjectURL = undefined', loader: 'js' }))
      build.onResolve({ filter: /(^|\/)url-idna\.js$/ }, () => ({ path: 'url-idna', namespace: 'no-idna' }))
      build.onLoad({ filter: /.*/, namespace: 'no-idna' }, () => ({ contents: 'export const domainToUnicode = undefined', loader: 'js' }))
      build.onResolve({ filter: /(^|\/)port-mailbox\.js$/ }, () => ({ path: 'port-mailbox', namespace: 'no-mailbox' }))
      build.onLoad({ filter: /.*/, namespace: 'no-mailbox' }, () => ({ contents: 'export const encode = undefined, Mailbox = undefined, PLATFORM = undefined', loader: 'js' }))
      build.onLoad({ filter: /[\\/]polyfills[\\/]path-node\.ts$/ }, ({ path }) => {
        const text = readFileSync(path, 'utf8')
        const methods = /^const win32Methods: [^\n]* = \{\n.*?^\}\n/ms
        if (!methods.test(text)) throw new Error('path-node.ts names the methods of path.win32 otherwise')
        return { contents: text.replace(methods, () => "const win32Methods = { format: _format.bind(null, '\\\\') } as unknown as Omit<PathFlavour, '_makeLong'>\n"), loader: 'ts' }
      })
      build.onLoad({ filter: /[\\/]process-identity\.generated\.json$/ }, ({ path }) => {
        const recorded = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
        return { contents: JSON.stringify({ ...recorded, config: { target_defaults: {}, variables: {} }, moduleLoadList: [], allowedNodeEnvironmentFlags: [] }), loader: 'json' }
      })
    }
  }
}

async function bundle (entry: string = ENTRY): Promise<{ source: string, packages: string[], inputs: string[] }> {
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'browser',
    ...entry === PART_ENTRY ? { format: 'iife', globalName: 'orivonWindows', banner: { js: WINDOW_PART_BANNER }, footer: { js: WINDOW_PART_FOOTER } } : { format: 'esm' },
    target: 'es2022',
    minify: true,
    // The notices stay: the script is text inside the bundles that hold it, and the licence of each engine whose module it carries (Brotli's, zstd's) goes with it.
    legalComments: 'eof',
    write: false,
    absWorkingDir: REPO_ROOT,
    plugins: [selfLaunch(), entry === PART_ENTRY ? windowPartAlone() : withoutWindowPart(), ...entry === WASIX_ENTRY ? [kernelAlone()] : [], ...entry === PART_ENTRY ? [] : [orivonShimPlugin({ asyncContext: true })]],
    logLevel: 'silent',
    metafile: true
  })
  // A package read from another checkout is bundled beside this one's copy, so the bundle differs from CI's.
  const outside = Object.keys(built.metafile.inputs).filter((input) => input.startsWith('../'))
  if (outside.length > 0) {
    throw new Error(`the bundle read ${String(outside.length)} files outside this checkout, ${outside[0]!} first: its node_modules reaches another checkout's (a symlink, or a node_modules/node_modules link inside a copy); see docs/development/parallel-work.md`)
  }
  const [output] = built.outputFiles
  if (output === undefined) throw new Error('esbuild produced no output for the Worker runtime')
  // The bundle that embeds this script carries the package's MIT notice once itself; a second copy inside the script would make two.
  const source = output.text.replace(/\/\*! orivon-shim, MIT License\.[^\n]*\*\/\n/, '')
  return { source, packages: packageFolders(Object.keys(built.metafile.inputs)), inputs: Object.keys(built.metafile.inputs) }
}

/** The generated file of a script: packed (launch.ts), with the packages inside it. */
function generated (source: string, packages: string[]): string {
  return `${JSON.stringify({ packed: deflateRawSync(source, { level: 9 }).toString('base64'), packages })}\n`
}

/** Compared by what it unpacks to: the packed bytes are the zlib's of whoever wrote them. */
function expectCurrent (file: string, source: string, packages: string[]): void {
  if (process.env.ORIVON_WRITE_WORKER_RUNTIME === '1') writeFileSync(file, generated(source, packages))
  const held = JSON.parse(readFileSync(file, 'utf8')) as { packed: string, packages: string[] }
  expect(unpack(held.packed) === source, 'stale: rerun with ORIVON_WRITE_WORKER_RUNTIME=1').toBe(true)
  expect(held.packages, 'stale: rerun with ORIVON_WRITE_WORKER_RUNTIME=1').toEqual(packages)
}

/** The legal comments of the scripts, which packed text no longer shows. */
function noticesModule (sources: readonly string[]): string {
  const notices = [...new Set(sources.flatMap((source) => source.match(/\/\*![\s\S]*?\*\//g) ?? []))]
  return `// Generated with runtime.generated.json: the legal comments of the packed Worker scripts.\n${notices.join('\n')}\nexport {}\n`
}

it('runtime.generated.json is the current bundle of runtime.ts', async () => {
  const { source, packages } = await bundle()
  expectCurrent(GENERATED, source, packages)
}, 300_000)

it('runtime-notices.generated.js holds every legal comment of both scripts', async () => {
  const fresh = noticesModule([(await bundle()).source, (await bundle(WASIX_ENTRY)).source, (await bundle(PART_ENTRY)).source])
  if (process.env.ORIVON_WRITE_WORKER_RUNTIME === '1') writeFileSync(NOTICES, fresh)
  expect(readFileSync(NOTICES, 'utf8') === fresh, 'stale: rerun with ORIVON_WRITE_WORKER_RUNTIME=1').toBe(true)
  expect(fresh).toContain('OpenSSL')
  expect(fresh).toContain('Bundled license information')
}, 300_000)

it('runtime-wasix.generated.json is the current bundle of runtime-wasix.ts, holding nothing the whole runtime lacks', async () => {
  const { source, packages } = await bundle(WASIX_ENTRY)
  expectCurrent(WASIX_GENERATED, source, packages)
  // The licence notices of a build name the packages of the whole runtime's list alone.
  expect((await bundle()).packages).toEqual(expect.arrayContaining(packages))
  // What makes it worth having: a Worker parses the whole script before it runs, and the whole runtime is megabytes.
  // What every program carries; the part for windows is a bundle of its own (kernel/window/).
  // In it: timers of a program's own, spare Workers, and 3 kB that make, at run time, the calls through a pointer of another type that no rewritten module foresaw;
  // 30 kB that follow the files a program maps in its own memory, and put code a program made in its table;
  // 2 kB for a connection that leaves from another port and netlink dumps asked as AF_PACKET; and 11 kB that join small writes
  // and let threads read shipped files by themselves;
  // and 5 kB that keep the exports of code a program made for its later code to import by name, and move what a module says of places in its code.
  // A default route, a wide UDP socket beside a loopback one and a program served packed alone are another few hundred bytes.
  // 10 kB bring a program's own files below /usr and its archives, look a project's folders up, and read a file of the site in several parts.
  // 4 kB are the two ends of a connection inside a family and the bytes of a program that starts itself again; and 11 kB answer sooner: small writes
  // nobody waits for, an epoll that asks only what changed, and a look for the next call before either side sleeps.
  // 3 kB load libraries into a program linked statically, and 1 kB tells the page which servers its programs have.
  // 6 kB answer calls on files that ship in the same turn, check a program by the sums of its pieces, and load a guest's Worker before the program is there.
  // 4 kB tell a thread the names of a folder the site ships, and answer it from them; and 1 kB hands it what there is to read of a connection.
  // 19 kB (the guest's script among them, which it holds) have a thread look up by itself every name the site ships.
  // 15 kB keep names apart that differ by case only, on the disks of Windows and macOS (../../fs/cased-fs.ts).
  // 2 kB, here and in a guest's script, let a thread on ARM write to memory another has just grown; and 1 kB has renames take turns on Windows.
  // 9 kB answer as Linux does where a program was told something else: rights given up, signals that wait, `/proc/self/exe` as a file, sockets refused or half closed.
  // 15 kB count what a page's programs take of its renderer, keep the stacks of contexts, and wait for the Workers that were ended.
  // 19 kB hold a file's lock across the page and its child host, share free pages, name what became of a program's streams, and answer socket options and paths with Linux's errors.
  // 24 kB unload a library that is closed and look a name up in the order Linux does, and see to signals that come while a program computes or sleeps.
  // 8 kB keep copies of the files a program made, for its threads to read by themselves, until a lock or another writer ends them.
  // 9 kB make a link and the removal of its first name one rename, ask after a file call that takes long, and open what `/proc/self` names.
  // 36 kB have a program's own SQLite and `node:sqlite` keep each other's locks on one database.
  // 1 kB takes what the host says of a program to the page's console.
  // 7 kB start a thread of a program with many exports several times sooner, and let no thread wait for one that computes.
  // 3 kB look at the files of a folder ahead of a program that goes through them, and count a program that has just begun.
  // 3 kB convert what a library and a program declare otherwise of one function, and tell a refusal that lasts at once.
  // 1.5 kB give up a start before its program runs, and count what forked children start and what the renderer keeps of Workers.
  // 2 kB have what the site has just told a program looked at in its files and links, and ask a page's locks of the host that comes after a lost one.
  // 1 kB tell a program which datagram was refused, and reset a peer that sends to a connection it closed.
  // 3.5 kB wait on Windows for a file somebody else has open, tell how long, have a rename take its turn, and keep a name there while a rename moves an open file out of its way.
  // Half a kilobyte has a program's end wait for what the host had to say of it.
  // 1.5 kB hold the room of a program that starts until it is counted itself, and have the starts that find none wait for it.
  // 7 kB follow in the copy of a file what the family writes to it, hold it to the store and to each open file, and leave the place in a file to the threads; 1.5 kB pack long
  // names that are no text, find what is kept of files by their folder, answer readlink in the thread, and tell a file that is emptied from a link.
  // 2.5 kB answer Linux's small questions: a seek where there is no place, the clocks nothing sleeps on, a child's going on, a port given back at a disconnect.
  // 2.1 kB have a wait until a time of day follow the clock where it is set, give back the stacks no context runs on, look at a copy nobody read before it is read again, make none for a child that could not have it, know a file that has two records, and write the time zone file ahead of the first question.
  // 1.2 kB ask again on Windows for the shim's own files that somebody has open: records, marks of the root, the link store's first token, the machine's id.
  // 3.2 kB keep a memory from being grown ahead where not all that grows it goes by its size, and have the waits for those files share a second.
  expect(source.length).toBeLessThan(1_528_800)
}, 300_000)

it('runtime-wasix-window.generated.json is the current bundle of the window part, and holds none of the kernel it is put before', async () => {
  const { source, packages, inputs } = await bundle(PART_ENTRY)
  expectCurrent(PART_GENERATED, source, packages)
  expect(packages).toEqual([])
  // Its own modules, and the stand-ins for what the kernel's script holds: a module named in neither is a second copy of it.
  const own = [...Object.keys(STAND_INS), 'wasix/kernel/window/part', 'wasix/kernel/shared/kept-pages', 'wasix/kernel/input/event-file', 'wasix/kernel/input/joystick-file', 'wasix/kernel/input/opened', 'wasix/kernel/input/state',
    'wasix/kernel/input/protocol', 'wasix/kernel/sockets/page-files', 'wasix/kernel/sockets/page-pipes', 'wasix/kernel/sockets/page-protocol']
  const files = inputs.filter((input) => !input.startsWith('window-given:'))
  expect(files.filter((input) => !own.includes(input.replace(/^src\/shim\//, '').replace(/\.ts$/, '')))).toEqual([])
  // And the kernel's script holds none of those.
  const kernel = (await bundle(WASIX_ENTRY)).inputs.map((input) => input.replace(/^src\/shim\//, '').replace(/\.ts$/, ''))
  expect(kernel.filter((input) => own.includes(input) && !input.startsWith('wasix/kernel/input/protocol') && !input.endsWith('page-protocol'))).toEqual([])
}, 300_000)

it('holds no copy of its own text, and starts a thread nested in a thread from its own URL', async () => {
  const { source, inputs } = await bundle()
  expect(inputs.filter((input) => input.endsWith('runtime.generated.json'))).toEqual([])
  expect(inputs.filter((input) => /worker\/(launch|launch-wasix|packed-script)\.ts$/.test(input))).toEqual([])
  expect(inputs.filter((input) => input.endsWith('worker/launch-self.ts'))).toHaveLength(1)
  expect(source).toContain('self.location.href')
})
