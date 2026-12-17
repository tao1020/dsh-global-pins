import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
let plugin;
vm.runInNewContext(
  fs.readFileSync(new URL("../client.js", import.meta.url), "utf8"),
  {
    window: {
      __ModuleLoader__: {
        load: (entry) => {
          plugin = entry.factory((name) => {
            assert.equal(name, "react");
            return { createElement() {} };
          });
        },
      },
    },
  },
);
const {
  reconcile,
  reconcilePins,
  move,
  recent,
  clean,
  partition,
  dayKey,
  isoDay,
  isWorkday,
  recentWindowStart,
  withinRecentDays,
  normalizeSearch,
  compactSearch,
  includesAllTerms,
  titleRelevance,
  searchMatchFlags,
  chatNodeKeyForSeq,
} = plugin.test;
test("new pins prepend; unpin then repin regains first place", () => {
  assert.deepEqual(plain(reconcilePins(["new", "a", "b"], ["b", "a"])), [
    "new",
    "b",
    "a",
  ]);
  const unpinned = reconcilePins(["b"], ["a", "b"]);
  assert.deepEqual(plain(reconcilePins(["a", "b"], unpinned)), ["a", "b"]);
});
test("global pins partition across workspaces without changing membership", () => {
  const w1 = ["a", "b"],
    w2 = ["c", "d"];
  const pins = ["c", "a"];
  assert.deepEqual(plain(partition([...w1, ...w2], pins, []).pinned), [
    "a",
    "c",
  ]);
  assert.deepEqual(plain(partition(w1, pins, []).ordinary), ["b"]);
  assert.deepEqual(plain(partition(w2, pins, []).ordinary), ["d"]);
  assert.deepEqual(plain(partition(w1, ["c"], []).ordinary), w1);
  assert.deepEqual(w1, ["a", "b"]);
});
test("archived pins excluded from global and returned to archived group", () =>
  assert.deepEqual(plain(partition(["a", "b"], ["a"], ["a"])), {
    pinned: [],
    ordinary: ["a", "b"],
  }));
const plain = (x) => JSON.parse(JSON.stringify(x));
test("complete manual order retains archived and hidden members", () =>
  assert.deepEqual(
    plain(reconcile(["a", "b", "hidden", "c"], ["c", "hidden", "a"])),
    ["c", "hidden", "a", "b"],
  ));
test("reconcile removes stale IDs and duplicate rows", () =>
  assert.deepEqual(plain(reconcile(["a", "b", "a"], ["gone", "a", "a"])), [
    "a",
    "b",
  ]));
test("drag moves before target and preserves hidden order", () =>
  assert.deepEqual(plain(move(["a", "hidden", "b", "c"], "c", "a")), [
    "c",
    "a",
    "hidden",
    "b",
  ]));
test("drag appends and rejects missing source/self", () => {
  assert.deepEqual(plain(move(["a", "b"], "a")), ["b", "a"]);
  assert.deepEqual(plain(move(["a", "b"], "gone", "a")), ["a", "b"]);
  assert.deepEqual(plain(move(["a", "b"], "a", "a")), ["a", "b"]);
});
test("recent deterministic timestamp then ID", () =>
  assert.deepEqual(
    plain(
      recent(["z", "b", "a"], {
        a: { updatedAt: 9 },
        b: { updatedAt: 9 },
        z: { updatedAt: 1 },
      }),
    ),
    ["a", "b", "z"],
  ));
test("inputs never mutated", () => {
  const ids = ["b", "a"];
  recent(ids, {});
  move(ids, "a", "b");
  reconcile(ids, ["a"]);
  assert.deepEqual(ids, ["b", "a"]);
});
test("invalid preferences sanitized", () => {
  assert.equal(clean(null).mode, "recent");
  assert.equal(clean(null).tab, "pins");
  assert.equal(clean({ tab: "recent" }).tab, "recent");
  assert.equal(clean({ tab: "archived" }).tab, "pins");
  assert.deepEqual(
    plain(clean({ mode: "evil", orders: { bad: [3], ok: ["a"] } })),
    { mode: "recent", tab: "pins", orders: { ok: ["a"] } },
  );
});
test("packaged metadata and runtime exports exist", () => {
  const root = new URL("../", import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(new URL("package.json", root)));
  for (const file of [
    "index.js",
    "client.js",
    "cordis.patch.yml",
    "locale/en.json",
    "locale/zh.json",
    "icon.svg",
  ])
    assert.ok(fs.statSync(new URL(file, root)).isFile());
  assert.equal(pkg.dsh.client.platform, "web");
  for (const locale of ["en", "zh"])
    assert.ok(
      JSON.parse(fs.readFileSync(new URL(`locale/${locale}.json`, root))).meta
        .description,
    );
});

test("dayKey buckets timestamps by the local calendar day", () => {
  const early = new Date(2026, 10, 11, 0, 5).getTime();
  const late = new Date(2026, 10, 11, 23, 55).getTime();
  const nextDay = new Date(2026, 10, 12, 0, 5).getTime();
  assert.equal(dayKey(early), dayKey(late));
  assert.notEqual(dayKey(late), dayKey(nextDay));
});

test("weekends are rest days unless make-up workday is declared", () => {
  const saturday = new Date(2026, 11, 5);
  const sunday = new Date(2026, 11, 6);
  const monday = new Date(2026, 11, 7);
  assert.equal(isoDay(saturday.getTime()), "2026-12-05");
  assert.equal(isWorkday(saturday, {}), false);
  assert.equal(isWorkday(sunday, {}), false);
  assert.equal(isWorkday(monday, {}), true);
  assert.equal(isWorkday(saturday, { makeups: new Set(["2026-12-05"]) }), true);
  assert.equal(isWorkday(monday, { holidays: new Set(["2026-12-07"]) }), false);
});

test("the recent window counts three working days back from today", () => {
  const wednesday = new Date(2026, 11, 2);
  assert.equal(
    isoDay(recentWindowStart(wednesday, 3, {}).getTime()),
    "2026-11-30",
  );
  const sunday = new Date(2026, 11, 6);
  assert.equal(
    isoDay(recentWindowStart(sunday, 3, {}).getTime()),
    "2026-12-02",
  );
});

test("holidays stretch the window and make-up workdays shorten it", () => {
  const wednesday = new Date(2026, 11, 2);
  assert.equal(
    isoDay(
      recentWindowStart(wednesday, 3, {
        holidays: new Set(["2026-11-30"]),
      }).getTime(),
    ),
    "2026-11-27",
  );
  const sunday = new Date(2026, 11, 6);
  assert.equal(
    isoDay(
      recentWindowStart(sunday, 3, {
        makeups: new Set(["2026-12-05"]),
      }).getTime(),
    ),
    "2026-12-03",
  );
});

test("the working-day window includes today's sessions and stops at its start", () => {
  const wednesday = new Date(2026, 11, 2, 15, 0, 0);
  const start = recentWindowStart(wednesday, 3, {});
  assert.equal(withinRecentDays(wednesday.getTime(), "2026-12-2", 3), true);
  assert.equal(withinRecentDays(start.getTime(), "2026-12-2", 3), true);
  assert.equal(withinRecentDays(start.getTime() - 1000, "2026-12-2", 3), false);
});

test("search folding ignores case, width, spacing and punctuation", () => {
  assert.equal(compactSearch("  Alpha...Release!  "), "alpharelease");
  assert.equal(compactSearch("ＡＬＰＨＡ－ＲＥＬＥＡＳＥ"), "alpharelease");
  assert.equal(normalizeSearch("  Mixed CASE  "), "  mixed case  ");
  assert.equal(includesAllTerms("Alpha-Release", ["alpha", "release"]), true);
  assert.equal(includesAllTerms("ALPHA   RELEASE", ["alpha", "release"]), true);
  assert.equal(includesAllTerms("Alpha", ["alpha", "release"]), false);
  assert.equal(includesAllTerms("索引 重建", ["索引", "重建"]), true);
});

test("title relevance ranks exact and prefix titles above loose term hits", () => {
  const terms = ["alpha", "release"],
    query = "Alpha Release";
  const exact = titleRelevance("alpha release", terms, query),
    prefixed = titleRelevance("alpha release notes", terms, query),
    loose = titleRelevance("alpha notes and a release", terms, query),
    reordered = titleRelevance("release alpha", terms, query);
  assert.equal(exact, 1200);
  assert.equal(
    titleRelevance("ＡＬＰＨＡ－ＲＥＬＥＡＳＥ", terms, query),
    exact,
    "full-width, spaced and hyphenated spellings score alike",
  );
  assert.ok(prefixed < exact, "a longer prefix title ranks below an exact one");
  assert.ok(loose < prefixed, "scattered terms rank below a prefix");
  assert.ok(reordered < prefixed, "reordered terms do not outrank a prefix");
});

test("match kinds map to title, message and mixed categories", () => {
  assert.deepEqual(plain(searchMatchFlags({ match: "title" })), {
    title: true,
    body: false,
  });
  assert.deepEqual(plain(searchMatchFlags({ match: "body" })), {
    title: false,
    body: true,
  });
  assert.deepEqual(plain(searchMatchFlags({ match: "both" })), {
    title: true,
    body: true,
  });
  assert.deepEqual(plain(searchMatchFlags({ match: "mixed" })), {
    title: false,
    body: true,
  });
  assert.deepEqual(plain(searchMatchFlags({ hits: 0 })), {
    title: true,
    body: false,
  });
  assert.deepEqual(plain(searchMatchFlags({ hits: 4 })), {
    title: false,
    body: true,
  });
  assert.deepEqual(
    plain(searchMatchFlags({})),
    { title: false, body: true },
    "a payload without match or hits is treated as a content hit",
  );
});

test("chat nodes map a search hit seq to the rendered node key", () => {
  const nodes = [
    { key: "user:a", kind: "user", visibility: "visible", data: { seq: 10 } },
    {
      key: "steer:b",
      kind: "steering",
      visibility: "visible",
      data: { seq: 11 },
    },
    {
      key: "assistant:1:2",
      kind: "assistant-step",
      visibility: "visible",
      anchorSeq: 99,
      data: { finalNode: { seq: 12 } },
    },
    {
      key: "assistant:1:3",
      kind: "assistant-step",
      visibility: "visible",
      anchorSeq: 13,
      data: { status: "running" },
    },
    {
      key: "assistant:hidden",
      kind: "assistant-step",
      visibility: "hidden",
      anchorSeq: 14,
      data: { finalNode: { seq: 14 } },
    },
    { key: "other", kind: "command", visibility: "visible", data: {} },
  ];
  // Map-like values() source and a plain array snapshot both resolve.
  const snapshot = { nodes };
  assert.equal(chatNodeKeyForSeq(snapshot, 10), "user:a");
  assert.equal(chatNodeKeyForSeq(snapshot, 11), "steer:b");
  assert.equal(chatNodeKeyForSeq(snapshot, 12), "assistant:1:2");
  assert.equal(chatNodeKeyForSeq(snapshot, 13), "assistant:1:3");
  assert.equal(
    chatNodeKeyForSeq(snapshot, 14),
    "assistant:hidden",
    "a hidden node is returned as a fallback so the caller can reveal it",
  );
  assert.equal(chatNodeKeyForSeq(snapshot, 99), "");
  assert.equal(
    chatNodeKeyForSeq({ nodes: new Map(nodes.map((n) => [n.key, n])) }, 10),
    "user:a",
  );
  assert.equal(chatNodeKeyForSeq(null, 10), "");
  assert.equal(chatNodeKeyForSeq(snapshot, -1), "");
  assert.equal(chatNodeKeyForSeq(snapshot, 1.5), "");
});
