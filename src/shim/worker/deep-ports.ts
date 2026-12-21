// A port inside a message or `workerData`, at any depth. A structured clone enters plain objects, arrays, `Map` and
// `Set` (measured: Node 24.11.1 hands a port at depth two to the thread as a `MessagePort`), so a value is walked to
// the bottom through them and a port in it is unwrapped on the way out and wrapped on the way in (deep-map.ts,
// node-port.ts). `Date`, `Blob`, typed arrays and the like are leaves. Cycles and shared references survive the copy,
// and a value with nothing to convert comes back as the very same object.

export { mapDeep } from './deep-map.js'
export { unwrapPorts as unwrapPortsDeep, wrapPorts as wrapPortsDeep } from './node-port.js'
