/**
 * VELUDO M2.2 — Headless Chromium AudioWorklet Verification Suite
 *
 * Uses the centralized telemetry protocol (`src/dsp/engine/telemetrySchema.json`) so
 * buffer names and scalar indices can never drift from `VeludoWorklet.ts`.
 *
 * Clearly separates two distinct validation stages:
 *   Stage 1 — `OfflineAudioContext` DSP & IPC Verification (NOT a real-time deadline proof):
 *     1. Loads the compiled `VeludoWorklet*.js` module and instantiates `veludo-processor`.
 *     2. Synchronizes parameters explicitly via `sync` / `syncAck` before rendering.
 *     3. Verifies finite, non-silent, bounded output for Mode B and Mode C.
 *     4. Verifies diagnostics reception, detected F0 (~220 Hz), and Mode C lattice/candidate telemetry.
 *     5. Verifies measurable audio delta between `amount: 0` (neutral) and `amount: 100` (active)
 *        for both Mode B and Mode C.
 *     6. Verifies transferable buffer return & reuse (`buffersReturnedCount > 0`).
 *     7. Verifies all three telemetry modes: `'full'`, `'scalar'`, and `'off'`.
 *     8. Verifies zero browser `pageerror` / processor errors.
 *
 *   Stage 2 — Real `AudioContext` Streaming Check (hardened in M2.2 Section 5.4):
 *     - Feeds a sustained synthetic signal into a real `AudioContext` + `AudioWorkletNode`
 *       under `'full'`, `'scalar'`, and `'off'` (Mode B) plus Mode C `'full'`.
 *     - Probes live audio output RMS BEFORE `muteGain(0)` via `AnalyserNode` to verify active,
 *       non-silent audio flow through the worklet graph.
 *     - Listens to `node.onprocessorerror` and fails immediately if any worklet error occurs.
 *     - Asserts `ctx.currentTime > 0.5s`, strictly advancing `frameIndex`, `diagCount >= 10`
 *       in `'full'` and `'scalar'`, and `0` in `'off'`.
 *     - Explicitly reports `timingSource` ('high-res' | 'unavailable') honestly without ever
 *       claiming zero hardware dropouts from `requestAnimationFrame` delta alone.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const SCHEMA_PATH = path.resolve(ROOT_DIR, 'src/dsp/engine/telemetrySchema.json');
const TELEMETRY_SCHEMA = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function run() {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('dist/index.html not found. Run `npm run build` first.');
  }

  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.error(
      'Playwright is not installed. Run `npm ci` followed by `npx playwright install chromium`.'
    );
    process.exit(1);
  }

  const assetsDir = path.join(DIST_DIR, 'assets');
  const workletFile = fs
    .readdirSync(assetsDir)
    .find((f) => f.startsWith('VeludoWorklet') && f.endsWith('.js'));

  if (!workletFile) {
    throw new Error('Could not find compiled VeludoWorklet*.js in dist/assets/.');
  }

  const { server, port } = await startStaticServer(DIST_DIR);
  const baseUrl = `http://127.0.0.1:${port}`;
  const launchOpts = {
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  };
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  } else {
    const defaultExec = playwright.chromium.executablePath();
    if (!fs.existsSync(defaultExec)) {
      const containerFallback = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
      if (fs.existsSync(containerFallback)) {
        launchOpts.executablePath = containerFallback;
      }
    }
  }
  const browser = await playwright.chromium.launch(launchOpts);

  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    const result = await page.evaluate(
      async ({ workletAssetPath, schema }) => {
        const idx = schema.scalarIndex;
        const fields = schema.bufferFields;
        const msgTypes = schema.messageTypes;

        function buildRoughSignal(ctx, durationSec, f0 = 220) {
          const sr = ctx.sampleRate;
          const length = Math.round(sr * durationSec);
          const buf = ctx.createBuffer(1, length, sr);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < length; i++) {
            const t = i / sr;
            let s = 0;
            for (let m = 1; m <= 8; m++) {
              s += (0.24 / m) * Math.sin(2 * Math.PI * f0 * m * t);
            }
            for (let k = 1; k <= 5; k++) {
              s += (0.09 / k) * Math.sin(2 * Math.PI * (f0 * (k + 1 / 3)) * t);
              s += (0.08 / k) * Math.sin(2 * Math.PI * (f0 * (k + 2 / 3)) * t);
            }
            ch[i] = s * 0.7;
          }
          return buf;
        }

        function sendSync(node, id) {
          return new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`syncAck timeout for id=${id}`)),
              3000
            );
            const prevHandler = node.port.onmessage;
            node.port.onmessage = (ev) => {
              if (ev.data && ev.data.type === msgTypes.syncAck && ev.data.id === id) {
                clearTimeout(timer);
                node.port.onmessage = prevHandler;
                resolve(ev.data);
                return;
              }
              if (prevHandler) prevHandler(ev);
            };
            node.port.postMessage({ type: msgTypes.sync, id });
          });
        }

        async function runOfflineCase(params, telemetryMode, telemetryHz = 30) {
          const sampleRate = 48000;
          const durationSec = 0.6;
          const length = Math.round(sampleRate * durationSec);
          const ctx = new OfflineAudioContext(1, length, sampleRate);
          await ctx.audioWorklet.addModule(workletAssetPath);

          const srcBuffer = buildRoughSignal(ctx, durationSec, 220);
          const source = ctx.createBufferSource();
          source.buffer = srcBuffer;

          const node = new AudioWorkletNode(ctx, 'veludo-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { initialParams: params },
          });

          let processorErrors = 0;
          node.onprocessorerror = () => {
            processorErrors++;
          };

          let diagMessages = 0;
          let spectralBuffersReceived = 0;
          let nullSpectralBuffers = 0;
          let lastSampleRate = 0;
          let lastF0 = 0;
          let lastTimingSource = 'unavailable';
          let lastTimingAvailable = false;
          let lastQuantumDspMs = Number.NaN;
          let lastQuantumTelemetryMs = Number.NaN;
          let lastQuantumTotalMs = Number.NaN;
          let maxBuffersReturned = 0;
          let maxBuffersSent = 0;
          let maxDroppedFrames = 0;
          let maxModeCF03Conf = 0;
          let maxModeCApprovedCount = 0;
          let maxModeCAffectedBinsPct = 0;

          node.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg || msg.type !== msgTypes.diagnostics) return;
            diagMessages++;
            const scalarBuf = msg[fields.scalarBuffer];
            const spectralBuf = msg[fields.spectralBuffer];
            const sc = new Float64Array(scalarBuf);
            lastSampleRate = sc[idx.sampleRate];
            if (sc[idx.f0] > 0) lastF0 = sc[idx.f0];
            if (sc[idx.modeCF03Conf] > maxModeCF03Conf) maxModeCF03Conf = sc[idx.modeCF03Conf];
            if (sc[idx.modeCApprovedCount] > maxModeCApprovedCount) {
              maxModeCApprovedCount = sc[idx.modeCApprovedCount];
            }
            if (sc[idx.modeCAffectedBinsPct] > maxModeCAffectedBinsPct) {
              maxModeCAffectedBinsPct = sc[idx.modeCAffectedBinsPct];
            }
            lastTimingSource = msg.timingSource || 'unavailable';
            lastTimingAvailable = Boolean(msg.timingAvailable);
            lastQuantumDspMs = msg.quantumDspMs;
            lastQuantumTelemetryMs = msg.quantumTelemetryMs;
            lastQuantumTotalMs = msg.quantumLastMs;
            if (msg.buffersSentCount > maxBuffersSent) maxBuffersSent = msg.buffersSentCount;
            if (msg.buffersReturnedCount > maxBuffersReturned) {
              maxBuffersReturned = msg.buffersReturnedCount;
            }
            if (msg.droppedVisualFrames > maxDroppedFrames) {
              maxDroppedFrames = msg.droppedVisualFrames;
            }
            if (spectralBuf) {
              spectralBuffersReceived++;
            } else {
              nullSpectralBuffers++;
            }

            const transfers = [scalarBuf];
            const ret = {
              type: msgTypes.returnBuffers,
              [fields.scalarBuffer]: scalarBuf,
            };
            if (spectralBuf) {
              ret[fields.spectralBuffer] = spectralBuf;
              transfers.push(spectralBuf);
            }
            node.port.postMessage(ret, transfers);
          };

          node.port.postMessage({ type: msgTypes.setTelemetryMode, mode: telemetryMode });
          node.port.postMessage({ type: msgTypes.setTelemetryHz, hz: telemetryHz });
          node.port.postMessage({ type: msgTypes.setParams, params });
          const preSync = await sendSync(node, 1);

          source.connect(node);
          node.connect(ctx.destination);
          source.start(0);

          const checkpoints = [0.15, 0.3, 0.45];
          for (const tSec of checkpoints) {
            ctx.suspend(tSec).then(async () => {
              await new Promise((r) => setTimeout(r, 25));
              await sendSync(node, Math.round(tSec * 1000));
              await ctx.resume();
            });
          }

          const rendered = await ctx.startRendering();
          await new Promise((r) => setTimeout(r, 25));
          const postSync = await sendSync(node, 2);

          const out = rendered.getChannelData(0);
          let rmsSq = 0;
          let nonFinite = 0;
          let peak = 0;
          for (let i = 0; i < out.length; i++) {
            const v = out[i];
            if (!Number.isFinite(v)) nonFinite++;
            const a = Math.abs(v);
            if (a > peak) peak = a;
            rmsSq += v * v;
          }

          return {
            samples: Array.from(out.subarray(4096, 20480)),
            length: out.length,
            rms: Math.sqrt(rmsSq / out.length),
            peak,
            nonFinite,
            processorErrors,
            diagMessages,
            spectralBuffersReceived,
            nullSpectralBuffers,
            lastSampleRate,
            lastF0,
            maxModeCF03Conf,
            maxModeCApprovedCount,
            maxModeCAffectedBinsPct,
            lastTimingSource,
            lastTimingAvailable,
            lastQuantumDspMs,
            lastQuantumTelemetryMs,
            lastQuantumTotalMs,
            buffersSentCount: Math.max(maxBuffersSent, postSync.buffersSentCount),
            buffersReturnedCount: Math.max(maxBuffersReturned, postSync.buffersReturnedCount),
            droppedVisualFrames: Math.max(maxDroppedFrames, postSync.droppedVisualFrames),
            appliedAmount: preSync.params.amount,
            appliedAlgorithm: preSync.params.algorithm,
            appliedTelemetryMode: preSync.telemetryMode,
          };
        }

        function computeRmsDiff(a, b) {
          let diffSq = 0;
          const nComp = Math.min(a.length, b.length);
          for (let i = 0; i < nComp; i++) {
            const d = a[i] - b[i];
            diffSq += d * d;
          }
          return Math.sqrt(diffSq / Math.max(1, nComp));
        }

        // Stage 1: OfflineAudioContext DSP & IPC verification (Mode B + Mode C)
        const neutralRes = await runOfflineCase(
          { algorithm: 'B', amount: 0, adaptive: 0, residualPreserve: 0, fftSize: 2048 },
          'full',
          40
        );
        const activeRes = await runOfflineCase(
          { algorithm: 'B', amount: 100, adaptive: 0, residualPreserve: 0, fftSize: 2048 },
          'full',
          40
        );
        const scalarRes = await runOfflineCase(
          { algorithm: 'B', amount: 80, adaptive: 50, fftSize: 2048 },
          'scalar',
          40
        );
        const offRes = await runOfflineCase(
          { algorithm: 'B', amount: 80, adaptive: 50, fftSize: 2048 },
          'off',
          40
        );
        const modeCNeutralRes = await runOfflineCase(
          { algorithm: 'C', amount: 0, adaptive: 0, fftSize: 2048 },
          'full',
          40
        );
        const modeCActiveRes = await runOfflineCase(
          { algorithm: 'C', amount: 100, adaptive: 0, fftSize: 2048 },
          'full',
          40
        );
        const modeC2ActiveRes = await runOfflineCase(
          { algorithm: 'C2', amount: 100, adaptive: 0, fftSize: 2048 },
          'full',
          40
        );
        const modeBCActiveRes = await runOfflineCase(
          { algorithm: 'BC', amount: 100, adaptive: 0, fftSize: 2048 },
          'full',
          40
        );

        const paramChangeDeltaRms = computeRmsDiff(neutralRes.samples, activeRes.samples);
        const modeCParamChangeDeltaRms = computeRmsDiff(
          modeCNeutralRes.samples,
          modeCActiveRes.samples
        );
        const modeC2ParamChangeDeltaRms = computeRmsDiff(
          modeCNeutralRes.samples,
          modeC2ActiveRes.samples
        );
        const modeBCParamChangeDeltaRms = computeRmsDiff(
          modeCNeutralRes.samples,
          modeBCActiveRes.samples
        );

        // Stage 2: Hardened Real AudioContext streaming check (Section 5.4)
        async function runRealtimeStreamingCheck(algorithm, telemetryMode, fftSize) {
          const ctx = new AudioContext({ sampleRate: 48000 });
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          await ctx.audioWorklet.addModule(workletAssetPath);

          const srcBuffer = buildRoughSignal(ctx, 1.0, 220);
          const source = ctx.createBufferSource();
          source.buffer = srcBuffer;
          source.loop = true;

          const node = new AudioWorkletNode(ctx, 'veludo-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: {
              initialParams: { algorithm, amount: 75, adaptive: 60, fftSize },
            },
          });

          let processorErrors = 0;
          node.onprocessorerror = () => {
            processorErrors++;
          };

          let diagCount = 0;
          let timingSource = 'unavailable';
          let timingAvailable = false;
          let maxQuantumMs = Number.NaN;
          let deadlineExceeded = 0;
          let quantumCount = 0;
          let droppedVisualFrames = 0;
          let firstFrameIndex = -1;
          let lastFrameIndex = -1;
          let frameIndexMonotonic = true;

          node.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg || msg.type !== msgTypes.diagnostics) return;
            diagCount++;
            timingSource = msg.timingSource || 'unavailable';
            timingAvailable = Boolean(msg.timingAvailable);
            if (Number.isFinite(msg.quantumMaxMs)) maxQuantumMs = msg.quantumMaxMs;
            deadlineExceeded = msg.quantumDeadlineExceeded;
            quantumCount = msg.quantumCount;
            droppedVisualFrames = msg.droppedVisualFrames;

            const scalarBuf = msg[fields.scalarBuffer];
            const spectralBuf = msg[fields.spectralBuffer];
            const sc = new Float64Array(scalarBuf);
            const fIdx = sc[idx.frameIndex];
            if (firstFrameIndex < 0) firstFrameIndex = fIdx;
            if (lastFrameIndex >= 0 && fIdx < lastFrameIndex) {
              frameIndexMonotonic = false;
            }
            lastFrameIndex = fIdx;

            const transfers = [scalarBuf];
            const ret = {
              type: msgTypes.returnBuffers,
              [fields.scalarBuffer]: scalarBuf,
            };
            if (spectralBuf) {
              ret[fields.spectralBuffer] = spectralBuf;
              transfers.push(spectralBuf);
            }
            node.port.postMessage(ret, transfers);
          };

          node.port.postMessage({ type: msgTypes.setTelemetryMode, mode: telemetryMode });
          node.port.postMessage({ type: msgTypes.setTelemetryHz, hz: 30 });
          await sendSync(node, 100);

          // Probe live output RMS via AnalyserNode BEFORE muteGain(0) so we prove real audio flows!
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          const muteGain = ctx.createGain();
          muteGain.gain.value = 0;

          source.connect(node);
          node.connect(analyser);
          analyser.connect(muteGain);
          muteGain.connect(ctx.destination);
          source.start();

          const probeBuf = new Float32Array(analyser.fftSize);
          let maxObservedOutputRms = 0;
          let nonSilentProbeCount = 0;
          const rafDeltas = [];

          await new Promise((resolve) => {
            const start = performance.now();
            let prev = start;
            function step(now) {
              rafDeltas.push(now - prev);
              prev = now;
              analyser.getFloatTimeDomainData(probeBuf);
              let sq = 0;
              for (let i = 0; i < probeBuf.length; i++) sq += probeBuf[i] * probeBuf[i];
              const rms = Math.sqrt(sq / probeBuf.length);
              if (rms > maxObservedOutputRms) maxObservedOutputRms = rms;
              if (rms > 0.005) nonSilentProbeCount++;

              if (now - start >= 850) {
                resolve();
              } else {
                requestAnimationFrame(step);
              }
            }
            requestAnimationFrame(step);
          });

          const elapsedAudioTimeSec = ctx.currentTime;
          const endSync = await sendSync(node, 101);
          source.stop();
          node.disconnect();
          analyser.disconnect();
          await ctx.close();

          const maxRafMs = rafDeltas.length > 0 ? Math.max(...rafDeltas) : 0;
          return {
            algorithm,
            fftSize,
            telemetryMode,
            sampleRate: ctx.sampleRate,
            elapsedAudioTimeSec: Number(elapsedAudioTimeSec.toFixed(3)),
            processorErrors,
            maxObservedOutputRms: Number(maxObservedOutputRms.toFixed(4)),
            nonSilentProbeCount,
            diagCount,
            firstFrameIndex,
            lastFrameIndex,
            frameIndexAdvanced: lastFrameIndex > firstFrameIndex,
            frameIndexMonotonic,
            timingSource: endSync.timingSource || timingSource,
            timingAvailable: timingAvailable || endSync.timingAvailable,
            maxQuantumMs,
            deadlineExceeded,
            quantumCount: Math.max(quantumCount, endSync.quantumCount),
            droppedVisualFrames: Math.max(droppedVisualFrames, endSync.droppedVisualFrames),
            uiMaxRafDeltaMs: Number(maxRafMs.toFixed(2)),
          };
        }

        const rtBFull2048 = await runRealtimeStreamingCheck('B', 'full', 2048);
        const rtBScalar2048 = await runRealtimeStreamingCheck('B', 'scalar', 2048);
        const rtBOff2048 = await runRealtimeStreamingCheck('B', 'off', 2048);
        const rtCFull2048 = await runRealtimeStreamingCheck('C', 'full', 2048);
        const rtC2Full2048 = await runRealtimeStreamingCheck('C2', 'full', 2048);
        const rtBCFull2048 = await runRealtimeStreamingCheck('BC', 'full', 2048);
        const rtCFull4096 = await runRealtimeStreamingCheck('C', 'full', 4096);

        return {
          offline: {
            neutral: { ...neutralRes, samples: undefined },
            active: { ...activeRes, samples: undefined },
            scalar: { ...scalarRes, samples: undefined },
            off: { ...offRes, samples: undefined },
            modeCNeutral: { ...modeCNeutralRes, samples: undefined },
            modeCActive: { ...modeCActiveRes, samples: undefined },
            modeC2Active: { ...modeC2ActiveRes, samples: undefined },
            modeBCActive: { ...modeBCActiveRes, samples: undefined },
            paramChangeDeltaRms,
            modeCParamChangeDeltaRms,
            modeC2ParamChangeDeltaRms,
            modeBCParamChangeDeltaRms,
          },
          realtimeStreaming: {
            rtBFull2048,
            rtBScalar2048,
            rtBOff2048,
            rtCFull2048,
            rtC2Full2048,
            rtBCFull2048,
            rtCFull4096,
          },
        };
      },
      { workletAssetPath: `/assets/${workletFile}`, schema: TELEMETRY_SCHEMA }
    );

    // Assertions — Stage 1 (OfflineAudioContext DSP & IPC)
    if (pageErrors.length > 0) {
      throw new Error(`Page errors detected: ${pageErrors.join('; ')}`);
    }

    const {
      neutral,
      active,
      scalar,
      off,
      modeCNeutral,
      modeCActive,
      modeC2Active,
      modeBCActive,
      paramChangeDeltaRms,
      modeCParamChangeDeltaRms,
      modeC2ParamChangeDeltaRms,
      modeBCParamChangeDeltaRms,
    } = result.offline;

    for (const [label, r] of [
      ['neutral', neutral],
      ['active', active],
      ['scalar', scalar],
      ['off', off],
      ['modeCNeutral', modeCNeutral],
      ['modeCActive', modeCActive],
      ['modeC2Active', modeC2Active],
      ['modeBCActive', modeBCActive],
    ]) {
      if (r.processorErrors > 0) {
        throw new Error(`[${label}] AudioWorklet processor errors: ${r.processorErrors}`);
      }
      if (r.nonFinite > 0) {
        throw new Error(`[${label}] Non-finite samples produced: ${r.nonFinite}`);
      }
      if (r.rms < 0.01) {
        throw new Error(`[${label}] Output appears silent (RMS=${r.rms})`);
      }
      if (r.peak > 4.0) {
        throw new Error(`[${label}] Output exceeded safe bound (peak=${r.peak})`);
      }
    }

    if (active.diagMessages < 3) {
      throw new Error(`Expected >= 3 diagnostics frames in 'full' mode, got ${active.diagMessages}`);
    }
    if (active.lastSampleRate !== 48000) {
      throw new Error(`Unexpected scalar[sampleRate]=${active.lastSampleRate} (expected 48000)`);
    }
    if (Math.abs(active.lastF0 - 220) > 8.0) {
      throw new Error(`Detected F0=${active.lastF0} Hz incompatible with 220 Hz test signal`);
    }
    if (active.appliedAmount !== 100 || neutral.appliedAmount !== 0) {
      throw new Error(
        `syncAck parameter mismatch: neutral=${neutral.appliedAmount}, active=${active.appliedAmount}`
      );
    }
    if (paramChangeDeltaRms < 0.005) {
      throw new Error(
        `No measurable audio delta after Mode B parameter change (amount 0 -> 100): RMS=${paramChangeDeltaRms}`
      );
    }
    if (modeCActive.appliedAlgorithm !== 'C') {
      throw new Error(`Expected Mode C algorithm in syncAck, got ${modeCActive.appliedAlgorithm}`);
    }
    if (modeC2Active.appliedAlgorithm !== 'C2' || modeBCActive.appliedAlgorithm !== 'BC') {
      throw new Error(
        `Expected C2/BC algorithms in syncAck, got C2=${modeC2Active.appliedAlgorithm}, BC=${modeBCActive.appliedAlgorithm}`
      );
    }
    if (modeCParamChangeDeltaRms < 0.005 || modeC2ParamChangeDeltaRms < 0.005 || modeBCParamChangeDeltaRms < 0.005) {
      throw new Error(
        `No measurable audio delta after selective parameter change: C=${modeCParamChangeDeltaRms}, C2=${modeC2ParamChangeDeltaRms}, BC=${modeBCParamChangeDeltaRms}`
      );
    }
    if (modeCActive.maxModeCF03Conf < 0.3 || modeCActive.maxModeCApprovedCount < 1) {
      throw new Error(
        `Mode C telemetry did not detect f0/3 lattice/candidates: f03Conf=${modeCActive.maxModeCF03Conf}, approved=${modeCActive.maxModeCApprovedCount}`
      );
    }

    if (
      active.buffersReturnedCount < 1 ||
      modeCActive.buffersReturnedCount < 1 ||
      modeC2Active.buffersReturnedCount < 1 ||
      modeBCActive.buffersReturnedCount < 1
    ) {
      throw new Error(
        `Transferable telemetry buffers were not returned/reused: B=${active.buffersReturnedCount}, C=${modeCActive.buffersReturnedCount}, C2=${modeC2Active.buffersReturnedCount}, BC=${modeBCActive.buffersReturnedCount}`
      );
    }

    if (active.spectralBuffersReceived < 1) {
      throw new Error(`'full' telemetry mode did not emit spectralBuffer`);
    }
    if (scalar.diagMessages < 1 || scalar.spectralBuffersReceived !== 0 || scalar.nullSpectralBuffers < 1) {
      throw new Error(
        `'scalar' telemetry mode invalid: diag=${scalar.diagMessages}, spectral=${scalar.spectralBuffersReceived}, nullSpectral=${scalar.nullSpectralBuffers}`
      );
    }
    if (off.diagMessages !== 0) {
      throw new Error(`'off' telemetry mode emitted ${off.diagMessages} messages (expected 0)`);
    }

    // Assertions — Stage 2 (Hardened Real AudioContext Streaming Check, Section 5.4)
    const rtEntries = Object.entries(result.realtimeStreaming);
    for (const [label, r] of rtEntries) {
      if (r.processorErrors > 0) {
        throw new Error(`[Stage2:${label}] AudioWorklet processor error fired (${r.processorErrors})`);
      }
      if (r.elapsedAudioTimeSec < 0.5) {
        throw new Error(`[Stage2:${label}] AudioContext time did not advance enough (${r.elapsedAudioTimeSec}s)`);
      }
      if (r.maxObservedOutputRms < 0.01 || r.nonSilentProbeCount < 3) {
        throw new Error(
          `[Stage2:${label}] Live output probe appears silent (maxRms=${r.maxObservedOutputRms}, nonSilentProbes=${r.nonSilentProbeCount})`
        );
      }
      if (r.telemetryMode === 'off') {
        if (r.diagCount !== 0) {
          throw new Error(`[Stage2:${label}] 'off' mode emitted ${r.diagCount} diagnostics (expected 0)`);
        }
      } else {
        if (r.diagCount < 10) {
          throw new Error(
            `[Stage2:${label}] Expected >= 10 diagnostics frames during ~0.85s streaming, got ${r.diagCount}`
          );
        }
        if (!r.frameIndexAdvanced || !r.frameIndexMonotonic) {
          throw new Error(
            `[Stage2:${label}] Diagnostics frameIndex invalid: first=${r.firstFrameIndex}, last=${r.lastFrameIndex}, monotonic=${r.frameIndexMonotonic}`
          );
        }
      }
    }

    console.log('Stage 1 (OfflineAudioContext — Mode B & C DSP/IPC) PASSED:', JSON.stringify(result.offline, null, 2));
    console.log(
      'Stage 2 (Hardened Real AudioContext — Active Audio & Telemetry Check; NOT a hardware dropout proof) PASSED:',
      JSON.stringify(result.realtimeStreaming, null, 2)
    );
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
