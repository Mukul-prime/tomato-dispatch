process.env.ENABLE_EVAL = "true";
process.env.WEBHOOK_SECRET ||= "whsec_aiopen_r2_test";
process.env.DB ||= "demo.db";
process.env.PORT ||= "3100";
await import("./server.mjs");
console.log("Tomato demo http://localhost:" + process.env.PORT);
