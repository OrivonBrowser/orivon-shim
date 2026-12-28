import { describe, expect, it } from 'vitest'
import { readDataAddress, readDataPage } from '../view-frame.js'

describe('a data: address', () => {
  it('keeps a percent sign that starts no escape, and reads the ones that do', () => {
    expect(readDataPage('data:text/html,<p style="width:100%">100% of %41</p>', undefined)?.html).toBe('<p style="width:100%">100% of A</p>')
  })

  it('is read in the charset it names, escaped bytes and all', () => {
    expect(readDataAddress('data:text/html;charset=iso-8859-1,<p>caf%E9</p>')?.text).toBe('<p>café</p>')
    expect(readDataAddress('data:text/plain,caf%C3%A9 %E2%82%AC')?.text).toBe('café €')
  })

  it('in base64 may have its padding escaped', () => {
    expect(readDataAddress('data:text/plain;base64,aGk%3D')?.text).toBe('hi')
  })
})
