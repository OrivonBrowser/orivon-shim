// Text the shim parses inert, in a realm that requires trusted types.

import { describe, expect, it } from 'vitest'
import { inertText } from '../trusted-text.js'

const requiring = (allowed: boolean): { realm: object, names: string[] } => {
  const names: string[] = []
  const realm = {
    trustedTypes: {
      createPolicy: (name: string, rules: { createHTML: (text: string) => string }) => {
        if (!allowed || names.includes(name)) throw new TypeError('refused by the trusted-types directive')
        names.push(name)
        return { createHTML: (text: string) => ({ trusted: rules.createHTML(text) }) }
      }
    }
  }
  return { realm, names }
}

describe('inertText', () => {
  it('is the realm\'s own trusted value, from one policy', () => {
    const { realm, names } = requiring(true)
    expect([inertText(realm, '<a>'), inertText(realm, '<b>')]).toEqual([{ trusted: '<a>' }, { trusted: '<b>' }])
    expect(names).toEqual(['orivon-electron'])
  })

  it('is the text itself where the realm has no trusted types or allows no policy of ours', () => {
    expect(inertText({}, '<a>')).toBe('<a>')
    expect(inertText(requiring(false).realm, '<a>')).toBe('<a>')
  })
})
