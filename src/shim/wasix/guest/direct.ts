// Functions of the guest that are imported as they are. Those answered with WebAssembly must be: a JavaScript wrapper
// round one would be a frame no stack can suspend past. One that takes no signal and answers its own errors may be.

export const direct = new WeakSet<Function>()
