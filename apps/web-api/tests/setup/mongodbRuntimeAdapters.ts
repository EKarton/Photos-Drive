import os from 'os';
import { MongoClientOptions } from 'mongodb';

// mongodb >= 7.10 loads the default `os` runtime adapter via dynamic
// `import('os')`, which fails inside Jest's CommonJS VM without
// `--experimental-vm-modules` (and enabling that flag conflicts with
// OpenTelemetry instrumentation teardown). Default `runtimeAdapters.os` to
// Node's `os` module in Jest tests.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const runtimeAdapters = require('mongodb/lib/runtime_adapters') as {
  resolveRuntimeAdapters: (options: MongoClientOptions) => Promise<unknown>;
};

const originalResolve = runtimeAdapters.resolveRuntimeAdapters;
runtimeAdapters.resolveRuntimeAdapters = async (options: MongoClientOptions) =>
  originalResolve({
    ...options,
    runtimeAdapters: {
      os,
      ...options?.runtimeAdapters
    }
  });
