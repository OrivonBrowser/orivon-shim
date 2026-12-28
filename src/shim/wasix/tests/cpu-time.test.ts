import { describe, expect, it } from 'vitest'
import { CpuTimes, createCpuTimes } from '../cpu-time.js'
import { threadCeiling } from '../kernel/family-resources.js'

describe('the table of processor time', () => {
  it('has a row of its own for each thread a family may hold, so none loses its time', () => {
    const table = new CpuTimes(createCpuTimes())
    const most = threadCeiling(64)
    const rows = Array.from({ length: most }, () => table.claim())
    expect(new Set(rows).size).toBe(most)
    for (const row of rows) table.begin(row, 1_000)
    expect(table.total(1_010)).toBe(10 * most)
  })
})
