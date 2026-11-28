import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

import next from "next";

import { dispatchRequest } from "./http-dispatch.mjs";

process.env.NODE_ENV = "production";
process.env.HOSTINGER_SINGLE_PROCESS = "1";

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Hostinger must provide a valid PORT environment variable.");
}

function applyMigrations() {
  console.log("Applying pending Prisma migrations (no seed step)...");
  execFileSync(
    process.execPath,
    ["node_modules/prisma/build/index.js", "migrate", "deploy"],
    { stdio: "inherit", env: process.env },
  );
}

async function start() {
  applyMigrations();
  const nextApp = next({ dev: false, hostname: "0.0.0.0", port });
  await nextApp.prepare();
  const nextHandler = nextApp.getRequestHandler();

  const { buildApp } = await import("../dist/server/app.js");
  const serverFactory = (fastifyHandler) =>
    createServer((request, response) => {
      const handler = dispatchRequest(
        request.url ?? "/",
        fastifyHandler,
        nextHandler,
      );
      try {
        const result = handler(request, response);
        if (result && typeof result.catch === "function") {
          result.catch((error) => {
            console.error("Hostinger request handler failed:", error);
            if (!response.headersSent) response.statusCode = 500;
            response.end("Internal Server Error");
          });
        }
      } catch (error) {
        console.error("Hostinger request handler failed:", error);
        if (!response.headersSent) response.statusCode = 500;
        response.end("Internal Server Error");
      }
    });

  const api = await buildApp({ serverFactory });
  await api.listen({ port, host: "0.0.0.0" });
  console.log(`Limex is serving Next.js and Fastify on Hostinger port ${port}.`);

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`Received ${signal}; shutting down Limex.`);
    try {
      await api.close();
      process.exit(0);
    } catch (error) {
      console.error("Graceful shutdown failed:", error);
      process.exit(1);
    }
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  start().catch((error) => {
    console.error("Limex failed to start on Hostinger:", error);
    process.exitCode = 1;
  });
}
