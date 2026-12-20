// `Server#listen` in a cluster worker: the function the cluster module registers answers the listen in place of
// orivon.net.listen, a listen that names `exclusive` is the worker's own, and a worker whose cluster module is not
// loaded is told so by name instead of taking the primary's port from it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { clusterListen, setClusterListen, type SharedListenRequest } from '../cluster-hook.js'
import { Server } from '../server.js'

afterEach(() => {
  setClusterListen(undefined)
  vi.unstubAllEnvs()
})

describe('net/cluster-hook', () => {
  it('holds one function, and none until a cluster worker registers it', () => {
    expect(clusterListen()).toBeUndefined()
    const listen = async (): Promise<never> => { throw new Error('unused') }
    setClusterListen(listen)
    expect(clusterListen()).toBe(listen)
    setClusterListen(undefined)
    expect(clusterListen()).toBeUndefined()
  })
})

describe('net.Server#listen with a registered cluster function', () => {
  it('asks it for the handle, and listens on what it answers', async () => {
    const shared = createFakeTcpServer({ localAddress: '10.0.0.1', localPort: 4321 })
    const requests: SharedListenRequest[] = []
    setClusterListen(async (request) => { requests.push(request); return shared.server })
    const own = vi.fn(async () => createFakeTcpServer().server)
    const server = new Server(own)
    const listening = new Promise<void>((resolve) => server.once('listening', resolve))
    server.listen(9000, '127.0.0.1')
    await listening
    expect(own).not.toHaveBeenCalled()
    expect(requests).toEqual([{ port: 9000, host: '127.0.0.1', server }])
    expect(server.address()).toMatchObject({ address: '10.0.0.1', port: 4321 })
  })

  it('leaves a listen that names exclusive to the worker\'s own listen', async () => {
    setClusterListen(async () => { throw new Error('the shared listen answered an exclusive listen') })
    const own = createFakeTcpServer({ localPort: 7777 })
    const server = new Server(async () => own.server)
    const listening = new Promise<void>((resolve) => server.once('listening', resolve))
    server.listen({ port: 7777, exclusive: true })
    await listening
    expect(server.address()).toMatchObject({ port: 7777 })
  })

  it('reports a failure of the shared listen as the server\'s error event', async () => {
    setClusterListen(async () => { throw Object.assign(new Error('listen EADDRINUSE: address already in use'), { code: 'EADDRINUSE', errno: -98, syscall: 'listen' }) })
    const server = new Server(async () => createFakeTcpServer().server)
    const failed = new Promise<NodeJS.ErrnoException>((resolve) => server.once('error', resolve))
    server.listen(9000)
    expect((await failed).code).toBe('EADDRINUSE')
  })
})

describe('net.Server#listen in a process that is a cluster worker with no cluster module loaded', () => {
  it('refuses by name, and says to load the module or listen exclusively', () => {
    vi.stubEnv('NODE_UNIQUE_ID', '2')
    const server = new Server(async () => createFakeTcpServer().server)
    let thrown: unknown
    try { server.listen(9000) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(OrivonShimError)
    expect((thrown as Error).message).toContain("load the 'cluster' module")
    expect((thrown as Error).message).toContain('exclusive: true')
  })

  it('lets an exclusive listen go through', async () => {
    vi.stubEnv('NODE_UNIQUE_ID', '2')
    const own = createFakeTcpServer({ localPort: 7778 })
    const server = new Server(async () => own.server)
    const listening = new Promise<void>((resolve) => server.once('listening', resolve))
    server.listen({ port: 7778, exclusive: true })
    await listening
    expect(server.address()).toMatchObject({ port: 7778 })
  })

  it('is no business of a process that has no such variable', async () => {
    const own = createFakeTcpServer({ localPort: 7779 })
    const server = new Server(async () => own.server)
    const listening = new Promise<void>((resolve) => server.once('listening', resolve))
    server.listen(7779)
    await listening
    expect(server.address()).toMatchObject({ port: 7779 })
  })
})
