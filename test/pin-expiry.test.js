import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { apply } from "../index.js";

const NOW = Date.UTC(2026, 11, 20, 12);
const FIVE_DAYS = 120 * 60 * 60 * 1000;
const OLD = NOW - FIVE_DAYS - 1;

// Exercise the real Host entry point and local pin-time file. Advance the
// clock independently of the timer, as on a laptop waking up from sleep.
async function host(t, sessions, ids = Object.keys(sessions)) {
  const home = await mkdtemp(join(tmpdir(), "global-pins-expiry-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const file = join(home, "global-pins", "pin-times.json");
  let now = NOW,
    timer,
    tool;
  const listeners = new Map(),
    disposers = [];
  const attempts = [],
    reads = [],
    released = [],
    warnings = [];
  const registry = { pinnedSessionIds: ids, archivedSessionIds: [] };
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    assert.equal(timer, undefined, "only one check at a time");
    return (timer = { fn, delay });
  });
  t.mock.method(globalThis, "clearTimeout", (handle) => {
    if (handle === timer) timer = undefined;
  });
  function publish(pinnedSessionIds) {
    listeners.get("domain/changed")({
      domain: "workspace",
      table: "",
      operation: "put",
      value: { pinnedSessionIds },
    });
    registry.pinnedSessionIds = pinnedSessionIds;
  }
  const header = (id) => ({
    id,
    createdAt: sessions[id].createdAt ?? OLD - FIVE_DAYS,
  });
  const ctx = {
    get(key) {
      return this[key];
    },
    effect(fn) {
      const dispose = fn();
      if (dispose) disposers.push(dispose);
    },
    on(name, fn) {
      listeners.set(name, fn);
    },
    logger: { warn: (message) => warnings.push(message) },
    tools: {
      register(value) {
        tool = value;
      },
    },
    webServer: { register() {} },
    sessionSearch: { capabilities: () => ({ enabled: false }) },
    workspaceRegistry: registry,
    workspaceController: {
      async pinSession({ sessionId }) {
        publish([sessionId, ...registry.pinnedSessionIds]);
      },
      async unpinSession({ sessionId }) {
        attempts.push(sessionId);
        if (sessions[sessionId].fail) throw Error("write refused");
        publish(registry.pinnedSessionIds.filter((id) => id !== sessionId));
      },
    },
    sessionPersistence: {
      async stat(id) {
        const session = sessions[id];
        if (session)
          return { header: header(id), formatStatus: session.formatStatus };
      },
    },
    sessionProjections: {
      getProjectionsFromCache({ id }) {
        const lastPromptAt = sessions[id].prompt;
        if (lastPromptAt)
          return { values: { sessionListMetadata: { lastPromptAt } } };
      },
    },
    sessionQuery: {
      async observeSession(id, { signal }) {
        const row = sessions[id];
        if (row.error) throw Error("read failed");
        return {
          header: header(id),
          cursor: 9,
          persistedEventCount: row.stored,
          data: {
            async readEvents(from, end) {
              reads.push([id, from, end]);
              return Array.from({ length: end - from }, (_, i) => {
                const seq = from + i;
                return {
                  seq,
                  time: row.time,
                  type: "assistant/message",
                  ...row.events?.[seq],
                };
              });
            },
          },
          [Symbol.dispose]() {
            released.push(id);
            row.onRelease?.(signal);
          },
        };
      },
    },
    sessionController: {
      async state({ sessionId }, signal) {
        const row = sessions[sessionId];
        await row.onState?.(signal);
        return {
          cursor: 9,
          running: false,
          pendingInput: [],
          queue: null,
          ...row.state,
        };
      },
    },
  };
  async function stop() {
    listeners.clear();
    await Promise.all(disposers.splice(0).map((dispose) => dispose()));
    assert.equal(timer, undefined);
  }
  t.after(async () => {
    await stop();
    if (previous == null) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  apply(ctx);
  return {
    attempts,
    reads,
    released,
    warnings,
    registry,
    file,
    publish,
    stop,
    start: () => apply(ctx),
    pin: (sessionId) =>
      tool.execute(
        { action: "pin", sessionId },
        { signal: new AbortController().signal },
      ),
    emit: (name, ...args) => listeners.get(name)(...args),
    advance: (ms) => {
      now += ms;
    },
    delay: () => timer?.delay,
    async fire() {
      const { fn } = timer;
      timer = undefined;
      await fn();
    },
  };
}

test("only pinned sessions strictly past 120 hours expire; replies count even without list metadata", async (t) => {
  const f = await host(
    t,
    {
      old: { time: OLD },
      exact: { time: OLD + 1 },
      reply: { time: NOW, prompt: OLD },
      prompt: { prompt: NOW },
      fork: { createdAt: NOW, time: OLD },
      other: { time: OLD },
    },
    ["old", "exact", "reply", "prompt", "fork"],
  );
  await f.fire();
  assert.deepEqual(f.attempts, ["old"]);
  assert.deepEqual(f.reads, [
    ["old", 9, 10],
    ["exact", 9, 10],
    ["reply", 9, 10],
  ]);
  assert.deepEqual(f.released, ["old", "exact", "reply"]);
  assert.equal(f.delay(), 1);
  f.advance(1);
  await f.fire();
  assert.deepEqual(f.attempts, ["old", "exact"]);
  assert.deepEqual(f.registry.pinnedSessionIds, ["reply", "prompt", "fork"]);
  assert.deepEqual(f.warnings, []);
});

test("existing pins age from conversation activity, not goal or seed bookkeeping", async (t) => {
  const events = {
    9: { type: "goal/change", time: NOW },
    8: { type: "session/end-seed", time: NOW },
  };
  const f = await host(t, {
    old: { time: OLD, events },
    reply: { time: NOW, events },
    user: {
      time: OLD,
      events: { ...events, 7: { type: "user/message", time: NOW } },
    },
    running: { time: OLD, events, state: { running: true } },
    newFork: { createdAt: NOW, time: OLD, events },
  });
  await f.fire();
  assert.deepEqual(f.attempts, ["old"]);
});

test("an expiry boundary crossed during a read still requires an idle state check", async (t) => {
  const f = await host(t, {
    busy: {
      time: OLD + 1,
      onRelease: () => f.advance(1),
      state: { running: true },
    },
  });
  await f.fire();
  await f.fire();
  assert.deepEqual(f.attempts, []);
  assert.ok(f.delay() > 1000);
});

test("skip uncertain, busy and archived sessions; ignore synthetic repair events", async (t) => {
  const f = await host(t, {
    busy: { time: OLD, state: { running: true } },
    waiting: { time: OLD, state: { pendingInput: ["question"] } },
    queued: { time: OLD, state: { queue: [{}] } },
    advanced: { time: OLD, state: { cursor: 10 } },
    archived: { time: OLD },
    unknown: {},
    future: { time: NOW + 100 },
    invalid: { time: NaN },
    migration: { time: OLD, formatStatus: "migration-required" },
    missing: undefined,
    empty: { stored: 0 },
    repair: { time: OLD, stored: 7 },
  });
  f.registry.archivedSessionIds = ["archived"];
  await f.fire();
  assert.deepEqual(f.attempts, ["repair"]);
  assert.deepEqual(f.reads.at(-1), ["repair", 6, 7]);
  assert.ok(f.delay() > 1000);
});

test("new and re-pinned old sessions get five days even across a restart; unrelated changes do not reset them", async (t) => {
  const f = await host(t, { old: { time: OLD } }, []);
  assert.equal(f.delay(), undefined);
  await f.pin("old");
  f.advance(60_000);
  f.publish([]);
  assert.equal(f.delay(), undefined);
  f.publish(["old"]);
  await f.stop();
  assert.deepEqual(JSON.parse(await readFile(f.file, "utf8")), {
    old: NOW + 60_000,
  });
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  f.start();
  f.advance(FIVE_DAYS);
  f.publish(["old"]);
  await f.fire();
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.reads, []);
  f.advance(1);
  await f.fire();
  assert.deepEqual(f.attempts, ["old"]);
  assert.equal(f.delay(), undefined);
  await f.stop();
  assert.deepEqual(JSON.parse(await readFile(f.file, "utf8")), {});
});

test("a new prompt, a run or a re-pin during a pending check invalidates the old decision", async (t) => {
  const f = await host(t, {
    prompt: {
      time: OLD,
      onState: () => f.emit("api-session/activity", "prompt", NOW),
    },
    run: {
      time: OLD,
      onState: () => f.emit("api-session/status", "run", true),
    },
    repin: {
      time: OLD,
      onState() {
        f.publish(["prompt", "run"]);
        f.publish(["repin", "prompt", "run"]);
        assert.equal(f.delay(), undefined);
      },
    },
  });
  await f.fire();
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.warnings, []);
  assert.deepEqual(f.released, ["prompt", "run", "repin"]);
});

test("one read or write failure does not block other pins or start a retry loop", async (t) => {
  const sessions = {
    unreadable: { error: true, time: OLD },
    refused: { fail: true, time: OLD },
    idle: { time: OLD },
  };
  const f = await host(t, sessions);
  await f.fire();
  assert.deepEqual(f.attempts, ["refused", "idle"]);
  assert.equal(f.warnings.length, 2);
  assert.ok(f.delay() >= 60_000);
  sessions.unreadable.error = sessions.refused.fail = false;
  f.advance(f.delay());
  await f.fire();
  assert.deepEqual(f.attempts, ["refused", "idle", "unreadable", "refused"]);
  assert.equal(f.delay(), undefined);
});

test("unloading during an in-flight check cancels reads, releases the observation and does not unpin", async (t) => {
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const f = await host(t, {
    old: {
      time: OLD,
      onState(signal) {
        entered.resolve(signal);
        return resume.promise;
      },
    },
  });
  const checking = f.fire();
  const signal = await entered.promise;
  await f.stop();
  assert.equal(signal.aborted, true);
  resume.resolve();
  await checking;
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.released, ["old"]);
  assert.equal(f.delay(), undefined);
});

test("a damaged pin-time file never causes immediate automatic unpins", async (t) => {
  const f = await host(t, { old: { time: OLD } }, []);
  f.publish(["old"]);
  await f.stop();
  for (const content of ["{", "[]", '{"old":null}']) {
    await writeFile(f.file, content);
    f.start();
    await f.fire();
    assert.deepEqual(f.attempts, []);
    await f.stop();
  }
  assert.equal(f.warnings.length, 3);
});
