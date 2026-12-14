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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  ABSENT_REVISION,
  createSettingsStore,
  SETTINGS_LIMITS,
  SettingsError,
  settingsDir,
} from "../settings.js";

const FILE = "settings.json";
const LOCK = "settings.json.lock";
const VALID_REVISION = /^sha256:[0-9a-f]{64}$/;
const CORRUPT_REVISION = /^corrupt:sha256:[0-9a-f]{64}$/;

/** A store inside a throwaway directory; never the real user configuration. */
async function newStore(t, { nested = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "global-pins-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = nested ? join(root, "profile", "global-pins") : root;
  return { store: createSettingsStore(dir), dir };
}

function fullSettings() {
  return {
    mode: "hybrid",
    orders: {
      pins: ["s-2", "s-1"],
      "ws-1": ["s-3"],
    },
    aliases: { "ws-1": "Work" },
    projects: { "ws-2": "Docs" },
    colors: { "g-1": "#FF8800" },
    sessionProjects: { "s-1": "proj" },
    memberships: { "s-2": "ws-1" },
    groups: ["g-1", "g-2"],
    locked: ["ws-2"],
    workspaceOrder: ["ws-1", "ws-2"],
    pinnedWorkspaces: ["ws-1"],
    hiddenWorkspaces: [],
    fold: { "g-1": true, "bucket:today": false, "custom:by-area": true },
    pinsOpen: true,
    showArchived: false,
    previews: true,
    view: "project",
    recentDays: 7,
    recentWorkdays: true,
    tab: "pins",
    searchArchived: false,
  };
}

function isCode(error, code) {
  return error instanceof SettingsError && error.code === code;
}

test("a missing document reads as absent without creating anything", async (t) => {
  const { store, dir } = await newStore(t);
  const state = await store.read();
  assert.deepEqual(state, { revision: ABSENT_REVISION, settings: null });
  assert.equal(ABSENT_REVISION, "");
  await assert.rejects(stat(dir), { code: "ENOENT" });
});

test("the first write creates a private directory and a 0600 document", async (t) => {
  const { store, dir } = await newStore(t);
  const settings = fullSettings();
  const written = await store.write(settings, ABSENT_REVISION);

  assert.match(written.revision, VALID_REVISION);
  assert.deepEqual(written.settings, settings);

  const dirInfo = await stat(dir);
  assert.equal(dirInfo.mode & 0o777, 0o700);
  const fileInfo = await stat(join(dir, FILE));
  assert.equal(fileInfo.mode & 0o777, 0o600);

  // Atomic replacement must not leave lock or temporary files behind.
  assert.deepEqual(await readdir(dir), [FILE]);

  const stored = JSON.parse(await readFile(join(dir, FILE), "utf8"));
  assert.equal(stored.version, 1);
  assert.deepEqual(stored.settings, settings);

  const state = await store.read();
  assert.equal(state.revision, written.revision);
  assert.deepEqual(state.settings, settings);
});

test("the directory is tightened to 0700 when it already exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "global-pins-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(root, { recursive: true, mode: 0o755 });
  await chmod(root, 0o755);

  const store = createSettingsStore(root);
  await store.write({ mode: "recent" }, ABSENT_REVISION);
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  assert.equal((await stat(join(root, FILE))).mode & 0o777, 0o600);
});

test("the default directory is $DSH_HOME/global-pins with a ~/.dsh fallback", async (t) => {
  const fallback = join(homedir(), ".dsh", "global-pins");
  assert.equal(
    settingsDir({ DSH_HOME: "/tmp/dsh-home" }),
    "/tmp/dsh-home/global-pins",
  );
  assert.equal(settingsDir({ DSH_HOME: "  " }), fallback);
  assert.equal(settingsDir({}), fallback);
  assert.equal(
    settingsDir(),
    join(
      process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"),
      "global-pins",
    ),
  );

  // The no-argument store follows DSH_HOME, so this stays off the real profile.
  const root = await mkdtemp(join(tmpdir(), "global-pins-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  });
  const store = createSettingsStore();
  await store.write({ tab: "recent" }, ABSENT_REVISION);
  const state = await store.read();
  assert.deepEqual(state.settings, { tab: "recent" });
  assert.equal(
    (await stat(join(root, "global-pins", FILE))).mode & 0o777,
    0o600,
  );
});

test("revisions are stable for identical bytes and change with content", async (t) => {
  const { store } = await newStore(t);
  const settings = fullSettings();
  const first = await store.write(settings, ABSENT_REVISION);
  const second = await store.write(settings, first.revision);
  assert.equal(second.revision, first.revision);

  const third = await store.write(
    { ...settings, tab: "recent" },
    second.revision,
  );
  assert.notEqual(third.revision, second.revision);
  assert.deepEqual((await store.read()).settings, {
    ...settings,
    tab: "recent",
  });
});

test("an empty settings object is a valid document", async (t) => {
  const { store } = await newStore(t);
  const written = await store.write({}, ABSENT_REVISION);
  assert.deepEqual(written.settings, {});
  assert.deepEqual((await store.read()).settings, {});
});

test("unknown fields and polluted payloads are rejected", async (t) => {
  const { store, dir } = await newStore(t);
  const cases = [
    [{ messages: [] }, /unknown field "messages"/],
    [{ chat: "hi" }, /only sidebar preferences/],
    [{ mode: "recent", extra: true }, /unknown field "extra"/],
    [JSON.parse('{"__proto__":{"mode":"recent"}}'), /unsafe field/],
    [JSON.parse('{"orders":{"__proto__":["s-1"]}}'), /unsafe key/],
    [{ fold: JSON.parse('{"constructor":true}') }, /unsafe key/],
    [{ fold: { prototype: true } }, /unsafe key/],
    [{ groups: ["__proto__"] }, /unsafe id/],
  ];
  for (const [settings, message] of cases) {
    await assert.rejects(store.write(settings, ABSENT_REVISION), (error) => {
      assert.ok(
        isCode(error, "invalid"),
        `expected invalid, got ${error.code}`,
      );
      assert.match(error.message, message);
      return true;
    });
  }
  // Nothing was written, and Object.prototype is untouched.
  assert.deepEqual(await store.read(), {
    revision: ABSENT_REVISION,
    settings: null,
  });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  await assert.rejects(stat(join(dir, FILE)), { code: "ENOENT" });
});

test("field types, enums and lengths are enforced", async (t) => {
  const { store } = await newStore(t);
  const cases = [
    [{ mode: "sorted" }, /settings\.mode/],
    [{ view: "grid" }, /settings\.view/],
    [{ tab: "archived" }, /settings\.tab/],
    [{ recentDays: 2 }, /settings\.recentDays/],
    [{ recentDays: "7" }, /settings\.recentDays/],
    [{ pinsOpen: "yes" }, /settings\.pinsOpen/],
    [{ searchArchived: 1 }, /settings\.searchArchived/],
    [{ fold: { "g-1": 1 } }, /expected a boolean/],
    [{ orders: { "ws-1": "s-1" } }, /expected an array/],
    [{ orders: { "ws-1": [1] } }, /expected an id string/],
    [{ groups: "g-1" }, /expected an array/],
    [{ aliases: { "ws-1": 5 } }, /expected a string/],
    [{ colors: { "g-1": "red" } }, /#RRGGBB/],
    [{ colors: { "g-1": "#ff88" } }, /#RRGGBB/],
    [{ colors: { "g-1": "ff8800" } }, /#RRGGBB/],
    [{ aliases: { "": "x" } }, /non-empty/],
    [{ orders: { "ws-1": [""] } }, /non-empty/],
    [
      { aliases: { "ws-1": "x".repeat(SETTINGS_LIMITS.textLength + 1) } },
      /exceeds/,
    ],
    [{ groups: ["x".repeat(SETTINGS_LIMITS.idLength + 1)] }, /exceeds/],
    [{ groups: ["g", "g"] }, null], // duplicates are the client's business
  ];
  for (const [settings, message] of cases) {
    if (message === null) {
      const written = await store.write(settings, ABSENT_REVISION);
      assert.deepEqual(written.settings, settings);
      continue;
    }
    await assert.rejects(store.write(settings, ABSENT_REVISION), (error) => {
      assert.ok(
        isCode(error, "invalid"),
        `expected invalid, got ${error.code}`,
      );
      assert.match(error.message, message);
      return true;
    });
  }
});

test("orders keys may be pins or a workspace id; fold keys allow colons", async (t) => {
  const { store } = await newStore(t);
  const settings = {
    orders: {
      pins: ["s-1"],
      "ws-1": [],
      "workspace:with:colon": ["s-2"],
    },
    fold: {
      "g-1": true,
      "bucket:today": true,
      "custom:by-area": false,
      "bucket:project:ws-1": true,
    },
    locked: ["bucket:today"],
  };
  const written = await store.write(settings, ABSENT_REVISION);
  assert.deepEqual(written.settings, settings);
  assert.deepEqual((await store.read()).settings, settings);
});

test("record, list, item and byte capacities are enforced", async (t) => {
  const { store } = await newStore(t);

  const tooManyOrders = {};
  for (let index = 0; index <= SETTINGS_LIMITS.recordEntries; index += 1) {
    tooManyOrders[`ws-${index}`] = [];
  }
  await assert.rejects(
    store.write({ orders: tooManyOrders }, ABSENT_REVISION),
    (error) => isCode(error, "invalid") && /entries exceed/.test(error.message),
  );

  const tooManyGroups = Array.from(
    { length: SETTINGS_LIMITS.listEntries + 1 },
    (_, index) => `g-${index}`,
  );
  await assert.rejects(
    store.write({ groups: tooManyGroups }, ABSENT_REVISION),
    (error) => isCode(error, "invalid") && /entries exceed/.test(error.message),
  );

  const wideOrders = {};
  for (let index = 0; index < SETTINGS_LIMITS.recordEntries; index += 1) {
    wideOrders[`ws-${index}`] = Array.from(
      { length: 20 },
      (_, id) => `s-${id}`,
    );
  }
  await assert.rejects(
    store.write({ orders: wideOrders }, ABSENT_REVISION),
    (error) => isCode(error, "invalid") && /stored items/.test(error.message),
  );

  // Fits the item budget but not the byte budget.
  const huge = {};
  for (let index = 0; index < 2; index += 1) {
    huge[`ws-${index}`] = Array.from(
      { length: SETTINGS_LIMITS.listEntries },
      (_, id) => `${index}-${String(id).padStart(4, "0")}-${"x".repeat(90)}`,
    );
  }
  await assert.rejects(
    store.write({ orders: huge }, ABSENT_REVISION),
    (error) => {
      assert.ok(
        isCode(error, "too-large"),
        `expected too-large, got ${error.code}`,
      );
      assert.match(error.message, /limit of 262144/);
      return true;
    },
  );

  // None of the rejected documents reached the disk.
  assert.deepEqual(await store.read(), {
    revision: ABSENT_REVISION,
    settings: null,
  });
});

test("a damaged document is reported and never silently overwritten", async (t) => {
  const { store, dir } = await newStore(t);
  await store.write({ mode: "recent" }, ABSENT_REVISION);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);

  const damaged = "{ this is not json";
  await writeFile(join(dir, FILE), damaged);
  const firstError = await store.read().catch((error) => error);
  assert.ok(isCode(firstError, "corrupt"));
  assert.match(firstError.revision, CORRUPT_REVISION);
  assert.equal(firstError.path, join(dir, FILE));

  // The obvious stale revisions must not repair it.
  for (const revision of [ABSENT_REVISION, "sha256:" + "0".repeat(64)]) {
    await assert.rejects(store.write({ mode: "manual" }, revision), (error) =>
      isCode(error, "corrupt"),
    );
  }
  assert.equal(await readFile(join(dir, FILE), "utf8"), damaged);

  // Only the exact corrupt revision replaces it.
  const repaired = await store.write({ mode: "manual" }, firstError.revision);
  assert.deepEqual(repaired.settings, { mode: "manual" });
  assert.deepEqual((await store.read()).settings, { mode: "manual" });
  assert.deepEqual(await readdir(dir), [FILE]);
});

test("wrong shapes, versions and oversized files are corrupt", async (t) => {
  const { store, dir } = await newStore(t);
  const documents = [
    "",
    "null",
    "[]",
    "{}",
    '{"version":1}',
    '{"settings":{}}',
    '{"version":2,"settings":{}}',
    '{"version":"1","settings":{}}',
    '{"version":1,"settings":{},"extra":1}',
    '{"version":1,"settings":[]}',
    '{"version":1,"settings":{"mode":"nope"}}',
    '{"version":1,"settings":{"messages":[]}}',
    '{"version":1,"settings":{"fold":{"__proto__":true}}}',
    `{"version":1,"settings":{"aliases":{"k":"${"a".repeat(
      SETTINGS_LIMITS.documentBytes,
    )}"}}}`,
  ];
  for (const text of documents) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, FILE), text);
    const error = await store.read().catch((caught) => caught);
    assert.ok(
      isCode(error, "corrupt"),
      `expected corrupt for ${text.slice(0, 40)}`,
    );
    assert.match(error.revision, CORRUPT_REVISION);
    assert.equal(await readFile(join(dir, FILE), "utf8"), text);
  }
});

test("a stale revision is rejected with conflict and the file is kept", async (t) => {
  const { store, dir } = await newStore(t);
  const first = await store.write({ mode: "recent" }, ABSENT_REVISION);
  const before = await readFile(join(dir, FILE), "utf8");

  const error = await store
    .write({ mode: "manual" }, ABSENT_REVISION)
    .catch((caught) => caught);
  assert.ok(isCode(error, "conflict"));
  assert.equal(error.revision, first.revision);
  assert.equal(error.expected, ABSENT_REVISION);
  assert.equal(error.path, join(dir, FILE));
  assert.equal(await readFile(join(dir, FILE), "utf8"), before);
  assert.deepEqual((await store.read()).settings, { mode: "recent" });

  // Retrying with the revision just read succeeds.
  const retry = await store.write({ mode: "manual" }, first.revision);
  assert.deepEqual(retry.settings, { mode: "manual" });
});

test("two clients holding the same revision cannot both win", async (t) => {
  const { store: a, dir } = await newStore(t);
  const b = createSettingsStore(dir);
  assert.equal((await a.read()).revision, ABSENT_REVISION);
  assert.equal((await b.read()).revision, ABSENT_REVISION);

  const results = await Promise.allSettled([
    a.write({ mode: "recent", tab: "recent" }, ABSENT_REVISION),
    b.write({ mode: "manual", tab: "pins" }, ABSENT_REVISION),
  ]);
  const fulfilled = results.filter((entry) => entry.status === "fulfilled");
  const rejected = results.filter((entry) => entry.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(isCode(rejected[0].reason, "conflict"));

  const winner = fulfilled[0].value;
  const state = await a.read();
  assert.equal(state.revision, winner.revision);
  assert.deepEqual(state.settings, winner.settings);
  assert.deepEqual(await readdir(dir), [FILE]);
});

test("a lock left by a dead writer is broken; a live one times out", async (t) => {
  const { store, dir } = await newStore(t);
  await store.write({ mode: "recent" }, ABSENT_REVISION);
  const revision = (await store.read()).revision;

  const lockFile = join(dir, LOCK);
  await writeFile(lockFile, "");
  const old = new Date(Date.now() - 60_000);
  await utimes(lockFile, old, old);
  const recovered = await store.write({ mode: "manual" }, revision);
  assert.deepEqual(recovered.settings, { mode: "manual" });
  assert.deepEqual(await readdir(dir), [FILE]);

  await writeFile(lockFile, "");
  const error = await store
    .write({ mode: "hybrid" }, (await store.read()).revision)
    .catch((caught) => caught);
  assert.ok(isCode(error, "locked"), `expected locked, got ${error.code}`);
  assert.equal(error.path, lockFile);
  await rm(lockFile);
  assert.deepEqual((await store.read()).settings, { mode: "manual" });
});

test("read results are independent copies", async (t) => {
  const { store } = await newStore(t);
  const settings = fullSettings();
  await store.write(settings, ABSENT_REVISION);

  const first = await store.read();
  first.settings.groups.push("g-new");
  first.settings.orders.pins.push("s-new");
  first.settings.fold["g-1"] = false;

  const second = await store.read();
  assert.deepEqual(second.settings, settings);
});

test("the store validates its arguments", async (t) => {
  assert.throws(() => createSettingsStore(""), TypeError);
  assert.throws(() => createSettingsStore("   "), TypeError);
  assert.throws(() => createSettingsStore(42), TypeError);

  const { store, dir } = await newStore(t);
  await assert.rejects(store.write({}, undefined), TypeError);
  await assert.rejects(store.write({}, null), TypeError);
  await assert.rejects(store.write(null, ABSENT_REVISION), (error) =>
    isCode(error, "invalid"),
  );
  await assert.rejects(store.write([], ABSENT_REVISION), (error) =>
    isCode(error, "invalid"),
  );
  // Bad arguments must not create the directory or a document.
  await assert.rejects(stat(dir), { code: "ENOENT" });
});
