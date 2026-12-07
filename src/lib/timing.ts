/**
 * Minimal step timer for server code. Logs one JSON line per operation so the
 * Worker's observability logs show where the time goes, e.g.
 * {"timing":"saveBook","total":812,"steps":{"auth+rate":301,"slug":250,"write":261}}
 *
 * Note: inside a Worker the clock only advances across I/O, which is exactly
 * what we want to measure here (round trips to the database).
 */
export function createTimer(label: string) {
  const start = Date.now();
  let last = start;
  const steps: Record<string, number> = {};
  return {
    mark(step: string) {
      const now = Date.now();
      steps[step] = now - last;
      last = now;
    },
    done(extra?: Record<string, unknown>) {
      const total = Date.now() - start;
      console.log(JSON.stringify({ timing: label, total, steps, ...extra }));
      return total;
    },
  };
}
