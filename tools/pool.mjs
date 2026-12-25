// Runs jobs on worker threads of the calling script: results come back in the order of the jobs, whoever ran them.
import { Worker, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

export const THREADS = +process.env.JOBS || Math.max(1, availableParallelism() - 1);

export function pool(url, data) {
  const workers = Array.from({ length: THREADS }, () => new Worker(url, { workerData: data, argv: process.argv.slice(2) }));
  return {
    map(jobs) {
      const out = new Array(jobs.length);
      let next = 0, done = 0;
      return new Promise((resolve, reject) => {
        if (!jobs.length) resolve(out);
        for (const w of workers) {
          w.removeAllListeners();
          w.on('error', reject);
          const feed = () => { if (next < jobs.length) w.postMessage([next, jobs[next++]]); };
          w.on('message', ([i, result]) => { out[i] = result; if (++done === jobs.length) resolve(out); else feed(); });
          feed();
        }
      });
    },
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

/** In a worker: answer each job with what fn returns. */
export const serve = (fn) => parentPort.on('message', async ([i, job]) => parentPort.postMessage([i, await fn(job)]));
