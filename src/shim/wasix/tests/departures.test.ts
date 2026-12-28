// What waits until a stopped program can no longer write: it runs when its threads are gone, or when the family is over.

import { describe, expect, it } from 'vitest'
import { Departures } from '../kernel/departures.js'
import type { Process, Thread } from '../kernel/types.js'

const threadOf = (process: Process): Thread => ({ process }) as unknown as Thread

describe('work that waits for a program\'s threads to have stopped', () => {
  it('runs when the last of them has left', () => {
    const departures = new Departures()
    const process = {} as Process
    const [first, second] = [threadOf(process), threadOf(process)]
    departures.running(first)
    departures.running(second)
    const done: string[] = []
    departures.whenStopped(process, () => done.push('written'))
    departures.left(first)
    expect(done).toEqual([])
    departures.left(second)
    expect(done).toEqual(['written'])
  })

  it('runs at once when the family is over, for every program, and only once', () => {
    const departures = new Departures()
    const done: string[] = []
    const threads = ['one', 'two'].map((name) => {
      const process = {} as Process
      const thread = threadOf(process)
      departures.running(thread)
      departures.whenStopped(process, () => done.push(name))
      return thread
    })
    departures.allLeft()
    expect(done).toEqual(['one', 'two'])
    for (const thread of threads) departures.left(thread)
    expect(done).toEqual(['one', 'two'])
  })
})
