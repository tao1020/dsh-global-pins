import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// The conversation header no longer owns a search of its own. It renders one
// button that asks the sidebar palette to open, so the plugin has exactly one
// search surface: the Host-backed global index. This harness mounts only that
// header component, so it needs nothing beyond a dispatchEvent to observe.
function setup() {
  let plugin, header, messages;
  const hooks = [],
    effects = [],
    dispatched = [];
  let cursor = 0,
    dirty = false;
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
      },
      Event: class {
        constructor(type) {
          this.type = type;
        }
      },
      localStorage: { getItem: () => null, setItem() {} },
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (fn) => fn(),
    },
  );
  plugin.apply({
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
        if (options.name === "conversation.session.header.utilities")
          header = fn;
        return () => {};
      },
    },
  });
  assert.ok(header, "header slot must be registered");
  const props = {
    sessionId: "s1",
    t: (key) => messages.en[key] ?? key,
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
    nodes,
    messages: messages.en,
    test: plugin.test,
    dispatched: () => [...dispatched],
    clickOpen() {
      find((n) => n.props.className === "gp-find-open").props.onClick();
      render();
    },
  };
}

test("the header carries one search button and no local find bar", () => {
  const f = setup();
  const buttons = f.nodes().filter((n) => n.props.className === "gp-find-open");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].props["aria-label"], f.messages.searchOpen);
  assert.equal(buttons[0].props.title, f.messages.searchOpen);
  assert.equal(
    f.nodes().some((n) => n.props.role === "dialog"),
    false,
    "no panel of its own",
  );
});

test("clicking the header button asks the sidebar palette to open", () => {
  const f = setup();
  f.clickOpen();
  assert.deepEqual(f.dispatched(), ["global-pins:search-open"]);
});

test("the transcript search helpers are gone from the test surface", () => {
  const f = setup();
  assert.equal(f.test.findMatches, undefined);
  assert.equal(f.test.stepMatch, undefined);
  for (const key of [
    "findPlaceholder",
    "findMore",
    "findLoading",
    "findMoreNone",
    "findFailed",
    "findHint",
    "findOpen",
  ])
    assert.equal(f.messages[key], undefined, `${key} must be unused`);
});
