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

const enum Total { MostPages = 0, MostMaps = 1, Pages = 2, Maps = 3, Left = 4, Told = 5, Starts = 6, Ending = 7, Collecting = 8, Kept = 9, MostKept = 10, New = 11 }
const TOTALS = 12
/** `Leaves`: the mappings that stay when what the row counts is gone. `Ending`: Workers that were told to end and are not gone. `Under`: the forked child or thread that made the start, by its id. `Kept`: the pages that stay the renderer's, of which there are as many as there ever were at once.
 * `Promised`: the pages held for the start's first program, which that program's Worker and memory are then counted in place of. `New`: what is counted only until it is known how much a program takes, those included. */
const enum Field { Used = 0, Pages = 1, Maps = 2, Leaves = 3, Ending = 4, Under = 5, Kept = 6, Promised = 7, New = 8 }
const ROW = 9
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

  /**
   * Holds the room of a start's first program, or answers false where there is none. Without it many that start at once would each be let
   * begin, and find when they come to it that the others have taken what their program needs.
   */
  promise (): boolean {
    const words = this.#words
    if (words === undefined) return true
    const pages = WORKER.pages + NEW_PAGES
    this.#add(pages, 0, 0)
    this.provisional(pages)
    Atomics.add(words, this.#row + Field.Promised, pages)
    if (this.#full(WORKER.maps) === undefined) { this.#keep(); return true }
    this.provisional(-this.#redeem(pages, 0))
    return false
  }

  /** Up to `most` of what was promised is not held any more, for it is counted as what it is; `leave` of it stays. Answers how much it was, which is still told as provisional. */
  #redeem (most: number, leave: number): number {
    const words = this.#words as Int32Array
    const at = this.#row + Field.Promised
    for (let promised = Atomics.load(words, at); promised > leave;) {
      const pages = Math.min(most, promised - leave)
      const found = Atomics.compareExchange(words, at, promised, promised - pages)
      if (found === promised) {
        this.#add(-pages, 0, 0)
        return pages
      }
      promised = found
    }
    return 0
  }

  /** The first program is counted itself from now on, or there will be none. Answers how much was held for it, which whoever counts the program has told as provisional until now. */
  kept (): number {
    return this.#words === undefined ? 0 : this.#redeem(Infinity, 0)
  }

  /** So many pages more, or fewer, of those counted are there only until it is known what a program takes. */
  provisional (pages: number): void {
    const words = this.#words
    if (words === undefined || pages === 0) return
    Atomics.add(words, Total.New, pages)
    Atomics.add(words, this.#row + Field.New, pages)
  }

  /** Counts one more of `cost`, or answers false where the page has no room for it. */
  take (cost: Cost): boolean {
    if (this.#words === undefined) return true
    // The first Worker of a start was promised to it: it is not asked for again, when others may be trying for the same room.
    const promised = this.#redeem(cost.pages, NEW_PAGES)
    this.provisional(-promised)
    this.#add(cost.pages, cost.maps, cost.left, cost.kept)
    if (promised === cost.pages) { this.#keep(); return true }
    const full = this.#full(0, cost.part)
    if (full === undefined) { this.#keep(); return true }
    this.give(cost, 1, false)
    this.refused(full)
    return false
  }

  /** Counts one more, which is there already; `made` is false for one that may yet be refused, and then leaves nothing. */
  add ({ pages, maps, left, kept }: Cost, made = true): void {
    if (this.#words === undefined) return
    this.#add(pages, maps, left, kept)
    if (made) this.#keep()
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

  /** What finds no room now may find some in a moment: programs are ending, or have begun and are counted larger than most are. */
  get soon (): boolean {
    const words = this.#words
    return words !== undefined && (Atomics.load(words, Total.Ending) > 0 || Atomics.load(words, Total.New) > 0)
  }

  /**
   * Asked each time before something is tried: whether it is worth another look if it finds no room. Asked after it, what came free in between
   * would be taken for nothing to wait for. Not for longer than `ROOM_MS` once nothing comes or goes any more.
   */
  patience (): () => boolean {
    const began = Date.now()
    let last = began
    let seen: string | undefined
    return () => {
      const words = this.#words
      if (words === undefined || !this.soon) return false
      const now = Date.now()
      const stands = `${String(Atomics.load(words, Total.Ending))} ${String(Atomics.load(words, Total.New))}`
      if (stands !== seen) { seen = stands; last = now }
      return now - last < ROOM_MS && now - began < MOST_ROOM_MS
    }
  }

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

  /** Whether a thread and `pages` for it have room, which a start's first program was promised. */
  admits (pages: number): boolean {
    const words = this.#words
    if (words === undefined) return true
    const promised = Atomics.load(words, this.#row + Field.Promised)
    return promised >= pages || (this.#full(WORKER.maps) !== 'mappings' && this.room + promised >= pages + WORKER.pages)
  }

  /** The pages that are left; none is the most there can be. */
  get room (): number {
    const words = this.#words
    return words === undefined ? Infinity : Math.max(0, (words[Total.MostPages] as number) - this.#pages)
  }

  /** Few enough mappings are taken for some to be left behind by stacks that go only to give their memory back. */
  get roomy (): boolean {
    const words = this.#words
    return words === undefined || (Atomics.load(words, Total.Maps) + Atomics.load(words, Total.Left) / PARTS) * 4 < (words[Total.MostMaps] as number)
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
export function tabForStart (deviceMemory?: number, made = true): Tab | undefined {
  return rowFor((globalThis as unknown as Realm)[UNDER] === undefined ? KERNEL : REALM, deviceMemory, made)
}

/** How long a start waits for the room of programs that are ending or have just begun while none of them gets any further, how long while they do, and between two looks. */
const ROOM_MS = 12_000
const MOST_ROOM_MS = 60_000
/** What a program that has just begun is counted at, whatever it begins with (kernel/holdings.ts). */
export const NEW_PAGES = 1024
const LOOK_MS = 50

/** The same with the room of one more program and its first thread, which is held for it; fails as Linux does where it has none. `wanted`: false once nobody asks for the start any more, which then waits no longer. */
export async function tabWithRoom (wanted: () => boolean = () => true): Promise<Tab | undefined> {
  const block = (globalThis as unknown as Realm)[TAB]
  // Looks at the whole page alone, and counts nothing.
  const page = new TabShare(block === undefined ? undefined : { block, row: 0, id: 0 })
  const worthIt = page.patience()
  for (;;) {
    if (!wanted()) throw new Error('the start was given up')
    const again = worthIt()
    // Counted only where it looks as if it fits: what is counted for a moment stands in the way of others.
    if (page.room >= NEW_PAGES + WORKER.pages) {
      const tab = tabForStart(undefined, false)
      if (tab === undefined || new TabShare(tab).promise()) return tab
      letGo(tab, false)
    }
    if (!again) {
      page.refused()
      throw Object.assign(new Error('the program cannot be started: there is no memory left for another one'), { code: 'ENOMEM', errno: -12 })
    }
    await new Promise((resolve) => { setTimeout(resolve, LOOK_MS) })
  }
}

function rowFor (cost: Cost, deviceMemory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory, made = true): Tab | undefined {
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
    new TabShare(tab).add(cost, made)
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
  Atomics.sub(words, Total.New, Atomics.exchange(words, at + Field.New, 0))
  Atomics.store(words, at + Field.Promised, 0)
  Atomics.store(words, at + Field.Under, 0)
  Atomics.store(words, at + Field.Used, 0)
  for (let other = 0; other < ROWS - 1; other++) {
    const under = TOTALS + other * ROW
    if (Atomics.load(words, under + Field.Under) === id) letGo({ block, row: other, id: Atomics.load(words, under + Field.Used) })
  }
}
