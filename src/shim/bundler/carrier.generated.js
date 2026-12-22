// Generated from ../async-context/carrier.ts, which holds the comments, by tests/carrier-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
function create() {
  const root = { stores: /* @__PURE__ */ new Map(), asyncId: 1, triggerId: 0, resource: {} };
  let frame = root;
  let entering;
  const generators = /* @__PURE__ */ new WeakMap();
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
  function thenable(value, heard) {
    if (!carrier2.active || !keyed(value)) return value;
    let then;
    try {
      if (native(value)) return value;
      then = value.then;
    } catch {
      return value;
    }
    if (typeof then !== "function") return value;
    const held = frame;
    return {
      then(resolve, reject) {
        const told = heard === void 0 ? resolve : (answer) => {
          heard(answer);
          resolve(answer);
        };
        return within(held, then, value, [told, reject]);
      }
    };
  }
  function native(value) {
    try {
      return Object.getPrototypeOf(value) === proto && value.constructor === NativePromise;
    } catch {
      return false;
    }
  }
  function steady(value) {
    if (!carrier2.active || !keyed(value)) return false;
    try {
      for (let at = value; at !== null; at = Object.getPrototypeOf(at)) {
        const found = Object.getOwnPropertyDescriptor(at, "then");
        if (found !== void 0) return typeof found.value === "function";
      }
    } catch {
    }
    return false;
  }
  const soon = (fn) => {
    void Reflect.apply(nativeThen, settled, [fn]);
  };
  function parking(run, delegate, synchronous) {
    const { asked, stops } = run;
    if (asked === void 0 || !carrier2.active) {
      run.parked = true;
      if (asked !== void 0) asked.waiting = 0;
      return () => {
      };
    }
    const mark = () => {
      if (run.held === void 0 || run.stops !== stops) return;
      run.stops++;
      asked.waiting = Math.max(0, asked.waiting - 1);
      run.parked = asked.waiting === 0;
      run.guessed = delegate;
    };
    const next = synchronous ? () => {
      soon(mark);
    } : mark;
    return (operand) => {
      if (keyed(operand) && native(operand)) void Reflect.apply(nativeThen, operand, [next, () => {
      }]);
      else soon(next);
    };
  }
  function failed(reason) {
    if (!carrier2.active || !keyed(reason)) return;
    failures.set(reason, frame);
    carrier2.failures?.note(reason);
  }
  function going(run) {
    run.parked = false;
    if (!run.guessed) return;
    run.guessed = false;
    if (run.asked !== void 0) run.asked.waiting++;
  }
  function resume(run) {
    if (run.held === void 0) return;
    going(run);
    if (entering !== void 0) {
      if (run.asked === void 0) (run.asked = entering).run = run;
      entering = void 0;
      run.held = void 0;
      return;
    }
    run.restore = frame;
    frame = run.returned ?? run.held;
    run.returned = void 0;
    run.held = void 0;
    start(run);
  }
  function suspend(value, run, heard) {
    resume(run);
    const given = thenable(value, heard);
    if (hooking() === void 0) run.held = frame;
    else {
      const resource = standIn();
      if (run.own !== void 0) parents.set(resource, run.own.resource);
      run.held = born("PROMISE", resource, (keyed(value) ? promiseIds.get(value) : void 0) ?? frame.asyncId);
    }
    run.stops++;
    shut(run);
    if (run.restore !== void 0) {
      frame = run.restore;
      run.restore = void 0;
    }
    return given;
  }
  function wrapIterable(iterable, run, delegate = false) {
    if (iterable === void 0 || iterable === null) return iterable;
    const over = (inner, synchronous) => {
      if (!keyed(inner)) return inner;
      const source = inner;
      const next = source.next;
      let closing = false;
      const running = (fn) => {
        run.guessed = false;
        if (delegate && run.asked === void 0) run.held = void 0;
        else resume(run);
        if (!synchronous) return fn();
        try {
          return fn();
        } catch (error) {
          suspend(void 0, run);
          throw error;
        }
      };
      const called = (method2, args) => running(() => {
        const result = Reflect.apply(method2, source, args);
        if (!synchronous) {
          let park;
          const given = suspend(result, run, delegate ? (answer) => {
            park(answer);
          } : void 0);
          if (delegate) {
            park = parking(run, true, false);
            if (given === result) park(given);
          }
          return given;
        }
        const step = keyed(result) ? { done: result.done, value: thenable(result.value) } : result;
        suspend(void 0, run);
        if (delegate && keyed(step)) parking(run, true, true)(step.value);
        return step;
      });
      const found = (name) => {
        const method2 = running(() => source[name]);
        if (method2 !== void 0 && method2 !== null) return function(...args) {
          return called(method2, args);
        };
        if (synchronous) suspend(void 0, run);
        else if (name === "throw") closing = true;
        else if (delegate && !closing) suspend(void 0, run);
        return method2;
      };
      return {
        next(...args) {
          return called(next, args);
        },
        get return() {
          return found("return");
        },
        get throw() {
          return found("throw");
        }
      };
    };
    const method = iterable[Symbol.asyncIterator];
    if (method !== void 0 && method !== null) return { [Symbol.asyncIterator]: () => over(Reflect.apply(method, iterable, []), false) };
    const sync = iterable[Symbol.iterator];
    return typeof sync === "function" ? { [Symbol.iterator]: () => over(Reflect.apply(sync, iterable, []), true) } : iterable;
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
      if (!keyed(generator)) return call();
      let asked = generators.get(generator);
      if (asked === void 0) generators.set(generator, asked = { waiting: 0, run: void 0 });
      const { run } = asked;
      if (run?.parked === true) {
        run.parked = run.guessed = false;
        if (method === "return") run.returned = frame;
      }
      asked.waiting++;
      if (method !== "return") entering = asked;
      try {
        return call();
      } finally {
        entering = void 0;
      }
    },
    n() {
      const asked = entering;
      entering = void 0;
      const run = { held: void 0, restore: void 0, asked, stops: 0, parked: false, guessed: false, returned: void 0, open: 0 };
      if (asked !== void 0) asked.run = run;
      if (asked === void 0 && hooking() !== void 0) run.own = born("PROMISE", standIn());
      return run;
    },
    a(value, run, yields) {
      if (yields === void 0) return suspend(value, run);
      let park;
      const given = suspend(value, run, (answer) => {
        park(answer);
      });
      park = parking(run, false, false);
      if (given === value) park(given);
      return given;
    },
    s(value, run) {
      suspend(void 0, run);
      return value;
    },
    r(value, run) {
      if (run.held !== void 0) {
        going(run);
        run.restore = root;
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
      run.parked = false;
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
    t: (value, later) => later === void 0 || steady(value) ? thenable(value) : value,
    x(executor, constructor) {
      if (!carrier2.active || constructor !== NativePromise || typeof executor !== "function") return executor;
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
    f: (iterable, run, delegate) => wrapIterable(iterable, run, delegate !== void 0),
    u(run) {
      const dispose = Symbol.dispose ?? Symbol.for("Symbol.dispose");
      return { [dispose]() {
        resume(run);
      } };
    }
  };
  return carrier2;
}
const STAND_IN = "Object(typeof $oc$===typeof void 0?new Proxy({},{get:()=>v=>v}):$oc$)";
function carryText() {
  const { prototype } = Function;
  const native = prototype.toString;
  const own = {
    toString() {
      const text = Reflect.apply(native, this === own ? native : this, []);
      return text.includes("$oc$") ? text.replace(/\$oc\$(?=[.[])/g, () => STAND_IN) : text;
    }
  }.toString;
  try {
    prototype.toString = own;
  } catch {
  }
}
function install() {
  const realm = globalThis;
  if (realm.$oc$ !== void 0) return realm.$oc$;
  const made = create();
  // orivon:locked-global -- the transformed code of every script of the realm names it; not enumerable, so no app lists it
  Object.defineProperty(globalThis, "$oc$", { value: made, configurable: true });
  carryText();
  return made;
}
const carrier = install();
export {
  carrier
};
