// The `integrity` of a script or style sheet the shim runs or writes itself.

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { meetsIntegrity } from '../integrity.js'

const bytes = new TextEncoder().encode('let a = 1')
const of = (algorithm: string): string => `${algorithm}-${createHash(algorithm).update(bytes).digest('base64')}`
const wrong = (algorithm: string): string => `${algorithm}-AAAA`

describe('integrity', () => {
  it('is met by any digest of the strongest algorithm named, and by a value that names none', async () => {
    const values = [of('sha256'), `${wrong('sha384')} ${of('sha384')}`, `${of('sha256').replace(/=+$/, '')}?opt`, '', null, 'md5-abc']
    expect(await Promise.all(values.map(async (value) => await meetsIntegrity(value, bytes)))).toEqual(values.map(() => true))
  })

  it('is not met by a wrong digest, nor by a weaker one where a stronger is wrong', async () => {
    expect([await meetsIntegrity(wrong('sha256'), bytes), await meetsIntegrity(`${of('sha256')} ${wrong('sha512')}`, bytes)]).toEqual([false, false])
  })
})
