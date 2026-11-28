import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  deleteLocalObject,
  getLocalObject,
  preflightLocalStorage,
  resolveLocalStorageRoot,
  uploadLocalObject,
} from "../server/shared/storage/local-object-storage.ts";

async function readStream(readable) {
  const chunks = [];
  for await (const chunk of readable) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("local media directory stays under account home and rejects deployment folders", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "limex-hostinger-home-"));
  try {
    assert.equal(
      resolveLocalStorageRoot(undefined, home),
      path.join(await realpath(home), "limex-media"),
    );
    assert.throws(() => resolveLocalStorageRoot(path.join(home, "public_html", "media"), home));
    assert.throws(() => resolveLocalStorageRoot(path.join(home, "hbuilds", "current", "media"), home));
    assert.throws(() => resolveLocalStorageRoot(path.join(home, "..", "outside"), home));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("local media uploads are atomic, readable, and deletable", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "limex-hostinger-home-"));
  const root = resolveLocalStorageRoot(path.join(home, "limex-media"), home);
  const key = "blog/post-1/cover.webp";
  const bytes = Buffer.from("image-bytes");
  try {
    await uploadLocalObject(root, key, bytes);
    const stored = await getLocalObject(root, key);
    assert.ok(stored);
    assert.equal(stored.contentLength, bytes.length);
    assert.deepEqual(await readStream(stored.body), bytes);
    await deleteLocalObject(root, key);
    assert.equal(await getLocalObject(root, key), null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("local storage rejects traversal and passes write/read/delete preflight", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "limex-hostinger-home-"));
  const root = resolveLocalStorageRoot(path.join(home, "limex-media"), home);
  try {
    await assert.rejects(() => uploadLocalObject(root, "../outside", Buffer.from("x")));
    await assert.rejects(() => getLocalObject(root, "/absolute/path"));
    const result = await preflightLocalStorage(root);
    assert.equal(result.writable, true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
