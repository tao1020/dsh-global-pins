import test from "node:test";
import assert from "node:assert/strict";
import { apply, inject, SEARCH_ENDPOINT } from "../index.js";

function fakeRequest(options = {}) {
  return {
    method: options.method ?? "GET",
    url: options.url ?? `${SEARCH_ENDPOINT}?q=test`,
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    headers: { host: "127.0.0.1:49463", ...options.headers },
  };
}

function fakeResponse() {
  const state = { status: 0, headers: {}, body: "" };
  return {
    state,
    writeHead(status, headers) {
      state.status = status;
      state.headers = headers ?? {};
    },
    end(chunk) {
      state.body = typeof chunk === "string" ? chunk : "";
    },
  };
}

function setup(failure, persistence = { list: async () => [] }) {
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
  const call = async (options) => {
    const route = routes.get(SEARCH_ENDPOINT);
    assert.ok(route, "search route is registered");
    const response = fakeResponse();
    await route.handler(fakeRequest(options), response);
    return response.state;
  };
  return {
    tool,
    calls,
    result,
    execute,
    routes,
    call,
    cleanup: () => {
      for (const dispose of disposers.splice(0)) dispose();
    },
    isDisposed: () => disposed,
  };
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
  const payload = JSON.parse(ok.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.state, "idle");
  assert.deepEqual(payload.items, []);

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
    (await f.call({ headers: { origin: "http://127.0.0.1:49463" } })).status,
    200,
  );
  assert.equal((await f.call({ method: "POST" })).status, 405);
  assert.equal((await f.call({ method: "HEAD" })).status, 200);
});

test("search route is disposed with the plugin", () => {
  const f = setup();
  assert.equal(f.routes.has(SEARCH_ENDPOINT), true);
  f.cleanup();
  assert.equal(f.routes.has(SEARCH_ENDPOINT), false);
});
