import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { settingsDir } from "./settings.js";

const FIVE_DAYS = 5 * 24 * 60 * 60 * 1000;
const RETRY = 15 * 60 * 1000;

function expiry(time) {
  if (!Number.isSafeInteger(time) || time <= 0 || time > Date.now())
    throw new TypeError("Invalid activity time");
  return time + FIVE_DAYS + 1; // Exactly 120 hours is still pinned.
}

// Bookkeeping (e.g. goal changes or seed markers) can follow the last turn.
// Keep the common case to one event and page backwards only when necessary.
async function lastActivity(data, end, signal) {
  let page = 1;
  while (end > 0) {
    signal.throwIfAborted();
    const from = Math.max(0, end - page);
    const events = await data.readEvents(from, end);
    if (events.length !== end - from) return;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.seq !== from + i) return;
      if (
        [
          "user/message",
          "assistant/message",
          "turn/start",
          "turn/end",
        ].includes(event.type)
      )
        return expiry(event.time);
    }
    end = from;
    page = 32;
  }
}

// The list's updatedAt is only a lower bound (last human prompt or creation).
// It can defer a check, never authorize an unpin. Exclude synthetic closers.
async function checkActivity(ctx, sessionId, signal) {
  const snapshot = await ctx.sessionPersistence.stat(sessionId, { signal });
  signal.throwIfAborted();
  const header = snapshot?.header;
  if (
    header?.id !== sessionId ||
    snapshot.formatStatus === "migration-required"
  )
    return;
  const cached = ctx
    .get("sessionProjections")
    ?.getProjectionsFromCache?.(header, ["sessionListMetadata"]);
  const prompt = cached?.values.sessionListMetadata?.lastPromptAt;
  const earliest = Math.max(
    expiry(header.createdAt),
    prompt == null ? 0 : expiry(prompt),
  );
  if (earliest > Date.now()) return { next: earliest };

  const observation = await ctx.get("sessionQuery").observeSession(sessionId, {
    projectionMode: "none",
    signal,
  });
  try {
    signal.throwIfAborted();
    const { cursor, persistedEventCount, data } = observation;
    const end = persistedEventCount ?? cursor + 1;
    if (
      observation.header.id !== sessionId ||
      !Number.isSafeInteger(end) ||
      end < 1 ||
      end > cursor + 1
    )
      return;
    const due = await lastActivity(data, end, signal);
    if (due == null) return;
    signal.throwIfAborted();
    if (due > Date.now()) return { next: due };

    // Sample execution state last. A changed cursor invalidates the read,
    // even if the new turn already finished before we saw it running.
    const state = await ctx.sessionController.state({ sessionId }, signal);
    if (
      state.cursor === cursor &&
      state.running === false &&
      !state.queue?.length &&
      state.pendingInput?.length === 0
    )
      return { next: due, idle: true };
  } finally {
    observation[Symbol.dispose]();
  }
}

// Keep pin times separate from editable/exportable sidebar preferences. DSH
// owns the pin set; this file never restores a pin or changes its position.
async function saveTimes(dir, file, pins) {
  const times = Object.fromEntries(
    [...pins]
      .filter(([, pin]) => pin.since)
      .map(([id, pin]) => [id, pin.since]),
  );
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(times), { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

// One timer on the Host, not one per open sidebar. Each pin has its own next
// check so a single expired or unreadable session cannot force a full rescan.
export function startPinExpiry(ctx) {
  const registry = ctx.get?.("workspaceRegistry");
  if (
    !Array.isArray(registry?.pinnedSessionIds) ||
    !ctx.get("sessionQuery")?.observeSession
  )
    return () => {};
  const dir = settingsDir();
  const file = join(dir, "pin-times.json");
  const pins = new Map(
    registry.pinnedSessionIds.map((id) => [id, { next: 0 }]),
  );
  const lifetime = new AbortController();
  let timer, current;
  let checking = false;
  let writes = readFile(file, "utf8")
    .then((text) => {
      const times = JSON.parse(text);
      if (!times || typeof times !== "object" || Array.isArray(times))
        throw new TypeError("Invalid pin times");
      for (const [id, time] of Object.entries(times)) {
        const pin = pins.get(id);
        if (!pin || pin.since) continue; // already changed during the read
        pin.next = expiry(time);
        pin.since = time;
      }
    })
    .catch((error) => {
      if (error.code === "ENOENT") return;
      ctx.logger.warn(
        "Global Pins: cannot load pin times; preserving existing pins for five days.",
      );
      for (const pin of pins.values()) {
        pin.since = Date.now();
        pin.next = expiry(pin.since);
      }
    });

  function schedule() {
    clearTimeout(timer);
    if (checking || lifetime.signal.aborted || !pins.size) return;
    // Re-evaluate the wall clock after sleep, without reading any logs early.
    let wait = RETRY;
    for (const pin of pins.values())
      wait = Math.min(wait, pin.next - Date.now());
    timer = setTimeout(check, Math.max(1, wait));
    timer.unref?.();
  }

  function invalidate(id) {
    if (current?.id === id) current.controller.abort();
  }
  ctx.on("api-session/activity", invalidate);
  ctx.on("api-session/status", invalidate);
  ctx.on("domain/changed", (change) => {
    if (
      change.domain !== "workspace" ||
      change.table !== "" ||
      change.operation !== "put" ||
      !Array.isArray(change.value?.pinnedSessionIds)
    )
      return;
    const ids = new Set(change.value.pinnedSessionIds);
    let changed = false;
    for (const id of pins.keys()) {
      if (ids.has(id)) continue;
      invalidate(id);
      pins.delete(id);
      changed = true;
    }
    for (const id of ids) {
      if (pins.has(id)) continue;
      const since = Date.now();
      pins.set(id, { since, next: expiry(since) });
      changed = true;
    }
    if (!changed) return;
    writes = writes
      .then(() => saveTimes(dir, file, pins))
      .catch(() => {
        ctx.logger.warn(
          "Global Pins: could not save pin times; new pins are protected in memory only.",
        );
      });
    schedule();
  });

  async function check() {
    checking = true;
    await writes;
    for (const [id, pin] of pins) {
      if (lifetime.signal.aborted) break;
      if (pin.next > Date.now()) continue;
      pin.next = Date.now() + RETRY;
      const controller = new AbortController();
      current = { id, controller };
      const signal = AbortSignal.any([
        lifetime.signal,
        controller.signal,
        AbortSignal.timeout(30_000),
      ]);
      try {
        const result = await checkActivity(ctx, id, signal);
        if (signal.aborted || !result || pins.get(id) !== pin) continue;
        if (!result.idle || result.next > Date.now()) pin.next = result.next;
        else if (
          registry.pinnedSessionIds.includes(id) &&
          !registry.archivedSessionIds.includes(id)
        ) {
          await ctx.workspaceController.unpinSession({ sessionId: id });
        }
      } catch {
        if (!lifetime.signal.aborted && !controller.signal.aborted)
          ctx.logger.warn(
            "Global Pins: unable to check or unpin a session; will retry.",
          );
      } finally {
        current = undefined;
      }
    }
    checking = false;
    schedule();
  }

  schedule();
  return () => {
    lifetime.abort();
    clearTimeout(timer);
    return writes;
  };
}
