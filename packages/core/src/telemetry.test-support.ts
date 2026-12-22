// The context manager of the telemetry tests. This module is only an input of the tests. Do not import it in the source.
import { ROOT_CONTEXT, type Context, type ContextManager } from "@opentelemetry/api";

/** A context manager for synchronous code only. The operations have no asynchronous part. */
export class SyncContext implements ContextManager {
  private now: Context = ROOT_CONTEXT;
  active(): Context {
    return this.now;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(next: Context, fn: F, thisArg?: ThisParameterType<F>, ...args: A): ReturnType<F> {
    const before = this.now;
    this.now = next;
    try {
      return fn.call(thisArg, ...args);
    } finally {
      this.now = before;
    }
  }
  bind<T>(_context: Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    return this;
  }
}
