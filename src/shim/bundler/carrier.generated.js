// Generated from ../async-context/carrier.ts, which holds the comments, by tests/carrier-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
function create() {
  const root = { stores: /* @__PURE__ */ new Map(), asyncId: 1, triggerId: 0, resource: {} };
  let frame = root;
  let entering;
  const returning = /* @__PURE__ */ new WeakMap();
  const failures = /* @__PURE__ */ new WeakMap();
  const promiseIds = /* @__PURE__ */ new WeakMap();
  const parents = /* @__PURE__ */ new WeakMap();
  const NativePromise = Promise;
  const proto = NativePromise.prototype;
  const nativeThen = proto.then;
  const settled = NativePromise.resolve();
  let resetQueued = false;
  let users = 0;
  let hidden = 0;
  let placed = [];
  const keyed = (value) => value !== null && (typeof value === "object" || typeof value === "function");
  const hooking = () => carrier2.bridge?.enabled() === true ? carrier2.bridge : void 0;
  function born(type, resource, trigger = frame.asyncId) {
    const bridge = hooking();
    if (bridge === void 0) return frame;
    const made = { stores: frame.stores, asyncId: bridge.newId(), triggerId: trigger, resource };
    bridge.init(made.asyncId, type, trigger, resource);
    return made;
  }
  function within(next, fn, self, args = []) {
    const saved = frame;
    frame = next;
    try {
      return Reflect.apply(fn, self, args);
    } finally {
      frame = saved;
    }
  }
  const standIn = () => new NativePromise(() => {
  });
  function settle(id) {
    carrier2.bridge?.resolve(id);
    carrier2.bridge?.destroy(id);
  }
  function shut(run) {
    if (run.open === 0) return;
    const id = run.open;
    run.open = 0;
    carrier2.bridge?.after(id);
    carrier2.bridge?.destroy(id);
  }
  function start(run) {
    if (hooking() === void 0 || run.restore === void 0 || frame.asyncId === run.restore.asyncId) return;
    run.open = frame.asyncId;
    carrier2.bridge.resolve(run.open);
    carrier2.bridge.before(run.open);
  }
  function thenable(value) {
    if (!carrier2.active || !keyed(value)) return value;
    let then;
    try {
      if (Object.getPrototypeOf(value) === proto && value.constructor === NativePromise) return value;
      then = value.then;
    } catch {
      return value;
    }
    if (typeof then !== "function") return value;
    const held = frame;
    return { then(resolve, reject) {
      return within(held, then, value, [resolve, reject]);
    } };
  }
  function failed(reason) {
    if (!carrier2.active || !keyed(reason)) return;
    failures.set(reason, frame);
    carrier2.failures?.note(reason);
  }
  function resume(run) {
    if (run.held === void 0) return;
    if (entering !== void 0) {
      entering = void 0;
      run.held = void 0;
      return;
    }
    run.restore = frame;
    frame = (run.generator === void 0 ? void 0 : returning.get(run.generator)) ?? run.held;
    run.held = void 0;
    start(run);
  }
  function suspend(value, run) {
    const given = thenable(value);
    if (hooking() === void 0) run.held = frame;
    else {
      const resource = standIn();
      if (run.own !== void 0) parents.set(resource, run.own.resource);
      run.held = born("PROMISE", resource, (keyed(value) ? promiseIds.get(value) : void 0) ?? frame.asyncId);
    }
    shut(run);
    if (run.restore !== void 0) {
      frame = run.restore;
      run.restore = void 0;
    }
    return given;
  }
  function wrapIterable(iterable, run) {
    if (iterable === void 0 || iterable === null) return iterable;
    const end = (value) => suspend(value, run);
    const stepped = (result) => !keyed(result) ? result : { done: result.done, value: thenable(result.value) };
    const over = (inner, one) => {
      const source = inner;
      const next = source.next;
      return {
        next(...args) {
          return end(one(Reflect.apply(next, source, args)));
        },
        get return() {
          const method2 = source.return;
          if (method2 === void 0 || method2 === null) return method2;
          return function(...args) {
            resume(run);
            return end(Reflect.apply(method2, source, args));
          };
        },
        get throw() {
          const method2 = source.throw;
          if (method2 === void 0 || method2 === null) return method2;
          return function(...args) {
            return end(Reflect.apply(method2, source, args));
          };
        }
      };
    };
    const method = iterable[Symbol.asyncIterator];
    if (method !== void 0 && method !== null) return { [Symbol.asyncIterator]: () => over(Reflect.apply(method, iterable, []), (result) => result) };
    const sync = iterable[Symbol.iterator];
    return typeof sync === "function" ? { [Symbol.iterator]: () => over(Reflect.apply(sync, iterable, []), stepped) } : iterable;
  }
  const carrier2 = {
    bridge: void 0,
    hooking,
    failures: void 0,
    parents,
    active: false,
    promiseIds,
    activate(replacements) {
      if (users++ > 0) return;
      for (const { target, name, wrap } of replacements()) {
        const holder = target;
        const original = holder[name];
        if (typeof original !== "function") continue;
        const wrapper = wrap(original, () => carrier2.active && hidden === 0);
        Object.defineProperty(wrapper, "name", { value: original.name, configurable: true });
        Object.defineProperty(wrapper, "length", { value: original.length, configurable: true });
        try {
          holder[name] = wrapper;
        } catch {
          continue;
        }
        placed.push({ target: holder, name, original, wrapper });
      }
      carrier2.active = true;
    },
    deactivate() {
      if (users === 0 || --users > 0) return;
      carrier2.active = false;
      for (const { target, name, original, wrapper } of placed) if (target[name] === wrapper) target[name] = original;
      placed = [];
    },
    untracked(fn) {
      hidden++;
      try {
        return fn();
      } finally {
        hidden--;
      }
    },
    tracked: () => hidden === 0,
    current: () => frame,
    put(next) {
      frame = next;
    },
    enter(next) {
      frame = next;
      if (resetQueued) return;
      resetQueued = true;
      void Reflect.apply(nativeThen, settled, [() => {
        resetQueued = false;
        frame = root;
      }]);
    },
    within,
    scoped(next, fn) {
      const saved = frame;
      frame = next;
      const told = next.asyncId !== saved.asyncId ? hooking() : void 0;
      try {
        told?.before(next.asyncId);
        return fn();
      } finally {
        told?.after(next.asyncId);
        frame = saved;
      }
    },
    born,
    failed,
    inFailureFrame(reason, fn) {
      const at = (keyed(reason) ? failures.get(reason) : void 0) ?? root;
      return within(at, () => {
        if (carrier2.failures === void 0) return fn();
        let answer;
        carrier2.failures.around(reason, () => {
          answer = fn();
        });
        return answer;
      });
    },
    resuming(generator, method, call) {
      if (keyed(generator)) {
        if (method === "return") returning.set(generator, frame);
        entering = generator;
      }
      try {
        return call();
      } finally {
        entering = void 0;
      }
    },
    n() {
      const generator = entering;
      entering = void 0;
      const run = { held: void 0, restore: void 0, generator, open: 0 };
      if (generator === void 0 && hooking() !== void 0) run.own = born("PROMISE", standIn());
      return run;
    },
    a: suspend,
    r(value, run) {
      if (run.held !== void 0) {
        run.restore = frame;
        frame = run.held;
        run.held = void 0;
        start(run);
      }
      return value;
    },
    y(value, run) {
      resume(run);
      return value;
    },
    c: resume,
    k(error, run) {
      resume(run);
      failed(error);
      return error;
    },
    e(run) {
      run.held = void 0;
      const own = run.own;
      run.own = void 0;
      if (own !== void 0) carrier2.bridge?.resolve(own.asyncId);
      shut(run);
      if (own !== void 0) carrier2.bridge?.destroy(own.asyncId);
      if (run.restore !== void 0) {
        frame = run.restore;
        run.restore = void 0;
      }
    },
    t: thenable,
    x(executor) {
      if (!carrier2.active || typeof executor !== "function") return executor;
      return (resolve, reject) => {
        const made = hooking() === void 0 ? void 0 : born("PROMISE", standIn());
        let told = made === void 0;
        const tellOnce = () => {
          if (told) return;
          told = true;
          settle(made.asyncId);
        };
        try {
          return executor((value) => {
            tellOnce();
            resolve(thenable(value));
          }, (reason) => {
            tellOnce();
            failed(reason);
            reject(reason);
          });
        } catch (error) {
          tellOnce();
          failed(error);
          throw error;
        }
      };
    },
    f: wrapIterable
  };
  return carrier2;
}
function install() {
  const realm = globalThis;
  if (realm.$oc$ !== void 0) return realm.$oc$;
  const made = create();
  // orivon:locked-global -- the transformed code of every script of the realm names it; not enumerable, so no app lists it
  Object.defineProperty(globalThis, "$oc$", { value: made, configurable: true });
  return made;
}
const carrier = install();
export {
  carrier
};
