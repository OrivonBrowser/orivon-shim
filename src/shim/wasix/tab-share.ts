// What all the programs of one page hold of what its renderer can hold, counted in one shared block, so that a start that would
// pass a safe share fails with an errno: past the real end the engine finds no memory for itself and the tab is gone without a word.
//
// Two things end a renderer. Chromium's sandbox gives it so much private memory, by the computer's: every page that is mapped
// counts, touched or not, so a waiting call's stack counts whole. And the system gives a process 65,530 mappings; the engine
// leaves one behind for each stack it lets go of, for as long as the renderer lives.
//
// The page makes the block and gives each start a row of it (`Tab`). Who takes something adds it to the totals and to the row, so
// what a program held is given back whole where its Workers were ended before they could say so. A host that is not a page has no block and no bound.

/** The unit of memory here: a page of WebAssembly, 64 KiB. */
const PAGES_PER_GB = 16_384

/** What one of each takes: pages of private memory, mappings while it is there, and what it leaves of them, in parts of one (`PARTS`); `kept`, how many of the pages the renderer never gives back, though the next Workers have them again; `part` of all there is may be so taken. Measured in Electron 44. */
export interface Cost { readonly pages: number, readonly maps: number, readonly left: number, readonly kept?: number, readonly part?: number }
/** The stack of a call that waits in WebAssembly. A program that makes as many as it gets leaves room for threads and other programs. */
export const STACK: Cost = { pages: 17, maps: 3, left: 8, part: 0.85 }
/** The Worker of a program's kernel, which holds its script and what the kernel remembers of files and programs. */
export const KERNEL: Cost = { pages: 560, maps: 40, left: 4, kept: 200 }
/** A Worker that holds the whole runtime: a forked child's, a thread's of JavaScript, and the kernel's of a program that one of those starts. */
export const REALM: Cost = { pages: 1700, maps: 170, left: 8, kept: 900 }
/** A Worker: 17 MB while its thread starts or works the engine hard, 13 once it waits; 8 of them are its thread's own stack. */
export const WORKER: Cost = { pages: 272, maps: 32, left: 2, kept: 50 }

/** A Worker leaves a mapping now and then: of 670 that ended 40 stayed, and at most one in four whatever they ran. Every stack leaves one. */
const PARTS = 8

const enum Total { MostPages = 0, MostMaps = 1, Pages = 2, Maps = 3, Left = 4, Told = 5, Starts = 6, Ending = 7, Collecting = 8, Kept = 9, MostKept = 10 }
const TOTALS = 11
/** `Leaves`: the mappings that stay when what the row counts is gone. `Ending`: Workers that were told to end and are not gone. `Under`: the forked child or thread that made the start, by its id. `Kept`: the pages that stay the renderer's, of which there are as many as there ever were at once. */
const enum Field { Used = 0, Pages = 1, Maps = 2, Leaves = 3, Ending = 4, Under = 5, Kept = 6 }
const ROW = 7
const ROWS = 1024

/** One start's part of a page's block, as it is sent to the start's Workers; `id` tells it from the next that has the row. */
export interface Tab { readonly block: SharedArrayBuffer, readonly row: number, readonly id: number }

const LIMITS_TOLD = { memory: 1, mappings: 2 } as const
const WHAT: Readonly<Record<keyof typeof LIMITS_TOLD, string>> = {
  memory: 'memory: a tab whose programs and threads take more of it than its sandbox allows is ended. Fewer programs or threads at once leave room',
  mappings: 'mappings: each call that waited at the same time as many others leaves one for as long as the tab lives, and a tab with 65,530 of them is ended. A tab opened anew has them all again'
}

export class TabShare {
  readonly #words: Int32Array | undefined
  readonly #row: number

  constructor (tab?: Tab) {
    this.#words = tab === undefined ? undefined : new Int32Array(tab.block)
    this.#row = tab === undefined ? 0 : TOTALS + tab.row * ROW
  }

  /** Whether anything is counted. */
  get bounded (): boolean { return this.#words !== undefined }

  #add (pages: number, maps: number, leaves: number, kept = 0): void {
    const words = this.#words as Int32Array
    Atomics.add(words, Total.Pages, pages)
    Atomics.add(words, Total.Maps, maps)
    Atomics.add(words, this.#row + Field.Pages, pages)
    Atomics.add(words, this.#row + Field.Maps, maps)
    Atomics.add(words, this.#row + Field.Leaves, leaves)
    Atomics.add(words, Total.Kept, kept)
    Atomics.add(words, this.#row + Field.Kept, kept)
  }

  /** What is there now is there to stay. */
  #keep (): void {
    const words = this.#words as Int32Array
    const now = Atomics.load(words, Total.Kept)
    for (let most = Atomics.load(words, Total.MostKept); most < now;) {
      const found = Atomics.compareExchange(words, Total.MostKept, most, now)
      if (found === most) return
      most = found
    }
  }

  /** The pages taken, with those of Workers that are gone and that the renderer has still. */
  get #pages (): number {
    const words = this.#words as Int32Array
    return Atomics.load(words, Total.Pages) + Math.max(0, Atomics.load(words, Total.MostKept) - Atomics.load(words, Total.Kept))
  }

  #full (maps = 0, part = 1): keyof typeof LIMITS_TOLD | undefined {
    const words = this.#words as Int32Array
    if (Atomics.load(words, Total.Maps) + Atomics.load(words, Total.Left) / PARTS + maps > part * (words[Total.MostMaps] as number)) return 'mappings'
    return this.#pages > part * (words[Total.MostPages] as number) ? 'memory' : undefined
  }

  /** Counts one more of `cost`, or answers false where the page has no room for it. */
  take (cost: Cost): boolean {
    if (this.#words === undefined) return true
    this.#add(cost.pages, cost.maps, cost.left, cost.kept)
    const full = this.#full(0, cost.part)
    if (full === undefined) { this.#keep(); return true }
    this.give(cost, 1, false)
    this.refused(full)
    return false
  }

  /** Counts one more, which is there already. */
  add ({ pages, maps, left, kept }: Cost): void {
    if (this.#words === undefined) return
    this.#add(pages, maps, left, kept)
    this.#keep()
  }

  /** Something was refused for want of `what`: the console is told once a page. */
  refused (what: keyof typeof LIMITS_TOLD = 'memory'): void {
    const words = this.#words
    if (words === undefined || (Atomics.or(words, Total.Told, LIMITS_TOLD[what]) & LIMITS_TOLD[what]) !== 0) return
    console.warn(`orivon WASIX host: the programs of this page may hold no more ${WHAT[what]}`)
  }

  /** `count` of them are gone; `leaves` is false for what was counted and never made. */
  give ({ pages, maps, left, kept = 0 }: Cost, count = 1, leaves = true): void {
    if (this.#words === undefined || count === 0) return
    this.#add(-pages * count, -maps * count, -left * count, -kept * count)
    if (leaves) Atomics.add(this.#words, Total.Left, left * count)
  }

  /** So many Workers more, or fewer, are about to be gone, with what they are counted for. */
  ending (count: number): void {
    const words = this.#words
    if (words === undefined) return
    Atomics.add(words, Total.Ending, count)
    Atomics.add(words, this.#row + Field.Ending, count)
  }

  /** A start that finds no room now may find some in a moment. */
  get soon (): boolean { return this.#words !== undefined && Atomics.load(this.#words, Total.Ending) > 0 }

  /**
   * Runs `work` with `pages` more taken for its length, or answers false where they and what others take so do not fit. Apart from the rest:
   * a program that starts meanwhile is not refused for what is gone in a moment.
   */
  briefly (pages: number, work: () => void): boolean {
    const words = this.#words
    if (words === undefined) { work(); return true }
    try {
      if (Atomics.add(words, Total.Collecting, pages) + pages > this.room) return false
      work()
      return true
    } finally {
      Atomics.sub(words, Total.Collecting, pages)
    }
  }

  /** What is there already is `pages` larger, or smaller. */
  resize (pages: number): void {
    if (this.#words !== undefined && pages !== 0) this.#add(pages, 0, 0)
  }

  /** Whether a thread and `pages` for it have room. */
  admits (pages: number): boolean {
    return this.#words === undefined || (this.#full(WORKER.maps) !== 'mappings' && this.room >= pages + WORKER.pages)
  }

  /** The pages that are left; none is the most there can be. */
  get room (): number {
    const words = this.#words
    return words === undefined ? Infinity : Math.max(0, (words[Total.MostPages] as number) - this.#pages)
  }

  /** More than half of either is taken: what is only kept because it may be of use again goes. */
  get tight (): boolean {
    const words = this.#words
    return words !== undefined && (this.#pages * 2 > (words[Total.MostPages] as number) || Atomics.load(words, Total.Maps) * 2 > (words[Total.MostMaps] as number))
  }
}

/** What the sandbox leaves a page's programs, in pages, by the gigabytes the computer has. */
function mostPages (deviceMemory: number): number {
  // Chromium allows a renderer 8 GiB, and 16 on a computer with more than that. A browser says the nearest power of two, so 16 may be
  // less than 16. A page and the engine take some 700 MB of it; the rest is for what a
  // compilation or a collection takes at once, and for programs that grow between two looks at them (kernel/holdings.ts).
  const allowed = deviceMemory > 16 ? 16 : 8
  return (allowed - 2) * PAGES_PER_GB
}

/** The most Workers a page has room for with nothing else in it. */
export const mostWorkers = (deviceMemory: number): number => Math.floor(mostPages(deviceMemory) / WORKER.pages)

/** Of 65,530: a page has some 3,000, and those of the files, the memories and what is allocated by the engine itself are not counted. */
const MOST_MAPPINGS = 52_000

const TAB = Symbol.for('orivon.wasix.tab')
const UNDER = Symbol.for('orivon.wasix.tab.under')
interface Realm { [TAB]?: SharedArrayBuffer | undefined, [UNDER]?: number | undefined }

/** In a forked child or a thread: `tab` is the row its maker has for it (`tabForRealm`), whose block it counts what it starts in. */
export function startsUnder (tab: Tab | undefined): void {
  if (tab === undefined) return
  const realm = globalThis as unknown as Realm
  realm[TAB] = tab.block
  realm[UNDER] = tab.id
}

/** A row for a forked child or a thread of JavaScript. Letting it go lets go of all that was started under it, which ended with it. */
export const tabForRealm = (): Tab | undefined => rowFor(REALM, undefined)

/** A row of this page's block for one start, which `letGo` gives back; none where the page can share no memory. */
export function tabForStart (deviceMemory?: number): Tab | undefined {
  return rowFor((globalThis as unknown as Realm)[UNDER] === undefined ? KERNEL : REALM, deviceMemory)
}

/** How long a start waits for the room of programs that are ending, and between two looks. */
const ROOM_MS = 12_000
/** What a program that has just begun is counted at, whatever it begins with (kernel/holdings.ts). */
export const NEW_PAGES = 1024
const LOOK_MS = 50

/** The same, where the page has room for the kernel of one more program and its first thread; fails as Linux does where it has none. */
export async function tabWithRoom (): Promise<Tab | undefined> {
  for (const began = Date.now(); ;) {
    const tab = tabForStart()
    if (tab === undefined) return undefined
    const share = new TabShare(tab)
    if (share.admits(NEW_PAGES)) return tab
    letGo(tab, false)
    if (!share.soon || Date.now() - began > ROOM_MS) {
      share.refused()
      throw Object.assign(new Error('the program cannot be started: there is no memory left for another one'), { code: 'ENOMEM', errno: -12 })
    }
    await new Promise((resolve) => { setTimeout(resolve, LOOK_MS) })
  }
}

function rowFor (cost: Cost, deviceMemory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory): Tab | undefined {
  if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== true) return undefined
  const realm = globalThis as unknown as Realm
  let block = realm[TAB]
  if (block === undefined) {
    // Held by the realm, not this module: a page may have the shim in several bundles.
    block = realm[TAB] = new SharedArrayBuffer((TOTALS + ROWS * ROW) * Int32Array.BYTES_PER_ELEMENT)
    const words = new Int32Array(block)
    words[Total.MostPages] = mostPages(deviceMemory ?? 8)
    words[Total.MostMaps] = MOST_MAPPINGS
  }
  const words = new Int32Array(block)
  const id = Atomics.add(words, Total.Starts, 1) + 1
  for (let row = 0; row < ROWS - 1; row++) {
    if (Atomics.compareExchange(words, TOTALS + row * ROW + Field.Used, 0, id) !== 0) continue
    Atomics.store(words, TOTALS + row * ROW + Field.Under, realm[UNDER] ?? 0)
    const tab = { block, row, id }
    new TabShare(tab).add(cost)
    return tab
  }
  // More starts than rows share the last, which is never given back.
  return { block, row: ROWS - 1, id }
}

/** The start is over, and its Workers are told to end: `letGo` comes when they are gone. */
export function ends (tab: Tab): void {
  if (tab.row !== ROWS - 1 && Atomics.load(new Int32Array(tab.block), TOTALS + tab.row * ROW + Field.Used) === tab.id) new TabShare(tab).ending(1)
}

/** The start is over and its Workers are gone: what is still counted for it is not there any more. Said twice, the second does nothing.
 * `made` is false for one that never had a Worker, which leaves nothing. */
export function letGo ({ block, row, id }: Tab, made = true): void {
  if (row === ROWS - 1) return
  const words = new Int32Array(block)
  const at = TOTALS + row * ROW
  if (Atomics.load(words, at + Field.Used) !== id) return
  Atomics.sub(words, Total.Pages, Atomics.exchange(words, at + Field.Pages, 0))
  Atomics.sub(words, Total.Maps, Atomics.exchange(words, at + Field.Maps, 0))
  Atomics.sub(words, Total.Kept, Atomics.exchange(words, at + Field.Kept, 0))
  const leaves = Atomics.exchange(words, at + Field.Leaves, 0)
  if (made) Atomics.add(words, Total.Left, leaves)
  Atomics.sub(words, Total.Ending, Atomics.exchange(words, at + Field.Ending, 0))
  Atomics.store(words, at + Field.Under, 0)
  Atomics.store(words, at + Field.Used, 0)
  for (let other = 0; other < ROWS - 1; other++) {
    const under = TOTALS + other * ROW
    if (Atomics.load(words, under + Field.Under) === id) letGo({ block, row: other, id: Atomics.load(words, under + Field.Used) })
  }
}
