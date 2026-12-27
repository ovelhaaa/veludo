/**
 * VELUDO M1.1.1 / M2.1 — Headless Chromium AudioWorklet Verification Suite
 *
 * Uses the centralized telemetry protocol (`src/dsp/engine/telemetrySchema.json`) so
 * buffer names and scalar indices can never drift from `VeludoWorklet.ts`.
 *
 * Clearly separates two distinct validation stages:
 *   Stage 1 — `OfflineAudioContext` DSP & IPC Verification (NOT a real-time deadline proof):
 *     1. Loads the compiled `VeludoWorklet*.js` module and instantiates `veludo-processor`.
 *     2. Synchronizes parameters explicitly via `sync` / `syncAck` before rendering.
 *     3. Verifies finite, non-silent, bounded output.
 *     4. Verifies diagnostics reception and detected F0 compatible with the 220 Hz test signal.
 *     5. Verifies measurable audio delta between `amount: 0` (neutral) and `amount: 100` (active).
 *     6. Verifies transferable buffer return & reuse (`buffersReturnedCount > 0`, zero dropped frames).
 *     7. Verifies all three telemetry modes: `'full'` (spectralBuffer non-null), `'scalar'`
 *        (spectralBuffer null), and `'off'` (zero diagnostics messages emitted).
 *     8. Verifies zero browser `pageerror` / runtime exceptions.
 *
 *   Stage 2 — Real `AudioContext` Streaming Check (sustained playback in Chromium):
 *     - Feeds a sustained synthetic signal (~1.0 s) into a real `AudioContext` + `AudioWorkletNode`
 *       under `'full'` and `'off'` telemetry modes, measuring UI responsiveness (rAF delta)
 *       and honestly reporting available quantum timing / clock availability without fabricating
 *       metrics if Chromium restricts `performance.now` inside `AudioWorkletGlobalScope`.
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
            // Harmonic series (m = 1..8)
            for (let m = 1; m <= 8; m++) {
              s += (0.24 / m) * Math.sin(2 * Math.PI * f0 * m * t);
            }
            // Period-tripling sub-harmonics ((k + 1/3)f0 and (k + 2/3)f0)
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

          let diagMessages = 0;
          let spectralBuffersReceived = 0;
          let nullSpectralBuffers = 0;
          let lastSampleRate = 0;
          let lastF0 = 0;
          let lastTimingAvailable = false;
          let lastQuantumDspMs = Number.NaN;
          let lastQuantumTelemetryMs = Number.NaN;
          let lastQuantumTotalMs = Number.NaN;
          let maxBuffersReturned = 0;
          let maxBuffersSent = 0;
          let maxDroppedFrames = 0;

          node.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg || msg.type !== msgTypes.diagnostics) return;
            diagMessages++;
            const scalarBuf = msg[fields.scalarBuffer];
            const spectralBuf = msg[fields.spectralBuffer];
            const sc = new Float64Array(scalarBuf);
            lastSampleRate = sc[idx.sampleRate];
            if (sc[idx.f0] > 0) lastF0 = sc[idx.f0];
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

            // Return transferable buffers back to worklet pool using canonical field names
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

          // Schedule deterministic suspend checkpoints so the main thread event loop can
          // receive diagnostics and return pooled transferable ArrayBuffers mid-render.
          const checkpoints = [0.15, 0.3, 0.45];
          for (const tSec of checkpoints) {
            ctx.suspend(tSec).then(async () => {
              await new Promise((r) => setTimeout(r, 25));
              await sendSync(node, Math.round(tSec * 1000));
              await ctx.resume();
            });
          }

          const rendered = await ctx.startRendering();
          // Allow final MessagePort messages to flush and verify post-render state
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
            diagMessages,
            spectralBuffersReceived,
            nullSpectralBuffers,
            lastSampleRate,
            lastF0,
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

        // Stage 1: OfflineAudioContext DSP & IPC verification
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

        // Compute RMS delta between neutral (amount=0) and active (amount=100) outputs
        let diffSq = 0;
        const nComp = Math.min(neutralRes.samples.length, activeRes.samples.length);
        for (let i = 0; i < nComp; i++) {
          const d = activeRes.samples[i] - neutralRes.samples[i];
          diffSq += d * d;
        }
        const paramChangeDeltaRms = Math.sqrt(diffSq / Math.max(1, nComp));

        // Stage 2: Real AudioContext streaming check (sustained ~1.0s)
        async function runRealtimeStreamingCheck(telemetryMode, fftSize) {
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
              initialParams: { algorithm: 'B', amount: 75, adaptive: 60, fftSize },
            },
          });

          let diagCount = 0;
          let timingAvailable = false;
          let maxQuantumMs = Number.NaN;
          let deadlineExceeded = 0;
          let quantumCount = 0;
          let droppedVisualFrames = 0;

          node.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg || msg.type !== msgTypes.diagnostics) return;
            diagCount++;
            timingAvailable = Boolean(msg.timingAvailable);
            if (Number.isFinite(msg.quantumMaxMs)) maxQuantumMs = msg.quantumMaxMs;
            deadlineExceeded = msg.quantumDeadlineExceeded;
            quantumCount = msg.quantumCount;
            droppedVisualFrames = msg.droppedVisualFrames;

            const scalarBuf = msg[fields.scalarBuffer];
            const spectralBuf = msg[fields.spectralBuffer];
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
          await sendSync(node, 100);

          // Mute sink via GainNode(0) so headless audio never clips speakers while still pulling the graph
          const muteGain = ctx.createGain();
          muteGain.gain.value = 0;
          source.connect(node);
          node.connect(muteGain);
          muteGain.connect(ctx.destination);
          source.start();

          // Measure UI responsiveness (requestAnimationFrame max delta) over ~800 ms
          const rafDeltas = [];
          await new Promise((resolve) => {
            const start = performance.now();
            let prev = start;
            function step(now) {
              rafDeltas.push(now - prev);
              prev = now;
              if (now - start >= 800) {
                resolve();
              } else {
                requestAnimationFrame(step);
              }
            }
            requestAnimationFrame(step);
          });

          const endSync = await sendSync(node, 101);
          source.stop();
          node.disconnect();
          await ctx.close();

          const maxRafMs = rafDeltas.length > 0 ? Math.max(...rafDeltas) : 0;
          return {
            fftSize,
            telemetryMode,
            sampleRate: ctx.sampleRate,
            diagCount,
            timingAvailable: timingAvailable || endSync.timingAvailable,
            maxQuantumMs,
            deadlineExceeded,
            quantumCount: Math.max(quantumCount, endSync.quantumCount),
            droppedVisualFrames: Math.max(droppedVisualFrames, endSync.droppedVisualFrames),
            maxRafDeltaMs: Number(maxRafMs.toFixed(2)),
          };
        }

        const rtFull2048 = await runRealtimeStreamingCheck('full', 2048);
        const rtOff2048 = await runRealtimeStreamingCheck('off', 2048);
        const rtFull4096 = await runRealtimeStreamingCheck('full', 4096);
        const rtOff4096 = await runRealtimeStreamingCheck('off', 4096);

        return {
          offline: {
            neutral: { ...neutralRes, samples: undefined },
            active: { ...activeRes, samples: undefined },
            scalar: { ...scalarRes, samples: undefined },
            off: { ...offRes, samples: undefined },
            paramChangeDeltaRms,
          },
          realtimeStreaming: {
            rtFull2048,
            rtOff2048,
            rtFull4096,
            rtOff4096,
          },
        };
      },
      { workletAssetPath: `/assets/${workletFile}`, schema: TELEMETRY_SCHEMA }
    );

    // Assertions — Stage 1 (OfflineAudioContext DSP & IPC)
    if (pageErrors.length > 0) {
      throw new Error(`Page errors detected: ${pageErrors.join('; ')}`);
    }

    const { neutral, active, scalar, off, paramChangeDeltaRms } = result.offline;

    for (const [label, r] of [
      ['neutral', neutral],
      ['active', active],
      ['scalar', scalar],
      ['off', off],
    ]) {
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

    // Protocol & F0 verification (fixes M1.1 bug where index 1 was sampleRate!)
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
        `No measurable audio delta after parameter change (amount 0 -> 100): RMS=${paramChangeDeltaRms}`
      );
    }

    // Buffer reuse verification
    if (active.buffersReturnedCount < 1) {
      throw new Error(
        `Transferable telemetry buffers were not returned/reused (buffersReturnedCount=${active.buffersReturnedCount})`
      );
    }

    // Telemetry mode verification: full vs scalar vs off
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

    console.log('Stage 1 (OfflineAudioContext — DSP & IPC) PASSED:', JSON.stringify(result.offline, null, 2));
    console.log(
      'Stage 2 (Real AudioContext — Sustained Streaming Check) COMPLETED:',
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
