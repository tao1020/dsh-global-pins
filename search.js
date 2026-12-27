/**
 * Conversation index behind the sidebar search.
 *
 * DSH now handles exact substring queries, including CJK. Its optional
 * in-memory supplement covers cross-message terms, pinyin initials ("hyhy"
 * for "海悦花园") and typo tolerance. It must not reuse old cache records:
 * legacy extraction also accepted user approvals and unmarked inputs.
 *
 * Only older hosts persist a compatibility index. Reuse depends on
 * what the backend reports: an event count when it provides one, otherwise the
 * revision. The shipped JSONL backend returns only
 * `header`/`revision`/`sizeBytes`, and its revision is
 * `dev:ino:size:mtimeNs:ctimeNs` — a durable file identity that changes on any
 * write, including a same-length rewrite, and differs across stored files. Such
 * a token is persisted and trusted after a restart; a token without a file
 * identity is only used inside the process that observed it. A stored entry
 * that still matches is reused without opening its log, and a grown log is
 * read only from the event count already consumed.
 *
 * Cache layout: `<dir>/sessions/<base64url(id)>.json`, one record per session,
 * written to a temporary file and renamed into place. The directory is private
 * (0700) and records are 0600. A record that does not parse or validate is
 * discarded and that session is rebuilt from its log; an unavailable cache
 * directory degrades to a memory-only index rather than failing the feature.
 *
 * Tool calls and their arguments are deliberately not indexed: the persisted
 * copy must never contain command lines, paths or other arguments the user did
 * not type as conversation.
 *
 * Exact matches always rank first. Pinyin and typo-tolerant matches are
 * separate, lower-priority tiers: pinyin hits append after every exact hit, and
 * typo hits are only computed when neither exact nor pinyin found anything, so
 * they can never reorder an exact result. No external service is used.
 */

import {
  chmod,
  mkdir,
  open as openFile,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  hanInitial,
  initialsContains,
  initialsIndexOf,
  initialsOfText,
} from "./pinyin.js";

/** Query terms beyond this many are ignored (AND semantics). */
const MAX_QUERY_TERMS = 5;
/** Query is clamped before splitting so a paste cannot allocate a huge term list. */
const MAX_QUERY_CODE_UNITS = 200;
/** Counting stops after this many occurrences of one term per field. */
const HITS_PER_TERM = 50;
/** Occurrence positions sampled per term when measuring the best window. */
const POSITION_SAMPLES = 8;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 90;
/** A single snippet stays below 600 code units (ellipsis included). */
const SNIPPET_MAX_UNITS = 599;
/**
 * Windows wider than this are unreadable as one slice, so the snippet quotes
 * both ends of the match instead of hundreds of thousands of middle characters.
 */
const SNIPPET_FAR_SPAN = 200;
const FALLBACK_TITLE_UNITS = 40;
/** How many neighbours on each side `context()` returns around a hit. */
const CONTEXT_WINDOW = 5;
/** Preview and context reads are capped so one huge log cannot flood the UI. */
const PREVIEW_MAX_UNITS = 4000;
const CONTEXT_MESSAGE_MAX_UNITS = 4000;
export const SEARCH_ORIGINS = Object.freeze([null, "rewind"]);
const PREVIEW_EVENTS = 512;

// Even a short logical slice can make the JSONL backend decode a full log.
export function readableLog({ sizeBytes }) {
  return (
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes >= 0 &&
    sizeBytes <= 8 * 1024 * 1024
  );
}
/** Shorter terms are too noisy for typo tolerance. */
const FUZZY_MIN_UNITS = 4;
/** An ASCII term of at least this length may match CJK initials. */
const INITIALS_MIN_UNITS = 2;
/** Bits in the per-entry pinyin 3-gram filter. */
const GRAM_BITS = 2048;
const GRAM_WORDS = GRAM_BITS / 32;

/**
 * Bumped when the record shape, the extracted text rules or the matching rules
 * change what a cached value means.
 */
const CACHE_VERSION = 3;
const CACHE_DIR_MODE = 0o700;
const CACHE_FILE_MODE = 0o600;
const CACHE_SESSIONS_DIR = "sessions";
const CACHE_RECORD_SUFFIX = ".json";
/** A temporary record older than this may belong to a crashed writer. */
const CACHE_TMP_TTL_MS = 60 * 60 * 1000;

/** User-turn events that carry something the user actually wrote. */
const AUTHORED_USER_KINDS = new Set(["user", "user-approval"]);

/**
 * Text blocks of one content array. Images and reasoning are not conversation
 * text and are deliberately skipped.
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
 * @param {boolean} native
 * @returns {boolean}
 */
function isAuthoredUserMessage(event, native) {
  const kind = event?.data?.source?.kind;
  if (native) return kind === "user";
  if (kind === undefined) return true;
  return typeof kind === "string" && AUTHORED_USER_KINDS.has(kind);
}

/**
 * One searchable conversation message.
 *
 * @typedef {object} SessionMessage
 * @property {number} seq Session event sequence of the source event.
 * @property {"user" | "assistant"} role
 * @property {string} text Original-case text the user or the assistant wrote.
 */

/**
 * Extract the newest display title, the ordered user/assistant messages and
 * the last activity time from a batch of session events.
 *
 * `tool/call` events are skipped on purpose: their arguments are command lines
 * and paths, not conversation, and the persisted index must not carry them.
 * Events without a numeric `seq` fall back to `baseSeq + index`, which keeps
 * incremental batch reads from reusing sequence numbers.
 *
 * @param {readonly unknown[]} events
 * @param {number} [baseSeq]
 * @param {boolean} [native] Use the host's stricter user-source rule.
 * @returns {{ title: string | null, messages: SessionMessage[],
 *   updatedAt: number }}
 */
export function collectSessionMessages(events, baseSeq = 0, native = false) {
  let title = null;
  let updatedAt = 0;
  /** @type {SessionMessage[]} */
  const messages = [];
  if (!Array.isArray(events)) return { title, messages, updatedAt };
  for (let index = 0; index < events.length; index += 1) {
    const raw = events[index];
    if (!raw || typeof raw !== "object") continue;
    const event = /** @type {{ type?: unknown, time?: unknown, data?: unknown,
     *   seq?: unknown }} */ (raw);
    if (
      typeof event.time === "number" &&
      Number.isFinite(event.time) &&
      event.time > updatedAt
    )
      updatedAt = event.time;
    const seq =
      typeof event.seq === "number" && Number.isFinite(event.seq)
        ? event.seq
        : baseSeq + index;
    if (event.type === "session/title") {
      const next = /** @type {{ title?: unknown }} */ (event.data ?? {}).title;
      if (typeof next === "string" && next.trim() !== "") title = next.trim();
    } else if (event.type === "user/message") {
      if (!isAuthoredUserMessage(/** @type {any} */ (event), native)) continue;
      const text = textBlocks(
        /** @type {{ content?: unknown }} */ (event.data ?? {}).content,
      ).replace(/\n+$/u, "");
      if (text !== "") messages.push({ seq, role: "user", text });
    } else if (event.type === "assistant/message") {
      const message = /** @type {{ message?: { content?: unknown } }} */ (
        event.data ?? {}
      ).message;
      const text = textBlocks(message?.content).replace(/\n+$/u, "");
      if (text !== "") messages.push({ seq, role: "assistant", text });
    }
  }
  return { title, messages, updatedAt };
}

/**
 * Extract searchable text, the newest display title and the last activity time
 * from a batch of session events.
 *
 * @param {readonly unknown[]} events
 * @returns {{ title: string | null, text: string, updatedAt: number }}
 */
export function collectSessionSearchText(events) {
  const { title, messages, updatedAt } = collectSessionMessages(events);
  let text = "";
  for (const message of messages) text += `${message.text}\n`;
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
  // `end` is exclusive: a low surrogate there means the pair starts at
  // `end - 1`, so including the low half keeps the pair whole.
  if (end < size && (text.charCodeAt(end) & 0xfc00) === 0xdc00) end += 1;
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  const lead = start > 0 ? "…" : "";
  const tail = end < size ? "…" : "";
  return capSnippet(`${lead}${body}${tail}`);
}

/**
 * Trim a snippet to {@link SNIPPET_MAX_UNITS} without splitting a surrogate
 * pair at the cut.
 *
 * @param {string} value
 * @returns {string}
 */
function capSnippet(value) {
  if (value.length <= SNIPPET_MAX_UNITS) return value;
  let end = SNIPPET_MAX_UNITS - 1;
  if ((value.charCodeAt(end - 1) & 0xfc00) === 0xd800) end -= 1;
  return `${value.slice(0, end)}…`;
}

/**
 * Quote the head and the tail of a match that spans too much text for one
 * readable window, keeping both matched ends and the clipped middle.
 *
 * @param {string} left
 * @param {string} right
 * @returns {string}
 */
function joinExcerpts(left, right) {
  return capSnippet(
    `${left} … ${right}`
      .replace(/…(?:\s*…)+/gu, "…")
      .replace(/\s+/gu, " ")
      .trim(),
  );
}

/**
 * Up to `limit` occurrence offsets of one term, in order.
 *
 * @param {string} lower
 * @param {string} term
 * @param {number} limit
 * @returns {number[]}
 */
function occurrenceOffsets(lower, term, limit = POSITION_SAMPLES) {
  const out = [];
  if (term === "") return out;
  let from = 0;
  while (out.length < limit) {
    const at = lower.indexOf(term, from);
    if (at < 0) break;
    out.push(at);
    from = at + term.length;
  }
  return out;
}

/**
 * Occurrence count of one term, capped at {@link HITS_PER_TERM}.
 *
 * @param {string} lower
 * @param {string} term
 * @returns {number}
 */
function occurrences(lower, term) {
  let count = 0;
  if (term === "") return count;
  let from = 0;
  while (count < HITS_PER_TERM) {
    const at = lower.indexOf(term, from);
    if (at < 0) break;
    count += 1;
    from = at + term.length;
  }
  return count;
}

/**
 * The tightest window that still contains one occurrence of every term.
 *
 * @param {readonly number[][]} positionsByTerm sampled offsets per term
 * @param {number} termCount
 * @returns {{ start: number, span: number } | null}
 */
function coveringWindow(positionsByTerm, termCount) {
  if (positionsByTerm.length !== termCount) return null;
  /** @type {{ at: number, term: number }[]} */
  const flat = [];
  positionsByTerm.forEach((positions, term) => {
    for (const at of positions) flat.push({ at, term });
  });
  if (flat.length === 0) return null;
  flat.sort((a, b) => a.at - b.at || a.term - b.term);
  const seen = new Array(termCount).fill(0);
  let covered = 0;
  let left = 0;
  let bestStart = -1;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (let right = 0; right < flat.length; right += 1) {
    const term = flat[right].term;
    if (seen[term] === 0) covered += 1;
    seen[term] += 1;
    while (covered === termCount && left <= right) {
      const span = flat[right].at - flat[left].at;
      if (span < bestSpan) {
        bestSpan = span;
        bestStart = flat[left].at;
      }
      const first = flat[left].term;
      seen[first] -= 1;
      if (seen[first] === 0) covered -= 1;
      left += 1;
    }
  }
  if (bestStart < 0) return null;
  return { start: bestStart, span: bestSpan };
}

/**
 * Where the private conversation cache lives.
 *
 * `DSH_PROFILE_DIR` is used when the host exposes it (profile-launched CLI),
 * but the Desktop host process does not set it, so the shared DSH-home cache is
 * the normal location. Session storage itself is global to the DSH home, and a
 * cached record only becomes searchable after `list()` confirms its session
 * with a matching fingerprint, so a shared directory cannot leak a deleted or
 * foreign-profile conversation.
 *
 * The fallback also honors `DSH_HOME`, because that is the root the running
 * Host actually resolves its session store from.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function searchCacheDir(env = process.env) {
  const profileDir =
    typeof env?.DSH_PROFILE_DIR === "string" ? env.DSH_PROFILE_DIR.trim() : "";
  if (profileDir !== "") return join(profileDir, "cache", "global-pins-search");
  const home =
    typeof env?.DSH_HOME === "string" && env.DSH_HOME.trim() !== ""
      ? env.DSH_HOME.trim()
      : join(homedir(), ".dsh");
  return join(home, "cache", "global-pins-search");
}

/**
 * The `dev:ino` prefix of a JSONL durability revision, or null for a token
 * that cannot prove which stored file it describes (for example an in-memory
 * counter). Only such a file identity may be persisted and trusted later.
 *
 * @param {string} revision
 * @returns {string | null}
 */
function revisionStore(revision) {
  const match = /^(\d+):(\d+):\d+:\d+:\d+$/u.exec(revision);
  return match === null ? null : `${match[1]}:${match[2]}`;
}

/**
 * Whether two revisions prove they describe different stored files.
 *
 * @param {string} prior
 * @param {string} next
 * @returns {boolean}
 */
function differentStore(prior, next) {
  const before = revisionStore(prior);
  const after = revisionStore(next);
  return before !== null && after !== null && before !== after;
}

/**
 * Lowercase view of one message, computed once and kept out of the cache.
 *
 * @param {SessionMessage} message
 * @returns {string}
 */
function messageLower(message) {
  if (typeof message.lower !== "string")
    message.lower = message.text.toLowerCase();
  return message.lower;
}

/**
 * @param {SessionSearchEntry} entry
 * @returns {string}
 */
function titleInitials(entry) {
  if (typeof entry.titleInitials !== "string")
    entry.titleInitials = initialsOfText(entry.title);
  return entry.titleInitials;
}

/**
 * Whether an ASCII term may be looked up as CJK pinyin initials.
 *
 * @param {string} term
 * @returns {boolean}
 */
function initialsTerm(term) {
  return (
    term.length >= INITIALS_MIN_UNITS &&
    /^[a-z0-9]+$/u.test(term) &&
    /[a-z]/u.test(term)
  );
}

/**
 * Whether two strings are at most one insertion, deletion or substitution
 * apart. Used only by the lowest-priority typo tier.
 *
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
function withinOneEdit(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

/**
 * The first offset in `lower` whose window is within one edit of `term`, or
 * -1. Candidates are seeded from the first two term characters, which keeps a
 * typo scan bounded even for very long messages.
 *
 * @param {string} lower
 * @param {string} term
 * @returns {number}
 */
function fuzzyOffset(lower, term) {
  const size = term.length;
  if (size < FUZZY_MIN_UNITS || lower.length < size - 1) return -1;
  /** @type {Set<number>} */
  const starts = new Set();
  for (const seed of new Set([term[0], term[1]])) {
    let from = 0;
    while (starts.size < 256) {
      const at = lower.indexOf(seed, from);
      if (at < 0) break;
      starts.add(at);
      if (at > 0) starts.add(at - 1);
      from = at + 1;
    }
    if (starts.size >= 256) break;
  }
  for (const start of [...starts].sort((a, b) => a - b)) {
    for (const length of [size - 1, size, size + 1]) {
      if (length <= 0) continue;
      const end = Math.min(lower.length, start + length);
      if (end - start !== length) continue;
      if (withinOneEdit(lower.slice(start, end), term)) return start;
    }
  }
  return -1;
}

/**
 * Trim text for preview and context reads without splitting a surrogate pair.
 *
 * @param {string} value
 * @param {number} max
 * @returns {string}
 */
export function clipText(value, max = CONTEXT_MESSAGE_MAX_UNITS) {
  if (value.length <= max) return value;
  let end = max - 1;
  if ((value.charCodeAt(end - 1) & 0xfc00) === 0xd800) end -= 1;
  return `${value.slice(0, end)}…`;
}

/**
 * Clip text around an anchor so a match far into a huge message stays visible.
 *
 * @param {string} value
 * @param {number} at
 * @param {number} max
 * @returns {string}
 */
function clipAround(value, at, max) {
  if (value.length <= max) return value;
  const anchor = Math.min(Math.max(at, 0), value.length - 1);
  const room = max - 2;
  let start = Math.max(0, anchor - Math.floor(room / 3));
  if (start + room > value.length) start = value.length - room;
  start = Math.max(0, start);
  let end = Math.min(value.length, start + room);
  if (start > 0 && (value.charCodeAt(start) & 0xfc00) === 0xdc00) start -= 1;
  if (end < value.length && (value.charCodeAt(end) & 0xfc00) === 0xdc00)
    end += 1;
  const head = start > 0 ? "…" : "";
  const tail = end < value.length ? "…" : "";
  const budget = max - head.length - tail.length;
  let body = value.slice(start, end);
  if (body.length > budget) {
    body = body.slice(0, budget);
    if ((body.charCodeAt(body.length - 1) & 0xfc00) === 0xd800)
      body = body.slice(0, -1);
  }
  return `${head}${body}${tail}`;
}

/**
 * One bit for a lowercase ASCII letter, 0 for anything else.
 *
 * @param {number} code
 * @returns {number}
 */
function asciiLetterBit(code) {
  if (code >= 97 && code <= 122) return 1 << (code - 97);
  if (code >= 65 && code <= 90) return 1 << (code - 65);
  return 0;
}

/**
 * @param {string} term
 * @returns {number}
 */
function termLetterBits(term) {
  let bits = 0;
  for (const char of term) bits |= asciiLetterBit(char.charCodeAt(0));
  return bits;
}

/**
 * Whether every required letter bit is present. Digits and non-ASCII
 * characters contribute no bit, so they never reject a candidate.
 *
 * @param {number} mask
 * @param {number} bits
 * @returns {boolean}
 */
function maskCovers(mask, bits) {
  return (mask & bits) === bits;
}

/**
 * A typo may drop or substitute one character, so one missing distinct letter
 * is still worth scanning.
 *
 * @param {number} mask
 * @param {number} bits
 * @returns {boolean}
 */
function maskAllowsOneMissing(mask, bits) {
  let missing = 0;
  let rest = bits & ~mask;
  while (rest !== 0) {
    missing += 1;
    if (missing > 1) return false;
    rest &= rest - 1;
  }
  return true;
}

/**
 * @param {string} gram three lowercase initials characters
 * @returns {[number, number]}
 */
function gramBitIndexes(gram) {
  const h =
    ((gram.charCodeAt(0) * 31 + gram.charCodeAt(1)) * 31 +
      gram.charCodeAt(2)) >>>
    0;
  const mixed = Math.imul(h ^ (h >>> 16), 2654435761) >>> 0;
  return [h & (GRAM_BITS - 1), mixed & (GRAM_BITS - 1)];
}

/**
 * @param {Uint32Array} grams
 * @param {string} gram
 */
function setGram(grams, gram) {
  for (const bit of gramBitIndexes(gram)) grams[bit >>> 5] |= 1 << (bit & 31);
}

/**
 * @param {Uint32Array} grams
 * @param {string} gram
 * @returns {boolean}
 */
function hasGram(grams, gram) {
  for (const bit of gramBitIndexes(gram))
    if ((grams[bit >>> 5] & (1 << (bit & 31))) === 0) return false;
  return true;
}

/**
 * A Bloom filter over every initials 3-gram of one conversation. A term whose
 * 3-grams are not all possible cannot be a pinyin hit, so the expensive scan
 * is skipped. False positives only cost a scan, never a wrong result.
 *
 * @param {SessionSearchEntry} entry
 * @param {string} term
 * @returns {boolean}
 */
function gramsAllow(entry, term) {
  const grams = entry.initialsGrams;
  if (grams === null || term.length < 3) return true;
  for (let index = 0; index + 3 <= term.length; index += 1)
    if (!hasGram(grams, term.slice(index, index + 3))) return false;
  return true;
}

/**
 * Fold one text into an entry's fast-reject masks and initials 3-gram filter.
 *
 * @param {SessionSearchEntry} entry
 * @param {string} text
 */
function addTextMasks(entry, text) {
  let literal = entry.literalMask;
  let initials = entry.initialsMask;
  let grams = entry.initialsGrams;
  let window = "";
  const push = (initial) => {
    window += initial;
    if (window.length > 3) window = window.slice(window.length - 3);
    if (window.length !== 3) return;
    if (grams === null) grams = new Uint32Array(GRAM_WORDS);
    setGram(grams, window);
  };
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      const bit = asciiLetterBit(code);
      if (bit !== 0) {
        literal |= bit;
        initials |= bit;
        push(String.fromCharCode(code >= 65 && code <= 90 ? code + 32 : code));
      } else if (code >= 48 && code <= 57) {
        push(String.fromCharCode(code));
      }
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      index += 1;
      continue;
    }
    const initial = hanInitial(code);
    if (initial === "") continue;
    initials |= asciiLetterBit(initial.charCodeAt(0));
    push(initial);
  }
  entry.literalMask = literal;
  entry.initialsMask = initials;
  entry.initialsGrams = grams;
}

/**
 * Build the masks once per entry, after which every query filters in O(1).
 *
 * @param {SessionSearchEntry} entry
 */
function ensureMasks(entry) {
  if (entry.masksReady) return;
  entry.masksReady = true;
  for (const message of entry.messages) addTextMasks(entry, message.text);
}

/**
 * @typedef {object} SearchFilter
 * @property {string[]} [sessionIds]
 * @property {string | string[]} [cwd]
 */

/**
 * Normalize the optional search filter. Unknown keys and bad types are
 * ignored so an older caller can pass nothing at all.
 *
 * @param {unknown} value
 * @returns {{ ids: Set<string> | null, cwds: Set<string> | null } | null}
 */
function normalizeFilter(value) {
  if (!value || typeof value !== "object") return null;
  const filter = /** @type {SearchFilter} */ (value);
  const ids = Array.isArray(filter.sessionIds)
    ? new Set(filter.sessionIds.filter((id) => typeof id === "string"))
    : null;
  const cwds =
    typeof filter.cwd === "string"
      ? new Set([filter.cwd])
      : Array.isArray(filter.cwd)
        ? new Set(filter.cwd.filter((cwd) => typeof cwd === "string"))
        : null;
  if (ids === null && cwds === null) return null;
  return { ids, cwds };
}

/**
 * The exact tier: every term appears as a substring of the title or the
 * message body, and the quoted window is the tightest one inside a message.
 *
 * @param {SessionSearchEntry} entry
 * @param {string[]} terms
 * @param {string} phrase
 * @param {number} maxTermLength
 * @returns {ScoredHit | null}
 */
function exactHit(entry, terms, phrase, maxTermLength) {
  const titleLower = entry.titleLower;
  const messages = entry.messages;
  ensureMasks(entry);
  /** @type {number[][][]} */
  const perMessage = messages.map(() => terms.map(() => []));
  let bodyAll = true;
  let titleAll = true;
  let hits = 0;
  for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
    const term = terms[termIndex];
    const titleAt = titleLower.indexOf(term);
    const bits = termLetterBits(term);
    // A title miss plus a letter the body never contains proves the term is
    // absent without touching the message text.
    if (titleAt < 0 && !maskCovers(entry.literalMask, bits)) return null;
    if (titleAt < 0) titleAll = false;
    else hits += occurrences(titleLower, term);
    let anywhere = false;
    for (
      let messageIndex = 0;
      messageIndex < messages.length;
      messageIndex += 1
    ) {
      const lower = messageLower(messages[messageIndex]);
      if (lower.indexOf(term) < 0) continue;
      anywhere = true;
      perMessage[messageIndex][termIndex] = occurrenceOffsets(lower, term);
      hits += occurrences(lower, term);
    }
    if (!anywhere) bodyAll = false;
    if (!anywhere && titleAt < 0) return null;
  }
  /** @type {{ start: number, span: number } | null} */
  let window = null;
  let windowMessage = -1;
  let bestMessage = -1;
  let bestCoverage = -1;
  for (
    let messageIndex = 0;
    messageIndex < messages.length;
    messageIndex += 1
  ) {
    const positions = perMessage[messageIndex];
    let covered = 0;
    for (const list of positions) if (list.length > 0) covered += 1;
    if (covered > bestCoverage) {
      bestCoverage = covered;
      bestMessage = messageIndex;
    }
    const candidate = coveringWindow(positions, terms.length);
    if (
      candidate !== null &&
      (window === null || candidate.span < window.span)
    ) {
      window = candidate;
      windowMessage = messageIndex;
    }
  }
  let snippet = "";
  let seq = -1;
  if (window !== null && windowMessage >= 0) {
    const message = messages[windowMessage];
    seq = message.seq;
    if (window.span > SNIPPET_FAR_SPAN) {
      snippet = joinExcerpts(
        snippetAround(message.text, window.start, maxTermLength),
        snippetAround(message.text, window.start + window.span, maxTermLength),
      );
    } else {
      snippet = snippetAround(
        message.text,
        window.start,
        Math.max(1, window.span + maxTermLength),
      );
    }
  } else if (bestMessage >= 0 && bestCoverage > 0) {
    const message = messages[bestMessage];
    seq = message.seq;
    let first = -1;
    for (const list of perMessage[bestMessage]) {
      if (list.length === 0) continue;
      first = first < 0 ? list[0] : Math.min(first, list[0]);
    }
    snippet = snippetAround(message.text, first, maxTermLength);
  }
  return {
    sessionId: entry.id,
    title: entry.title,
    cwd: entry.cwd,
    updatedAt: entry.updatedAt,
    hits,
    snippet,
    match:
      bodyAll && titleAll
        ? "both"
        : bodyAll
          ? "body"
          : titleAll
            ? "title"
            : "mixed",
    seq,
    tier: "exact",
    phrase:
      titleLower.includes(phrase) ||
      messages.some((message) => messageLower(message).includes(phrase)),
    bodyAll,
    titleAll,
    distance: window === null ? -1 : window.span,
  };
}

/**
 * Which tier one message matches at, used by `context()`.
 *
 * @param {SessionMessage} message
 * @param {string[]} terms
 * @returns {'exact' | 'pinyin' | 'fuzzy' | null}
 */
function messageTier(message, terms) {
  const lower = messageLower(message);
  let exact = true;
  for (const term of terms) {
    if (!lower.includes(term)) {
      exact = false;
      break;
    }
  }
  if (exact) return "exact";
  let pinyin = true;
  for (const term of terms) {
    if (lower.includes(term)) continue;
    if (initialsTerm(term) && initialsContains(message.text, term)) continue;
    pinyin = false;
    break;
  }
  if (pinyin) return "pinyin";
  for (const term of terms) {
    if (lower.includes(term)) continue;
    if (fuzzyOffset(lower, term) >= 0) continue;
    return null;
  }
  return "fuzzy";
}

/**
 * Offset in one message where its match starts, so context can centre the
 * clipped text on the hit instead of always quoting the message head.
 *
 * @param {SessionMessage} message
 * @param {string[]} terms
 * @param {'exact' | 'pinyin' | 'fuzzy'} tier
 * @returns {number}
 */
function messageMatchOffset(message, terms, tier) {
  const lower = messageLower(message);
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0) return at;
  }
  if (tier === "pinyin") {
    for (const term of terms) {
      const at = initialsIndexOf(message.text, term);
      if (at >= 0) return at;
    }
  }
  if (tier === "fuzzy") {
    for (const term of terms) {
      const at = fuzzyOffset(lower, term);
      if (at >= 0) return at;
    }
  }
  return 0;
}

/**
 * The pinyin tier: every term matches the title or a message either literally
 * or, for an ASCII term, as the pinyin initials of CJK text. It never competes
 * with exact hits; `search()` appends these after every exact result.
 *
 * @param {SessionSearchEntry} entry
 * @param {string[]} terms
 * @returns {ScoredHit | null}
 */
function pinyinHit(entry, terms, maxTermLength) {
  const titleLower = entry.titleLower;
  const initials = titleInitials(entry);
  ensureMasks(entry);
  let titleAll = true;
  let bodyAll = true;
  let hits = 0;
  let bestMessage = -1;
  let bestAt = -1;
  for (const term of terms) {
    const asInitials = initialsTerm(term);
    const bits = termLetterBits(term);
    const titleExact = titleLower.includes(term);
    const titlePinyin = !titleExact && asInitials && initials.includes(term);
    if (!titleExact && !titlePinyin) titleAll = false;
    else hits += 1;
    const literalPossible = maskCovers(entry.literalMask, bits);
    const pinyinPossible =
      asInitials &&
      maskCovers(entry.initialsMask, bits) &&
      gramsAllow(entry, term);
    if (!literalPossible && !pinyinPossible) {
      if (!titleExact && !titlePinyin) return null;
      continue;
    }
    let bodyFound = false;
    let messageIndex = -1;
    let at = -1;
    if (literalPossible) {
      for (let index = 0; index < entry.messages.length; index += 1) {
        const message = entry.messages[index];
        const found = messageLower(message).indexOf(term);
        if (found < 0) continue;
        bodyFound = true;
        messageIndex = index;
        at = found;
        break;
      }
    }
    if (!bodyFound && pinyinPossible) {
      for (let index = 0; index < entry.messages.length; index += 1) {
        const found = initialsIndexOf(entry.messages[index].text, term);
        if (found < 0) continue;
        bodyFound = true;
        messageIndex = index;
        at = found;
        break;
      }
    }
    if (!bodyFound) bodyAll = false;
    if (!titleExact && !titlePinyin && !bodyFound) return null;
    if (messageIndex >= 0 && bestMessage < 0) {
      bestMessage = messageIndex;
      bestAt = at;
    }
  }
  let snippet = "";
  let seq = -1;
  if (bestMessage >= 0) {
    const message = entry.messages[bestMessage];
    seq = message.seq;
    snippet = snippetAround(message.text, Math.max(bestAt, 0), maxTermLength);
  }
  return {
    sessionId: entry.id,
    title: entry.title,
    cwd: entry.cwd,
    updatedAt: entry.updatedAt,
    hits,
    snippet,
    match:
      bodyAll && titleAll
        ? "both"
        : bodyAll
          ? "body"
          : titleAll
            ? "title"
            : "mixed",
    seq,
    tier: "pinyin",
    phrase: false,
    bodyAll,
    titleAll,
    distance: -1,
  };
}

/**
 * The typo tier: every term matches the title or a message within one edit.
 * `search()` only asks for these when nothing matched exactly or by pinyin, so
 * they can never displace or reorder a real hit.
 *
 * @param {SessionSearchEntry} entry
 * @param {string[]} terms
 * @param {number} maxTermLength
 * @returns {ScoredHit | null}
 */
function fuzzyHit(entry, terms, maxTermLength) {
  const titleLower = entry.titleLower;
  ensureMasks(entry);
  let titleAll = true;
  let bodyAll = true;
  let bestMessage = -1;
  let bestAt = -1;
  for (const term of terms) {
    if (term.length < FUZZY_MIN_UNITS) return null;
    const bits = termLetterBits(term);
    const titleMatched =
      titleLower.includes(term) || fuzzyOffset(titleLower, term) >= 0;
    if (!titleMatched) titleAll = false;
    // One edit can lose at most one distinct letter; more missing letters prove
    // the term cannot exist in the body no matter how it is mis-typed.
    if (!maskAllowsOneMissing(entry.literalMask, bits)) {
      if (!titleMatched) return null;
      continue;
    }
    let bodyFound = false;
    let messageIndex = -1;
    let at = -1;
    for (let index = 0; index < entry.messages.length; index += 1) {
      const message = entry.messages[index];
      const lower = messageLower(message);
      const found = lower.indexOf(term);
      if (found >= 0) {
        bodyFound = true;
        messageIndex = index;
        at = found;
        break;
      }
      const approx = fuzzyOffset(lower, term);
      if (approx >= 0) {
        bodyFound = true;
        messageIndex = index;
        at = approx;
        break;
      }
    }
    if (!bodyFound) bodyAll = false;
    if (!titleMatched && !bodyFound) return null;
    if (messageIndex >= 0 && bestMessage < 0) {
      bestMessage = messageIndex;
      bestAt = at;
    }
  }
  let snippet = "";
  let seq = -1;
  if (bestMessage >= 0) {
    const message = entry.messages[bestMessage];
    seq = message.seq;
    snippet = snippetAround(message.text, Math.max(bestAt, 0), maxTermLength);
  }
  return {
    sessionId: entry.id,
    title: entry.title,
    cwd: entry.cwd,
    updatedAt: entry.updatedAt,
    hits: terms.length,
    snippet,
    match:
      bodyAll && titleAll
        ? "both"
        : bodyAll
          ? "body"
          : titleAll
            ? "title"
            : "mixed",
    seq,
    tier: "fuzzy",
    phrase: false,
    bodyAll,
    titleAll,
    distance: -1,
  };
}

function compareExact(a, b) {
  if (a.phrase !== b.phrase) return a.phrase ? -1 : 1;
  if (a.bodyAll !== b.bodyAll) return a.bodyAll ? -1 : 1;
  if (a.distance !== b.distance) {
    if (a.distance < 0) return 1;
    if (b.distance < 0) return -1;
    return a.distance - b.distance;
  }
  if (a.titleAll !== b.titleAll) return a.titleAll ? -1 : 1;
  if (a.hits !== b.hits) return b.hits - a.hits;
  return b.updatedAt - a.updatedAt;
}

/**
 * @param {string} id
 * @returns {string}
 */
function cacheRecordName(id) {
  const encoded = Buffer.from(id, "utf8").toString("base64url");
  return `${encoded}${CACHE_RECORD_SUFFIX}`;
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * @typedef {object} CacheRecord
 * @property {number} v
 * @property {string} id
 * @property {number} createdAt
 * @property {number} count
 * @property {number | null} bytes
 * @property {string} title
 * @property {string} cwd
 * @property {number} updatedAt
 * @property {Array<{ seq: number, role: string, text: string }>} messages
 * @property {string} revision Durable revision persisted for a later start.
 * @property {number} [literalMask] Cached lowercase-letter mask.
 * @property {number} [initialsMask] Cached pinyin-initial letter mask.
 * @property {string} [initialsGrams] Base64 of the cached 3-gram filter.
 */

/**
 * @typedef {object} SessionSearchEntry
 * @property {string} id
 * @property {string} title
 * @property {string} titleLower
 * @property {string} cwd
 * @property {number} createdAt Durable header creation time.
 * @property {number} updatedAt
 * @property {number} count Events consumed so far.
 * @property {number | null} bytes Stored byte size at `count`, when reported.
 * @property {string} revision Revision observed for the consumed prefix.
 * @property {boolean} trusted Whether this revision was observed in-process or
 *   persisted as a durable file identity, so it may guide an append decision.
 * @property {SessionMessage[]} messages Ordered conversation messages.
 * @property {boolean} dirty In-memory state is ahead of the cache record.
 * @property {boolean} masksReady Fast-reject masks are built for `messages`.
 * @property {number} literalMask Lowercase ASCII letters in the messages.
 * @property {number} initialsMask ASCII letters reachable as pinyin initials.
 * @property {Uint32Array | null} initialsGrams Bloom filter of initials 3-grams.
 */

/**
 * @typedef {object} SessionSearchHit
 * @property {string} sessionId
 * @property {string} title
 * @property {string} cwd
 * @property {number} updatedAt
 * @property {number} hits
 * @property {string} snippet
 * @property {'title' | 'body' | 'both' | 'mixed'} match
 * @property {number} [seq] Session event sequence of the quoted message.
 * @property {'exact' | 'pinyin' | 'fuzzy'} [tier] Which matching tier found it.
 */

/**
 * Internal hit with the ranking signals kept alongside the public fields.
 *
 * @typedef {SessionSearchHit & {
 *   phrase: boolean,
 *   bodyAll: boolean,
 *   titleAll: boolean,
 *   distance: number,
 *   seq: number,
 *   tier: 'exact' | 'pinyin' | 'fuzzy',
 * }} ScoredHit
 */

/**
 * @param {string} id
 * @param {number} createdAt
 * @returns {SessionSearchEntry}
 */
function emptyEntry(id, createdAt) {
  return {
    id,
    title: "",
    titleLower: "",
    cwd: "",
    createdAt,
    updatedAt: 0,
    count: 0,
    bytes: null,
    revision: "",
    trusted: false,
    messages: [],
    dirty: false,
    masksReady: false,
    literalMask: 0,
    initialsMask: 0,
    initialsGrams: null,
  };
}

/**
 * Validate one decoded cache record and turn it into an entry.
 *
 * @param {unknown} value
 * @param {string} name File name the record was read from.
 * @returns {SessionSearchEntry | null}
 */
function recordToEntry(value, name) {
  if (!value || typeof value !== "object") return null;
  const record = /** @type {Partial<CacheRecord>} */ (value);
  if (record.v !== CACHE_VERSION) return null;
  if (typeof record.id !== "string" || record.id === "") return null;
  if (name !== cacheRecordName(record.id)) return null;
  if (!isFiniteNumber(record.createdAt)) return null;
  if (!Number.isInteger(record.count) || record.count < 0) return null;
  if (record.bytes !== null && !isFiniteNumber(record.bytes)) return null;
  if (typeof record.title !== "string") return null;
  if (typeof record.cwd !== "string") return null;
  if (!isFiniteNumber(record.updatedAt)) return null;
  if (!Array.isArray(record.messages)) return null;
  /** @type {SessionMessage[]} */
  const messages = [];
  for (const raw of record.messages) {
    if (!raw || typeof raw !== "object") return null;
    const message = /** @type {Record<string, unknown>} */ (raw);
    if (!Number.isInteger(message.seq) || Number(message.seq) < 0) return null;
    if (message.role !== "user" && message.role !== "assistant") return null;
    if (typeof message.text !== "string") return null;
    messages.push({
      seq: Number(message.seq),
      role: /** @type {"user" | "assistant"} */ (message.role),
      text: message.text,
    });
  }
  const revision = typeof record.revision === "string" ? record.revision : "";
  // Only a file identity (`dev:ino:size:mtimeNs:ctimeNs`) is meaningful after a
  // restart; an in-memory counter token would falsely match another instance.
  const trusted = revisionStore(revision) !== null;
  let masksReady = false;
  let literalMask = 0;
  let initialsMask = 0;
  /** @type {Uint32Array | null} */
  let initialsGrams = null;
  if (
    Number.isInteger(record.literalMask) &&
    Number.isInteger(record.initialsMask) &&
    Number(record.literalMask) >= 0 &&
    Number(record.literalMask) < 1 << 26 &&
    Number(record.initialsMask) >= 0 &&
    Number(record.initialsMask) < 1 << 26
  ) {
    masksReady = true;
    literalMask = Number(record.literalMask);
    initialsMask = Number(record.initialsMask);
    if (typeof record.initialsGrams === "string") {
      const bytes = Buffer.from(record.initialsGrams, "base64");
      if (bytes.length === GRAM_WORDS * 4) {
        initialsGrams = new Uint32Array(GRAM_WORDS);
        for (let index = 0; index < GRAM_WORDS; index += 1)
          initialsGrams[index] = bytes.readUInt32LE(index * 4);
      }
    }
  }
  return {
    id: record.id,
    title: record.title,
    titleLower: record.title.toLowerCase(),
    cwd: record.cwd,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    count: record.count,
    bytes: record.bytes ?? null,
    revision: trusted ? revision : "",
    trusted,
    messages,
    dirty: false,
    masksReady,
    literalMask,
    initialsMask,
    initialsGrams,
  };
}

/**
 * @param {SessionSearchEntry} entry
 * @returns {CacheRecord}
 */
function entryToRecord(entry) {
  return {
    v: CACHE_VERSION,
    id: entry.id,
    createdAt: entry.createdAt,
    count: entry.count,
    bytes: entry.bytes,
    title: entry.title,
    cwd: entry.cwd,
    updatedAt: entry.updatedAt,
    messages: entry.messages.map((message) => ({
      seq: message.seq,
      role: message.role,
      text: message.text,
    })),
    revision: entry.revision,
    ...(entry.masksReady
      ? {
          literalMask: entry.literalMask,
          initialsMask: entry.initialsMask,
          ...(entry.initialsGrams === null
            ? {}
            : {
                initialsGrams: Buffer.from(
                  entry.initialsGrams.buffer,
                  entry.initialsGrams.byteOffset,
                  entry.initialsGrams.byteLength,
                ).toString("base64"),
              }),
        }
      : {}),
  };
}

/**
 * One private directory of per-session index records.
 *
 * A single record is replaced through a temporary file plus rename, so a
 * crashed or concurrent writer never leaves a half-written record behind. Every
 * failure is reported through {@link ConversationCache.error} and otherwise
 * ignored: without a usable directory the index still works from memory.
 */
class ConversationCache {
  /** @type {string | null} */
  #dir;
  /** @type {string} */
  #sessionsDir = "";
  #ready = false;
  #error = "";
  #errorEpoch = 0;

  /**
   * @param {unknown} dir
   */
  constructor(dir) {
    this.#dir = typeof dir === "string" && dir !== "" ? dir : null;
  }

  /** @returns {string} */
  get error() {
    return this.#error;
  }

  /** @returns {number} */
  get errorEpoch() {
    return this.#errorEpoch;
  }

  /** Forget an error a later successful pass proved stale. */
  clearError() {
    this.#error = "";
  }

  /**
   * Confirm the cache directory is usable, retrying setup after a failure.
   *
   * @returns {Promise<boolean>}
   */
  async probe() {
    return this.#ensure();
  }

  /**
   * @param {string} message
   */
  #fail(message) {
    this.#error = message;
    this.#errorEpoch += 1;
  }

  /**
   * @returns {Promise<boolean>} whether records can be read and written.
   */
  async #ensure() {
    if (this.#dir === null) return false;
    if (this.#ready) return true;
    try {
      await mkdir(this.#dir, { recursive: true, mode: CACHE_DIR_MODE });
      await chmod(this.#dir, CACHE_DIR_MODE).catch(() => {});
      const sessionsDir = join(this.#dir, CACHE_SESSIONS_DIR);
      await mkdir(sessionsDir, { recursive: true, mode: CACHE_DIR_MODE });
      await chmod(sessionsDir, CACHE_DIR_MODE).catch(() => {});
      this.#sessionsDir = sessionsDir;
      this.#ready = true;
      return true;
    } catch (error) {
      this.#fail(`conversation cache unavailable: ${describeError(error)}`);
      return false;
    }
  }

  /**
   * Read every valid record. Invalid or unreadable records are removed so the
   * affected sessions are rebuilt from their logs by the next refresh.
   *
   * @returns {Promise<SessionSearchEntry[]>}
   */
  async load() {
    if (!(await this.#ensure())) return [];
    let names;
    try {
      names = await readdir(this.#sessionsDir);
    } catch (error) {
      this.#ready = false;
      this.#fail(`conversation cache unreadable: ${describeError(error)}`);
      return [];
    }
    /** @type {SessionSearchEntry[]} */
    const entries = [];
    for (const name of names) {
      if (name.endsWith(".tmp")) {
        // Another process may be mid-write: keep a fresh temporary file and
        // only reclaim one old enough to be a crashed writer's leftover.
        const path = join(this.#sessionsDir, name);
        let age = 0;
        try {
          age = Date.now() - (await stat(path)).mtimeMs;
        } catch {
          continue;
        }
        if (age > CACHE_TMP_TTL_MS) await this.#discard(path);
        continue;
      }
      if (!name.endsWith(CACHE_RECORD_SUFFIX)) continue;
      const path = join(this.#sessionsDir, name);
      let entry = null;
      try {
        const raw = await readFile(path, "utf8");
        entry = recordToEntry(JSON.parse(raw), name);
      } catch {
        entry = null;
      }
      if (entry === null) await this.#discard(path);
      else entries.push(entry);
    }
    return entries;
  }

  /**
   * @param {SessionSearchEntry} entry
   * @returns {Promise<boolean>}
   */
  async save(entry) {
    if (!(await this.#ensure())) return false;
    const target = join(this.#sessionsDir, cacheRecordName(entry.id));
    const temp = join(
      this.#sessionsDir,
      `.${cacheRecordName(entry.id)}.${process.pid}.${Math.random()
        .toString(36)
        .slice(2)}.tmp`,
    );
    /** @type {import("node:fs/promises").FileHandle | undefined} */
    let handle;
    try {
      handle = await openFile(temp, "w", CACHE_FILE_MODE);
      await handle.writeFile(JSON.stringify(entryToRecord(entry)), "utf8");
      await handle.chmod(CACHE_FILE_MODE).catch(() => {});
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temp, target);
      await chmod(target, CACHE_FILE_MODE).catch(() => {});
      entry.dirty = false;
      return true;
    } catch (error) {
      await handle?.close().catch(() => {});
      await rm(temp, { force: true }).catch(() => {});
      this.#ready = false;
      this.#fail(`conversation cache write failed: ${describeError(error)}`);
      return false;
    }
  }

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async remove(id) {
    if (!(await this.#ensure())) return;
    await rm(join(this.#sessionsDir, cacheRecordName(id)), {
      force: true,
    }).catch(() => {});
  }

  /**
   * @param {string} path
   * @returns {Promise<void>}
   */
  async #discard(path) {
    await rm(path, { force: true }).catch(() => {});
  }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describeError(error) {
  if (error instanceof Error && error.message !== "") return error.message;
  return String(error ?? "unknown error");
}

// Native search matches within a field, not across messages or by initials.
export function needsSupplement(query, hasExact) {
  const terms = queryTerms(query);
  return (
    terms.length > 1 ||
    terms.some(initialsTerm) ||
    (!hasExact && terms.length === 1 && terms[0].length >= FUZZY_MIN_UNITS)
  );
}

export class SessionSearchIndex {
  #native;
  /** @type {any} */
  #persistence;
  /** Published entries only: safe to match and quote. */
  /** @type {Map<string, SessionSearchEntry>} */
  #sessions = new Map();
  /**
   * Hydrated cache records that a successful `list()` has not confirmed yet.
   * They are deliberately not searchable: a failed or partial pass must not
   * leak a deleted session or another profile's cached text.
   *
   * @type {Map<string, SessionSearchEntry>}
   */
  #candidates = new Map();
  #state = { phase: "idle", indexed: 0, total: 0, chars: 0, error: "" };
  /** Serializes build/refresh passes; searches only read the map. */
  #tail = Promise.resolve();
  /** @type {ConversationCache} */
  #cache;
  #hydrated = false;

  /**
   * @param {any} persistence `ctx.sessionPersistence`
   * @param {{ dir?: string, native?: boolean }} [options] Only legacy indexes
   *   can use a persistent directory. Native supplements are always in memory.
   */
  constructor(persistence, options = {}) {
    this.#persistence = persistence;
    this.#native = options?.native === true;
    this.#cache = new ConversationCache(
      this.#native ? undefined : options?.dir,
    );
  }

  // Read just the requested conversation for preview/context. Never publish
  // it to a global cache or open arbitrary ids supplied by the browser.
  static async forSession(persistence, snapshot, signal, preview = false) {
    const { header, eventCount } = snapshot;
    const { id } = header;
    const index = new SessionSearchIndex(persistence, { native: true });
    const entry = emptyEntry(id, header.createdAt);
    const from =
      preview && Number.isSafeInteger(eventCount)
        ? Math.max(0, eventCount - PREVIEW_EVENTS)
        : 0;
    await index.#load(entry, from, {
      signal,
      header,
      preview,
      buildMasks: false,
    });
    signal.throwIfAborted();
    index.#sessions.set(id, entry);
    return index;
  }

  /**
   * @returns {{ phase: string, indexed: number, total: number, chars: number,
   *   error: string, incomplete?: boolean }}
   */
  get state() {
    const state = { ...this.#state };
    if (state.error === "" && this.#cache.error !== "")
      state.error = this.#cache.error;
    return state;
  }

  /**
   * One full or incremental pass. A native supplement may limit its reads to
   * a set of sessions; legacy passes always reconcile the entire disk cache.
   *
   * A failed pass resolves into recorded state instead of leaving the chain
   * rejected: without that, one throwing `list()` would silently stop every
   * later refresh.
   *
   * @param {AbortSignal} [signal]
   * @param {Set<string>} [scope]
   * @returns {Promise<void>}
   */
  refresh(signal, scope) {
    this.#tail = this.#tail
      .then(() => this.#refresh(signal, scope))
      .catch((error) => {
        this.#state = {
          ...this.#state,
          phase: "ready",
          error: describeError(error),
        };
      });
    return this.#tail;
  }

  /**
   * Load the persisted cache once before the first pass, as unverified
   * candidates. Only a pass whose `list()` succeeded and whose fingerprint
   * matched publishes an entry into the searchable map.
   *
   * @returns {Promise<void>}
   */
  async #hydrate() {
    if (this.#hydrated) return;
    this.#hydrated = true;
    for (const entry of await this.#cache.load())
      this.#candidates.set(entry.id, entry);
  }

  /**
   * @param {AbortSignal} [signal]
   * @param {Set<string>} [scope]
   * @returns {Promise<void>}
   */
  async #refresh(signal, scope) {
    const persistence = this.#persistence;
    if (!persistence?.list)
      throw new Error("session persistence is unavailable");
    const errorEpoch = this.#cache.errorEpoch;
    signal?.throwIfAborted();
    await this.#hydrate();
    signal?.throwIfAborted();
    const snapshots = await persistence.list({ signal });
    const all = Array.isArray(snapshots) ? snapshots : [];
    const records =
      this.#native && scope
        ? all.filter((entry) => scope.has(entry?.header?.id))
        : all;
    const live = new Set();
    const busy = this.#state.phase === "idle" ? "building" : this.#state.phase;
    this.#state = {
      ...this.#state,
      phase: busy,
      total: records.length,
      error: "",
    };
    let indexed = 0;
    let failures = 0;
    let aborted = false;
    for (const snapshot of records) {
      if (signal?.aborted) {
        aborted = true;
        break;
      }
      const header = snapshot?.header;
      const id = header?.id;
      if (typeof id !== "string" || id === "") continue;
      if (this.#native) {
        if (!SEARCH_ORIGINS.includes(header.origin ?? null)) continue;
        if (!readableLog(snapshot)) {
          failures++;
          continue;
        }
      } else if (header.origin === "subagent") continue;
      live.add(id);
      const createdAt = isFiniteNumber(header.createdAt) ? header.createdAt : 0;
      const count = isFiniteNumber(snapshot.eventCount)
        ? snapshot.eventCount
        : -1;
      const bytes = isFiniteNumber(snapshot.sizeBytes)
        ? snapshot.sizeBytes
        : null;
      const revision =
        typeof snapshot.revision === "string" ? snapshot.revision : "";
      const cwd = typeof header.cwd === "string" ? header.cwd : "";
      const published = this.#sessions.get(id);
      const cached = this.#candidates.get(id);
      if (published && cached) this.#candidates.delete(id);
      const existing = published ?? cached;
      const meta = { createdAt, count, bytes, revision };
      const plan = existing ? this.#plan(existing, meta) : "rebuild";
      if (plan === "reuse" && existing) {
        // The stored log still matches what this entry consumed, so a hydrated
        // candidate may now become searchable.
        if (existing.cwd !== cwd) {
          existing.cwd = cwd;
          existing.dirty = true;
        }
        existing.revision = revision;
        existing.trusted = true;
        this.#sessions.set(id, existing);
        this.#candidates.delete(id);
        indexed += 1;
        this.#state = { ...this.#state, indexed, phase: busy };
        continue;
      }
      const entry =
        plan === "append" && existing ? existing : emptyEntry(id, createdAt);
      try {
        await this.#load(entry, entry.count, { signal, header });
        if (entry.title === "") {
          const first = entry.messages.find((message) => message.text !== "");
          entry.title = first ? fallbackTitle(first.text) : "";
          entry.titleLower = entry.title.toLowerCase();
        }
        entry.bytes = bytes;
        entry.createdAt = createdAt;
        entry.cwd = cwd;
        // Only a completed read may claim the revision and the new size;
        // otherwise the next pass would treat a failed append as consumed.
        entry.revision = revision;
        entry.trusted = true;
        this.#sessions.set(id, entry);
        this.#candidates.delete(id);
      } catch {
        if (signal?.aborted) {
          aborted = true;
          break;
        }
        failures += 1;
        // A failed rebuild has no text to serve: drop the stale copy instead of
        // publishing content the stored log no longer contains. A failed append
        // keeps the last good prefix (and its old revision) for the next pass.
        if (this.#native || entry !== existing) {
          this.#sessions.delete(id);
          this.#candidates.delete(id);
        }
      }
      indexed += 1;
      this.#state = { ...this.#state, indexed, phase: busy };
    }
    if (!aborted) {
      // Eviction needs a complete pass; on cancellation `live` is partial and
      // deleting what it has not seen yet would drop valid conversations.
      for (const id of [...this.#sessions.keys(), ...this.#candidates.keys()]) {
        if (live.has(id)) continue;
        this.#sessions.delete(id);
        this.#candidates.delete(id);
        await this.#cache.remove(id);
      }
    }
    if (!this.#native) {
      for (const entry of this.#sessions.values()) {
        if (signal?.aborted) break;
        if (entry.dirty) await this.#cache.save(entry);
      }
      if (!aborted) await this.#cache.probe();
    }
    // A pass that hit no cache failure proves an older complaint stale.
    if (!aborted && this.#cache.errorEpoch === errorEpoch)
      this.#cache.clearError();
    this.#state = {
      phase: "ready",
      indexed: this.#sessions.size,
      total: aborted ? records.length : live.size,
      chars: this.#charCount(),
      ...(this.#native && failures > 0 ? { incomplete: true } : {}),
      error:
        !aborted && failures > 0 && this.#sessions.size === 0
          ? "no conversation could be indexed"
          : "",
    };
  }

  /**
   * Decide how the stored log relates to the state an entry already consumed.
   *
   * `reuse` needs no read, `append` reads only the events past `entry.count`,
   * and `rebuild` re-reads from the start — the answer whenever the durable
   * identity or the append-only size no longer matches.
   *
   * @param {SessionSearchEntry} entry
   * @param {{ createdAt: number, count: number, bytes: number | null,
   *   revision: string }} meta
   * @returns {"reuse" | "append" | "rebuild"}
   */
  #plan(entry, meta) {
    // A different immutable header identity means the id names another session
    // now, so nothing cached under the old one may be reused.
    if (entry.createdAt !== meta.createdAt) return "rebuild";
    // An unchanged revision needs no read. This must be decided before the
    // count check: the JSONL backend reports no eventCount, and rebuilding
    // whenever it is missing would re-read every log on every pass.
    if (meta.revision !== "" && entry.revision === meta.revision)
      return "reuse";

    if (meta.count >= 0) {
      if (entry.count === meta.count) {
        // Same length is not the same log: a revision this process observed
        // changing means the stored record was rewritten, and a size change
        // proves it; only an unchanged durable fingerprint is reusable.
        if (
          entry.trusted &&
          meta.revision !== "" &&
          entry.revision !== "" &&
          meta.revision !== entry.revision
        )
          return "rebuild";
        const bytesDiffer =
          meta.bytes !== null &&
          entry.bytes !== null &&
          meta.bytes !== entry.bytes;
        return bytesDiffer ? "rebuild" : "reuse";
      }
      if (entry.count > meta.count) return "rebuild";
      if (
        meta.bytes !== null &&
        entry.bytes !== null &&
        meta.bytes < entry.bytes
      )
        return "rebuild";
      if (differentStore(entry.revision, meta.revision)) return "rebuild";
      return "append";
    }

    // The JSONL backend reports header/revision/sizeBytes only. Its revision
    // is `dev:ino:size:mtimeNs:ctimeNs`, a durable fingerprint a later start
    // may trust: growth on the same stored file appends, and everything else
    // (same-length rewrite, different file or store, missing size) rebuilds.
    if (meta.bytes === null || entry.bytes === null) return "rebuild";
    const store = revisionStore(meta.revision);
    const prior = revisionStore(entry.revision);
    if (store !== null && prior !== null) {
      if (store !== prior) return "rebuild";
      return meta.bytes > entry.bytes ? "append" : "rebuild";
    }
    // A token without a file identity is only meaningful in the process that
    // observed it; a persisted one is discarded when the cache is loaded.
    if (!entry.trusted) return "rebuild";
    if (meta.revision === "" || entry.revision === "") return "rebuild";
    return meta.bytes > entry.bytes ? "append" : "rebuild";
  }

  /**
   * Read from `from` to the end of the session log and fold it into `entry`.
   * Nothing in `entry` is advanced unless the read fully succeeds.
   *
   * @param {SessionSearchEntry} entry
   * @param {number} from
   * @param {{ signal?: AbortSignal, buildMasks?: boolean, header: any, preview?: boolean }} options
   * @returns {Promise<void>}
   */
  async #load(
    entry,
    from,
    { signal, buildMasks = true, header, preview = false },
  ) {
    signal?.throwIfAborted();
    const handle = await this.#persistence.open(entry.id, "read", { signal });
    try {
      signal?.throwIfAborted();
      if (
        this.#native &&
        (handle.header?.id !== entry.id ||
          handle.header.createdAt !== header.createdAt ||
          (handle.header.origin ?? null) !== (header.origin ?? null))
      ) {
        throw Object.assign(new Error("Session changed before reading"), {
          code: "SESSION_SEARCH_SESSION_NOT_FOUND",
        });
      }
      const page = await handle.read(from, undefined, { signal });
      signal?.throwIfAborted();
      const events = Array.isArray(page?.events) ? page.events : [];
      const skip = preview ? Math.max(0, events.length - PREVIEW_EVENTS) : 0;
      const { title, messages, updatedAt } = collectSessionMessages(
        skip ? events.slice(skip) : events,
        from + skip,
        this.#native,
      );
      if (messages.length > 0) {
        entry.messages.push(...messages);
        if (buildMasks) {
          if (entry.masksReady)
            for (const message of messages) addTextMasks(entry, message.text);
          else ensureMasks(entry);
        }
        entry.dirty = true;
      }
      const next = from + events.length;
      if (next !== entry.count) {
        entry.count = next;
        entry.dirty = true;
      }
      if (title !== null) {
        entry.title = title;
        entry.titleLower = title.toLowerCase();
        entry.dirty = true;
      }
      if (updatedAt > entry.updatedAt) {
        entry.updatedAt = updatedAt;
        entry.dirty = true;
      }
    } finally {
      try {
        await handle.close?.();
      } catch {}
    }
  }

  /** @returns {number} */
  #charCount() {
    let chars = 0;
    for (const entry of this.#sessions.values())
      for (const message of entry.messages) chars += message.text.length;
    return chars;
  }

  /**
   * Substring search across every indexed conversation.
   *
   * Every term must appear in the title or the body. Ranking puts a contiguous
   * phrase first, then full body coverage, then the tightest term window, then
   * title coverage and hit counts; recency is the final tiebreaker, so a
   * relevant older conversation is not buried under a newer weak match.
   *
   * @param {unknown} rawQuery
   * @param {number} [limit]
   * @returns {{ items: SessionSearchHit[], total: number, truncated: boolean }}
   */
  /**
   * Substring search across every published conversation.
   *
   * Every term must appear in the title or the body. Exact hits rank first by
   * phrase, body coverage, the tightest window, title coverage and hit count.
   * Pinyin and typo-tolerant hits are separate lower-priority tiers appended
   * after every exact hit, so they never reorder exact results. A filter is
   * applied before the limit, so `total` always counts the filtered matches.
   *
   * @param {unknown} rawQuery
   * @param {number} [limit]
   * @param {{ filter?: SearchFilter | null, fuzzy?: boolean }} [options]
   * @returns {{ items: SessionSearchHit[], total: number,
   *   truncated: boolean }}
   */
  search(rawQuery, limit = 20, options = {}) {
    const terms = queryTerms(rawQuery);
    const max = Math.max(1, Math.min(50, Math.trunc(Number(limit)) || 20));
    if (terms.length === 0) return { items: [], total: 0, truncated: false };
    const phrase = terms.join(" ");
    const maxTermLength = terms.reduce(
      (longest, term) => Math.max(longest, term.length),
      0,
    );
    const filter = normalizeFilter(options?.filter);
    const accepts = (entry) =>
      filter === null ||
      ((filter.ids === null || filter.ids.has(entry.id)) &&
        (filter.cwds === null || filter.cwds.has(entry.cwd)));
    /** @type {ScoredHit[]} */
    const exact = [];
    /** @type {ScoredHit[]} */
    const pinyin = [];
    for (const entry of this.#sessions.values()) {
      if (!accepts(entry)) continue;
      const hit = exactHit(entry, terms, phrase, maxTermLength);
      if (hit !== null) {
        exact.push(hit);
        continue;
      }
      const approx = pinyinHit(entry, terms, maxTermLength);
      if (approx !== null) pinyin.push(approx);
    }
    exact.sort(compareExact);
    pinyin.sort((a, b) => b.updatedAt - a.updatedAt || b.hits - a.hits);
    /** @type {ScoredHit[]} */
    let fuzzy = [];
    if (options?.fuzzy !== false && exact.length === 0 && pinyin.length === 0) {
      // Typos are a last resort: computing them only after a miss keeps them
      // from ever competing with (or slowing down) a real result set.
      for (const entry of this.#sessions.values()) {
        if (!accepts(entry)) continue;
        const hit = fuzzyHit(entry, terms, maxTermLength);
        if (hit !== null) fuzzy.push(hit);
      }
      fuzzy.sort((a, b) => b.updatedAt - a.updatedAt || b.hits - a.hits);
    }
    const all = [...exact, ...pinyin, ...fuzzy];
    const items = all.slice(0, max).map((hit) => ({
      sessionId: hit.sessionId,
      title: hit.title,
      cwd: hit.cwd,
      updatedAt: hit.updatedAt,
      hits: hit.hits,
      snippet: hit.snippet,
      match: hit.match,
      seq: hit.seq,
      tier: hit.tier,
    }));
    return {
      items,
      total: all.length,
      truncated: all.length > max,
    };
  }

  /**
   * The latest conversation round: the last authored user message and every
   * assistant message that followed it.
   *
   * @param {string} id
   * @returns {{ user: string, assistant: string } | null} null when the
   *   session is not published in this index.
   */
  preview(id) {
    const entry = this.#sessions.get(id);
    if (!entry) return null;
    let userAt = -1;
    for (let index = entry.messages.length - 1; index >= 0; index -= 1) {
      if (entry.messages[index].role === "user") {
        userAt = index;
        break;
      }
    }
    if (userAt < 0) {
      let assistant = "";
      for (let index = entry.messages.length - 1; index >= 0; index -= 1) {
        if (entry.messages[index].role !== "assistant") continue;
        assistant = entry.messages[index].text;
        break;
      }
      return { user: "", assistant: clipText(assistant, PREVIEW_MAX_UNITS) };
    }
    let assistant = "";
    for (let index = userAt + 1; index < entry.messages.length; index += 1) {
      if (entry.messages[index].role !== "assistant") continue;
      if (assistant !== "") assistant += "\n";
      assistant += entry.messages[index].text;
      if (assistant.length > PREVIEW_MAX_UNITS) break;
    }
    return {
      user: clipText(entry.messages[userAt].text, PREVIEW_MAX_UNITS),
      assistant: clipText(assistant, PREVIEW_MAX_UNITS),
    };
  }

  /**
   * Read the messages around one matching message, with up to
   * {@link CONTEXT_WINDOW} neighbours on each side.
   *
   * `offset` selects the matching message by ascending sequence (0-based) and
   * is clamped. `index` is that message's position inside the returned window,
   * and `seq` is its session event sequence. An empty query or no match
   * returns `messages: []`, `index: -1`, `total: 0`, `seq: -1`.
   *
   * @param {string} id
   * @param {unknown} rawQuery
   * @param {number} [offset]
   * @returns {{ messages: Array<{ seq: number, role: string, text: string,
   *   match: 'exact' | 'pinyin' | 'fuzzy' | null }>, index: number,
   *   total: number, seq: number } | null}
   */
  context(id, rawQuery, offset = 0) {
    const entry = this.#sessions.get(id);
    if (!entry) return null;
    /** @type {Array<{ index: number, tier: 'exact' | 'pinyin' | 'fuzzy' }>} */
    const matches = [];
    const terms = queryTerms(rawQuery);
    if (terms.length > 0) {
      for (let index = 0; index < entry.messages.length; index += 1) {
        const tier = messageTier(entry.messages[index], terms);
        if (tier !== null) matches.push({ index, tier });
      }
    }
    if (matches.length === 0)
      return { messages: [], index: -1, total: 0, seq: -1 };
    const requested = Math.trunc(Number(offset));
    const at = Number.isFinite(requested)
      ? Math.min(Math.max(requested, 0), matches.length - 1)
      : 0;
    const hit = matches[at];
    const from = Math.max(0, hit.index - CONTEXT_WINDOW);
    const to = Math.min(entry.messages.length - 1, hit.index + CONTEXT_WINDOW);
    const messages = [];
    for (let index = from; index <= to; index += 1) {
      const message = entry.messages[index];
      messages.push({
        seq: message.seq,
        role: message.role,
        text:
          index === hit.index
            ? clipAround(
                message.text,
                messageMatchOffset(message, terms, hit.tier),
                CONTEXT_MESSAGE_MAX_UNITS,
              )
            : clipText(message.text, CONTEXT_MESSAGE_MAX_UNITS),
        match: index === hit.index ? hit.tier : null,
      });
    }
    return {
      messages,
      index: hit.index - from,
      total: matches.length,
      seq: entry.messages[hit.index].seq,
    };
  }
}
