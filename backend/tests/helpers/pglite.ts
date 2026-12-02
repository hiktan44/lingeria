import { fork, type ChildProcess } from 'child_process';
import path from 'path';

export type TestDb = { exec: (sql: string) => Promise<Record<string, unknown>[]>; close: () => Promise<void> };

/** Ayrı süreçte PGlite başlatır; `withVector` ise pgvector eklentisi yüklenir. */
export function startTestDb(withVector: boolean): Promise<TestDb> {
  const child: ChildProcess = fork(path.join(__dirname, 'pglite-child.cjs'), withVector ? ['--vector'] : [], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let seq = 0;
  const pending = new Map<number, { resolve: (r: Record<string, unknown>[]) => void; reject: (e: Error) => void }>();
  return new Promise((resolveReady, rejectReady) => {
    child.on('error', rejectReady);
    child.on('message', (m: any) => {
      if (m.ready) {
        resolveReady({
          exec: (sql) =>
            new Promise((resolve, reject) => {
              const id = ++seq;
              pending.set(id, { resolve, reject });
              child.send({ id, sql });
            }),
          close: async () => {
            child.kill();
          },
        });
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.rows);
    });
  });
}
