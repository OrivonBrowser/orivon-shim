// The channel every realm of an app hears, over two partitions that share nothing but the message links between a page and
// the children it forked (./support/fake-partitions.ts).

import { describe, expect, it } from 'vitest'
import type { OriginChannel, OriginHub } from '../origin-channel.js'
import { forked, Partition, realmIn, settled, type TestRealm } from './support/fake-partitions.js'

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

function heard (hub: OriginHub, name: string, kind: 'many' | 'pair' = 'many'): { channel: OriginChannel<unknown>, got: unknown[], across: boolean[], away: number } {
  const seen = { channel: hub.channel<unknown>(name, kind), got: [] as unknown[], across: [] as boolean[], away: 0 }
  seen.channel.onmessage = ({ data, across }) => { seen.got.push(data); seen.across.push(across) }
  seen.channel.onaway = () => { seen.away++ }
  return seen
}

const two = (): { pages: Partition, children: Partition } => ({ pages: new Partition(), children: new Partition() })

describe('a page and the child it forked', () => {
  it('hear each other', async () => {
    const { pages, children } = two()
    const [page, child] = [realmIn(pages), realmIn(children)]
    const a = heard(page.hub, 'n')
    forked(page.hub, child.hub)
    const b = heard(child.hub, 'n')
    b.channel.postMessage('up')
    await settled()
    a.channel.postMessage(new Uint8Array([1, 2, 3]))
    await settled()
    expect(a.got).toEqual(['up'])
    expect(b.got).toEqual([new Uint8Array([1, 2, 3])])
    expect([a.across, b.across]).toEqual([[true], [true]])
  })

  it('hear nothing of a name only one of them has open, and the link carries none of it', async () => {
    const { pages, children } = two()
    const [page, child] = [realmIn(pages), realmIn(children)]
    const link = forked(page.hub, child.hub)
    const [a, b] = [heard(page.hub, 'pages'), heard(child.hub, 'children')]
    await settled()
    a.channel.postMessage(1)
    b.channel.postMessage(2)
    const c = heard(child.hub, 'pages')
    await settled()
    c.channel.close()
    await settled()
    a.channel.postMessage(3)
    await settled()
    expect([a.got, b.got, c.got]).toEqual([[], [], []])
    expect(link.frames).toEqual({ down: 0, up: 0 })
  })

  it('of a pair, post nothing in their own partition once the other end is across', async () => {
    const { pages, children } = two()
    const [page, child] = [realmIn(pages), realmIn(children)]
    const link = forked(page.hub, child.hub)
    const a = heard(page.hub, 'pair', 'pair')
    let b: ReturnType<typeof heard> | undefined
    link.send(() => { b = heard(child.hub, 'pair', 'pair'); b.channel.postMessage('hello') })
    await settled()
    a.channel.postMessage('answer')
    await settled()
    expect([a.got, b?.got]).toEqual([['hello'], ['answer']])
    expect([...pages.posted, ...children.posted].filter(({ name }) => name === 'pair')).toEqual([])
  })

  it('leave a name that is posted to in the turn it is given away with the receiver it was given to', async () => {
    const { pages, children } = two()
    const [page, child] = [realmIn(pages), realmIn(children)]
    const link = forked(page.hub, child.hub)
    for (let at = 0; at < 20; at++) {
      const a = heard(page.hub, `given ${String(at)}`, 'pair')
      let b: ReturnType<typeof heard> | undefined
      link.send(() => { b = heard(child.hub, `given ${String(at)}`, 'pair'); b.channel.postMessage('open') })
      await settled()
      expect(a.got).toEqual(['open'])
      a.channel.close()
      await settled()
      expect(b?.away).toBe(1)
    }
  })
})

/** Two tabs with children, one without, a thread of a tab, a thread of a child, and the realm the children run beside. */
async function app (): Promise<{ realms: Record<string, TestRealm>, links: Record<string, ReturnType<typeof forked>> }> {
  const { pages, children } = two()
  const realms: Record<string, TestRealm> = { lone: realmIn(pages), host: realmIn(children) }
  for (const name of ['lone', 'host']) heard(realms[name]!.hub, 'warm').channel.close()
  Object.assign(realms, { tabA: realmIn(pages), tabB: realmIn(pages), threadA: realmIn(pages) })
  Object.assign(realms, { childA1: realmIn(children), childA2: realmIn(children), childB: realmIn(children) })
  const links = {
    childA1: forked(realms['tabA']!.hub, realms['childA1']!.hub),
    childA2: forked(realms['tabA']!.hub, realms['childA2']!.hub),
    childB: forked(realms['tabB']!.hub, realms['childB']!.hub)
  }
  realms['threadOfB'] = realmIn(children, realms['childB']!.hub)
  await settled()
  return { realms, links }
}

describe('every realm of an app', () => {
  it('hears every other once, and each in the order it posted', async () => {
    const { realms } = await app()
    const ends = Object.entries(realms).map(([who, { hub }]) => ({ who, ...heard(hub, 'all') }))
    await settled()
    for (let at = 0; at < 60; at++) {
      for (const { who, channel } of ends) channel.postMessage([who, at])
      if (at % 7 === 0) await wait(3)
    }
    await settled()
    for (const { who, got } of ends) {
      const from = Object.fromEntries(Object.keys(realms).filter((other) => other !== who).map((other) => [other, (got as Array<[string, number]>).filter(([poster]) => poster === other).map(([, at]) => at)]))
      expect(from, who).toEqual(Object.fromEntries(Object.keys(from).map((other) => [other, Array.from({ length: 60 }, (_, at) => at)])))
    }
  })

  it('goes on hearing in order while children start and end', async () => {
    const { pages, children } = two()
    const [tab, other, host] = [realmIn(pages), realmIn(pages), realmIn(children)]
    const first = realmIn(children)
    forked(tab.hub, first.hub)
    const [near, far] = [heard(other.hub, 'stream'), heard(first.hub, 'stream')]
    const beside = heard(host.hub, 'stream')
    await settled()
    for (let at = 0; at < 200; at++) {
      near.channel.postMessage(at)
      far.channel.postMessage(-at)
      if (at % 40 === 20) {
        const late = realmIn(children)
        const link = forked(at % 80 === 20 ? tab.hub : other.hub, late.hub)
        heard(late.hub, 'stream')
        setTimeout(() => { late.end(); link.end() }, 25)
      }
      await wait(1)
    }
    await settled()
    const [ups, downs] = [Array.from({ length: 200 }, (_, at) => -at), Array.from({ length: 200 }, (_, at) => at)]
    expect(near.got).toEqual(ups)
    expect(far.got).toEqual(downs)
    expect(beside.got.filter((at) => at as number > 0)).toEqual(downs.slice(1))
  })

  it('is told what was posted before it was known to listen, and nothing from before it did', async () => {
    const { pages, children } = two()
    const [tab, other, child] = [realmIn(pages), realmIn(pages), realmIn(children)]
    const watching = heard(other.hub, 'files')
    await settled()
    forked(tab.hub, child.hub)
    // The child's first act, before the page has asked the other tab what it has open.
    child.hub.channel<string>('files', 'many').postMessage('first')
    child.hub.channel<string>('other files', 'many').postMessage('first')
    const late = heard(tab.hub, 'other files')
    await settled()
    expect(watching.got).toEqual(['first'])
    expect(late.got).toEqual([])
  })
})

describe('a realm that ends', () => {
  it('closes its names for the other side, a child or a child\'s thread', async () => {
    const { realms, links } = await app()
    const [a, b] = [heard(realms['threadA']!.hub, 'with the child', 'pair'), heard(realms['lone']!.hub, 'with the thread', 'pair')]
    heard(realms['childA1']!.hub, 'with the child', 'pair')
    heard(realms['threadOfB']!.hub, 'with the thread', 'pair')
    await settled()
    expect([a.channel.across, b.channel.across]).toEqual([true, true])
    realms['childA1']!.end()
    links['childA1']!.end()
    realms['threadOfB']!.end()
    await settled()
    expect([a.away, b.away]).toEqual([1, 1])
    expect([a.channel.across, b.channel.across]).toEqual([false, false])
  })

  it('leaves its children to another tab\'s, when it is the page', async () => {
    const { realms, links } = await app()
    const [a, orphan] = [heard(realms['lone']!.hub, 'left'), heard(realms['childB']!.hub, 'left')]
    const paired = heard(realms['childB']!.hub, 'with the page', 'pair')
    heard(realms['tabB']!.hub, 'with the page', 'pair')
    await settled()
    expect(paired.channel.across).toBe(true)
    realms['tabB']!.end()
    links['childB']!.orphan()
    await settled()
    expect(paired.away).toBe(1)
    orphan.channel.postMessage('still here')
    a.channel.postMessage('and here')
    await settled()
    expect(a.got).toEqual(['still here'])
    expect(orphan.got).toEqual(['and here'])
  })
})

it('costs a page with no child one quiet channel beside its own', async () => {
  const pages = new Partition()
  const [page, other] = [realmIn(pages), realmIn(pages)]
  const ends = [heard(page.hub, 'a'), heard(page.hub, 'b', 'pair'), heard(other.hub, 'a')]
  for (let at = 0; at < 50; at++) ends[0]!.channel.postMessage(at)
  await settled()
  expect(ends[2]!.got.length).toBe(50)
  expect(pages.opened).toBe(5)
  expect(pages.posted.filter(({ name }) => name === 'orivon.origin').length).toBe(2)
})
