// The one Node API the Worker uses (available with the nodejs_compat flag in wrangler.jsonc). Only the Worker
// type check reads this file; tests and scripts get the real Node types.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, fn: () => R): R;
    getStore(): T | undefined;
  }
}
