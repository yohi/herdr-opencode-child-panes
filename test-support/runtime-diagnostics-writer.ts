import { createRuntimeDiagnostics } from "../src/runtime-diagnostics.js";

const directory = process.env.HERDR_DIAGNOSTICS_TEST_DIRECTORY;
const instanceId = process.env.HERDR_DIAGNOSTICS_TEST_INSTANCE;
const writes = Number(process.env.HERDR_DIAGNOSTICS_TEST_WRITES ?? 0);
const maxTotalBytes = Number(process.env.HERDR_DIAGNOSTICS_TEST_MAX_TOTAL_BYTES ?? 0);

if (
  !directory ||
  !instanceId ||
  !Number.isSafeInteger(writes) ||
  writes < 1 ||
  !Number.isSafeInteger(maxTotalBytes) ||
  maxTotalBytes < 1
) {
  throw new Error("Runtime diagnostics writer fixture is missing its bounded test inputs");
}

const diagnostics = createRuntimeDiagnostics({
  enabled: true,
  directory,
  runtimeInstanceId: instanceId,
  rootCorrelation: 1,
  maxTotalBytes,
});

for (let index = 0; index < writes; index += 1) {
  diagnostics.record("activation.setup", "root", { count: index });
}

await diagnostics.flush();
