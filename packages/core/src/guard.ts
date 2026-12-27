import { BadluckError } from "./errors.ts";

/** Who to tell when simulated code reaches for something real. */
export interface Trap {
  /** Records the escape and returns the error to throw at the offender. */
  escaped(what: string, instead: string): Error;
  /** Records an error that must end the run, and returns it. */
  fatal(error: BadluckError): Error;
}

// biome-ignore lint/suspicious/noExplicitAny: this file deals in whatever globals the host has
type Any = any;
const host: Any = globalThis;

let active: Trap | null = null;
let restore: (() => void)[] = [];

/** Refuses to nest simulations, and makes sure swallowing the refusal does not help. */
export function refuseNesting(what: string): void {
  if (active === null) return;
  throw active.fatal(
    new BadluckError("nested-run", `${what} was called from inside a simulation, which would hang`),
  );
}

/**
 * Replaces the globals that let simulated code escape. Must be followed by `leave` before any
 * other code of this process gets to run.
 */
export function enter(trap: Trap): void {
  active = trap;
  for (const item of replacements()) {
    const { target, key } = item;
    const saved = Object.getOwnPropertyDescriptor(target, key);
    if (saved?.configurable === false) continue;
    if (typeof saved?.value === "function") item.original = saved.value;
    Object.defineProperty(target, key, {
      value: item.replacement,
      configurable: true,
      enumerable: saved?.enumerable ?? true,
      writable: true,
    });
    restore.push(() => {
      if (saved === undefined) delete target[key];
      else Object.defineProperty(target, key, saved);
    });
  }
}

/** Puts all globals back. Does nothing if they already are. */
export function leave(): void {
  active = null;
  const undo = restore;
  restore = [];
  for (let i = undo.length - 1; i >= 0; i--) undo[i]!();
}

interface Replacement {
  readonly target: Any;
  readonly key: string;
  readonly replacement: unknown;
  /** Refreshed on every `enter`, in case somebody replaced it, for example with a test spy. */
  original: Any;
}
let cached: Replacement[] | undefined;

/** Built on first use, since merely touching some globals makes Node load the modules behind. */
function replacements(): Replacement[] {
  if (cached !== undefined) return cached;
  const list: Replacement[] = [];
  const forbid = (target: Any, key: string, name: string, instead: string) => {
    if (typeof target?.[key] !== "function") return;
    const item: Replacement = {
      target,
      key,
      original: target[key],
      // A plain function, so that it can also stand in for a class.
      replacement: function (this: unknown, ...args: unknown[]): unknown {
        if (active !== null) throw active.escaped(`${name}()`, instead);
        // Somebody kept a reference taken during a run. Behave like the original.
        return new.target
          ? Reflect.construct(item.original, args)
          : Reflect.apply(item.original, this, args);
      },
    };
    list.push(item);
  };

  const { Date: RealDate, performance, crypto, process } = host;
  const time = "env.now()";
  forbid(RealDate, "now", "Date.now", time);
  list.push({
    target: host,
    key: "Date",
    original: RealDate,
    replacement: new Proxy(RealDate, {
      construct(target, args, newTarget) {
        if (args.length === 0 && active !== null) throw active.escaped("new Date()", time);
        return Reflect.construct(target, args, newTarget);
      },
      apply(target, self, args) {
        if (active !== null) throw active.escaped("Date()", time);
        return Reflect.apply(target, self, args);
      },
    }),
  });
  forbid(performance, "now", "performance.now", "env.monotonic()");
  forbid(process, "hrtime", "process.hrtime", "env.monotonic()");
  const hrtime = list.at(-1)!;
  if (hrtime.key === "hrtime") {
    // Without this, calling it would look like a TypeError in the code under test.
    const bigint = () => {
      if (active !== null) throw active.escaped("process.hrtime.bigint()", "env.monotonic()");
      return hrtime.original.bigint();
    };
    Object.assign(hrtime.replacement as object, { bigint });
  }
  forbid(Math, "random", "Math.random", "env.random()");
  forbid(crypto, "randomUUID", "crypto.randomUUID", "env.random()");
  forbid(crypto, "getRandomValues", "crypto.getRandomValues", "env.random()");
  const timer = "env.setTimer() or env.sleep()";
  for (const key of [
    "setTimeout",
    "setInterval",
    "setImmediate",
    "requestAnimationFrame",
    "requestIdleCallback",
  ]) {
    forbid(host, key, key, timer);
  }
  forbid(host.AbortSignal, "timeout", "AbortSignal.timeout", timer);
  for (const key of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) {
    forbid(host, key, key, "env.send()");
  }

  // Printing is harmless, but some hosts' consoles take the time while doing it.
  const { console } = host;
  for (const key of ["log", "info", "warn", "error", "debug", "trace", "dir", "table"]) {
    if (typeof console?.[key] !== "function") continue;
    const item: Replacement = {
      target: console,
      key,
      original: console[key],
      replacement: (...args: unknown[]) => {
        const trap = active;
        active = null;
        try {
          return Reflect.apply(item.original, console, args);
        } finally {
          active = trap;
        }
      },
    };
    list.push(item);
  }
  cached = list;
  return list;
}

// ---------------------------------------------------------------------------------------------
// Promise rejections nobody handles

const isNode =
  host.process?.versions?.node !== undefined && host.process.versions.bun === undefined;

/**
 * Node reports unhandled rejections before the next turn, so they can be caught exactly while
 * simulated code runs. Elsewhere they arrive some time later, so the listener has to stay for the
 * whole run and a little longer.
 */
export const rejectionsArriveLate = !isNode;

/** Diverts unhandled rejections to `listener`. Returns a function that undoes it. */
export function catchRejections(listener: (reason: unknown) => void): () => void {
  const { process } = host;
  if (typeof process?.rawListeners === "function") {
    const event = "unhandledRejection";
    const saved = process.rawListeners(event);
    process.removeAllListeners(event);
    process.on(event, listener);
    return () => {
      process.removeListener(event, listener);
      for (const other of saved) process.on(event, other);
    };
  }
  if (typeof host.addEventListener === "function") {
    const onEvent = (event: Any) => {
      event.preventDefault();
      listener(event.reason);
    };
    host.addEventListener("unhandledrejection", onEvent);
    return () => host.removeEventListener("unhandledrejection", onEvent);
  }
  return () => {};
}
