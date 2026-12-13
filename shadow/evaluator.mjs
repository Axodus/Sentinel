import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Keep the exact release module resident. One instrument per request, FIFO per child.
export function evaluator(size = 2) {
  const queue = [];
  const workers = [];
  let stopped = false;
  function pump() {
    for (const w of workers) {
      if (!queue.length || stopped) break;
      if (w.job || w.dead) continue;
      w.job = queue.shift();
      w.timer = setTimeout(() => w.fail(), 3000);
      w.child.stdin.write(JSON.stringify(w.job.input) + '\n');
    }
    if (workers.every(w => w.dead)) for (const job of queue.splice(0)) job.reject(Error('EVALUATOR_UNAVAILABLE'));
  }
  for (let i = 0; i < size; i++) {
    const child = spawn('/usr/bin/python3', ['-IBu', '-c', `
import sys, json
sys.path.insert(0, sys.argv[1])
from compass import evaluate
for line in sys.stdin:
    try:
        print(json.dumps(evaluate(json.loads(line)), allow_nan=False))
    except Exception:
        print("null")
`, fileURLToPath(new URL('../releases/compass-hot-v03/overlay/', import.meta.url))],
    { stdio: ['pipe','pipe','ignore'], env: {PATH:'/usr/bin:/bin'} });
    const w = { child, fail() {
      if (w.dead) return;
      w.dead = true;
      clearTimeout(w.timer);
      w.job?.reject(Error('EVALUATOR_UNAVAILABLE'));
      child.kill();
      pump();
    }};
    workers.push(w);
    child.once('exit',w.fail);
    child.once('error',w.fail);
    child.stdin.on('error',w.fail);
    createInterface({input:child.stdout}).on('line', line => {
      if (w.dead) return;
      clearTimeout(w.timer);
      try { w.job.resolve(JSON.parse(line)); } catch { w.fail(); return; }
      w.job = null;
      pump();
    });
  }
  return {
    evaluate(input) {
      if (stopped || queue.length >= 1000) return Promise.reject(Error('EVALUATOR_BUSY'));
      return new Promise((resolve,reject) => { queue.push({input,resolve,reject}); pump(); });
    },
    close() { stopped = true; workers.forEach(w => w.fail()); },
  };
}
