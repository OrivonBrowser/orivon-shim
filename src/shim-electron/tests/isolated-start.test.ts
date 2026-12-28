// Where the runtime script starts the isolated-page agent: in a document with an origin of its own and nowhere else.

import { describe, expect, it } from 'vitest'
import { agentOnly } from '../isolated-agent.js'
import { ISOLATED_ATTRIBUTE } from '../isolated-channel.js'

const view = (origin: string, marked: boolean): Window & typeof globalThis =>
  ({ origin, document: { currentScript: { hasAttribute: (name: string) => marked && name === ISOLATED_ATTRIBUTE } } }) as unknown as Window & typeof globalThis

describe('the agent', () => {
  it('starts only where the document has no origin of the site\'s, and a tag that asks elsewhere gets nothing', () => {
    const started: string[] = []
    const asked = (origin: string, marked: boolean): boolean => agentOnly(view(origin, marked), () => { started.push(origin) })
    expect([asked('null', true), asked('https://site.test', true), asked('https://site.test', false)]).toEqual([true, true, false])
    expect(started).toEqual(['null'])
  })
})
