// Runs the threads of link-stress.test.ts for a while in two tabs, kills one or a whole tab now and then and starts another
// in its place, and says afterwards what is wrong: what a thread saw, and what a realm that starts then finds.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { BODY, DOCS, doc, freshDoc, slotOf, type LinkFs, type Note } from './link-stress-loops.js'
import type { StartTab, StartThread } from './link-stress-thread.js'

export interface StressResult {
  readonly wrong: string[]
  readonly killed: number
  readonly did: Readonly<Record<string, number>>
}

/** The page's shim and the kinds of its threads, and the threads of a tab whose page has no shim, which make their own changes. */
const TABS = [
  { page: true, threads: [{ blocking: true, told: true }, { blocking: false, told: false }] },
  { page: false, threads: [{ blocking: true, told: true }, { blocking: true, told: false }] }
] as const

interface Slot { readonly slots: number[], whole: number }
interface Running { readonly number: number, readonly id: string, readonly over: Promise<void> }

/** The mean time between two kills, in milliseconds. */
const KILL_EVERY = Number(process.env['STRESS_KILL_MS'] ?? 750)
/** What the threads have done together, at least, between two kills. */
const ACTS_BETWEEN = 60
const pause = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/**
 * `realm` gives the shim's `fs` as a realm that starts now has it. `globalThis.orivon` is the caller's to restore. A `cold` run
 * starts on a site that never made a hard link, in that one of the TABS or in both, with nobody killed: a thread makes the first.
 */
export async function runStress (ms: number, realm: () => Promise<LinkFs>, cold?: 0 | 1 | 'both'): Promise<StressResult> {
  const disk = await createRealDiskFs()
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-link-stress-'))
  const file = join(scratch, 'thread.mjs')
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'link-stress-thread.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  writeFileSync(file, built.outputFiles[0]?.text ?? '')
  ;(globalThis as { orivon?: unknown }).orivon = disk.orivon
  const fs = (await realm()).promises

  const wrong: string[] = []
  const did: Record<string, number> = {}
  const lines: string[][] = Array.from({ length: DOCS }, () => [])
  const claims = new Map<string, string[]>()
  const own = new Map<string, string>()
  const inside = new Int32Array(new SharedArrayBuffer(4))
  const slots: Slot[] = Array.from({ length: 6 }, () => ({ slots: Array.from({ length: DOCS }, () => 0), whole: 0 }))
  const gone = new Set<string>()

  for (const folder of ['mine', 'own', 'claims', 'trees']) await fs.mkdir(folder)
  for (let index = 0; index < DOCS; index++) {
    await fs.mkdir(`doc${String(index)}`)
    await fs.writeFile(doc(index, 'w'), freshDoc(index))
    if (cold === undefined) await fs.link(doc(index, 'w'), doc(index, 'keep-a'))
  }
  for (let slot = 0; slot < slots.length; slot++) {
    await fs.mkdir(`whole${String(slot)}`)
    await fs.writeFile(`whole${String(slot)}/w`, '0 \n')
  }

  const heard = (note: Note): void => {
    if ('line' in note) lines[note.doc]?.push(note.line)
    else if ('slot' in note) (slots[note.slot] as Slot).slots[note.doc] = note.value
    else if ('whole' in note) (slots[note.whole] as Slot).whole = note.value
    else if ('claimed' in note) claims.set(note.claimed, [...claims.get(note.claimed) ?? [], note.by])
    else if ('own' in note) { if (note.text === null) own.delete(note.own); else own.set(note.own, note.text) }
    else if ('did' in note) for (const [what, count] of Object.entries(note.did)) did[what] = (did[what] ?? 0) + count
    else wrong.push(note.wrong)
  }

  const until = Date.now() + ms
  let count = 0
  const running = new Map<number, Running>()
  const makeThread = (slot: number, kind: { blocking: boolean, told: boolean }): StartThread => {
    const number = (count += 1)
    const id = `t${String(number)}`
    const { port1, port2 } = new MessageChannel()
    const over = new Promise<void>((resolve) => {
      port1.on('message', (note: Note | { over: true }) => { if ('over' in note) resolve(); else heard(note) })
    })
    port1.unref()
    running.set(slot, { number, id, over })
    const { slots: before, whole } = slots[slot] as Slot
    return { start: { id, slot, until, inside, number, slots: [...before], whole, ...(cold === undefined ? {} : { cold: slot === (cold === 1 ? 4 : 0) ? 'first' : 'later' }) }, ...kind, notes: port2 }
  }

  const tabs: Worker[] = []
  const FIRST_SLOT = [0, 3]
  const startTab = (index: number): void => {
    const { page, threads } = TABS[index] as (typeof TABS)[number]
    const first = FIRST_SLOT[index] as number
    const thread = page ? makeThread(first, { blocking: false, told: true }) : undefined
    const tab = new Worker(file, { workerData: { tab: { root: disk.root, file, ...(thread === undefined ? {} : { page: thread }) } satisfies StartTab }, transferList: thread === undefined ? [] : [thread.notes] })
    tab.on('error', (error) => { wrong.push(`tab ${String(index)}: ${String((error as Error).stack)}`) })
    tabs[index] = tab
    threads.forEach((kind, at) => { startThread(index, first + 1 + at, kind) })
  }
  const startThread = (index: number, slot: number, kind: { blocking: boolean, told: boolean }): void => {
    const thread = makeThread(slot, kind)
    ;(tabs[index] as Worker).postMessage({ thread }, [thread.notes])
  }

  /** A thread that is gone gives back neither the section nor the lock file. */
  const unlock = async (): Promise<void> => {
    const holder = await fs.readFile('lock', 'utf8').catch(() => undefined)
    // What a killed thread had asked for may still be made: its own removal of the lock, after this one read it.
    if (holder !== undefined && gone.has(String(holder))) await fs.unlink('lock').catch((error: unknown) => { if ((error as { code?: string }).code !== 'ENOENT') throw error })
  }
  let unlocking: Promise<void> | undefined
  // The lock file is waited for by one at a time, beside the kills: it takes seconds where the store is busy.
  const sweep = (): void => {
    for (const { number, id } of dead) {
      Atomics.compareExchange(inside, 0, number, 0)
      gone.add(id)
    }
    unlocking ??= unlock().catch((error: unknown) => { wrong.push(`the lock file: ${String(error)}`) }).finally(() => { unlocking = undefined })
  }
  const dead: Running[] = []

  if (cold !== 1) startTab(0)
  if (cold !== 0) startTab(1)
  let killed = 0
  const told = (): number => Object.values(did).reduce((sum, count) => sum + count, 0)
  let toldBefore = 0
  while (cold === undefined && Date.now() < until - 4000) {
    await pause(KILL_EVERY * (0.4 + Math.random() * 1.2))
    // Where the computer is busy the threads come to something first: one ended before it did anything shows nothing.
    while (told() - toldBefore < ACTS_BETWEEN && Date.now() < until - 4000) await pause(20)
    toldBefore = told()
    const index = Math.random() < 0.5 ? 0 : 1
    const { threads } = TABS[index] as (typeof TABS)[number]
    const first = FIRST_SLOT[index] as number
    if (Math.random() < 0.25) {
      await tabs[index]?.terminate()
      for (const slot of [first, first + 1, first + 2]) { const thread = running.get(slot); if (thread !== undefined) dead.push(thread) }
      await pause(50)
      sweep()
      startTab(index)
    } else {
      const at = Math.floor(Math.random() * threads.length)
      const thread = running.get(first + 1 + at) as Running
      const tab = tabs[index] as Worker
      await new Promise<void>((resolve) => {
        const listen = (message: { killed?: number }): void => { if (message.killed === thread.number) { tab.off('message', listen); resolve() } }
        tab.on('message', listen)
        tab.postMessage({ kill: thread.number })
      })
      dead.push(thread)
      await pause(50)
      sweep()
      startThread(index, first + 1 + at, threads[at] as { blocking: boolean, told: boolean })
    }
    killed += 1
    sweep()
  }
  await Promise.all([...running.values()].map(async ({ over, id }) => {
    await Promise.race([over, pause(until - Date.now() + 40_000).then(() => { wrong.push(`${id} never came to its end`) })])
  }))
  await pause(100)
  await Promise.all(tabs.map(async (tab) => { await tab.terminate() }))
  await unlocking
  sweep()
  await unlocking

  // What a realm that starts now finds.
  const after = (await realm()).promises
  const text = async (path: string): Promise<string | undefined> => await after.readFile(path, 'utf8').then(String, (error: unknown) => {
    if ((error as { code?: string }).code !== 'ENOENT') wrong.push(`after: ${path}: ${String(error)}`)
    return undefined
  })
  const sameBytes = async (folder: string, names: readonly string[]): Promise<string> => {
    const [first, ...others] = names
    const whole = await text(`${folder}/${String(first)}`)
    if (whole === undefined) { wrong.push(`after: ${folder}/${String(first)} is gone`); return '' }
    let there = 1
    for (const name of others) {
      const other = await text(`${folder}/${name}`)
      if (other === undefined) continue
      there += 1
      if (other !== whole) wrong.push(`after: ${folder}/${name} holds ${JSON.stringify(other.slice(0, 30))} (${String(other.length)}), not what ${String(first)} does (${String(whole.length)})`)
    }
    const { nlink } = await after.stat(`${folder}/${String(first)}`)
    if (nlink !== there) wrong.push(`after: ${folder} has ${String(there)} names and nlink ${String(nlink)}`)
    return whole
  }
  for (let index = 0; index < DOCS; index++) {
    const kept = [await text(doc(index, 'keep-a')), await text(doc(index, 'keep-b'))].filter((it) => it !== undefined)
    if (kept.length !== 1) wrong.push(`after: doc${String(index)} has ${String(kept.length)} kept names`)
    const whole = await sameBytes(`doc${String(index)}`, ['w', 'keep-a', 'keep-b', 'x0', 'x1', 'x2'])
    const there = whole.slice(BODY).split('\n')
    const seen = new Set(there)
    const lost = (lines[index] as string[]).filter((line) => !seen.has(line))
    if (lost.length > 0) wrong.push(`after: doc${String(index)} lost ${String(lost.length)} of ${String(lines[index]?.length)} lines (${lost.slice(0, 3).join(', ')})`)
    if (seen.size !== there.length) wrong.push(`after: doc${String(index)} holds a line twice`)
    slots.forEach(({ slots: values }, slot) => { if (slotOf(whole, slot) < (values[index] as number)) wrong.push(`after: doc${String(index)} lost a slot write of ${String(slot)}`) })
  }
  for (const [slot, { whole }] of slots.entries()) {
    const value = Number((await sameBytes(`whole${String(slot)}`, ['w', 'x0', 'x1', 'x2'])).split(' ')[0])
    if (!(value >= whole)) wrong.push(`after: whole${String(slot)} is ${String(value)}, not ${String(whole)}`)
  }
  for (const [name, winners] of claims) {
    if (winners.length !== 1) wrong.push(`${name} was given to ${winners.join(' and ')}`)
    const holds = await after.readlink(name).then((target) => String(target).slice(3), async () => await text(name))
    if (holds !== winners[0]) wrong.push(`after: ${name} is ${String(holds)}'s, told to ${winners.join()}`)
  }
  for (const [name, written] of own) if (await text(name) !== written) wrong.push(`after: ${name} does not hold what it did`)
  const lock = readdirSync(join(disk.root, '.orivon-shim-links', 'lock'))
  if (lock.join() !== 'free') wrong.push(`after: the store's lock holds ${lock.join()}`)

  did['claims'] = claims.size
  did['lines'] = lines.flat().length
  await disk.cleanup()
  rmSync(scratch, { recursive: true, force: true })
  return { wrong, killed, did }
}
