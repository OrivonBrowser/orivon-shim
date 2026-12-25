// What `../../src/shim/worker/launch.js` is in scripts/program-start.mjs's Node runs: the kernel's Worker is a thread.

import { NodeKernelWorker } from '../../src/shim/worker/tests/support/kernel-worker.js'

export const kernel: { make: () => NodeKernelWorker } = { make: () => { throw new Error('no site') } }

export const createChildWorker = (): Worker => kernel.make() as unknown as Worker

/** Nothing is unpacked: a thread is given the runtime as it is. */
export const loadChildRuntime = (): undefined => undefined

export const childRuntimeMissing = (): undefined => undefined

export const childWorkerUrl = (): string => { throw new Error('this run starts programs only') }
