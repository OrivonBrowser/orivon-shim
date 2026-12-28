import { describe, expect, it } from 'vitest'
import { srcsetCandidates, srcsetOf } from '../srcset.js'

describe('the candidates of a srcset', () => {
  it('each address with its descriptor', () => {
    expect(srcsetCandidates(' a.png 1x,  b.png\t2x ,c.png 300w')).toEqual([{ url: 'a.png', rest: '1x' }, { url: 'b.png', rest: '2x' }, { url: 'c.png', rest: '300w' }])
  })

  it('an address keeps the commas inside it, a data: address among them', () => {
    expect(srcsetCandidates('app://x/a.png 1x, data:image/png;base64,AAAA 2x')).toEqual([{ url: 'app://x/a.png', rest: '1x' }, { url: 'data:image/png;base64,AAAA', rest: '2x' }])
    expect(srcsetCandidates('https://img.example/w_1,h_2/a.jpg 1x')).toEqual([{ url: 'https://img.example/w_1,h_2/a.jpg', rest: '1x' }])
  })

  it('a comma that ends an address ends its candidate', () => {
    expect(srcsetCandidates('a.png, b.png,, c.png 2x,')).toEqual([{ url: 'a.png', rest: '' }, { url: 'b.png', rest: '' }, { url: 'c.png', rest: '2x' }])
  })

  it('a comma inside parentheses belongs to the descriptor', () => {
    expect(srcsetCandidates('a.png future(1,2), b.png')).toEqual([{ url: 'a.png', rest: 'future(1,2)' }, { url: 'b.png', rest: '' }])
  })

  it('is written back as it is read', () => {
    const text = 'data:image/png;base64,AAAA 2x, b.png'
    expect(srcsetOf(srcsetCandidates(text))).toBe(text)
    expect(srcsetCandidates(' ,, ')).toEqual([])
  })
})
