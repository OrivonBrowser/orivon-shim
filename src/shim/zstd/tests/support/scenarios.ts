// Scripts for zstd streams, run against any `zlib` (Node's, or the shim's as a bundle makes it) so that what each
// emits can be compared. The file has no imports of its own: a bundle takes it whole, and a bundled page gets its
// Buffer and its stream from the shim's modules.

/** Bytes that compress in a way that exercises matches, literals and long runs: repeated words, runs of one byte, and noise. */
export function sample (size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size)
  let state = seed >>> 0
  const next = (): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state }
  const words = ['alpha ', 'beta ', 'gamma ', 'delta ', 'zstd ', 'orivon ', 'frame ', 'block ']
  let at = 0
  while (at < size) {
    const kind = next() % 8
    if (kind < 4) {
      const word = words[next() % words.length]!
      for (let i = 0; i < word.length && at < size; i++) out[at++] = word.charCodeAt(i)
    } else if (kind < 6) {
      const run = Math.min(size - at, 1 + (next() % 200))
      out.fill(next() & 0xFF, at, at + run)
      at += run
    } else {
      const noise = Math.min(size - at, 1 + (next() % 64))
      for (let i = 0; i < noise; i++) out[at + i] = next() >>> 24
      at += noise
    }
  }
  return out
}

export interface Run { output: string, chunks: number[], events: string[] }

type Step = { write: Uint8Array } | { flush: number | undefined } | { reset: true }

interface ScenarioStream {
  write: (chunk: unknown) => boolean
  end: () => void
  on: (event: string, listener: (...args: any[]) => void) => unknown
  flush: (kindOrCallback?: unknown, callback?: () => void) => void
  reset: () => void
}

const hex = (parts: Uint8Array[]): string => {
  let text = ''
  for (const part of parts) for (let i = 0; i < part.length; i++) text += part[i]!.toString(16).padStart(2, '0')
  return text
}

/** Plays a script into a stream and records the data chunks, the events in order, and the error's code if one came. */
function play (make: () => ScenarioStream, script: Step[]): Promise<Run> {
  return new Promise((resolve) => {
    const stream = make()
    const parts: Uint8Array[] = []
    const events: string[] = []
    const finish = (): void => resolve({ output: hex(parts), chunks: parts.map((part) => part.length), events })
    stream.on('data', (chunk: Uint8Array) => { parts.push(Uint8Array.from(chunk)) })
    stream.on('error', (error: Error & { code?: string }) => { events.push(`error:${error.code ?? error.message}`) })
    stream.on('end', () => { events.push('end') })
    stream.on('finish', () => { events.push('finish') })
    stream.on('close', () => { events.push('close'); finish() })
    for (const step of script) {
      if ('write' in step) stream.write(step.write)
      else if ('reset' in step) stream.reset()
      else if (step.flush === undefined) stream.flush(() => { events.push('flushed') })
      else stream.flush(step.flush, () => { events.push(`flushed${String(step.flush)}`) })
    }
    stream.end()
  })
}

/** A script that waits for a flush before it resets, so the reset lands between two frames. */
function playReset (make: () => ScenarioStream, first: Uint8Array, second: Uint8Array): Promise<Run> {
  return new Promise((resolve) => {
    const stream = make()
    const parts: Uint8Array[] = []
    const events: string[] = []
    stream.on('data', (chunk: Uint8Array) => { parts.push(Uint8Array.from(chunk)) })
    stream.on('error', (error: Error & { code?: string }) => { events.push(`error:${error.code ?? error.message}`) })
    stream.on('end', () => { events.push('end') })
    stream.on('close', () => { events.push('close'); resolve({ output: hex(parts), chunks: parts.map((part) => part.length), events }) })
    stream.write(first)
    stream.flush(() => {
      events.push('flushed')
      stream.reset()
      stream.write(second)
      stream.end()
    })
  })
}

/** What an asynchronous one-shot function calls back with. */
function callBack (call: (done: (error: (Error & { code?: string, errno?: number }) | null, result?: Uint8Array) => void) => void): Promise<string> {
  return new Promise((resolve) => {
    call((error, result) => {
      if (error !== null) resolve(`error:${error.name}:${String(error.code)}:${String(error.errno)}:${error.message}`)
      else resolve(hex([result!]))
    })
  })
}

type Zlib = any

/** Every scenario, run against `zlib`: a record of what each emitted. */
export async function runStreamScenarios (zlib: Zlib): Promise<Record<string, Run | string>> {
  const results: Record<string, Run | string> = {}
  const a = sample(70_000, 21)
  const b = sample(5000, 22)
  const empty = new Uint8Array(0)
  const compressScripts: Array<[string, Step[]]> = [
    ['one write', [{ write: a }]],
    ['two writes', [{ write: a }, { write: b }]],
    ['a flush between writes', [{ write: a }, { flush: undefined }, { write: b }]],
    ['flush with each directive', [{ write: a }, { flush: 0 }, { write: b }, { flush: 1 }, { write: a }, { flush: 2 }, { write: b }]],
    ['empty writes', [{ write: empty }, { write: a }, { write: empty }]],
    ['no writes', []],
    ['many small writes', Array.from({ length: 120 }, (_, i) => ({ write: sample(1 + (i * 37) % 900, i) }))]
  ]
  const compressOptions: Array<Record<string, unknown>> = [{}, { chunkSize: 64 }, { params: { 100: 9, 201: 1 } }, { pledgedSrcSize: 75_000 }, { flush: 1 }, { finishFlush: 0 }, { maxOutputLength: 100 }]
  for (const [label, script] of compressScripts) {
    for (const options of compressOptions) {
      results[`compress ${label} ${JSON.stringify(options)}`] = await play(() => zlib.createZstdCompress(options), script)
    }
  }

  const frame: Uint8Array = zlib.zstdCompressSync(sample(120_000, 4), { params: { 201: 1 } })
  for (const size of [1, 7, 100, 4096, frame.length]) {
    const script: Step[] = []
    for (let at = 0; at < frame.length; at += size) script.push({ write: frame.subarray(at, at + size) })
    results[`decompress in pieces of ${size}`] = await play(() => zlib.createZstdDecompress(), script)
  }
  const two = new Uint8Array(frame.length * 2)
  two.set(frame)
  two.set(frame, frame.length)
  results['decompress a second frame in one write'] = await play(() => zlib.createZstdDecompress(), [{ write: two }])
  results['decompress each frame in its own write'] = await play(() => zlib.createZstdDecompress(), [{ write: frame }, { write: frame }])
  results['decompress with rejectGarbageAfterEnd'] = await play(() => zlib.createZstdDecompress({ rejectGarbageAfterEnd: true }), [{ write: two }])
  results['decompress garbage'] = await play(() => zlib.createZstdDecompress(), [{ write: sample(100, 5) }])
  results['decompress a damaged checksum'] = await play(() => zlib.createZstdDecompress(), [{ write: frame.subarray(0, frame.length - 1) }, { write: Uint8Array.of(frame[frame.length - 1]! ^ 0xFF) }])
  results['decompress nothing'] = await play(() => zlib.createZstdDecompress(), [])
  results['decompress a truncated frame'] = await play(() => zlib.createZstdDecompress(), [{ write: frame.subarray(0, 5000) }])

  results['reset between frames'] = await playReset(() => zlib.createZstdCompress({ pledgedSrcSize: 5000 }), sample(5000, 33), sample(5000, 33))
  results['reset between frames, unpledged'] = await playReset(() => zlib.createZstdCompress(), a, b)
  results['decompress reset between frames'] = await playReset(() => zlib.createZstdDecompress(), frame, frame)

  results['zstdCompress'] = await callBack((done) => zlib.zstdCompress(a, done))
  results['zstdCompress with options'] = await callBack((done) => zlib.zstdCompress(a, { params: { 100: 11, 201: 1 } }, done))
  results['zstdCompress empty'] = await callBack((done) => zlib.zstdCompress(empty, done))
  results['zstdDecompress'] = await callBack((done) => zlib.zstdDecompress(frame, done))
  results['zstdDecompress garbage'] = await callBack((done) => zlib.zstdDecompress(sample(100, 6), done))
  results['zstdDecompress too large'] = await callBack((done) => zlib.zstdDecompress(frame, { maxOutputLength: 1000 }, done))
  results['zstdCompress pledged wrong'] = await callBack((done) => zlib.zstdCompress(a, { pledgedSrcSize: 7 }, done))
  return results
}
