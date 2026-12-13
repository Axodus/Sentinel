import {createInterface} from 'node:readline';

export function supervisorControl(input, output, pid = process.pid) {
  const lines = createInterface({input, crlfDelay: Infinity});
  let waiting;
  let id = 0;
  let closed = false;

  function finish(error, value) {
    if (!waiting) return;
    const {timer, resolve, reject} = waiting;
    waiting = undefined;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(value);
  }

  lines.on('line', line => finish(null, line));
  lines.once('close', () => {
    closed = true;
    finish(Error('SUPERVISOR_CLOSED'));
  });

  function exchange(message, timeout) {
    if (closed || waiting) throw Error('SUPERVISOR_UNAVAILABLE');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('SUPERVISOR_TIMEOUT')), timeout);
      waiting = {timer, resolve, reject};
      output.write(JSON.stringify({...message, pid}) + '\n', error => {
        if (error) finish(Error('SUPERVISOR_CLOSED'));
      });
    });
  }

  return {
    async route() {
      if (await exchange({event:'ROUTE_CHECK'}, 5000) !== 'PROPERTIES_VERIFIED') {
        throw Error('SUPERVISOR_ROUTE_DENIED');
      }
    },
    async get(path, query, timeoutMs, signal) {
      if (signal?.aborted) throw Error('SUPERVISOR_CLOSED');
      const request = {id: ++id, op:'get', path, query, timeoutMs};
      const line = await exchange({event:'SHADOW_METER', request}, 10000);
      if (signal?.aborted || Buffer.byteLength(line) > 1_000_000) throw Error('SUPERVISOR_METER_DENIED');
      const {event, reply} = JSON.parse(line);
      if (event !== 'SHADOW_METER_REPLY' || reply?.id !== request.id || reply.ok !== true ||
          !Number.isInteger(reply.status) || reply.status < 100 || reply.status > 599) {
        throw Error('SUPERVISOR_METER_DENIED');
      }
      return {status:reply.status, json:async () => reply.body};
    },
    close() { lines.close(); },
  };
}
