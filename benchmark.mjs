// Use a temporary database and an available port to isolate each benchmark run.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
const env = {
  ...process.env,
  DB: join(tmpdir(), randomUUID() + ".db"),
  PORT: "0",
  ENABLE_EVAL: "true",
  WEBHOOK_SECRET: randomUUID(),
};
const backend = spawn(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `import {server} from './server.mjs'; console.log(server.address().port)`,
  ],
  { env, stdio: ["ignore", "pipe", "inherit"] },
);
try {
  const [chunk] = await once(backend.stdout, "data", {
    signal: AbortSignal.timeout(10000),
  });
  const url = "http://127.0.0.1:" + Number(chunk.toString());
  const client = spawn(process.execPath, ["simulate.mjs", "300"], {
    env: { ...env, LOAD_URL: url },
    stdio: "inherit",
  });
  const [code] = await once(client, "exit");
  process.exitCode = code ?? 1;
} finally {
  backend.kill();
}
