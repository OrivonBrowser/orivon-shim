import { expect, test } from 'vitest'
import { codes } from '../errors.js'

test("an http2 error's stack opens with its name, code and message, as Node's does", () => {
  const cancel = new codes.ERR_HTTP2_STREAM_CANCEL(new Error('connect ECONNREFUSED 127.0.0.1:1'))
  expect(cancel.stack.split('\n')[0]).toBe('Error [ERR_HTTP2_STREAM_CANCEL]: The pending stream has been canceled (caused by: connect ECONNREFUSED 127.0.0.1:1)')
  expect(cancel.stack).toMatch(/\n {4}at /)
  expect(new codes.ERR_HTTP2_INVALID_SETTING_VALUE.RangeError('headerTableSize', -1, 0, 1).stack.split('\n')[0]).toBe('RangeError [ERR_HTTP2_INVALID_SETTING_VALUE]: Invalid value for setting "headerTableSize": -1')
  expect(Object.keys(cancel)).not.toContain('stack')
})
