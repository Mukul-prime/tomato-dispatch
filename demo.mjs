// Set demo defaults before importing the server because startup reads the environment.
import { randomUUID } from "node:crypto";
process.env.ENABLE_EVAL = "true";
process.env.WEBHOOK_SECRET ||= randomUUID();
process.env.DB ||= "demo.db";
process.env.PORT ||= "3100";
await import("./server.mjs");
console.log("Tomato demo http://localhost:" + process.env.PORT);
