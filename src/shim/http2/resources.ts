// The `async_hooks` resources of http2, as Node names them: HTTP2SESSION, HTTP2STREAM, HTTP2PING and HTTP2SETTINGS. A
// resource is the context its callbacks run in, so with a hook enabled when it is made it is a frame of its own, told
// `before` and `after` around them. Without one it is the context it was made in, as before any hook.

import { currentFrame, emitDestroy, emitInit, hooksEnabled, newAsyncId, runInScope, type Frame } from '../polyfills/async-hooks-registry.js'
import { frameHere } from '../uncaught.js'

export type ResourceType = 'HTTP2SESSION' | 'HTTP2STREAM' | 'HTTP2PING' | 'HTTP2SETTINGS'

const made = new WeakSet<object>()

export function resourceFrame (type: ResourceType, resource: object): object | undefined {
  if (!hooksEnabled()) return frameHere()
  const { stores, asyncId: triggerId } = currentFrame()
  const frame: Frame = { stores, asyncId: newAsyncId(), triggerId, resource }
  made.add(frame)
  emitInit(frame.asyncId, type, triggerId, resource)
  return frame
}

/** The id of a frame `resourceFrame` made with a hook enabled, or `undefined`. */
export function resourceId (frame: object | undefined): number | undefined {
  return frame !== undefined && made.has(frame) ? (frame as Frame).asyncId : undefined
}

/** Runs `run` as a callback of the resource `frame` is, when it is one. */
export function inResource (frame: object | undefined, run: () => void): void {
  if (frame === undefined || !made.has(frame)) { run(); return }
  const { stores, asyncId, triggerId, resource } = frame as Frame
  runInScope(stores, asyncId, triggerId, resource, run)
}

export function destroyResource (frame: object | undefined): void {
  const id = resourceId(frame)
  if (id !== undefined) emitDestroy(id)
}
