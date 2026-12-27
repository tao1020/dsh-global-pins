import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { searchCacheDir } from "../search.js";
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
        data: { source: { kind: "user" }, content: [{ type: "text", text }] },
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
        header: found.header,
        async read(from, length) {
          return {
            events: found.events.slice(
              from,
              length == null ? undefined : from + length,
            ),
          };
        },
        async close() {},
      };
    },
  };
}

let caseId = 0;

function setup(
  failure,
  persistence = { list: async () => [] },
  native,
  inject,
) {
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
  const method = (name) => async (args) => {
    calls.push([name, args]);
    if (failure) throw failure;
    return result;
  };
  apply({
    inject,
    get: (key) =>
      key === "sessionSearch"
        ? typeof native === "function"
          ? native()
          : native
        : undefined,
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
  };
}

function payload(response) {
  return JSON.parse(response.body);
}

test("registers one exclusive tool and existing services only", () => {
  const { tool } = setup();
  assert.deepEqual(inject, [
    "tools",
    "workspaceController",
    "sessionController",
    "sessionPersistence",
    "webServer",
  ]);
  assert.equal(tool.name, "global_pins_manage");
  assert.equal(tool.isConcurrencySafe, undefined);
  assert.equal(tool.parameters.additionalProperties, false);
});

function service(overrides) {
  return {
    capabilities: () => ({
      enabled: true,
      indexedFields: ["prompt", "response", "title", "thinking"],
      maxLimit: 10,
    }),
    ...overrides,
  };
}

test("disabled, broken or removed native search never starts a legacy scan", async (t) => {
  let reads = 0;
  const data = {
    list: async () => {
      reads++;
      return [];
    },
  };
  for (const capabilities of [
    () => ({ enabled: false }),
    () => ({ enabled: true, indexedFields: ["prompt"] }),
    () => {
      throw new Error("provider unavailable");
    },
  ]) {
    const f = setup(null, data, { capabilities });
    t.after(f.cleanup);
    assert.equal((await f.call()).status, 503);
    assert.equal(
      (await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=a` })).status,
      503,
    );
  }
  let current = service();
  const f = setup(null, data, () => current);
  t.after(f.cleanup);
  current = undefined;
  assert.equal((await f.call()).status, 503);
  current = service({
    async *stream() {
      yield { type: "done", complete: true, hasMore: false };
    },
  });
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?q=中文` })).status,
    200,
  );
  await new Promise(setImmediate);
  assert.equal(reads, 0);
});

test("late results from a removed provider cannot publish or start a new supplement", async (t) => {
  let unload,
    lists = 0;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let native = service({
    async *stream(_, { signal }) {
      started.resolve(signal);
      await release.promise;
      yield {
        type: "matches",
        items: [{ sessionId: "stale", match: { field: "prompt", seq: 0 } }],
      };
      yield { type: "done", complete: true, hasMore: false };
    },
  });
  const f = setup(
    null,
    {
      list: async () => {
        lists++;
        return [];
      },
    },
    () => native,
    (_, mount) => {
      mount({
        effect: (callback) => {
          unload = callback();
        },
      });
    },
  );
  t.after(f.cleanup);
  const pending = f.call();
  const signal = await started.promise;
  unload();
  native = service({
    async *stream() {
      yield { type: "done", complete: true, hasMore: false };
    },
  });
  release.resolve();
  const response = await pending;
  await new Promise(setImmediate);
  assert.equal(signal.aborted, true);
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /stale/);
  assert.equal(lists, 0);
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?q=中文` })).status,
    200,
  );
});

test("incomplete native coverage never triggers a compatibility scan", async (t) => {
  let lists = 0;
  const f = setup(
    null,
    {
      list: async () => {
        lists++;
        return [];
      },
    },
    service({
      async *stream({ query }) {
        yield { type: "progress" };
        yield {
          type: "matches",
          items: [
            {
              sessionId: "side",
              origin: "side",
              match: { field: "prompt", seq: 1 },
            },
            { sessionId: "hidden", match: { field: "thinking" } },
            { sessionId: "a", match: { field: "prompt", seq: 2 } },
          ],
        };
        yield {
          type: "done",
          hasMore: false,
          complete: false,
          progress: { state: query },
        };
      },
    }),
  );
  t.after(f.cleanup);
  for (const progress of ["settled", "failed", "indexing"]) {
    const result = payload(
      await f.call({ url: `${SEARCH_ENDPOINT}?q=${progress}` }),
    );
    assert.deepEqual(
      result.items.map((i) => i.sessionId),
      ["a"],
    );
    assert.equal(result.state, progress === "indexing" ? "building" : "ready");
    assert.equal(result.incomplete, progress !== "indexing");
  }
  assert.equal(lists, 0);
});

test("native search filters before limiting, preserves seq zero, never jumps to a title and stops settled polling", async (t) => {
  let calls = 0;
  const f = setup(
    null,
    {},
    service({
      async *stream(request, options) {
        calls++;
        assert.deepEqual(request.includeSessionIds, ["a", "b"]);
        assert.deepEqual(request.fields, ["title", "prompt", "response"]);
        assert.deepEqual(request.origins, [null, "rewind"]);
        assert.equal(request.limit, 10);
        assert.ok(options.preferContentExcerpt);
        yield {
          type: "matches",
          items: [
            {
              sessionId: "a",
              match: { field: "prompt", seq: 0, snippet: "中文" },
            },
            { sessionId: "b", match: { field: "title", seq: 4 } },
            { sessionId: "c", match: { field: "response", seq: 9 } },
          ],
        };
        yield {
          type: "done",
          hasMore: true,
          complete: false,
          progress: { state: "settled" },
        };
      },
    }),
  );
  t.after(f.cleanup);
  const empty = payload(await f.postSearch({ q: "中文", ids: [] }));
  assert.deepEqual(empty.items, []);
  assert.equal(calls, 0);
  const result = payload(await f.postSearch({ q: "中文", ids: ["a", "b"] }));
  assert.equal(result.state, "ready");
  assert.equal(result.incomplete, true);
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.items.map((x) => [x.sessionId, x.match, x.seq]),
    [
      ["a", "body", 0],
      ["b", "title", null],
    ],
  );
});

test("within exposes only unique prompt and response positions and validates input", async (t) => {
  const f = setup(
    null,
    { stat: async (id) => ({ header: { id } }) },
    service({
      async searchSession(request, { signal }) {
        assert.equal(signal.aborted, false);
        assert.deepEqual(request, {
          sessionId: "a",
          query: "中文",
          fields: ["prompt", "response"],
          limit: 10,
        });
        return {
          sessionId: request.sessionId,
          complete: true,
          hasMore: false,
          items: [
            { field: "response", seq: 12 },
            { field: "prompt", seq: 0 },
            { field: "response", seq: 12 },
            { field: "thinking", seq: 5 },
            { field: "prompt", seq: null },
            { field: "title", seq: 1 },
          ],
        };
      },
    }),
  );
  t.after(f.cleanup);
  const url = `${SEARCH_ENDPOINT}?op=within&id=a`;
  assert.equal((await f.call({ url })).status, 400);
  assert.deepEqual(payload(await f.call({ url: url + "&q=中文" })).items, [
    { seq: 0 },
    { seq: 12 },
  ]);
});

test("single-session routes reject invalid, missing and subagent targets before reading", async (t) => {
  let calls = 0;
  const unexpected = () => {
    calls++;
  };
  const f = setup(
    null,
    {
      stat: async (id) =>
        id === "missing"
          ? undefined
          : { header: { id, origin: id === "side" ? "side" : "subagent" } },
      open: unexpected,
    },
    service({ searchSession: unexpected }),
  );
  t.after(f.cleanup);
  for (const op of ["within", "preview", "context"]) {
    for (const [id, status] of [
      ["..%2Fa", 400],
      ["child", 404],
      ["side", 404],
      ["missing", 404],
    ]) {
      const url = `${SEARCH_ENDPOINT}?op=${op}&id=${id}&q=test`;
      assert.equal((await f.call({ url })).status, status);
    }
  }
  assert.equal(calls, 0);
});

test("native preview and context read only the requested non-agent conversation", async (t) => {
  const saved = sessionSnapshots(
    [messageEvent(0, "user", "中文"), messageEvent(1, "assistant", "reply")],
    "a",
  );
  let opens = 0;
  const persistence = persistenceWith([saved]);
  const f = setup(
    null,
    {
      stat: async (id) =>
        id === "a" ? saved : { header: { id, origin: "subagent" } },
      open: (id) => {
        opens++;
        return persistence.open(id);
      },
    },
    service(),
  );
  t.after(f.cleanup);
  assert.equal(
    payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=a` }))
      .assistant,
    "reply",
  );
  assert.equal(
    payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=context&id=a&q=中文` }))
      .seq,
    0,
  );
  assert.equal(
    (await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=child` })).status,
    404,
  );
  assert.equal(opens, 2);
});

test("large and unmeasured logs use only bounded native conversation snippets", async (t) => {
  let opens = 0;
  let calls = 0;
  const snapshots = [undefined, 8 * 1024 * 1024 + 1].map((sizeBytes, i) => ({
    ...sessionSnapshots([], String(i)),
    sizeBytes,
  }));
  const f = setup(
    null,
    {
      stat: async (id) => snapshots[Number(id)],
      list: async () => snapshots,
      open: async () => {
        opens++;
        throw new Error("unexpected full-log read");
      },
    },
    service({
      async *stream() {
        yield { type: "done", complete: true, hasMore: false };
      },
      async searchSession({ sessionId, fields, limit, query }, { signal }) {
        calls++;
        assert.deepEqual(fields, ["prompt", "response"]);
        assert.equal(query, "needle");
        assert.equal(limit, 10);
        assert.ok(!signal.aborted);
        return {
          sessionId,
          complete: false,
          hasMore: true,
          items: [
            { field: "thinking", seq: 3, snippet: "hidden" },
            { field: "response", seq: 4, snippet: "second needle" },
            { field: "prompt", seq: 0, snippet: "first needle" },
            { field: "prompt", seq: 0, snippet: "duplicate" },
            { field: "title", seq: 1, snippet: "hidden" },
          ],
        };
      },
    }),
  );
  t.after(f.cleanup);
  for (const {
    header: { id },
  } of snapshots) {
    const preview = payload(
      await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=${id}` }),
    );
    assert.deepEqual(preview, { ok: true, user: "", assistant: "" });
    const run = async (offset) =>
      payload(
        await f.call({
          url: `${SEARCH_ENDPOINT}?op=context&id=${id}&q=needle&offset=${offset}`,
        }),
      );
    const first = await run(0);
    assert.deepEqual(first.messages, [
      { seq: 0, role: "user", text: "first needle", match: "exact" },
    ]);
    assert.equal(first.total, 2);
    assert.equal(first.truncated, true);
    assert.equal(first.incomplete, true);
    assert.equal((await run(1)).seq, 4);
    assert.deepEqual((await run(2)).messages, []);
  }
  assert.equal(calls, 6);
  await f.call();
  await new Promise(setImmediate);
  assert.equal(payload(await f.call()).incomplete, true);
  assert.equal(opens, 0);
});

test("native results cannot cross session identities or a replaced log", async (t) => {
  let reads = 0,
    closed = 0;
  const f = setup(
    null,
    {
      stat: async (id) => ({
        header: { id, createdAt: 1 },
        sizeBytes: id === "small" ? 1 : undefined,
      }),
      open: async (id) => ({
        header: { id, createdAt: 2 },
        read() {
          reads++;
        },
        close() {
          closed++;
        },
      }),
    },
    service({
      searchSession: async () => ({
        sessionId: "other",
        complete: true,
        items: [{ field: "prompt", seq: 1, snippet: "foreign" }],
      }),
    }),
  );
  t.after(f.cleanup);
  for (const params of [
    "op=preview&id=small",
    "op=context&id=small",
    "op=within&id=a",
    "op=context&id=a",
  ]) {
    const response = await f.call({
      url: `${SEARCH_ENDPOINT}?${params}&q=test`,
    });
    assert.notEqual(response.status, 200);
    assert.doesNotMatch(response.body, /foreign/);
  }
  assert.equal(reads, 0);
  assert.equal(closed, 2);
});

test("native fallback, preview and neighbors exclude approvals and unknown sources", async (t) => {
  const events = [
    messageEvent(0, "user", "real"),
    messageEvent(1, "assistant", "reply"),
    messageEvent(2, "user", "hiddenapproval"),
    messageEvent(3, "user", "hiddenother"),
  ];
  events[2].data.source.kind = "user-approval";
  delete events[3].data.source;
  const saved = sessionSnapshots(events, "a");
  const f = setup(
    null,
    { ...persistenceWith([saved]), stat: async () => saved },
    service({
      async *stream() {
        yield { type: "done", complete: true, hasMore: false };
      },
    }),
  );
  t.after(f.cleanup);
  const context = await f.call({
    url: `${SEARCH_ENDPOINT}?op=context&id=a&q=real`,
  });
  assert.equal(context.status, 200);
  assert.doesNotMatch(context.body, /hidden/);
  assert.equal(
    payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=a` })).user,
    "real",
  );
  const lookup = () => f.call({ url: `${SEARCH_ENDPOINT}?q=hidden` });
  await lookup();
  await new Promise(setImmediate);
  const result = payload(await lookup());
  assert.equal(result.state, "ready");
  assert.deepEqual(result.items, []);
});

test("preview cancellation reaches stat, open and read and closes the handle", async (t) => {
  const response = fakeResponse();
  let disconnect,
    signal,
    closed = false;
  response.once = (_, fn) => {
    disconnect = fn;
  };
  const f = setup(
    null,
    {
      stat: async (id, options) => {
        signal = options.signal;
        return { header: { id }, sizeBytes: 128 };
      },
      open: async (id, mode, options) => {
        assert.equal(options.signal, signal);
        return {
          header: { id },
          read: async (from, length, options) => {
            assert.equal(options.signal, signal);
            response.destroyed = true;
            disconnect();
            signal.throwIfAborted();
          },
          close: async () => {
            closed = true;
          },
        };
      },
    },
    service(),
  );
  t.after(f.cleanup);
  await f.routes
    .get(SEARCH_ENDPOINT)
    .handler(
      fakeRequest({ url: `${SEARCH_ENDPOINT}?op=preview&id=a` }),
      response,
    );
  assert.ok(signal.aborted && closed);
  assert.equal(response.writableEnded, false);
});

test("native first page is streamed; aborting the HTTP response cancels the provider", async (t) => {
  const response = fakeResponse();
  const chunks = [];
  let closed, cancelled;
  response.once = (event, fn) => {
    if (event === "close") closed = fn;
  };
  response.write = (chunk) => {
    response.headersSent = true;
    chunks.push(JSON.parse(chunk));
  };
  const f = setup(
    null,
    {},
    service({
      async *stream(request, { signal }) {
        yield {
          type: "matches",
          items: [{ sessionId: "a", match: { field: "response", seq: 2 } }],
        };
        closed();
        cancelled = signal.aborted;
        signal.throwIfAborted();
      },
    }),
  );
  t.after(f.cleanup);
  await f.routes
    .get(SEARCH_ENDPOINT)
    .handler(
      fakeRequest({ headers: { accept: "application/x-ndjson" } }),
      response,
    );
  assert.equal(chunks[0].items[0].seq, 2);
  assert.equal(cancelled, true);
  assert.equal(payload(response.state).ok, false);
});

test("a scoped supplement opens only eligible logs and expands when more ids are requested", async (t) => {
  const opened = [];
  const sessions = ["a", "b", "c"].map((id) =>
    sessionSnapshots([messageEvent(0, "user", "数据库")], id),
  );
  const data = persistenceWith(sessions);
  const f = setup(
    null,
    {
      ...data,
      open(id) {
        opened.push(id);
        return data.open(id);
      },
    },
    service({
      async *stream() {
        yield { type: "done", complete: true, hasMore: false };
      },
    }),
  );
  t.after(f.cleanup);
  const run = async (ids) => {
    const call = () =>
      ids
        ? f.postSearch({ q: "sjk", ids })
        : f.call({ url: `${SEARCH_ENDPOINT}?q=sjk` });
    let result = payload(await call());
    for (let i = 0; i < 50 && result.state === "building"; i++) {
      await new Promise(setImmediate);
      result = payload(await call());
    }
    assert.equal(result.state, "ready");
    return result.items.map((item) => item.sessionId).sort();
  };
  assert.deepEqual(await run([]), []);
  assert.deepEqual(opened, []);
  assert.deepEqual(await run(["a"]), ["a"]);
  assert.deepEqual(opened, ["a"]);
  assert.deepEqual(await run(["b"]), ["b"]);
  assert.deepEqual(await run(["a", "b"]), ["a", "b"]);
  assert.deepEqual(opened, ["a", "b"]);
  assert.deepEqual(await run(), ["a", "b", "c"]);
  assert.deepEqual(opened, ["a", "b", "c"]);
});

test("preview limits extraction to the latest 512 events even without an event count", async (t) => {
  const events = [
    messageEvent(0, "user", "earlier"),
    ...Array.from({ length: 511 }, () => ({ type: "ignored" })),
    messageEvent(512, "assistant", "recent"),
  ];
  const saved = sessionSnapshots(events, "a");
  const data = persistenceWith([saved]);
  const offsets = [];
  const f = setup(
    null,
    {
      stat: async () => saved,
      open(id) {
        const handle = data.open(id);
        return {
          ...handle,
          read(from, ...rest) {
            offsets.push(from);
            return handle.read(from, ...rest);
          },
        };
      },
    },
    service(),
  );
  t.after(f.cleanup);
  for (const eventCount of [events.length, undefined]) {
    saved.eventCount = eventCount;
    assert.deepEqual(
      payload(await f.call({ url: `${SEARCH_ENDPOINT}?op=preview&id=a` })),
      { ok: true, user: "", assistant: "recent" },
    );
  }
  assert.deepEqual(offsets, [1, 0]);
});

test("compatibility pass is lazy and shared; supplements native matches with initials and cross-message terms", async (t) => {
  const data = persistenceWith([
    sessionSnapshots([messageEvent(0, "user", "数据库")], "side", {
      origin: "side",
    }),
    sessionSnapshots(
      [messageEvent(0, "user", "数据库"), messageEvent(1, "assistant", "系统")],
      "a",
    ),
  ]);
  let passes = 0;
  const f = setup(
    null,
    {
      ...data,
      list: async () => {
        passes++;
        return data.list();
      },
    },
    service({
      async *stream(request) {
        if (request.query === "sjk")
          yield {
            type: "matches",
            items: [{ sessionId: "b", match: { field: "response", seq: 2 } }],
          };
        yield { type: "done", hasMore: false, complete: true };
      },
    }),
  );
  t.after(f.cleanup);
  const run = async (q) =>
    payload(
      await f.call({ url: `${SEARCH_ENDPOINT}?q=${encodeURIComponent(q)}` }),
    );
  assert.equal((await run("中文")).state, "ready");
  assert.equal(passes, 0);
  let result = await run("sjk");
  assert.equal(result.state, "building");
  assert.equal(result.items[0].sessionId, "b");
  for (let i = 0; i < 100 && result.state === "building"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    result = await run("sjk");
  }
  assert.deepEqual(
    result.items.map((item) => item.sessionId),
    ["b", "a"],
  );
  assert.equal((await run("数据库 系统")).items[0].sessionId, "a");
  assert.equal(passes, 1);
  await assert.rejects(stat(searchCacheDir()), { code: "ENOENT" });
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
