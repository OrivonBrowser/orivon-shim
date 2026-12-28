import { describe, expect, it } from 'vitest'
import { fsCall } from '../effects.js'

describe('a WASI file call the broker refuses', () => {
  it('is not asked again for a full quota', () => {
    const call = fsCall('open', 'a', 'w')
    call.next()
    const quota = Object.assign(new Error('this write would exceed the app\'s declared storage quota'), { code: 'limit' })
    expect(() => call.throw(quota)).toThrow(quota)
  })
})
