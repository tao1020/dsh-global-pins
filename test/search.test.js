import test from "node:test";
import assert from "node:assert/strict";
import {
  SessionSearchIndex,
  collectSessionSearchText,
  fallbackTitle,
  queryTerms,
  snippetAround,
} from "../search.js";

function user(text, kind = "user", time = 10) {
  return {
    type: "user/message",
    time,
    data: { role: "user", content: [{ type: "text", text }], source: { kind } },
  };
}

function assistant(text, time = 20, blockType = "text") {
  return {
    type: "assistant/message",
    time,
    data: {
      message: { role: "assistant", content: [{ type: blockType, text }] },
    },
  };
}

function titled(text, time = 5) {
  return { type: "session/title", time, data: { title: text } };
}

function fakePersistence(sessions) {
  return {
    async list() {
      return [...sessions.values()].map((session) => ({
        header: {
          version: 4,
          id: session.id,
          createdAt: 1,
          cwd: session.cwd,
          isSeeded: false,
          ...(session.origin ? { origin: session.origin } : {}),
        },
        revision: `${session.revision ?? 0}:${session.events.length}`,
        eventCount: session.events.length,
      }));
    },
    async open(id) {
      const session = sessions.get(id);
      if (!session) throw new Error(`no such session: ${id}`);
      return {
        async read(offset = 0) {
          return { events: session.events.slice(offset) };
        },
        async close() {},
      };
    },
  };
}

test("collects authored user text, assistant text, title and newest time", () => {
  const result = collectSessionSearchText([
    titled("海悦花园之行"),
    user("今天去了海悦花园吃饭", "user", 30),
    user("2026-12-05T10:00:00+08:00", "time-context", 31),
    assistant("Deploy to the TKE cluster", 40),
    assistant("internal plan tokens", 41, "reasoning"),
  ]);
  assert.equal(result.title, "海悦花园之行");
  assert.equal(result.updatedAt, 41);
  assert.match(result.text, /海悦花园吃饭/);
  assert.match(result.text, /Deploy to the TKE cluster/);
  assert.doesNotMatch(result.text, /2026-12-05T10:00:00/);
  assert.doesNotMatch(result.text, /internal plan tokens/);
});

test("keeps the last title event and tolerates empty input", () => {
  assert.equal(
    collectSessionSearchText([titled("old"), titled("new")]).title,
    "new",
  );
  assert.deepEqual(collectSessionSearchText(null), {
    title: null,
    text: "",
    updatedAt: 0,
  });
});

test("derives a readable title when the session never set one", () => {
  assert.equal(fallbackTitle("  hello \n world  "), "hello world");
  assert.equal(fallbackTitle(""), "");
  assert.ok(fallbackTitle("x".repeat(80)).length <= 41);
});

test("query terms are lowercased, deduped and capped", () => {
  assert.deepEqual(queryTerms("  HeLLo   World \0"), ["hello", "world"]);
  assert.deepEqual(queryTerms(""), []);
  assert.deepEqual(queryTerms("a b c d e f g"), ["a", "b", "c", "d", "e"]);
  assert.equal(queryTerms("x".repeat(500))[0].length, 200);
});

test("snippet keeps the match and marks clipped text", () => {
  const text = `${"a".repeat(200)}MATCH${"b".repeat(200)}`;
  const snippet = snippetAround(text, 200, 5);
  assert.match(snippet, /^…/);
  assert.match(snippet, /MATCH/);
  assert.match(snippet, /…$/);
  assert.equal(snippetAround("", 0, 1), "");
});

test("indexes stored conversations and matches CJK and ASCII substrings", async () => {
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/Users/tao/code/clinic",
        events: [
          titled("海悦花园"),
          user("今天去了海悦花园吃饭，味道不错"),
          assistant("Deploy to the TKE cluster tonight"),
        ],
      },
    ],
    [
      "s2",
      {
        id: "s2",
        cwd: "/Users/tao/code/other",
        events: [user("nothing relevant here")],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.state.phase, "ready");
  assert.equal(index.state.indexed, 2);

  const chinese = index.search("海悦花园");
  assert.equal(chinese.total, 1);
  assert.equal(chinese.items[0].sessionId, "s1");
  assert.equal(chinese.items[0].title, "海悦花园");
  assert.match(chinese.items[0].snippet, /海悦花园/);

  assert.equal(index.search("tKe").total, 1);
  assert.equal(index.search("TKE cluster").total, 1);
  assert.equal(index.search("tke 花园").total, 1, "terms may sit apart");
  assert.equal(index.search("tke 不存在的词").total, 0);
  assert.equal(index.search("   ").total, 0);
});

test("appends new events without re-reading the whole log", async () => {
  const session = { id: "s1", cwd: "/w", events: [user("first message")] };
  const sessions = new Map([["s1", session]]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("first").total, 1);
  assert.equal(index.search("second").total, 0);

  session.events.push(assistant("second message about 索引"));
  session.revision = 1;
  await index.refresh();
  assert.equal(index.search("second").total, 1);
  assert.equal(index.search("first").total, 1);
  assert.equal(index.search("索引").total, 1);
  assert.equal(index.search("second").items[0].hits, 1);
});

test("rewrites an entry when the stored log shrinks", async () => {
  const session = {
    id: "s1",
    cwd: "/w",
    events: [user("alpha"), assistant("beta")],
  };
  const sessions = new Map([["s1", session]]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("beta").total, 1);

  session.events = [user("alpha")];
  session.revision = 1;
  await index.refresh();
  assert.equal(index.search("beta").total, 0);
  assert.equal(index.search("alpha").total, 1);
});

test("drops deleted sessions and skips subagent sessions", async () => {
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("keep me")] }],
    ["s2", { id: "s2", cwd: "/w", events: [user("delete me")] }],
    [
      "s3",
      { id: "s3", cwd: "/w", origin: "subagent", events: [user("child work")] },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("child").total, 0);
  assert.equal(index.state.indexed, 2);

  sessions.delete("s2");
  await index.refresh();
  assert.equal(index.search("delete").total, 0);
  assert.equal(index.search("keep").total, 1);
});

test("returns newest conversations first and honours the limit", async () => {
  const sessions = new Map();
  for (let i = 0; i < 5; i += 1) {
    sessions.set(`s${i}`, {
      id: `s${i}`,
      cwd: "/w",
      events: [user(`shared topic ${i}`, "user", 100 + i)],
    });
  }
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("shared topic", 2);
  assert.equal(result.total, 5);
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.items.map((item) => item.sessionId),
    ["s4", "s3"],
  );
});

function toolCall(name, args, time = 25) {
  return { type: "tool/call", time, data: { name, arguments: args } };
}

test("indexes the tool calls a session made", () => {
  const result = collectSessionSearchText([
    user("please rebuild the ui"),
    toolCall("Bash", '{"command":"pnpm run dev:web"}'),
    {
      type: "tool/result",
      time: 26,
      data: {
        message: { content: [{ type: "text", text: "web dev server ready" }] },
      },
    },
  ]);
  assert.match(result.text, /Bash/);
  assert.match(result.text, /pnpm run dev:web/);
  assert.doesNotMatch(result.text, /web dev server ready/, "results stay out");
});

test("keeps only the head of a tool call's arguments", () => {
  const tail = "unique-tail-token";
  const text = collectSessionSearchText([
    toolCall("Bash", JSON.stringify({ command: "x".repeat(5000) + tail })),
  ]).text;
  assert.ok(text.length < 500);
  assert.equal(text.includes("unique-tail-token"), false);
});

test("a session matches on its title even when the body never repeats it", async () => {
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/w",
        events: [titled("Deploy Notes"), user("闲聊内容")],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const byTitle = index.search("deploy");
  assert.equal(byTitle.total, 1);
  assert.equal(byTitle.items[0].sessionId, "s1");
  assert.equal(byTitle.items[0].snippet, "", "nothing in the body to quote");
  assert.equal(index.search("Deploy 闲聊").total, 1, "terms may split");
  assert.equal(index.search("deploy 不存在").total, 0);
});

test("tool call arguments count as hits with their own snippet", async () => {
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/w",
        events: [
          user("run it"),
          toolCall("Bash", '{"command":"git push origin main"}'),
        ],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("git push");
  assert.equal(result.total, 1);
  assert.match(result.items[0].snippet, /git push origin main/);
});
