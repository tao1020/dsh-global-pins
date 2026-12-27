import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// The conversation header keeps a find bar for the open conversation only. It
// searches the rendered transcript, paints matches with the CSS Custom
// Highlight API, and pages older history through the Host session API. This
// harness mounts only that header component.
function setup(session) {
  let plugin, header, messages, headerApi;
  const hooks = [],
    effects = [],
    dispatched = [];
  let cursor = 0,
    dirty = false,
    keyListener = null;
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
  vm.runInNewContext(
    fs.readFileSync(new URL("../client.js", import.meta.url), "utf8"),
    {
      window: {
        __ModuleLoader__: {
          load(entry) {
            plugin = entry.factory(() => React);
          },
        },
        dispatchEvent: (event) => {
          dispatched.push(event.type);
          return true;
        },
        addEventListener: (event, fn) => {
          if (event === "keydown") keyListener = fn;
        },
        removeEventListener: (event) => {
          if (event === "keydown") keyListener = null;
        },
      },
      document: {
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => ({
          setAttribute() {},
          textContent: "",
        }),
        head: { append() {} },
        createTreeWalker: () => ({ nextNode: () => null }),
        createRange: () => ({ setStart() {}, setEnd() {} }),
      },
      NodeFilter: { SHOW_TEXT: 4 },
      CSS: { highlights: new Map() },
      Highlight: class {
        constructor(...ranges) {
          this.ranges = ranges;
        }
      },
      Event: class {
        constructor(type) {
          this.type = type;
        }
      },
      localStorage: { getItem: () => null, setItem() {} },
      AbortController,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (fn) => fn(),
    },
  );
  plugin.apply({
    sessions: { binding: () => (session ? { session } : undefined) },
    effect: (fn) => fn(),
    locale: {
      register: (_ns, values) => {
        messages = values;
        return () => {};
      },
    },
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, fn) => {
        if (options.name === "conversation.session.header.utilities") {
          header = fn;
          headerApi = options.inject();
        }
        return () => {};
      },
    },
  });
  assert.ok(header, "header slot must be registered");
  const props = {
    sessionId: "s1",
    t: (key) => messages.en[key] ?? key,
    api: headerApi.api,
  };
  let tree;
  function render() {
    let count = 0;
    do {
      assert.ok(count++ < 20, "hook effects must settle");
      dirty = false;
      cursor = 0;
      tree = header(props);
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  const nodes = (node = tree) =>
    !node || typeof node !== "object"
      ? []
      : [node, ...node.children.flatMap((child) => nodes(child))];
  const find = (pred) => {
    const node = nodes().find(pred);
    assert.ok(node, "expected node");
    return node;
  };
  render();
  return {
    find,
    render,
    nodes,
    messages: messages.en,
    test: plugin.test,
    api: headerApi.api,
    dispatched: () => [...dispatched],
    clickOpen() {
      find((n) => n.props.className === "gp-find-open").props.onClick();
      render();
    },
    press(init) {
      keyListener?.({ preventDefault() {}, stopPropagation() {}, ...init });
      render();
    },
  };
}

test("the header carries one in-conversation find button", () => {
  const f = setup();
  const buttons = f.nodes().filter((n) => n.props.className === "gp-find-open");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].props["aria-label"], f.messages.findOpen);
  assert.equal(buttons[0].props["aria-expanded"], false);
  assert.equal(
    f.nodes().some((n) => n.props.role === "dialog"),
    false,
    "the bar starts closed",
  );
});

test("unrendered matches load through the exact seq and expose navigation failures", async () => {
  const calls = [];
  const f = setup({
    loadThrough: async (seq) => {
      calls.push(seq);
      throw new Error("history");
    },
  });
  f.api.within = async (id, query) => {
    assert.deepEqual([id, query], ["s1", "older"]);
    return { complete: true, items: [{ seq: 0 }, { seq: 7 }] };
  };
  f.api.chatSnapshot = () => null;
  f.clickOpen();
  f.find((n) => n.type === "input").props.onChange({
    currentTarget: { value: "older" },
  });
  f.render();
  await new Promise((resolve) => setTimeout(resolve, 200));
  f.render();
  assert.equal(
    f.find((n) => n.props.role === "status").children[0],
    f.messages.locateFailed,
  );
  f.find((n) => n.props.title === f.messages.findNext).props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(calls, [0, 7]);
  f.press({ key: "Escape" });
});

test("closing find aborts pending native history and ignores late hits", async () => {
  const f = setup();
  let signal, finish;
  f.api.within = (id, query, token) => {
    signal = token;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  f.clickOpen();
  f.find((n) => n.type === "input").props.onChange({
    currentTarget: { value: "later" },
  });
  f.render();
  await new Promise((resolve) => setTimeout(resolve, 200));
  f.press({ key: "Escape" });
  assert.ok(signal.aborted);
  finish({ items: [{ seq: 3 }] });
  await new Promise(setImmediate);
  f.clickOpen();
  assert.equal(
    f.find((n) => n.props.className === "gp-local-find-count").children[0],
    f.messages.findNone,
  );
  f.press({ key: "Escape" });
});

test("the find button opens the local bar and Escape closes it", () => {
  const f = setup();
  f.clickOpen();
  const button = f.find((n) => n.props.className === "gp-find-open");
  assert.equal(button.props["aria-expanded"], true);
  const panel = f.find((n) => n.props.className === "gp-local-find");
  assert.equal(panel.props.role, "dialog");
  const count = f.find((n) => n.props.className === "gp-local-find-count");
  assert.equal(count.children[0], f.messages.findNone);
  f.press({ key: "Escape" });
  assert.equal(
    f.nodes().some((n) => n.props.className === "gp-local-find"),
    false,
  );
  assert.equal(f.dispatched().length, 0, "the global palette is not involved");
});

test("find matching counts matches and cycles between previous and next", () => {
  const f = setup();
  assert.deepEqual(
    [...f.test.findMatches("Hello hello world", "hello")],
    [0, 6],
  );
  assert.deepEqual([...f.test.findMatches("aaaa", "aa")], [0, 2]);
  assert.deepEqual([...f.test.findMatches("abc", "")], []);
  assert.equal(f.test.stepMatch(0, 3, -1), 2);
  assert.equal(f.test.stepMatch(2, 3, 1), 0);
  assert.equal(f.test.stepMatch(5, 0, 1), 0);
  for (const key of ["findPlaceholder", "findMore", "findLoading", "findHint"])
    assert.ok(f.messages[key], `${key} must be localized`);
});

test("alpha.2 history failures are not empty history; legacy loadOlder remains supported", async () => {
  const loadOlder = async () => {};
  for (const [session, failed] of [
    [undefined, true],
    [{ loadOlder, getSnapshot: () => ({ historyLoadStatus: "error" }) }, true],
    [{ loadOlder }, false],
  ]) {
    const f = setup(session);
    f.clickOpen();
    await f
      .find((n) => n.children.includes(f.messages.findMore))
      .props.onClick();
    f.render();
    assert.equal(
      f.find((n) => n.props.role === "status").children[0],
      failed ? f.messages.findFailed : f.messages.findMoreNone,
    );
  }
});

test("an older history load cannot update a reopened find bar", async () => {
  let resolve,
    calls = 0;
  const f = setup({
    loadOlder: () => {
      calls++;
      return new Promise((done) => (resolve = done));
    },
  });
  f.clickOpen();
  const click = f.find((n) => n.children.includes(f.messages.findMore)).props
    .onClick;
  const task = click();
  await click();
  f.render();
  assert.equal(calls, 1);
  assert.equal(
    f.find((n) => n.children.includes(f.messages.findMore)).props.disabled,
    true,
  );
  f.press({ key: "Escape" });
  f.clickOpen();
  resolve();
  await task;
  f.render();
  assert.ok(!f.nodes().some((n) => n.props.role === "status"));
});
