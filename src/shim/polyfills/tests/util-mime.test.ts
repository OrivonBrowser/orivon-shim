// util.MIMEType and util.MIMEParams against Node 24's own classes: the shape of both (property lists, descriptors,
// names, lengths), then a hand list of inputs for each rule of the WHATWG MIME Sniffing parser and a seeded
// generator of strings made of its pieces. Every case builds both and compares what they print, list and throw.

import { MIMEParams as NodeParams, MIMEType as NodeType } from 'node:util'
import { describe, expect, it } from 'vitest'
import util, { MIMEParams, MIMEType } from '../util.js'

type Ctor = new (input: unknown) => MIMEType

/** What a call answers or throws, in a form two answers can be compared in. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { error: { name, code, message, keys: Object.keys(error as object) } }
  }
}

/** Everything a MIMEType shows of itself. */
function state (type: MIMEType): unknown {
  return {
    type: type.type,
    subtype: type.subtype,
    essence: type.essence,
    string: String(type),
    json: JSON.stringify(type),
    params: String(type.params),
    entries: [...type.params.entries()],
    keys: [...type.params.keys()],
    values: [...type.params.values()],
    iterated: [...type.params],
    sameIterator: type.params[Symbol.iterator] === type.params.entries
  }
}

function describeInput (Type: Ctor, input: unknown): unknown {
  return outcome(() => state(new Type(input)))
}

function expectSame (input: unknown): void {
  expect(describeInput(MIMEType as Ctor, input), `input ${JSON.stringify(input)}`).toEqual(describeInput(NodeType as unknown as Ctor, input))
}

/** A small seeded generator (mulberry32), so a failing case is the same on every run. */
function seeded (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const HAND = [
  'text/html', 'TEXT/HTML', 'text/html;charset=utf-8', 'text/html; charset=utf-8', 'text/html ; charset=utf-8',
  'text/html;charset=UTF-8;CHARSET=latin1', 'TEXT/HTML;CHARSET=GBK', ' \t\r\ntext/html', 'text/html \t\r\n', 'text/html ',
  'text', 'text/', '/html', '/', '', ' ', 'text/ html', 'te xt/html', 'text/ht ml', 'text/html/extra', 'text//html',
  'text/html;', 'text/html;;', 'text/html;;;a=b', 'text/html;a', 'text/html;a=', 'text/html;=b', 'text/html;a=b;c', 'text/html;a=b;c=',
  'text/html;a="b"', 'text/html;a="b', 'text/html;a="b\\', 'text/html;a="b\\"c"', 'text/html;a="b\\\\c"', 'text/html;a="b"c', 'text/html;a="b";c=d',
  'text/html;a=""', 'text/html;a="";b=c', 'text/html;a="\\', 'text/html;a="\\"', 'text/html;a=b c', 'text/html;a=b\tc', 'text/html;a= b ',
  'text/html;a=b\u0000c', 'text/html;a=b\u007fc', 'text/html;a=b\u0080c', 'text/html;a=bÿc', 'text/html;a=bĀc', 'text/html;a=b\u{1F600}',
  'text/html;a="bĀc"', 'text/html;a=(', 'text/html;a=)', 'text/html;a=,', 'text/html;a=/', 'text/html;a=:', 'text/html;a=<', 'text/html;a=@', 'text/html;a=[',
  'text/html;(a)=b', 'text/html;a b=c', 'text/html; a=b; c=d', 'text/html;a=b;a=c', 'text/html;A=b;a=c', 'text/html;a="\\"";b=c',
  'text/html;charset="utf-8"', 'text/html;charset=\'utf-8\'', 'text/html;charset=utf-8;', 'text/html;a=b=c', 'text/html;a==b',
  'text/html;a="b;c";d=e', 'text/html;a=b;;;c=d', 'text/html;\ta=b', 'text/html;\ra=b', 'text/html;\na=b',
  'a/b+c', 'a/b.c', "a/b!#$%&'*+-.^_`|~", 'a/b(c)', 'a/b,c', 'a/b@c', 'é/html', 'text/é', 'text/html;é=b',
  'image/svg+xml;charset=utf-8', 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
  'multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW', 'text/html;a="b"é', 'text/html;a=é',
  '\u{1F600}/a', 'text/\u{1F600}', 123, null, undefined, {}, [], true, ['text/html'], { toString: () => 'text/html;a=b' }
]

function generate (random: () => number): string[] {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
  const ws = ['', '', ' ', '\t', '\r\n', ' \t ', ' ', '\n']
  const tokens = ['text', 'TEXT', 'html', 'HTML', 'a', 'Z', 'x-y', 'a+b', "!#$%&'*+-.^_`|~", '0', 'é', 'a b', '', '"', ';', '=', '/', '\\']
  const values = ['b', 'B', '', ' ', '"b"', '"b', '"b\\"c"', '"b\\\\"', '"\\', '"\\"', '"a;b"', 'a b', 'a"b', '(', 'é', 'Ā', '\u0000', '\u007f', '"é"', '"Ā"', '""', '"" ', 'x\ty', '"x\ty"', '\\', "'q'", 'a=b']
  const names = ['a', 'A', 'charset', 'CHARSET', 'b', '', ' ', 'a b', '"a"', 'é', 'x-y', 'a=b', '!']
  return Array.from({ length: 2500 }, () => {
    let text = pick(ws) + pick(tokens) + (random() < 0.9 ? '/' : '') + pick(tokens) + pick(ws)
    const count = Math.floor(random() * 5)
    for (let i = 0; i < count; i++) {
      text += ';'.repeat(1 + Math.floor(random() * 2)) + pick(ws) + pick(names) + (random() < 0.9 ? pick(ws) + '=' + pick(ws) : '') + pick(values) + pick(ws)
    }
    return text
  })
}

describe('MIMEType parsing against Node', () => {
  it('prints, lists and throws as Node does for the hand-written inputs', () => {
    for (const input of HAND) expectSame(input)
  })

  it('prints, lists and throws as Node does for generated inputs', () => {
    const inputs = generate(seeded(24111))
    const wrong = inputs.filter((input) => JSON.stringify(describeInput(MIMEType as Ctor, input)) !== JSON.stringify(describeInput(NodeType as unknown as Ctor, input)))
    expect(wrong).toEqual([])
  })

  it('tells where in the text the syntax broke, as Node does', () => {
    expect(() => new MIMEType('te xt/html')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_MIME_SYNTAX', message: 'The MIME syntax for a type in "te xt/html" is invalid at 2' }))
    expect(() => new MIMEType('text/ht ml')).toThrow(expect.objectContaining({ message: 'The MIME syntax for a subtype in "text/ht ml" is invalid at 2' }))
    expect(() => new MIMEType('text')).toThrow(expect.objectContaining({ message: 'The MIME syntax for a type in "text" is invalid' }))
    expect(() => new MIMEType('text')).toThrow(TypeError)
  })
})

describe('MIMEType on runs of whitespace', () => {
  /** The characters `String.prototype.charCodeAt` read while `run` ran: the parser reads its text one code unit at a time there. */
  function charactersRead (run: () => void): number {
    const original = String.prototype.charCodeAt
    let read = 0
    String.prototype.charCodeAt = function (this: string, index: number): number {
      read++
      return original.call(this, index)
    }
    try {
      run()
    } finally {
      String.prototype.charCodeAt = original
    }
    return read
  }

  /** Parses the text and its parameters, as far as it parses: a subtype with a run inside it is refused, after the same reads. */
  const parseAll = (text: string): void => {
    try {
      new MIMEType(text).params.get('x')
    } catch {}
  }

  it('prints, lists and throws as Node does on runs of HTTP whitespace and of whitespace that is not', () => {
    const runs = [' ', '\t', '\r\n', ' \t\r\n ', ' '.repeat(7), '\t'.repeat(300), ' \r\n\t'.repeat(500), '\v', '\f', '\u00a0', '\u2003', ' \u00a0 ', '\u00a0 ', ' \u00a0']
    const before = ['a/b', 'a/b;x=y', 'a/b;x="y"', 'a/b;x=y;z=w', ' a/b', 'a/b;x=', 'a/b;x']
    const after = ['', 'x', 'z', ';', '=', ';x=y', '\u00a0', '\v', '"']
    for (const head of before) {
      for (const run of runs) {
        for (const tail of after) expectSame(head + run + tail)
      }
    }
  })

  it('reads back over the whitespace that ends a text or a value and no further', () => {
    for (const size of [2000, 4000]) {
      // A run inside the text, followed by a character: the text, the subtype and the value each end at that character.
      expect(charactersRead(() => parseAll('a/b;x=y' + ' '.repeat(size) + 'z'))).toBeLessThanOrEqual(8)
      expect(charactersRead(() => parseAll('a/b' + '\t'.repeat(size) + 'x'))).toBeLessThanOrEqual(8)
      // A run at the end of the text: read once for the text and once for the value, each as long as the run.
      const trailing = charactersRead(() => parseAll('a/b;x=y' + ' '.repeat(size)))
      expect(trailing).toBeGreaterThanOrEqual(size)
      expect(trailing).toBeLessThanOrEqual(2 * (size + 1) + 8)
    }
  })

  it('reads twice the characters for a run twice as long', () => {
    const work = (size: number): number => charactersRead(() => parseAll('a/b;x=y' + '\r'.repeat(size)))
    expect(work(2000)).toBeGreaterThan(2000)
    expect(work(4000)).toBeLessThan(work(2000) * 2.2)
  })
})

describe('MIMEType and MIMEParams mutation against Node', () => {
  const SETTER_VALUES = ['text', 'TEXT', 'a/b', '', ' ', 'é', 'a b', 'x-y', "a'b", 1, null, undefined, {}, ['a'], true]
  const PARAM_NAMES = ['a', 'A', 'charset', '', 'a b', 'é', 'x-y', "!#$%&'*+-.^_`|~", '(', '"', 1, null, undefined, {}, ['a'], true]
  const PARAM_VALUES = ['b', '', ' b ', 'a b', 'a;b', 'a"b', 'a\\b', 'é', 'Ā', '\u007f', '\u0000', 'a\tb', '\n', 1, null, undefined, {}, true]

  function both (action: (type: MIMEType) => unknown, input = 'text/html;charset=utf-8;a=b'): void {
    const ours = new MIMEType(input)
    const theirs = new (NodeType as unknown as Ctor)(input)
    expect(outcome(() => action(ours)), 'result').toEqual(outcome(() => action(theirs)))
    expect(state(ours), 'state afterwards').toEqual(state(theirs))
  }

  it('sets type and subtype, or refuses, as Node does', () => {
    for (const value of SETTER_VALUES) {
      both((type) => { type.type = value as string })
      both((type) => { type.subtype = value as string })
    }
  })

  it('refuses a Symbol for type, subtype and the constructor as Node does', () => {
    both((type) => { type.type = Symbol('x') as unknown as string })
    both((type) => { type.subtype = Symbol('x') as unknown as string })
    expect(outcome(() => new MIMEType(Symbol('x') as unknown as string))).toEqual(outcome(() => new (NodeType as unknown as Ctor)(Symbol('x'))))
  })

  it('sets, gets, tests and deletes parameters as Node does', () => {
    for (const name of PARAM_NAMES) {
      for (const value of PARAM_VALUES) both((type) => { type.params.set(name, value); return [type.params.get(name), type.params.has(name)] })
      both((type) => [type.params.get(name), type.params.has(name)])
      both((type) => { type.params.delete(name) })
    }
  })

  it('keeps parameters in the order they were set, and a repeated set in the old place', () => {
    both((type) => { type.params.set('z', '1'); type.params.set('a', '2'); type.params.set('charset', 'x') })
    both((type) => { type.params.delete('charset'); type.params.set('charset', 'y') })
  })

  it('encodes the values toString writes: a token as it is, anything else quoted with its quotes and backslashes escaped', () => {
    both((type) => { type.params.set('q', 'a b'); type.params.set('e', ''); type.params.set('x', 'a"b\\c'); return String(type) })
    both((type) => { type.params.set('t', "!#$%&'*+-.^_`|~"); return type.toString() })
  })

  it('refuses a name or value no parameter can hold, with the index of the character', () => {
    expect(() => new MIMEType('a/b').params.set('a b', 'c')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_MIME_SYNTAX', message: 'The MIME syntax for a parameter name in "a b" is invalid at 1' }))
    expect(() => new MIMEType('a/b').params.set('a', 'cĀ')).toThrow(expect.objectContaining({ message: 'The MIME syntax for a parameter value in "cĀ" is invalid at 1' }))
    expect(() => new MIMEType('a/b').params.set('', 'c')).toThrow(expect.objectContaining({ message: 'The MIME syntax for a parameter name in "" is invalid' }))
  })

  it('shares one params object, so a set through it shows in the type', () => {
    const type = new MIMEType('text/html')
    expect(type.params).toBe(type.params)
    type.params.set('charset', 'utf-8')
    expect(String(type)).toBe('text/html;charset=utf-8')
    expect(type.params.get('missing')).toBeNull()
  })
})

describe('the shape of the classes', () => {
  /** What a property says of itself, without the function bodies (those cannot be equal). */
  function shape (target: object): unknown {
    return Reflect.ownKeys(target).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(target, key)!
      const part = (value: unknown): unknown => (typeof value === 'function' ? { function: value.name, length: value.length, kind: Object.prototype.toString.call(value) } : typeof value === 'object' && value !== null ? 'an object' : value)
      return [String(key), { enumerable: descriptor.enumerable, configurable: descriptor.configurable, writable: descriptor.writable, value: part(descriptor.value), get: part(descriptor.get), set: part(descriptor.set) }]
    })
  }

  it('MIMEType has Node\'s own properties, accessors and prototype', () => {
    expect(shape(MIMEType)).toEqual(shape(NodeType))
    expect(shape(MIMEType.prototype)).toEqual(shape(NodeType.prototype))
    expect(MIMEType.name).toBe('MIMEType')
    expect(MIMEType.length).toBe(NodeType.length)
  })

  it('MIMEParams has Node\'s own properties, with no helper left on the class', () => {
    expect(shape(MIMEParams)).toEqual(shape(NodeParams))
    expect(shape(MIMEParams.prototype)).toEqual(shape(NodeParams.prototype))
    expect(MIMEParams.length).toBe(NodeParams.length)
    expect(Object.getOwnPropertyNames(MIMEParams)).not.toContain('instantiateMimeParams')
  })

  it('toJSON is toString, and the iterator is entries, by identity as in Node', () => {
    expect(MIMEType.prototype.toJSON).toBe(MIMEType.prototype.toString)
    expect(MIMEParams.prototype.toJSON).toBe(MIMEParams.prototype.toString)
    expect(MIMEParams.prototype[Symbol.iterator]).toBe(MIMEParams.prototype.entries)
  })

  it('answers Object.prototype.toString as Node does, and has no string tag', () => {
    expect(Object.prototype.toString.call(new MIMEType('a/b'))).toBe(Object.prototype.toString.call(new (NodeType as unknown as Ctor)('a/b')))
    expect(Object.prototype.toString.call(new MIMEParams())).toBe(Object.prototype.toString.call(new NodeParams()))
  })

  it('cannot be called without new, and refuses a receiver that is not an instance', () => {
    expect(() => (MIMEType as unknown as () => void)()).toThrow(TypeError)
    expect(() => (MIMEParams.prototype.get as (n: string) => unknown).call({}, 'x')).toThrow(TypeError)
    expect(() => Reflect.get(MIMEType.prototype, 'type', {})).toThrow(TypeError)
    expect(outcome(() => MIMEParams.prototype.has.call({} as MIMEParams, 'x'))).toEqual(outcome(() => NodeParams.prototype.has.call({} as MIMEParams, 'x')))
  })

  it('a MIMEParams made by hand starts empty and takes parameters', () => {
    const params = new MIMEParams()
    expect([...params]).toEqual([])
    params.set('a', 'b')
    expect(String(params)).toBe('a=b')
  })

  it('is on the util module', () => {
    expect(util.MIMEType).toBe(MIMEType)
    expect(util.MIMEParams).toBe(MIMEParams)
  })
})
