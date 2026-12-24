import { describe, expect, it } from 'vitest'
import { holdFocus, inFocusOrder } from '../focus-order.js'

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('the order of focus and blur', () => {
  it('delivers at once where nothing is waited for', () => {
    const realm = {}
    const heard: string[] = []
    holdFocus(realm, () => undefined)
    inFocusOrder(realm, 'focus', () => { heard.push('focus') })
    inFocusOrder(realm, 'blur', () => { heard.push('blur') })
    expect(heard).toEqual(['focus', 'blur'])
  })

  it('holds a focus until its read answers, and lets no blur pass it', async () => {
    const realm = {}
    const heard: string[] = []
    let answer: () => void = () => {}
    holdFocus(realm, async () => await new Promise<void>((resolve) => { answer = resolve }))
    inFocusOrder(realm, 'focus', () => { heard.push('focus') })
    inFocusOrder(realm, 'blur', () => { heard.push('blur') })
    await settle()
    expect(heard).toEqual([])
    answer()
    await settle()
    expect(heard).toEqual(['focus', 'blur'])
    inFocusOrder(realm, 'blur', () => { heard.push('next') })
    expect(heard).toEqual(['focus', 'blur', 'next'])
  })
})
