import { AsyncLocalStorage } from 'node:async_hooks'
import { across } from 'ctx-dep'
import scenarios from './scenarios.js'

const storage = new AsyncLocalStorage()

globalThis.contextLog = scenarios(AsyncLocalStorage).then(async (log) => ({ ...log, package: await storage.run('P', () => across(() => storage.getStore())) }))
