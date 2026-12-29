import { afterEach } from "vitest";

// Every test file gets this (vitest.config.ts `setupFiles`). Vitest's worker
// reports progress to the main process over RPC, and the replies arrive as I/O
// events. A run of synchronous tests never lets the event loop take them, and
// once a file has run for 60 s without a turn, the reply's timer fires first:
// `Timeout calling "onTaskUpdate"`, though every test passed. One turn after
// each test lets the replies in. `setImmediate` is taken at load, before a test
// could install fake timers.
const turn = globalThis.setImmediate;
afterEach(() => new Promise<void>((resolve) => turn(() => resolve())));
