// Lock-screen alerts for one ticket go out one at a time, in the order staff tapped Notify. Two quick Notifies (say,
// "Send to…" another window right after the first) would otherwise race on the network, and the phone could end up
// showing the older alert (the window it was sent away from). An alert that a newer one replaced before it started is
// skipped: both use the same tag, so the phone would only show the newer one anyway.

/** Returns run(key, job): jobs with the same key run one at a time in call order; a job is skipped if a newer one for
 *  its key was queued before it started. The first job of an idle key starts at once. */
export function latestInOrder(): (key: string, job: () => Promise<void>) => Promise<void> {
  const lines = new Map<string, { tail: Promise<void>; latest: number; pending: number }>();
  return (key, job) => {
    let line = lines.get(key);
    if (!line) { line = { tail: Promise.resolve(), latest: 0, pending: 0 }; lines.set(key, line); }
    const l = line;
    const mine = ++l.latest;
    const idle = l.pending === 0;
    l.pending++;
    const start = (): Promise<void> => (mine === l.latest ? job() : Promise.resolve());
    const p = idle ? start() : l.tail.then(start);
    l.tail = p.catch(() => {});
    void l.tail.then(() => { if (--l.pending === 0 && lines.get(key) === l) lines.delete(key); });
    return p;
  };
}
