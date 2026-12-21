import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";

/*
 * Live updates and requests race. A response replaces the whole cache entry, so
 * whatever a socket event wrote while the request was in flight would be lost
 * when an answer from before the event lands. (Loading an older page is the same:
 * it puts back the pages it started with.) Refetching instead could go on forever
 * in a busy chat, so these updates are applied again on top of the response.
 */

type Update<T> = (data: T | undefined) => T | undefined;

interface Pending {
  /** The request these updates arrived during */
  request: Promise<unknown> | undefined;
  updates: Update<unknown>[];
}

const pending = new WeakMap<Query, Pending>();
const refetchQueued = new WeakSet<Query>();

const isFetching = (query: Query) => query.state.fetchStatus !== "idle";

/** Runs `fn` once, when the query's current request succeeds. Dropped if it fails or is replaced. */
function onResponse(queryClient: QueryClient, query: Query, fn: () => void, onDone?: () => void) {
  const request = query.promise;
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query) return;
    const action = event.type === "updated" ? event.action : undefined;
    const responded = action?.type === "success" && !action.manual;
    const over = event.type === "removed" || action?.type === "error" || query.promise !== request;
    if (!responded && !over) return;
    unsubscribe();
    onDone?.();
    if (responded && !over) fn();
  });
}

/**
 * Updates a cache entry so that a request already in flight can't undo it.
 * `reapply` is used on top of the response, which may or may not include the
 * change already; it defaults to `update`, which must then be safe to repeat.
 */
export function updateLive<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  update: Update<T>,
  reapply: Update<T> = update,
): void {
  queryClient.setQueryData<T>(queryKey, update);

  const query = queryClient.getQueryCache().find({ queryKey }) as Query | undefined;
  if (!query || !isFetching(query)) return;

  const current = pending.get(query);
  if (current && current.request === query.promise) {
    current.updates.push(reapply as Update<unknown>);
    return;
  }
  // A newer request was sent after the updates kept for the old one, so it has them
  const entry: Pending = { request: query.promise, updates: [reapply as Update<unknown>] };
  pending.set(query, entry);
  onResponse(
    queryClient,
    query,
    () =>
      queryClient.setQueryData(queryKey, (data: unknown) =>
        entry.updates.reduce((result, fn) => fn(result), data),
      ),
    () => {
      if (pending.get(query) === entry) pending.delete(query);
    },
  );
}

/**
 * Refetches from now on. `invalidateQueries` alone restarts a refetch but not a
 * first load, whose answer may already be out of date; that one is fetched once
 * more after it lands.
 */
export function refetchLatest(queryClient: QueryClient, queryKey: QueryKey): void {
  const firstLoads = queryClient
    .getQueryCache()
    .findAll({ queryKey })
    .filter((query) => isFetching(query) && query.state.data === undefined);

  void queryClient.invalidateQueries({ queryKey });

  for (const query of firstLoads) {
    if (refetchQueued.has(query)) continue;
    refetchQueued.add(query);
    onResponse(
      queryClient,
      query,
      // After the kept updates went on top of this response
      () =>
        queueMicrotask(
          () => void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true }),
        ),
      () => refetchQueued.delete(query),
    );
  }
}
