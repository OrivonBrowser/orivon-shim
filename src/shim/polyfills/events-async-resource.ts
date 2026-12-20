// `EventEmitterAsyncResource`: an EventEmitter whose `emit` runs each listener inside an AsyncResource, so the context
// an AsyncLocalStorage holds when the emitter is made is the one its listeners see. The AsyncResource is the shim's
// (async_hooks.ts): its ids are its own and it has no per-continuation context to restore beyond what `bind` carries.

import { AsyncResource } from './async-hooks.js'
import { EventEmitter } from './events-emitter.js'
import { validateString } from './events-validate.js'

interface ResourceOptions { name?: string, triggerAsyncId?: number, requireManualDestroy?: boolean, captureRejections?: boolean }

/** What the class is: an EventEmitter that also has these. */
interface EmitterAsyncResource {
  emit: (event: string | symbol, ...args: unknown[]) => boolean
  emitDestroy: () => void
  readonly asyncId: number
  readonly triggerAsyncId: number
  readonly asyncResource: AsyncResource & { readonly eventEmitter: unknown }
}

export type EventEmitterAsyncResourceClass = new (options?: ResourceOptions | string) => EmitterAsyncResource

let made: EventEmitterAsyncResourceClass | undefined

/** The class, built when it is first asked for, as Node builds it. */
export function lazyEventEmitterAsyncResource (): EventEmitterAsyncResourceClass {
  if (made === undefined) {
    // The heritage is a local name: a class that names an import there reads it as undefined when a bundled chunk is
    // loaded through vitest's module transform (the build's own tests), though the same file loads in Node.
    const Resource = AsyncResource
    class EventEmitterReferencingAsyncResource extends Resource {
      #eventEmitter: unknown

      constructor (ee: unknown, type: string, options?: ResourceOptions) {
        super(type, options)
        this.#eventEmitter = ee
      }

      get eventEmitter (): unknown {
        return this.#eventEmitter
      }
    }

    interface Emitting { emit (event: string | symbol, ...args: unknown[]): boolean }
    const Base = EventEmitter as unknown as new (options?: ResourceOptions) => Emitting

    made = class EventEmitterAsyncResource extends Base {
      #asyncResource: EventEmitterReferencingAsyncResource

      constructor (options: ResourceOptions | string | undefined = undefined) {
        let name: string
        let given: ResourceOptions | undefined
        if (typeof options === 'string') {
          name = options
          given = undefined
        } else {
          given = options
          if (new.target === EventEmitterAsyncResource) {
            validateString(given?.name, 'options.name')
          }
          name = given?.name || new.target.name
        }
        super(given)

        this.#asyncResource = new EventEmitterReferencingAsyncResource(this, name, given)
      }

      override emit (event: string | symbol, ...args: unknown[]): boolean {
        const asyncResource = this.#asyncResource
        return asyncResource.runInAsyncScope(super.emit, this, event, ...args)
      }

      emitDestroy (): void {
        this.#asyncResource.emitDestroy()
      }

      get asyncId (): number {
        return this.#asyncResource.asyncId()
      }

      get triggerAsyncId (): number {
        return this.#asyncResource.triggerAsyncId()
      }

      get asyncResource (): EventEmitterReferencingAsyncResource {
        return this.#asyncResource
      }
    } as unknown as EventEmitterAsyncResourceClass
  }
  return made
}
