import { pathToFileURL } from "node:url";

import {
  preflightLocalStorage,
  resolveLocalStorageRoot,
} from "../dist/server/shared/storage/local-object-storage.js";

async function main() {
  const root = resolveLocalStorageRoot(process.env.HOSTINGER_STORAGE_DIR);
  await preflightLocalStorage(root);
  console.log("Hostinger media directory passed the write/read/delete check.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error("Hostinger media preflight failed:", error.message);
    process.exitCode = 1;
  });
}
