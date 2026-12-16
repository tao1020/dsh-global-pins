import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apply,
  inject,
  MAX_SETTINGS_BYTES,
  SEARCH_ENDPOINT,
} from "../index.js";

// The index cache resolves DSH_PROFILE_DIR and the settings store resolves
// DSH_HOME; point both at a throwaway home so the suite never touches the real
// profile or the user's settings.
const homeDir = await mkdtemp(join(tmpdir(), "global-pins-host-"));
after(() => rm(homeDir, { recursive: true, force: true }));

function fakeRequest(options = {}) {
  const body = options.body ?? "";
  const handlers = {};
  const request = {
    method: options.method ?? "GET",
    url: options.url ?? `${SEARCH_ENDPOINT}?q=test`,
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    headers: { host: "127.0.0.1:49463", ...options.headers },
    on(event, handler) {
      handlers[event] = handler;
      return request;
    },
  };
  // Deliver the body only after the route attached its listeners.
  queueMicrotask(() => {
    if (body !== "") handlers.data?.(Buffer.from(body));
    handlers.end?.();
  });
  return request;
}

function fakeResponse() {
  const state = { status: 0, headers: {}, body: "" };
  return {
    state,
    writableEnded: false,
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers ?? {};
    },
    end(chunk) {
      state.body = typeof chunk === "string" ? chunk : "";
      this.writableEnded = true;
    },
  };
}

/** One stored session as `sessionPersistence` would report it. */
function sessionSnapshots(events, id, overrides = {}) {
  return {
    header: { id, createdAt: 1_000, cwd: "/work", ...overrides },
    eventCount: events.length,
    sizeBytes: 128,
    revision: `dev:1:2:3:4`,
    events,
  };
}

function messageEvent(seq, role, text) {
  return role === "user"
    ? {
        type: "user/message",
        seq,
        time: 1_000 + seq,
        data: { content: [{ type: "text", text }] },
      }
    : {
        type: "assistant/message",
        seq,
        time: 1_000 + seq,
        data: { message: { content: [{ type: "text", text }] } },
      };
}

function persistenceWith(sessions) {
  return {
    list: async () =>
      sessions.map(({ events: _events, ...snapshot }) => snapshot),
    open(id) {
      const found = sessions.find((session) => session.header.id === id);
      if (!found) throw new Error(`no such session: ${id}`);
      return {
        async read(from) {
          return { events: found.events.slice(from) };
        },
        async close() {},
      };
    },
  };
}

let caseId = 0;

function setup(failure, persistence = { list: async () => [] }) {
  caseId += 1;
  const caseHome = join(homeDir, `case-${caseId}`);
  process.env.DSH_HOME = caseHome;
  process.env.DSH_PROFILE_DIR = join(caseHome, "profile");
  let tool;
  const disposers = [];
  const routes = new Map();
  let disposed = false;
  const calls = [];
  const result = { committed: true };
  let titleProvider;
  const method = (name) => async (args) => {
    calls.push([name, args]);
    if (failure) throw failure;
    return result;
  };
  apply({
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === "function") disposers.push(dispose);
      return dispose;
    },
    tools: {
      register(value) {
        tool = value;
        return () => {
          disposed = true;
        };
      },
    },
    workspaceController: Object.fromEntries(
      [
        "pinSession",
        "unpinSession",
        "archiveSession",
        "unarchiveSession",
        "create",
        "rename",
      ].map((name) => [name, method(`workspace.${name}`)]),
    ),
    sessionController: {
      rename: method("session.rename"),
      fork: method("session.fork"),
    },
    sessionPersistence: persistence,
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    sessionTitle: {
      register(provider) {
        titleProvider = provider;
        return () => {
          titleProvider = undefined;
        };
      },
    },
  });
  const execute = (args, signal = new AbortController().signal) =>
    tool.execute(args, { signal });
  const call = async (options = {}) => {
    const route = routes.get(SEARCH_ENDPOINT);
    assert.ok(route, "search route is registered");
    const response = fakeResponse();
    await route.handler(fakeRequest(options), response);
    return response.state;
  };
  const post = (options = {}) =>
    call({
      ...options,
      method: "POST",
      url: `${SEARCH_ENDPOINT}?op=settings`,
      headers: {
        "content-type": "application/json",
        "x-global-pins": "1",
        ...options.headers,
      },
      body: options.body,
    });
  const postSearch = (body, options = {}) =>
    call({
      ...options,
      method: "POST",
      url: `${SEARCH_ENDPOINT}?op=search`,
      headers: {
        "content-type": "application/json",
        "x-global-pins": "1",
        ...(options.headers ?? {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const cleanup = () => {
    for (const dispose of disposers.splice(0)) dispose();
  };
  return {
    tool,
    calls,
    result,
    execute,
    routes,
    call,
    post,
    postSearch,
    cleanup,
    isDisposed: () => disposed,
    titleProvider: () => titleProvider,
  };
}

function payload(response) {
  return JSON.parse(response.body);
}

test("registers one exclusive tool and existing services only", () => {
  const f = setup();
  const { tool } = f;
  assert.deepEqual(inject, [
    "tools",
    "workspaceController",
    "sessionController",
    "sessionPersistence",
    "webServer",
    "llm",
    "sessionTitle",
  ]);
  assert.equal(tool.name, "global_pins_manage");
  assert.equal(tool.isConcurrencySafe, undefined);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(f.titleProvider().id, "session-title-format");
  assert.equal(f.titleProvider().automatic, "all-prompts");
});

test("plugin effect returns registration cleanup", () => {
  const f = setup();
  assert.equal(f.isDisposed(), false);
  f.cleanup();
  assert.equal(f.isDisposed(), true);
});

const cases = [
  ["pin", { sessionId: "s" }, "workspace.pinSession"],
  ["unpin", { sessionId: "s" }, "workspace.unpinSession"],
  ["archive", { sessionId: "s" }, "workspace.archiveSession"],
  ["restore", { sessionId: "s" }, "workspace.unarchiveSession"],
  ["createWorkspace", { path: "/existing" }, "workspace.create"],
  ["renameWorkspace", { workspaceId: "w", title: "Work" }, "workspace.rename"],
  ["renameSession", { sessionId: "s", title: "Chat" }, "session.rename"],
  ["fork", { sessionId: "s" }, "session.fork"],
];
for (const [action, args, method] of cases) {
  test(`${action} delegates exactly once and returns committed result`, async () => {
    const f = setup();
    const value = await f.execute({ action, ...args });
    assert.deepEqual(f.calls, [
      [method, action === "fork" ? { ...args, allowMigration: false } : args],
    ]);
    assert.deepEqual(value, { action, result: f.result });
    assert.deepEqual(
      JSON.parse(f.tool.output.render({}, value)[0].text),
      value,
    );
  });
}

test("invalid inputs never reach a business operation", async () => {
  for (const args of [
    null,
    [],
    "pin",
    {},
    { action: "__proto__" },
    { action: "pin" },
    { action: "pin", sessionId: 1 },
    { action: "pin", sessionId: "  " },
    { action: "renameSession", sessionId: "s", title: "" },
    { action: "archive", sessionId: "s", stopActivity: true },
    { action: "pin", sessionId: "s", workspaceId: "other" },
  ]) {
    const f = setup();
    await assert.rejects(f.execute(args), TypeError);
    assert.deepEqual(f.calls, []);
  }
});

test("business refusal preserves exact error and never retries or stops work", async () => {
  const error = Object.assign(new Error("Session has running work"), {
    code: "workspace/session-active",
  });
  const f = setup(error);
  await assert.rejects(
    f.execute({ action: "archive", sessionId: "s" }),
    (value) => value === error,
  );
  assert.deepEqual(f.calls, [["workspace.archiveSession", { sessionId: "s" }]]);
});

test("cancelled calls do not mutate", async () => {
  const f = setup();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f.execute({ action: "pin", sessionId: "s" }, controller.signal),
    { name: "AbortError" },
  );
  assert.deepEqual(f.calls, []);
});

test("search route answers loopback same-origin GET only", async () => {
  const f = setup();
  const ok = await f.call({
    url: `${SEARCH_ENDPOINT}?q=${encodeURIComponent("海悦花园")}&limit=5`,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["cache-control"], "no-store");
  const body = payload(ok);
  assert.equal(body.ok, true);
  assert.equal(body.state, "idle");
  assert.deepEqual(body.items, []);

  assert.equal((await f.call({ remoteAddress: "10.0.0.5" })).status, 403);
  assert.equal(
    (await f.call({ headers: { "sec-fetch-site": "cross-site" } })).status,
    403,
  );
  assert.equal(
    (await f.call({ headers: { origin: "http://evil.example" } })).status,
    403,
  );
  assert.equal(
    (
      await f.call({
        headers: {
          host: "evil.example:49463",
          origin: "http://evil.example:49463",
        },
      })
    ).status,
    403,
    "a rebinding host cannot pass by matching its own Origin",
  );
  assert.equal(
    (await f.call({ headers: { origin: "http://127.0.0.1:49463" } })).status,
    200,
  );
  assert.equal((await f.call({ method: "PUT" })).status, 405);
  assert.deepEqual(
    (await f.call({ method: "PUT" })).headers.allow,
    "GET, HEAD, POST",
  );
  assert.equal(
    (await f.call({ method: "POST" })).status,
    404,
    "POST without a supported op is an unknown operation",
  );
  assert.equal((await f.call({ method: "HEAD" })).status, 200);
});

test("unknown operations are rejected without touching the index", async () => {
  const f = setup();
  const response = await f.call({ url: `${SEARCH_ENDPOINT}?op=nope` });
  assert.equal(response.status, 400);
  assert.equal(payload(response).ok, false);
});

test("filtered search requires the write guard and validates its body", async () => {
  const f = setup();
  assert.equal(
    (
      await f.postSearch(
        { q: "x", ids: [] },
        { headers: { "x-global-pins": "" } },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.postSearch(
        { q: "x", ids: [] },
        { headers: { "content-type": "text/plain" } },
      )
    ).status,
    415,
  );
  assert.equal(
    (
      await f.postSearch(
        { q: "x", ids: [] },
        { headers: { origin: "http://evil.example" } },
      )
    ).status,
    403,
  );
  assert.equal(
    (await f.postSearch({ q: "x", ids: [] }, { remoteAddress: "10.0.0.5" }))
      .status,
    403,
  );
  assert.equal((await f.postSearch("not json")).status, 400);
  for (const body of [
    { q: "x" },
    { q: "x", ids: "s" },
    { q: "x", ids: [1] },
    { q: "x", ids: [""] },
    { q: 1, ids: [] },
    { q: "x", ids: [], limit: 0 },
    { q: "x", ids: [], limit: 51 },
    { q: "x", ids: [], limit: "5" },
    { q: "x", ids: [], extra: true },
  ]) {
    assert.equal((await f.postSearch(body)).status, 400, JSON.stringify(body));
  }
  const many = Array.from({ length: 5_001 }, (_, index) => `s-${index}`);
  assert.equal((await f.postSearch({ q: "x", ids: many })).status, 400);
  assert.equal(
    (await f.postSearch({ q: "x", ids: ["s".repeat(257)] })).status,
    400,
  );
});

test("empty ids never degrade into an unfiltered search", async () => {
  const events = [messageEvent(0, "user", "海悦花园装修预算")];
  const f = setup(undefined, persistenceWith([sessionSnapshots(events, "s1")]));
  await waitForIndex(f);

  const unfiltered = payload(
    await f.call({
      url: `${SEARCH_ENDPOINT}?q=${encodeURIComponent("海悦花园")}`,
    }),
  );
  assert.equal(unfiltered.hits, 1);

  const empty = payload(await f.postSearch({ q: "海悦花园", ids: [] }));
  assert.deepEqual(empty.items, []);
  assert.equal(empty.hits, 0);
  assert.equal(empty.truncated, false);
  assert.equal(empty.state, "ready");
  assert.equal(empty.ok, true);

  const selected = payload(
    await f.postSearch({ q: "海悦花园", ids: ["s1"], limit: 5 }),
  );
  assert.deepEqual(
    selected.items.map((item) => item.sessionId),
    ["s1"],
  );
  assert.equal(selected.hits, 1);
  assert.equal(selected.truncated, false);
});

test("filtered search applies the filter before the limit", async () => {
  const sessions = Array.from({ length: 60 }, (_, index) => {
    const events = [messageEvent(0, "user", `季度报告 第${index}项`)];
    // The newest session ranks first; s-00 therefore ranks 60th.
    events[0].time = 1_000 + index;
    return sessionSnapshots(events, `s-${String(index).padStart(2, "0")}`, {
      createdAt: 1_000 + index,
    });
  });
  const f = setup(undefined, persistenceWith(sessions));
  await waitForIndex(f, 60);

  const unfiltered = payload(
    await f.call({
      url: `${SEARCH_ENDPOINT}?q=${encodeURIComponent("报告")}&limit=5`,
    }),
  );
  assert.equal(unfiltered.hits, 60);
  assert.equal(unfiltered.items.length, 5);
  assert.equal(
    unfiltered.items.some((item) => item.sessionId === "s-00"),
    false,
    "the oldest match must be beyond the unfiltered limit",
  );

  const filtered = payload(
    await f.postSearch({ q: "报告", limit: 5, ids: ["s-00"] }),
  );
  assert.equal(filtered.ok, true);
  assert.equal(filtered.total, 60, "index state is unchanged");
  assert.equal(filtered.hits, 1, "hits counts filtered matches only");
  assert.equal(filtered.truncated, false);
  assert.deepEqual(
    filtered.items.map((item) => item.sessionId),
    ["s-00"],
  );

  const narrowed = payload(
    await f.postSearch({ q: "报告", limit: 1, ids: ["s-00", "s-01"] }),
  );
  assert.equal(narrowed.hits, 2);
  assert.equal(narrowed.truncated, true);
  assert.deepEqual(
    narrowed.items.map((item) => item.sessionId),
    ["s-01"],
  );
});

test("settings read starts empty and reports the absent revision", async () => {
  const f = setup();
  const response = await f.call({ url: `${SEARCH_ENDPOINT}?op=settings` });
  assert.equal(response.status, 200);
  assert.deepEqual(payload(response), {
    ok: true,
    revision: "",
    settings: null,
  });
});

test("settings write commits, bumps the revision and is readable back", async () => {
  const f = setup();
  const written = await f.post({
    body: JSON.stringify({ settings: { mode: "manual" }, revision: "" }),
  });
  assert.equal(written.status, 200);
  const committed = payload(written);
  assert.equal(committed.ok, true);
  assert.match(committed.revision, /^sha256:[0-9a-f]{64}$/u);
  assert.deepEqual(committed.settings, { mode: "manual" });

  const read = payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=settings` }));
  assert.equal(read.revision, committed.revision);
  assert.deepEqual(read.settings, { mode: "manual" });
});

test("stale settings revisions conflict instead of overwriting", async () => {
  const f = setup();
  const firstResponse = await f.post({
    body: JSON.stringify({ settings: { tab: "pins" }, revision: "" }),
  });
  assert.equal(firstResponse.status, 200);
  const first = payload(firstResponse);

  const conflict = await f.post({
    body: JSON.stringify({ settings: { tab: "recent" }, revision: "" }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(payload(conflict).revision, first.revision);

  const appliedResponse = await f.post({
    body: JSON.stringify({
      settings: { tab: "recent" },
      revision: first.revision,
    }),
  });
  assert.equal(appliedResponse.status, 200);
  const applied = payload(appliedResponse);
  assert.deepEqual(applied.settings, { tab: "recent" });
});

test("settings writes require the JSON content type and the CSRF header", async () => {
  const f = setup();
  const body = JSON.stringify({ settings: {}, revision: "" });
  assert.equal(
    (await f.post({ headers: { "x-global-pins": "" }, body })).status,
    403,
  );
  assert.equal(
    (
      await f.post({
        headers: { "content-type": "text/plain" },
        body,
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await f.post({
        headers: { origin: "http://evil.example" },
        body,
      })
    ).status,
    403,
  );
  assert.equal((await f.post({ remoteAddress: "10.0.0.5", body })).status, 403);
  assert.equal(
    (
      await f.post({
        headers: { "sec-fetch-site": "cross-site" },
        body,
      })
    ).status,
    403,
  );
});

test("settings writes reject malformed and oversized bodies", async () => {
  const f = setup();
  const bad = [
    "not json",
    "[]",
    JSON.stringify({ settings: [] }),
    JSON.stringify({ settings: {}, revision: 1 }),
    JSON.stringify({ settings: {}, revision: "", extra: true }),
  ];
  for (const body of bad) {
    assert.equal((await f.post({ body })).status, 400, body);
  }
  const huge = JSON.stringify({
    settings: { aliases: { s: "x".repeat(MAX_SETTINGS_BYTES) } },
    revision: "",
  });
  assert.equal((await f.post({ body: huge })).status, 413);
  assert.equal(
    (
      await f.post({
        headers: { "content-length": String(MAX_SETTINGS_BYTES * 4) },
        body: "{}",
      })
    ).status,
    413,
  );
});

test("settings rejects unknown fields with the store's validation", async () => {
  const f = setup();
  const response = await f.post({
    body: JSON.stringify({ settings: { nope: true }, revision: "" }),
  });
  assert.equal(response.status, 400);
  assert.equal(payload(response).ok, false);
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=settings` })).status,
    200,
  );
  assert.deepEqual(
    payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=settings` })).settings,
    null,
    "a rejected write leaves the document unchanged",
  );
});

test("settings POST requires op=settings", async () => {
  const f = setup();
  const response = await f.call({
    method: "POST",
    url: `${SEARCH_ENDPOINT}?op=preview`,
    headers: { "content-type": "application/json", "x-global-pins": "1" },
  });
  assert.equal(response.status, 404);
});

test("preview and context validate their identifiers", async () => {
  const f = setup();
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=preview` })).status,
    400,
  );
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=context&id=s1` })).status,
    404,
  );
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=context&id=s1&offset=-1` }))
      .status,
    400,
  );
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=context&id=s1&offset=x` }))
      .status,
    400,
  );
});

test("preview returns the newest exchange and context a hit window", async () => {
  const events = [
    messageEvent(0, "user", "海悦花园项目进度"),
    messageEvent(1, "assistant", "已经完成一半"),
    messageEvent(2, "user", "下周三评审可以吗"),
    messageEvent(3, "assistant", "好的，评审安排在周三上午"),
  ];
  const f = setup(undefined, persistenceWith([sessionSnapshots(events, "s1")]));
  await waitForIndex(f);

  const preview = await f.call({
    url: `${SEARCH_ENDPOINT}?op=preview&id=s1`,
  });
  assert.equal(preview.status, 200);
  assert.deepEqual(payload(preview), {
    ok: true,
    user: "下周三评审可以吗",
    assistant: "好的，评审安排在周三上午",
  });

  const context = await f.call({
    url: `${SEARCH_ENDPOINT}?op=context&id=s1&q=${encodeURIComponent("评审")}&offset=0`,
  });
  assert.equal(context.status, 200);
  const found = payload(context);
  assert.equal(found.ok, true);
  assert.equal(found.total, 2);
  assert.ok(found.messages.length >= 1 && found.messages.length <= 11);
  assert.equal(found.messages[found.index].text.includes("评审"), true);
  assert.equal(typeof found.seq, "number");
  assert.equal(found.messages[found.index].match !== null, true);

  const empty = payload(
    await f.call({
      url: `${SEARCH_ENDPOINT}?op=context&id=s1&q=${encodeURIComponent("不存在的词")}`,
    }),
  );
  assert.deepEqual(empty, {
    ok: true,
    messages: [],
    index: -1,
    total: 0,
    seq: null,
  });

  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=missing` })).status,
    404,
  );
});

test("search still finds the indexed conversation after the refresh", async () => {
  const events = [messageEvent(0, "user", "海悦花园装修预算")];
  const f = setup(undefined, persistenceWith([sessionSnapshots(events, "s1")]));
  const state = await waitForIndex(f);
  assert.equal(state.indexed, 1);
  const found = payload(
    await f.call({
      url: `${SEARCH_ENDPOINT}?q=${encodeURIComponent("海悦花园")}`,
    }),
  );
  assert.equal(found.items[0].sessionId, "s1");
  assert.equal(found.hits, 1);
});

test("search route is disposed with the plugin", () => {
  const f = setup();
  assert.equal(f.routes.has(SEARCH_ENDPOINT), true);
  f.cleanup();
  assert.equal(f.routes.has(SEARCH_ENDPOINT), false);
});

async function waitForIndex(f, expected = 1) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = payload(await f.call({ url: SEARCH_ENDPOINT }));
    if (state.state === "ready" && state.indexed >= expected) return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the conversation index never reached ${expected} entries`);
}
