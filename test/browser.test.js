import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { SessionSearchIndex } from "../search.js";

const addWorkspaceButton = (f) =>
  f.find((n) => n.props.className === "gp-action");
const hasWorkspaceForm = (f) =>
  f.nodes().some((n) => n.type === "form" && n.props.className === "gp-menu");

test("Add workspace uses the desktop chooser once and opens the picked folder", async () => {
  const calls = [];
  const f = setup({
    desktopPicker: {
      pick: async () => {
        calls.push("desktop");
        return "/tmp/我的 项目";
      },
    },
    hostPicker: async () => calls.push("host"),
    workspaceCreated: (path) => calls.push(path),
    workspaceOpened: (id) => calls.push(id),
  });
  try {
    const click = addWorkspaceButton(f).props.onClick;
    await Promise.all([click(), click()]);
    f.render();
    assert.deepEqual(calls, ["desktop", "/tmp/我的 项目", "picked"]);
    assert.equal(hasWorkspaceForm(f), false);
  } finally {
    f.dispose();
  }
});

test("installation directory requires one explicit confirmation for the same path", async () => {
  const path = "C:\\DSH\\my project";
  for (const answer of [false, true, "reject-again", "other-error"]) {
    const requests = [], prompts = [], opened = [];
    const f = setup({
      hostPicker: async () => path,
      workspaceCreated: (_, request) => {
        requests.push({ ...request });
        if (!request.acceptInstallationDirectory || answer === "reject-again") {
          const code = answer === "other-error" ? "workspace/denied" : "workspace/installation-directory";
          throw Object.assign(new Error("not added"), {
            name: "WorkspaceCreateError", rpcError: { code, details: { path } },
          });
        }
      },
      confirm: (message) => { prompts.push(message); return answer !== false; },
      workspaceOpened: (id) => opened.push(id),
    });
    try {
      await addWorkspaceButton(f).props.onClick();
      f.render();
      const retried = answer === true || answer === "reject-again";
      assert.deepEqual(requests, retried ? [{ path }, { path, acceptInstallationDirectory: true }] : [{ path }]);
      assert.equal(prompts.length, answer === "other-error" ? 0 : 1);
      if (prompts.length) assert.ok(prompts[0].includes(path));
      assert.deepEqual(opened, answer === true ? ["picked"] : []);
      assert.equal(f.nodes().some((n) => n.props.role === "alert"), typeof answer === "string");
    } finally {
      f.dispose();
    }
  }
});

test("Add workspace respects a canceled Host picker and allows retry", async () => {
  const created = [];
  let picks = 0;
  const f = setup({
    hostPicker: async () => (++picks === 1 ? null : "/tmp/project"),
    workspaceCreated: (path) => created.push(path),
  });
  try {
    await addWorkspaceButton(f).props.onClick();
    f.render();
    assert.equal(hasWorkspaceForm(f), false);
    assert.deepEqual(created, []);
    await addWorkspaceButton(f).props.onClick();
    assert.deepEqual(created, ["/tmp/project"]);
  } finally {
    f.dispose();
  }
});

test("Add workspace falls back to manual input only when unavailable or failed", async () => {
  for (const allowPicker of [false, true]) {
    let picks = 0;
    const f = setup({
      allowPicker,
      desktopPicker: {
        pick: async () => {
          picks++;
          throw new Error("chooser unavailable");
        },
      },
    });
    try {
      await addWorkspaceButton(f).props.onClick();
      f.render();
      assert.equal(picks, Number(allowPicker));
      assert.equal(hasWorkspaceForm(f), true);
      assert.equal(
        f.nodes().some((n) => n.props.role === "alert"),
        allowPicker,
      );
    } finally {
      f.dispose();
    }
  }
});

test("local index integration: title and body filters overlap without duplicates", async () => {
  const docs = [
    ["exact", "索引 重建", "无关正文"],
    ["both", "讨论索引 重建", "再次索引 重建"],
    ["phrase", "旧笔记", "需要索引 重建"],
    ["apart", "新笔记", "索引" + "其他内容".repeat(80) + "重建"],
  ];
  const index = new SessionSearchIndex({
    list: async () =>
      docs.map(([id]) => ({ header: { id }, revision: "1", eventCount: 2 })),
    open: async (id) => ({
      read: async () => {
        const i = docs.findIndex(([key]) => key === id);
        const [, title, text] = docs[i];
        return {
          events: [
            { type: "session/title", data: { title } },
            {
              type: "user/message",
              time: i + 1,
              data: { role: "user", content: [{ type: "text", text }] },
            },
          ],
        };
      },
    }),
  });
  await index.refresh();
  const f = setup({
    ids: docs.map(([id]) => id),
    pinned: [],
    search: async (q) => index.search(q),
  });
  try {
    for (const [id, title] of docs) f.list.byId[id].title = title;
    openFind(f);
    findInput(f).props.onChange({ target: { value: "索引 重建" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const ids = () => findRows(f).map((row) => row.props.key);
    assert.deepEqual(ids(), ["exact", "both", "phrase", "apart"]);
    const select = (name) => {
      f.find(
        (n) => n.props.className === "gp-find-tab" && n.children[0] === name,
      ).props.onClick();
      f.render();
    };
    select("tabSessions");
    assert.deepEqual(ids(), ["exact", "both"]);
    select("tabContent");
    assert.deepEqual(ids().sort(), ["apart", "both", "phrase"]);
    const selected = ids()[0];
    findDialog(f).props.onKeyDown({ key: "Enter", preventDefault() {} });
    assert.deepEqual(f.openCalls, [selected]);
  } finally {
    f.dispose();
  }
});

// Hook/event unit harness only: no DOM, layout, browser or visual assertions.
const KEY = "local.global-pins.v1";
function setup({
  ids = ["a", "b", "new"],
  settingsEndpoint,
  pinned = ["a", "b"],
  order = ids,
  locale,
  desktopPicker,
  hostPicker,
  allowPicker = true,
  confirm,
  workspaceCreated = () => {},
  workspaceOpened = () => {},
  startSession = () => {},
  editProject,
  rename = async () => ({ ok: true }),
  search = async () => ({ state: "ready", items: [], truncated: false }),
  archive = null,
  restore = async () => {},
  archived = [],
  allowSession = () => true,
  readingReady = true,
  mark = async () => {},
  fork = async () => "fork",
  copyText = async () => {},
  chatSnapshot = () => null,
  loadThrough = async () => {},
  sessionsBinding = () => undefined,
  document = undefined,
  IntersectionObserver,
} = {}) {
  let component,
    plugin,
    cursor = 0,
    dirty = false,
    tree;
  const hooks = [],
    effects = [],
    listeners = new Map(),
    storage = new Map(),
    dispatched = [];
  storage.set(
    KEY,
    JSON.stringify({ mode: "manual", orders: { pins: pinned, w: order } }),
  );
  const React = {
    Fragment: "fragment",
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) };
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks))
        hooks[i] = typeof initial === "function" ? initial() : initial;
      return [
        hooks[i],
        (value) => {
          const next = typeof value === "function" ? value(hooks[i]) : value;
          if (!Object.is(next, hooks[i])) {
            hooks[i] = next;
            dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const i = cursor++;
      return (hooks[i] ||= { current: initial });
    },
    useEffect(fn, deps) {
      const i = cursor++,
        old = hooks[i];
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) {
        effects.push(() => {
          old?.cleanup?.();
          hooks[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const searchCalls = [];
  const copied = [],
    markCalls = [],
    forkCalls = [];
  let readingReadyValue = readingReady;
  let allow = allowSession;
  const fetchStub = async (url, options = {}) => {
    const target = new URL(String(url), "http://127.0.0.1");
    if (target.searchParams.get("op") === "settings") {
      const payload = settingsEndpoint
        ? await settingsEndpoint(options)
        : { ok: true, revision: "demo", settings: null };
      return {
        ok: payload.ok,
        status: payload.status ?? 200,
        json: async () => payload,
      };
    }
    const query = target.searchParams.get("q") ?? "";
    searchCalls.push({ query, signal: options?.signal });
    const answer = (await search(query, options?.signal)) || {};
    if (answer.ok === false) {
      const message =
        typeof answer.error === "string"
          ? answer.error
          : answer.error?.message || "search failed";
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: false, error: message }),
      };
    }
    const value = answer.value ?? answer;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: value.state ?? "ready",
        items: value.items ?? [],
        indexed: value.indexed ?? 0,
        total: value.total ?? 0,
        chars: value.chars ?? 0,
        hits: value.hits ?? 0,
        truncated: Boolean(value.truncated ?? value.hasMore),
      }),
    };
  };
  const sandbox = {
    window: {
      confirm,
      __DSH_DIRECTORY_PICKER__: desktopPicker,
      __ModuleLoader__: {
        load(entry) {
          plugin = entry.factory(() => React);
        },
      },
      addEventListener: (event, fn) => listeners.set(event, fn),
      removeEventListener: (event) => listeners.delete(event),
      dispatchEvent: (event) => {
        dispatched.push(event.type);
        listeners.get(event.type)?.();
        return true;
      },
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    navigator: {
      clipboard: {
        writeText: async (value) => {
          await copyText(value);
          copied.push(value);
        },
      },
    },
    fetch: fetchStub,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    IntersectionObserver,
    ...(document === undefined ? {} : { document }),
  };
  // The client runs as a sandboxed script with the same globals a browser tab
  // gives it: fetch talks to the Host search route, window.localStorage keeps
  // the archived switch.
  vm.runInNewContext(
    fs.readFileSync(new URL("../client.js", import.meta.url), "utf8"),
    sandbox,
  );
  let messages, injected, header, replyEnd;
  const renameCalls = [],
    openCalls = [];
  const services = {
    uiWorkspace: {
      editProject,
      pickDirectory: hostPicker,
      openWorkspace: workspaceOpened,
      openSession: (id) => openCalls.push(id),
      startSession,
      forkSession: async (id, _onCreated, options) => {
        forkCalls.push([id, options]);
        return fork(id, options);
      },
    },
    sessions: { binding: (id) => sessionsBinding(id) },
    uiConversation: {
      binding: () => ({
        target: (name) =>
          name === "chat"
            ? { getSnapshot: () => chatSnapshot() }
            : { getSnapshot: () => null },
      }),
    },
    workspaces: {
      insideInstallationDirectory: async () => false,
      create: async (request) => {
        workspaceCreated(request.path, request);
        return { workspaceId: "picked" };
      },
    },
    remote: new Proxy(
      {},
      {
        get(_target, key) {
          assert.ok(
            plugin.inject.includes(`remote.${key}`),
            `cannot get property "remote.${key}" without inject`,
          );
          return {
            rename: (input) => {
              renameCalls.push(input);
              return rename(input);
            },
          };
        },
      },
    ),
    remoteAccess: {
      source: (_kind, id, action) => ({
        getSnapshot: () => allow(id, action),
      }),
    },
    uiSession: {
      sessionStatus: {
        readingReady: { getSnapshot: () => readingReadyValue },
        mark: async (id, unread) => {
          markCalls.push([id, unread]);
          await mark(id, unread);
        },
      },
    },
  };
  plugin.apply(
    new Proxy(
      {
        ...services,
        effect: (fn) => fn(),
        locale: {
          register: (_namespace, values) => {
            messages = values;
            return () => {};
          },
        },
        slots: {
          inject: (_name, fn) => fn(),
          register: (options, fn) => {
            if (options.name === "sidebar.workspaces") {
              assert.ok(
                options.priority < 0,
                "lowest priority must shadow built-in 0",
              );
              component = fn;
              injected = options.inject();
            } else if (options.name === "conversation.chat.turnTail") {
              replyEnd = fn;
            } else {
              assert.equal(
                options.name,
                "conversation.session.header.utilities",
              );
              header = fn;
            }
            return () => {};
          },
        },
      },
      {
        get(target, key) {
          if (key !== "effect")
            assert.ok(
              plugin.inject.includes(key),
              `cannot get property "${key}" without inject`,
            );
          return target[key];
        },
      },
    ),
  );
  let resolvePin;
  const unpinCalls = [];
  const pinCalls = [];
  const archiveCalls = [];
  const restoreCalls = [];
  const loadThroughCalls = [];
  const snapshotCalls = [];
  const ws = {
    phase: "ready",
    state: "idle",
    pinnedSessionIds: [...pinned],
    archivedSessionIds: [...archived],
    items: [{ workspaceId: "w", title: "Workspace", sessionIds: ids }],
  };
  const list = {
    phase: "ready",
    ids,
    byId: Object.fromEntries(
      ids.map((id, i) => [
        id,
        { id, title: id, updatedAt: 100 - i, retainedBy: {} },
      ]),
    ),
  };
  let statuses = new Map();
  const props = {
    wide: true,
    useRemoteAccess: (action) =>
      allowPicker && action === "directoryPicker/pick",
    t: (key) => (locale ? messages[locale][key] : key),
    useSessions: (select) => select(list),
    useWorkspaces: (select) => select(ws),
    useSessionStatus: (select) => select(statuses),
    useReadingReady: (select) =>
      select(injected.hooks.readingReady.getSnapshot()),
    api: {
      ...injected.api,
      loadThrough: async (id, seq) => {
        loadThroughCalls.push([id, seq]);
        await loadThrough(id, seq);
      },
      chatSnapshot: (id) => {
        snapshotCalls.push(id);
        return chatSnapshot(id);
      },
      unpin: async (id) => {
        unpinCalls.push(id);
      },
      pin: (id) => {
        pinCalls.push(id);
        return new Promise((resolve) => {
          resolvePin = resolve;
        });
      },
      archive: async (...args) => {
        archiveCalls.push(args);
        if (archive) return archive(...args);
        return injected.api.archive(...args);
      },
      restore: async (id) => {
        restoreCalls.push(id);
        await restore(id);
        ws.archivedSessionIds = ws.archivedSessionIds.filter((x) => x !== id);
        render();
      },
    },
  };
  function render(onFirstFrame) {
    let count = 0;
    do {
      assert.ok(count++ < 20, "hook effects must settle");
      dirty = false;
      cursor = 0;
      tree = component(props);
      if (count === 1 && typeof onFirstFrame === "function") onFirstFrame();
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  function nodes(node = tree) {
    if (!node || typeof node !== "object") return [];
    return [
      node,
      ...node.children.flatMap((child) => (child == null ? [] : nodes(child))),
    ];
  }
  const find = (pred) => {
    const node = nodes().find(pred);
    assert.ok(node, "expected event target");
    return node;
  };
  const row = (id) =>
    find(
      (n) =>
        n.props.className === "gp-row" &&
        n.props["data-session"] === id &&
        n.children.some((c) => c?.props?.className === "gp-title"),
    );
  function dragBefore(id, target) {
    row(id).props.onDragStart({ dataTransfer: { setData() {} } });
    row(target).props.onDrop(dragEvent());
    render();
  }
  async function finishPin() {
    resolvePin();
    await new Promise((resolve) => setImmediate(resolve));
    render();
  }
  render();
  return {
    render,
    nodes,
    row,
    find,
    windowEvent(type) {
      sandbox.window.dispatchEvent(new sandbox.Event(type));
    },
    renderReply(
      sessionId,
      { turn = 2, latest = 2, openState = "open", running = false } = {},
    ) {
      const start = cursor;
      const node = replyEnd({
        sessionId,
        turn: { turn },
        seq: turn * 10,
        useChat: (select) => select({ timeline: { turnOrder: [1, latest] } }),
        useSession: (select) => select({ openState, running }),
      });
      if (node) node.props.ref.current = {};
      while (effects.length) effects.shift()();
      cursor = start;
      return node;
    },
    tab(id) {
      find((n) => n.props["data-tab"] === id).props.onClick();
      render();
    },
    ws,
    list,
    unpinCalls,
    pinCalls,
    archiveCalls,
    restoreCalls,
    loadThroughCalls,
    snapshotCalls,
    renameCalls,
    openCalls,
    searchCalls,
    copied,
    markCalls,
    forkCalls,
    api: injected.api,
    test: plugin.test,
    dragBefore,
    finishPin,
    saved: () => JSON.parse(storage.get(KEY)),
    publishStatuses(entries) {
      statuses = new Map(entries);
      render();
    },
    setReadingReady(value) {
      readingReadyValue = value;
      render();
    },
    setSessionAccess(fn) {
      allow = fn;
      render();
    },
    external(value) {
      storage.set(KEY, JSON.stringify(value));
      listeners.get("storage")({ key: KEY, newValue: JSON.stringify(value) });
      render();
    },
    key(init) {
      listeners.get("keydown")({
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault() {},
        stopPropagation() {},
        ...init,
      });
      render();
    },
    openFromWindow() {
      sandbox.window.dispatchEvent(
        new sandbox.Event("global-pins:search-open"),
      );
      render();
    },
    dispatched: () => [...dispatched],
    dispose() {
      for (const hook of hooks) hook?.cleanup?.();
    },
  };
}

test("completion unread dot follows status updates in pinned and ordinary rows", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  const dot = (id) =>
    f.nodes(f.row(id)).find((n) => n.props["aria-label"] === "completed");
  try {
    for (const completionUnread of [true, false, true]) {
      f.publishStatuses(
        ["a", "b"].map((id) => [id, { running: false, completionUnread }]),
      );
      for (const id of ["a", "b"])
        assert.equal(
          Boolean(dot(id)),
          completionUnread,
          `${id}: completion ${completionUnread}`,
        );
    }
    f.publishStatuses(["a", "b"].map((id) => [id, { running: false }]));
    assert.equal(Boolean(dot("a")), false);
    assert.equal(Boolean(dot("b")), false);
    f.publishStatuses([]);
    assert.equal(Boolean(dot("a")), false);
    assert.equal(Boolean(dot("b")), false);
  } finally {
    f.dispose();
  }
});

test("opening with a default disk document migrates the existing manual layout", async () => {
  const writes = [];
  const f = setup({
    settingsEndpoint: async (options) => {
      if (options.body) writes.push(JSON.parse(options.body));
      return {
        ok: true,
        settings: { mode: "recent", orders: {}, tab: "pins" },
        revision: "v1",
      };
    },
  });
  try {
    await settle(f);
    assert.equal(f.saved().mode, "manual");
    assert.deepEqual(writes[0].settings.orders.pins, ["a", "b"]);
    assert.equal(writes.length, 1);
  } finally {
    f.dispose();
  }
});
test("a fold during hydration keeps remote project preferences and unrelated folds", async () => {
  const writes = [];
  const f = setup({
    settingsEndpoint: async (options) => {
      if (options.body) writes.push(JSON.parse(options.body));
      return {
        ok: true,
        revision: "v1",
        settings: {
          mode: "recent",
          orders: {},
          projects: { w: "Work" },
          fold: { elsewhere: true },
        },
      };
    },
  });
  try {
    f.find((n) => n.props.className === "gp-workspace-toggle").props.onClick();
    await settle(f);
    assert.deepEqual(f.saved().fold, { w: true, elsewhere: true });
    assert.deepEqual(writes[0].settings.projects, { w: "Work" });
    assert.equal(writes[0].revision, "v1");
  } finally {
    f.dispose();
  }
});
test("a 409 never overwrites another window, even when retry is clicked", async () => {
  const writes = [];
  const f = setup({
    settingsEndpoint: async (options) => {
      if (!options.body)
        return {
          ok: true,
          revision: "r1",
          settings: { mode: "hybrid", orders: {} },
        };
      writes.push(JSON.parse(options.body));
      return { ok: false, status: 409, error: "conflict", revision: "r2" };
    },
  });
  try {
    await settle(f);
    f.tab("recent");
    await settle(f);
    assert.equal(writes.length, 1);
    f.find((n) => n.children.includes("retrySave")).props.onClick();
    await settle(f);
    assert.deepEqual(
      writes.map((w) => w.revision),
      ["r1", "r1"],
    );
    assert.equal(f.saved().tab, "recent");
  } finally {
    f.dispose();
  }
});
test("a failed settings write does not disable future saves", async () => {
  const writes = [];
  const f = setup({
    settingsEndpoint: async (options) => {
      if (!options.body)
        return {
          ok: true,
          revision: "r1",
          settings: { mode: "hybrid", orders: {} },
        };
      writes.push(JSON.parse(options.body));
      return writes.length === 1
        ? { ok: false, status: 500, error: "offline" }
        : { ok: true, revision: "r2" };
    },
  });
  try {
    await settle(f);
    f.tab("recent");
    await settle(f);
    f.tab("pins");
    await settle(f);
    assert.deepEqual(
      writes.map((w) => w.settings.tab),
      ["recent", "pins"],
    );
    assert.ok(!f.nodes().some((n) => n.children.includes("retrySave")));
  } finally {
    f.dispose();
  }
});
test("live interactions replace the spinner and failed completion never looks successful", () => {
  const f = setup({ locale: "zh" });
  try {
    for (const [kind, label] of [
      ["approval", "等待审批"],
      ["question", "等待回答"],
      ["plan-review", "等待确认计划"],
    ]) {
      f.publishStatuses([
        [
          "a",
          {
            pendingInteraction: { kind },
            running: true,
            completionUnread: true,
          },
        ],
      ]);
      const labels = f.nodes(f.row("a")).map((n) => n.props["aria-label"]);
      assert.ok(labels.includes(label));
      assert.ok(!labels.includes("运行中"));
    }
    f.publishStatuses([
      ["a", { running: false, completionUnread: true, completionFailed: true }],
    ]);
    assert.ok(f.nodes(f.row("a")).some((n) => n.props.title === "执行失败"));
    assert.ok(
      !f.nodes(f.row("a")).some((n) => n.props.className === "gp-completed"),
    );
  } finally {
    f.dispose();
  }
});
test("running status takes priority over unread and falls back to the summary", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  const dot = (id) =>
    f.nodes(f.row(id)).some((n) => n.props["aria-label"] === "completed");
  const running = (id) =>
    f.nodes(f.row(id)).some((n) => n.props["aria-label"] === "running");
  try {
    f.list.byId.a.running = true;
    f.list.byId.b.running = false;
    f.publishStatuses([
      ["a", { running: false, completionUnread: true }],
      ["b", { running: true, completionUnread: true }],
    ]);
    assert.equal(running("a"), false, "explicit false overrides stale summary");
    assert.equal(dot("a"), true);
    assert.equal(running("b"), true);
    assert.equal(dot("b"), false, "running suppresses unread completion");
    f.publishStatuses([["a", { completionUnread: true }]]);
    assert.equal(running("a"), true, "missing running field uses summary");
    assert.equal(dot("a"), false);
    assert.equal(running("b"), false);
    f.publishStatuses([]);
    assert.equal(running("a"), true, "missing status uses summary");
    assert.equal(dot("a"), false);
    assert.equal(f.list.byId.a.running, true, "status never mutates summary");
    assert.equal(f.list.byId.b.running, false);
  } finally {
    f.dispose();
  }
});

test("archived and active blank rows suppress completion unread dots", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    f.ws.archivedSessionIds = ["a"];
    f.list.byId.b.blank = true;
    f.list.byId.b.retainedBy.mainView = 1;
    f.find(
      (n) => n.type === "input" && n.props.type === "checkbox",
    ).props.onChange({ target: { checked: true } });
    f.publishStatuses(
      ["a", "b"].map((id) => [id, { running: false, completionUnread: true }]),
    );
    for (const id of ["a", "b"]) {
      assert.equal(
        f.nodes(f.row(id)).some((n) => n.props["aria-label"] === "completed"),
        false,
      );
    }
  } finally {
    f.dispose();
  }
});

test("completion dot has a localized accessible label and title", () => {
  for (const [locale, label] of [
    ["en", "Completed (unread)"],
    ["zh", "已完成（未读）"],
  ]) {
    const f = setup({ locale });
    try {
      f.publishStatuses([["a", { running: false, completionUnread: true }]]);
      const dot = f.nodes(f.row("a")).find((n) => n.props.role === "img");
      assert.equal(dot.props["aria-label"], label);
      assert.equal(dot.props.title, label);
      assert.ok(
        f.row("a").children.indexOf(dot) > 0,
        "dot follows title on the right",
      );
    } finally {
      f.dispose();
    }
  }
});

test("pin buttons retain the original pin artwork and state", () => {
  const f = setup();
  try {
    for (const [id, label, fill] of [
      ["a", "unpin", "currentColor"],
      ["new", "pin", "none"],
    ]) {
      const actions = f
        .row(id)
        .children.find((n) => n?.props?.className === "gp-actions")
        .children.find((n) => n?.props?.className === "gp-row-actions");
      const button = actions.children.find(
        (n) => n.props["aria-label"] === label,
      );
      const icon = button.children[0];
      assert.equal(icon.type, "svg");
      assert.equal(icon.props.viewBox, "0 0 16 16");
      assert.equal(icon.children[0].props.fill, fill);
      assert.ok(icon.children[0].props.d.startsWith("M9.96976 1.70572"));
    }
  } finally {
    f.dispose();
  }
});

test("ellipsis sorting options preserve mode switching and dismiss", () => {
  const f = setup();
  try {
    let selectedFocus = 0;
    const popup = {
      open: true,
      querySelector: () => ({ focus: () => selectedFocus++ }),
    };
    const choose = (mode) => {
      f.find(
        (n) => n.type === "button" && n.props.key === mode && !n.props.role,
      ).props.onClick({
        currentTarget: { closest: () => popup },
      });
      f.render();
    };
    const trigger = f.find((n) => n.type === "summary");
    assert.equal(trigger.props["aria-label"], "sort");
    assert.equal(f.nodes(trigger).filter((n) => n.type === "circle").length, 3);
    assert.equal(
      f.find(
        (n) => n.type === "button" && n.props.key === "manual" && !n.props.role,
      ).props["aria-pressed"],
      true,
    );
    const before = f.saved();
    choose("manual");
    assert.deepEqual(f.saved(), before);
    assert.equal(popup.open, false);
    assert.equal(selectedFocus, 1);
    choose("recent");
    assert.deepEqual(f.saved(), {
      mode: "recent",
      tab: "pins",
      orders: before.orders,
    });
    assert.equal(
      f.find(
        (n) => n.type === "button" && n.props.key === "recent" && !n.props.role,
      ).props["aria-pressed"],
      true,
    );
    choose("manual");
    assert.equal(f.saved().mode, "manual");
    assert.deepEqual(f.saved().orders.w, ["a", "b", "new"]);
    const checkedOptions = () =>
      f
        .nodes(f.find((n) => n.props.className === "gp-sort-options"))
        .filter((n) => n.type === "button" && text(n).endsWith("✓"))
        .map((n) => n.props.key);
    assert.deepEqual(checkedOptions(), ["manual", "flat"]);
    popup.open = true;
    choose("project");
    assert.equal(f.saved().view, "project");
    assert.deepEqual(checkedOptions(), ["manual", "project"]);
    assert.equal(popup.open, false);
    assert.equal(selectedFocus, 4);
    let focused = false;
    f.find((n) => n.type === "details").props.onKeyDown({
      key: "Escape",
      preventDefault() {},
      currentTarget: {
        open: true,
        querySelector: () => ({
          focus() {
            focused = true;
          },
        }),
      },
    });
    assert.equal(focused, true);
  } finally {
    f.dispose();
  }
});

test("pending pin never overwrites externally changed preferences", async () => {
  const f = setup();
  try {
    f.dragBefore("new", "b");
    const external = { mode: "recent", orders: {} };
    f.external(external);
    f.ws.pinnedSessionIds = ["new", "a", "b"];
    f.render();
    await f.finishPin();
    assert.deepEqual(f.saved(), external);
    assert.deepEqual(f.pinCalls, ["new"]);
    assert.ok(
      f
        .nodes()
        .some(
          (n) =>
            n.props.role === "alert" && n.children.includes("orderChanged"),
        ),
      JSON.stringify(f.nodes().filter((n) => n.props.role === "alert")),
    );
  } finally {
    f.dispose();
  }
});

test("pin snapshot arriving before reply preserves requested drag position", async () => {
  const f = setup();
  try {
    f.dragBefore("new", "b");
    f.ws.pinnedSessionIds = ["new", "a", "b"];
    f.render();
    await f.finishPin();
    assert.deepEqual(f.saved().orders.pins, ["a", "new", "b"]);
    assert.equal(f.saved().mode, "manual");
    assert.deepEqual(f.pinCalls, ["new"]);
    assert.equal(
      f.nodes().some((n) => n.props.role === "alert"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("moving up one slot includes pinned neighbors in their home workspace", async () => {
  const f = setup({ ids: ["a", "pin", "b"], pinned: ["pin"] });
  try {
    openRowMenu(f, "b");
    f.find(
      (n) => n.type === "button" && n.children.includes("up"),
    ).props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    f.render();
    assert.deepEqual(f.saved().orders.w, ["a", "b", "pin"]);
    assert.deepEqual(f.saved().orders.pins, ["pin"]);
  } finally {
    f.dispose();
  }
});

function dragEvent(lower = false) {
  return {
    clientY: lower ? 19 : 1,
    currentTarget: {
      getBoundingClientRect: () => ({ top: 0, height: 20 }),
      contains: () => false,
    },
    dataTransfer: {},
    preventDefault() {},
    stopPropagation() {},
  };
}
function start(f, id) {
  f.row(id).props.onDragStart({ dataTransfer: { setData() {} } });
}
function hoverRow(f, id, lower = false) {
  f.row(id).props.onDragOver(dragEvent(lower));
  f.render();
}
const marker = (f) => f.nodes().filter((n) => n.props["data-drop"]);
const settle = async (f) => {
  await new Promise((resolve) => setImmediate(resolve));
  f.render();
};

test("row halves insert next to exact visible target including pinned members", async () => {
  const f = setup({ ids: ["a", "hidden", "b", "c"], pinned: ["hidden"] });
  try {
    start(f, "c");
    hoverRow(f, "a", true);
    assert.equal(f.row("a").props["data-drop"], "after");
    f.row("a").props.onDrop(dragEvent(true));
    await settle(f);
    assert.deepEqual(f.saved().orders.w, ["a", "c", "hidden", "b"]);
    assert.equal(marker(f).length, 0);
    start(f, "c");
    hoverRow(f, "a");
    assert.equal(f.row("a").props["data-drop"], "before");
    f.row("a").props.onDrop(dragEvent());
    await settle(f);
    assert.deepEqual(f.saved().orders.w, ["c", "a", "hidden", "b"]);
  } finally {
    f.dispose();
  }
});

test("external, no-op, archived and blank targets never indicate a drop", () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: [] });
  try {
    hoverRow(f, "a");
    assert.equal(marker(f).length, 0);
    start(f, "a");
    hoverRow(f, "a");
    assert.equal(marker(f).length, 0);
    hoverRow(f, "b");
    assert.equal(marker(f).length, 0); // already before b
    f.ws.archivedSessionIds = ["c"];
    f.render();
    f.find(
      (n) => n.type === "input" && n.props.type === "checkbox",
    ).props.onChange({ target: { checked: true } });
    f.render();
    hoverRow(f, "c");
    assert.equal(marker(f).length, 0);
    f.list.byId.b.blank = true;
    f.list.byId.b.retainedBy.mainView = 1;
    f.render();
    hoverRow(f, "b");
    assert.equal(marker(f).length, 0);
  } finally {
    f.dispose();
  }
});

test("section append supports empty pins and clears on leaving and dragend", async () => {
  const f = setup({ pinned: [] });
  try {
    const section = () => f.find((n) => n.props.className === "gp-drop");
    start(f, "a");
    section().props.onDragOver(dragEvent());
    f.render();
    assert.equal(section().props["data-drop"], "end");
    section().props.onDragLeave(dragEvent());
    f.render();
    assert.equal(marker(f).length, 0);
    section().props.onDragOver(dragEvent());
    f.render();
    f.row("a").props.onDragEnd();
    f.render();
    assert.equal(marker(f).length, 0);
    start(f, "a");
    section().props.onDrop(dragEvent());
    f.render();
    f.ws.pinnedSessionIds = ["a"];
    f.render();
    await f.finishPin();
    assert.deepEqual(f.pinCalls, ["a"]);
    assert.deepEqual(f.saved().orders.pins, ["a"]);
  } finally {
    f.dispose();
  }
});

test("dragged unpin uses requested insertion point without changing membership", async () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: ["a"] });
  try {
    start(f, "a");
    hoverRow(f, "c", true);
    assert.equal(f.row("c").props["data-drop"], "after");
    f.row("c").props.onDrop(dragEvent(true));
    await settle(f);
    assert.deepEqual(f.unpinCalls, ["a"]);
    assert.deepEqual(f.saved().orders.w, ["b", "c", "a"]);
    assert.deepEqual(f.ws.items[0].sessionIds, ["a", "b", "c"]);
  } finally {
    f.dispose();
  }
});

test("stale sources, foreign groups and folded groups reject insertion", () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: [] });
  try {
    f.ws.items.push({ workspaceId: "other", title: "Other", sessionIds: [] });
    f.render();
    start(f, "c");
    hoverRow(f, "a");
    assert.equal(marker(f).length, 1);
    f.ws.archivedSessionIds = ["c"];
    f.render();
    assert.equal(marker(f).length, 0);
    f.ws.archivedSessionIds = [];
    f.render();
    start(f, "c");
    f.find(
      (n) => n.props.className === "gp-group" && n.props.key === "other",
    ).props.onDragOver(dragEvent());
    f.render();
    assert.equal(marker(f).length, 0);
    const group = () =>
      f.find((n) => n.props.className === "gp-group" && n.props.key === "w");
    group().children[0].children[0].props.onClick();
    f.render();
    group().props.onDragOver(dragEvent());
    f.render();
    assert.equal(marker(f).length, 0);
  } finally {
    f.dispose();
  }
});

test("workspace edit delegates folders to the host and respects workspace permissions", () => {
  const edits = [];
  for (const allowed of [true, false]) {
    const f = setup({
      editProject: (id) => edits.push(id),
      allowSession: (id, action) => action !== "workspace/rename" || allowed,
    });
    try {
      const edit = f.nodes().find((n) => n.props.title === "editWorkspace");
      assert.equal(Boolean(edit), allowed);
      edit?.props.onClick();
    } finally {
      f.dispose();
    }
  }
  assert.deepEqual(edits, ["w"]);
});

test("registered rename API declares its scoped remote dependency", async () => {
  const f = setup();
  try {
    await f.api.rename("a", "Renamed");
    assert.deepEqual(JSON.parse(JSON.stringify(f.renameCalls)), [
      { sessionId: "a", title: "Renamed" },
    ]);
  } finally {
    f.dispose();
  }
});

function openRowMenu(f, id = "a", origin = { focus() {} }) {
  f.row(id).props.onContextMenu({
    preventDefault() {},
    stopPropagation() {},
    target: { closest: () => null },
    currentTarget: { querySelector: () => origin },
  });
  f.render();
}
function openRename(f, id = "a") {
  openRowMenu(f, id);
  f.find(
    (n) => n.type === "button" && n.children.includes("rename"),
  ).props.onClick();
  f.render();
}
const renameInput = (f) =>
  f.find((n) => n.type === "input" && n.props["aria-label"] === "rename");
const renameForm = (f) =>
  f.find((n) => n.type === "form" && n.props.className === "gp-rename");
const keyEvent = (key, extra = {}) => ({
  key,
  preventDefault() {},
  stopPropagation() {},
  ...extra,
});

test("session rename replaces title in its own row and saves through registered API", async () => {
  const f = setup();
  try {
    openRename(f);
    const input = renameInput(f);
    const row = f.find(
      (n) => n.props.className === "gp-row" && f.nodes(n).includes(input),
    );
    assert.equal(row.props.draggable, false);
    assert.equal(
      f.nodes(row).some((n) => n.props.className === "gp-title"),
      false,
    );
    input.props.onChange({ target: { value: "  New name  " } });
    f.render();
    renameForm(f).props.onSubmit(keyEvent());
    await settle(f);
    assert.deepEqual(JSON.parse(JSON.stringify(f.renameCalls)), [
      { sessionId: "a", title: "New name" },
    ]);
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-rename"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("opening the rename editor focuses and selects the whole title once", () => {
  const f = setup();
  try {
    openRename(f);
    const input = renameInput(f);
    assert.equal(input.props.value, "a");
    assert.equal(input.props.autoFocus, undefined);
    const calls = [];
    const node = {
      focus: () => calls.push("focus"),
      select: () => calls.push("select"),
    };
    const mountRef = input.props.ref;
    assert.equal(typeof mountRef, "function");
    mountRef(node);
    assert.deepEqual(calls, ["focus", "select"]);
    assert.doesNotThrow(() => mountRef(null));
    assert.deepEqual(calls, ["focus", "select"]);
    // Typing re-renders the row; the mount ref must keep its identity so the
    // browser never re-runs focus/select and steal the caret mid-edit.
    input.props.onChange({ target: { value: "New name" } });
    f.render();
    assert.equal(renameInput(f).props.ref, mountRef);
    // Closing and reopening another row mounts a fresh editor with the same
    // stable ref, so the new title is selected again.
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    f.render();
    openRename(f, "b");
    assert.equal(renameInput(f).props.value, "b");
    assert.equal(renameInput(f).props.ref, mountRef);
    mountRef(node);
    assert.deepEqual(calls, ["focus", "select", "focus", "select"]);
  } finally {
    f.dispose();
  }
});

test("rename failure retains draft, pending blocks duplicates and Escape cancels", async () => {
  let reply;
  const f = setup({
    rename: () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  });
  try {
    openRename(f);
    renameInput(f).props.onChange({ target: { value: "Draft" } });
    f.render();
    renameForm(f).props.onSubmit(keyEvent());
    renameForm(f).props.onSubmit(keyEvent());
    f.render();
    assert.equal(f.renameCalls.length, 1);
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    f.render();
    assert.equal(
      renameInput(f).props.value,
      "Draft",
      "pending cancellation cannot hide a committing rename",
    );
    reply({ ok: false, error: { message: "Host refused" } });
    await settle(f);
    assert.equal(renameInput(f).props.value, "Draft");
    assert.ok(
      f
        .nodes()
        .some(
          (n) =>
            n.props.role === "alert" && n.children.includes("Host refused"),
        ),
    );
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    f.render();
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-rename"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("IME Enter and empty rename never submit or start dragging", () => {
  const f = setup();
  try {
    openRename(f);
    const form = renameForm(f);
    let prevented = 0;
    form.props.onKeyDown(
      keyEvent("Enter", {
        nativeEvent: { isComposing: true },
        preventDefault() {
          prevented++;
        },
      }),
    );
    assert.equal(prevented, 1);
    form.props.onDragStart(keyEvent());
    renameInput(f).props.onChange({ target: { value: "   " } });
    f.render();
    renameForm(f).props.onSubmit(keyEvent());
    assert.equal(f.renameCalls.length, 0);
  } finally {
    f.dispose();
  }
});

test("right-click opens the accessible actions and Escape restores focus", () => {
  const f = setup();
  try {
    let prevented = 0,
      focused = 0;
    const origin = {
      focus() {
        focused++;
      },
    };
    f.row("a").props.onContextMenu({
      preventDefault() {
        prevented++;
      },
      stopPropagation() {},
      target: { closest: () => null },
      currentTarget: { querySelector: () => origin },
    });
    f.render();
    const menu = f.find((n) => n.props.role === "menu");
    const actions = f
      .nodes(menu)
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.equal(prevented, 1);
    assert.equal(f.row("a").props.draggable, false);
    menu.props.onKeyDown(keyEvent("Escape"));
    f.render();
    assert.equal(focused, 1);
    assert.equal(
      f.nodes().some((n) => n.props.role === "menu"),
      false,
    );
    assert.equal(
      f.nodes(f.row("a")).some((n) => n.props["aria-label"] === "more"),
      false,
      "rows no longer expose an ellipsis button",
    );
    openRowMenu(f, "a", origin);
    assert.deepEqual(
      f
        .nodes(f.find((n) => n.props.role === "menu"))
        .filter((n) => n.props.role === "menuitem")
        .map((n) => n.children[0]),
      actions,
    );
    assert.ok(actions.includes("rename") && actions.includes("archive"));
  } finally {
    f.dispose();
  }
});

test("inline input preserves native context menu", () => {
  const f = setup();
  try {
    openRename(f);
    const input = renameInput(f);
    const row = f.find(
      (n) => n.props.className === "gp-row" && f.nodes(n).includes(input),
    );
    let prevented = false;
    row.props.onContextMenu({
      target: { closest: () => ({}) },
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false);
  } finally {
    f.dispose();
  }
});

test("pin and native archive glyphs are both right-side 14px actions", () => {
  const f = setup();
  try {
    for (const id of ["a", "new"]) {
      const row = f.row(id);
      const container = row.children.find(
        (n) => n?.props?.className === "gp-actions",
      );
      assert.ok(row.children.indexOf(container) > 0);
      const actions = container.children.find(
        (n) => n?.props?.className === "gp-row-actions",
      );
      for (const label of [id === "a" ? "unpin" : "pin", "archive"]) {
        const icon = actions.children.find(
          (n) => n.props["aria-label"] === label,
        ).children[0];
        assert.equal(icon.type, "svg");
        assert.equal(icon.props.width, 14);
        assert.equal(icon.props.height, 14);
      }
      const archive = actions.children.find(
        (n) => n.props["aria-label"] === "archive",
      ).children[0];
      assert.equal(archive.children[2].props.d, "M6.5 9.5H9.5");
    }
  } finally {
    f.dispose();
  }
});

test("rejected rename retains draft and retries successfully with local focus restoration", async () => {
  let calls = 0,
    focused = 0;
  const f = setup({
    rename: async () => {
      if (++calls === 1) throw new Error("Disconnected");
      return { ok: true };
    },
  });
  try {
    openRowMenu(f, "a", {
      focus() {
        focused++;
      },
    });
    f.find(
      (n) => n.type === "button" && n.children.includes("rename"),
    ).props.onClick();
    f.render();
    renameInput(f).props.onChange({ target: { value: "Retry title" } });
    f.render();
    renameForm(f).props.onSubmit(keyEvent());
    await settle(f);
    assert.equal(renameInput(f).props.value, "Retry title");
    assert.ok(
      f
        .nodes()
        .some(
          (n) =>
            n.props.role === "alert" && n.children.includes("Disconnected"),
        ),
    );
    renameForm(f).props.onSubmit(keyEvent());
    await settle(f);
    assert.equal(calls, 2);
    assert.equal(focused, 1);
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-rename"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("composition lifecycle guards Enter and Escape until composition ends", () => {
  const f = setup();
  try {
    openRename(f);
    renameInput(f).props.onCompositionStart();
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    renameForm(f).props.onSubmit(keyEvent());
    f.render();
    assert.equal(f.renameCalls.length, 0);
    assert.ok(renameInput(f));
    renameInput(f).props.onCompositionEnd();
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    f.render();
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-rename"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("menu keyboard navigation and focus-out dismissal stay within owned menu", () => {
  const f = setup();
  try {
    openRowMenu(f, "a");
    const menu = f.find((n) => n.props.role === "menu");
    let focused = -1;
    const items = [0, 1, 2].map((i) => ({
      focus() {
        focused = i;
      },
    }));
    for (const [key, expected] of [
      ["ArrowDown", 1],
      ["ArrowUp", 2],
      ["Home", 0],
      ["End", 2],
    ]) {
      menu.props.onKeyDown(
        keyEvent(key, {
          target: items[0],
          currentTarget: { querySelectorAll: () => items },
        }),
      );
      assert.equal(focused, expected);
    }
    menu.props.onBlur({
      currentTarget: { contains: () => false },
      relatedTarget: null,
    });
    f.render();
    assert.equal(
      f.nodes().some((n) => n.props.role === "menu"),
      false,
    );
  } finally {
    f.dispose();
  }
});

const findDialog = (f) =>
  f.find(
    (n) =>
      n.type === "dialog" &&
      String(n.props.className || "").includes("gp-find"),
  );
const findInput = (f) =>
  f.find((n) => n.props["aria-controls"] === "gp-find-results");
const findRows = (f) => f.nodes().filter((n) => n.props.role === "option");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SEARCH_WAIT = 260;
function openFind(f) {
  f.find((n) => n.props.className === "gp-search-open").props.onClick();
  f.render();
}

test("pinned header opens the search overlay and Escape restores focus", () => {
  const f = setup();
  try {
    let focused = 0;
    const trigger = f.find((n) => n.props.className === "gp-search-open");
    assert.equal(trigger.props["aria-label"], "searchOpen");
    trigger.props.ref.current = { focus: () => focused++ };
    openFind(f);
    const dialog = findDialog(f);
    assert.equal(dialog.type, "dialog");
    assert.equal(
      dialog.props.role,
      undefined,
      "native modal supplies the dialog role",
    );
    assert.equal(
      dialog.props["aria-modal"],
      undefined,
      "native modal supplies aria-modal",
    );
    assert.equal(findInput(f).props.placeholder, "searchPlaceholder");
    dialog.props.onCancel({ preventDefault() {} });
    f.render();
    assert.equal(
      f.nodes().some((n) => n.type === "dialog"),
      false,
    );
    assert.equal(focused, 1);
  } finally {
    f.dispose();
  }
});

test("search debounces, keeps local matches first and appends content hits", async () => {
  let resolve;
  const f = setup({
    ids: ["a", "b", "g"],
    pinned: [],
    search: (query) =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  try {
    f.list.byId.a.title = "Alpha release";
    f.list.byId.b.title = "Beta notes";
    f.list.byId.g.title = "Gamma";
    openFind(f);
    assert.equal(f.searchCalls.length, 0, "no request before typing");
    findInput(f).props.onChange({ target: { value: "alp" } });
    f.render();
    assert.equal(f.searchCalls.length, 0, "debounced");
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["a"],
      "name matches show before the content request resolves",
    );
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-find-status"),
      false,
      "no empty-state text while local rows exist",
    );
    await wait(SEARCH_WAIT);
    assert.equal(f.searchCalls.length, 1);
    assert.equal(f.searchCalls[0].query, "alp");
    resolve({
      state: "ready",
      items: [{ sessionId: "g", snippet: "gamma alpha snippet" }],
      truncated: false,
    });
    await settle(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["a", "g"],
    );
    const snippet = f
      .nodes(findRows(f)[1])
      .find((n) => n.props.className === "gp-find-snippet");
    assert.ok(snippet, "content hit shows a snippet");
    const textOf = (node) =>
      typeof node === "string"
        ? node
        : Array.isArray(node.children)
          ? node.children.join("")
          : (node.children ?? "");
    assert.equal(snippet.children.map(textOf).join(""), "gamma alpha snippet");
    const marks = snippet.children.filter(
      (child) => child && typeof child === "object" && child.type === "mark",
    );
    assert.equal(marks.length, 1, "the matched term is marked in the snippet");
    assert.equal(marks[0].props.className, "gp-find-mark");
    assert.equal(textOf(marks[0]), "alp");
    assert.deepEqual(
      f
        .nodes()
        .filter((n) => n.props.className === "gp-find-group")
        .map((n) => n.children[0]),
      ["groupSessions", "groupContent"],
      "results are split by a small group heading",
    );
    assert.equal(findDialog(f).props["aria-label"], "searchOpen");
  } finally {
    f.dispose();
  }
});

test("search tabs split chats, workspaces and content with their own counts", async () => {
  const f = setup({
    ids: ["a", "b", "c"],
    pinned: [],
    order: ["a", "b", "c"],
    search: async () => ({
      state: "ready",
      items: [
        {
          sessionId: "z",
          title: "Remote note",
          cwd: "/tmp/remote",
          snippet: "work item detail",
        },
      ],
      truncated: false,
    }),
  });
  try {
    Object.assign(f.list.byId.a, { title: "Quarterly review" });
    Object.assign(f.list.byId.b, { title: "Groceries list" });
    Object.assign(f.list.byId.c, { title: "Sunday plan" });
    openFind(f);
    findInput(f).props.onChange({ target: { value: "work" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const tab = (label) =>
      f
        .nodes()
        .find(
          (n) => n.props.className === "gp-find-tab" && n.children[0] === label,
        );
    const countOf = (label) => {
      const span = tab(label).children.find(
        (child) => child?.props?.className === "gp-find-count",
      );
      return span ? Number(span.children[0]) : 0;
    };
    const rowsOf = () => findRows(f).map((n) => n.props.key);
    const headers = () =>
      f
        .nodes()
        .filter((n) => n.props.className === "gp-find-group")
        .map((n) => n.children[0]);
    assert.deepEqual(
      ["tabAll", "tabSessions", "tabWorkspaces", "tabContent"].map(countOf),
      [4, 0, 3, 1],
      "every tab counts the rows it would show",
    );
    assert.deepEqual(
      rowsOf(),
      ["z", "a", "b", "c"],
      "All stacks message matches before workspace-only matches",
    );
    assert.deepEqual(headers(), ["groupContent", "groupWorkspaces"]);

    tab("tabSessions").props.onClick();
    f.render();
    assert.deepEqual(rowsOf(), [], "the chats tab hides other categories");
    assert.equal(
      f.nodes().find((n) => n.props.className === "gp-find-status").children[0],
      "emptyTab",
      "an empty category says so instead of showing nothing",
    );

    tab("tabWorkspaces").props.onClick();
    f.render();
    assert.deepEqual(rowsOf(), ["a", "b", "c"]);
    assert.deepEqual(headers(), [], "a single category needs no headings");

    tab("tabContent").props.onClick();
    f.render();
    assert.deepEqual(rowsOf(), ["z"]);
    const snippet = f
      .nodes()
      .find((n) => n.props.className === "gp-find-snippet");
    const mark = snippet.children.find((child) => child?.type === "mark");
    assert.equal(mark.children.join(""), "work", "the query term is marked");
    findDialog(f).props.onKeyDown({
      key: "Enter",
      preventDefault() {},
    });
    assert.deepEqual(f.openCalls, ["z"], "Enter opens this tab's first row");

    f.nodes()
      .find((n) => n.props.className === "gp-find-tabs")
      .props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
    f.render();
    assert.equal(
      tab("tabAll").props["aria-selected"],
      true,
      "arrow keys cycle the category tabs",
    );
  } finally {
    f.dispose();
  }
});

test("search keeps title and body hits in their own tabs but only once in All", async () => {
  const f = setup({
    ids: ["a", "b", "c", "d"],
    pinned: [],
    search: async () => ({
      state: "ready",
      items: [
        { sessionId: "a", match: "both", snippet: "alpha body" },
        { sessionId: "b", match: "body", snippet: "alpha in body" },
        { sessionId: "c", match: "mixed", snippet: "alpha mixed" },
        { sessionId: "d", match: "title", snippet: "unrelated body" },
        {
          sessionId: "e",
          match: "title",
          title: "Alpha remote",
          cwd: "/tmp/remote",
        },
      ],
      truncated: false,
    }),
  });
  try {
    Object.assign(f.list.byId.a, { title: "Alpha plan" });
    Object.assign(f.list.byId.b, { title: "Budget" });
    Object.assign(f.list.byId.c, { title: "Meeting" });
    Object.assign(f.list.byId.d, { title: "Alpha archive" });
    openFind(f);
    findInput(f).props.onChange({ target: { value: "alpha" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const keys = () => findRows(f).map((n) => n.props.key);
    const row = (id) => findRows(f).find((n) => n.props.key === id);
    const snippet = (id) =>
      f.nodes(row(id)).find((n) => n.props.className === "gp-find-snippet");
    const snippetText = (id) => {
      const node = snippet(id);
      return node
        ? node.children
            .map((child) =>
              typeof child === "string" ? child : child.children.join(""),
            )
            .join("")
        : undefined;
    };
    const badge = (id) =>
      f.nodes(row(id)).find((n) => n.props.className === "gp-find-badge").props[
        "data-match"
      ];
    const tab = (label) =>
      f.find(
        (n) => n.props.className === "gp-find-tab" && n.children[0] === label,
      );
    const count = (label) =>
      Number(
        tab(label).children.find(
          (child) => child?.props?.className === "gp-find-count",
        ).children[0],
      );
    const headers = () =>
      f
        .nodes()
        .filter((n) => n.props.className === "gp-find-group")
        .map((n) => n.children[0]);
    assert.deepEqual(
      keys(),
      ["a", "e", "d", "b", "c"],
      "All keeps one row per session, titles first and bodies before workspaces",
    );
    assert.equal(new Set(keys()).size, 5, "title+body hits are not duplicated");
    assert.deepEqual(
      ["tabAll", "tabSessions", "tabWorkspaces", "tabContent"].map(count),
      [5, 3, 0, 3],
      "each tab counts its own field matches",
    );
    assert.deepEqual(headers(), ["groupSessions", "groupContent"]);
    assert.equal(snippetText("a"), "alpha body");
    assert.equal(snippetText("b"), "alpha in body");
    assert.equal(
      snippet("d"),
      undefined,
      "a title-only hit never shows an unrelated body snippet",
    );
    assert.deepEqual(
      [badge("a"), badge("b"), badge("d"), badge("e")],
      ["matchBoth", "matchBody", "matchTitle", "matchTitle"],
    );

    tab("tabSessions").props.onClick();
    f.render();
    assert.deepEqual(keys(), ["a", "e", "d"]);
    tab("tabContent").props.onClick();
    f.render();
    assert.deepEqual(keys(), ["a", "b", "c"]);
    tab("tabWorkspaces").props.onClick();
    f.render();
    assert.deepEqual(keys(), [], "workspace-only matches stay out of bodies");
  } finally {
    f.dispose();
  }
});

test("search ranks normalized multi-word title matches", async () => {
  const f = setup({
    ids: ["a", "b", "c", "d"],
    pinned: [],
    search: async () => ({ state: "ready", items: [], truncated: false }),
  });
  try {
    Object.assign(f.list.byId.a, { title: "Alpha Release" });
    Object.assign(f.list.byId.b, { title: "Release alpha" });
    Object.assign(f.list.byId.c, { title: "Alpha Release Notes" });
    Object.assign(f.list.byId.d, { title: "Release plan for alpha" });
    openFind(f);
    findInput(f).props.onChange({ target: { value: "Alpha   Release!" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["a", "c", "b", "d"],
      "exact phrase, then prefix, then looser term hits; casing and spacing fold",
    );
  } finally {
    f.dispose();
  }
});

test("search ignores Enter while an IME composition is active", async () => {
  const f = setup({
    ids: ["a"],
    pinned: [],
    search: async () => ({ state: "ready", items: [], truncated: false }),
  });
  try {
    f.list.byId.a.title = "Alpha";
    openFind(f);
    findInput(f).props.onChange({ target: { value: "alp" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const panel = () => findDialog(f);
    let prevented = 0;
    panel().props.onKeyDown({
      key: "Enter",
      isComposing: true,
      preventDefault() {
        prevented += 1;
      },
    });
    f.render();
    assert.equal(prevented, 0, "the IME confirm key is not cancelled");
    assert.deepEqual(
      f.openCalls,
      [],
      "the IME confirm key must not open a row",
    );
    findInput(f).props.onCompositionStart();
    panel().props.onKeyDown(keyEvent("Enter"));
    f.render();
    assert.deepEqual(
      f.openCalls,
      [],
      "a tracked composition also blocks Enter",
    );
    findInput(f).props.onCompositionEnd();
    panel().props.onKeyDown(keyEvent("Enter"));
    f.render();
    assert.deepEqual(f.openCalls, ["a"]);
  } finally {
    f.dispose();
  }
});

test("palette Enter leaves tabs, buttons and checkboxes to their own keys", async () => {
  const f = setup({
    ids: ["a"],
    pinned: [],
    search: async () => ({ state: "ready", items: [], truncated: false }),
  });
  try {
    f.list.byId.a.title = "Alpha";
    openFind(f);
    findInput(f).props.onChange({ target: { value: "alp" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    let prevented = 0;
    const event = (key, target) => ({
      key,
      target,
      preventDefault() {
        prevented += 1;
      },
      stopPropagation() {},
    });
    const dialog = findDialog(f);
    dialog.props.onKeyDown(
      event("Enter", { tagName: "BUTTON", type: "button" }),
    );
    assert.equal(prevented, 0, "a button keeps its Enter activation");
    assert.deepEqual(f.openCalls, [], "no result opens from a button");
    dialog.props.onKeyDown(
      event("Enter", { tagName: "INPUT", type: "checkbox" }),
    );
    assert.equal(prevented, 0, "the archive checkbox keeps its Enter toggle");
    dialog.props.onKeyDown(
      event("ArrowDown", {
        tagName: "BUTTON",
        type: "button",
        closest: (selector) => (String(selector).includes("tab") ? {} : null),
      }),
    );
    assert.equal(prevented, 0, "tab arrow navigation is not intercepted");
    dialog.props.onKeyDown(event("Enter", undefined));
    assert.deepEqual(f.openCalls, ["a"], "panel-level Enter still opens a row");
  } finally {
    f.dispose();
  }
});

test("search uses a native modal dialog and releases it on close", () => {
  const f = setup({ ids: ["a"], pinned: [] });
  try {
    openFind(f);
    const dialog = findDialog(f);
    assert.equal(dialog.type, "dialog", "the palette is a native dialog");
    let shown = 0,
      closed = 0;
    dialog.props.ref.current = {
      open: false,
      showModal() {
        shown += 1;
        this.open = true;
      },
      close() {
        closed += 1;
        this.open = false;
      },
      setAttribute() {},
    };
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    openFind(f);
    f.render();
    assert.equal(shown, 1, "reopening asks the browser for a modal");
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    assert.equal(closed, 1, "closing releases the modal and restores focus");
  } finally {
    f.dispose();
  }
});

test("search invites a first query and keeps its scope to titles and messages", () => {
  const f = setup({ ids: ["a"], pinned: [], locale: "en" });
  try {
    openFind(f);
    const empty = f.find((n) => n.props.className === "gp-find-empty");
    const copy = text(empty);
    assert.match(copy, /titles/i);
    assert.match(copy, /message/i);
    assert.doesNotMatch(copy, /command|tool call/i);
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-find-clear"),
      false,
      "no clear button before anything is typed",
    );
    findInput(f).props.onChange({ target: { value: "alp" } });
    f.render();
    const clear = f.find((n) => n.props.className === "gp-find-clear");
    assert.equal(clear.props["aria-label"], "Clear search");
    clear.props.onClick();
    f.render();
    assert.equal(findInput(f).props.value, "");
    assert.ok(
      f.nodes().some((n) => n.props.className === "gp-find-empty"),
      "clearing the query returns to the invitation state",
    );
  } finally {
    f.dispose();
  }
});

test("Enter opens the highlighted result and closes the overlay", async () => {
  const f = setup({
    ids: ["a", "b", "g"],
    pinned: [],
    search: async () => ({ state: "ready", items: [], truncated: false }),
  });
  try {
    f.list.byId.g.title = "Gamma";
    openFind(f);
    findInput(f).props.onChange({ target: { value: "gam" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["g"],
    );
    findDialog(f).props.onKeyDown(keyEvent("Enter"));
    f.render();
    assert.equal(f.openCalls.length, 1);
    assert.equal(f.openCalls[0], "g");
    assert.equal(
      f.nodes().some((n) => n.type === "dialog"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("search reports failures, empty results and archived hits", async () => {
  const failing = setup({
    ids: ["a"],
    pinned: [],
    search: async () => ({ ok: false, error: "boom" }),
  });
  try {
    openFind(failing);
    findInput(failing).props.onChange({ target: { value: "zzz" } });
    failing.render();
    await wait(SEARCH_WAIT);
    await settle(failing);
    const status = failing.find((n) => n.props.className === "gp-find-status");
    assert.match(String(status.children[0]), /boom/);
  } finally {
    failing.dispose();
  }

  const empty = setup({ ids: ["a"], pinned: [] });
  try {
    openFind(empty);
    findInput(empty).props.onChange({ target: { value: "zzz" } });
    empty.render();
    await wait(SEARCH_WAIT);
    await settle(empty);
    assert.equal(
      empty.find((n) => n.props.className === "gp-find-status").children[0],
      "noMatches",
    );
  } finally {
    empty.dispose();
  }

  const archived = setup({
    ids: ["a", "g"],
    pinned: [],
    search: async () => ({
      state: "ready",
      items: [{ sessionId: "g", snippet: "archived alpha" }],
      truncated: false,
    }),
  });
  try {
    archived.list.byId.g.title = "Gamma";
    archived.ws.archivedSessionIds = ["g"];
    openFind(archived);
    findInput(archived).props.onChange({ target: { value: "gam" } });
    archived.render();
    await wait(SEARCH_WAIT);
    await settle(archived);
    assert.deepEqual(
      findRows(archived).map((n) => n.props.key),
      ["g"],
      "archived sessions are searchable by default",
    );
    assert.ok(
      archived
        .nodes(findRows(archived)[0])
        .some(
          (n) =>
            n.props.className === "gp-find-chip" &&
            n.children[0] === "chipArchived",
        ),
      "archived hits are labelled",
    );
    const toggle = archived
      .find((n) => n.props.className === "gp-find-archive")
      .children.find((n) => n?.type === "input");
    toggle.props.onChange({ target: { checked: false } });
    archived.render();
    assert.equal(
      findRows(archived).length,
      0,
      "turning the switch off hides archived sessions",
    );
  } finally {
    archived.dispose();
  }
});

test("opening an archived search hit restores it to the workspace before opening", async () => {
  const order = [];
  let f;
  f = setup({
    ids: ["a", "g"],
    pinned: [],
    archived: ["g"],
    restore: async (id) => {
      order.push("restore:" + id);
      assert.deepEqual(
        f.openCalls,
        [],
        "the archived conversation is not opened before the restore completes",
      );
    },
    search: async () => ({
      state: "ready",
      items: [{ sessionId: "g", snippet: "archived alpha" }],
      truncated: false,
    }),
  });
  f.list.byId.g.title = "Gamma";
  try {
    openFind(f);
    findInput(f).props.onChange({ target: { value: "gam" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["g"],
    );
    f.find((n) => n.props.className === "gp-find-row").props.onClick();
    await settle(f);
    await settle(f);
    assert.deepEqual(f.restoreCalls, ["g"]);
    assert.deepEqual(order, ["restore:g"]);
    assert.deepEqual(f.openCalls, ["g"]);
    assert.deepEqual(f.ws.archivedSessionIds, []);
    assert.equal(
      f.nodes().some((n) => n.type === "dialog"),
      false,
      "the palette closes once the restored conversation is open",
    );
  } finally {
    f.dispose();
  }
});

test("a failed restore keeps the palette open with the Host reason", async () => {
  const f = setup({
    ids: ["a", "g"],
    pinned: [],
    archived: ["g"],
    restore: async () => {
      throw new Error("restore rejected by host");
    },
    search: async () => ({
      state: "ready",
      items: [{ sessionId: "g", snippet: "archived alpha" }],
      truncated: false,
    }),
  });
  f.list.byId.g.title = "Gamma";
  try {
    openFind(f);
    findInput(f).props.onChange({ target: { value: "gam" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    f.find((n) => n.props.className === "gp-find-row").props.onClick();
    await settle(f);
    await settle(f);
    assert.deepEqual(
      f.openCalls,
      [],
      "the archived hit is not opened directly",
    );
    assert.ok(
      f.nodes().some((n) => n.type === "dialog"),
      "the palette stays open so the user can retry",
    );
    const status = f.find((n) => n.props.className === "gp-find-status");
    assert.match(text(status), /restoreFailed/);
    assert.match(text(status), /restore rejected by host/);
  } finally {
    f.dispose();
  }
});

test("a building index reports progress and keeps name matches usable", async () => {
  let calls = 0;
  const f = setup({
    ids: ["a", "b"],
    pinned: [],
    search: async () =>
      ++calls === 1
        ? { state: "building", indexed: 120, total: 431, items: [] }
        : {
            state: "ready",
            items: [{ sessionId: "a", snippet: "star financial slow query" }],
          },
  });
  try {
    f.list.byId.a.title = "星富通";
    f.list.byId.b.title = "unrelated";
    openFind(f);
    findInput(f).props.onChange({ target: { value: "星富通" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["a"],
      "name matches stay usable",
    );
    const note = f.nodes().find((n) => n.props.className === "gp-find-status");
    assert.equal(note.children[0], "searchIndexing");
    assert.equal(
      f
        .nodes()
        .some((n) => n.children[0] === "searchFailed: " + note.props.title),
      false,
      "a building index is not reported as a failure",
    );
    await wait(1300);
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    await settle(f);
    assert.equal(f.searchCalls.length, 2, "the overlay polls while indexing");
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["a"],
      "polling picks up the ready index",
    );
    assert.equal(
      f
        .nodes(findRows(f)[0])
        .some(
          (n) =>
            n.props.className === "gp-find-snippet" &&
            n.children[0] === "star financial slow query",
        ),
      true,
      "content hits appear once the index is ready",
    );
  } finally {
    f.dispose();
  }
});

test("search trigger and group collapse are disabled while renaming", () => {
  const f = setup();
  try {
    openRename(f);
    const trigger = f.find((n) => n.props.className === "gp-search-open");
    assert.equal(trigger.props.disabled, true);
    trigger.props.onClick();
    f.render();
    assert.equal(
      f.nodes().some((n) => n.type === "dialog"),
      false,
    );
    const group = f.find(
      (n) => n.props.className === "gp-group" && n.props.key === "w",
    );
    assert.equal(group.children[0].children[0].props.disabled, true);
  } finally {
    f.dispose();
  }
});

test("search clamps the query to the Host contract and strips NUL", async () => {
  const f = setup({ ids: ["a"], pinned: [] });
  try {
    openFind(f);
    findInput(f).props.onChange({
      target: { value: "x".repeat(600) + "\0tail" },
    });
    f.render();
    await wait(SEARCH_WAIT);
    assert.equal(f.searchCalls.length, 1);
    assert.equal(f.searchCalls[0].query.length, 200);
    assert.equal(f.searchCalls[0].query.includes("\0"), false);
  } finally {
    f.dispose();
  }
});

test("search dedupes content hits and announces a truncated list", async () => {
  const ids = Array.from({ length: 21 }, (_, i) => `s${i}`);
  const f = setup({
    ids,
    pinned: [],
    search: async () => ({
      state: "ready",
      items: [{ sessionId: "s0", snippet: "duplicate snippet" }],
      truncated: true,
    }),
  });
  try {
    for (const id of ids) f.list.byId[id].title = `match ${id}`;
    openFind(f);
    findInput(f).props.onChange({ target: { value: "match" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const rows = findRows(f);
    assert.equal(rows.length, 21);
    assert.equal(rows.filter((n) => n.props.key === "s0").length, 1);
    assert.equal(
      f
        .nodes()
        .some(
          (n) =>
            n.props.className === "gp-find-status" &&
            n.children[0] === "searchMore",
        ),
      true,
    );
  } finally {
    f.dispose();
  }
});

test("closing the overlay aborts the in-flight request", async () => {
  let signal;
  const f = setup({
    ids: ["a"],
    pinned: [],
    search: (query, incoming) =>
      new Promise(() => {
        signal = incoming;
      }),
  });
  try {
    openFind(f);
    findInput(f).props.onChange({ target: { value: "zzz" } });
    f.render();
    await wait(SEARCH_WAIT);
    assert.equal(f.searchCalls.length, 1);
    assert.equal(signal.aborted, false);
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    assert.equal(signal.aborted, true);
  } finally {
    f.dispose();
  }
});

test("running rows show an animated spinner instead of a title glyph", () => {
  const f = setup();
  try {
    const css = f.find((n) => n.type === "style").children.join("");
    assert.match(
      css,
      /\.gp-row\[data-running=true\] \.gp-spin\{display:inline-flex\}/,
    );
    assert.doesNotMatch(css, /\.gp-row-actions\{display:none/);
    assert.ok(
      css.includes(
        ".gp-row[data-running=true]:is(:hover,:focus-within) .gp-spin{visibility:hidden}",
      ),
    );
    assert.ok(
      css.includes(".gp-row .gp-row-actions{opacity:0;pointer-events:none}"),
    );
    assert.match(css, /\.gp-actions\{[^}]*min-width:48px\}/);
    assert.match(
      css,
      /\.gp-spin svg\{animation:gp-spin-frame 1s linear infinite\}/,
    );
    assert.match(
      css,
      /@keyframes gp-spin-frame\{to\{transform:rotate\(360deg\)\}\}/,
    );
    assert.match(
      css,
      /prefers-reduced-motion:reduce\)\{\.gp-spin svg\{animation:none\}\}/,
    );
    f.publishStatuses([["a", { running: true }]]);
    const row = f.row("a");
    assert.equal(row.props["data-running"], "true");
    assert.equal(f.row("b").props["data-running"], undefined);
    const spin = f.nodes(row).find((n) => n.props["aria-label"] === "running");
    assert.equal(spin.type, "span");
    assert.equal(spin.props.role, "img");
    assert.equal(spin.props.title, "running");
    assert.equal(spin.props.className, "gp-spin");
    const icon = spin.children[0];
    assert.equal(icon.type, "svg");
    assert.equal(icon.props.width, 14);
    assert.equal(icon.props.height, 14);
    assert.equal(icon.children[0].props.r, 6);
    assert.equal(icon.children[1].props.d, "M8 2a6 6 0 0 1 6 6");
    const title = row.children.find((n) => n?.props?.className === "gp-title");
    assert.equal(title.children.join(""), "a", "title has no glyph prefix");
    const actions = row.children.find(
      (n) => n?.props?.className === "gp-actions",
    );
    assert.equal(
      row.children[row.children.length - 1],
      actions,
      "actions are the last row child, so the spinner sits on the right",
    );
    assert.equal(
      actions.children[actions.children.length - 1].props.className,
      "gp-row-actions",
      "pin and archive follow the spinner",
    );
    assert.ok(
      actions.children.some((n) => n?.props?.className === "gp-row-actions"),
      "pin and archive stay mounted for the hover state",
    );
  } finally {
    f.dispose();
  }
});

test("running indicator has a localized accessible label", () => {
  for (const [locale, label] of [
    ["en", "Running"],
    ["zh", "运行中"],
  ]) {
    const f = setup({ locale });
    try {
      f.publishStatuses([["a", { running: true }]]);
      const spin = f
        .nodes(f.row("a"))
        .find((n) => n.props["aria-label"] === label);
      assert.equal(spin.props.title, label);
    } finally {
      f.dispose();
    }
  }
});

test("rows drop the ellipsis button but keep the right-click menu", () => {
  const f = setup();
  try {
    for (const id of ["a", "b", "new"])
      assert.equal(
        f.nodes(f.row(id)).some((n) => n.props["aria-label"] === "more"),
        false,
        `${id}: no ellipsis`,
      );
    openRowMenu(f, "a");
    const items = f
      .nodes(f.find((n) => n.props.role === "menu"))
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.deepEqual(items, [
      "rename",
      "markUnread",
      "fork",
      "copySessionId",
      "navigateWorkspace",
      "archive",
      "up",
      "down",
      "alias",
      "project",
      "select",
      "lock",
    ]);
  } finally {
    f.dispose();
  }
});

test("row hover covers title and all actions without a title-only patch", () => {
  const f = setup();
  try {
    const css = f.find((n) => n.type === "style").children.join("");
    assert.match(css, /\.gp-row:hover[^{}]*\{background:var\(--gp-hover\)\}/);
    assert.match(css, /\.gp \.gp-title:hover\{background:transparent\}/);
  } finally {
    f.dispose();
  }
});

test("the locator stays disabled until a row is the current session", () => {
  const f = setup();
  try {
    const button = f.find((n) => n.props.className === "gp-locate");
    assert.equal(button.props["aria-label"], "locate");
    assert.equal(button.props.disabled, true);
    f.list.byId.b.retainedBy.mainView = 1;
    f.render();
    assert.equal(
      f.find((n) => n.props.className === "gp-locate").props.disabled,
      false,
    );
  } finally {
    f.dispose();
  }
});

test("workspace titles toggle one group and collapse all leaves pins visible", () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: ["a"] });
  try {
    f.ws.items[0].sessionIds = ["a", "b"];
    f.ws.items.push({
      workspaceId: "other",
      title: "Other",
      sessionIds: ["c"],
    });
    f.render();
    const visible = () =>
      f
        .nodes()
        .map((n) => n.props["data-session"])
        .filter(Boolean);
    const toggle = () =>
      f.find(
        (n) =>
          n.type === "button" &&
          text(n).includes("Workspace") &&
          n.props["aria-expanded"] !== undefined,
      );
    const all = () => f.find((n) => n.props.className === "gp-fold-all");
    assert.deepEqual(visible(), ["a", "a", "b", "c"]);
    toggle().props.onClick();
    f.render();
    assert.deepEqual(visible(), ["a", "c"]);
    assert.equal(toggle().props["aria-expanded"], false);
    all().props.onClick();
    f.render();
    assert.deepEqual(visible(), ["a"]);
    all().props.onClick();
    f.render();
    assert.deepEqual(visible(), ["a", "a", "b", "c"]);
  } finally {
    f.dispose();
  }
});

test("locating expands the collapsed workspace holding the current session", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  const workspaceToggle = () =>
    f.find(
      (n) =>
        n.props.className === "gp-workspace-toggle" &&
        n.props.title === "Workspace",
    );
  try {
    f.list.byId.b.retainedBy.mainView = 1;
    f.render();
    workspaceToggle().props.onClick();
    f.render();
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-row"),
      false,
    );
    f.find((n) => n.props.className === "gp-locate").props.onClick();
    f.render();
    assert.equal(workspaceToggle().props["aria-expanded"], true);
    assert.equal(f.row("b").props["data-session"], "b");
  } finally {
    f.dispose();
  }
});

test("context-menu workspace navigation unhides and expands the target workspace", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    f.external({
      ...f.saved(),
      hiddenWorkspaces: ["w"],
      fold: { w: true },
    });
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-workspace-toggle"),
      false,
    );
    openRowMenu(f, "a");
    f.find(
      (n) =>
        n.props.role === "menuitem" && n.children[0] === "navigateWorkspace",
    ).props.onClick();
    f.render();
    assert.ok(!(f.saved().hiddenWorkspaces || []).includes("w"));
    assert.equal(
      f.find(
        (n) =>
          n.props.className === "gp-workspace-toggle" &&
          n.props.title === "Workspace",
      ).props["aria-expanded"],
      true,
    );
    assert.equal(f.row("b").props["data-session"], "b");
    const group = f.find(
      (n) =>
        n.props.className === "gp-group" && n.props["data-workspace"] === "w",
    );
    const header = f
      .nodes(group)
      .find((n) => n.props.className === "gp-header");
    assert.equal(header.props["data-flash"], "true");
  } finally {
    f.dispose();
  }
});

test("context-menu workspace navigation finds an ungrouped session", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    f.ws.items = [{ workspaceId: "w", title: "Workspace", sessionIds: ["b"] }];
    f.render();
    openRowMenu(f, "a");
    f.find(
      (n) =>
        n.props.role === "menuitem" && n.children[0] === "navigateWorkspace",
    ).props.onClick();
    f.render();
    assert.equal(
      f.find(
        (n) =>
          n.props.className === "gp-workspace-toggle" &&
          n.props.title === "ungrouped",
      ).props["aria-expanded"],
      true,
    );
    const group = f.find(
      (n) =>
        n.props.className === "gp-group" &&
        n.props["data-workspace"] === "ungrouped",
    );
    const header = f
      .nodes(group)
      .find((n) => n.props.className === "gp-header");
    assert.equal(header.props["data-flash"], "true");
  } finally {
    f.dispose();
  }
});

test("workspace rows keep the in-place actions without workspace navigation", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    openRowMenu(f, "b");
    const actions = f
      .nodes(f.find((n) => n.props.role === "menu"))
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.ok(!actions.includes("navigateWorkspace"));
  } finally {
    f.dispose();
  }
});

test("pins tab explains expiry and reflects host unpins without changing the workspace", () => {
  for (const [locale, hint] of [
    ["zh", /超过 5 天/],
    ["en", /more than 5 days/],
  ]) {
    const f = setup({ ids: ["a", "b"], pinned: ["a"], locale });
    try {
      const tab = () => f.find((n) => n.props["data-tab"] === "pins").props;
      assert.match(tab()["aria-description"], hint);
      assert.ok(tab().title.endsWith(tab()["aria-description"]));
      assert.match(tab()["aria-label"], / · 1$/);
      f.ws.pinnedSessionIds = [];
      f.render();
      assert.match(tab()["aria-label"], / · 0$/);
      const empty = f.find((n) => n.props.className === "gp-note gp-empty");
      assert.match(empty.children[0], hint);
      assert.match(empty.children[0], /重新置顶|pin it again/);
      assert.deepEqual(f.ws.items[0].sessionIds, ["a", "b"]);
      assert.deepEqual(f.unpinCalls, []);
      assert.deepEqual(f.markCalls, []);
      assert.deepEqual(f.archiveCalls, []);
    } finally {
      f.dispose();
    }
  }
});

test("workspace tab folds shortcuts without losing search or workspace tools", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    const pins = () => f.find((n) => n.props.className === "gp-pins");
    assert.equal(
      f.nodes(pins()).some((n) => n.props["data-session"] === "a"),
      true,
    );
    f.tab("workspaces");
    assert.equal(f.saved().pinsOpen, false);
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-pins"),
      false,
    );
    assert.ok(f.find((n) => n.props.className === "gp-search-open"));
    assert.ok(addWorkspaceButton(f));
    assert.equal(
      f.find((n) => n.props.role === "tabpanel").props["aria-labelledby"],
      "gp-tab-workspaces",
    );
    f.tab("recent");
    assert.ok(f.find((n) => n.props.className === "gp-group gp-recent"));
    f.tab("workspaces");
    f.tab("pins");
    assert.ok(pins());
    assert.notEqual(f.saved().pinsOpen, false);
  } finally {
    f.dispose();
  }
});

const panelIds = (f) =>
  f
    .nodes(f.find((n) => n.props.role === "tabpanel"))
    .filter((n) => n.props.className === "gp-row")
    .map((n) => n.props["data-session"]);

test("view switches resume each scroll offset, reselecting a tab jumps to its top", () => {
  const f = setup();
  try {
    const box = { scrollTop: 830 };
    f.find((n) => n.props.className === "gp-scroll").props.ref.current = box;
    f.tab("activity");
    assert.equal(box.scrollTop, 0);
    box.scrollTop = 35;
    f.tab("workspaces");
    assert.equal(box.scrollTop, 0);
    box.scrollTop = 446;
    f.tab("pins");
    assert.equal(box.scrollTop, 830);
    f.publishStatuses([["a", { running: true }]]);
    assert.equal(box.scrollTop, 830);
    f.tab("activity");
    assert.equal(box.scrollTop, 35);
    f.tab("workspaces");
    assert.equal(box.scrollTop, 446);
    f.tab("workspaces");
    assert.equal(box.scrollTop, 0);
    f.tab("recent");
    f.tab("workspaces");
    assert.equal(box.scrollTop, 0);
  } finally {
    f.dispose();
  }
});

test("view navigation uses one tab stop, wraps arrows, and leaves modified keys alone", () => {
  const f = setup();
  try {
    const header = () => f.find((n) => n.props.className === "gp-tabs");
    const tabs = () => f.nodes(header()).filter((n) => n.props.role === "tab");
    assert.deepEqual(
      tabs().map((n) => n.props["data-tab"]),
      ["pins", "recent", "activity", "workspaces"],
    );
    const focused = [];
    const key = (name, extra) => {
      header().props.onKeyDown(
        keyEvent(name, {
          currentTarget: {
            querySelectorAll: () =>
              tabs().map((tab) => ({
                focus: () => focused.push(tab.props.id),
              })),
          },
          ...extra,
        }),
      );
      f.render();
    };
    for (const [name, id] of [
      ["ArrowLeft", "workspaces"],
      ["ArrowRight", "pins"],
      ["End", "workspaces"],
      ["ArrowLeft", "activity"],
      ["Home", "pins"],
    ]) {
      key(name);
      assert.equal(focused.at(-1), "gp-tab-" + id);
      assert.deepEqual(
        tabs()
          .filter((n) => n.props.tabIndex === 0)
          .map((n) => n.props["data-tab"]),
        [id],
      );
      assert.equal(
        f.find((n) => n.props.role === "tabpanel").props["aria-labelledby"],
        "gp-tab-" + id,
      );
    }
    for (const extra of [
      { altKey: true },
      { isComposing: true },
      { metaKey: true },
    ])
      key("ArrowRight", {
        ...extra,
        preventDefault: () => assert.fail("intercepted shortcut"),
      });
    assert.equal(focused.length, 5);
  } finally {
    f.dispose();
  }
});

function replyFixture(t, options) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let focused = true,
    observer;
  const events = new Map();
  const document = {
    querySelector: (selector) => (selector.startsWith("style[") ? {} : null),
    visibilityState: "visible",
    hasFocus: () => focused,
    addEventListener: (type, listener) => events.set(type, listener),
    removeEventListener: (type) => events.delete(type),
  };
  const f = setup({
    ...options,
    document,
    IntersectionObserver: class {
      constructor(notify) {
        this.notify = notify;
      }
      observe() {
        observer = this;
      }
      disconnect() {
        observer = null;
      }
    },
  });
  return {
    ...f,
    focus(value) {
      focused = value;
      f.windowEvent(value ? "focus" : "blur");
    },
    visibility(value) {
      document.visibilityState = value;
      events.get("visibilitychange")?.();
    },
    intersect(visible) {
      observer.notify([
        { isIntersecting: visible, intersectionRatio: Number(visible) },
      ]);
    },
    queuedIntersection() {
      const old = observer;
      return () => old.notify([{ isIntersecting: true, intersectionRatio: 1 }]);
    },
    tick(ms = 1000) {
      t.mock.timers.tick(ms);
      f.render();
    },
    view(id) {
      visit(f, id);
      f.renderReply(id);
      this.intersect(true);
      this.tick();
    },
    checkCleanup() {
      assert.equal(observer, null);
      assert.equal(events.size, 0);
    },
  };
}

test("activity groups cross-workspace attention once, with wait first and fresh entries first", (t) => {
  const ids = [
    "run",
    "unread",
    "fail",
    "wait",
    "other",
    "old",
    "bot",
    "blank",
    "idle",
  ];
  const f = replyFixture(t, {
    ids,
    pinned: ["wait", "fail"],
    archived: ["old"],
    locale: "zh",
  });
  try {
    f.list.byId.bot.origin = "subagent";
    f.list.byId.blank.blank = true;
    f.list.byId.other.updatedAt = 500;
    f.list.byId.run.running = true;
    f.ws.items[0].sessionIds = ids.filter((id) => id !== "other");
    f.ws.items.push({
      workspaceId: "away",
      title: "Away",
      sessionIds: ["other"],
    });
    const waiting = { pendingInteraction: { kind: "question" }, running: true };
    f.publishStatuses([
      ["wait", waiting],
      ["other", waiting],
      ["old", waiting],
      ["bot", waiting],
      ["blank", waiting],
      ["fail", { completionFailed: true, completionUnread: true }],
      ["unread", { completionUnread: true }],
    ]);
    const before = f.saved();
    const activity = () => f.find((n) => n.props["data-tab"] === "activity");
    assert.match(
      activity().props.title,
      /2 待处理 · 1 失败 · 1 未读 · 1 运行中/,
    );
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["other", "wait", "fail", "unread", "run"]);
    assert.equal(f.row("wait").props.draggable, false);
    assert.deepEqual(
      f.saved(),
      before,
      "temporary tab does not change preferences",
    );
    f.external({ ...before, hiddenWorkspaces: ["away", "w"] });
    assert.deepEqual(
      panelIds(f),
      ["wait", "fail"],
      "explicit pins remain available",
    );
    f.publishStatuses([]);
    assert.deepEqual(
      panelIds(f),
      ["wait"],
      "the pinned run finished while hidden",
    );
    f.view("wait");
    assert.deepEqual(panelIds(f), []);
    assert.match(
      text(f.find((n) => n.props.className === "gp-activity")),
      /暂无/,
    );
  } finally {
    f.dispose();
  }
});

test("activity retains a background reply without a host unread flag until the session actually opens", (t) => {
  const f = replyFixture(t, { ids: ["a", "b", "idle"], pinned: [] });
  try {
    visit(f, "a");
    f.publishStatuses([["b", { running: true }]]);
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["b"]);
    f.publishStatuses([["b", { running: false, completionUnread: false }]]);
    assert.deepEqual(panelIds(f), ["b"], "finished does not mean seen");
    assert.ok(
      f.nodes(f.row("b")).some((n) => n.props.className === "gp-completed"),
    );
    f.tab("recent");
    f.publishStatuses([]);
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["b"]);
    f.nodes(f.row("b"))
      .find((n) => n.props.className === "gp-title")
      .props.onClick();
    f.render();
    assert.deepEqual(f.openCalls, ["b"]);
    assert.deepEqual(panelIds(f), ["b"], "an open request may still fail");
    visit(f, "b");
    for (const openState of ["loading", "error"]) {
      assert.equal(f.renderReply("b", { openState }), null);
      f.tick();
      assert.deepEqual(panelIds(f), ["b"]);
    }
    assert.equal(
      f.renderReply("b", { turn: 1 }),
      null,
      "older answers do not count",
    );
    f.renderReply("b");
    f.intersect(false);
    f.tick();
    assert.deepEqual(
      panelIds(f),
      ["b"],
      "reading earlier messages is not enough",
    );
    f.intersect(true);
    f.tick(100);
    f.intersect(false);
    f.tick();
    assert.deepEqual(
      panelIds(f),
      ["b"],
      "don't clear when just scrolling past",
    );
    f.intersect(true);
    f.tick();
    assert.deepEqual(panelIds(f), []);
    visit(f, "a");
    assert.deepEqual(panelIds(f), []);
    assert.deepEqual(f.markCalls, []);
  } finally {
    f.dispose();
  }
});

test("activity keeps a finished run when the unread snapshot arrives late or disappears", (t) => {
  const f = replyFixture(t, { ids: ["a", "b"], pinned: [] });
  try {
    visit(f, "a");
    f.publishStatuses([["b", { running: true }]]);
    f.publishStatuses([["b", { running: false, completionUnread: true }]]);
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["b"], "the host initially shows the reply");
    f.publishStatuses([]);
    assert.deepEqual(
      panelIds(f),
      ["b"],
      "a missing status is not a read receipt",
    );
    f.publishStatuses([["b", { running: false, completionUnread: false }]]);
    assert.deepEqual(panelIds(f), ["b"]);
    f.view("b");
    assert.deepEqual(panelIds(f), []);
  } finally {
    f.dispose();
  }
});

test("activity keeps a reply in the selected session while its window is in the background", (t) => {
  const f = replyFixture(t, { ids: ["a"], pinned: [] });
  try {
    f.focus(false);
    visit(f, "a");
    f.tab("activity");
    f.publishStatuses([["a", { running: true }]]);
    f.publishStatuses([]);
    f.renderReply("a");
    f.intersect(true);
    f.tick();
    assert.deepEqual(
      panelIds(f),
      ["a"],
      "selected is not necessarily visible to the user",
    );
    f.focus(true);
    f.tick(400);
    f.visibility("hidden");
    f.tick();
    assert.deepEqual(panelIds(f), ["a"]);
    f.visibility("visible");
    f.tick(799);
    assert.deepEqual(panelIds(f), ["a"]);
    f.tick(1);
    assert.deepEqual(panelIds(f), []);
  } finally {
    f.dispose();
    f.checkCleanup();
  }
});

test("activity retains replies first reported as unread without a running snapshot", (t) => {
  const f = replyFixture(t, { ids: ["a", "idle"], pinned: [] });
  try {
    f.publishStatuses([["a", { completionUnread: true }]]);
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["a"]);
    visit(f, "a");
    f.publishStatuses([]);
    f.tick();
    assert.deepEqual(
      panelIds(f),
      ["a"],
      "the host hid its dot before the answer loaded",
    );
    openFind(f);
    f.renderReply("a");
    f.intersect(true);
    f.tick();
    assert.deepEqual(panelIds(f), ["a"], "search still covers the answer");
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    f.tick();
    assert.deepEqual(panelIds(f), []);
  } finally {
    f.dispose();
  }
});

test("activity ignores the previous visible reply and its late observer callback on a new run", (t) => {
  const f = replyFixture(t, { ids: ["a", "b"], pinned: [] });
  try {
    f.tab("activity");
    f.view("a");
    const old = f.queuedIntersection();
    f.publishStatuses([["a", { running: true }]]);
    f.publishStatuses([]);
    f.tick();
    assert.deepEqual(panelIds(f), ["a"], "the old end is still in view");
    f.renderReply("a", { turn: 3, latest: 3 });
    old();
    f.tick();
    assert.deepEqual(panelIds(f), ["a"]);
    f.intersect(true);
    f.tick(200);
    visit(f, "b");
    f.tick();
    assert.deepEqual(panelIds(f), ["a"], "switching away cancels the timer");
    visit(f, "a");
    f.tick();
    assert.deepEqual(panelIds(f), []);
  } finally {
    f.dispose();
    f.checkCleanup();
  }
});

test("activity honors mark-read failures and attaches successful marks to the right run", async () => {
  const gate = Promise.withResolvers();
  let attempt = 0;
  const f = setup({
    ids: ["a"],
    mark: async () => {
      attempt++;
      if (attempt === 1) throw Error("offline");
      if (attempt === 2) await gate.promise;
    },
  });
  const finish = () => {
    f.publishStatuses([["a", { running: true }]]);
    f.publishStatuses([]);
  };
  const mark = () => {
    openRowMenu(f);
    return f
      .find((n) => n.props.role === "menuitem" && n.children[0] === "markRead")
      .props.onClick();
  };
  try {
    f.tab("activity");
    finish();
    await mark();
    f.render();
    assert.match(
      text(f.find((n) => n.props.role === "alert")),
      /readingFailed/,
    );
    assert.deepEqual(panelIds(f), ["a"]);
    const marking = mark();
    finish();
    gate.resolve();
    await marking;
    f.render();
    assert.deepEqual(
      panelIds(f),
      ["a"],
      "an earlier mark cannot remove a later answer",
    );
    await mark();
    f.render();
    assert.deepEqual(panelIds(f), []);
    assert.deepEqual(f.markCalls, [
      ["a", false],
      ["a", false],
      ["a", false],
    ]);
  } finally {
    f.dispose();
  }
});

test("activity can dismiss only its own reminder when shared marking is unavailable", () => {
  for (const options of [
    { readingReady: false },
    { allowSession: () => false },
  ]) {
    const f = setup({ ids: ["a"], ...options });
    try {
      f.publishStatuses([["a", { running: true }]]);
      f.publishStatuses([]);
      f.tab("activity");
      openRowMenu(f);
      f.find(
        (n) => n.props.role === "menuitem" && n.children[0] === "dismissReply",
      ).props.onClick();
      f.render();
      assert.deepEqual(panelIds(f), []);
      assert.deepEqual(f.markCalls, []);
    } finally {
      f.dispose();
    }
  }
});

test("activity forgets removed, archived, blank, subagent and failed runs but survives a list reload", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const f = setup({ ids, pinned: [] });
  try {
    f.tab("activity");
    for (const id of ids) f.list.byId[id].running = true;
    f.render();
    for (const id of ids) f.list.byId[id].running = false;
    f.list.phase = "loading";
    f.list.ids = [];
    f.render();
    f.list.phase = "ready";
    f.list.ids = ids.slice(1);
    f.ws.archivedSessionIds = ["b"];
    f.list.byId.c.blank = true;
    f.list.byId.d.origin = "subagent";
    f.publishStatuses([
      ["e", { completionUnread: true, completionFailed: true }],
    ]);
    assert.deepEqual(panelIds(f), ["e", "f"]);
    f.list.ids = ids;
    f.ws.archivedSessionIds = [];
    f.list.byId.c.blank = false;
    f.list.byId.d.origin = "user";
    f.publishStatuses([]);
    assert.deepEqual(panelIds(f), ["f"]);
  } finally {
    f.dispose();
  }
});

test("activity keeps a high-volume sidebar to one copy of each actionable row", () => {
  const ids = Array.from({ length: 500 }, (_, i) => `thread-${i}`);
  const f = setup({ ids, pinned: ids.slice(0, 54) });
  try {
    const count = () =>
      f.nodes().filter((n) => n.props.className === "gp-row").length;
    const live = [ids[2], ids[48], ids[63], ids[301], ids[485]];
    f.publishStatuses(live.map((id) => [id, { running: true }]));
    assert.equal(count(), ids.length + 54);
    f.tab("activity");
    assert.deepEqual(panelIds(f), live);
    assert.equal(count(), live.length);
    assert.deepEqual(f.openCalls, []);
    assert.deepEqual(f.searchCalls, []);
    f.tab("pins");
    assert.deepEqual(panelIds(f), ids.slice(0, 54));
  } finally {
    f.dispose();
  }
});

test("activity renders only relevant sessions, and locator opens the home workspace with focus", () => {
  const f = setup({
    ids: ["a", "b"],
    pinned: ["a"],
    document: {
      querySelector: (selector) => (selector.startsWith("style[") ? {} : null),
    },
  });
  try {
    visit(f, "a");
    f.publishStatuses([["a", { running: true }]]);
    f.external({ ...f.saved(), fold: { w: true }, hiddenWorkspaces: ["w"] });
    f.tab("activity");
    assert.deepEqual(panelIds(f), ["a"]);
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-group"),
      false,
    );
    let focused = false;
    f.find((n) => n.props.className === "gp-scroll").props.ref.current = {
      querySelectorAll(selector) {
        assert.equal(
          selector,
          ".gp-group[data-workspace] .gp-row[data-session]",
        );
        return [
          {
            getAttribute: () => "a",
            querySelector: () => ({ focus: () => (focused = true) }),
          },
        ];
      },
    };
    f.find((n) => n.props.className === "gp-locate").props.onClick();
    f.render();
    assert.equal(focused, true);
    assert.deepEqual(panelIds(f), ["a", "b"]);
    assert.equal(
      f.find((n) => n.props["data-tab"] === "workspaces").props[
        "aria-selected"
      ],
      true,
    );
  } finally {
    f.dispose();
  }
});

test("activity releases a cancelled edit but keeps the finished reply until viewed", (t) => {
  const f = replyFixture(t);
  try {
    f.publishStatuses([["a", { running: true }]]);
    f.tab("activity");
    openRename(f);
    f.publishStatuses([]);
    assert.ok(renameInput(f));
    assert.deepEqual(panelIds(f), ["a"]);
    renameForm(f).props.onKeyDown(keyEvent("Escape"));
    f.render();
    assert.deepEqual(panelIds(f), ["a"]);
    assert.ok(
      f.nodes(f.row("a")).some((n) => n.props.className === "gp-completed"),
    );
    f.view("a");
    assert.deepEqual(panelIds(f), []);
  } finally {
    f.dispose();
  }
});

function visit(f, id) {
  for (const session of Object.values(f.list.byId))
    session.retainedBy.mainView = Number(session.id === id);
  f.render();
}

test("one click switches between confirmed visits; shortcuts skip hidden and archived sessions", () => {
  const f = setup({ ids: ["one", "two", "three"], pinned: ["three"] });
  try {
    const back = () => f.find((n) => n.props.className === "gp-back");
    visit(f, "one");
    assert.equal(back().props.disabled, true);
    visit(f, "two");
    visit(f, "three");
    assert.match(back().props.title, /two/);
    back().props.onClick();
    assert.deepEqual(f.openCalls, ["two"]);
    visit(f, "two");
    back().props.onClick();
    assert.deepEqual(f.openCalls, ["two", "three"]);
    f.ws.archivedSessionIds = ["three"];
    f.render();
    assert.match(back().props.title, /one/);
    openFind(f);
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["one"],
    );
    f.external({ ...f.saved(), hiddenWorkspaces: ["w"] });
    assert.equal(back().props.disabled, true);
    assert.deepEqual(findRows(f), []);
    resultKey(f, "Enter");
    assert.deepEqual(f.restoreCalls, []);
    assert.deepEqual(f.openCalls, ["two", "three"]);
  } finally {
    f.dispose();
  }
});

test("empty search prioritizes visits and preserves its order through live updates, without a host query", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
  const f = setup({ ids, pinned: ["s1", "s8"], archived: ["s2"] });
  try {
    const now = Date.now();
    for (const [i, id] of ids.entries())
      f.list.byId[id].updatedAt = now - i * 100;
    f.list.byId.s3.origin = "subagent";
    visit(f, "s8");
    visit(f, "s9");
    visit(f, "s0");
    f.key({ metaKey: true, key: "f" });
    const suggestions = () => findRows(f).map((n) => n.props.key);
    const expected = ["s9", "s8", "s1", "s4", "s5", "s6", "s7", "s10"];
    assert.deepEqual(suggestions(), expected);
    assert.equal(activeResult(f), "s9");
    f.list.byId.s11.updatedAt = now;
    f.render();
    assert.deepEqual(suggestions(), expected);
    resultKey(f, "ArrowDown");
    assert.equal(activeResult(f), "s8");
    assert.deepEqual(f.searchCalls, []);
    typeSearch(f, "s1");
    typeSearch(f, "");
    assert.deepEqual(suggestions(), expected);
    resultKey(f, "Enter");
    assert.deepEqual(f.openCalls, ["s9"]);
    assert.deepEqual(f.restoreCalls, []);
  } finally {
    f.dispose();
  }
});

test("only the edited activity stays in its bucket; new requests and sessions still appear", () => {
  let started = 0;
  const f = setup({ ids: ["a", "b"], startSession: () => started++ });
  try {
    f.publishStatuses([["a", { running: true }]]);
    f.tab("activity");
    openRename(f);
    const create = () => f.find((n) => n.props.className === "gp-new");
    assert.equal(create().props.disabled, true);
    create().props.onClick();
    assert.equal(started, 0);
    f.list.ids.push("fresh");
    f.list.byId.fresh = { id: "fresh", title: "Fresh", updatedAt: 201 };
    f.publishStatuses([
      ["b", { pendingInteraction: { kind: "approval" } }],
      ["fresh", { running: true }],
    ]);
    assert.deepEqual(panelIds(f), ["b", "fresh", "a"]);
    assert.ok(renameInput(f));
    f.ws.archivedSessionIds = ["a"];
    f.render();
    assert.deepEqual(panelIds(f), ["b", "fresh"]);
    assert.equal(create().props.disabled, false);
    assert.deepEqual(f.renameCalls, []);
    assert.deepEqual(f.restoreCalls, []);
    f.tab("pins");
    assert.deepEqual(panelIds(f), ["b"]);
    create().props.onClick();
    assert.equal(started, 1);
  } finally {
    f.dispose();
  }
});

test("a removed menu or drag source releases the old order even without blur or dragend", () => {
  for (const begin of [openRowMenu, start]) {
    const f = setup({ ids: ["a", "b", "c"], pinned: ["a", "b", "c"] });
    try {
      f.external({ ...f.saved(), mode: "recent" });
      begin(f, "a");
      f.list.byId.c.updatedAt = 1000;
      f.render();
      assert.deepEqual(panelIds(f), ["a", "b", "c"]);
      f.ws.pinnedSessionIds = ["b", "c"];
      f.render();
      assert.deepEqual(panelIds(f), ["c", "b"]);
      assert.equal(f.row("b").props.draggable, true);
      assert.equal(
        f.nodes().some((n) => n.props.role === "menu"),
        false,
      );
    } finally {
      f.dispose();
    }
  }
});

test("empty quick switch can reset a previous filter without changing archive scope", () => {
  const f = setup({ ids: ["a"], pinned: [], locale: "zh" });
  try {
    f.list.byId.a.updatedAt = Date.now();
    f.render();
    openFind(f);
    assert.match(
      text(f.find((n) => n.props.className === "gp-find-group")),
      /最近更新的会话/,
    );
    const archive = () =>
      f
        .find((n) => n.props.className === "gp-find-archive")
        .children.find((n) => n?.type === "input");
    archive().props.onChange({ target: { checked: false } });
    f.render();
    f.find(
      (n) => n.props.className === "gp-find-filter-toggle",
    ).props.onClick();
    f.render();
    f.nodes(f.find((n) => n.props.id === "gp-find-filters"))
      .find((n) => n.props.type === "checkbox")
      .props.onChange({ target: { checked: true } });
    f.render();
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    openFind(f);
    const empty = f.find((n) => n.props.className === "gp-find-empty");
    assert.doesNotMatch(text(empty), /默认包含/);
    assert.match(text(empty), /重置筛选/);
    assert.equal(findRows(f).length, 0);
    f.find((n) => n.props.className === "gp-find-reset").props.onClick();
    f.render();
    assert.equal(archive().props.checked, false);
    assert.equal(findRows(f).length, 1);
    assert.deepEqual(f.searchCalls, []);
  } finally {
    f.dispose();
  }
});

test("live ranking stays put while dragging and resumes after cancellation", () => {
  const ids = ["a", "b", "c"];
  const f = setup({ ids, pinned: ids });
  try {
    f.external({ ...f.saved(), mode: "recent" });
    start(f, "c");
    hoverRow(f, "a");
    f.list.byId.b.updatedAt = 300;
    f.render();
    assert.deepEqual(panelIds(f), ids);
    assert.equal(f.row("a").props["data-drop"], "before");
    f.row("c").props.onDragEnd();
    f.render();
    assert.deepEqual(panelIds(f), ["b", "a", "c"]);
  } finally {
    f.dispose();
  }
});

test("section spacing stays compact between folded groups", () => {
  const f = setup();
  try {
    const css = f.find((n) => n.type === "style").children.join("");
    assert.match(css, /\.gp-header\{margin:8px 0 4px/);
    assert.match(css, /\.gp-group\{margin-top:8px/);
  } finally {
    f.dispose();
  }
});

test("transparent navigation sits outside the scrolling rows in every view", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    const css = f.find((n) => n.type === "style").children.join("");
    assert.doesNotMatch(css, /--dsw-specific-sidebar-fill/);
    assert.match(
      css,
      /\.gp\{[^}]*display:flex;flex-direction:column[^}]*background:transparent/,
    );
    assert.match(css, /\.gp-toolbar\{[^}]*background:transparent/);
    assert.match(css, /\.gp-scroll\{flex:1 1 auto;min-height:0;overflow:auto/);
    for (const view of ["pins", "recent", "activity", "workspaces"]) {
      f.tab(view);
      const root = f.find((n) => n.props.className === "gp");
      const toolbar = f.find(
        (n) => n.props.className === "gp-header gp-toolbar",
      );
      const scroll = f.find((n) => n.props.className === "gp-scroll");
      assert.ok(
        root.children.includes(toolbar) && root.children.includes(scroll),
      );
      assert.ok(root.children.indexOf(toolbar) < root.children.indexOf(scroll));
      assert.ok(f.nodes(toolbar).some((n) => n.props.role === "tablist"));
      assert.ok(f.nodes(scroll).some((n) => n.props.role === "tabpanel"));
      assert.equal(typeof scroll.props.onScroll, "function");
    }
  } finally {
    f.dispose();
  }
});

test("pinned rows get their own container and the list uses a compact scale", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    const css = f.find((n) => n.type === "style").children.join("");
    assert.match(css, /\.gp\{font-size:13px\}/);
    assert.match(css, /\.gp-row\{[^}]*min-height:32px/);
    assert.match(css, /\.gp-header\{[^}]*background:transparent;border:0/);
    assert.match(css, /--gp-ink:var\(--dsw-alias-label-primary,CanvasText\)/);
    assert.match(
      css,
      /--gp-selected:color-mix\(in oklab,var\(--gp-ink\) 10%,transparent\)/,
    );
    assert.match(css, /\.gp-tab\[aria-selected=true\]\{[^}]*font-weight:600/);
    assert.match(css, /\.gp-project\{[^}]*flex:0 0 var\(--gp-project-width\)/);
    assert.ok(
      css.includes(
        '.gp-project[data-lines="2"]{font-size:8px;line-height:9px}',
      ),
    );
    assert.match(css, /@media \(hover:hover\) and \(pointer:fine\)/);
    assert.match(
      css,
      /:is\(:hover,:focus-within\) \.gp-row-actions\{opacity:1;pointer-events:auto/,
    );
    assert.match(css, /\.gp-locate\{[^}]*width:30px;height:30px/);
    assert.match(
      css,
      /\.gp-tab:not\(\[data-tab=activity\]\) \.gp-count\{display:none\}/,
    );
    assert.match(css, /@keyframes gp-flash\{/);
    const pins = f.find((n) => n.props.className === "gp-pins");
    assert.ok(
      f.nodes(pins).some((n) => n.props["data-session"] === "a"),
      "pinned row sits inside the pins container",
    );
    assert.equal(
      f.nodes(pins).some((n) => n.props["data-session"] === "b"),
      false,
      "workspace row stays outside the pins container",
    );
  } finally {
    f.dispose();
  }
});

test("Recent includes seven local calendar days without removing home rows", () => {
  const f = setup({ ids: ["a", "b", "c", "d"], pinned: [] });
  try {
    const now = Date.now();
    // Boundaries come from the window itself, so the case means the same thing
    // on every weekday instead of only when "4 days ago" misses the window.
    const boundary = new Date(now);
    boundary.setHours(0, 0, 0, 0);
    boundary.setDate(boundary.getDate() - 6);
    const start = boundary.getTime();
    f.list.byId.a.updatedAt = now - 1000;
    f.list.byId.b.updatedAt = now;
    f.list.byId.c.updatedAt = start - 1000;
    f.list.byId.d.updatedAt = start + 1000;
    f.render();
    const rows = (node) =>
      f
        .nodes(node)
        .filter((n) => n.props.className === "gp-row")
        .map((n) => n.props["data-session"]);
    assert.equal(
      f.find((n) => n.props["data-tab"] === "pins").props["aria-selected"],
      true,
    );
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-group gp-recent"),
      false,
    );
    f.tab("recent");
    assert.equal(f.saved().tab, "recent");
    const recent = f.find((n) => n.props.className === "gp-group gp-recent");
    assert.deepEqual(rows(recent), ["b", "a", "d"]);
    const workspace = f.find((n) => n.props.className === "gp-group");
    assert.deepEqual(rows(workspace), ["a", "b", "c", "d"]);
    assert.equal(f.row("a").props.draggable, false);
    openRowMenu(f, "a");
    const actions = f
      .nodes(f.find((n) => n.props.role === "menu"))
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.deepEqual(actions, [
      "rename",
      "markUnread",
      "fork",
      "copySessionId",
      "navigateWorkspace",
      "archive",
      "alias",
      "project",
      "select",
    ]);
  } finally {
    f.dispose();
  }
});

test("context menu toggles session reading state through the host", async () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    f.publishStatuses([["a", { running: false, completionUnread: false }]]);
    openRowMenu(f, "a");
    f.find(
      (n) => n.props.role === "menuitem" && n.children[0] === "markUnread",
    ).props.onClick();
    await settle(f);
    assert.deepEqual(f.markCalls, [["a", true]]);
    f.publishStatuses([["a", { running: false, completionUnread: true }]]);
    openRowMenu(f, "a");
    f.find(
      (n) => n.props.role === "menuitem" && n.children[0] === "markRead",
    ).props.onClick();
    await settle(f);
    assert.deepEqual(f.markCalls, [
      ["a", true],
      ["a", false],
    ]);
  } finally {
    f.dispose();
  }
});

test("mark read waits for reading readiness and follows session access", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"], readingReady: false });
  const mark = () =>
    f.find(
      (n) => n.props.role === "menuitem" && n.children[0] === "markUnread",
    );
  try {
    openRowMenu(f, "a");
    assert.equal(mark().props.disabled, true);
    f.setReadingReady(true);
    assert.equal(mark().props.disabled, false);
    f.setSessionAccess(
      (_id, action) =>
        action !== "sessionStatus/mark" && action !== "session/fork",
    );
    const labels = f
      .nodes(f.find((n) => n.props.role === "menu"))
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.ok(!labels.includes("markUnread"));
    assert.ok(!labels.includes("fork"));
    assert.ok(labels.includes("copySessionId"));
    assert.ok(labels.includes("archive"));
  } finally {
    f.dispose();
  }
});

test("archived rows hide reading state but keep copy Session ID", () => {
  const f = setup({ ids: ["a", "b"], pinned: ["a"], archived: ["b"] });
  try {
    f.external({ ...f.saved(), showArchived: true });
    openRowMenu(f, "b");
    const labels = f
      .nodes(f.find((n) => n.props.role === "menu"))
      .filter((n) => n.props.role === "menuitem")
      .map((n) => n.children[0]);
    assert.ok(!labels.includes("markUnread"));
    assert.ok(!labels.includes("markRead"));
    assert.ok(labels.includes("restore"));
    assert.ok(labels.includes("copySessionId"));
  } finally {
    f.dispose();
  }
});

test("copy Session ID writes the clipboard and reports success or failure", async () => {
  const ok = setup({ ids: ["a", "b"], pinned: ["a"] });
  try {
    openRowMenu(ok, "a");
    ok.find(
      (n) => n.props.role === "menuitem" && n.children[0] === "copySessionId",
    ).props.onClick();
    await settle(ok);
    assert.deepEqual(ok.copied, ["a"]);
    assert.equal(
      text(
        ok.find(
          (n) => n.props.className === "gp-note" && n.props.role === "status",
        ),
      ),
      "sessionIdCopied",
    );
    assert.equal(
      ok.nodes().some((n) => n.props.className === "gp-error"),
      false,
    );
  } finally {
    ok.dispose();
  }
  const denied = setup({
    ids: ["a", "b"],
    pinned: ["a"],
    copyText: async () => {
      throw new Error("denied");
    },
  });
  try {
    openRowMenu(denied, "a");
    denied
      .find(
        (n) => n.props.role === "menuitem" && n.children[0] === "copySessionId",
      )
      .props.onClick();
    await settle(denied);
    await settle(denied);
    assert.match(
      text(denied.find((n) => n.props.role === "alert")),
      /sessionIdCopyFailed/,
    );
  } finally {
    denied.dispose();
  }
});

test("fork session uses the migration guard and reports localized failures", async () => {
  for (const [code, label] of [
    ["session/migration-required", "forkRequiresOpen"],
    ["session/fork-unavailable", "forkFailed"],
  ]) {
    const f = setup({
      ids: ["a", "b"],
      pinned: ["a"],
      fork: async () => {
        const error = new Error("fork failed");
        error.rpcError = { code };
        throw error;
      },
    });
    try {
      openRowMenu(f, "a");
      f.find(
        (n) => n.props.role === "menuitem" && n.children[0] === "fork",
      ).props.onClick();
      await settle(f);
      assert.equal(f.forkCalls.length, 1);
      assert.equal(f.forkCalls[0][0], "a");
      assert.equal(f.forkCalls[0][1].allowMigration, false);
      assert.match(
        text(f.find((n) => n.props.role === "alert")),
        new RegExp(label),
      );
    } finally {
      f.dispose();
    }
  }
});

test("sessions older than the recent window return to their own workspace", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    const before = f.test.recentWindowStart(Date.now()) - 1000;
    f.list.byId.a.updatedAt = before;
    f.list.byId.b.updatedAt = before;
    f.render();
    assert.equal(
      f.nodes().some((n) => n.props.className === "gp-group gp-recent"),
      false,
    );
    const workspace = f.find((n) => n.props.className === "gp-group");
    assert.deepEqual(
      f
        .nodes(workspace)
        .filter((n) => n.props.className === "gp-row")
        .map((n) => n.props["data-session"]),
      ["a", "b"],
    );
  } finally {
    f.dispose();
  }
});

test("sessions inside the working-day window stay recent, older ones do not", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    f.external({ ...f.saved(), recentDays: 3, recentWorkdays: true });
    const now = Date.now();
    f.list.byId.a.updatedAt = now - 3600 * 1000;
    f.list.byId.b.updatedAt = now - 30 * 86400000;
    f.render();
    f.tab("recent");
    const recent = f.find((n) => n.props.className === "gp-group gp-recent");
    assert.deepEqual(
      f
        .nodes(recent)
        .filter((n) => n.props.className === "gp-row")
        .map((n) => n.props["data-session"]),
      ["a"],
    );
  } finally {
    f.dispose();
  }
});

test("pinned, archived and blank sessions stay out of the recent section", () => {
  const f = setup({ ids: ["a", "b", "c", "d"], pinned: ["a"] });
  try {
    const now = Date.now();
    for (const id of ["a", "b", "c", "d"]) f.list.byId[id].updatedAt = now;
    f.list.byId.c.blank = true;
    f.ws.archivedSessionIds.push("d");
    f.render();
    assert.equal(
      f
        .nodes(f.find((n) => n.props.className === "gp-pins"))
        .some((n) => n.props["data-session"] === "a"),
      true,
    );
    f.tab("recent");
    const recent = f.find((n) => n.props.className === "gp-group gp-recent");
    assert.deepEqual(
      f
        .nodes(recent)
        .filter((n) => n.props.className === "gp-row")
        .map((n) => n.props["data-session"]),
      ["b"],
    );
  } finally {
    f.dispose();
  }
});

// The Host refuses to archive a Session that still owns live work and names
// what must stop first. That refusal is a decision point, not an error: the
// plugin asks the user, and only the confirmed answer retries with
// `stopActivity`.
const refusal = {
  name: "WorkspaceArchiveError",
  message:
    "workspace session archive failed: workspace/session-active: cannot archive session 'a': the session is active (schedule)",
  rpcError: {
    code: "workspace/session-active",
    message: "cannot archive session 'a': the session is active (schedule)",
    details: {
      sessionId: "a",
      activity: [
        { kind: "schedule", items: [{ id: "t1", label: "Daily retry" }] },
      ],
    },
  },
};
function text(node) {
  if (typeof node === "string") return node;
  return (node?.children || []).map(text).join(" ");
}
function archiveButton(f, id) {
  const found = f
    .nodes(f.row(id))
    .find((node) => node.props.title === "archive");
  assert.ok(found, "expected an archive control on the row");
  return found;
}

test("bulk archive confirms once and never stops activity, even when Host refuses", async () => {
  const f = setup({
    ids: ["a", "b", "idle"],
    pinned: ["a"],
    archive: async (id) => {
      if (id === "a") throw refusal;
    },
  });
  try {
    f.publishStatuses([["b", { running: true }]]);
    for (const id of f.list.ids) {
      f.nodes(f.row(id))
        .find((n) => n.props.className === "gp-title")
        .props.onClick({ metaKey: true });
      f.render();
    }
    assert.equal(
      f.nodes().filter((n) => n.props["data-checked"] === true).length,
      4,
    );
    const bar = f.find((n) => n.props.className === "gp-bulk");
    f.nodes(bar)
      .find((n) => n.props.key === "archive")
      .props.onClick();
    f.render();
    assert.deepEqual(f.archiveCalls, []);
    await f.find((n) => n.props.className === "gp-batch-go").props.onClick();
    f.render();
    assert.deepEqual(f.archiveCalls, [["a"], ["idle"]]);
    const report = f.find((n) => n.props.className === "gp-settings");
    assert.match(text(report), /activitySchedule/);
    assert.match(text(report), /activityTurn/);
    assert.ok(!f.nodes().some((n) => n.props.className === "gp-confirm-go"));
  } finally {
    f.dispose();
  }
});
test("readable automatic project badges retain the legacy tint", () => {
  const f = setup({ locale: "zh" });
  try {
    f.external({ ...f.saved(), colors: { DSTF: "#567891" } });
    for (const [name, expected] of [
      ["dsh-session-title-format", ["DSH", "会话标题"]],
      ["global-pins-plugin", ["DSH", "全局置顶"]],
      ["tidb-management-service", ["TiDB", "管理服务"]],
      ["clinic-ui", ["Clinic", "前端"]],
      ["serverless-service", ["Serverless"]],
      ["data-export-plugin", ["data", "export"]],
      ["CDC", ["CDC"]],
    ]) {
      f.ws.items[0].title = name;
      f.render();
      const tag = f
        .nodes(f.row("a"))
        .find((n) => n.props.className === "gp-project");
      assert.deepEqual(tag.children.map(text), expected);
      assert.equal(tag.props["data-lines"], expected.length);
      assert.ok(tag.props.title.includes(name));
      if (name === "dsh-session-title-format")
        assert.equal(tag.props.style["--gp-tint"], "#567891");
    }
  } finally {
    f.dispose();
  }
});
test("compact project labels retain the full custom name, workspace and tint", () => {
  const f = setup();
  try {
    const name = "跨工作区会话导航";
    f.external({
      ...f.saved(),
      projects: { w: name },
      colors: { [name]: "#567891" },
    });
    const tag = () =>
      f.nodes(f.row("a")).find((n) => n.props.className === "gp-project");
    assert.equal(text(tag()), name);
    assert.equal(tag().props.title, `${name} · Workspace`);
    assert.equal(tag().props.style["--gp-tint"], "#567891");
    f.external({ ...f.saved(), projects: { w: "Workspace" } });
    assert.equal(tag().props.title, "Workspace");
  } finally {
    f.dispose();
  }
});
test("legacy numbers and repeated components stay out of rows; aliases do not rename sessions", () => {
  const f = setup();
  try {
    f.list.byId.a.title = "3-[global-pins]侧栏与本地搜索优化";
    f.render();
    const title = () =>
      f.nodes(f.row("a")).find((n) => n.props.className === "gp-title");
    assert.equal(text(title()), "侧栏与本地搜索优化");
    assert.ok(!f.nodes().some((n) => n.props.className === "gp-meta"));
    f.external({
      ...f.saved(),
      aliases: { a: "个人别名" },
      projects: { w: "侧栏" },
      view: "project",
    });
    assert.equal(text(title()), "个人别名");
    assert.equal(f.list.byId.a.title, "3-[global-pins]侧栏与本地搜索优化");
    assert.equal(
      f
        .nodes()
        .filter((n) => n.props.className === "gp-project" && text(n) === "侧栏")
        .length,
      5,
    );
    openRowMenu(f, "a");
    assert.equal(f.nodes().filter((n) => n.props.role === "menu").length, 1);
    f.find(
      (n) => n.props.role === "menuitem" && text(n) === "rename",
    ).props.onClick();
    f.render();
    assert.ok(
      f
        .nodes()
        .some(
          (n) =>
            n.type === "input" &&
            n.props.value === "3-[global-pins]侧栏与本地搜索优化",
        ),
    );
  } finally {
    f.dispose();
  }
});
test("archive refusal asks before stopping the named work", async () => {
  const f = setup({
    archive: async (_id, options) => {
      if (options?.stopActivity === true) return;
      throw refusal;
    },
  });
  try {
    await archiveButton(f, "a").props.onClick();
    f.render();
    const dialog = f.find((node) => node.props.role === "alertdialog");
    assert.equal(dialog.type, "dialog");
    let opened = 0;
    dialog.props.ref({ showModal: () => opened++ });
    assert.equal(opened, 1);
    assert.match(text(dialog), /Daily retry/);
    assert.equal(f.archiveCalls.length, 1);
    assert.equal(f.archiveCalls[0].length, 1, "no stop before confirmation");

    await f
      .find((node) => node.props.className === "gp-confirm-go")
      .props.onClick();
    f.render();
    // The call crosses the VM realm, so compare fields rather than prototypes.
    assert.equal(f.archiveCalls[1][0], "a");
    assert.equal(f.archiveCalls[1][1].stopActivity, true);
    assert.equal(
      f.nodes().some((node) => node.props.role === "alertdialog"),
      false,
    );
  } finally {
    f.dispose();
  }
});

test("dismissing the archive prompt changes nothing", async () => {
  const f = setup({
    archive: async () => {
      throw refusal;
    },
  });
  try {
    await archiveButton(f, "a").props.onClick();
    f.render();
    const dialog = f.find((node) => node.props.role === "alertdialog");
    await f
      .nodes(dialog)
      .find(
        (node) =>
          node.props.className !== "gp-confirm-go" &&
          node.children.some(
            (child) => typeof child === "string" && /cancel/i.test(child),
          ),
      )
      .props.onClick();
    f.render();
    assert.equal(
      f.nodes().some((node) => node.props.role === "alertdialog"),
      false,
    );
    assert.equal(f.archiveCalls.length, 1);
    assert.equal(f.archiveCalls[0].length, 1);
  } finally {
    f.dispose();
  }
});

test("archive failures unrelated to active work still surface as an error", async () => {
  const f = setup({
    archive: async () => {
      throw new Error("workspace session archive failed: boom");
    },
  });
  try {
    await archiveButton(f, "a").props.onClick();
    f.render();
    assert.equal(
      f.nodes().some((node) => node.props.role === "alertdialog"),
      false,
    );
    assert.ok(
      f.nodes().some((node) => /boom/.test(text(node))),
      "expected the original failure text",
    );
  } finally {
    f.dispose();
  }
});

test("the refusal message alone still names the work to stop", async () => {
  const f = setup({
    archive: async () => {
      throw new Error(
        "workspace session archive failed: workspace/session-active: cannot archive session 'a': the session is active (turn, job)",
      );
    },
  });
  try {
    await archiveButton(f, "a").props.onClick();
    f.render();
    const dialog = f.find((node) => node.props.role === "alertdialog");
    assert.match(text(dialog), /activityTurn/);
    assert.match(text(dialog), /activityJob/);
  } finally {
    f.dispose();
  }
});

test("Cmd/Ctrl+F opens the one global search palette", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    f.key({ key: "f", metaKey: true });
    const field = f.find((node) => node.props.className === "gp-find-input");
    assert.equal(field.type, "input");
    // The palette is the Host-backed global one, not a transcript scan.
    assert.ok(
      f.nodes().some((node) => node.props.className === "gp-find-archive"),
      "the archived-scope switch belongs to the global palette",
    );
  } finally {
    f.dispose();
  }
});

test("only the Cmd/Ctrl+F chord opens the palette", () => {
  const f = setup({ ids: ["a"], pinned: [] });
  try {
    f.key({ key: "f", shiftKey: true });
    f.key({ key: "f" });
    f.key({ key: "k", metaKey: true });
    assert.equal(
      f.nodes().some((node) => node.props.className === "gp-find-input"),
      false,
    );
    f.key({ key: "f", metaKey: true });
    assert.ok(
      f.nodes().some((node) => node.props.className === "gp-find-input"),
    );
  } finally {
    f.dispose();
  }
});

test("Cmd/Ctrl+F opens the global palette", () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: [] });
  try {
    f.key({ key: "f", metaKey: true });
    assert.ok(
      f.find((node) => node.props.className === "gp-find-input"),
      "the shortcut opens the global palette",
    );
  } finally {
    f.dispose();
  }
});

test("Cmd/Ctrl+F re-opens the global palette without rebuilding it", () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: [] });
  try {
    f.key({ key: "f", metaKey: true });
    const field = f.find((node) => node.props.className === "gp-find-input");
    field.props.onChange({ target: { value: "hello" } });
    f.render();
    f.key({ key: "f", metaKey: true });
    assert.equal(
      f.find((node) => node.props.className === "gp-find-input").props.value,
      "hello",
    );
  } finally {
    f.dispose();
  }
});

// ---- Advanced search: filters, aliases, match context ---------------------

test("advanced filters stay collapsed and combine project, pinned, archived and date", async () => {
  const f = setup({ ids: ["a", "b", "c"], pinned: ["a"] });
  try {
    f.external({
      mode: "manual",
      orders: { pins: ["a"], w: ["a", "b", "c"] },
      sessionProjects: { a: "Alpha", b: "Beta", c: "Gamma" },
    });
    f.list.byId.a.title = "[Alpha] match one";
    f.list.byId.b.title = "[Beta] match two";
    f.list.byId.c.title = "[Gamma] match six";
    f.list.byId.a.updatedAt = Date.now();
    f.ws.archivedSessionIds = ["c"];
    f.render();
    openFind(f);
    findInput(f).props.onChange({ target: { value: "match" } });
    f.render();
    const keys = () => findRows(f).map((row) => row.props.key);
    assert.deepEqual(keys(), ["a", "b", "c"]);
    assert.equal(
      f.nodes().some((node) => node.props.id === "gp-find-filters"),
      false,
      "the palette opens simple",
    );
    const toggle = () =>
      f.find((node) => node.props.className === "gp-find-filter-toggle");
    assert.equal(toggle().props["aria-expanded"], "false");
    toggle().props.onClick();
    f.render();
    assert.equal(toggle().props["aria-expanded"], "true");
    const panel = () => f.find((node) => node.props.id === "gp-find-filters");
    assert.equal(
      f.nodes(panel()).filter((node) => node.type === "select").length,
      3,
    );
    const select = (index, value) => {
      const nodes = f.nodes(panel()).filter((node) => node.type === "select");
      nodes[index].props.onChange({ target: { value } });
      f.render();
    };
    const check = (index, checked) => {
      const nodes = f
        .nodes(panel())
        .filter(
          (node) => node.type === "input" && node.props.type === "checkbox",
        );
      nodes[index].props.onChange({ target: { checked } });
      f.render();
    };
    const reset = () => {
      f.find(
        (node) => node.props.className === "gp-find-reset",
      ).props.onClick();
      f.render();
    };
    select(0, "Alpha");
    assert.deepEqual(keys(), ["a"], "project filter narrows");
    reset();
    check(0, true);
    assert.deepEqual(keys(), ["a"], "pinned-only narrows");
    reset();
    check(1, true);
    assert.deepEqual(keys(), ["c"], "archived-only narrows");
    reset();
    select(2, "today");
    assert.deepEqual(keys(), ["a"], "date range narrows");
    reset();
    assert.deepEqual(keys(), ["a", "b", "c"], "reset restores every row");
    await wait(SEARCH_WAIT);
  } finally {
    f.dispose();
  }
});

test("archived-only still finds archived rows when the scope switch excludes them", async () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    f.external({
      mode: "manual",
      orders: { pins: [], w: ["a", "b"] },
      searchArchived: false,
    });
    f.list.byId.a.title = "alpha match";
    f.list.byId.b.title = "beta match";
    f.ws.archivedSessionIds = ["b"];
    f.render();
    openFind(f);
    findInput(f).props.onChange({ target: { value: "match" } });
    f.render();
    assert.deepEqual(
      findRows(f).map((row) => row.props.key),
      ["a"],
      "the default scope hides the archived row",
    );
    f.find(
      (node) => node.props.className === "gp-find-filter-toggle",
    ).props.onClick();
    f.render();
    const panel = f.find((node) => node.props.id === "gp-find-filters");
    f.nodes(panel)
      .filter(
        (node) => node.type === "input" && node.props.type === "checkbox",
      )[1]
      .props.onChange({ target: { checked: true } });
    f.render();
    assert.deepEqual(
      findRows(f).map((row) => row.props.key),
      ["b"],
      "archived-only overrides the scope switch",
    );
  } finally {
    f.dispose();
  }
});

test("an alias and the stored old title stay searchable without the sequence number", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    f.external({
      mode: "manual",
      orders: { pins: [], w: ["a", "b"] },
      aliases: { a: "项目甲" },
    });
    f.list.byId.a.title = "12 - [proj] 旧标题";
    f.list.byId.b.title = "12 - [proj] 别的旧标题";
    f.render();
    openFind(f);
    const query = (value) => {
      findInput(f).props.onChange({ target: { value } });
      f.render();
    };
    const titleText = () =>
      text(
        f
          .nodes(findRows(f)[0])
          .find((node) => node.props.className === "gp-find-title"),
      );
    query("项目甲");
    assert.deepEqual(
      findRows(f).map((row) => row.props.key),
      ["a"],
      "the alias matches",
    );
    assert.match(titleText(), /项目甲/);
    assert.match(titleText(), /旧标题/, "the stored old title stays visible");
    assert.equal(titleText().includes("12 - "), false, "number hidden");
    query("旧标题");
    assert.deepEqual(
      findRows(f)
        .map((row) => row.props.key)
        .sort(),
      ["a", "b"],
      "the old title is searchable",
    );
  } finally {
    f.dispose();
  }
});

test("the archived scope is saved in preferences", () => {
  const f = setup({ ids: ["a"], pinned: [] });
  try {
    openFind(f);
    const scope = () =>
      f
        .find((node) => node.props.className === "gp-find-archive")
        .children.find((child) => child?.type === "input");
    scope().props.onChange({ target: { checked: false } });
    f.render();
    assert.equal(f.saved().searchArchived, false);
    assert.equal(scope().props.checked, false);
  } finally {
    f.dispose();
  }
});

test("a preference update wins over the in-memory scope switch", () => {
  const f = setup({ ids: ["a"], pinned: [] });
  try {
    openFind(f);
    f.external({
      mode: "manual",
      orders: { pins: [], w: ["a"] },
      searchArchived: false,
    });
    const scope = () =>
      f
        .find((node) => node.props.className === "gp-find-archive")
        .children.find((child) => child?.type === "input");
    assert.equal(scope().props.checked, false, "disk preference applies");
  } finally {
    f.dispose();
  }
});

test("a host without the context op degrades to the snippet with an explicit note", async () => {
  const f = setup({
    ids: ["a"],
    pinned: [],
    search: async () => ({
      state: "ready",
      items: [{ sessionId: "a", snippet: "alpha target", match: "body" }],
      truncated: false,
    }),
  });
  try {
    f.list.byId.a.title = "Alpha doc";
    openFind(f);
    findInput(f).props.onChange({ target: { value: "alpha" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    f.find(
      (node) => node.props.className === "gp-find-context-open",
    ).props.onClick({ stopPropagation() {} });
    f.render();
    await settle(f);
    assert.equal(
      text(f.find((node) => node.props.className === "gp-find-context-status")),
      "contextUnsupported",
    );
    assert.equal(
      text(f.find((node) => node.props.className === "gp-find-context-note")),
      "contextJumpHint",
      "the jump degradation is stated next to the action",
    );
  } finally {
    f.dispose();
  }
});

// A trim client harness for the HTTP contract: the shared `setup` above
// rebuilds every answer into a search payload, so it cannot carry context
// messages or expose the request method.
function advancedSearchHarness({
  fetchImpl,
  t = (key) => key,
  ids = ["a"],
  pinned = [],
  archived = [],
  aliases,
} = {}) {
  let component,
    plugin,
    cursor = 0,
    dirty = false,
    tree;
  const hooks = [],
    effects = [],
    storage = new Map(),
    openCalls = [],
    copied = [];
  storage.set(
    KEY,
    JSON.stringify({
      mode: "manual",
      orders: { pins: [...pinned], w: [...ids] },
      ...(aliases ? { aliases } : {}),
    }),
  );
  const React = {
    Fragment: "fragment",
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) };
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks))
        hooks[i] = typeof initial === "function" ? initial() : initial;
      return [
        hooks[i],
        (value) => {
          const next = typeof value === "function" ? value(hooks[i]) : value;
          if (!Object.is(next, hooks[i])) {
            hooks[i] = next;
            dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const i = cursor++;
      return (hooks[i] ||= { current: initial });
    },
    useEffect(fn, deps) {
      const i = cursor++,
        old = hooks[i];
      if (!old || deps.some((value, n) => !Object.is(value, old.deps[n]))) {
        effects.push(() => {
          old?.cleanup?.();
          hooks[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          plugin = entry.factory(() => React);
        },
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    fetch: fetchImpl,
    TextDecoderStream,
    navigator: {
      clipboard: {
        writeText: async (value) => {
          copied.push(value);
        },
      },
    },
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(
    fs.readFileSync(new URL("../client.js", import.meta.url), "utf8"),
    sandbox,
  );
  let injected;
  const services = {
    uiWorkspace: {
      openSession: (id) => openCalls.push(id),
      openWorkspace: async () => {},
      startSession() {},
      pickDirectory: async () => null,
      restore: async () => {},
    },
    sessions: {},
    workspaces: { create: async () => ({ workspaceId: "w" }) },
    remote: new Proxy(
      {},
      { get: () => ({ rename: async () => ({ ok: true }) }) },
    ),
    remoteAccess: {
      source: () => ({ getSnapshot: () => true }),
    },
    uiSession: {
      sessionStatus: {
        readingReady: { getSnapshot: () => true },
        mark: async () => {},
      },
    },
  };
  plugin.apply(
    new Proxy(
      {
        ...services,
        effect: (fn) => fn(),
        locale: { register: () => () => {} },
        slots: {
          inject: (_name, fn) => fn(),
          register: (options, fn) => {
            if (options.name === "sidebar.workspaces") {
              component = fn;
              injected = options.inject();
            }
            return () => {};
          },
        },
      },
      { get: (target, key) => target[key] },
    ),
  );
  const ws = {
    phase: "ready",
    state: "idle",
    pinnedSessionIds: [...pinned],
    archivedSessionIds: [...archived],
    items: [{ workspaceId: "w", title: "Workspace", sessionIds: [...ids] }],
  };
  const list = {
    ids: [...ids],
    byId: Object.fromEntries(
      ids.map((id, i) => [
        id,
        { id, title: id, updatedAt: 100 - i, retainedBy: {} },
      ]),
    ),
  };
  const props = {
    wide: true,
    t,
    useSessions: (select) => select(list),
    useWorkspaces: (select) => select(ws),
    useSessionStatus: (select) => select(new Map()),
    api: injected.api,
  };
  function render() {
    let count = 0;
    do {
      assert.ok(count++ < 20, "hook effects must settle");
      dirty = false;
      cursor = 0;
      tree = component(props);
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  function nodes(node = tree) {
    if (!node || typeof node !== "object") return [];
    return [
      node,
      ...node.children.flatMap((child) => (child == null ? [] : nodes(child))),
    ];
  }
  const find = (predicate) => {
    const node = nodes().find(predicate);
    assert.ok(node, "expected a rendered node");
    return node;
  };
  render();
  return {
    render,
    nodes,
    find,
    list,
    ws,
    openCalls,
    copied,
    input: () => find((node) => node.props.className === "gp-find-input"),
    open() {
      find((node) => node.props.className === "gp-search-open").props.onClick();
      render();
    },
    dispose() {
      for (const hook of hooks) hook?.cleanup?.();
    },
  };
}

test("the palette displays a partial UTF-8 batch before the final search frame", async () => {
  let sink;
  const f = advancedSearchHarness({
    ids: ["a", "b"],
    fetchImpl: async (url, options) => {
      if (url.includes("op=settings"))
        return Response.json({ ok: true, settings: null });
      assert.equal(options.headers.accept, "application/x-ndjson");
      return new Response(
        new ReadableStream({
          start(controller) {
            sink = controller;
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    },
  });
  const first = { sessionId: "a", match: "body", snippet: "中文", seq: 0 };
  const rows = () =>
    f.nodes().filter((n) => n.props.className === "gp-find-row");
  try {
    f.open();
    f.input().props.onChange({ target: { value: "中文" } });
    f.render();
    await wait(SEARCH_WAIT);
    const frame = Buffer.from(JSON.stringify({ items: [first] }) + "\n");
    const split = frame.indexOf("中") + 1;
    sink.enqueue(frame.subarray(0, split));
    sink.enqueue(frame.subarray(split));
    await new Promise(setImmediate);
    f.render();
    assert.equal(rows().length, 1);
    assert.match(text(rows()[0]), /中文/);
    sink.enqueue(
      Buffer.from(
        JSON.stringify({
          ok: true,
          state: "ready",
          items: [first, { ...first, sessionId: "b" }],
        }) + "\n",
      ),
    );
    sink.close();
    await new Promise(setImmediate);
    f.render();
    assert.equal(rows().length, 2);
  } finally {
    f.dispose();
  }
});

test("fixed filters cancel stale streams when pin or archive membership changes", async () => {
  const calls = [];
  const f = advancedSearchHarness({
    ids: ["a", "b"],
    pinned: ["a"],
    fetchImpl: async (url, options) => {
      if (url.includes("op=settings"))
        return Response.json({ ok: true, settings: null });
      const call = {
        ids: JSON.parse(options.body).ids,
        signal: options.signal,
      };
      calls.push(call);
      return new Response(
        new ReadableStream({
          start(sink) {
            call.sink = sink;
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    },
  });
  const frame = (call, value) =>
    call.sink.enqueue(Buffer.from(JSON.stringify(value) + "\n"));
  const hit = { sessionId: "a", match: "body", snippet: "needle" };
  try {
    f.open();
    f.input().props.onChange({ target: { value: "needle" } });
    f.render();
    f.find(
      (n) => n.props.className === "gp-find-filter-toggle",
    ).props.onClick();
    f.render();
    f.nodes(f.find((n) => n.props.id === "gp-find-filters"))
      .find((n) => n.props.type === "checkbox")
      .props.onChange({ target: { checked: true } });
    f.find((n) => n.props.className === "gp-find-archive")
      .children.find((n) => n?.type === "input")
      .props.onChange({ target: { checked: false } });
    f.render();
    await wait(SEARCH_WAIT);
    assert.deepEqual(calls[0].ids, ["a"]);
    frame(calls[0], { items: [hit] });
    await new Promise(setImmediate);
    f.render();
    assert.equal(findRows(f).length, 1);
    f.ws.pinnedSessionIds = ["a", "b"];
    f.render();
    assert.ok(calls[0].signal.aborted);
    assert.equal(
      findRows(f).length,
      0,
      "even a still-qualified old hit disappears",
    );
    await wait(SEARCH_WAIT);
    assert.deepEqual(calls[1].ids, ["a", "b"]);
    frame(calls[0], { ok: true, items: [hit] });
    await new Promise(setImmediate);
    f.list.ids.reverse();
    f.render();
    assert.equal(findRows(f).length, 0);
    assert.equal(
      calls[1].signal.aborted,
      false,
      "reordering is not a scope change",
    );
    f.ws.archivedSessionIds = ["a", "b"];
    f.render();
    assert.ok(calls[1].signal.aborted);
    await wait(SEARCH_WAIT);
    assert.deepEqual(calls[2].ids, []);
    frame(calls[1], { ok: true, items: [hit] });
    frame(calls[2], { ok: true, items: [] });
    await new Promise(setImmediate);
    f.render();
    assert.equal(findRows(f).length, 0);
  } finally {
    f.dispose();
  }
});

test("only automatic index polls continue; failures and manual retries keep same-scope results", async () => {
  const retries = [];
  const hit = { sessionId: "a", match: "body", snippet: "needle" };
  const f = advancedSearchHarness({
    fetchImpl: async (url) => {
      if (url.includes("op=settings"))
        return Response.json({ ok: true, settings: null });
      retries.push(new URL(url, "http://localhost").searchParams.get("retry"));
      if (retries.length === 1)
        return Response.json({
          ok: true,
          state: "building",
          incomplete: true,
          items: [hit],
        });
      if (retries.length === 2)
        return new Response('{"items":[]}\n', {
          headers: { "content-type": "application/x-ndjson" },
        });
      if (retries.length === 3)
        return Response.json({
          ok: true,
          state: "building",
          incomplete: true,
          items: [hit],
        });
      return Response.json({ ok: true, state: "ready", items: [] });
    },
  });
  const retry = () =>
    f.find((n) => n.children.includes("searchRetry")).props.onClick();
  try {
    f.open();
    f.input().props.onChange({ target: { value: "needle" } });
    f.render();
    await wait(SEARCH_WAIT);
    f.render();
    await wait(1250);
    f.render();
    await wait(SEARCH_WAIT);
    f.render();
    assert.deepEqual(retries, [null, "1"]);
    assert.equal(findRows(f).length, 1);
    for (let i = 0; i < 2; i++) {
      retry();
      f.render();
      assert.equal(findRows(f).length, 1);
      await wait(SEARCH_WAIT);
      f.render();
    }
    assert.deepEqual(retries, [null, "1", null, null]);
    assert.equal(
      findRows(f).length,
      0,
      "a successful empty response replaces old results",
    );
  } finally {
    f.dispose();
  }
});

test("a narrowed search posts the qualified ids and an empty list never falls back to all", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url), "http://127.0.0.1");
    calls.push({
      url: target,
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
      headers: options.headers || {},
    });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: "ready",
        items: [],
        truncated: false,
      }),
    };
  };
  const f = advancedSearchHarness({
    fetchImpl,
    ids: ["a", "b", "c"],
    archived: ["b"],
  });
  const flush = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    f.render();
  };
  try {
    for (const id of ["a", "b", "c"]) f.list.byId[id].title = `doc ${id}`;
    f.list.byId.a.title = "match alpha";
    f.list.byId.b.title = "match beta";
    f.list.byId.c.title = "match gamma";
    f.open();
    f.input().props.onChange({ target: { value: "match" } });
    f.render();
    await wait(SEARCH_WAIT);
    await flush();
    const plain = calls
      .filter((call) => call.method === "GET")
      .filter((call) => call.url.searchParams.get("q") === "match")
      .at(-1);
    assert.ok(plain, "an unscoped search keeps the GET route");
    assert.equal(plain.url.searchParams.get("limit"), "50");
    assert.equal(plain.url.searchParams.get("op"), null);
    f.find(
      (node) => node.props.className === "gp-find-filter-toggle",
    ).props.onClick();
    f.render();
    const panel = f.find((node) => node.props.id === "gp-find-filters");
    f.nodes(panel)
      .filter(
        (node) => node.type === "input" && node.props.type === "checkbox",
      )[1]
      .props.onChange({ target: { checked: true } });
    f.render();
    await wait(SEARCH_WAIT);
    await flush();
    const restricted = calls.filter((call) => call.method === "POST").at(-1);
    assert.ok(restricted, "a narrowed search posts before the Host cap");
    assert.equal(restricted.url.searchParams.get("op"), "search");
    assert.deepEqual(restricted.body, { q: "match", limit: 50, ids: ["b"] });
    assert.equal(restricted.headers["X-Global-Pins"], "1");
    assert.equal(restricted.headers["content-type"], "application/json");
    const dateSelect = f
      .nodes(panel)
      .filter((node) => node.type === "select")[2];
    dateSelect.props.onChange({ target: { value: "today" } });
    f.render();
    await wait(SEARCH_WAIT);
    await flush();
    const empty = calls.filter((call) => call.method === "POST").at(-1);
    assert.deepEqual(empty.body.ids, [], "an empty answer stays empty");
    assert.deepEqual(
      findRows(f).map((row) => row.props.key),
      [],
      "no row survives the filters",
    );
    assert.ok(
      f.nodes().some((node) => node.children[0] === "noFilterMatch"),
      "the empty state names the filters",
    );
    f.find((node) => node.props.className === "gp-find-reset").props.onClick();
    f.render();
    await wait(SEARCH_WAIT);
    await flush();
    const restored = calls.filter((call) => call.method === "GET").at(-1);
    assert.equal(restored.url.searchParams.get("q"), "match");
    assert.equal(restored.url.searchParams.get("op"), null);
    // Excluding archived conversations is a narrowing too: the Host must not
    // spend its cap on archived hits that the client would drop.
    f.find((node) => node.props.className === "gp-find-archive")
      .children.find((child) => child?.type === "input")
      .props.onChange({ target: { checked: false } });
    f.render();
    await wait(SEARCH_WAIT);
    await flush();
    const excludeArchived = calls
      .filter((call) => call.method === "POST")
      .at(-1);
    assert.deepEqual(excludeArchived.body.ids, ["a", "c"]);
  } finally {
    f.dispose();
  }
});

test("a missing conversation reports that it is gone instead of an empty preview", async () => {
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url), "http://127.0.0.1");
    if (target.searchParams.get("op") === "context")
      return {
        ok: false,
        status: 404,
        json: async () => ({ ok: false, error: "session not found" }),
      };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: "ready",
        items: [{ sessionId: "a", snippet: "alpha target", match: "body" }],
        truncated: false,
      }),
    };
  };
  const f = advancedSearchHarness({ fetchImpl, ids: ["a"] });
  try {
    f.list.byId.a.title = "Alpha doc";
    f.open();
    f.input().props.onChange({ target: { value: "alpha" } });
    f.render();
    await wait(SEARCH_WAIT);
    await new Promise((resolve) => setImmediate(resolve));
    f.render();
    f.find(
      (node) => node.props.className === "gp-find-context-open",
    ).props.onClick({ stopPropagation() {} });
    f.render();
    await new Promise((resolve) => setImmediate(resolve));
    f.render();
    assert.equal(
      text(f.find((node) => node.props.className === "gp-find-context-status")),
      "contextGone",
    );
  } finally {
    f.dispose();
  }
});

test("context counts matches, not neighbors, and announces incomplete history", async () => {
  const f = advancedSearchHarness({
    t: (key) =>
      key === "searchOpen" ? "Search session titles and messages" : key,
    fetchImpl: async (url) => {
      if (url.includes("op=settings"))
        return Response.json({ ok: true, settings: null });
      if (url.includes("op=context"))
        return Response.json({
          ok: true,
          index: 2,
          total: 1,
          truncated: true,
          incomplete: true,
          messages: [
            { text: "before" },
            { text: "neighbor" },
            { text: "needle", match: true },
          ],
        });
      return Response.json({
        ok: true,
        items: [{ sessionId: "a", match: "body", snippet: "needle" }],
      });
    },
  });
  try {
    f.open();
    f.input().props.onChange({ target: { value: "needle" } });
    f.render();
    await wait(SEARCH_WAIT);
    f.render();
    f.find((n) => n.props.className === "gp-find-context-open").props.onClick({
      stopPropagation() {},
    });
    await new Promise(setImmediate);
    f.render();
    assert.equal(
      text(f.find((n) => n.props.className === "gp-find-context-pos")),
      "1 / 1+",
    );
    assert.ok(f.find((n) => n.children[0]?.endsWith?.(" ↓")).props.disabled);
    assert.equal(
      text(
        f.find(
          (n) =>
            n.props.className === "gp-find-context-status" &&
            n.props.role === "status",
        ),
      ),
      "partialSearch",
    );
  } finally {
    f.dispose();
  }
});

test("match context renders the window, steps, copies and opens the conversation", async () => {
  const calls = [];
  const context = {
    ok: true,
    messages: [
      { seq: 10, role: "user", text: "before" },
      { seq: 11, role: "user", text: "alpha target", match: "exact" },
      { seq: 12, role: "assistant", text: "after" },
    ],
    index: 1,
    total: 2,
    seq: 11,
  };
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url), "http://127.0.0.1");
    calls.push({
      url: target,
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
    });
    if (target.searchParams.get("op") === "context")
      return { ok: true, status: 200, json: async () => context };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: "ready",
        items: [{ sessionId: "a", snippet: "alpha target", match: "body" }],
        truncated: false,
      }),
    };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const f = advancedSearchHarness({ fetchImpl, ids: ["a", "b"] });
  try {
    f.list.byId.a.title = "Alpha doc";
    f.list.byId.b.title = "Beta doc";
    f.open();
    f.input().props.onChange({ target: { value: "alpha" } });
    f.render();
    await wait(SEARCH_WAIT);
    await new Promise((resolve) => setImmediate(resolve));
    f.render();
    f.find(
      (node) => node.props.className === "gp-find-context-open",
    ).props.onClick({ stopPropagation() {} });
    f.render();
    await flush();
    f.render();
    const requested = calls.find(
      (call) => call.url.searchParams.get("op") === "context",
    );
    assert.equal(requested.url.searchParams.get("id"), "a");
    assert.equal(requested.url.searchParams.get("q"), "alpha");
    assert.equal(requested.url.searchParams.get("offset"), "0");
    const messages = () =>
      f
        .nodes()
        .filter((node) => node.props.className === "gp-find-context-msg");
    assert.equal(messages().length, 3);
    assert.equal(messages()[1].props["aria-current"], "true");
    assert.equal(messages()[1].props["data-match"], "true");
    assert.equal(
      text(
        f
          .nodes(messages()[1])
          .find((node) => node.props.className === "gp-find-context-text"),
      ).replace(/\s+/gu, " "),
      "alpha target",
    );
    assert.equal(
      text(f.nodes(messages()[1]).find((node) => node.type === "mark")),
      "alpha",
      "the matched term is highlighted",
    );
    assert.equal(
      text(f.find((node) => node.props.className === "gp-find-context-note")),
      "contextJumpHint",
    );
    f.find(
      (node) =>
        node.props.type === "button" && node.children[0] === "contextNext ↓",
    ).props.onClick();
    f.render();
    await flush();
    f.render();
    assert.deepEqual(
      calls
        .filter((call) => call.url.searchParams.get("op") === "context")
        .map((call) => call.url.searchParams.get("offset")),
      ["0", "1"],
      "next match asks for the following match ordinal",
    );
    await f
      .find(
        (node) =>
          node.props.type === "button" && node.children[0] === "contextCopy",
      )
      .props.onClick();
    assert.deepEqual(f.copied, ["alpha target"]);
    f.find(
      (node) =>
        node.props.type === "button" && node.children[0] === "contextJump",
    ).props.onClick();
    f.render();
    assert.deepEqual(f.openCalls, ["a"], "the conversation opens");
    assert.equal(
      f.nodes().some((node) => node.type === "dialog"),
      false,
      "the palette closes",
    );
  } finally {
    f.dispose();
  }
});

test("opening a message search hit loads history, scrolls to the node and marks it", async () => {
  const element = {
    isConnected: true,
    hidden: false,
    parentElement: null,
    attrs: new Map(),
    scrolled: 0,
    scrollIntoView() {
      this.scrolled += 1;
    },
    hasAttribute(name) {
      return this.attrs.has(name);
    },
    setAttribute(name, value) {
      this.attrs.set(name, value);
    },
    removeAttribute(name) {
      this.attrs.delete(name);
    },
  };
  const root = {
    hidden: false,
    getAttribute: (name) => (name === "data-conversation-session" ? "g" : null),
    querySelector: (selector) => (selector.includes("u1") ? element : null),
    hasAttribute: () => false,
  };
  element.parentElement = root;
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) =>
      selector === "[data-conversation-session]" ? [root] : [],
    createElement: () => ({ setAttribute() {}, textContent: "" }),
    head: { append() {} },
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  const f = setup({
    ids: ["a", "g"],
    pinned: [],
    search: async () => ({
      state: "ready",
      items: [
        {
          sessionId: "g",
          snippet: "alpha target",
          match: "body",
          seq: 11,
        },
      ],
      truncated: false,
    }),
    document,
    chatSnapshot: () => ({
      nodes: [
        { key: "u1", kind: "user", visibility: "visible", data: { seq: 11 } },
      ],
    }),
    loadThrough: async (id, seq) => {
      assert.deepEqual(f.openCalls, ["g"], "loaded history after opening");
    },
  });
  try {
    openFind(f);
    findInput(f).props.onChange({ target: { value: "alpha" } });
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    const row = f.find((n) => n.props.className === "gp-find-row");
    row.props.onClick();
    await wait(180);
    f.render();
    assert.deepEqual(f.openCalls, ["g"]);
    assert.deepEqual(f.loadThroughCalls, [["g", 11]]);
    assert.ok(f.snapshotCalls.length >= 1, "chat snapshot was queried");
    assert.equal(element.scrolled, 1, "target message scrolled into view");
    assert.equal(element.attrs.get("data-gp-find-target"), "true");
    assert.equal(
      f.nodes().some((n) => n.type === "dialog"),
      false,
      "palette closed after the hit opened",
    );
  } finally {
    f.dispose();
  }
});

function typeSearch(f, value) {
  findInput(f).props.onChange({ target: { value } });
  f.render();
}
function resultKey(f, key) {
  findDialog(f).props.onKeyDown({
    key,
    target: { tagName: "INPUT", type: findInput(f).props.type },
    preventDefault() {},
  });
  f.render();
}
const activeResult = (f) =>
  findRows(f).find((n) => n.props["aria-selected"])?.props.key;

test("navigation: ID prefix uses local summaries, prioritizes exact IDs, and excludes subagents", () => {
  const ids = ["abcdef12", "abcdef", "abcdef34", "name"];
  const f = setup({ ids, pinned: [] });
  try {
    for (const id of ids) f.list.byId[id].title = "other";
    f.list.byId.name.title = "abcdef";
    f.list.byId.abcdef34.origin = "subagent";
    openFind(f);
    typeSearch(f, "ABCDE");
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["name"],
    );
    typeSearch(f, "ABCDEF");
    assert.deepEqual(
      findRows(f).map((n) => n.props.key),
      ["abcdef", "abcdef12", "name"],
    );
    assert.ok(
      f.nodes(findRows(f)[0]).some((n) => n.children.includes("searchId")),
    );
  } finally {
    f.dispose();
  }
});

test("navigation: local matches past 50 are reachable via button and keyboard", () => {
  const ids = Array.from({ length: 106 }, (_, i) => `row-${i}`);
  const f = setup({ ids, pinned: [] });
  try {
    for (const id of ids) f.list.byId[id].title = "match";
    openFind(f);
    typeSearch(f, "match");
    assert.equal(findRows(f).length, 50);
    f.find((n) => n.children.includes("searchNext")).props.onClick();
    f.render();
    assert.equal(findRows(f).length, 100);
    assert.equal(activeResult(f), ids[50]);
    for (let i = 0; i < 6; i++) resultKey(f, "PageDown");
    assert.equal(activeResult(f), ids.at(-1));
    assert.equal(findRows(f).length, 106);
    resultKey(f, "PageUp");
    assert.equal(activeResult(f), ids[95]);
    typeSearch(f, "mat");
    assert.equal(findRows(f).length, 50);
    assert.equal(activeResult(f), ids[0]);
  } finally {
    f.dispose();
  }
});

test("navigation: late result insertion keeps the chosen session rather than the old index", async () => {
  const f = setup({
    ids: ["a", "b", "c"],
    pinned: [],
    search: async () => ({
      items: [{ sessionId: "c", match: "title", hits: 0 }],
    }),
  });
  try {
    f.list.byId.a.title = "other";
    f.ws.items[0].title = "needle";
    openFind(f);
    typeSearch(f, "needle");
    resultKey(f, "ArrowDown");
    const selected = activeResult(f);
    assert.equal(selected, "b");
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.equal(activeResult(f), selected);
    assert.equal(
      findInput(f).props["aria-activedescendant"],
      "gp-find-option-2",
    );
    resultKey(f, "Enter");
    assert.deepEqual(f.openCalls, [selected]);
  } finally {
    f.dispose();
  }
});

test("navigation: filter selects own Enter and arrows; tab keyboard focus follows selection", () => {
  const f = setup();
  try {
    openFind(f);
    typeSearch(f, "Workspace");
    for (const key of ["ArrowDown", "Enter", "PageDown"])
      findDialog(f).props.onKeyDown({
        key,
        target: { tagName: "SELECT" },
        preventDefault: () => assert.fail("select intercepted"),
      });
    assert.deepEqual(f.openCalls, []);
    let focused = -1;
    const tabs = () =>
      f.nodes(findDialog(f)).filter((n) => n.props.role === "tab");
    for (const [key, index] of [
      ["End", 3],
      ["ArrowRight", 0],
      ["ArrowLeft", 3],
      ["Home", 0],
    ]) {
      f.nodes(findDialog(f))
        .find((n) => n.props.role === "tablist")
        .props.onKeyDown({
          key,
          preventDefault() {},
          currentTarget: {
            querySelectorAll: () =>
              tabs().map((_, i) => ({ focus: () => (focused = i) })),
          },
        });
      f.render();
      assert.equal(focused, index);
      assert.equal(tabs()[index].props.tabIndex, 0);
    }
  } finally {
    f.dispose();
  }
});

test("navigation: closing or replacing a restore intent prevents a stale jump and shares in-flight work", async () => {
  let done;
  const f = setup({
    ids: ["old", "other"],
    pinned: [],
    archived: ["old"],
    restore: () => new Promise((resolve) => (done = resolve)),
  });
  try {
    openFind(f);
    typeSearch(f, "old");
    resultKey(f, "Enter");
    await settle(f);
    findDialog(f).props.onCancel({ preventDefault() {} });
    f.render();
    openFind(f);
    typeSearch(f, "old");
    resultKey(f, "Enter");
    await settle(f);
    assert.deepEqual(f.restoreCalls, ["old"]);
    typeSearch(f, "other");
    resultKey(f, "Enter");
    done();
    await settle(f);
    assert.deepEqual(f.openCalls, ["other"]);
  } finally {
    f.dispose();
  }
});

test("navigation: retry a failed message query without retyping", async () => {
  let calls = 0;
  const f = setup({
    search: async () =>
      ++calls === 1
        ? { ok: false, error: "offline" }
        : { items: [{ sessionId: "a", snippet: "needle" }] },
  });
  try {
    openFind(f);
    typeSearch(f, "needle");
    await wait(SEARCH_WAIT);
    await settle(f);
    f.find((n) => n.children.includes("searchRetry")).props.onClick();
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.equal(activeResult(f), "a");
    assert.deepEqual(
      f.searchCalls.map((x) => x.query),
      ["needle", "needle"],
    );
  } finally {
    f.dispose();
  }
});

test("navigation: switching scope hides stale errors even before the next search effect", async () => {
  const f = setup({ search: async () => ({ ok: false, error: "offline" }) });
  try {
    openFind(f);
    typeSearch(f, "needle");
    await wait(SEARCH_WAIT);
    await settle(f);
    const canRetry = () =>
      f.nodes().some((node) => node.children.includes("searchRetry"));
    assert.ok(canRetry());
    const scope = f
      .find((node) => node.props.className === "gp-find-archive")
      .children.find((child) => child?.type === "input");
    scope.props.onChange({ target: { checked: !scope.props.checked } });
    f.render(() => assert.equal(canRetry(), false));
    assert.equal(canRetry(), false);
  } finally {
    f.dispose();
  }
});

test("navigation: polling retains partial body hits only within the same scope", async () => {
  const f = setup({
    search: async () => ({
      state: "building",
      items: [{ sessionId: "a", snippet: "needle" }],
    }),
  });
  try {
    openFind(f);
    typeSearch(f, "needle");
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.equal(activeResult(f), "a");
    await wait(1250);
    f.render();
    assert.equal(activeResult(f), "a");
    typeSearch(f, "different");
    assert.equal(findRows(f).length, 0);
  } finally {
    f.dispose();
  }
});

const pinKey = (f, id, key) => {
  f.nodes(f.row(id))
    .find((n) => n.props.className === "gp-title")
    .props.onKeyDown({
      key,
      altKey: true,
      preventDefault() {},
      stopPropagation() {},
    });
  f.render();
};
test("navigation: grouped pin moves preserve interleaved members and repeated fold changes compose", () => {
  const ids = ["a", "b", "c"];
  const f = setup({ ids, pinned: ids });
  try {
    f.external({
      ...f.saved(),
      view: "custom",
      groups: ["one", "two"],
      memberships: { a: "one", b: "two", c: "one" },
    });
    pinKey(f, "c", "ArrowUp");
    assert.deepEqual(f.saved().orders.pins, ["c", "b", "a"]);
    pinKey(f, "c", "ArrowUp");
    assert.deepEqual(f.saved().orders.pins, ["c", "b", "a"]);
    const buckets = f.nodes().filter((n) => n.props.className === "gp-bucket");
    assert.equal(buckets.length, 2);
    for (const n of buckets) n.props.onClick();
    f.render();
    assert.deepEqual(f.saved().fold, {
      "custom:one": true,
      "custom:two": true,
    });
  } finally {
    f.dispose();
  }
});

test("navigation: hybrid keyboard reorder never fixes a neighboring recent pin", () => {
  const ids = ["a", "b", "c"];
  const f = setup({ ids, pinned: ids });
  try {
    f.external({ ...f.saved(), mode: "hybrid", locked: ["a", "b"] });
    pinKey(f, "a", "ArrowDown");
    assert.deepEqual(f.saved().locked, ["b", "a"]);
    pinKey(f, "a", "ArrowDown");
    pinKey(f, "c", "ArrowUp");
    assert.deepEqual(f.saved().locked, ["b", "a"]);
  } finally {
    f.dispose();
  }
});

test("navigation: recent calendar and workday windows both exclude tomorrow", () => {
  const f = setup({ ids: ["a", "b"], pinned: [] });
  try {
    f.list.byId.a.updatedAt = Date.now();
    const tomorrow = new Date();
    tomorrow.setHours(24, 0, 0, 0);
    f.list.byId.b.updatedAt = +tomorrow;
    f.tab("recent");
    for (const recentWorkdays of [false, true]) {
      f.external({ ...f.saved(), recentWorkdays });
      const recent = f.find((n) => n.props.className === "gp-group gp-recent");
      assert.deepEqual(
        f
          .nodes(recent)
          .filter((n) => n.props.className === "gp-row")
          .map((n) => n.props["data-session"]),
        ["a"],
      );
    }
  } finally {
    f.dispose();
  }
});

for (const [action, index] of [
  ["ArrowDown", 1],
  ["PageDown", 10],
  ["searchNext", 50],
]) {
  test(`restore race: ${action} supersedes navigation but not restoration`, async () => {
    let finish;
    const ids = Array.from({ length: 51 }, (_, i) => `item-${i}`);
    const f = setup({
      ids,
      pinned: [],
      archived: [ids[0]],
      restore: () => new Promise((resolve) => (finish = resolve)),
    });
    try {
      for (const id of ids) f.list.byId[id].title = "match";
      openFind(f);
      typeSearch(f, "match");
      resultKey(f, "Enter");
      await settle(f);
      if (action === "searchNext") {
        f.find((n) => n.children.includes(action)).props.onClick();
        f.render();
      } else resultKey(f, action);
      assert.equal(activeResult(f), ids[index]);
      finish();
      await settle(f);
      assert.deepEqual(f.restoreCalls, [ids[0]]);
      assert.deepEqual(f.ws.archivedSessionIds, []);
      assert.deepEqual(f.openCalls, []);
      assert.equal(activeResult(f), ids[index]);
      assert.ok(!f.nodes().some((n) => n.children.includes("searchRestoring")));
      resultKey(f, "Enter");
      assert.deepEqual(f.openCalls, [ids[index]]);
    } finally {
      f.dispose();
    }
  });
}

test("restore race: failed restore and failed content search retain independent errors and retry", async () => {
  let calls = 0;
  const f = setup({
    ids: ["old"],
    pinned: [],
    archived: ["old"],
    search: async () =>
      ++calls === 1 ? { ok: false, error: "offline" } : { items: [] },
    restore: async () => {
      throw Error("restore rejected");
    },
  });
  try {
    openFind(f);
    typeSearch(f, "old");
    await wait(SEARCH_WAIT);
    await settle(f);
    findRows(f)[0].props.onClick();
    await settle(f);
    const hasStatus = (message) =>
      f
        .nodes()
        .some((n) => n.props.role === "status" && n.children.includes(message));
    assert.ok(hasStatus("restoreFailed: restore rejected"));
    assert.ok(hasStatus("searchFailed: offline"));
    f.find((n) => n.children.includes("searchRetry")).props.onClick();
    f.render();
    await wait(SEARCH_WAIT);
    await settle(f);
    assert.equal(calls, 2);
    assert.ok(!hasStatus("searchFailed: offline"));
    assert.ok(hasStatus("restoreFailed: restore rejected"));
    assert.deepEqual(f.restoreCalls, ["old"]);
    assert.deepEqual(f.openCalls, []);
  } finally {
    f.dispose();
  }
});
