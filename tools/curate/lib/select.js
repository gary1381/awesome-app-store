// Pick the shelf: the best apps per task, a few per task at least.
//
// pool: eligible apps sorted best first, each with .tasks (1–3 task ids).
// Returns [{ app, tasks }]: the tasks an app is listed under (a full task is
// dropped from an app rather than pushing the task over its cap).
export function selectApps(pool, taskIds, { perTask = 12, minPerTask = 3, maxApps = 200, minScore = 0 } = {}) {
  const count = new Map(taskIds.map((t) => [t, 0]));
  const chosen = new Map();     // app.id → { app, tasks }
  const ok = pool.filter((a) => a.score >= minScore || a.forced);

  for (const a of ok.filter((x) => x.forced)) {
    chosen.set(a.id, { app: a, tasks: [...a.tasks] });
    for (const t of a.tasks) count.set(t, count.get(t) + 1);
  }
  for (const a of ok) {
    if (chosen.size >= maxApps) break;
    if (chosen.has(a.id)) continue;
    const room = a.tasks.filter((t) => count.get(t) < perTask);
    if (!room.length) continue;
    chosen.set(a.id, { app: a, tasks: room });
    for (const t of room) count.set(t, count.get(t) + 1);
  }
  // a task with too few apps takes the best remaining ones that fit it, even
  // past maxApps, and even below minScore (the shelf would be empty otherwise)
  for (const t of taskIds) {
    for (const a of pool) {
      if (count.get(t) >= minPerTask) break;
      if (!a.tasks.includes(t)) continue;
      const c = chosen.get(a.id);
      if (c?.tasks.includes(t)) continue;
      if (c) { if (c.tasks.length < 3) { c.tasks.push(t); count.set(t, count.get(t) + 1); } continue; }
      chosen.set(a.id, { app: a, tasks: [t] });
      count.set(t, count.get(t) + 1);
    }
  }
  return { chosen: [...chosen.values()], count };
}
