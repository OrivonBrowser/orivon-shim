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

  it('says for how long a thread has been blocked, and nothing of one that runs', () => {
    const table = new CpuTimes(createCpuTimes())
    const row = table.claim()
    table.begin(row, 1_000)
    expect(table.blockedFor(row, 1_005)).toBe(0)
    table.blocks(row, 1_005)
    expect(table.blockedFor(row, 1_007)).toBe(2)
    // Another Worker's clock may read a little behind.
    expect(table.blockedFor(row, 1_004)).toBe(0)
    table.wakes(row, 1_010)
    expect(table.blockedFor(row, 1_020)).toBe(0)
  })
})
