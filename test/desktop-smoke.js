// Optional integration check in the installed Electron runtime. Synthetic data only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { provider, searchNative, within } from "../native-search.js";

const load = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
const { Context } = load("@deepseek-ai/cordis");
const { SqliteSessionSearch } = load("@deepseek-ai/dsh-session-search-sqlite");
const ctx = new Context();
const id = "fixture";
const content = [{ type: "text", text: "测试数据库" }];
const events = [
  { seq: 0, time: 100, type: "session/title", data: { title: "合成标题" } },
  {
    seq: 1,
    time: 101,
    type: "user/message",
    data: { source: { kind: "user" }, content },
  },
  {
    seq: 2,
    time: 102,
    type: "assistant/message",
    data: { message: { content } },
  },
];
const snapshot = {
  header: { id, createdAt: 100, cwd: "/fixture" },
  eventCount: events.length,
  sizeBytes: 110,
  revision: "one",
};
ctx.provide("sessionPersistence", {
  drainFlushed: async () => {},
  list: async () => [snapshot],
  stat: async () => snapshot,
  open: async () => ({
    inheritedEventCount: 0,
    read: async () => ({ events }),
    close: async () => {},
  }),
});
const service = new SqliteSessionSearch(ctx, {
  indexPath: ":memory:",
  warmup: false,
});
try {
  await new Promise(setImmediate);
  const native = provider(ctx);
  const signal = AbortSignal.timeout(5000);
  const run = (query) =>
    searchNative(native, { query, limit: 50, ids: [id] }, signal, () => {});
  const result = await run("数据库");
  assert.equal(result.items[0].sessionId, id);
  assert.ok([1, 2].includes(result.items[0].seq));
  assert.equal((await run("合成标题")).items[0].seq, null);
  assert.deepEqual((await within(native, id, "数据库", signal)).items, [
    { seq: 1 },
    { seq: 2 },
  ]);
  console.log("Desktop SQLite: title, prompt, response and event positions OK");
} finally {
  await service.close();
}
