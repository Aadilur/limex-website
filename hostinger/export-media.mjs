import "dotenv/config";

import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const outputDirectory = path.resolve(
  process.env.MIGRATION_OUTPUT_DIR || "hostinger/migration-output",
);

function mediaPath(root, key) {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0")) {
    throw new Error("The source media bucket contains an unsafe object key; export stopped.");
  }
  const parts = key.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("The source media bucket contains an unsafe object key; export stopped.");
  }
  const resolved = path.resolve(root, ...parts);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("The source media key resolves outside the export directory.");
  }
  return resolved;
}

function safeFailure(error) {
  const candidate = error && typeof error === "object" ? error : {};
  return {
    name: candidate.name || "MediaExportError",
    status: candidate.$metadata?.httpStatusCode || candidate.code || "unknown",
  };
}

async function exportMedia() {
  const { BUCKET: bucket, ENDPOINT: endpoint, REGION: region = "auto", ACCESS_KEY_ID: accessKeyId, SECRET_ACCESS_KEY: secretAccessKey } = process.env;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error("Source S3 configuration is incomplete; set BUCKET, ENDPOINT, ACCESS_KEY_ID and SECRET_ACCESS_KEY locally.");
  }

  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  await chmod(outputDirectory, 0o700);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stageDirectory = path.join(outputDirectory, `.media-files-${stamp}`);
  const archivePath = path.join(outputDirectory, `limex-media-${stamp}.tar.gz`);
  const client = new S3Client({
    region,
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  let objectCount = 0;
  let totalBytes = 0;
  let token;

  try {
    await mkdir(stageDirectory, { recursive: true, mode: 0o700 });
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
      );
      for (const item of page.Contents ?? []) {
        if (!item.Key) continue;
        const destination = mediaPath(stageDirectory, item.Key);
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: item.Key }));
        if (!object.Body || typeof object.Body.pipe !== "function") {
          throw new Error("A source media object did not return a readable stream; export stopped.");
        }
        await pipeline(
          object.Body,
          createWriteStream(destination, { flags: "wx", mode: 0o600 }),
        );
        objectCount += 1;
        totalBytes += Number(item.Size ?? 0);
      }
      if (page.IsTruncated && !page.NextContinuationToken) {
        throw new Error("The source media listing was incomplete; export stopped.");
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);

    if (objectCount < 1) throw new Error("The source media bucket returned no objects; refusing an empty export.");
    const tar = spawnSync("tar", ["-czf", archivePath, "-C", stageDirectory, "."], {
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
    });
    if (tar.error) throw tar.error;
    if (tar.status !== 0) throw new Error(`Media archive creation failed with status ${tar.status}.`);
    await chmod(archivePath, 0o600);
    console.log(`Read-only media export completed: ${objectCount} objects (${totalBytes} source bytes).`);
    console.log(`Archive: ${archivePath}`);
  } catch (error) {
    await rm(archivePath, { force: true }).catch(() => undefined);
    const safe = safeFailure(error);
    console.error(`Media export stopped safely (${safe.name}, ${safe.status}). Check source S3 access; no objects were deleted.`);
    process.exitCode = 1;
  } finally {
    await rm(stageDirectory, { recursive: true, force: true }).catch(() => undefined);
    client.destroy();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  exportMedia().catch((error) => {
    const safe = safeFailure(error);
    console.error(`Media export stopped safely (${safe.name}, ${safe.status}).`);
    process.exitCode = 1;
  });
}
