// A `crypto.KeyObject` sent to a thread, in `workerData` or a message, arrives as the key it was, as in Node: each read
// is compared with Node's of the same key.

import * as nodeCrypto from 'node:crypto'
import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import { createPrivateKey, createPublicKey, createSecretKey, type KeyObject } from '../../polyfills/crypto-key-object.js'
import { MessageChannel, receiveMessageOnPort } from '../../polyfills/worker-threads.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-keys.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

const PEM = { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } } as const
const PAIRS = {
  rsa: nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048, ...PEM }),
  pss: nodeCrypto.generateKeyPairSync('rsa-pss', { modulusLength: 2048, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 16 as never, ...PEM }),
  ec: nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1', ...PEM }),
  ed25519: nodeCrypto.generateKeyPairSync('ed25519', PEM),
  x25519: nodeCrypto.generateKeyPairSync('x25519', PEM)
}
const SECRET = Buffer.from('a secret of the parent\'s')

interface Keys { secret: KeyObject, again: KeyObject, held: Map<string, KeyObject>, pairs: KeyObject[] }

function keys (make: { secret: (bytes: Buffer) => unknown, public: (pem: string) => unknown, private: (pem: string) => unknown }): Keys {
  const secret = make.secret(SECRET) as KeyObject
  const pairs = Object.values(PAIRS).flatMap((pair) => [make.public(pair.publicKey as unknown as string), make.private(pair.privateKey as unknown as string)]) as KeyObject[]
  return { secret, again: secret, held: new Map([['k', secret]]), pairs }
}

/** What a program can read of the keys it was given. */
function read (given: Keys): unknown {
  const of = (key: KeyObject & { symmetricKeySize?: number, asymmetricKeyType?: string, asymmetricKeyDetails?: unknown }): unknown => ({
    name: key.constructor.name,
    type: key.type,
    size: key.symmetricKeySize,
    kind: key.asymmetricKeyType,
    details: key.asymmetricKeyDetails,
    bytes: String(key.type === 'secret' ? (key as unknown as { export: () => Uint8Array }).export() : (key as unknown as { export: (o: object) => string }).export({ type: key.type === 'public' ? 'spki' : 'pkcs8', format: 'pem' }))
  })
  return { one: given.again === given.secret && given.held.get('k') === given.secret, secret: of(given.secret), pairs: given.pairs.map(of) }
}

const nodeKeys = (): Keys => keys({ secret: nodeCrypto.createSecretKey as never, public: nodeCrypto.createPublicKey as never, private: nodeCrypto.createPrivateKey as never })
const shimKeys = (): Keys => keys({ secret: createSecretKey, public: createPublicKey, private: createPrivateKey })

async function nodeRead (): Promise<unknown> {
  const worker = new nodeWorkerThreads.Worker(`
    const { parentPort, workerData } = require('worker_threads')
    parentPort.on('message', (sent) => { parentPort.postMessage([workerData, sent]) })
  `, { eval: true, workerData: nodeKeys() })
  const reply = await new Promise<[Keys, Keys]>((resolve) => { worker.once('message', resolve); worker.postMessage(nodeKeys()) })
  await worker.terminate()
  return reply.map(read)
}

describe('a KeyObject sent to a thread', () => {
  it('arrives in workerData and in a message, and comes back, as Node\'s does', async () => {
    const seen: unknown[] = []
    threadModules.set(`${ORIGIN}/app.js`, (scope: ForkScope) => {
      const { parentPort, workerData } = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
      parentPort.on('message', (sent: Keys) => {
        seen.push(read(workerData as Keys), read(sent))
        parentPort.postMessage([workerData, sent])
      })
    })
    const worker = new Worker('/app.js', { workerData: shimKeys() })
    const reply = await new Promise<[Keys, Keys]>((resolve) => { worker.once('message', resolve); worker.postMessage(shimKeys()) })
    await worker.terminate()
    const expected = await nodeRead()
    expect(seen).toEqual(expected)
    expect(reply.map(read)).toEqual(expected)
  })

  it('crosses a channel of one realm, where receiveMessageOnPort reads it', () => {
    const { port1, port2 } = new MessageChannel()
    port1.postMessage([createSecretKey(SECRET)])
    const [key] = (receiveMessageOnPort(port2) as { message: [KeyObject] }).message
    expect([key.constructor.name, String((key as unknown as { export: () => Uint8Array }).export())]).toEqual(['SecretKeyObject', String(SECRET)])
    port1.close()
  })
})
