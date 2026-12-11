// What a hidden window's frame takes from the tab's realm, between two realms that each have every built-in class
// of their own (`support/two-realms.ts`: `vm` contexts of Node, as a browser's tab and frame are).

import { describe, expect, it } from 'vitest'
import { BYTE_CLASSES, ERROR_CLASSES, NODE_GLOBALS, joinTabRealm } from '../frame-realm.js'
import { bareRealm, tabRealm, type TestRealm } from './support/two-realms.js'

describe('Node\'s globals in a frame', () => {
  it('has none of them as a browser makes it, and a script built for Node stops at its first line', () => {
    const frame = bareRealm()
    expect(frame.run('[typeof process, typeof Buffer, typeof global, typeof setImmediate, typeof clearImmediate].join()')).toBe('undefined,undefined,undefined,undefined,undefined')
    expect(() => frame.run("var marker = Buffer.from('e')")).toThrow('Buffer is not defined')
  })

  it('are the tab\'s, and `global` is the frame\'s own window', () => {
    const [tab, frame] = [tabRealm(), bareRealm()]
    joinTabRealm(frame.global, tab.global)

    for (const name of NODE_GLOBALS) expect([name, frame.global[name] === tab.global[name]]).toEqual([name, true])
    expect(NODE_GLOBALS).toEqual(['process', 'Buffer', 'setImmediate', 'clearImmediate'])
    expect(frame.run('global === globalThis')).toBe(true)
    expect(frame.global.global).not.toBe(tab.global.global)

    // Read bare, as a bundle built for Node reads them at its top.
    expect(frame.run("var marker = Buffer.from([101]); typeof process.versions.node + ' ' + marker.length + ' ' + typeof global.setImmediate")).toBe('string 1 function')
    frame.run('globalThis.calls = []; const kept = setImmediate((value) => { calls.push(value) }, 1); clearImmediate(setImmediate(() => { calls.push(2) })); kept')
    for (const run of tab.global.ran as Array<() => void>) run()
    expect(frame.run('calls.join()')).toBe('1')
  })

  it('holds each as the tab holds it, and an app may replace any of them', () => {
    const [tab, frame] = [tabRealm(), bareRealm()]
    joinTabRealm(frame.global, tab.global)
    const descriptor = (name: string): PropertyDescriptor | undefined => Object.getOwnPropertyDescriptor(frame.global, name)

    // Node's own descriptor for `Buffer`, and plain properties for the rest.
    expect(descriptor('Buffer')).toMatchObject({ writable: true, configurable: true, enumerable: false })
    for (const name of ['process', 'global', 'setImmediate', 'clearImmediate']) expect([name, descriptor(name)]).toEqual([name, expect.objectContaining({ writable: true, configurable: true, enumerable: true })])
    expect(frame.run("'use strict'; Buffer = 1; setImmediate = 2; clearImmediate = 3; global = 4; process = 5; [Buffer, setImmediate, clearImmediate, global, process].join()")).toBe('1,2,3,4,5')
    expect(typeof tab.global.Buffer).toBe('function')
  })

  it('leaves what the frame has of its own, and gives no name the tab has not', () => {
    const [tab, frame] = [tabRealm(), bareRealm()]
    const own = frame.run('globalThis.setImmediate = () => 0; globalThis.global = { mine: true }; setImmediate')
    delete tab.global.Buffer
    joinTabRealm(frame.global, tab.global)

    expect(frame.global.setImmediate).toBe(own)
    expect(frame.run('global.mine')).toBe(true)
    expect(frame.global.clearImmediate).toBe(tab.global.clearImmediate)
    expect('Buffer' in frame.global).toBe(false)
  })

  it('gives a frame no `global` under a tab that has none of Node\'s globals', () => {
    const [tab, frame] = [bareRealm(), bareRealm()]
    joinTabRealm(frame.global, tab.global)
    expect(frame.run('[typeof process, typeof Buffer, typeof global, typeof setImmediate, typeof clearImmediate].join()')).toBe('undefined,undefined,undefined,undefined,undefined')
  })
})

/**
 * A module of the tab's runtime, as the frame's `require` answers it: it makes its values in the tab's realm, and
 * tests what it is handed against the tab's own classes.
 */
const TAB_MODULE = `
  globalThis.tabModule = {
    randomBytes: (size) => new Uint8Array(size),
    writeFile: (path, data) => { if (!(data instanceof Uint8Array)) throw Object.assign(new TypeError('The "data" argument must be an instance of Uint8Array'), { code: 'ERR_INVALID_ARG_TYPE' }); return data.length },
    readFile: (path) => { throw Object.assign(new Error("ENOENT: no such file or directory, open '" + path + "'"), { code: 'ENOENT' }) },
    join: (part) => { throw new TypeError('The "path" argument must be of type string') },
    isError: (value) => value instanceof Error,
    isBuffer: (value) => value instanceof ArrayBuffer,
    list: () => [1, 2],
    parsed: () => ({ root: '/' }),
    later: () => Promise.resolve(1)
  }
`

/** A tab with a module, and a frame that keeps the classes it began with as `first`: what its own platform goes on making its values from. */
function pair (join: boolean): { tab: TestRealm, frame: TestRealm } {
  const [tab, frame] = [tabRealm(), bareRealm()]
  tab.run(TAB_MODULE)
  frame.run(`globalThis.first = { ${[...BYTE_CLASSES, ...ERROR_CLASSES].join(', ')} }`)
  frame.global.tabModule = tab.global.tabModule
  frame.global.Buffer = tab.global.Buffer
  if (join) joinTabRealm(frame.global, tab.global)
  return { tab, frame }
}

describe('bytes and errors between a frame and its tab', () => {
  it('are two kinds as a browser makes the two realms: what one makes is no instance of the other\'s class', () => {
    const { frame } = pair(false)
    // A module of the tab makes bytes, and the frame's script tests them.
    expect(frame.run('tabModule.randomBytes(20) instanceof Uint8Array')).toBe(false)
    expect(frame.run('Buffer.from([101]) instanceof Uint8Array')).toBe(false)
    expect(frame.run('try { tabModule.readFile("/none") } catch (error) { error instanceof Error }')).toBe(false)
    // The frame makes bytes, and a module of the tab tests them.
    expect(() => frame.run('tabModule.writeFile("/a.bin", new Uint8Array([1, 2, 3]))')).toThrow('must be an instance of Uint8Array')
    expect(() => frame.run('Buffer.concat([new Uint8Array([1]), Buffer.from([2])])')).toThrow('must be an Array of Buffers')
  })

  it('are one kind once the frame has joined: bytes a module of the tab makes are instances of the frame\'s names', () => {
    const { frame } = pair(true)
    expect(frame.run('tabModule.randomBytes(20) instanceof Uint8Array')).toBe(true)
    expect(frame.run('const made = Buffer.from([101]); [made instanceof Uint8Array, made.buffer instanceof ArrayBuffer, new DataView(made.buffer) instanceof DataView].join()')).toBe('true,true,true')
    expect(frame.run('tabModule.randomBytes(2).constructor === Uint8Array')).toBe(true)
  })

  it('and bytes the frame\'s script makes are instances of the tab\'s classes, in a module of the tab', () => {
    const { tab, frame } = pair(true)
    expect(frame.run('tabModule.writeFile("/a.bin", new Uint8Array([1, 2, 3]))')).toBe(3)
    expect(frame.run('Array.from(Buffer.concat([new Uint8Array([1]), Buffer.from([2])])).join()')).toBe('1,2')
    expect(frame.run('tabModule.isBuffer(new ArrayBuffer(4))')).toBe(true)
    for (const name of BYTE_CLASSES) {
      const made = frame.run(name === 'ArrayBuffer' || name === 'SharedArrayBuffer' ? `new ${name}(8)` : name === 'DataView' ? 'new DataView(new ArrayBuffer(8))' : `new ${name}(1)`)
      expect([name, made instanceof (tab.global[name] as new () => unknown)]).toEqual([name, true])
    }
    expect(frame.run('new Int16Array(1) instanceof Uint8Array')).toBe(false)
  })

  it('and so are the bytes the frame\'s own platform makes, in the frame\'s script and in a module of the tab', () => {
    const { tab, frame } = pair(true)
    // The engine's own, made from the classes the realm began with whatever its names now hold.
    expect(frame.run('const memory = new WebAssembly.Memory({ initial: 1 }).buffer; [memory instanceof ArrayBuffer, tabModule.isBuffer(memory)].join()')).toBe('true,true')
    for (const name of BYTE_CLASSES) {
      const made = frame.run(name === 'ArrayBuffer' || name === 'SharedArrayBuffer' ? `new first.${name}(8)` : name === 'DataView' ? 'new first.DataView(new first.ArrayBuffer(8))' : `new first.${name}(1)`)
      const inFrame = frame.run(`(value) => value instanceof ${name}`) as (value: unknown) => boolean
      expect([name, inFrame(made), made instanceof (tab.global[name] as new () => unknown)]).toEqual([name, true, true])
    }
    expect(frame.run('tabModule.writeFile("/a.bin", new first.Uint8Array([1, 2]))')).toBe(2)
    expect(frame.run('Array.from(Buffer.concat([new first.Uint8Array([7])])).join()')).toBe('7')
    // A part of such a value is one too, and its type is still its own.
    expect(frame.run('const part = new first.Uint8Array([1, 2, 3]).subarray(1); [part instanceof Uint8Array, part.length, new first.Int16Array(1) instanceof Uint8Array, Object.prototype.toString.call(part)].join()')).toBe('true,2,false,[object Uint8Array]')
    // The class such a value names as its constructor is the one the realm began with.
    expect(frame.run('new first.Uint8Array(1).constructor === first.Uint8Array')).toBe(true)
  })

  it('makes an error one kind too: a module\'s, the frame\'s own, and the engine\'s', () => {
    const { tab, frame } = pair(true)
    const caught = (source: string): string => String(frame.run(`(() => { try { ${source} } catch (error) { return [error instanceof Error, error instanceof TypeError, tabModule.isError(error)].join() } })()`))
    expect(caught('tabModule.readFile("/none")')).toBe('true,false,true')
    expect(caught('tabModule.join(1)')).toBe('true,true,true')
    expect(caught('throw new RangeError("mine")')).toBe('true,false,true')
    expect(caught('null.missing')).toBe('true,true,true')
    expect(caught('JSON.parse("{")')).toBe('true,false,true')
    expect(caught('throw new first.Error("of the platform")')).toBe('true,false,true')
    expect(frame.run('(() => { try { JSON.parse("{") } catch (error) { return error instanceof SyntaxError } })()')).toBe(true)
    expect(frame.run('class Mine extends Error {}; const mine = new Mine("m"); [mine instanceof Mine, mine instanceof Error, tabModule.isError(mine), typeof mine.stack, new Error("x") instanceof Mine].join()')).toBe('true,true,true,string,false')
    for (const name of ERROR_CLASSES) expect([name, frame.global[name]]).toEqual([name, tab.global[name]])
  })

  it('leaves every other value its realm\'s own: an array, a plain object, a promise and a function are tested by what they are, not by a class', () => {
    const { frame } = pair(true)
    expect(frame.run('const list = tabModule.list(); [Array.isArray(list), list instanceof Array].join()')).toBe('true,false')
    expect(frame.run('const parsed = tabModule.parsed(); [typeof parsed, parsed instanceof Object, parsed.constructor === Object].join()')).toBe('object,false,false')
    expect(frame.run('const later = tabModule.later(); [typeof later.then, later instanceof Promise].join()')).toBe('function,false')
    expect(frame.run('[[] instanceof Array, ({}) instanceof Object, (() => {}) instanceof Function].join()')).toBe('true,true,true')
    // Bytes and errors inherit from the tab's classes, so they are no instances of the frame's `Object`.
    expect(frame.run('[new Uint8Array(1) instanceof Object, new Error("x") instanceof Object, typeof new Uint8Array(1)].join()')).toBe('false,false,object')
  })

  it('changes nothing in the tab\'s realm', () => {
    const [tab, untouched] = [tabRealm(), tabRealm()]
    const shape = (realm: TestRealm): string => String(realm.run(`JSON.stringify([
      Object.getOwnPropertyNames(globalThis).sort(),
      [${[...BYTE_CLASSES, ...ERROR_CLASSES].join(', ')}].map((made) => [made.name, Object.getOwnPropertyNames(made).sort(), Object.getOwnPropertySymbols(made).length, Object.getOwnPropertyNames(made.prototype).sort()]),
      Object.getPrototypeOf(Uint8Array.prototype) === Object.getPrototypeOf(Int8Array.prototype),
      Object.getPrototypeOf(Error.prototype) === Object.prototype,
      Object.getPrototypeOf(TypeError.prototype) === Error.prototype
    ])`))
    const before = shape(tab)
    joinTabRealm(bareRealm().global, tab.global)
    expect(shape(tab)).toBe(before)
    expect(before).toBe(shape(untouched))
  })

  it('holds each name as a realm holds its own class, joins once, and leaves a class the tab has not', () => {
    const { tab, frame } = pair(false)
    delete tab.global.Float64Array
    const own = frame.global.Float64Array
    joinTabRealm(frame.global, tab.global)
    joinTabRealm(frame.global, tab.global)

    expect(frame.global.Float64Array).toBe(own)
    // The name is assigned, so a window keeps the attributes its class had, not enumerable among them. A `vm`
    // context's global stores an assignment made from outside its realm on its sandbox object, as an enumerable
    // property, so here only what an app relies on is held: it may replace the name.
    for (const name of [...BYTE_CLASSES, ...ERROR_CLASSES].filter((listed) => listed !== 'Float64Array')) {
      expect([name, frame.global[name] === tab.global[name], Object.getOwnPropertyDescriptor(frame.global, name)]).toEqual([name, true, expect.objectContaining({ writable: true, configurable: true })])
    }
    expect(frame.run('tabModule.randomBytes(1) instanceof Uint8Array && new first.Uint8Array(1) instanceof Uint8Array')).toBe(true)
    expect(frame.run("'use strict'; Uint8Array = first.Uint8Array; Uint8Array === first.Uint8Array")).toBe(true)
  })

  it('names every class of bytes and of errors a realm of this engine has', () => {
    const realm = bareRealm()
    const bytes = realm.run("Object.getOwnPropertyNames(globalThis).filter((name) => /Array$|^DataView$/.test(name) && name !== 'Array' || /ArrayBuffer$/.test(name)).sort().join()")
    const errors = realm.run("Object.getOwnPropertyNames(globalThis).filter((name) => typeof globalThis[name] === 'function' && (globalThis[name] === Error || Object.getPrototypeOf(globalThis[name]) === Error)).sort().join()")
    expect([...BYTE_CLASSES].sort().join()).toBe(bytes)
    expect([...ERROR_CLASSES].sort().join()).toBe(errors)
  })
})
