// `domain`, held to Node 24.11.1 by running each scenario in the page's polyfills and in a Node beside them
// (domain-support.ts). A scenario schedules its steps apart (a few milliseconds each) so the order does not depend on how
// the two loops order a tick, an immediate and a timer. Where the page cannot do what Node does, the last block says
// what it does instead.

import { describe, expect, it } from 'vitest'
import { inNode, inShim } from './domain-support.js'

const T = "const t = (name, f) => { try { log(name, '=>', f()) } catch (e) { log(name, 'THROWS', e.name, e.code, e.message) } }; "
/** An error's own enumerable keys and the properties a domain puts on it. */
const E = "const er = (e) => [e instanceof Error ? e.message : String(e), typeof e === 'object' && e !== null ? Object.keys(e).join() : '', e && e.domain === d, e && e.domainThrown, !!(e && e.domainEmitter), !!(e && e.domainBound)]; "

const CASES: Record<string, string> = {
  'the module and what a domain looks like': `${T}
    log(Object.keys(domain), domain.create === domain.createDomain, domain.create.name, domain.create.length, domain.Domain.name, domain.Domain.length)
    log(domain.active, domain._stack.length, process.domain)
    const d = domain.create()
    log(EventEmitter.usingDomains)
    log(d instanceof domain.Domain, d instanceof EventEmitter, Object.getOwnPropertyNames(d), Object.keys(d), d.members, d.domain)
    log(Object.getOwnPropertyNames(domain.Domain.prototype))
    for (const k of ['enter', 'exit', 'add', 'remove', 'run', 'intercept', 'bind', '_errorHandler']) log(k, JSON.stringify(domain.Domain.prototype[k].name), domain.Domain.prototype[k].length, Object.getOwnPropertyDescriptor(domain.Domain.prototype, k).enumerable)
    log(Object.getOwnPropertyDescriptor(domain.Domain.prototype, 'members'))
    log(typeof d.dispose, 'dispose' in d)
    log(String(d), Object.prototype.toString.call(d), d.listenerCount('error'), d.listenerCount('newListener'), d.listenerCount('removeListener'))`,
  'creating a domain flips the emitter and defines process.domain': `
    const d = domain.create()
    const descriptor = Object.getOwnPropertyDescriptor(process, 'domain')
    log('after', EventEmitter.usingDomains, process.domain, typeof descriptor.get, typeof descriptor.set, descriptor.enumerable, descriptor.configurable)
    const ee = new EventEmitter()
    log(ee.domain, Object.getOwnPropertyDescriptor(ee, 'domain'), Object.keys(ee))`,
  'run enters the domain and leaves it, and answers what the function answers': `${T}
    const d = domain.create()
    let thisValue
    const answer = d.run(function (a, b) { thisValue = this === d; log('inside', domain.active === d, process.domain === d, domain._stack.length, a, b); return 42 }, 1, 2)
    log('answer', answer, thisValue, domain.active, process.domain, domain._stack.length)
    t('run with no function', () => d.run())
    t('run with a number', () => d.run(5))
    log('after a throw', domain.active === d, domain._stack.length)`,
  'nested runs, enter and exit': `
    const a = domain.create(), b = domain.create()
    a.run(() => {
      b.run(() => { log('inner', domain.active === b, domain._stack.length, process.domain === b) })
      log('outer again', domain.active === a, domain._stack.length)
    })
    log('out', domain.active, domain._stack.length)
    a.enter(); b.enter(); a.enter()
    log('entered', domain._stack.length, domain.active === a)
    b.exit()
    log('b.exit pops to below b', domain._stack.length, domain.active === a)
    b.exit()
    log('exit of a domain not entered does nothing', domain._stack.length)
    a.exit()
    log('all left', domain.active, process.domain, domain._stack.length)`,
  'add, remove and the domain of a member': `${T}
    const a = domain.create(), b = domain.create()
    const ee = new EventEmitter()
    a.add(ee)
    log(ee.domain === a, a.members.length, Object.getOwnPropertyDescriptor(ee, 'domain').enumerable)
    a.add(ee)
    log('twice', a.members.length)
    b.add(ee)
    log('moved', ee.domain === b, a.members.length, b.members.length)
    b.remove(ee)
    log('removed', ee.domain, b.members.length)
    b.remove(ee)
    log('removed again', ee.domain, b.members.length)
    a.add(b); b.add(a)
    log('circular', a.domain, b.domain === a, a.members.length, b.members.length)
    t('add null', () => a.add(null))
    const plain = {}
    a.add(plain)
    log('a plain object', plain.domain === a, a.members.length)`,
  'bind and intercept': `${T}${E}
    const d = domain.create()
    d.on('error', (e) => log('ERROR', ...er(e)))
    const target = { name: 'target' }
    const b = d.bind(function (x, y) { log('bound', this === target, x, y, domain.active === d, arguments.length); return x + y })
    log(b.name, b.length, Object.keys(b), b.domain === d, Object.getOwnPropertyDescriptor(b, 'domain').enumerable)
    log('bound result', b.call(target, 1, 2), domain.active)
    const i = d.intercept(function (x, y) { log('intercepted', this === target, x, y, domain.active === d, arguments.length); return 'done' })
    log(i.name, i.length, Object.keys(i))
    log('intercept result', i.call(target, null, 5, 6), domain.active)
    log('intercept with an error', i.call(target, new Error('first'), 5), domain.active)
    t('bind no function', () => d.bind()())
    t('intercept no function', () => d.intercept()(null))
    t('bound that throws', () => d.bind(() => { throw new Error('bound throw') })())
    log('left on the stack', domain._stack.length)`,
  'an emitter made inside a domain, and a domain made inside one': `
    const d = domain.create()
    d.run(() => {
      const ee = new EventEmitter()
      const inner = domain.create()
      log(ee.domain === d, inner.domain, Object.getOwnPropertyDescriptor(ee, 'domain').enumerable)
    })
    const ee = new EventEmitter()
    log('outside', ee.domain)`,
  'a throw in a tick reaches the error event, with what the domain adds to it': `${E}
    const d = domain.create()
    d.on('error', (e) => log('ERROR', ...er(e), 'active', domain.active, 'stack', domain._stack.length, process.domain))
    d.run(() => { process.nextTick(() => { log('tick', domain.active === d); throw new Error('from tick') }) })
    setTimeout(() => log('after', domain.active, domain._stack.length, process.domain), 20)`,
  'a throw in an immediate reaches the error event': `${E}
    const d = domain.create()
    d.on('error', (e) => log('ERROR', ...er(e), 'active', domain.active, 'stack', domain._stack.length))
    d.run(() => { setImmediate(() => { log('immediate', domain.active === d); throw new Error('from immediate') }) })`,
  'a value that is no object is handed over as it is': `
    const d = domain.create()
    d.on('error', (e) => log('ERROR', typeof e, e))
    d.run(() => { process.nextTick(() => { throw 'a string' }) })
    setTimeout(() => d.run(() => { process.nextTick(() => { throw 7 }) }), 10)
    setTimeout(() => d.run(() => { process.nextTick(() => { throw null }) }), 20)`,
  'a timer, an interval, a microtask and a resource made inside run carry the domain': `
    const d = domain.create()
    d.run(() => {
      setTimeout(() => log('timeout', domain.active === d, process.domain === d), 1)
      const interval = setInterval(() => { log('interval', domain.active === d); clearInterval(interval) }, 2)
      setImmediate(() => log('immediate', domain.active === d))
      process.nextTick(() => log('tick', domain.active === d))
      queueMicrotask(() => log('microtask', domain.active === d))
      const resource = new AsyncResource('Probe')
      setTimeout(() => resource.runInAsyncScope(() => log('resource', domain.active === d)), 3)
    })
    setTimeout(() => {
      log('outside', domain.active)
      const resource = new AsyncResource('Probe')
      d.run(() => {})
      resource.runInAsyncScope(() => log('resource made outside', domain.active))
    }, 25)`,
  'what is made outside a domain does not carry one, and a nested timer keeps the innermost': `
    const a = domain.create(), b = domain.create()
    setTimeout(() => log('outside', domain.active), 1)
    let nested = false
    a.run(() => { setTimeout(() => { log('a', domain.active === a); b.run(() => setTimeout(() => { log('b', domain.active === b); nested = true }, 1)) }, 1) })
    const end = setInterval(() => { if (nested) { clearInterval(end); log('end', domain.active, domain._stack.length) } }, 1)`,
  'an error event of an emitter in a domain with no listener goes to the domain': `${E}
    const d = domain.create()
    d.on('error', (e) => log('ERROR', ...er(e), 'active', domain.active, 'stack', domain._stack.length))
    const ee = new EventEmitter()
    d.add(ee)
    ee.emit('error', new Error('emitted'))
    log('went on')
    ee.emit('error')
    ee.emit('error', 'a string')
    ee.emit('error', 5)
    ee.emit('error', { message: 'plain' })
    log('end', domain.active, domain._stack.length)`,
  'an emitter with its own error listener keeps it, and an emitter outside any domain throws': `${T}
    const d = domain.create()
    d.on('error', (e) => log('DOMAIN', e.message))
    const own = new EventEmitter()
    d.add(own)
    own.on('error', (e) => log('OWN', e.message))
    own.emit('error', new Error('x'))
    const free = new EventEmitter()
    t('free emitter', () => free.emit('error', new Error('free')))
    t('free emitter, no argument', () => free.emit('error'))`,
  'an error event emitted inside a domain made no listener-less emitter run in the domain handler\'s own context': `${E}
    const d = domain.create()
    d.on('error', (e) => { log('handler', domain.active, domain._stack.length, process.domain); const inner = new EventEmitter(); log('emitter made in the handler', inner.domain) })
    d.run(() => { const ee = new EventEmitter(); ee.emit('error', new Error('e')); log('back', domain.active === d, domain._stack.length) })`,
  'an event emitted in a domain runs its listeners in it': `
    const d = domain.create()
    const ee = new EventEmitter()
    d.add(ee)
    ee.on('x', () => log('listener', domain.active === d, domain._stack.length))
    log(ee.emit('x'), domain.active, domain._stack.length)
    log(ee.emit('nothing'), domain.active)`,
  'a throw from an event handler is the caller\'s, and leaves the domain entered': `${T}
    const d = domain.create()
    const ee = new EventEmitter()
    d.add(ee)
    ee.on('x', () => { throw new Error('handler') })
    t('emit', () => ee.emit('x'))
    log('left', domain.active === d, domain._stack.length)
    d.exit()
    log('cleared', domain.active, domain._stack.length)`,
  'a domain error handler that throws goes to the next domain, then out': `${E}
    const outer = domain.create(), inner = domain.create()
    outer.on('error', (e) => log('OUTER', e.message, e.domain === outer))
    inner.on('error', (e) => { log('INNER', e.message); throw new Error('from the inner handler') })
    outer.run(() => inner.run(() => { process.nextTick(() => { throw new Error('first') }) }))`,
  'two domains on the stack: the innermost one with a handler takes it': `${E}
    const outer = domain.create(), inner = domain.create()
    outer.on('error', (e) => log('OUTER', e.message))
    inner.on('error', (e) => log('INNER', e.message, domain.active === outer, domain._stack.length))
    outer.run(() => inner.run(() => { process.nextTick(() => { throw new Error('x') }) }))`,
  'the outer domain takes what the inner one has no handler for': `
    const outer = domain.create(), inner = domain.create()
    outer.on('error', (e) => log('OUTER', e.message, e.domain === inner, e.domainThrown, domain.active, domain._stack.length))
    outer.run(() => inner.run(() => { process.nextTick(() => { throw new Error('x') }) }))`,
  'a domain with no error listener leaves the throw to the process': `
    const d = domain.create()
    process.on('uncaughtException', (e, origin) => log('PROCESS', e.message, origin, domain.active, domain._stack.length))
    d.run(() => { process.nextTick(() => { throw new Error('no handler') }) })`,
  'a domain with a handler wins over an uncaughtException listener': `
    const d = domain.create()
    d.on('error', (e) => log('DOMAIN', e.message))
    process.on('uncaughtException', (e) => log('PROCESS', e.message))
    d.run(() => { process.nextTick(() => { throw new Error('both') }) })
    setTimeout(() => process.nextTick(() => { throw new Error('outside any domain') }), 15)`,
  'the first uncaughtException listener is the domain\'s, and goes with the last': `
    const d = domain.create()
    const first = () => {}, second = () => {}
    log(process.listeners('uncaughtException').map((f) => f.name))
    process.on('uncaughtException', first)
    process.on('uncaughtException', second)
    log(process.listeners('uncaughtException').map((f) => f.name || 'anonymous'), process.listenerCount('uncaughtException'))
    process.off('uncaughtException', first)
    log(process.listenerCount('uncaughtException'))
    process.off('uncaughtException', second)
    log(process.listenerCount('uncaughtException'))`,
  'the capture callback is the domain\'s while one is in use': `${T}
    const d = domain.create()
    d.on('error', () => {})
    t('has, no domain entered', () => process.hasUncaughtExceptionCaptureCallback())
    d.run(() => { log('has, entered', process.hasUncaughtExceptionCaptureCallback()) })
    log('has, left', process.hasUncaughtExceptionCaptureCallback())
    let err
    try { process.setUncaughtExceptionCaptureCallback(() => {}) } catch (e) { err = e }
    log(err.name, err.code, err.message, String(err), err.stack.split('\\n')[0], err.stack.includes('-'.repeat(40)))
    t('null', () => process.setUncaughtExceptionCaptureCallback(null))`,
  'dispose is not a method of a domain': 'const d = domain.create(); log(typeof d.dispose, typeof domain.dispose, typeof d._disposed)',
  'a domain that has no error listener is entered with no capture callback': `
    const d = domain.create()
    d.run(() => log(process.hasUncaughtExceptionCaptureCallback()))
    d.on('error', () => {})
    d.run(() => log(process.hasUncaughtExceptionCaptureCallback()))
    d.removeAllListeners('error')
    d.run(() => log(process.hasUncaughtExceptionCaptureCallback()))`
}

/** Cases whose lines come in the order the loop runs a timer, an immediate and a tick, which the page and Node order apart. */
const ORDER_FREE = new Set(['a timer, an interval, a microtask and a resource made inside run carry the domain'])

describe('domain, beside Node 24.11.1', () => {
  it.each(Object.entries(CASES))('%s', async (name, body) => {
    const node = inNode(body)
    const page = await inShim(body)
    if (ORDER_FREE.has(name)) expect([...page.log].sort()).toEqual([...node.log].sort())
    else expect(page.log).toEqual(node.log)
    expect(page.crashed).toBe(node.crashed)
  })
})

// A resource made in a domain enters it for every scope it runs, and Node tells `after` of an `AsyncResource` scope from a
// `finally`, so an error thrown inside the scope finds no domain entered there. Only a tick, an immediate or a timer whose
// callback throws leaves the domain entered for the error, which Node does by not telling `after` at all.
const SCOPES: Record<string, string> = {
  'an error thrown in a resource scope run from an immediate is the program\'s': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message))
    let r; d.run(() => { r = new AsyncResource('X') })
    setImmediate(() => r.runInAsyncScope(() => { log('scope', process.domain === d); throw new Error('ar') }))`,
  'an error thrown in a resource scope run from a tick is the program\'s': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message))
    const r = d.run(() => new AsyncResource('X'))
    process.nextTick(() => r.runInAsyncScope(() => { throw new Error('ar-tick') }))`,
  'an error thrown in a resource scope is the caller\'s to catch': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message))
    const r = d.run(() => new AsyncResource('X'))
    setImmediate(() => { try { r.runInAsyncScope(() => { throw new Error('caught by caller') }) } catch (e) { log('caller caught', e.message, process.domain === undefined || process.domain === null, domain._stack.length) } })`,
  'a resource scope inside a domain\'s own tick leaves that tick\'s domain for the error': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message, e.domainThrown))
    d.run(() => { const r = new AsyncResource('X'); process.nextTick(() => r.runInAsyncScope(() => { throw new Error('ar-in-d-tick') })) })`,
  'a resource scope inside a domain\'s own immediate leaves that immediate\'s domain for the error': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message, e.domainThrown))
    d.run(() => { const r = new AsyncResource('X'); setImmediate(() => r.runInAsyncScope(() => { throw new Error('ar-in-d-immediate') })) })`,
  'a tick and an immediate made in a domain, and one made by its timer, still give it the error': `
    const d = domain.create(); d.on('error', (e) => log('D', e.message))
    d.run(() => {
      process.nextTick(() => { throw new Error('tick') })
      setImmediate(() => { throw new Error('immediate') })
      setTimeout(() => setImmediate(() => { throw new Error('immediate of a timer') }), 30)
    })`
}

describe('domain, a resource scope and the loop\'s own callbacks, beside Node 24.11.1', () => {
  it.each(Object.entries(SCOPES))('%s', async (_name, body) => {
    const node = inNode(body)
    const page = await inShim(body)
    expect(page.log).toEqual(node.log)
    expect(page.crashed).toBe(node.crashed)
    expect(page.crashes).toEqual(node.crashes)
  })
})
