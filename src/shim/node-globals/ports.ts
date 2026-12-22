// What a bundle that names `MessageChannel`, `MessagePort` or `BroadcastChannel` loads (bundler/named-features.ts).
import { addPortMembers } from './port-members.js'

addPortMembers(globalThis.MessagePort, globalThis.BroadcastChannel)
