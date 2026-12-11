// What a hidden window's frame takes from the tab's realm, between two realms that each have every built-in class
// of their own (`support/two-realms.ts`: `vm` contexts of Node, as a browser's tab and frame are).

import { describe, expect, it } from 'vitest'
import { NODE_GLOBALS, joinTabRealm } from '../frame-realm.js'
import { bareRealm, tabRealm } from './support/two-realms.js'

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
