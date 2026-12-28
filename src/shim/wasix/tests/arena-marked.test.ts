// Which programs have the arena from the start (arena/marked.ts).

import { describe, expect, it } from 'vitest'
import { sharesMemory } from '../arena/marked.js'
import type { ModuleInfo } from '../module-info.js'

const exporting = (...names: string[]): ModuleInfo => ({ exports: names.map((name, index) => ({ name, kind: 'function', index })), imports: [] }) as unknown as ModuleInfo
const starts = (...names: string[]): boolean => sharesMemory(new Uint8Array(), exporting(...names))

describe('a program linked statically', () => {
  it('has the arena from the start where it cannot unwind to take it later', () => {
    expect(starts('__orivon_shared')).toBe(true)
    expect(starts('__orivon_shared_later')).toBe(true)
    expect(starts('__orivon_shared_always', 'asyncify_start_unwind')).toBe(true)
  })

  it('starts as it is where it was built with fork and takes the arena when it shares', () => {
    expect(starts('__orivon_shared_later', 'asyncify_start_unwind')).toBe(false)
    expect(starts('asyncify_start_unwind')).toBe(false)
  })
})
