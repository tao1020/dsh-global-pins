// The sidebar's public searchStream projection drops match.seq. Use the
// optional Host service directly and project only user-visible fields.
const BODY = ["prompt", "response"];
const FIELDS = ["title", ...BODY];

export function provider(ctx) {
  const service = ctx.get?.("sessionSearch");
  const caps = service?.capabilities();
  if (
    !caps?.enabled ||
    !FIELDS.every((field) => caps.indexedFields.includes(field))
  )
    return null;
  return { service, maxLimit: caps.maxLimit };
}

export async function within({ service, maxLimit }, sessionId, query, signal) {
  const result = await service.searchSession(
    { sessionId, query, fields: BODY, limit: Math.min(300, maxLimit) },
    { signal },
  );
  signal.throwIfAborted();
  const seen = new Set();
  for (const { field, seq } of result.items) {
    if (BODY.includes(field) && Number.isSafeInteger(seq) && seq >= 0)
      seen.add(seq);
  }
  return {
    items: [...seen].sort((a, b) => a - b).map((seq) => ({ seq })),
    truncated: result.hasMore,
    complete: result.complete,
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
      origins: [null, "rewind"],
      limit: Math.min(limit, maxLimit),
      ...(ids && { includeSessionIds: ids }),
    },
    { signal, preferContentExcerpt: true, continuation },
  );
  for await (const frame of frames) {
    signal.throwIfAborted();
    if (frame.type === "done") {
      return {
        items: [...hits.values()],
        truncated: frame.hasMore,
        complete: frame.complete,
        progress: frame.progress,
      };
    }
    const batch = [];
    for (const { sessionId, title, cwd, match } of frame.items) {
      if (allowed && !allowed.has(sessionId)) continue;
      if (
        hits.has(sessionId) ||
        hits.size >= limit ||
        !FIELDS.includes(match.field)
      )
        continue;
      const body = match.field !== "title";
      const item = {
        sessionId,
        title,
        cwd,
        tier: "exact",
        match: body ? "body" : "title",
        snippet: body ? match.snippet : "",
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
