// The sidebar's public searchStream projection drops match.seq. Use the
// optional Host service directly and project only user-visible fields.
import { clipText, SEARCH_ORIGINS } from "./search.js";

const BODY = ["prompt", "response"];
const FIELDS = ["title", ...BODY];

// Only absence (undefined) can mean an older host. A disabled or broken
// provider (null) is not permission to read transcripts through another path.
export function provider(ctx) {
  try {
    const service = ctx.get?.("sessionSearch");
    if (service == null) return undefined;
    const caps = service.capabilities();
    if (
      caps?.enabled !== true ||
      !Array.isArray(caps.indexedFields) ||
      !FIELDS.every((field) => caps.indexedFields.includes(field)) ||
      !Number.isSafeInteger(caps.maxLimit) ||
      caps.maxLimit < 1
    )
      return null;
    return { service, maxLimit: caps.maxLimit };
  } catch {
    // A service may be closing while Cordis replaces it.
    return null;
  }
}

async function matches({ service, maxLimit }, sessionId, query, signal, cap) {
  const limit = Math.min(cap, maxLimit);
  const result = await service.searchSession(
    { sessionId, query, fields: BODY, limit },
    { signal },
  );
  signal.throwIfAborted();
  if (result?.sessionId !== sessionId || !Array.isArray(result.items))
    throw new Error("Invalid session search response");
  const seen = new Map();
  for (const item of result.items.slice(0, limit)) {
    if (
      BODY.includes(item?.field) &&
      Number.isSafeInteger(item.seq) &&
      item.seq >= 0 &&
      !seen.has(item.seq)
    )
      seen.set(item.seq, item);
  }
  return {
    items: [...seen.values()].sort((a, b) => a.seq - b.seq),
    truncated: result.hasMore === true || result.items.length > limit,
    complete: result.complete === true,
  };
}

export async function within(native, sessionId, query, signal) {
  const { items, ...state } = await matches(
    native,
    sessionId,
    query,
    signal,
    300,
  );
  return { ...state, items: items.map(({ seq }) => ({ seq })) };
}

// JSONL may decode the entire log even for a one-event read. When the log
// cannot be bounded, show just the indexed excerpt, never guessed neighbors.
export async function snippetContext(native, id, query, offset, signal) {
  const result = await matches(native, id, query, signal, 100);
  const rows = result.items.filter(
    (item) => typeof item.snippet === "string" && item.snippet.length,
  );
  const hit = rows[offset];
  return {
    messages: hit
      ? [
          {
            seq: hit.seq,
            role: hit.field === "prompt" ? "user" : "assistant",
            text: clipText(hit.snippet),
            match: "exact",
          },
        ]
      : [],
    seq: hit?.seq ?? null,
    index: hit ? 0 : -1,
    total: rows.length,
    truncated: result.truncated,
    incomplete: !result.complete || !hit || rows.length !== result.items.length,
  };
}

export async function searchNative(
  { service, maxLimit },
  request,
  signal,
  partial,
) {
  const { query, limit, ids, continuation } = request;
  const allowed = ids && new Set(ids);
  const hits = new Map();
  const frames = service.stream(
    {
      query,
      fields: FIELDS,
      origins: SEARCH_ORIGINS,
      limit: Math.min(limit, maxLimit),
      ...(ids && { includeSessionIds: ids }),
    },
    { signal, preferContentExcerpt: true, continuation },
  );
  for await (const frame of frames) {
    signal.throwIfAborted();
    if (frame?.type === "done") {
      return {
        items: [...hits.values()],
        truncated: frame.hasMore,
        complete: frame.complete === true,
        progress: frame.progress,
      };
    }
    if (frame?.type !== "matches" || !Array.isArray(frame.items)) continue;
    const batch = [];
    for (const hit of frame.items) {
      if (!SEARCH_ORIGINS.includes(hit?.origin ?? null)) continue;
      const { sessionId, title, cwd, match } = hit ?? {};
      if (allowed && !allowed.has(sessionId)) continue;
      if (
        typeof sessionId !== "string" ||
        !sessionId ||
        hits.has(sessionId) ||
        hits.size >= Math.min(limit, maxLimit) ||
        !FIELDS.includes(match?.field)
      )
        continue;
      const body = match.field !== "title";
      const item = {
        sessionId,
        title: typeof title === "string" ? title : undefined,
        cwd: typeof cwd === "string" ? cwd : undefined,
        tier: "exact",
        match: body ? "body" : "title",
        snippet:
          body && typeof match.snippet === "string"
            ? clipText(match.snippet)
            : "",
        seq:
          body && Number.isSafeInteger(match.seq) && match.seq >= 0
            ? match.seq
            : null,
      };
      hits.set(sessionId, item);
      batch.push(item);
    }
    if (batch.length) partial(batch);
  }
  throw new Error("sessionSearch stream ended before done");
}

export function mergeResults(native, extra, limit) {
  const hits = new Map(native.items.map((item) => [item.sessionId, item]));
  for (const item of extra.items) {
    if (item.tier === "fuzzy" && native.items.length) continue;
    const prior = hits.get(item.sessionId);
    if (
      !prior ||
      (item.tier === "exact" && prior.match === "title" && item.seq >= 0)
    )
      hits.set(item.sessionId, item);
  }
  return {
    items: [...hits.values()].slice(0, limit),
    truncated: native.truncated || extra.truncated || hits.size > limit,
  };
}
