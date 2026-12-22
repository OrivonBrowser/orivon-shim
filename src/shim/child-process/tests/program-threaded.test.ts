// Which host runs a module: the WASIX kernel for one with threads or with calls only the kernel answers.

import { expect, it } from 'vitest'
import { threadedProgram } from '../program-threaded.js'

const text = (value: string): number[] => [value.length, ...new TextEncoder().encode(value)]
const section = (id: number, body: number[]): number[] => [id, body.length, ...body]

/** A module that imports one function of `namespace`, and nothing else. */
function importing (namespace: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 0, 0]),
    ...section(2, [1, ...text(namespace), ...text('call'), 0, 0])
  ])
}

const kindOf = (namespace: string): string | undefined => {
  const bytes = importing(namespace)
  return threadedProgram('https://app.test/p.wasm', new WebAssembly.Module(bytes), bytes)?.kind
}

it('runs a program that imports the WASIX calls or wasi_unstable on the kernel, though it shares no memory', () => {
  expect(['wasix_32v1', 'wasix_64v1', 'wasi_unstable'].map(kindOf)).toEqual(['threaded', 'threaded', 'threaded'])
})

it('leaves a preview1 program to the preview1 host', () => {
  expect(kindOf('wasi_snapshot_preview1')).toBeUndefined()
})
