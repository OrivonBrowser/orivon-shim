// What the threads of link-stress.test.ts do to one another's files, and what each of them checks as it goes. Every file
// here is written so that a look at it says whether it is whole: a document holds a slot for each thread and the lines
// threads append, and a thread knows which of its own writes were answered. `Notes` is what it tells the parent: only a
// change that was answered is told, so a thread killed in the middle of one owes nothing.

export type LinkFs = typeof import('../../fs.js')

/** The calls of `fs` the loops make, in one family: a synchronous one runs in a promise that is settled when it returns. */
export interface Calls {
  readonly link: (from: string, to: string) => Promise<void>
  readonly symlink: (target: string, path: string) => Promise<void>
  readonly unlink: (path: string) => Promise<void>
  readonly rename: (from: string, to: string) => Promise<void>
  readonly rmTree: (path: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly read: (path: string) => Promise<string>
  readonly write: (path: string, text: string) => Promise<void>
  readonly append: (path: string, text: string) => Promise<void>
  /** Writes `text` at `position` of a file that must exist. */
  readonly patch: (path: string, position: number, text: string) => Promise<void>
  readonly links: (path: string) => Promise<number>
  readonly copy: (from: string, to: string) => Promise<void>
  readonly truncate: (path: string, length: number) => Promise<void>
}

export function callsOf (fs: LinkFs, blocking: boolean): Calls {
  const p = fs.promises
  if (blocking) {
    return {
      link: async (from, to) => { fs.linkSync(from, to) },
      symlink: async (target, path) => { fs.symlinkSync(target, path) },
      unlink: async (path) => { fs.unlinkSync(path) },
      rename: async (from, to) => { fs.renameSync(from, to) },
      rmTree: async (path) => { fs.rmSync(path, { recursive: true, force: true }) },
      mkdir: async (path) => { fs.mkdirSync(path, { recursive: true }) },
      read: async (path) => String(fs.readFileSync(path, 'utf8')),
      write: async (path, text) => { fs.writeFileSync(path, text) },
      append: async (path, text) => { fs.appendFileSync(path, text) },
      patch: async (path, position, text) => {
        const fd = fs.openSync(path, 'r+')
        try { fs.writeSync(fd, text, position) } finally { fs.closeSync(fd) }
      },
      links: async (path) => Number(fs.statSync(path)?.nlink),
      copy: async (from, to) => { fs.copyFileSync(from, to) },
      truncate: async (path, length) => { fs.truncateSync(path, length) }
    }
  }
  return {
    link: async (from, to) => { await p.link(from, to) },
    symlink: async (target, path) => { await p.symlink(target, path) },
    unlink: async (path) => { await p.unlink(path) },
    rename: async (from, to) => { await p.rename(from, to) },
    rmTree: async (path) => { await p.rm(path, { recursive: true, force: true }) },
    mkdir: async (path) => { await p.mkdir(path, { recursive: true }) },
    read: async (path) => String(await p.readFile(path, 'utf8')),
    write: async (path, text) => { await p.writeFile(path, text) },
    append: async (path, text) => { await p.appendFile(path, text) },
    patch: async (path, position, text) => {
      const handle = await p.open(path, 'r+')
      try { await handle.write(text, position) } finally { await handle.close() }
    },
    links: async (path) => Number((await p.stat(path)).nlink),
    copy: async (from, to) => { await p.copyFile(from, to) },
    truncate: async (path, length) => { await p.truncate(path, length) }
  }
}

export const DOCS = 3
/** The names of a document that come and go. `w` is never touched but to write through it, `keep-a` and `keep-b` are one name that is renamed back and forth. */
const LOOSE = ['x0', 'x1', 'x2']
export const SLOTS = 16
const SLOT = 12
const HEAD = 8
/** Where the appended lines of a document start. */
export const BODY = HEAD + SLOTS * SLOT
export const CLAIM_MS = 250

export const doc = (index: number, name: string): string => `doc${String(index)}/${name}`
export const headOf = (index: number): string => `doc ${String(index).padEnd(HEAD - 5)}\n`
export const freshDoc = (index: number): string => headOf(index) + `${'0'.padStart(SLOT - 1)}\n`.repeat(SLOTS)
const slotText = (value: number): string => `${String(value).padStart(SLOT - 1)}\n`
export const slotOf = (text: string, slot: number): number => Number(text.slice(HEAD + slot * SLOT, HEAD + (slot + 1) * SLOT))

/** What is told of a thread: an answered append (`line`), slot write, whole write, claim of a name, private name, or what went wrong. */
export type Note =
  | { readonly line: string, readonly doc: number }
  | { readonly slot: number, readonly doc: number, readonly value: number }
  | { readonly whole: number, readonly value: number }
  | { readonly claimed: string, readonly by: string }
  | { readonly own: string, readonly text: string | null }
  | { readonly wrong: string }
  | { readonly did: Readonly<Record<string, number>> }

export interface Thread {
  /** The thread's name, new for each one that is started, and its slot in the documents, taken over from the one it replaces. */
  readonly id: string
  readonly slot: number
  readonly until: number
  /** One word that holds the number of the thread inside the section the lock file guards, and 0 while nobody is. */
  readonly inside: Int32Array
  readonly number: number
  /** What the slot's thread before this one was answered. */
  readonly slots: readonly number[]
  readonly whole: number
  /** The documents start with one name each on a site that made no hard link yet, and the thread told `first` makes the other. */
  readonly cold?: 'first' | 'later'
}

const code = (error: unknown): string => String((error as { code?: unknown }).code ?? error)
const pick = <T>(from: readonly T[]): T => from[Math.floor(Math.random() * from.length)] as T

export async function stress (calls: Calls, thread: Thread, tell: (note: Note) => void): Promise<void> {
  const { id, slot, until, inside, number } = thread
  const slots = [...thread.slots]
  let whole = thread.whole
  const mine: string[][] = Array.from({ length: DOCS }, () => [])
  const own = new Map<string, string>()
  const did: Record<string, number> = {}
  let counter = 0
  const wrong = (what: string): void => { tell({ wrong: `${id}: ${what}` }) }
  // Told as it goes, a few at a time: a thread that is killed tells nothing more.
  let untold = 0
  const tellDid = (): void => {
    tell({ did: { ...did } })
    for (const what of Object.keys(did)) delete did[what]
    untold = 0
  }

  /** The call's outcome: `ok`, or its code; one that is not among `expected` is wrong. */
  const outcome = async (what: string, run: () => Promise<unknown>, expected: readonly string[]): Promise<string> => {
    let came = 'ok'
    try { await run() } catch (error) { came = code(error) }
    did[`${what} ${came}`] = (did[`${what} ${came}`] ?? 0) + 1
    if (++untold >= 8) tellDid()
    if (came !== 'ok' && !expected.includes(came)) wrong(`${what}: ${came}`)
    return came
  }

  /** A document read through `name`: the header, this thread's slot and all of its answered lines are in it. */
  const check = (index: number, name: string, text: string): void => {
    const before = slots[index] as number
    if (!text.startsWith(headOf(index))) wrong(`${doc(index, name)} holds ${JSON.stringify(text.slice(0, 40))} (${String(text.length)} bytes)`)
    else if (slotOf(text, slot) < before) wrong(`${doc(index, name)} lost a slot write: ${String(slotOf(text, slot))} < ${String(before)}`)
    else {
      const lines = new Set(text.slice(BODY).split('\n'))
      const missing = (mine[index] as string[]).filter((line) => !lines.has(line))
      if (missing.length > 0) wrong(`${doc(index, name)} lost ${String(missing.length)} appended lines`)
    }
  }

  const read = async (index: number, name: string): Promise<string> => {
    let text = ''
    const came = await outcome(`read ${name.slice(0, 1)}`, async () => { text = await calls.read(doc(index, name)) }, name === 'w' ? [] : ['ENOENT'])
    if (came === 'ok') check(index, name, text)
    return came
  }

  const ACTS: Record<string, () => Promise<unknown>> = {
    link: async () => {
      const index = Math.floor(Math.random() * DOCS)
      await outcome('link', async () => { await calls.link(doc(index, pick(['w', 'w', 'keep-a', 'keep-b', ...LOOSE])), doc(index, pick(LOOSE))) }, ['EEXIST', 'ENOENT'])
    },
    unlink: async () => { await outcome('unlink', async () => { await calls.unlink(doc(Math.floor(Math.random() * DOCS), pick(LOOSE))) }, ['ENOENT']) },
    rename: async () => {
      const index = Math.floor(Math.random() * DOCS)
      await outcome('rename', async () => { await calls.rename(doc(index, pick(LOOSE)), doc(index, pick(LOOSE))) }, ['ENOENT'])
    },
    renameKept: async () => {
      const index = Math.floor(Math.random() * DOCS)
      const [from, to] = pick([['keep-a', 'keep-b'], ['keep-b', 'keep-a']])  as [string, string]
      await outcome('rename kept', async () => { await calls.rename(doc(index, from), doc(index, to)) }, ['ENOENT'])
    },
    read: async () => { await read(Math.floor(Math.random() * DOCS), pick(['w', ...LOOSE])) },
    readKept: async () => {
      const index = Math.floor(Math.random() * DOCS)
      for (let tries = 0; tries < 60; tries++) {
        if (await read(index, 'keep-a') === 'ok' || await read(index, 'keep-b') === 'ok') return
      }
      if (thread.cold === undefined) wrong(`${doc(index, 'keep-a')} and keep-b are both gone`)
    },
    append: async () => {
      const index = Math.floor(Math.random() * DOCS)
      const line = `${id}-${String(counter++)}`
      if (await outcome('append', async () => { await calls.append(doc(index, 'w'), `${line}\n`) }, []) !== 'ok') return
      mine[index]?.push(line)
      tell({ line, doc: index })
    },
    patch: async () => {
      const index = Math.floor(Math.random() * DOCS)
      const value = (slots[index] as number) + 1
      if (await outcome('patch', async () => { await calls.patch(doc(index, pick(['w', 'keep-a', 'keep-b', ...LOOSE])), HEAD + slot * SLOT, slotText(value)) }, ['ENOENT']) !== 'ok') return
      slots[index] = value
      tell({ slot, doc: index, value })
    },
    // One thread writes the whole of its own file, the others link it, rename its names and remove them.
    whole: async () => {
      const value = whole + 1
      if (await outcome('whole', async () => { await calls.write(`whole${String(slot)}/w`, `${String(value)} ${'y'.repeat(200)}\n`) }, []) !== 'ok') return
      whole = value
      tell({ whole: slot, value })
      let text = ''
      if (await outcome('whole read', async () => { text = await calls.read(`whole${String(slot)}/w`) }, []) === 'ok' && !text.startsWith(`${String(value)} `)) wrong(`whole${String(slot)}/w is ${text.slice(0, 12)}, not ${String(value)}`)
    },
    // The same by a copy over it and a truncate of it. Neither is one step, in Node either, so not where threads are killed.
    wholeCopied: async () => {
      if (thread.cold === undefined) return
      const value = whole + 1
      const text = `${String(value)} ${'y'.repeat(200)}\n`
      const from = `own/${id}.src`
      const at = `whole${String(slot)}/w`
      if (await outcome('whole source', async () => { await calls.write(from, `${text}more`) }, []) !== 'ok') return
      if (await outcome('whole copy', async () => { await calls.copy(from, at) }, []) !== 'ok') return
      if (await outcome('whole truncate', async () => { await calls.truncate(at, text.length) }, []) !== 'ok') return
      whole = value
      tell({ whole: slot, value })
      let held = ''
      if (await outcome('whole read', async () => { held = await calls.read(at) }, []) === 'ok' && held !== text) wrong(`${at} is ${held.slice(0, 12)} (${String(held.length)}) after a copy and a truncate, not ${String(value)}`)
    },
    wholeLink: async () => {
      const at = `whole${String(Math.floor(Math.random() * 6))}`
      await outcome('whole link', async () => { await calls.link(`${at}/w`, `${at}/${pick(LOOSE)}`) }, ['EEXIST', 'ENOENT'])
    },
    wholeUnlink: async () => { await outcome('whole unlink', async () => { await calls.unlink(`whole${String(Math.floor(Math.random() * 6))}/${pick(LOOSE)}`) }, ['ENOENT']) },
    // Every thread goes for the same name: one of them makes it.
    claim: async () => {
      const name = `claims/${String(Math.floor(Date.now() / CLAIM_MS))}`
      const symbolic = Math.random() < 0.3
      const came = await outcome('claim', async () => {
        if (symbolic) await calls.symlink(`by ${id}`, name)
        else await calls.link(`mine/${id}`, name)
      }, ['EEXIST'])
      if (came === 'ok') tell({ claimed: name, by: id })
    },
    // The lock file: link(mine, lock) lets one in.
    lock: async () => {
      if (await outcome('lock', async () => { await calls.link(`mine/${id}`, 'lock') }, ['EEXIST']) !== 'ok') return
      const there = Atomics.compareExchange(inside, 0, 0, number)
      if (there !== 0) wrong(`the lock was given to this one while ${String(there)} had it`)
      const holder = await calls.read('lock').catch((error: unknown) => code(error))
      if (holder !== id) wrong(`the lock this one holds says ${holder}`)
      if (Atomics.compareExchange(inside, 0, number, 0) !== number) wrong('somebody else had the lock beside this one')
      await outcome('unlock', async () => { await calls.unlink('lock') }, [])
    },
    // Names nobody else touches: they are there until this thread takes them away.
    own: async () => {
      const [name] = own.keys()
      if (name !== undefined && (own.size > 6 || Math.random() < 0.4)) {
        const text = own.get(name) as string
        let held = ''
        if (await outcome('own read', async () => { held = await calls.read(name) }, []) === 'ok' && held !== text) wrong(`${name} holds ${JSON.stringify(held.slice(0, 30))}, not ${text}`)
        own.delete(name)
        tell({ own: name, text: null })
        await outcome('own unlink', async () => { await calls.unlink(name) }, [])
        return
      }
      const at = `own/${id}-${String(counter++)}`
      const text = `text of ${at}`
      if (await outcome('own write', async () => { await calls.write(`${at}.tmp`, text) }, []) !== 'ok') return
      if (await outcome('own link', async () => { await calls.link(`${at}.tmp`, at) }, []) !== 'ok') return
      own.set(at, text)
      tell({ own: at, text })
      await outcome('own unlink', async () => { await calls.unlink(`${at}.tmp`) }, [])
    },
    // A folder with a name in it moves and goes, the bytes stay under the name outside it.
    tree: async () => {
      const at = `trees/${id}-${String(counter++)}`
      const kept = `own/${id}-${String(counter++)}`
      const text = `text of ${kept}`
      if (await outcome('tree mkdir', async () => { await calls.mkdir(at) }, []) !== 'ok') return
      if (await outcome('tree write', async () => { await calls.write(`${at}/in`, text) }, []) !== 'ok') return
      if (await outcome('tree link', async () => { await calls.link(`${at}/in`, kept) }, []) !== 'ok') return
      own.set(kept, text)
      tell({ own: kept, text })
      if (await outcome('tree rename', async () => { await calls.rename(at, `${at}-moved`) }, []) !== 'ok') return
      let held = ''
      if (await outcome('tree read', async () => { held = await calls.read(`${at}-moved/in`) }, []) === 'ok' && held !== text) wrong(`${at}-moved/in holds ${JSON.stringify(held.slice(0, 30))}`)
      await outcome('tree rm', async () => { await calls.rmTree(`${at}-moved`) }, [])
      if (await outcome('tree kept', async () => { held = await calls.read(kept) }, []) === 'ok' && held !== text) wrong(`${kept} holds ${JSON.stringify(held.slice(0, 30))} after rm -r of the folder with its other name`)
    }
  }

  await outcome('mine', async () => { await calls.write(`mine/${id}`, id) }, [])
  if (thread.cold === 'first') {
    for (let index = 0; index < DOCS; index++) await outcome('first link', async () => { await calls.link(doc(index, 'w'), doc(index, 'keep-a')) }, [])
  }
  const acts = Object.values(ACTS)
  while (Date.now() < until) await pick(acts)()
  tellDid()
}
