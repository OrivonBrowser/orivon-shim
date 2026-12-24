// A compiled test program, from the generated file beside its source (scripts/wasix-fixtures.mjs builds it).

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { vi } from 'vitest'

// A real program on a shared or slow runner takes several times what it takes on a developer's machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

export type FixtureBuild = 'exceptions' | 'asyncify' | 'dynamic' | 'forkpic' | 'published' | `shared:${string}` | `forkpic-shared:${string}` | `needs:${string}`

export function fixture (name: string, build: FixtureBuild = 'exceptions'): Uint8Array {
  const at = (file: string): string => fileURLToPath(new URL(`../fixtures/${file}`, import.meta.url))
  const built = JSON.parse(readFileSync(at(`${name}.generated.json`), 'utf8')) as Partial<Record<FixtureBuild | 'source', string>>
  const hash = createHash('sha256').update(readFileSync(at(existsSync(at(`${name}.cpp`)) ? `${name}.cpp` : `${name}.c`))).digest('hex')
  if (built.source !== hash) throw new Error(`${name}.generated.json is stale: rebuild it with node scripts/wasix-fixtures.mjs ${name}`)
  const module = built[build]
  if (module === undefined) throw new Error(`${name}.c asks for no ${build} build: say so in its first line`)
  return new Uint8Array(inflateRawSync(Buffer.from(module, 'base64')))
}
