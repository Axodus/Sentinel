import { projectSeed, schema as shadowSchema } from './shadow/feed.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createProfileWatch, loadFixture, ProfileWatchStore, M30_DEV_SOFT_POLICY } from './profile-watch.mjs';
import { M30CloseWatchdog } from './m30-close-watchdog.mjs';
import { readReceiptFile } from './receipt-read-model.mjs';
import { projectCompass } from '../../compass/bridge.mjs';
import { createInstalledCompassWorker } from '../../compass/installed-worker.mjs';
import { createPaperWorker } from './paper-m1.mjs';
import { nativeTransport } from './manual-public-r1m3.mjs';
import { readTrustedFile } from './dev-service-successor-v1.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const UI_ASSETS = [
  ['/assets/sentinel-optical-unit.webp', 'sentinel-optical-unit.webp', 'image/webp'],
  ['/assets/inter-roman-latin.woff2', 'inter-roman-latin.woff2', 'font/woff2'],
  ['/favicon.png', 'favicon.png', 'image/png'],
];

const SAFE_DEV_SERVICE_ERRORS = new Set([
  'DEV_SERVICE_POLICY_INVALID_OR_EXPIRED', 'DEV_SERVICE_IDENTITY_INVALID',
  'DEV_SERVICE_EFFECTIVE_ROUTE_UNVERIFIED', 'DEV_SERVICE_DNS_ROUTE_CHANGED',
  'DEV_SERVICE_DNS_UNAVAILABLE', 'DEV_SERVICE_DNS_TEMPORARY_FAILURE',
  'DEV_SERVICE_DNS_HOST_NOT_FOUND', 'DEV_SERVICE_DNS_NO_ADDRESS_RECORD',
  'DEV_SERVICE_DNS_LOOKUP_FAILED', 'DEV_SERVICE_C06_INVALID',
  'DEV_SERVICE_ROUND_AUTHORITY_INVALID', 'DEV_SERVICE_RUN_ID_INVALID',
  'DEV_SERVICE_POLICY_CHANGED', 'DEV_SERVICE_STAGE_BINDING_INVALID',
  'DEV_SERVICE_MANIFEST_MISMATCH', 'DEV_SERVICE_MANIFEST_INVALID',
  'DEV_SERVICE_PAYLOAD_MISMATCH', 'DEV_SERVICE_TRUST_PATH_UNAVAILABLE',
  'DEV_SERVICE_TRUST_FILE_UNAVAILABLE', 'DEV_SERVICE_TRUST_FILE_UNTRUSTED',
  'DEV_SERVICE_TRUST_FILE_CHANGED', 'DEV_SERVICE_PREFLIGHT_FAILED',
  'DEV_SERVICE_ANALYSIS_FAILED', 'ROUND_DEADLINE_EXPIRED',
  'LATEST_CLOSED_CANDLE_REQUIRED', 'CANCELLATION_INCONCLUSIVE', 'PRIOR_RECEIPT_NOT_ACCEPTABLE',
  'DUPLICATE_CLOSED_CANDLE', 'NO_NEW_OBSERVATION', 'ANALYSIS_ALREADY_RUNNING',
  'CYCLE_ALREADY_RUNNING_OR_UNRECOVERED',
]);

export function safeDevServiceError(error, fallback = 'DEV_SERVICE_ANALYSIS_FAILED') {
  const code = typeof error?.message === 'string' ? error.message : '';
  return SAFE_DEV_SERVICE_ERRORS.has(code) ? code : fallback;
}

function verifyLocalPost(request, server, csrfToken) {
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (request.headers.origin !== origin || request.headers.host !== `127.0.0.1:${server.address().port}`) {
    throw new Error('ORIGIN_NOT_ALLOWED');
  }
  if (request.headers['x-sentinel-csrf'] !== csrfToken
    || request.headers['sec-fetch-site'] !== 'same-origin'
    || !/^application\/json(?:;|$)/i.test(String(request.headers['content-type'] ?? ''))) {
    throw new Error('REQUEST_ORIGIN_PROOF_REQUIRED');
  }
}

export async function startProfileWatchServer({ stateDirectory, fixturePath = join(here, 'fixture.json'),
  port = 4177, clock = Date.now, scheduleIntervalMs = null, readModelPath = null,
  softPolicyRevision = null, liveController = null, publishLiveReceipt = null,
  liveSource = 'BINANCE_USDM_PUBLIC_REST', initialPreflight = null, watchdog = null,
  compassWorker = null, paperWorker = null } = {}) {
  if (readModelPath && (stateDirectory && !liveController || scheduleIntervalMs !== null || softPolicyRevision)
    || liveController && (!readModelPath || typeof liveController.run !== 'function'
      || typeof liveController.preflight !== 'function' || typeof publishLiveReceipt !== 'function')
    || watchdog && (!liveController || typeof watchdog.snapshot !== 'function'
      || typeof watchdog.setEnabled !== 'function' || typeof watchdog.start !== 'function')) {
    throw new Error('READ_ONLY_MODE_CONFLICT');
  }
  if (softPolicyRevision !== null && softPolicyRevision !== M30_DEV_SOFT_POLICY) throw new Error('SOFT_POLICY_VERSION_INVALID');
  if (readModelPath && !readModelPath.startsWith('/')) throw new Error('READ_MODEL_PATH_ABSOLUTE_REQUIRED');
  if (scheduleIntervalMs !== null && (!Number.isSafeInteger(scheduleIntervalMs) || scheduleIntervalMs < 100)) {
    throw new Error('SCHEDULE_INTERVAL_INVALID');
  }
  const fixture = readModelPath ? null : await loadFixture(fixturePath);
  const store = !readModelPath || watchdog ? new ProfileWatchStore(stateDirectory) : null;
  if (store) await store.initialize();
  const watch = !readModelPath ? createProfileWatch({ store, fixture, clock, softPolicyRevision }) : null;
  const readModel = async () => {
    let value;
    try { value = await readReceiptFile(readModelPath); }
    catch (error) {
      if (liveController && error?.code === 'ENOENT') return { schemaVersion: 1, readModelVersion: 1,
        mode: 'LIVE_DEV_PUBLIC', source: liveSource, operationallyActionable: false,
        profileId: 'M30', asOfAt: new Date(clock()).toISOString(), health: 'NOT_OBSERVED',
        parameterRevision: null, nextRoundAt: null, newCandidates: [], rows: [],
        lastRound: null, history: [] };
      throw error;
    }
    if (value.readModelVersion !== 1 || value.mode !== 'RECORDED_R1M3'
      || value.operationallyActionable !== false || value.profileId !== 'M30'
      || !Array.isArray(value.rows) || !value.lastRound) throw new Error('READ_MODEL_INVALID');
    const age = clock() - Date.parse(value.lastRound.collectedAt ?? value.lastRound.closeAt);
    return { ...value, health: age > 1_800_000 ? 'HISTORICAL_OBSERVATION_EXPIRED' : value.health,
      rows: value.rows.map((row) => ({ ...row,
        state: row.skipped || age > 1_800_000 ? 'STALE' : row.state,
        direction: row.skipped || age > 1_800_000 || row.state === 'STALE' ? null : row.direction,
        confirmations: row.skipped || age > 1_800_000 || row.state === 'STALE' ? 0 : row.confirmations,
        softChecks: row.skipped || age > 1_800_000 || row.state === 'STALE'
          ? Object.fromEntries(Object.entries(row.softChecks ?? {}).map(([id, check]) => [id, { ...check, status: 'PENDING' }]))
          : row.softChecks,
        ticker24hReadingStatus: row.ticker24hChangePct === null || !row.ticker24hObservedAt
          ? 'NOT_RECORDED'
          : row.skipped || row.state === 'STALE' || clock() - Date.parse(row.ticker24hObservedAt) > 1_800_000
            || clock() < Date.parse(row.ticker24hObservedAt) ? 'RECORDED_STALE' : 'RECORDED_RECENT',
        observationAgeMs: row.lastObservedAt ? Math.max(0, clock() - Date.parse(row.lastObservedAt)) : null })) };
  };
  if (readModelPath && !liveController) await readModel();
  const csrfToken = randomBytes(32).toString('hex');
  const rawHtml = await readFile(join(here, 'index.html'), 'utf8');
  const html = rawHtml.replaceAll('__SENTINEL_CSRF_TOKEN__', csrfToken);
  if (html.includes('__SENTINEL_CSRF_TOKEN__')) throw new Error('UI_CSRF_TOKEN_TEMPLATE_INVALID');
  const uiAssets = new Map(await Promise.all(UI_ASSETS.map(async ([route, filename, type]) =>
    [route, { type, data: await readFile(join(here, 'assets', filename)) }])));
  let scheduleFailure = null;
  let liveRunActive = false;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (code, value) => {
      response.writeHead(code, { 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      response.end(`${JSON.stringify(value)}\n`);
    };
    try {
      if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/app')) {
        const localPort = server.address().port;
        // The browser entry point shares the exact 127.0.0.1 origin already required by POST.
        if (request.headers.host === `localhost:${localPort}`) {
          response.writeHead(307, { location: `http://127.0.0.1:${localPort}${url.pathname}${url.search}`,
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          return response.end();
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'" });
        response.end(html);
      } else if (request.method === 'GET' && uiAssets.has(url.pathname)) {
        const asset = uiAssets.get(url.pathname);
        response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff' });
        response.end(asset.data);
      } else if (request.method === 'GET' && url.pathname === '/api/state') {
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        const current = readModelPath ? await readModel() : { ...await watch.getState(), scheduleFailure };
        if (watchdog) current.watchdog = await watchdog.snapshot();
        send(200, liveController ? { ...current, mode: 'LIVE_DEV_PUBLIC', source: liveSource,
          operationallyActionable: false, preflight: initialPreflight } : current);
      } else if (request.method === 'GET' && request.url === '/api/compass-shadow?profile=M30') {
        if (!liveController || !compassWorker || request.headers.host !== '127.0.0.1:'+server.address().port ||
            request.headers.origin || request.headers['x-sentinel-shadow']!=='1') return send(403,{error:'LOCAL_ONLY'});
        if (liveRunActive || liveController.isActive() || initialPreflight?.status!=='PASS') {
          return send(200,{schema:shadowSchema,status:'BUSY'});
        }
        const current=await readModel();
        const data=await compassWorker.getEvidence(current);
        if (liveRunActive || liveController.isActive() || compassWorker.status().scopeStatus!=='READY') {
          return send(200,{schema:shadowSchema,status:'UNAVAILABLE'});
        }
        return send(200,projectSeed(current,data,clock(),liveSource));
      } else if (request.method === 'GET' && request.url === '/api/compass-watch-evidence?profile=M30') {
        if (!liveController || !compassWorker?.getWatchEvidence ||
            request.headers.host !== '127.0.0.1:'+server.address().port || request.headers.origin ||
            request.headers['x-sentinel-shadow'] !== '1') return send(403,{error:'LOCAL_ONLY'});
        if (liveRunActive || liveController.isActive() || initialPreflight?.status !== 'PASS')
          return send(200,{schema:'COMPASS_WATCH_EVIDENCE_V1',status:'BUSY',rows:[]});
        const current = await readModel();
        const result = await compassWorker.getWatchEvidence(current);
        if (liveRunActive || liveController.isActive() || compassWorker.status().scopeStatus !== 'READY')
          return send(200,{schema:'COMPASS_WATCH_EVIDENCE_V1',status:'UNAVAILABLE',rows:[]});
        return send(200,{schema:'COMPASS_WATCH_EVIDENCE_V1',closeAt:current.lastRound?.closeAt ?? null,
          asOf:new Date(clock()).toISOString(),...result});
      } else if (request.method === 'GET' && url.pathname === '/api/compass') {
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        const current = readModelPath ? await readModel() : { ...await watch.getState(), scheduleFailure };
        const state = liveController ? { ...current, mode: 'LIVE_DEV_PUBLIC', source: liveSource,
          operationallyActionable: false, preflight: initialPreflight } : current;
        const compassEvidence = await compassWorker?.getEvidence(state) ?? {};
        const projected = await projectCompass(state, { now: clock(), evidenceBySymbol: compassEvidence });
        send(200, { ...projected, acquisitionStatus: compassWorker?.status?.().scopeStatus ?? 'NOT_CONFIGURED' });
      } else if (request.method === 'POST' && url.pathname === '/api/refresh') {
        if (readModelPath && !liveController) return send(405, { error: 'READ_ONLY_MODE' });
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        try { verifyLocalPost(request, server, csrfToken); }
        catch (error) { return send(403, { error: safeDevServiceError(error) }); }
        if (request.headers['transfer-encoding']
          || request.headers['content-length'] && request.headers['content-length'] !== '0') {
          return send(400, { error: 'REQUEST_BODY_NOT_ALLOWED' });
        }
        if (liveController) {
          const result = await runLiveRound('MANUAL');
          const current = await readModel();
          return send(200, { cycle: result.status, terminalState: result.terminalState ?? null,
            requests: Number.isSafeInteger(result.requests) ? result.requests : 0,
            state: { ...current, mode: 'LIVE_DEV_PUBLIC', source: liveSource,
              operationallyActionable: false, preflight: initialPreflight,
              ...(watchdog ? { watchdog: await watchdog.snapshot() } : {}) } });
        }
        const result = await watch.runCycle('MANUAL');
        send(200, { cycle: result.status, state: { ...await watch.getState(), scheduleFailure } });
      } else if (request.method === 'POST' && url.pathname === '/api/watchdog') {
        if (!watchdog || !liveController) return send(404, { error: 'WATCHDOG_NOT_AVAILABLE' });
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        try { verifyLocalPost(request, server, csrfToken); }
        catch (error) { return send(403, { error: safeDevServiceError(error) }); }
        if (request.headers['transfer-encoding']
          || request.headers['content-length'] && request.headers['content-length'] !== '0') {
          return send(400, { error: 'REQUEST_BODY_NOT_ALLOWED' });
        }
        const enabled = url.searchParams.get('enabled');
        if (enabled !== 'true' && enabled !== 'false') return send(400, { error: 'WATCHDOG_ENABLE_VALUE_INVALID' });
        const state = await watchdog.setEnabled(enabled === 'true');
        return send(200, { watchdog: state });
      } else send(404, { error: 'NOT_FOUND' });
    } catch (error) {
      const message = String(error?.message ?? error);
      const safeMessage = safeDevServiceError(error);
      send(message === 'CYCLE_ALREADY_RUNNING_OR_UNRECOVERED' || message === 'ANALYSIS_ALREADY_RUNNING'
        ? 409 : 422, { error: safeMessage });
    }
  });
  const runLiveRound = async (trigger) => {
    if (liveRunActive) throw new Error('ANALYSIS_ALREADY_RUNNING');
    liveRunActive = true;
    const latestClose = new Date(Math.floor(clock() / (30 * 60_000)) * (30 * 60_000)).toISOString();
    try {
      // Both manual and scheduled work share one lock and the same controller/store/C06 path.
      await liveController.preflight();
      const result = await liveController.run();
      if (result.receiptPath) await publishLiveReceipt(result.receiptPath);
      if (trigger === 'MANUAL' && watchdog) {
        const handled = Boolean(result.receiptPath) || ['DUPLICATE_CLOSED_CANDLE', 'NO_NEW_OBSERVATION',
          'C06_CLOSE_ALREADY_CONSUMED'].includes(result.status);
        await watchdog.noteManual(latestClose, result.status, handled);
      }
      return result;
    } finally { liveRunActive = false; }
  };
  if (watchdog) {
    watchdog.setExecutor({ runRound: () => runLiveRound('SCHEDULE'),
      isBusy: () => liveRunActive });
  }
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', ready);
  });
  if (watchdog) await watchdog.start();
  let paperTimer = null;
  if (paperWorker) {
    const tick = () => {
      if (!liveRunActive) paperWorker.tick().catch(error => {
        if (error?.message !== 'DEV_SERVICE_TRUST_FILE_UNAVAILABLE')
          process.stderr.write('PAPER_M1_TICK_BLOCKED\n');
      });
    };
    paperTimer = setInterval(tick, 5000);
  }
  let compassTimer = null;
  if (compassWorker) {
    const tickCompass = async () => {
      try { await compassWorker.tick(await readModel()); }
      catch { process.stderr.write('COMPASS_EVIDENCE_TICK_BLOCKED\n'); }
    };
    compassTimer = setInterval(tickCompass, 10_000);
    queueMicrotask(tickCompass);
  }
  let timer = null;
  if (scheduleIntervalMs !== null) {
    timer = setInterval(() => {
      watch.tick(clock()).catch((error) => {
        scheduleFailure = String(error?.message ?? error);
        process.stderr.write(`SENTINEL_PROFILE_WATCH_SCHEDULE_FAILED ${scheduleFailure}\n`);
        clearInterval(timer);
        timer = null;
      });
    }, scheduleIntervalMs);
  }
  return { server, watch, fixture, watchdog, address: `http://127.0.0.1:${server.address().port}`,
    close: async () => { if (timer) clearInterval(timer); if (compassTimer) clearInterval(compassTimer);
      if (paperTimer) clearInterval(paperTimer);
      await paperWorker?.pauseForSentinel();
      watchdog?.stop(); await new Promise((done) => server.close(done)); } };
}

export async function startSystemdDevService({ controller, servicePaths, publicGroup, port = 4177,
  initialPreflight = { status: 'PASS' }, trustedPublicParent = false,
  liveSource = 'BINANCE_USDM_PUBLIC_REST', clock = Date.now } = {}) {
  if (!controller || !servicePaths || !Number.isSafeInteger(publicGroup) || publicGroup < 0) {
    throw new Error('DEV_SERVICE_START_DEPENDENCY_INVALID');
  }
  const [publication, receipt] = await Promise.all([
    import('./dev-session-r1-ui-successor.mjs'), import('./receipt-read-model.mjs'),
  ]);
  await publication.publishSanitizedReceipt({recover:true, readReceipt:receipt.readReceiptFile,
    project:receipt.projectR1M3Receipt, privateDirectory:servicePaths.receipts,
    publicModel:servicePaths.publicModel, publicGroup, trustedPublicParent
  }).catch(error=>process.stderr.write('SENTINEL_RECOVERY_UNAVAILABLE:'+safeDevServiceError(error)+'\n'));
  const watchdog = new M30CloseWatchdog({ store: new ProfileWatchStore(servicePaths.store),
    runRound: async () => ({ status: 'NOT_CONFIGURED' }), preflight: () => controller.preflight(),
    clock, safeError: (error) => safeDevServiceError(error) });
  const compassWorker = createInstalledCompassWorker({ controller,
    stateReader: () => receipt.readReceiptFile(servicePaths.publicModel),
    nativeTransportFactory: nativeTransport,
    readScope: async path => {
      const bytes = await readTrustedFile(path, { owner: 0, group: process.getgid(),
        mode: 0o440, maxBytes: 4096, directoryOwner: 0 });
      const raw = bytes.toString('utf8');
      const parsed = JSON.parse(raw);
      if (JSON.stringify(parsed) !== raw.trim()) throw new Error('COMPASS_SCOPE_CLOSED');
      return parsed;
    }, clock });
  const paperWorker = initialPreflight.status === 'PASS' ? createPaperWorker({
    controller, clock, publicGroup, outputDirectory: servicePaths.publicRoot,
    stateReader: () => receipt.readReceiptFile(servicePaths.publicModel),
    nativeTransportFactory: nativeTransport,
    readScope: async path => (await readTrustedFile(path, { owner: 0, group: process.getgid(),
      mode: 0o440, maxBytes: 4096, directoryOwner: 0 })).toString('utf8'),
  }) : null;
  controller.setCompassPause(() => Promise.all([
    compassWorker.pauseForSentinel(), paperWorker?.pauseForSentinel(),
  ]));
  return startProfileWatchServer({ stateDirectory: servicePaths.store,
    readModelPath: servicePaths.publicModel, liveController: controller, watchdog, compassWorker, paperWorker,
    initialPreflight, publishLiveReceipt: (receiptPath) => publication.publishSanitizedReceipt({
      receiptPath, readReceipt: receipt.readReceiptFile, project: receipt.projectR1M3Receipt,
      privateDirectory: servicePaths.receipts, publicModel: servicePaths.publicModel,
      publicGroup, trustedPublicParent }),
    liveSource, port, clock });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--public-dev-session') {
    try {
      const [{ productionController }, publication, receipt] = await Promise.all([
        import('./dev-session-r1.mjs'), import('./dev-session-r1-ui-successor.mjs'), import('./receipt-read-model.mjs'),
      ]);
      const groupRows = (await readFile('/etc/group', 'utf8')).split('\n').filter((row) => row.startsWith('axodus:'));
      if (groupRows.length !== 1) throw new Error('UI_PUBLICATION_READER_GROUP_INVALID');
      const publicGroup = Number(groupRows[0].split(':')[2]);
      if (!Number.isSafeInteger(publicGroup) || publicGroup < 0) throw new Error('UI_PUBLICATION_READER_GROUP_INVALID');
      const controller = productionController();
      let initialPreflight;
      try { await controller.preflight(); initialPreflight = { status: 'PASS' }; }
      catch (error) {
        const code = String(error?.message ?? '');
        const allowed = new Set(['DEV_SESSION_UNAVAILABLE_EXPIRED_OR_REVOKED', 'DEV_STAGE_BINDING_UNAVAILABLE',
          'DEV_SESSION_HOST_CONDITION_UNVERIFIED', 'DEV_SESSION_HOST_RESOURCES_INSUFFICIENT',
          'DEV_SESSION_RUNTIME_IDENTITY_INVALID', 'PUBLIC_OPERATIONAL_GATE_CLOSED']);
        initialPreflight = { status: 'BLOCKED', reason: allowed.has(code) ? code : 'PREFLIGHT_BLOCKED' };
      }
      const app = await startProfileWatchServer({
        readModelPath: publication.PUBLIC_MODEL,
        liveController: controller,
        initialPreflight,
        publishLiveReceipt: (receiptPath) => publication.publishSanitizedReceipt({
          receiptPath, readReceipt: receipt.readReceiptFile, project: receipt.projectR1M3Receipt, publicGroup,
        }),
        liveSource: 'BINANCE_USDM_PUBLIC_REST', port: 4177,
      });
      process.stdout.write(`SENTINEL_PUBLIC_DEV_UI_READY ${app.address} source=BINANCE_USDM_PUBLIC_REST profile=M30 preflight=${initialPreflight.status}\n`);
      const stop = async () => { await app.close(); process.exit(0); };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    } catch (error) {
      process.stderr.write(`${String(error?.message ?? 'SENTINEL_PUBLIC_DEV_UI_START_FAILED')}\n`);
      process.exitCode = 2;
    }
  } else if (args.length === 1 && args[0] === '--systemd-dev-service') {
    try {
      const controllerModule = await import('./dev-service-successor-v1.mjs');
      const { SERVICE_PATHS } = controllerModule;
      const groupRows = (await readFile('/etc/group', 'utf8')).split('\n').filter((row) => row.startsWith('axodus:'));
      if (groupRows.length !== 1) throw new Error('UI_PUBLICATION_READER_GROUP_INVALID');
      const publicGroup = Number(groupRows[0].split(':')[2]);
      if (!Number.isSafeInteger(publicGroup) || publicGroup < 0) throw new Error('UI_PUBLICATION_READER_GROUP_INVALID');
      const controller = controllerModule.createDevServiceController();
      let initialPreflight;
      try { await controller.preflight(); initialPreflight = { status: 'PASS' }; }
      catch (error) {
        initialPreflight = { status: 'BLOCKED',
          reason: safeDevServiceError(error, 'DEV_SERVICE_PREFLIGHT_FAILED') };
      }
      const app = await startSystemdDevService({ controller, servicePaths: SERVICE_PATHS,
        publicGroup, initialPreflight, port: 4177 });
      process.stdout.write(`SENTINEL_DEV_SERVICE_READY ${app.address} policy=DEV_SERVICE_V1 preflight=${initialPreflight.status}\n`);
      let stopping = false;
      const stop = async () => { if (!stopping) { stopping = true; await app.close(); process.exit(0); } };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    } catch (error) {
      process.stderr.write(`${String(error?.message ?? 'SENTINEL_DEV_SERVICE_START_FAILED')}\n`);
      process.exitCode = 2;
    }
  } else {
  const value = (flag) => { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; };
  const stateDirectory = value('--state-dir');
  const readModelPath = value('--read-model');
  const fixturePath = value('--fixture') ?? join(here, 'fixture.json');
  const port = value('--port') === undefined ? 4177 : Number(value('--port'));
  const interval = value('--schedule-interval-ms');
  const softPolicyRevision = value('--soft-policy') ?? null;
  if ((!stateDirectory && !readModelPath) || (stateDirectory && readModelPath)
    || (stateDirectory && !stateDirectory.startsWith('/')) || (readModelPath && !readModelPath.startsWith('/'))
    || (readModelPath && (interval !== undefined || value('--fixture') !== undefined || softPolicyRevision !== null))
    || (softPolicyRevision !== null && softPolicyRevision !== M30_DEV_SOFT_POLICY)
    || !Number.isInteger(port) || port < 0 || port > 65535
    || args.some((arg, index) => arg.startsWith('--') && !['--state-dir', '--read-model', '--fixture', '--port', '--schedule-interval-ms', '--soft-policy'].includes(arg)
      || index % 2 === 1 && arg.startsWith('--'))) {
    process.stderr.write('usage: node server.mjs (--systemd-dev-service | --public-dev-session | --state-dir /private/dev-state | --read-model /private/read-model.json) [--fixture /offline/fixture.json] [--port 4177] [--schedule-interval-ms 1000] [--soft-policy M30_DEV_SOFT_CHECKS_V1]\n');
    process.exitCode = 2;
  } else {
    const app = await startProfileWatchServer({ stateDirectory, fixturePath, port, readModelPath, softPolicyRevision,
      scheduleIntervalMs: interval === undefined ? null : Number(interval) });
    process.stdout.write(`SENTINEL_PROFILE_WATCH_DEV_READY ${app.address} source=${readModelPath ? 'RECORDED_R1M3' : 'FIXED_SYNTHETIC'} profile=M30\n`);
    const stop = async () => { await app.close(); process.exit(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  }
}
