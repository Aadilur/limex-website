import { existsSync, realpathSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

export class InvalidStoragePathError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InvalidStoragePathError";
  }
}

export function isPathInside(parentPath: string, childPath: string) {
  const relative = path.relative(parentPath, childPath);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export function resolveLocalStorageRoot(
  configuredPath?: string,
  accountHome = homedir(),
) {
  const home = path.resolve(accountHome);
  const requestedRoot = path.resolve(configuredPath?.trim() || path.join(home, "limex-media"));

  if (requestedRoot === home || !isPathInside(home, requestedRoot)) {
    throw new InvalidStoragePathError("Media storage must use a dedicated directory under the account home directory.");
  }

  const pathParts = path.relative(home, requestedRoot).split(path.sep);
  if (pathParts.some((part) => part === "hbuilds" || part === "public_html")) {
    throw new InvalidStoragePathError("Media storage cannot be inside a deployment-managed directory.");
  }

  let existingAncestor = requestedRoot;
  const missingParts = [];
  while (!existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) {
      throw new InvalidStoragePathError("Media storage path could not be resolved.");
    }
    missingParts.unshift(path.basename(existingAncestor));
    existingAncestor = parent;
  }

  const realHome = realpathSync(home);
  const realAncestor = realpathSync(existingAncestor);
  const root = path.resolve(realAncestor, ...missingParts);
  if (root === realHome || !isPathInside(realHome, root)) {
    throw new InvalidStoragePathError("Media storage must resolve inside the account home directory.");
  }

  const canonicalParts = path.relative(realHome, root).split(path.sep);
  if (canonicalParts.some((part) => part === "hbuilds" || part === "public_html")) {
    throw new InvalidStoragePathError("Media storage cannot resolve into a deployment-managed directory.");
  }

  return root;
}

function resolveObjectPath(root: string, objectKey: string) {
  if (
    !objectKey ||
    objectKey.startsWith("/") ||
    objectKey.includes("\\") ||
    objectKey.includes("\0")
  ) {
    throw new InvalidStoragePathError("The media object key is invalid.");
  }

  const segments = objectKey.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new InvalidStoragePathError("The media object key is invalid.");
  }

  const resolved = path.resolve(root, ...segments);
  if (!isPathInside(root, resolved) || resolved === root) {
    throw new InvalidStoragePathError("The media object key is outside the storage directory.");
  }
  return resolved;
}

async function ensureRoot(root: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const actualRoot = await realpath(root);
  if (actualRoot !== path.resolve(root)) {
    throw new InvalidStoragePathError("Media storage cannot resolve through a symbolic link.");
  }
  return actualRoot;
}

async function ensureParentInside(root: string, objectPath: string) {
  const parent = path.dirname(objectPath);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const actualParent = await realpath(parent);
  if (!isPathInside(root, actualParent)) {
    throw new InvalidStoragePathError("Media storage path escaped its configured directory.");
  }
  return actualParent;
}

export async function uploadLocalObject(
  configuredRoot: string,
  objectKey: string,
  body: Buffer,
) {
  const root = await ensureRoot(configuredRoot);
  const destination = resolveObjectPath(root, objectKey);
  await ensureParentInside(root, destination);

  const temporaryPath = `${destination}.tmp-${randomUUID()}`;
  const handle = await open(temporaryPath, "wx", 0o600);
  try {
    await handle.writeFile(body);
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await rename(temporaryPath, destination);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function getLocalObject(
  configuredRoot: string,
  objectKey: string,
): Promise<{ body: Readable; contentLength: number } | null> {
  const root = await ensureRoot(configuredRoot);
  const objectPath = resolveObjectPath(root, objectKey);

  try {
    const actualParent = await realpath(path.dirname(objectPath));
    if (!isPathInside(root, actualParent)) {
      throw new InvalidStoragePathError("Media storage path escaped its configured directory.");
    }
    const info = await lstat(objectPath);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    return {
      body: createReadStream(objectPath, { flags: "r" }),
      contentLength: info.size,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function deleteLocalObject(
  configuredRoot: string,
  objectKey: string,
) {
  const root = await ensureRoot(configuredRoot);
  const objectPath = resolveObjectPath(root, objectKey);
  try {
    const actualParent = await realpath(path.dirname(objectPath));
    if (!isPathInside(root, actualParent)) {
      throw new InvalidStoragePathError("Media storage path escaped its configured directory.");
    }
    await unlink(objectPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function preflightLocalStorage(configuredRoot: string) {
  const root = await ensureRoot(configuredRoot);
  const probeKey = `.preflight/${randomUUID()}.probe`;
  const probePath = resolveObjectPath(root, probeKey);
  await ensureParentInside(root, probePath);
  const expected = Buffer.from("limex-hostinger-storage-preflight");
  const handle = await open(probePath, "wx", 0o600);
  try {
    await handle.writeFile(expected);
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    const info = await stat(probePath);
    if (info.size !== expected.byteLength) {
      throw new Error("Media storage preflight read-back did not match.");
    }
  } finally {
    await unlink(probePath).catch(() => undefined);
    await rm(path.dirname(probePath), { recursive: true, force: true }).catch(() => undefined);
  }

  return { root, writable: true };
}
