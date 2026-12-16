// The command line of the quick check. Provider keys come from the environment, as in every other command here;
// WEB_BENCH_ENV_FILE, when set, is loaded first. Nothing prints or stores a key.
import { adapters, missingEnv } from "../adapters/index.ts";
import type { ProviderId } from "../core/types.ts";
import { probeProviders } from "../probes/providers.ts";
import { liveTransport } from "../v3/oracle.ts";
import { EXIT, quick } from "./index.ts";
import { refreshKeys } from "./refresh-keys.ts";

if (process.env.WEB_BENCH_ENV_FILE) process.loadEnvFile(process.env.WEB_BENCH_ENV_FILE);
const isProvider = (id: string): id is ProviderId => id in adapters;
const controller = new AbortController();
// The first Ctrl-C stops dispatching; calls in flight are dropped and called again on the next run in the same folder.
process.once("SIGINT", () => {
  process.stderr.write("stopping: rows already written are kept; run again with the same --out to finish\n");
  controller.abort();
});

try {
  process.exitCode = await quick(process.argv.slice(2), {
    repo: new URL("../../", import.meta.url).pathname,
    env: process.env,
    adapters,
    missingEnv: (provider) => (isProvider(provider) ? missingEnv(provider) : []),
    probeProviders,
    transport: liveTransport,
    refreshKeys,
    now: () => new Date(),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    signal: controller.signal,
  });
} catch (error) {
  process.stderr.write(`quick check failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = EXIT.refused;
}
