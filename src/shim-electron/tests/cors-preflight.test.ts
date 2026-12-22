// What a page's request asks another origin first, by the Fetch standard's rules.

import { describe, expect, it, vi } from 'vitest'
import { mayCross, type Crossing } from '../cors-preflight.js'

const crossing = (method: string, headers: Record<string, string> = {}, credentials = false): Crossing => ({ method, headers: new Headers(headers), credentials })
const answer = (headers: Record<string, string>, status = 204): (() => Promise<Response>) => async () => new Response(null, { status, headers })

describe('mayCross', () => {
  it.each([
    crossing('GET'), crossing('HEAD', { accept: 'text/html' }), crossing('POST', { 'content-type': 'text/plain; charset=utf-8', 'content-language': 'en' }), crossing('GET', { range: 'bytes=0-9' })
  ])('what a form could send goes unasked', async (each) => {
    const ask = vi.fn(answer({}))
    expect(await mayCross(each, 'null', ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it.each([
    [crossing('DELETE'), 'DELETE', null],
    [crossing('POST', { 'content-type': 'application/json' }), 'POST', 'content-type'],
    [crossing('GET', { 'X-Two': '2', authorization: 'a', accept: '*/*' }), 'GET', 'authorization,x-two'],
    [crossing('GET', { accept: 'x'.repeat(200) }), 'GET', 'accept']
  ] as const)('anything else asks, and an answer that says nothing refuses it', async (each, method, headers) => {
    const asked: Headers[] = []
    expect(await mayCross(each, 'http://a.test', async (own) => { asked.push(own); return new Response(null, { status: 204 }) })).toBe(false)
    expect(asked.map((own) => [own.get('origin'), own.get('access-control-request-method'), own.get('access-control-request-headers')])).toEqual([['http://a.test', method, headers]])
  })

  it.each([
    [crossing('PUT'), { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, PUT' }, true],
    [crossing('PUT'), { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*' }, true],
    [crossing('PUT'), { 'access-control-allow-origin': '*' }, false],
    [crossing('PUT'), { 'access-control-allow-methods': '*' }, false],
    [crossing('GET', { 'x-one': '1' }), { 'access-control-allow-origin': 'http://a.test', 'access-control-allow-headers': 'X-One' }, true],
    [crossing('GET', { 'x-one': '1' }), { 'access-control-allow-origin': 'http://b.test', 'access-control-allow-headers': 'X-One' }, false],
    [crossing('GET', { authorization: '1' }), { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, false],
    [crossing('PUT', {}, true), { 'access-control-allow-origin': 'http://a.test', 'access-control-allow-credentials': 'true', 'access-control-allow-methods': '*' }, false],
    [crossing('PUT', {}, true), { 'access-control-allow-origin': 'http://a.test', 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'PUT' }, true],
    [crossing('PUT', {}, true), { 'access-control-allow-origin': 'http://a.test', 'access-control-allow-methods': 'PUT' }, false]
  ] as const)('%o, answered %o: %s', async (each, headers, may) => {
    expect(await mayCross(each, 'http://a.test', answer(headers))).toBe(may)
    expect(await mayCross(each, 'http://a.test', answer(headers, 404))).toBe(false)
  })
})
