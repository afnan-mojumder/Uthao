/**
 * Heap in use after a full GC, in bytes. Hot-path "no heap growth" tests compare
 * two of these, so they measure retained growth instead of how much short-lived
 * garbage V8 happened not to have collected yet (which made them flaky in the
 * full parallel suite, T9.35). Needs `--expose-gc` (vitest.config.ts execArgv).
 */
export function settledHeapUsed(): number {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error('settledHeapUsed needs node --expose-gc (see vitest.config.ts execArgv)');
  gc();
  return process.memoryUsage().heapUsed;
}
