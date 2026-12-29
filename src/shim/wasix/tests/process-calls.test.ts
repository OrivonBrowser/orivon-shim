// Single calls about processes and what they share, driven without a program.

import { describe, expect, it } from 'vitest'
import { linuxJobCalls } from '../kernel/calls/linux-jobs.js'
import { processesCalls } from '../kernel/calls/processes.js'
import { Gone } from '../kernel/call.js'
import { SemaphoreSet } from '../kernel/ipc-objects/semaphores.js'
import { createKernel } from '../kernel/kernel.js'
import type { KernelThread } from '../kernel/process.js'
import type { KernelOptions, Process, Thread } from '../kernel/types.js'
import { errnoOf, host, testCall } from './support/kernel-call.js'

describe('SETALL', () => {
  it('has every value in place before a waiter looks', () => {
    const process = { pid: 1, credentials: { uid: 0, gid: 0 } } as unknown as Process
    const set = new SemaphoreSet(process, 0o600, 2)
    set.setAll(process, [0, 1])
    const both = [{ num: 0, op: -1, flags: 0 }, { num: 1, op: -1, flags: 0 }]
    let through = false
    set.onChange(() => { through ||= set.apply(process, both) === undefined })
    set.setAll(process, [1, 0])
    expect(through).toBe(false)
    expect([...set.values]).toEqual([1, 0])
  })
})

describe('waitid with no result structure', () => {
  const WEXITED = 4
  const WNOHANG = 1

  it('collects the child and answers 0, and answers 0 while none has ended', async () => {
    const call = testCall()
    const collected: Process[] = []
    Object.assign(call.kernel, { collect: (child: Process) => { collected.push(child) } })
    const attributes = { cpuMs: 0, childCpuMs: 0, childMaxKb: 0 }
    const child = { pid: 2, status: undefined as { code: number } | undefined, job: { stopReport: 0 }, attributes }
    Object.assign(call.process, { children: new Set([child]), attributes: { ...attributes } })
    const waitid = async (): Promise<unknown> => await host(linuxJobCalls[95])(call, 0n, 0n, 0n, BigInt(WEXITED | WNOHANG), 0n)
    expect(await waitid()).toBe(0)
    child.status = { code: 0 }
    expect(await waitid()).toBe(0)
    expect(collected).toEqual([child])
  })
})

describe('a posix_spawn that fails before the program loads', () => {
  it('leaves no attributes for the next spawn', async () => {
    const call = testCall()
    const thread = call.thread as KernelThread
    thread.spawn = { flags: 128, pgroup: 0, mask: 0 }
    const at = call.place(4)
    // Arguments that reach outside the memory.
    expect(await errnoOf(async () => await host(processesCalls['proc_spawn2'])(call, 0, 0, 0x7fffffff, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, at))).not.toBe(0)
    expect(thread.spawn).toBeUndefined()
  })
})

describe('an exec whose thread another exec stopped meanwhile', () => {
  it('changes nothing', async () => {
    const process = { status: undefined }
    const caller = { process, ended: false }
    const kernel = { options: {}, withMemory: async () => { caller.ended = true; return {} } }
    const { replaceProgram } = Object.getPrototypeOf(createKernel({ createWorker: () => ({ postMessage: () => {}, terminate: () => {} }) } as unknown as KernelOptions)) as ReturnType<typeof createKernel>
    const replace = replaceProgram.call(kernel as unknown as ReturnType<typeof createKernel>, process as unknown as Process,
      { info: { imports: [] } } as never, [], [], caller as unknown as Thread)
    await expect(replace).rejects.toBeInstanceOf(Gone)
  })
})
