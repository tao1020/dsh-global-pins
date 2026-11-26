import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// The find seat lives in the conversation header, outside the sidebar tree the
// other browser test exercises, so it gets its own tiny harness: same module
// bundle, minimal React, and only the DOM globals the header touches at rest.
function setup() {
  let plugin, header, headerApi, messages;
  const hooks = [],
    effects = [];
  let cursor = 0,
    dirty = false,
    onKey = null;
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
        addEventListener: (event, fn) => {
          if (event === "keydown") onKey = fn;
        },
        removeEventListener() {
          onKey = null;
        },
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
  const maybe = (pred) => nodes().find(pred);
  const find = (pred) => {
    const node = nodes().find(pred);
    assert.ok(node, "expected node");
    return node;
  };
  render();
  return {
    render,
    find,
    maybe,
    listening: () => Boolean(onKey),
    press(init) {
      onKey({ preventDefault() {}, stopPropagation() {}, ...init });
      render();
    },
    messages: messages.en,
    clickOpen() {
      find((n) => n.props.className === "gp-find-open").props.onClick();
      render();
    },
  };
}

test("find button mounts in the conversation header", () => {
  const f = setup();
  const button = f.find((n) => n.props.className === "gp-find-open");
  assert.equal(button.props["aria-label"], f.messages.findOpen);
  assert.equal(button.props["aria-expanded"], false);
});

test("find button opens a panel, then Escape closes it", () => {
  const f = setup();
  f.clickOpen();
  const button = f.find((n) => n.props.className === "gp-find-open");
  assert.equal(button.props["aria-expanded"], true);
  const panel = f.find((n) => n.props.className === "gp-findbar");
  assert.equal(panel.props.role, "dialog");
  const field = panel.children.find((c) => c?.type === "input");
  assert.equal(field.props.placeholder, f.messages.findPlaceholder);
  assert.equal(
    panel.children.find((c) => c?.props?.className === "gp-find-count")
      .children[0],
    f.messages.findNone,
  );
  const [prev, next] = panel.children.filter(
    (c) =>
      c?.props?.["aria-label"] === f.messages.findPrev ||
      c?.props?.["aria-label"] === f.messages.findNext,
  );
  assert.equal(prev.props.disabled, true);
  assert.equal(next.props.disabled, true);
  assert.ok(f.listening(), "escape handler must be bound");
  f.press({ key: "Escape" });
  assert.equal(
    f.find((n) => n.props.className === "gp-find-open").props["aria-expanded"],
    false,
  );
  assert.equal(
    f.maybe((n) => n.props.className === "gp-findbar"),
    undefined,
  );
});

test("Cmd+F opens the find panel instead of the browser find bar", () => {
  const f = setup();
  let prevented = 0;
  f.press({ key: "f", metaKey: true, preventDefault: () => prevented++ });
  assert.equal(prevented, 1, "the chord must not fall through");
  assert.equal(
    f.find((n) => n.props.className === "gp-find-open").props["aria-expanded"],
    true,
  );
});
