import assert from "node:assert/strict";
import test from "node:test";
import { dispatchRequest, isApiRequest } from "./http-dispatch.mjs";

test("API dispatch matches /api and its descendants only", () => {
  assert.equal(isApiRequest("/api"), true);
  assert.equal(isApiRequest("/api/health?ready=1"), true);
  assert.equal(isApiRequest("https://example.com/api/items"), true);
  assert.equal(isApiRequest("/apiary"), false);
  assert.equal(isApiRequest("/about"), false);
});

test("request dispatch chooses API or Next handler by URL path", () => {
  const api = () => "api";
  const next = () => "next";
  assert.equal(dispatchRequest("/api/menu", api, next), api);
  assert.equal(dispatchRequest("/blog", api, next), next);
});
