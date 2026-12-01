// The 6-hour cron's tasks (src/index.ts), one after the other: they share
// the invocation's subrequest and D1 query limits. A task that fails is
// logged with its name and the next one still runs; the logs reach Workers
// Observability (wrangler.json).
export type Task = readonly [name: string, run: () => Promise<unknown>];

export async function runTasks(tasks: readonly Task[], log: (...a: unknown[]) => void = console.error): Promise<void> {
  for (const [name, run] of tasks) {
    try {
      await run();
    } catch (err) {
      log(`cron task ${name} failed:`, err instanceof Error ? (err.stack ?? err.message) : String(err));
    }
  }
}
