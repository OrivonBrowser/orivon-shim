// Functions a part of the guest answers with WebAssembly that must be imported as they are: a JavaScript wrapper round one
// would be a frame no stack can suspend past.

export const direct = new WeakSet<Function>()
