// `spawn` with `inPage`: a WebAssembly program of the site's own, run in this page on the host this package carries and
// ended with it. Its Worker is the small one of a WASIX program's kernel (../worker/launch.ts), and it speaks to
// the same `ChildProcess` as any child. The program is fetched and checked once, and compiled by the first start's Worker,
// so this page's thread neither compiles nor rewrites it. Where the boot of a built app started it ahead
// (../../shim-electron/program-step.ts), a start that says the same takes that Worker.

import { RUNTIME_GLOBAL, type EarlyFacts, type RealmGlobal } from '../../shim-electron/seams.js'
import { refuseShim } from '../errors.js'
import { appFs } from '../fs/disk-names.js'
import { getOrivon } from '../orivon-global.js'
import { queueFromEventLoop } from '../uncaught.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (worker/launch-self.ts).
import { createChildWorker, loadChildRuntime } from '../worker/launch-wasix.js'
import type { FromWorker, LaterFile, ServedArchive, ServedFile, ToWorker, WireError } from '../worker/protocol.js'
import { type Arrived, type Digest, digestHere, fileIn, joined, keptOnce, programBytes, type ProgramFrom, servedPathOf, siteBytes } from '../worker/site-bytes.js'
import { needsWindowPart } from '../worker/window-part.js'
import { startsInPage } from '../worker/runs-in-page.js'
import { sameEnv } from '../worker/same-env.js'
import { leavesUnused, rowEnds, rowUnused } from '../worker/end-later.js'
import { computerStarted } from '../worker/computer-start.js'
import { familyResources } from '../wasix/kernel/family-resources.js'
import type { Resources } from '../wasix/kernel/limits.js'
import type { Prepared } from '../wasix/kernel/programs/prepare.js'
import { isShared } from '../wasix/shared-bytes.js'
import { isRunnable } from '../wasix/kernel/programs/runnable.js'
import { catchesAll } from '../wasix/catch-all.js'
import { placedFunctions } from '../wasix/casts-table.js'
import type { ChildProcess } from './child.js'
import { originOf, type SiteAddress } from './in-page-checks.js'
import { checkedBy, type InPageArchive, type InPageFile, type InPageOption, type InPagePack } from './in-page-option.js'
import { programUrls, spawnError } from './program.js'
import { wasixInfo } from './program-threaded.js'
import { launchHere } from './launch-here.js'
import { programRequest, type ProgramRequest } from './program-request.js'

const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'
const NOT_WASIX = 'is not a WASIX program, which is what inPage runs'
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]

/** A refusal of the start: Node's error of a program that cannot start, the reason after it, and Orivon's code where Orivon refused. */
class Refusal extends Error {
  constructor (readonly why: string, readonly orivonCode?: string) { super(why) }
}

const startError = (request: ProgramRequest, cause: unknown, code: 'ENOENT' | 'ENOMEM' = 'ENOENT'): Error => {
  const { why, orivonCode } = cause instanceof Refusal ? cause : { why: String((cause as Error | undefined)?.message ?? cause), orivonCode: (cause as { code?: unknown } | undefined)?.code }
  return Object.assign(spawnError(code, request.command, request.args, why), typeof orivonCode === 'string' ? { orivonCode } : {})
}

// ---- The site's files, each read once for the page and held once, in memory its programs' Workers share

/** What the page has of a program: its bytes, and what the first Worker to compile it sent back. */
interface Kept {
  bytes?: Promise<Uint8Array> | undefined
  prepared?: Prepared | undefined
  /** While `prepareInPage` reads, for each call of it: how much has come, and the starts that wait for it and tell of it. */
  readonly arriving?: Set<{ loaded: number, readonly heard: Set<Arrived> }>
}

const programs = new Map<string, Kept>()
/** Files and archives, by where they are and their hash. */
const fileBytes = new Map<string, Promise<Uint8Array>>()

/** What lets go of what a start has in its hands: it waits for the browser too, which may never answer a page that is gone. */
const underWay = new Set<() => void>()

let letsGo = false
/**
 * A page that is gone lets go of all it read. Its document may be held for as long as the renderer lives: one call to the
 * browser that was never answered is enough, and a site loaded anew stays in its renderer, so each load would keep the program and
 * its files, hundreds of megabytes, once more. A page that may come back (`persisted`) keeps them.
 */
function letGoWithPage (): void {
  if (letsGo) return
  letsGo = true
  globalThis.addEventListener?.('pagehide', (event) => {
    // An event of the app's own by this name says nothing of the page.
    if ((event as PageTransitionEvent).persisted !== false) return
    for (const kept of programs.values()) { kept.bytes = undefined; kept.prepared = undefined }
    programs.clear()
    fileBytes.clear()
    for (const letGo of underWay) letGo()
  })
}

const listOf = (url: SiteAddress): readonly string[] => typeof url === 'string' ? [url] : url
const whole = (url: string): string => new URL(url, originOf()).href
const addressesOf = (url: SiteAddress): string[] => listOf(url).map(whole)
const oneOf = (urls: readonly string[]): string | readonly string[] => urls.length === 1 ? urls[0] as string : urls
const keyOf = (urls: readonly string[], sha256: string): string => `${urls.join('\n')}\n${sha256}`

/** The bytes at `url`, read once; asked for again after a failure. `what` names them where they are refused. */
async function bytesAt (url: SiteAddress, sha256: string, what: string, how: { readonly arrived?: Arrived | undefined, readonly gzip?: true | undefined } = {}): Promise<Uint8Array> {
  const urls = addressesOf(url)
  const key = keyOf(urls, sha256)
  let found = fileBytes.get(key)
  if (found === undefined) {
    letGoWithPage()
    found = siteBytes(urls, sha256, what, how).then(keptOnce)
    fileBytes.set(key, found)
    found.catch(() => { fileBytes.delete(key) })
  }
  return await found
}

const fileOf = async ({ path, url, sha256, gzip }: InPageFile, arrived?: Arrived): Promise<Uint8Array> => await bytesAt(url as SiteAddress, sha256, path, { arrived, gzip })
const archiveOf = async ({ url, sha256, gzip }: InPageArchive, arrived?: Arrived): Promise<Uint8Array> => await bytesAt(url, sha256, listOf(url)[0] as string, { arrived, gzip })

/** A file or a pack that is fetched when it is opened, read here: whole, or every piece of it. */
async function sizedOf ({ path, pieces, ...file }: InPageFile): Promise<Uint8Array> {
  if (pieces === undefined) return await fileOf({ path, ...file })
  const { gzip } = file
  return joined(await Promise.all(pieces.parts.map(async ({ url, sha256 }) => await bytesAt(url, sha256, path, { gzip }))))
}

/** The bytes of the file `path` that a program of `option` would see, or undefined where the option names none there. */
export async function broughtFile ({ files = [], packs = [], archives = [] }: InPageOption, path: string): Promise<Uint8Array | undefined> {
  const single = files.find((file) => file.path === path)
  if (single?.in !== undefined) {
    const { pack, offset } = single.in
    return fileIn(await sizedOf(packs.find((each) => each.path === pack) as InPagePack), { path, offset, size: single.size as number })
  }
  if (single !== undefined) return await sizedOf(single)
  for (const archive of archives) {
    const entry = archive.files.find((file) => file.path === path)
    if (entry !== undefined) return fileIn(await archiveOf(archive), entry)
  }
  return undefined
}

/** Whether the answer begins with the mark of a program published rewritten (runnable.ts). */
async function startsRunnable (response: Response): Promise<boolean> {
  const reader = response.body?.getReader()
  if (reader === undefined) return false
  let head = new Uint8Array(0)
  while (head.length < 32) {
    const { done, value } = await reader.read()
    if (done) break
    head = Uint8Array.from([...head, ...value.subarray(0, 32)])
  }
  void reader.cancel().catch(() => {})
  return isRunnable(head)
}

/** The answer compiled as it arrives, where it is one to run as it is; an answer that cannot be is left to the Worker. */
async function compiledAsItComes (response: Response): Promise<WebAssembly.Module | undefined> {
  if (await startsRunnable(response.clone())) return await WebAssembly.compileStreaming(response)
  void response.body?.cancel().catch(() => {})
  return undefined
}

/** The program's bytes, checked: a WASIX one, or a refusal. One published rewritten is compiled into `kept` as it arrives, which is what lets the browser keep its compiled code for the next visit: one that an older version rewrote too, whose memory then grows by what it asks for (../wasix/memory-size.ts). */
async function wasixBytes (from: Omit<ProgramFrom, 'seen'>, command: string, kept: Kept): Promise<Uint8Array> {
  let streamed: Promise<WebAssembly.Module | undefined> | undefined
  const bytes = await programBytes({ ...from, seen: (answer) => { if (kept.prepared === undefined) streamed = compiledAsItComes(answer).catch(() => undefined) } }, command)
  const info = WASM_MAGIC.every((byte, at) => bytes[at] === byte) ? wasixInfo(bytes) : undefined
  if (info === undefined) throw new Refusal(`${command} ${NOT_WASIX}`)
  const module = await streamed
  if (module !== undefined) {
    kept.prepared = { key: checkedBy(from), module, info: { ...info, table: placedFunctions(bytes, info), catchesAll: catchesAll(bytes, info) }, casts: true, checksLoops: false }
  }
  return keptOnce(bytes)
}

// ---- The Worker the boot started

interface Said {
  readonly path: string
  readonly sha256: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly pipes: readonly number[]
  readonly files: ReadonlyArray<{ readonly path: string, readonly sha256: string }>
}

const filesKey = (files: Said['files']): string => JSON.stringify(files.map(({ path, sha256 }) => `${path} ${sha256}`).sort())

const facts = (): EarlyFacts | undefined => (globalThis as unknown as RealmGlobal)[RUNTIME_GLOBAL]?.env.early

/** A Worker taken from the boot. `failed`: its script failed before `watched` had it, so it runs nothing. */
interface Taken { readonly worker: Worker, failed: boolean, readonly resources: Resources | undefined }

/** The boot's Worker, where it was told of exactly this start: it is this start's then, and nobody else's, and is heard. */
function takeEarly (said: Said): Taken | undefined {
  const early = facts()
  const told = early?.told
  if (early?.worker === undefined || told === undefined) return undefined
  const { held, files } = told
  const same = held.key === said.sha256 && held.path === said.path && held.args.every((arg, at) => said.args[at] === arg) &&
    held.preopens['.'] === said.cwd && sameEnv(held.env, said.env) && JSON.stringify(held.pipes ?? []) === JSON.stringify(said.pipes) &&
    filesKey(files) === filesKey(said.files)
  if (!same) return undefined
  const taken = { worker: early.worker, failed: false, resources: held.resources }
  delete early.worker
  // The boot's listener leaves a Worker that was taken alone, so from here on the start hears it.
  taken.worker.onerror = (event) => {
    event.preventDefault?.()
    taken.failed = true
  }
  return taken
}

// ---- The Worker's messages

/** `kernel` as `ChildProcess` reads it, with a refused start said as Node says it and what the Worker compiled kept. */
function watched (kernel: Worker, refused: (why: string, code?: string) => WireError, kept: (prepared: Prepared) => void, ended: () => void): Worker {
  let running = false
  const made = {
    onmessage: null as ((event: { data: FromWorker }) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage: (message: ToWorker, transfer: Transferable[] = []) => { kernel.postMessage(message, transfer) },
    terminate: () => { kernel.terminate(); ended() }
  }
  kernel.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === 'started') {
      running = true
      if (data.prepared !== undefined) kept(data.prepared)
    }
    made.onmessage?.({ data: data.type === 'failed' ? { type: 'failed', error: refused(data.error.message, data.error.code) } : data })
  }
  kernel.onerror = (event: ErrorEvent) => {
    if (running) { made.onerror?.(event); return }
    event.preventDefault?.()
    made.onmessage?.({ data: { type: 'failed', error: refused(event.message ?? 'its Worker failed to start') } })
  }
  return made as unknown as Worker
}

// ---- The start

const inWorker = (): boolean => {
  const scope = (globalThis as { WorkerGlobalScope?: abstract new () => object }).WorkerGlobalScope
  return typeof scope === 'function' && globalThis instanceof scope
}

/** The files of an archive, by the paths the kernel has for them. Asked for at each start, so kept. */
const insides = new WeakMap<InPageArchive, ServedArchive['files']>()
function insideOf (archive: InPageArchive): ServedArchive['files'] {
  let inside = insides.get(archive)
  if (inside === undefined) insides.set(archive, inside = archive.files.map((file) => ({ ...file, path: servedPathOf(file.path) })))
  return inside
}

/** `argv` is what the program is started with, its name first: what `child.spawnargs` says, unless the command was a script or a name that stands for the program. */
export function startInPage (child: ChildProcess, inPage: InPageOption, request: ProgramRequest, shell: unknown, argv: readonly string[] = child.spawnargs): void {
  if (inWorker()) {
    child.fail(refuseShim('child_process.spawn options.inPage', 'not-applicable', 'a program runs in a page of the site, and a forked child or a worker_threads.Worker is none: spawn it from the page'))
  } else if (shell !== undefined && shell !== false && shell !== '') {
    child.fail(refuseShim('child_process.spawn options.shell', 'not-applicable', 'inPage runs one program of the site, and no shell'))
  } else {
    child.once('close', startsInPage())
    void start(child, inPage, request, argv)
  }
}

const isolated = (): boolean => typeof SharedArrayBuffer !== 'undefined' && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false

type Read = [Uint8Array, ServedFile[], ServedArchive[]]
type Readable = { readonly [Part in 'sums' | 'files' | 'archives' | 'gzip' | 'gzipOnly']?: InPageOption[Part] | undefined } & { readonly sha256: string, readonly url: readonly string[] }

/** The program, the files and the archives that are there before it runs, each read once for the page however many ask. */
async function readAll ({ sha256, sums, url: urls, files = [], archives = [], gzip, gzipOnly }: Readable, command: string, kept: Kept, { digest, arrived }: { readonly digest?: Digest, readonly arrived: Arrived }): Promise<Read> {
  const program = kept.bytes ??= wasixBytes({ urls, sha256, sums, ...(digest === undefined ? {} : { digest }), gzip: gzip === undefined ? undefined : whole(gzip), gzipOnly, arrived }, command, kept).catch((error: unknown) => { kept.bytes = undefined; throw error })
  return await Promise.all([
    program,
    // A file that is the program itself (a `bin/java` that programs start again) is the program's bytes, where they were checked by that hash.
    Promise.all(files.filter((file) => file.size === undefined).map(async (file): Promise<ServedFile> => ({ path: servedPathOf(file.path), bytes: sums === undefined && file.sha256 === sha256 ? await program : await fileOf(file, arrived) }))),
    Promise.all(archives.map(async (archive): Promise<ServedArchive> => ({ bytes: await archiveOf(archive, arrived), files: insideOf(archive) })))
  ])
}

const keptOf = (urls: readonly string[], option: Parameters<typeof checkedBy>[0]): Kept => {
  const key = keyOf(urls, checkedBy(option))
  const kept = programs.get(key) ?? { arriving: new Set() }
  programs.set(key, kept)
  return kept
}

/**
 * Reads and compiles what a start of `inPage` waits for, before anybody starts it: a page that has work of its own to do first does both at
 * once. A start made meanwhile waits for what is on its way, and its child tells of it (`loading`). One that fails is told here, and a start reads anew.
 */
export async function prepareInPage (command: string, inPage: InPageOption & { readonly url: SiteAddress }): Promise<void> {
  if (!isolated()) throw new Refusal(NOT_ISOLATED, 'unavailable')
  letGoWithPage()
  const urls = addressesOf(inPage.url)
  const kept = keptOf(urls, inPage)
  const arriving = { loaded: 0, heard: new Set<Arrived>() }
  kept.arriving?.add(arriving)
  try {
    // Whatever of it is here or on its way already: another program of the page may be the same bytes with other files.
    await readAll({ ...inPage, url: urls }, command, kept, { arrived: (bytes) => { arriving.loaded += bytes; for (const heard of arriving.heard) heard(bytes) } })
  } finally {
    kept.arriving?.delete(arriving)
  }
}

async function start (child: ChildProcess, { sha256, sums, url, path: placed, files = [], packs = [], archives = [], ahead, sockets, devices, gzip, gzipOnly }: InPageOption, request: ProgramRequest, argv: readonly string[]): Promise<void> {
  const { command, args, cwd } = request
  if (!isolated()) {
    child.fail(startError(request, new Refusal(NOT_ISOLATED, 'unavailable')))
    return
  }
  letGoWithPage()
  const asked = await programRequest(child, request)
  if (asked === undefined || child.stopped) return
  const { env, preopens, extra } = asked

  const urls = url === undefined ? programUrls(command, originOf() ?? '').slice(0, 1) : addressesOf(url)
  if (urls.length === 0) { child.fail(spawnError('EACCES', command, args, 'a program must come from the app\'s own origin')); return }
  const path = placed ?? new URL(urls[0] as string).pathname
  // Those with a size are the kernel's to fetch, when the program opens them.
  const served = files.filter((file) => file.size === undefined)
  const laterFile = ({ path: at, url: from, size, pieces, in: _, ...file }: InPageFile): LaterFile => ({
    ...file,
    path: servedPathOf(at),
    size: size as number,
    ...(from === undefined ? {} : { url: whole(from as string) }),
    ...(pieces === undefined ? {} : { pieces: { size: pieces.size, parts: pieces.parts.map((part) => ({ url: whole(part.url), sha256: part.sha256 })) } })
  })
  // One object for each pack: the files in it share it, and the message to the Worker copies it once.
  const carriers = new Map(packs.map((pack) => [pack.path, laterFile(pack)]))
  const later = files.filter((file) => file.size !== undefined).map((file): LaterFile =>
    ({ ...laterFile(file), ...(file.in === undefined ? {} : { in: { pack: carriers.get(file.in.pack) as LaterFile, offset: file.in.offset } }) }))
  const list = typeof ahead === 'object' ? ahead : undefined

  const window = needsWindowPart({ sockets, devices, env, ...(later.length === 0 ? {} : { later }) })
  // Taken before anything of the site is waited for, so that the first start that says the same is the one that has it.
  // The boot's Worker has the kernel alone and one program from one address, so a start that needs more takes one of its own.
  const early = window || placed !== undefined || archives.length > 0 || urls.length > 1
    ? undefined
    : takeEarly({ path, sha256, args: argv, env, cwd, pipes: extra.pipes ?? [], files: files.map((file) => ({ path: servedPathOf(file.path), sha256: file.sha256 })) })
  let kernel = early?.worker
  const kept = keptOf(urls, { sha256, sums })

  const refused = (why: string, code?: string): WireError => {
    const full = code === 'ENOMEM'
    const error = startError(request, new Refusal(why, full ? 'limit' : 'unavailable'), full ? code : 'ENOENT')
    const { message, orivonCode, errno, syscall } = error as Error & { orivonCode: string, errno: number, syscall: string }
    return { name: 'Error', message, code: full ? code : 'ENOENT', errno, syscall, path: command, spawnargs: args, orivonCode }
  }

  /** Not Node's: what of the start's files this page has read by now, for one that shows it. Nothing is told of what it holds already. */
  let loaded = 0
  const arrived: Arrived = (bytes) => {
    loaded += bytes
    const now = loaded
    // Apart from the read, which a listener that throws must not end.
    queueFromEventLoop(() => { if (!child.stopped) child.emit('loading', { loaded: now }) })
  }

  /** The Worker that will have the program makes the digests, from when its script runs: this thread has the page to serve, and the program to compile as it comes. */
  const digests = new Map<number, { readonly bytes: Uint8Array, readonly found: (sha256: string | Promise<string>) => void }>()
  let digester: Worker | undefined
  let digestsAsked = 0
  /** Made here from now on, those it still owed too: another start of the page may wait for the same program. */
  const digestsHere = (): void => {
    digester = undefined
    for (const [id, { bytes, found }] of digests) { digests.delete(id); found(digestHere(bytes)) }
  }
  const digest = async (bytes: Uint8Array): Promise<string> => {
    const by = digester
    if (by === undefined || !isShared(bytes)) return await digestHere(bytes)
    return await new Promise((resolve) => {
      const id = digestsAsked++
      digests.set(id, { bytes, found: resolve })
      by.postMessage({ type: 'digest', id, bytes })
    })
  }

  /** What a Worker of this page's own is handed; one the boot started has read it itself. */
  const read = async (): Promise<Read> => await readAll({ sha256, sums, url: urls, files, archives, gzip, gzipOnly }, command, kept, { digest, arrived })
  for (const each of kept.arriving ?? []) {
    each.heard.add(arrived)
    if (each.loaded > 0) arrived(each.loaded)
  }

  let used = false
  /** What was counted for this start, or will have been. */
  let counted: Promise<Resources> | undefined
  /** What was read for this start, until its Worker is told of it. */
  let own: Awaited<ReturnType<typeof read>> | undefined
  const letGo = (): void => { own = undefined }
  underWay.add(letGo)
  await launchHere(
    child,
    `child_process ${command}`,
    async () => {
      try {
        // Without it the page has no program to hand over, and says so before a Worker is made.
        const orivon = getOrivon()
        // Only where nothing of the program is held yet: a later start has its module, and would compile it anew. The Worker
        // reads the program as the server sends it, so one with a gzip copy is the page's to read.
        const byWorker = early === undefined && ahead === true && gzip === undefined && kept.bytes === undefined && kept.prepared === undefined
        // The Worker loads while the program is read: a tenth of a second that nobody waits for then.
        const script = { failed: false }
        const load = async (): Promise<void> => {
          await loadChildRuntime(true, window)
          const made = createChildWorker(`child_process ${command}`, true, window)
          made.onerror = (event) => {
            event.preventDefault?.()
            script.failed = true
            digestsHere()
          }
          made.onmessage = ({ data }: MessageEvent<FromWorker>) => {
            const digest = data.type === 'digest' ? digests.get(data.id) : undefined
            if (data.type !== 'digest' || digest === undefined) return
            digests.delete(data.id)
            digest.found(data.sha256 ?? digestHere(digest.bytes))
          }
          digester = made
          kernel = made
        }
        // Once the page has room for it.
        counted = familyResources(orivon, () => !child.stopped)
        const loading = kernel === undefined ? counted.then(load).catch(() => {}) : undefined
        let reads = early === undefined && !byWorker
        const [resources, started] = await Promise.all([counted, computerStarted(), reads ? read().then((all) => { own = all }) : undefined]).finally(async () => { await loading })
        // The app's source tree is virtual, so its folder is made before the program stands in it. A site with no grant
        // of its files starts all the same, and its file calls say so.
        if (cwd.startsWith(`${VIRTUAL_ROOT}/`)) await appFs().mkdir(cwd.slice(VIRTUAL_ROOT.length + 1), { recursive: true }).catch(() => {})
        // One whose script failed before the start listens to it, which it does once this is done: the one made below says so.
        if (script.failed) { (kernel as Worker | undefined)?.terminate(); kernel = undefined }
        // A taken Worker whose script has failed would never answer: this start goes anew, in a Worker of its own.
        if (early?.failed === true) {
          kernel?.terminate()
          rowUnused(early.resources)
          kernel = undefined
          reads = true
        }
        if (kernel === undefined) await loadChildRuntime(true, window)
        // Not yet, or let go of since, by a page that is there after all.
        if (reads) own ??= await read()
        const taken = own === undefined
        kernel ??= createChildWorker(`child_process ${command}`, true, window)
        // The Worker's address is a blob:, so it takes no path of the site.
        if (byWorker) {
          kernel.postMessage({
            type: 'prepare',
            url: oneOf(urls),
            files: served.map((file) => ({ url: oneOf(addressesOf(file.url as SiteAddress)), sha256: file.sha256, path: servedPathOf(file.path), ...(file.gzip === true ? { gzip: true as const } : {}) })),
            ...(archives.length === 0 ? {} : { archives: archives.map((archive) => ({ url: oneOf(addressesOf(archive.url)), sha256: archive.sha256, files: insideOf(archive), ...(archive.gzip === true ? { gzip: true as const } : {}) })) })
          })
        }
        const { prepared } = kept
        const [bytes, given, packed] = own ?? [undefined, [], []]
        const at = placed === undefined ? {} : { placed: true as const }
        const program = bytes === undefined
          ? { kind: 'threaded' as const, key: sha256, path, ...at }
          : { kind: 'threaded' as const, bytes, path, ...at, ...(prepared === undefined ? {} : { prepared }) }
        return {
          type: 'spawn',
          program,
          args: argv,
          env,
          preopens,
          ...extra,
          resources,
          started,
          ...(later.length === 0 ? {} : { later, ...(carriers.size === 0 ? {} : { packs: [...carriers.values()] }), ...(list === undefined ? {} : { ahead: list.map(servedPathOf) }) }),
          returnPrepared: prepared === undefined,
          files: given,
          ...(packed.length === 0 ? {} : { archives: packed }),
          ...(sockets === undefined ? {} : { sockets }),
          ...(devices === undefined ? {} : { devices }),
          ...(taken ? { filesAhead: true as const } : {})
        }
      } catch (error) {
        if ((error as { code?: unknown } | undefined)?.code === 'ENOMEM') throw startError(request, new Refusal((error as Error).message, 'limit'), 'ENOMEM')
        throw startError(request, error)
      }
    },
    {
      extraTransfer: [...(sockets ?? []), ...(devices ?? [])].map(({ port }) => port),
      createWorker: () => {
        used = true
        return watched(kernel as Worker, refused, (prepared) => { kept.prepared = prepared }, () => { rowUnused(early?.resources) })
      },
      readsPipe: true
    }
  )
  underWay.delete(letGo)
  letGo()
  // Ended before it was asked to run, or refused: a Worker that has the program would run on.
  if (!used) {
    digestsHere()
    // It may not have been counted yet where a file was refused first.
    const resources = await counted?.catch(() => undefined)
    if (kernel === undefined) rowUnused(resources)
    else if (early !== undefined && kernel === early.worker) {
      // It has the program running already, which ends with it.
      kernel.terminate()
      rowUnused(resources)
      rowEnds(early.resources)
    } else leavesUnused(kernel, resources?.tab)
  }
}
