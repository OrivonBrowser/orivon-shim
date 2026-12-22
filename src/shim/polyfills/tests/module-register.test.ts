// `module.register`'s asynchronous `resolve` and `load` chain beside Node's. A registration lasts for the process, so
// every hook here acts only on specifiers of its own case.

import { describe, it } from 'vitest'
import { importSides } from '../../tests/support/import-sides.js'

const { compare } = importSides()

const HOOKS = `
let data
export async function initialize (given) { data = given; await null }
export async function resolve (specifier, context, next) {
  if (specifier === 'virtual:a') return { url: 'virtual:a', shortCircuit: true }
  if (specifier === 'virtual:ask') return { url: 'virtual:ask?' + encodeURIComponent(JSON.stringify([context.conditions, context.parentURL.endsWith('scenario.mjs'), context.importAttributes, Object.keys(context).sort(), data])), shortCircuit: true }
  if (specifier === 'case:no-short-circuit') return { url: 'file:///x' }
  if (specifier === 'case:bad-url') return { url: 5, shortCircuit: true }
  if (specifier === 'case:not-object') return 3
  if (specifier === 'case:redirect') return next(context.parentURL.replace('scenario.mjs', 'target.mjs'), context)
  return next(specifier, context)
}
export async function load (url, context, next) {
  if (url === 'virtual:a') return { format: 'module', source: 'export default "virtual"', shortCircuit: true }
  if (url.startsWith('virtual:ask')) return { format: 'json', source: decodeURIComponent(url.slice(12)), shortCircuit: true }
  const result = await next(url, context)
  if (url.endsWith('upper.mjs')) return { ...result, source: String(new TextDecoder().decode(result.source)).replace('abc', 'ABC') }
  if (url.endsWith('bad-format.mjs')) return { ...result, format: 'zzz' }
  if (url.endsWith('no-source.mjs')) return { format: 'module', shortCircuit: true }
  if (url.endsWith('no-next.mjs')) return { format: 'module', source: '' }
  return result
}
`

describe('the hooks of register', () => {
  it('resolve and load, take data, and refuse a bad answer with Node\'s errors', async () => {
    await compare({
      files: {
        'hooks.mjs': HOOKS,
        'target.mjs': 'export default "target"',
        'upper.mjs': 'export default "abc"',
        'bad-format.mjs': '1',
        'no-source.mjs': '1',
        'no-next.mjs': '1'
      },
      body: `const registered = register('./hooks.mjs', at('scenario.mjs'), { data: { n: 1 } })
        const out = [registered === undefined]
        for (const name of ['virtual:a', 'virtual:ask', 'case:redirect', at('upper.mjs'), 'node:path', at('bad-format.mjs'), at('no-source.mjs'), at('no-next.mjs'), 'case:no-short-circuit', 'case:bad-url', 'case:not-object']) {
          try {
            const m = await imp(name, name === 'virtual:ask' ? { with: { type: 'json' } } : undefined)
            out.push(name === 'node:path' ? typeof m.default.join : m.default)
          } catch (error) {
            out.push([error.constructor.name, error.code, error.message.split('?')[0]])
          }
        }
        return out`
    })
  })

  it('runs a later registration first, and chains registerHooks with it', async () => {
    await compare({
      files: {
        'one.mjs': "export async function resolve (s, c, next) { if (s === 'order:x') return { url: 'data:text/javascript,export default \"one\"', shortCircuit: true }; return next(s, c) }",
        'two.mjs': "export async function resolve (s, c, next) { if (s === 'order:x') { const r = await next(s, c); return { ...r, url: r.url.replace('one', 'two-over-one') } } return next(s, c) }"
      },
      body: `register(at('one.mjs'))
        register(new URL(at('two.mjs')))
        const seen = []
        const handle = registerHooks({ resolve (s, context, next) { if (s === 'order:x') seen.push(context.conditions.join()); return next(s, context) } })
        const first = (await imp('order:x')).default
        handle.deregister()
        return [first, seen.length]`
    })
  })
})
