import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionSearchIndex,
  collectSessionSearchText,
  fallbackTitle,
  queryTerms,
  searchCacheDir,
  snippetAround,
} from "../search.js";

function user(text, kind = "user", time = 10, seq) {
  return {
    type: "user/message",
    time,
    ...(seq === undefined ? {} : { seq }),
    data: { role: "user", content: [{ type: "text", text }], source: { kind } },
  };
}

function assistant(text, time = 20, blockType = "text", seq) {
  return {
    type: "assistant/message",
    time,
    ...(seq === undefined ? {} : { seq }),
    data: {
      message: { role: "assistant", content: [{ type: blockType, text }] },
    },
  };
}

function titled(text, time = 5) {
  return { type: "session/title", time, data: { title: text } };
}

function toolCall(name, args, time = 25) {
  return { type: "tool/call", time, data: { name, arguments: args } };
}

function fakePersistence(sessions, options = {}) {
  const stats = { opens: [], reads: [] };
  let listFailures = options.listFailures ?? 0;
  let readFailures = options.readFailures ?? 0;
  const persistence = {
    stats,
    failNextRead() {
      readFailures += 1;
    },
    async list() {
      if (listFailures > 0) {
        listFailures -= 1;
        throw new Error("list failed");
      }
      return [...sessions.values()].map((session) =>
        jsonlSnapshot(session, options.jsonlShape),
      );
    },
    async open(id) {
      stats.opens.push(id);
      const session = sessions.get(id);
      if (!session) throw new Error(`no such session: ${id}`);
      return {
        async read(offset = 0) {
          stats.reads.push([id, offset]);
          if (readFailures > 0) {
            readFailures -= 1;
            throw new Error("read failed");
          }
          return { events: session.events.slice(offset) };
        },
        async close() {},
      };
    },
  };
  return persistence;
}

function jsonlSnapshot(session, jsonlShape) {
  const header = {
    version: 4,
    id: session.id,
    createdAt: session.createdAt ?? 1,
    cwd: session.cwd,
    isSeeded: false,
    ...(session.origin ? { origin: session.origin } : {}),
  };
  if (jsonlShape) {
    // The real JSONL backend reports header/revision/sizeBytes only.
    return {
      header,
      revision: session.revision ?? "",
      sizeBytes: session.bytes ?? 0,
    };
  }
  return {
    header,
    revision: session.revision ?? "0",
    eventCount: session.events.length,
    ...(session.bytes !== undefined ? { sizeBytes: session.bytes } : {}),
  };
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "global-pins-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function recordPath(dir, id) {
  return join(
    dir,
    "sessions",
    `${Buffer.from(id, "utf8").toString("base64url")}.json`,
  );
}

function exists(path) {
  return stat(path).then(
    () => true,
    () => false,
  );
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

test("never indexes tool calls or their arguments", () => {
  const result = collectSessionSearchText([
    user("please rebuild the ui"),
    toolCall("Bash", '{"command":"rm -rf ./build --secret-token"}'),
    {
      type: "tool/result",
      time: 26,
      data: {
        message: { content: [{ type: "text", text: "web dev server ready" }] },
      },
    },
  ]);
  assert.doesNotMatch(result.text, /Bash/);
  assert.doesNotMatch(result.text, /secret-token/);
  assert.doesNotMatch(result.text, /rm -rf/);
  assert.doesNotMatch(result.text, /web dev server ready/, "results stay out");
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

test("cache directory is profile-scoped and user-private by default", () => {
  assert.equal(
    searchCacheDir({ DSH_PROFILE_DIR: "/p/desktop" }),
    "/p/desktop/cache/global-pins-search",
  );
  assert.equal(
    searchCacheDir({ DSH_PROFILE_DIR: "/p/desktop", DSH_HOME: "/x" }),
    "/p/desktop/cache/global-pins-search",
    "an explicit profile directory wins",
  );
  assert.equal(
    searchCacheDir({ DSH_HOME: "/custom/home" }),
    "/custom/home/cache/global-pins-search",
    "the fallback honors DSH_HOME",
  );
  assert.match(
    searchCacheDir({ DSH_PROFILE_DIR: "  " }),
    /cache\/global-pins-search$/,
  );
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
  session.revision = "1";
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
  session.revision = "1";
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
  assert.equal(byTitle.items[0].match, "title");
  assert.equal(byTitle.items[0].snippet, "", "nothing in the body to quote");
  assert.equal(index.search("Deploy 闲聊").total, 1, "terms may split");
  assert.equal(index.search("deploy 不存在").total, 0);
});

test("reports where the query matched", async () => {
  const sessions = new Map([
    [
      "both",
      {
        id: "both",
        cwd: "/w",
        events: [titled("Deploy TKE"), user("deploy tke tonight")],
      },
    ],
    [
      "body",
      {
        id: "body",
        cwd: "/w",
        events: [titled("闲聊"), user("Deploy TKE tonight")],
      },
    ],
    [
      "title",
      {
        id: "title",
        cwd: "/w",
        events: [titled("Deploy TKE"), user("闲聊内容")],
      },
    ],
    [
      "mixed",
      {
        id: "mixed",
        cwd: "/w",
        events: [titled("海悦花园"), user("Deploy TKE tonight")],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const deploy = index.search("deploy tke");
  assert.equal(deploy.total, 4);
  const matches = Object.fromEntries(
    deploy.items.map((item) => [item.sessionId, item.match]),
  );
  assert.deepEqual(matches, {
    both: "both",
    body: "body",
    title: "title",
    mixed: "body",
  });

  const mixed = index.search("海悦 tke");
  assert.equal(mixed.total, 1);
  assert.equal(mixed.items[0].sessionId, "mixed");
  assert.equal(mixed.items[0].match, "mixed");
});

test("ranks a phrase above a newer loose match", async () => {
  const sessions = new Map([
    [
      "loose",
      {
        id: "loose",
        cwd: "/w",
        events: [user("deploy the tke cluster", "user", 100)],
      },
    ],
    [
      "phrase",
      {
        id: "phrase",
        cwd: "/w",
        events: [user("deploy tke cluster", "user", 10)],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("deploy tke");
  assert.deepEqual(
    result.items.map((item) => item.sessionId),
    ["phrase", "loose"],
  );
});

test("ranks a tighter term window above a newer scattered match", async () => {
  const sessions = new Map([
    [
      "scattered",
      {
        id: "scattered",
        cwd: "/w",
        events: [user("alpha xxxxxxxxxxxxxx beta", "user", 100)],
      },
    ],
    [
      "tight",
      { id: "tight", cwd: "/w", events: [user("alpha x beta", "user", 10)] },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("alpha beta");
  assert.deepEqual(
    result.items.map((item) => item.sessionId),
    ["tight", "scattered"],
  );
});

test("quotes the tightest window that covers every term", async () => {
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/w",
        events: [
          user(
            `intro ${"filler ".repeat(20)}alpha then beta ${"tail ".repeat(20)}`,
          ),
        ],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("alpha beta");
  assert.equal(result.total, 1);
  assert.match(result.items[0].snippet, /alpha then beta/);
});

test("hot start reuses the persisted index without reading any log", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/w",
        events: [titled("海悦花园"), user("今天去了海悦花园吃饭")],
      },
    ],
  ]);
  const cold = fakePersistence(sessions);
  const first = new SessionSearchIndex(cold, { dir });
  await first.refresh();
  assert.deepEqual(cold.stats.opens, ["s1"]);

  const warm = fakePersistence(sessions);
  const second = new SessionSearchIndex(warm, { dir });
  await second.refresh();
  assert.deepEqual(warm.stats.opens, [], "a hot start must not reopen logs");
  assert.equal(second.search("海悦花园").total, 1);
  assert.equal(second.search("海悦花园").items[0].match, "both");
});

test("a warm start reads only the appended events and persists them", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    cwd: "/w",
    events: [user("first message")],
  };
  const sessions = new Map([["s1", session]]);
  const cold = fakePersistence(sessions);
  await new SessionSearchIndex(cold, { dir }).refresh();
  assert.deepEqual(cold.stats.reads, [["s1", 0]]);

  session.events.push(assistant("second message about 索引"));
  session.revision = "1";

  const warm = fakePersistence(sessions);
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(warm.stats.reads, [["s1", 1]], "only the delta is read");
  assert.equal(index.search("second").total, 1);

  const reloaded = fakePersistence(sessions);
  const third = new SessionSearchIndex(reloaded, { dir });
  await third.refresh();
  assert.deepEqual(reloaded.stats.opens, []);
  assert.equal(third.search("索引").total, 1);
});

test("deleting a session removes its cache record", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("keep me")] }],
    ["s2", { id: "s2", cwd: "/w", events: [user("delete me")] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions), { dir });
  await index.refresh();
  assert.equal(await exists(recordPath(dir, "s2")), true);

  sessions.delete("s2");
  await index.refresh();
  assert.equal(await exists(recordPath(dir, "s2")), false);
  assert.equal(index.search("delete").total, 0);
  assert.equal(index.search("keep").total, 1);

  const names = await readdir(join(dir, "sessions"));
  assert.deepEqual(names, [`${Buffer.from("s1").toString("base64url")}.json`]);
});

test("a corrupt cache record is discarded and rebuilt from the log", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("rebuild me 重建")] }],
  ]);
  const cold = fakePersistence(sessions);
  await new SessionSearchIndex(cold, { dir }).refresh();
  const path = recordPath(dir, "s1");
  assert.equal(await exists(path), true);

  await writeFile(path, "{not json at all");
  const warm = fakePersistence(sessions);
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(warm.stats.opens, ["s1"], "the corrupt entry is re-read");
  assert.equal(index.search("重建").total, 1);
  const rewritten = JSON.parse(await readFile(path, "utf8"));
  assert.equal(rewritten.id, "s1");
  assert.equal(rewritten.v, 3);
});

test("a stale cache record for a different session identity is rebuilt", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", createdAt: 1, cwd: "/w", events: [user("old body")] }],
  ]);
  await new SessionSearchIndex(fakePersistence(sessions), { dir }).refresh();

  // Same id, new immutable header identity: the cached text must not be reused.
  sessions.get("s1").createdAt = 2;
  sessions.get("s1").events = [user("new body")];
  const warm = fakePersistence(sessions);
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(warm.stats.opens, ["s1"]);
  assert.equal(index.search("new").total, 1);
  assert.equal(index.search("old").total, 0);
});

test("cache records are private to the user", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("private text")] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions), { dir });
  await index.refresh();
  if (process.platform === "win32") return;
  const dirMode = (await stat(join(dir, "sessions"))).mode & 0o777;
  const fileMode = (await stat(recordPath(dir, "s1"))).mode & 0o777;
  assert.equal(dirMode, 0o700);
  assert.equal(fileMode, 0o600);
});

test("a failed list pass does not wedge later refreshes", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("recover me")] }],
  ]);
  const persistence = fakePersistence(sessions, { listFailures: 1 });
  const index = new SessionSearchIndex(persistence, { dir });
  await index.refresh();
  assert.notEqual(index.state.error, "");
  assert.equal(index.search("recover").total, 0);

  await index.refresh();
  assert.equal(index.state.error, "");
  assert.equal(index.state.phase, "ready");
  assert.equal(index.search("recover").total, 1);
});

test("a failed read never advances the consumed count or writes a record", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("first message")] }],
  ]);
  const persistence = fakePersistence(sessions, { readFailures: 1 });
  const index = new SessionSearchIndex(persistence, { dir });
  await index.refresh();
  assert.deepEqual(persistence.stats.reads, [["s1", 0]]);
  assert.equal(index.search("first").total, 0);
  assert.equal(await exists(recordPath(dir, "s1")), false);

  await index.refresh();
  assert.deepEqual(
    persistence.stats.reads,
    [
      ["s1", 0],
      ["s1", 0],
    ],
    "the retry starts from the same offset",
  );
  assert.equal(index.search("first").total, 1);
});

test("a memory-only index still works and writes nothing", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("volatile")] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("volatile").total, 1);
  assert.deepEqual(await readdir(dir), []);
});

test("a read-only cache directory degrades to memory without failing", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const dir = await tempDir(t);
  await chmod(dir, 0o500);
  t.after(() => chmod(dir, 0o700).catch(() => {}));
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("still searchable")] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions), {
    dir: join(dir, "nested", "cache"),
  });
  await index.refresh();
  assert.equal(index.search("still searchable").total, 1);
  assert.notEqual(index.state.error, "");
});

test("a cached record stays unsearchable until list() confirms it", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("cached secret body")] }],
  ]);
  await new SessionSearchIndex(fakePersistence(sessions), { dir }).refresh();

  const failing = fakePersistence(sessions, { listFailures: 1 });
  const index = new SessionSearchIndex(failing, { dir });
  await index.refresh();
  assert.equal(
    index.search("secret").total,
    0,
    "a failed list must not publish unverified cache text",
  );
  assert.notEqual(index.state.error, "");

  await index.refresh();
  assert.equal(index.search("secret").total, 1);
});

test("a deleted session's cached record never surfaces", async (t) => {
  const dir = await tempDir(t);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("gone but cached")] }],
  ]);
  await new SessionSearchIndex(fakePersistence(sessions), { dir }).refresh();

  const index = new SessionSearchIndex(fakePersistence(new Map()), { dir });
  await index.refresh();
  assert.equal(index.search("gone").total, 0);
  assert.equal(await exists(recordPath(dir, "s1")), false);
});

test("an in-process revision change with the same event count rebuilds", async () => {
  const session = { id: "s1", cwd: "/w", events: [user("alpha")] };
  const sessions = new Map([["s1", session]]);
  const persistence = fakePersistence(sessions);
  const index = new SessionSearchIndex(persistence);
  await index.refresh();
  assert.equal(index.search("alpha").total, 1);

  session.events = [user("beta")];
  session.revision = "1";
  await index.refresh();
  assert.equal(index.search("beta").total, 1);
  assert.equal(index.search("alpha").total, 0);
  assert.deepEqual(
    persistence.stats.reads,
    [
      ["s1", 0],
      ["s1", 0],
    ],
    "the same length with a new revision is re-read from the start",
  );
});

test("a failed append does not claim the revision and retries the delta", async () => {
  const session = { id: "s1", cwd: "/w", events: [user("first message")] };
  const sessions = new Map([["s1", session]]);
  const persistence = fakePersistence(sessions);
  const index = new SessionSearchIndex(persistence);
  await index.refresh();

  session.events.push(assistant("late secret"));
  session.revision = "1";
  persistence.failNextRead();
  await index.refresh();
  assert.equal(index.search("late").total, 0);

  await index.refresh();
  assert.equal(index.search("late").total, 1);
  assert.deepEqual(
    persistence.stats.reads,
    [
      ["s1", 0],
      ["s1", 1],
      ["s1", 1],
    ],
    "the retry still starts from the last good count",
  );
});

test("the stored cwd follows append and rebuild", async () => {
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/one",
    events: [user("first message")],
  };
  const sessions = new Map([["s1", session]]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("first").items[0].cwd, "/one");

  session.cwd = "/two";
  session.events.push(assistant("second message"));
  session.revision = "1";
  await index.refresh();
  assert.equal(index.search("first").items[0].cwd, "/two");

  session.cwd = "/three";
  session.createdAt = 2;
  session.revision = "2";
  await index.refresh();
  assert.equal(index.search("first").items[0].cwd, "/three");
});

test("a cancelled pass neither evicts published sessions nor stays building", async () => {
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user("one body")] }],
    ["s2", { id: "s2", cwd: "/w", events: [user("two body")] }],
  ]);
  const persistence = fakePersistence(sessions);
  const index = new SessionSearchIndex(persistence);
  await index.refresh();

  // The first read of the next pass cancels the pass before s2 is visited.
  const first = sessions.get("s1");
  first.events.push(assistant("one more"));
  first.revision = "1";
  const controller = new AbortController();
  const open = persistence.open.bind(persistence);
  persistence.open = async (id) => {
    controller.abort();
    return open(id);
  };
  await index.refresh(controller.signal);
  assert.equal(index.state.phase, "ready", "a cancelled pass still settles");
  assert.equal(index.search("one").total, 1);
  assert.equal(
    index.search("two").total,
    1,
    "a partial pass must not evict a session it never visited",
  );

  persistence.open = open;
  await index.refresh();
  assert.equal(index.state.phase, "ready");
  assert.equal(index.search("two").total, 1);
});

test("a far-apart match quotes both ends within the snippet cap", async () => {
  const gap = "x".repeat(500_000);
  const sessions = new Map([
    ["s1", { id: "s1", cwd: "/w", events: [user(`alpha${gap}beta`)] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const hit = index.search("alpha beta").items[0];
  assert.ok(hit, "the conversation matches");
  assert.ok(
    hit.snippet.length < 600,
    `snippet must stay capped, got ${hit.snippet.length}`,
  );
  assert.match(hit.snippet, /alpha/);
  assert.match(hit.snippet, /beta/);
  assert.match(hit.snippet, /…/);
});

test("a snippet never splits a surrogate pair at its end", () => {
  const text = `${"a".repeat(90)}😀tail`;
  const snippet = snippetAround(text, 0, 1);
  assert.match(snippet, /😀/);
  assert.doesNotMatch(
    snippet,
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u,
    "no dangling high surrogate",
  );
});

test("a JSONL snapshot without eventCount reuses its revision every pass", async () => {
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    revision: "100:200:400:300:400",
    events: [user("alpha body")],
  };
  const sessions = new Map([["s1", session]]);
  const persistence = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(persistence);
  await index.refresh();
  assert.deepEqual(persistence.stats.opens, ["s1"]);

  await index.refresh();
  assert.deepEqual(
    persistence.stats.opens,
    ["s1"],
    "an unchanged revision must not reopen the log on the next pass",
  );
  assert.equal(index.search("alpha").total, 1);
});

test("a JSONL cache survives a restart without reading any log", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    revision: "100:200:400:300:400",
    events: [titled("Stored title"), user("persisted body")],
  };
  const sessions = new Map([["s1", session]]);
  await new SessionSearchIndex(
    fakePersistence(sessions, { jsonlShape: true }),
    { dir },
  ).refresh();

  const warm = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(
    warm.stats.opens,
    [],
    "the durable revision identifies the same stored file",
  );
  assert.equal(index.search("persisted").total, 1);
});

test("a JSONL cache appends only the growth on the same stored file", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    revision: "100:200:400:300:400",
    events: [user("first body")],
  };
  const sessions = new Map([["s1", session]]);
  await new SessionSearchIndex(
    fakePersistence(sessions, { jsonlShape: true }),
    { dir },
  ).refresh();

  session.events.push(assistant("grown body"));
  session.bytes = 460;
  session.revision = "100:200:460:500:600";
  const warm = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(
    warm.stats.reads,
    [["s1", 1]],
    "only the events past the consumed count are read",
  );
  assert.equal(index.search("grown").total, 1);
});

test("a same-length JSONL rewrite is not trusted across a restart", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    revision: "100:200:400:300:400",
    events: [user("alpha body")],
  };
  const sessions = new Map([["s1", session]]);
  await new SessionSearchIndex(
    fakePersistence(sessions, { jsonlShape: true }),
    { dir },
  ).refresh();

  session.events = [user("beta body")];
  session.bytes = 400;
  session.revision = "100:200:400:900:1000";
  const warm = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(
    warm.stats.reads,
    [["s1", 0]],
    "the same size with a new revision is a rewrite, not an append",
  );
  assert.equal(index.search("beta").total, 1);
  assert.equal(index.search("alpha").total, 0);
});

test("a JSONL revision from another stored file is rebuilt, never appended", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    revision: "100:200:400:300:400",
    events: [user("original body")],
  };
  const sessions = new Map([["s1", session]]);
  await new SessionSearchIndex(
    fakePersistence(sessions, { jsonlShape: true }),
    { dir },
  ).refresh();

  session.events = [user("different file")];
  session.bytes = 300;
  session.revision = "777:888:300:300:400";
  const warm = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(
    warm.stats.reads,
    [["s1", 0]],
    "a different dev:ino is another store, so the cached prefix is unusable",
  );
  assert.equal(index.search("different").total, 1);
  assert.equal(index.search("original").total, 0);
});

test("an unreliable JSONL fingerprint is rebuilt instead of reused", async (t) => {
  const dir = await tempDir(t);
  const session = {
    id: "s1",
    createdAt: 1,
    cwd: "/w",
    bytes: 400,
    events: [user("unverified body")],
  };
  const sessions = new Map([["s1", session]]);
  await new SessionSearchIndex(
    fakePersistence(sessions, { jsonlShape: true }),
    { dir },
  ).refresh();

  const warm = fakePersistence(sessions, { jsonlShape: true });
  const index = new SessionSearchIndex(warm, { dir });
  await index.refresh();
  assert.deepEqual(
    warm.stats.reads,
    [["s1", 0]],
    "the same size and createdAt without a durable revision is not reusable",
  );
  assert.equal(index.search("unverified").total, 1);
});

test("cache load keeps another process's fresh temporary file", async (t) => {
  const dir = await tempDir(t);
  const sessionsDir = join(dir, "sessions");
  await mkdir(sessionsDir, { recursive: true });
  const fresh = join(sessionsDir, ".fresh.json.tmp");
  const stale = join(sessionsDir, ".stale.json.tmp");
  await writeFile(fresh, "in progress");
  await writeFile(stale, "crashed");
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(stale, twoHoursAgo, twoHoursAgo);

  const index = new SessionSearchIndex(fakePersistence(new Map()), { dir });
  await index.refresh();
  assert.equal(await exists(fresh), true, "a fresh temp file may be mid-write");
  assert.equal(await exists(stale), false, "an old temp file is reclaimed");
});

test("a later successful refresh clears a stale cache error", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const dir = await tempDir(t);
  await chmod(dir, 0o500);
  t.after(() => chmod(dir, 0o700).catch(() => {}));
  const cacheDir = join(dir, "nested");
  const index = new SessionSearchIndex(fakePersistence(new Map()), {
    dir: cacheDir,
  });
  await index.refresh();
  assert.notEqual(index.state.error, "");

  await chmod(dir, 0o700);
  await index.refresh();
  assert.equal(
    index.state.error,
    "",
    "a pass that can use the cache again drops the old complaint",
  );
});

test("preview returns the latest user round with every following assistant text", async () => {
  const events = [
    user("first question", "user", 10, 0),
    assistant("first answer", 20, "text", 1),
    user("latest question", "user", 30, 2),
    assistant("part one", 40, "text", 3),
    assistant("part two", 50, "text", 4),
  ];
  const session = { id: "s1", cwd: "/w", events };
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", session]])),
  );
  await index.refresh();
  assert.deepEqual(index.preview("s1"), {
    user: "latest question",
    assistant: "part one\npart two",
  });
  assert.equal(index.preview("missing"), null);
});

test("preview falls back to the last assistant text and caps its size", async () => {
  const long = "x".repeat(6000);
  const events = [
    assistant("only answer", 20, "text", 0),
    user(long, "user", 30, 1),
    assistant(long, 40, "text", 2),
  ];
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", { id: "s1", cwd: "/w", events }]])),
  );
  await index.refresh();
  const preview = index.preview("s1");
  assert.equal(preview.user.length, 4000);
  assert.equal(preview.assistant.length, 4000);
  assert.match(preview.user, /…$/);

  const noUser = new SessionSearchIndex(
    fakePersistence(
      new Map([
        [
          "s2",
          { id: "s2", cwd: "/w", events: [assistant("only", 5, "text", 0)] },
        ],
      ]),
    ),
  );
  await noUser.refresh();
  assert.deepEqual(noUser.preview("s2"), { user: "", assistant: "only" });
});

test("context returns a plus/minus five window around the selected match", async () => {
  const events = [];
  for (let i = 0; i < 13; i += 1) {
    const text = i === 6 ? `message ${i} needle` : `message ${i}`;
    events.push(
      i % 2 === 0
        ? user(text, "user", 10 + i, i)
        : assistant(text, 10 + i, "text", i),
    );
  }
  const session = { id: "s1", cwd: "/w", events };
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", session]])),
  );
  await index.refresh();
  const context = index.context("s1", "needle");
  assert.equal(context.total, 1);
  assert.equal(context.index, 5, "the hit sits in the middle of the window");
  assert.equal(context.seq, 6);
  assert.equal(context.messages.length, 11);
  assert.deepEqual(
    context.messages.map((message) => message.seq),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
  assert.deepEqual(
    context.messages.filter((message) => message.match !== null),
    [{ seq: 6, role: "user", text: "message 6 needle", match: "exact" }],
  );

  events[10].data.content[0].text = "message 10 needle";
  events[2].data.content[0].text = "message 2 needle";
  session.revision = "1";
  await index.refresh();
  const second = index.context("s1", "needle", 1);
  assert.equal(second.total, 3);
  assert.equal(second.seq, 6, "offset selects the second matching message");
  const last = index.context("s1", "needle", 99);
  assert.equal(last.seq, 10, "an out-of-range offset clamps to the last match");
  assert.equal(last.index, 5);
});

test("context has empty and unknown-session results", async () => {
  const index = new SessionSearchIndex(
    fakePersistence(
      new Map([
        ["s1", { id: "s1", cwd: "/w", events: [user("alpha", "user", 1, 0)] }],
      ]),
    ),
  );
  await index.refresh();
  assert.deepEqual(index.context("s1", "  "), {
    messages: [],
    index: -1,
    total: 0,
    seq: -1,
  });
  assert.deepEqual(index.context("s1", "nothing"), {
    messages: [],
    index: -1,
    total: 0,
    seq: -1,
  });
  assert.equal(index.context("missing", "alpha"), null);
});

test("search applies a filter before the limit", async () => {
  const sessions = new Map([
    ["a", { id: "a", cwd: "/a", events: [user("shared topic a", "user", 10)] }],
    ["b", { id: "b", cwd: "/b", events: [user("shared topic b", "user", 20)] }],
    ["c", { id: "c", cwd: "/b", events: [user("shared topic c", "user", 30)] }],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  assert.equal(index.search("shared").total, 3);

  const byCwd = index.search("shared", 10, { filter: { cwd: "/b" } });
  assert.equal(byCwd.total, 2);
  assert.deepEqual(
    byCwd.items.map((item) => item.sessionId),
    ["c", "b"],
  );
  const limited = index.search("shared", 1, { filter: { cwd: "/b" } });
  assert.equal(limited.total, 2, "total counts the filtered matches");
  assert.equal(limited.items.length, 1);
  assert.equal(limited.truncated, true);
  assert.deepEqual(
    index
      .search("shared", 10, { filter: { sessionIds: ["a"] } })
      .items.map((item) => item.sessionId),
    ["a"],
  );
  assert.equal(
    index.search("shared", 10, { filter: { sessionIds: [] } }).total,
    0,
  );
});

test("pinyin initials find CJK titles and messages", async () => {
  const events = [
    titled("海悦花园之行"),
    user("今天去了海悦花园吃饭", "user", 10, 1),
  ];
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", { id: "s1", cwd: "/w", events }]])),
  );
  await index.refresh();
  const hit = index.search("hyhy");
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].tier, "pinyin");
  assert.equal(hit.items[0].sessionId, "s1");
  assert.equal(hit.items[0].match, "both");
  assert.equal(index.search("海悦花园").items[0].tier, "exact");

  const context = index.context("s1", "hyhy");
  assert.equal(context.total, 1);
  assert.equal(context.messages[context.index].match, "pinyin");
});

test("pinyin hits append after exact hits and mixed queries work", async () => {
  const sessions = new Map([
    [
      "cjk",
      {
        id: "cjk",
        cwd: "/w",
        events: [titled("海悦花园"), user("今天去了海悦花园", "user", 10)],
      },
    ],
    [
      "literal",
      {
        id: "literal",
        cwd: "/w",
        events: [user("hyhy appears literally", "user", 20)],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();
  const result = index.search("hyhy");
  assert.equal(result.total, 2);
  assert.deepEqual(
    result.items.map((item) => [item.sessionId, item.tier]),
    [
      ["literal", "exact"],
      ["cjk", "pinyin"],
    ],
    "an exact hit always comes before a pinyin hit, even if newer",
  );

  const mixed = new SessionSearchIndex(
    fakePersistence(
      new Map([
        [
          "mixed",
          {
            id: "mixed",
            cwd: "/w",
            events: [
              titled("海悦花园 TKE"),
              user("Deploy TKE tonight", "user", 5),
            ],
          },
        ],
      ]),
    ),
  );
  await mixed.refresh();
  const both = mixed.search("hyhy tke");
  assert.equal(both.total, 1);
  assert.equal(both.items[0].tier, "pinyin");
});

test("typos match only when nothing exact or pinyin exists", async () => {
  const sessions = new Map([
    [
      "s1",
      {
        id: "s1",
        cwd: "/w",
        events: [user("deploy the cluster tonight", "user", 10)],
      },
    ],
    [
      "s2",
      {
        id: "s2",
        cwd: "/w",
        events: [user("海悦花园的晚餐", "user", 20)],
      },
    ],
  ]);
  const index = new SessionSearchIndex(fakePersistence(sessions));
  await index.refresh();

  const ascii = index.search("deploi");
  assert.equal(ascii.total, 1);
  assert.equal(ascii.items[0].tier, "fuzzy");
  assert.equal(
    index.search("deploy").items[0].tier,
    "exact",
    "an exact query never falls back to typos",
  );

  const cjk = index.search("海悦花圆");
  assert.equal(cjk.total, 1);
  assert.equal(cjk.items[0].tier, "fuzzy");
  assert.equal(index.search("海悦花圆", 20, { fuzzy: false }).total, 0);
});

test("search quotes the matched message and exposes its seq", async () => {
  const events = [
    user("alpha question", "user", 10, 0),
    assistant("the needle lives here", 20, "text", 1),
  ];
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", { id: "s1", cwd: "/w", events }]])),
  );
  await index.refresh();
  const hit = index.search("needle").items[0];
  assert.equal(hit.seq, 1, "the assistant message's event seq");
  assert.match(hit.snippet, /the needle lives here/);
});

test("context clips a huge message", async () => {
  const long = `${"a".repeat(2000)}needle${"b".repeat(2000)}`;
  const index = new SessionSearchIndex(
    fakePersistence(
      new Map([
        ["s1", { id: "s1", cwd: "/w", events: [user(long, "user", 1, 0)] }],
      ]),
    ),
  );
  await index.refresh();
  const context = index.context("s1", "needle");
  assert.equal(context.messages.length, 1);
  assert.ok(context.messages[0].text.length <= 4000);
  assert.match(context.messages[0].text, /needle/);
});

test("context and snippets centre a hit beyond the clip window", async () => {
  const text = `${"a".repeat(10000)} needle ${"b".repeat(10000)}`;
  const index = new SessionSearchIndex(
    fakePersistence(
      new Map([
        ["s1", { id: "s1", cwd: "/w", events: [user(text, "user", 1, 0)] }],
      ]),
    ),
  );
  await index.refresh();
  const context = index.context("s1", "needle");
  assert.equal(context.messages.length, 1);
  assert.ok(context.messages[0].text.length <= 4000);
  assert.match(context.messages[0].text, /needle/);
  assert.match(index.search("needle").items[0].snippet, /needle/);
});

test("pinyin and typo snippets centre on a late match", async () => {
  const cjkText = `${"x".repeat(5000)}海悦花园`;
  const cjk = new SessionSearchIndex(
    fakePersistence(
      new Map([
        [
          "cjk",
          { id: "cjk", cwd: "/w", events: [user(cjkText, "user", 1, 0)] },
        ],
      ]),
    ),
  );
  await cjk.refresh();
  const pinyin = cjk.search("hyhy").items[0];
  assert.match(pinyin.snippet, /海悦花园/);
  const context = cjk.context("cjk", "hyhy");
  assert.match(context.messages[context.index].text, /海悦花园/);

  const typoText = `${"x".repeat(5000)} deploy now`;
  const typo = new SessionSearchIndex(
    fakePersistence(
      new Map([
        [
          "typo",
          { id: "typo", cwd: "/w", events: [user(typoText, "user", 1, 0)] },
        ],
      ]),
    ),
  );
  await typo.refresh();
  assert.match(typo.search("deploi").items[0].snippet, /deploy/);
});

test("seq is the real event sequence, and no match keeps the -1 contract", async () => {
  const events = [
    user("question", "user", 10, 100),
    assistant("answer with needle", 20, "text", 101),
  ];
  const index = new SessionSearchIndex(
    fakePersistence(new Map([["s1", { id: "s1", cwd: "/w", events }]])),
  );
  await index.refresh();
  assert.equal(index.search("needle").items[0].seq, 101);
  assert.equal(index.context("s1", "needle").seq, 101);
  assert.deepEqual(index.context("s1", "absent"), {
    messages: [],
    index: -1,
    total: 0,
    seq: -1,
  });
});
