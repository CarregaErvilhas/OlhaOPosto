// The 6-hour cron's tasks (src/index.ts), one after the other: they share
// the invocation's subrequest and D1 query limits. A task that fails is
// logged with its name and the next one still runs; the logs reach Workers
// Observability (wrangler.json).
export type Task = readonly [name: string, run: () => Promise<unknown>];

const describe = (err: unknown) => (err instanceof Error ? (err.stack ?? err.message) : String(err));

export async function runTasks(tasks: readonly Task[], log: (...a: unknown[]) => void = console.error): Promise<void> {
  for (const [name, run] of tasks) {
    try {
      await run();
    } catch (err) {
      log(`cron task ${name} failed:`, describe(err));
    }
  }
}

// For a task that runs several steps and goes on after one fails (syncCredits,
// afterMerges): `.catch(failed('syncCopies', 0))` logs the step by name, as
// runTasks does, and resolves to the fallback.
// For a side step whose failure the caller can live with (a cleanup, a
// queue, a cache purge): `.catch(warn('publish: delete written'))` keeps the
// error in the logs instead of dropping it.
export const warn = (what: string, log: (...a: unknown[]) => void = console.warn) =>
  (err: unknown): void => { log(`${what} failed:`, describe(err)); };

export const failed = <T>(name: string, fallback: T, log: (...a: unknown[]) => void = console.error) =>
  (err: unknown): T => {
    log(`cron task ${name} failed:`, describe(err));
    return fallback;
  };
