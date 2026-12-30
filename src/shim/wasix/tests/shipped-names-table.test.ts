// The table of the names a site ships (shipped-names.ts) by itself: read by another thread while it is written, full, with names that share a hash, and as large as
// the largest projects make it.

import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { NOTHING, type ShippedFile, ShippedLook, ShippedNames, UNKNOWN } from '../shipped-names.js'

const file = (path: string, more: Partial<ShippedFile> = {}): ShippedFile => ({ path, size: 1, mode: 0o644, block: 0, from: 0, ask: false, ...more })
const bytes = (path: string): Uint8Array => new TextEncoder().encode(path)
const foldersOf = (paths: readonly string[]): Set<string> => {
  const found = new Set<string>()
  for (const path of paths) for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) found.add(path.slice(0, end))
  return found
}
const table = (paths: readonly string[]): { names: ShippedNames, look: (path: string) => number, about: (entry: number) => ReturnType<ShippedLook['about']> } => {
  const names = ShippedNames.of(paths.map((path, at) => file(path, { size: at })), foldersOf(paths)) as ShippedNames
  names.ready()
  const look = new ShippedLook(names.shape)
  return { names, look: (path) => { const text = bytes(path); return look.look(text, 0, text.length) }, about: (entry) => look.about(entry) }
}

describe('the table of shipped names', () => {
  it('tells names that share a hash apart, and those another disk takes for one are the kernel\'s to answer', () => {
    // Found by trying: FNV-1a gives each pair one number.
    const hash = (path: string): number => { let sum = 0x811c9dc5 | 0; for (const byte of bytes(path)) sum = Math.imul(sum ^ byte, 0x01000193); return sum }
    const seen = new Map<number, string>()
    const pairs: Array<readonly [string, string]> = []
    for (let n = 0; pairs.length < 3; n++) {
      const path = `m/${n.toString(36).padStart(6, '0')}`
      const other = seen.get(hash(path))
      if (other === undefined) { seen.set(hash(path), path); continue }
      pairs.push([other, path])
      seen.delete(hash(path))
    }
    const { names, look, about } = table([...pairs.map(([one]) => one), 'm/Case'])
    names.stamp('m', names.turn, 0, undefined)
    pairs.forEach(([one, other], at) => {
      expect(about(look(one)).size).toBe(at)
      expect(look(other)).toBe(NOTHING)
    })
    expect(look('m/case')).toBe(UNKNOWN)
    expect(look('M/none')).toBe(UNKNOWN)
  })

  it('takes names of 255 bytes, and leaves longer ones, those that are no UTF-8 and long paths to the kernel', () => {
    const long = 'n'.repeat(255)
    const deep = `${'d/'.repeat(500)}x`
    const { names, look } = table([`m/${long}`, 'm/x', deep, `${'e/'.repeat(520)}x`])
    names.stamp('m', names.turn, 0, undefined)
    names.stamp('d', names.turn, 0, undefined)
    names.stamp('e', names.turn, 0, undefined)
    expect(look(`m/${long}`)).toBeGreaterThanOrEqual(0)
    expect(look(`m/${long.slice(1)}`)).toBe(NOTHING)
    expect(look(`m/${long}n`)).toBe(UNKNOWN)
    expect(look(deep)).toBeGreaterThanOrEqual(0)
    expect(look(`${'e/'.repeat(520)}x`)).toBe(UNKNOWN)
    const raw = new ShippedLook(names.shape)
    expect(raw.look(Uint8Array.of(0x6d, 0x2f, 0xff, 0xfe), 0, 4)).toBe(UNKNOWN)
    expect(raw.look(Uint8Array.of(0x6d, 0x2f, 0x78, 0, 0x79), 0, 5)).toBe(UNKNOWN)
  })

  it('answers nothing more once a name of the app\'s own finds no room', () => {
    const { names, look } = table(['m/x', 'm/y/z'])
    let own: string[] = []
    const look1 = (): number => look('m/none')
    for (let round = 0; look1() !== UNKNOWN || round === 0; round++) {
      own = Array.from({ length: 200 }, (_, n) => `own${String(round)}-${String(n)}`)
      names.over()
      names.stamp('m', names.turn, 0, own)
      for (const name of own) expect(look(`m/${name}`)).toBe(UNKNOWN)
      if (round > 40) throw new Error('it is never full')
    }
    expect(look('m/x')).toBe(UNKNOWN)
    // Nor to a thread that had looked whether it answers at all just before: the word that says so is taken back here.
    new Int32Array(names.shape.buffer)[2] = 0
    for (const name of own) expect(look(`m/${name}`)).toBe(UNKNOWN)
  })

  it('holds 200,000 files, each found, in time that a start can spare', () => {
    const paths = Array.from({ length: 200_000 }, (_, n) => `node_modules/p${String(n % 2000)}/lib/d${String(n % 50)}/file-${String(n)}.js`)
    const began = performance.now()
    const { names, look, about } = table(paths)
    const took = performance.now() - began
    names.stamp('node_modules', names.turn, 0, undefined)
    for (let n = 0; n < paths.length; n += 97) expect(about(look(paths[n] as string)).size).toBe(n)
    for (let n = 0; n < paths.length; n += 97) expect(look(`${paths[n] as string}on`)).toBe(NOTHING)
    console.log(`  200,000 files: ${took.toFixed(0)} ms, ${(names.shape.buffer.byteLength / 1e6).toFixed(1)} MB`)
    expect(took).toBeLessThan(10_000)
  }, 60_000)

  it('is never read half written by another thread', async () => {
    const script = await esbuild.build({
      stdin: {
        contents: `import { ShippedLook } from './shipped-names.js'
          import { workerData, parentPort } from 'node:worker_threads'
          const { shape, state } = workerData, look = new ShippedLook(shape), words = new Int32Array(state), text = new TextEncoder()
          let wrong = 0, known = 0, looks = 0
          while (Atomics.load(words, 0) !== -1) {
            const before = Atomics.load(words, 0), path = text.encode('m/own' + (before >> 1)), found = look.look(path, 0, path.length)
            if (Atomics.load(words, 0) !== before) continue
            looks++
            // An odd number says that the name is there, for all the time between the two looks at it.
            if (found === ${String(NOTHING)}) { known++; if (before & 1) wrong++ }
          }
          parentPort.postMessage({ wrong, known, looks })`,
        resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts'
      },
      bundle: true, platform: 'node', format: 'cjs', write: false
    })
    for (let round = 0; round < 3; round++) {
      const { names } = table(['m/x'])
      const state = new SharedArrayBuffer(4)
      const words = new Int32Array(state)
      const workers = Array.from({ length: 2 }, () => new Worker(script.outputFiles[0]?.text ?? '', { eval: true, workerData: { shape: names.shape, state } }))
      const told = workers.map(async (worker) => await new Promise<{ wrong: number, known: number, looks: number }>((resolve, reject) => { worker.on('message', resolve); worker.on('error', reject) }))
      await Promise.all(workers.map(async (worker) => await new Promise((resolve) => { worker.on('online', resolve) })))
      // Until the table is full, which is the last chance to say too much.
      for (let n = 0; n < 4200; n++) {
        const spin = performance.now() + 0.05
        // Nothing is there, and it is known: looked at while the stamp is written again and again.
        for (let again = 0; again < 20 || performance.now() < spin; again++) names.stamp('m', names.turn, again % 2, n % 2 === 0 ? [] : undefined)
        names.over()
        Atomics.store(words, 0, n * 2 + 1)
        names.over()
        for (let again = 0; again < 20; again++) names.stamp('m', names.turn, 0, [`own${String(n)}`])
        names.over()
        Atomics.store(words, 0, n * 2 + 2)
        names.over()
      }
      Atomics.store(words, 0, -1)
      const counts = await Promise.all(told)
      expect(counts.map(({ wrong }) => wrong)).toEqual([0, 0])
      for (const { known } of counts) expect(known).toBeGreaterThan(100)
    }
  }, 60_000)
})
