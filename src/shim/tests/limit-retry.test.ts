import { describe, expect, it } from 'vitest'
import { ADMITTED_AFTER_MS, createCallQueue, isTakenPort, retryLimited, retryLimitedInLine, retryLimitedListen } from '../limit-retry.js'

const limited = (): Error => Object.assign(new Error('this origin is calling too frequently; wait and retry'), { code: 'limit' })
const quota = (): Error => Object.assign(new Error('this write would exceed the app\'s declared storage quota'), { code: 'limit' })
const noHandles = (): Error => Object.assign(new Error('origin holds 64 file handles'), { code: 'limit', platformCode: 'EMFILE' })
const taken = (): Error => Object.assign(new Error('no free port in the granted range'), { code: 'limit', platformCode: 'EADDRINUSE' })

describe('retryLimited', () => {
  it('asks again, pausing longer each time, until the call is admitted', async () => {
    const pauses: number[] = []
    let refused = 3
    const result = await retryLimited(async () => { if (refused-- > 0) throw limited(); return 'opened' }, async (ms) => { pauses.push(ms) })
    expect(result).toBe('opened')
    expect(pauses).toEqual([10, 25, 50])
  })

  it('throws the refusal itself after thirteen retries', async () => {
    let calls = 0
    const error = limited()
    await expect(retryLimited(async () => { calls += 1; throw error }, async () => undefined)).rejects.toBe(error)
    expect(calls).toBe(14)
  })

  it('does not retry any other failure', async () => {
    let calls = 0
    await expect(retryLimited(async () => { calls += 1; throw Object.assign(new Error('refused'), { code: 'denied' }) }, async () => undefined)).rejects.toMatchObject({ code: 'denied' })
    expect(calls).toBe(1)
  })
})

describe('retryLimitedInLine: refused calls ask again one at a time, in the order they were refused', () => {
  const nap = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

  it('asks again, pausing longer each time, until the call is admitted', async () => {
    const pauses: number[] = []
    let refused = 3
    const result = await retryLimitedInLine(async () => { if (refused-- > 0) throw limited(); return 'opened' }, async (ms) => { pauses.push(ms) })
    expect(result).toBe('opened')
    expect(pauses).toEqual([10, 25, 50])
  })

  it('throws the refusal itself after thirteen retries, and any other failure at once', async () => {
    let calls = 0
    const error = limited()
    await expect(retryLimitedInLine(async () => { calls += 1; throw error }, async () => undefined)).rejects.toBe(error)
    expect(calls).toBe(14)
    calls = 0
    await expect(retryLimitedInLine(async () => { calls += 1; throw Object.assign(new Error('refused'), { code: 'denied' }) }, async () => undefined)).rejects.toMatchObject({ code: 'denied' })
    expect(calls).toBe(1)
  })

  it('asks the calls again in the order they were refused, whatever pause each has come to', async () => {
    const asked: string[] = []
    const call = async (name: string): Promise<string> => {
      let tries = 0
      return await retryLimitedInLine(async () => {
        tries += 1
        asked.push(`${name}${String(tries)}`)
        if (tries === 1) throw limited()
        return name
      }, async () => undefined)
    }
    expect(await Promise.all([call('a'), call('b'), call('c')])).toEqual(['a', 'b', 'c'])
    expect(asked).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'c2'])
  })

  it('lets the line go on once a call has been admitted: a long call holds no one behind it', async () => {
    const done: string[] = []
    const slow = (async () => {
      let tries = 0
      await retryLimitedInLine(async () => {
        tries += 1
        if (tries === 1) throw limited()
        await nap(ADMITTED_AFTER_MS * 8)
      }, async () => undefined)
      done.push('slow')
    })()
    const quick = (async () => {
      let tries = 0
      await retryLimitedInLine(async () => { tries += 1; if (tries === 1) throw limited() }, async () => undefined)
      done.push('quick')
    })()
    await Promise.all([slow, quick])
    expect(done).toEqual(['quick', 'slow'])
  })

  it('asks again, in the line, a call that was let in and then refused after all', async () => {
    let tries = 0
    const result = await retryLimitedInLine(async () => {
      tries += 1
      if (tries === 1) throw limited()
      if (tries === 2) { await nap(ADMITTED_AFTER_MS * 3); throw limited() }
      return 'answered'
    }, async () => undefined)
    expect([result, tries]).toEqual(['answered', 3])
  })

  it('gives its turn back, and fails with what `wanted` threw, when `wanted` throws', async () => {
    let calls = 0
    let stopped = false
    const reason = new Error('the listing failed')
    const waiting = retryLimitedInLine(async () => { calls += 1; throw limited() }, async () => { stopped = true }, () => { if (stopped) throw reason })
    await expect(waiting).rejects.toBe(reason)
    expect(calls).toBe(1)
  })

  it('asks the calls refused before a stuck limiter once more, and fails them, instead of letting each wait out its own pauses', async () => {
    const calls: Record<string, number> = { a: 0, b: 0, c: 0 }
    const stuck = async (name: string): Promise<unknown> => await retryLimitedInLine(async () => { calls[name] = (calls[name] ?? 0) + 1; throw limited() }, async () => undefined).catch((error: unknown) => error)
    const errors = await Promise.all([stuck('a'), stuck('b'), stuck('c')])
    expect(errors.every((error) => (error as { code?: string }).code === 'limit')).toBe(true)
    expect(calls).toEqual({ a: 14, b: 2, c: 2 })
  })
})

describe('retryLimitedListen: a taken port is the answer, a busy limiter is asked again', () => {
  it('throws a refusal that says the port is taken at once, without a pause', async () => {
    let calls = 0
    const pauses: number[] = []
    const error = taken()
    await expect(retryLimitedListen(async () => { calls += 1; throw error }, async (ms) => { pauses.push(ms) })).rejects.toBe(error)
    expect([calls, pauses]).toEqual([1, []])
  })

  it('asks again while the limiter is busy, then throws the taken port it is answered with', async () => {
    const answers = [limited(), limited(), taken()]
    const pauses: number[] = []
    await expect(retryLimitedListen(async () => { throw answers.shift() }, async (ms) => { pauses.push(ms) })).rejects.toMatchObject({ platformCode: 'EADDRINUSE' })
    expect(pauses).toEqual([10, 25])
  })

  it('leaves the retry of every other caller as it is: retryLimited asks again whatever a limit carries', async () => {
    let refused = 2
    expect(await retryLimited(async () => { if (refused-- > 0) throw taken(); return 'opened' }, async () => undefined)).toBe('opened')
  })

  it('reads a taken port off the code and the platform code together', () => {
    expect([isTakenPort(taken()), isTakenPort(limited()), isTakenPort(Object.assign(new Error('x'), { code: 'unreachable', platformCode: 'EADDRINUSE' })), isTakenPort(null)])
      .toEqual([true, false, false, false])
  })
})

describe('createCallQueue: fs calls wait for room where Node would queue them', () => {
  it('runs at most `max` at once, starts the rest in order, and refuses none', async () => {
    const queue = createCallQueue(2)
    let running = 0
    let peak = 0
    const started: number[] = []
    const releases: Array<() => void> = []
    const calls = [0, 1, 2, 3, 4].map(async (n) => await queue(async () => {
      started.push(n)
      running += 1
      peak = Math.max(peak, running)
      await new Promise<void>((resolve) => { releases.push(resolve) })
      running -= 1
      return n
    }))
    await Promise.resolve()
    expect(started).toEqual([0, 1])
    while (releases.length > 0) {
      releases.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(await Promise.all(calls)).toEqual([0, 1, 2, 3, 4])
    expect(started).toEqual([0, 1, 2, 3, 4])
    expect(peak).toBe(2)
  })

  it('frees the place of a call that throws', async () => {
    const queue = createCallQueue(1)
    await expect(queue(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await queue(async () => 'next')).toBe('next')
  })
})

describe('a refusal no wait ends', () => {
  it('is thrown at once for a full quota, in the line and out of it', async () => {
    for (const retry of [retryLimited, retryLimitedInLine]) {
      let calls = 0
      const error = quota()
      await expect(retry(async () => { calls += 1; throw error }, async () => undefined)).rejects.toBe(error)
      expect(calls).toBe(1)
    }
  })

  it('does not count a full handle table, which another call gives room back to', async () => {
    let calls = 0
    await expect(retryLimitedInLine(async () => { calls += 1; if (calls === 1) throw noHandles(); return 'opened' }, async () => undefined)).resolves.toBe('opened')
  })

  it('is not waited for where it answers a call that was first refused as too frequent', async () => {
    let calls = 0
    const error = quota()
    await expect(retryLimitedInLine(async () => { calls += 1; throw calls === 1 ? limited() : error }, async () => undefined)).rejects.toBe(error)
    expect(calls).toBe(2)
  })
})
