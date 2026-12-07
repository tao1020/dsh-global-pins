/**
 * In-memory conversation index behind the sidebar search.
 *
 * DSH's built-in session search indexes its own FTS5 table with the `unicode61`
 * tokenizer and only covers the sessions it happens to have reconciled. Two
 * practical consequences: CJK text is never split into searchable tokens (so a
 * Chinese phrase finds nothing), and results stop at whatever the deployment
 * index knows about. This module keeps its own copy of every stored
 * conversation — display title, user and assistant text, and the tool calls it
 * made — so the picker can substring-match any language, including in archived
 * sessions.
 *
 * The index is built from `ctx.sessionPersistence`: session headers carry no
 * title or timestamp, so titles come from `session/title` events and recency
 * from the newest event time. Appends are picked up incrementally by reading
 * from the event count already consumed.
 */

/** Query terms beyond this many are ignored (AND semantics). */
const MAX_QUERY_TERMS = 5;
/** Query is clamped before splitting so a paste cannot allocate a huge term list. */
const MAX_QUERY_CODE_UNITS = 200;
/** Counting stops after this many occurrences of one term per session. */
const HITS_PER_TERM = 50;
/**
 * Characters of one tool call's arguments kept for matching (the command, the
 * path, the query). Tool *results* are deliberately not indexed: they are the
 * bulk of a stored log and would multiply the in-memory index several times.
 */
const MAX_TOOL_ARGUMENTS = 400;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 90;
const FALLBACK_TITLE_UNITS = 40;

/** User-turn events that carry something the user actually wrote. */
const AUTHORED_USER_KINDS = new Set(["user", "user-approval"]);

/**
 * Text blocks of one content array. Images, tool calls and reasoning are not
 * conversation text and are deliberately skipped.
 *
 * @param {unknown} blocks
 * @returns {string}
 */
function textBlocks(blocks) {
  if (!Array.isArray(blocks)) return "";
  let out = "";
  for (const block of blocks) {
    if (!block || typeof block !== "object" || block.type !== "text") continue;
    const text = /** @type {{ text?: unknown }} */ (block).text;
    if (typeof text !== "string" || text === "") continue;
    out += text;
    if (!out.endsWith("\n")) out += "\n";
  }
  return out;
}

/**
 * A user/message event counts as authored only when the harness did not inject
 * it (time context, skill catalogs, tool summaries and the like are all
 * delivered as user-role messages but are not conversation content).
 *
 * @param {{ data?: { source?: { kind?: unknown } } }} event
 * @returns {boolean}
 */
function isAuthoredUserMessage(event) {
  const kind = event?.data?.source?.kind;
  if (kind === undefined) return true;
  return typeof kind === "string" && AUTHORED_USER_KINDS.has(kind);
}

/**
 * The searched form of one tool call: its name plus the start of its
 * arguments, which is where the command, path or query lives.
 *
 * @param {unknown} data
 * @returns {string}
 */
function toolCallText(data) {
  if (!data || typeof data !== "object") return "";
  const call = /** @type {{ name?: unknown, arguments?: unknown }} */ (data);
  const name = typeof call.name === "string" ? call.name : "";
  const args = typeof call.arguments === "string" ? call.arguments : "";
  const body =
    args.length > MAX_TOOL_ARGUMENTS ? args.slice(0, MAX_TOOL_ARGUMENTS) : args;
  const line = `${name} ${body}`.trim();
  return line === "" ? "" : `${line}\n`;
}

/**
 * Extract searchable text, the newest display title and the last activity time
 * from a batch of session events.
 *
 * @param {readonly unknown[]} events
 * @returns {{ title: string | null, text: string, updatedAt: number }}
 */
export function collectSessionSearchText(events) {
  let title = null;
  let text = "";
  let updatedAt = 0;
  if (!Array.isArray(events)) return { title, text, updatedAt };
  for (const raw of events) {
    if (!raw || typeof raw !== "object") continue;
    const event =
      /** @type {{ type?: unknown, time?: unknown, data?: unknown }} */ (raw);
    if (
      typeof event.time === "number" &&
      Number.isFinite(event.time) &&
      event.time > updatedAt
    )
      updatedAt = event.time;
    if (event.type === "session/title") {
      const next = /** @type {{ title?: unknown }} */ (event.data ?? {}).title;
      if (typeof next === "string" && next.trim() !== "") title = next.trim();
    } else if (event.type === "user/message") {
      if (!isAuthoredUserMessage(/** @type {any} */ (event))) continue;
      text += textBlocks(
        /** @type {{ content?: unknown }} */ (event.data ?? {}).content,
      );
    } else if (event.type === "assistant/message") {
      const message = /** @type {{ message?: { content?: unknown } }} */ (
        event.data ?? {}
      ).message;
      text += textBlocks(message?.content);
    } else if (event.type === "tool/call") {
      text += toolCallText(/** @type {any} */ (event).data);
    }
  }
  return { title, text, updatedAt };
}

/**
 * A short readable title for a conversation that never set one.
 *
 * @param {string} text
 * @returns {string}
 */
export function fallbackTitle(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return "";
  return flat.length > FALLBACK_TITLE_UNITS
    ? `${flat.slice(0, FALLBACK_TITLE_UNITS)}…`
    : flat;
}

/**
 * Normalize a raw query into lowercase AND terms.
 *
 * @param {unknown} rawQuery
 * @returns {string[]}
 */
export function queryTerms(rawQuery) {
  const normalized = String(rawQuery ?? "")
    .replace(/\u0000/g, "")
    .slice(0, MAX_QUERY_CODE_UNITS)
    .trim()
    .toLowerCase();
  if (normalized === "") return [];
  const terms = [];
  for (const piece of normalized.split(/\s+/u)) {
    if (piece === "" || terms.includes(piece)) continue;
    terms.push(piece);
    if (terms.length >= MAX_QUERY_TERMS) break;
  }
  return terms;
}

/**
 * A single-line window around a match, with `…` marking clipped text.
 *
 * @param {string} text
 * @param {number} at
 * @param {number} length
 * @returns {string}
 */
export function snippetAround(text, at, length) {
  const size = text.length;
  if (size === 0 || at < 0 || at >= size) return "";
  let start = Math.max(0, at - SNIPPET_BEFORE);
  let end = Math.min(size, at + Math.max(1, length) + SNIPPET_AFTER);
  // Never split a surrogate pair at either edge.
  if (start > 0 && (text.charCodeAt(start) & 0xfc00) === 0xdc00) start -= 1;
  if (end < size && (text.charCodeAt(end) & 0xfc00) === 0xd800) end += 1;
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < size ? "…" : ""}`;
}

/**
 * @typedef {object} SessionSearchEntry
 * @property {string} id
 * @property {string} title
 * @property {string} cwd
 * @property {number} updatedAt
 * @property {number} count     Events consumed so far.
 * @property {string} revision  Persistence revision the entry was built from.
 * @property {string} text      Original-case conversation text.
 * @property {string} lower     `text` lowercased for case-insensitive matching.
 */

/**
 * @typedef {object} SessionSearchHit
 * @property {string} sessionId
 * @property {string} title
 * @property {string} cwd
 * @property {number} updatedAt
 * @property {number} hits
 * @property {string} snippet
 */

export class SessionSearchIndex {
  /** @type {any} */
  #persistence;
  /** @type {Map<string, SessionSearchEntry>} */
  #sessions = new Map();
  #state = { phase: "idle", indexed: 0, total: 0, chars: 0, error: "" };
  /** Serializes build/refresh passes; searches only read the map. */
  #tail = Promise.resolve();

  /**
   * @param {any} persistence `ctx.sessionPersistence`
   */
  constructor(persistence) {
    this.#persistence = persistence;
  }

  /** @returns {{ phase: string, indexed: number, total: number, chars: number, error: string }} */
  get state() {
    return { ...this.#state };
  }

  /**
   * One full-or-incremental pass over every stored session.
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  refresh(signal) {
    this.#tail = this.#tail.then(() => this.#refresh(signal));
    return this.#tail.catch(() => {});
  }

  /**
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  async #refresh(signal) {
    const persistence = this.#persistence;
    if (!persistence?.list)
      throw new Error("session persistence is unavailable");
    const snapshots = await persistence.list();
    const live = new Set();
    const busy = this.#state.phase === "ready" ? "ready" : "building";
    this.#state = { ...this.#state, phase: busy, total: snapshots.length };
    let indexed = 0;
    let failures = 0;
    for (const snapshot of snapshots) {
      if (signal?.aborted) return;
      const header = snapshot?.header;
      const id = header?.id;
      if (typeof id !== "string" || id === "") continue;
      if (header.origin === "subagent") continue;
      live.add(id);
      const existing = this.#sessions.get(id);
      const revision =
        typeof snapshot.revision === "string" ? snapshot.revision : "";
      const count =
        typeof snapshot.eventCount === "number" ? snapshot.eventCount : -1;
      const cwd = typeof header.cwd === "string" ? header.cwd : "";
      if (
        existing &&
        existing.revision === revision &&
        existing.count === (count >= 0 ? count : existing.count)
      ) {
        existing.cwd = cwd;
        indexed += 1;
        continue;
      }
      const entry =
        existing && count >= 0 && existing.count <= count
          ? existing
          : {
              id,
              title: "",
              cwd,
              updatedAt: 0,
              count: 0,
              revision: "",
              text: "",
              lower: "",
            };
      entry.cwd = cwd;
      entry.revision = revision;
      try {
        await this.#load(entry, entry.count);
        if (entry.title === "") entry.title = fallbackTitle(entry.text);
        this.#sessions.set(id, entry);
      } catch {
        failures += 1;
        if (!existing) continue;
      }
      indexed += 1;
      this.#state = { ...this.#state, indexed, phase: busy };
    }
    for (const id of this.#sessions.keys())
      if (!live.has(id)) this.#sessions.delete(id);
    this.#state = {
      phase: "ready",
      indexed: this.#sessions.size,
      total: live.size,
      chars: this.#charCount(),
      error:
        failures > 0 && this.#sessions.size === 0
          ? "no conversation could be indexed"
          : "",
    };
  }

  /**
   * Read from `from` to the end of the session log and fold it into `entry`.
   *
   * @param {SessionSearchEntry} entry
   * @param {number} from
   * @returns {Promise<void>}
   */
  async #load(entry, from) {
    const handle = await this.#persistence.open(entry.id, "read");
    try {
      const page = await handle.read(from);
      const events = Array.isArray(page?.events) ? page.events : [];
      const { title, text, updatedAt } = collectSessionSearchText(events);
      if (text !== "") {
        entry.text += text;
        entry.lower += text.toLowerCase();
      }
      entry.count = from + events.length;
      if (title !== null) entry.title = title;
      if (updatedAt > entry.updatedAt) entry.updatedAt = updatedAt;
    } finally {
      try {
        await handle.close?.();
      } catch {}
    }
  }

  /** @returns {number} */
  #charCount() {
    let chars = 0;
    for (const entry of this.#sessions.values()) chars += entry.text.length;
    return chars;
  }

  /**
   * Substring search across every indexed conversation, newest first.
   *
   * @param {unknown} rawQuery
   * @param {number} [limit]
   * @returns {{ items: SessionSearchHit[], total: number, truncated: boolean }}
   */
  search(rawQuery, limit = 20) {
    const terms = queryTerms(rawQuery);
    const max = Math.max(1, Math.min(50, Math.trunc(Number(limit)) || 20));
    if (terms.length === 0) return { items: [], total: 0, truncated: false };
    /** @type {SessionSearchHit[]} */
    const hits = [];
    for (const entry of this.#sessions.values()) {
      // A session is often remembered by its name, which the body may never
      // repeat, so the display title matches as well as the text.
      const titleLower = entry.title.toLowerCase();
      let first = -1;
      let count = 0;
      let matched = true;
      for (const term of terms) {
        const at = entry.lower.indexOf(term);
        if (at < 0) {
          if (titleLower.includes(term)) continue;
          matched = false;
          break;
        }
        if (first < 0 || at < first) first = at;
        let cursor = at;
        let seen = 0;
        while (seen < HITS_PER_TERM) {
          const next = entry.lower.indexOf(term, cursor);
          if (next < 0) break;
          seen += 1;
          cursor = next + term.length;
        }
        count += seen;
      }
      if (!matched) continue;
      hits.push({
        sessionId: entry.id,
        title: entry.title,
        cwd: entry.cwd,
        updatedAt: entry.updatedAt,
        hits: count,
        snippet: snippetAround(entry.text, first, terms[0].length),
      });
    }
    hits.sort((a, b) => b.updatedAt - a.updatedAt || b.hits - a.hits);
    return {
      items: hits.slice(0, max),
      total: hits.length,
      truncated: hits.length > max,
    };
  }
}
