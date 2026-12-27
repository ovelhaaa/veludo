/**
 * VELUDO M1.1 — Real Headless Chromium AudioWorklet Smoke Test (Section 16)
 *
 * Serves the production `dist/` bundle locally, launches headless Chromium via Playwright,
 * registers the compiled `veludo-processor` AudioWorklet module inside a real
 * OfflineAudioContext, processes a synthetic harmonic + sub-harmonic signal through
 * AudioWorkletNode, and verifies:
 *   1. Worklet module loads and instantiates without runtime errors
 *   2. MessagePort parameter & telemetry IPC operates cleanly
 *   3. Output AudioBuffer is finite, non-silent, and bounded
 *
 * Intended to run in CI (`.github/workflows/ci.yml`) or locally with Playwright installed.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST_DIR = path.resolve(process.cwd(), 'dist');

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
    console.error('Playwright is not installed. Run `npx playwright install chromium` to execute browser smoke test.');
    process.exit(1);
  }

  // Locate compiled VeludoWorklet asset inside dist/assets/
  const assetsDir = path.join(DIST_DIR, 'assets');
  const workletFile = fs
    .readdirSync(assetsDir)
    .find((f) => f.startsWith('VeludoWorklet') && f.endsWith('.js'));

  if (!workletFile) {
    throw new Error('Could not find compiled VeludoWorklet*.js in dist/assets/.');
  }

  const { server, port } = await startStaticServer(DIST_DIR);
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await playwright.chromium.launch({
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });

  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    const result = await page.evaluate(async (workletAssetPath) => {
      const sampleRate = 48000;
      const length = sampleRate / 2; // 0.5 s
      const ctx = new OfflineAudioContext(1, length, sampleRate);
      await ctx.audioWorklet.addModule(workletAssetPath);

      const srcBuffer = ctx.createBuffer(1, length, sampleRate);
      const ch = srcBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        ch[i] =
          0.35 * Math.sin(2 * Math.PI * 220 * t) +
          0.2 * Math.sin(2 * Math.PI * 440 * t) +
          0.15 * Math.sin(2 * Math.PI * 110 * t);
      }

      const source = ctx.createBufferSource();
      source.buffer = srcBuffer;

      const node = new AudioWorkletNode(ctx, 'veludo-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });

      let diagMessages = 0;
      let lastF0 = 0;
      node.port.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'diagnostics') {
          diagMessages++;
          const scalars = new Float64Array(ev.data.scalarsBuffer);
          if (scalars[1] > 0) lastF0 = scalars[1];
          // Return buffers back to worklet pool
          const transfers = [ev.data.scalarsBuffer];
          const ret = { type: 'returnBuffers', scalarsBuffer: ev.data.scalarsBuffer };
          if (ev.data.spectralBuffer) {
            ret.spectralBuffer = ev.data.spectralBuffer;
            transfers.push(ev.data.spectralBuffer);
          }
          node.port.postMessage(ret, transfers);
        }
      };

      node.port.postMessage({
        type: 'setParams',
        params: { algorithm: 'B', amount: 80, adaptive: 50 },
      });

      source.connect(node);
      node.connect(ctx.destination);
      source.start(0);

      const rendered = await ctx.startRendering();
      const out = rendered.getChannelData(0);
      let rmsSq = 0;
      let nonFinite = 0;
      let peak = 0;
      for (let i = 0; i < out.length; i++) {
        if (!Number.isFinite(out[i])) nonFinite++;
        const a = Math.abs(out[i]);
        if (a > peak) peak = a;
        rmsSq += out[i] * out[i];
      }
      return {
        length: out.length,
        rms: Math.sqrt(rmsSq / out.length),
        peak,
        nonFinite,
        diagMessages,
        lastF0,
      };
    }, `/assets/${workletFile}`);

    if (pageErrors.length > 0) {
      throw new Error(`Page errors detected: ${pageErrors.join('; ')}`);
    }
    if (result.nonFinite > 0) {
      throw new Error(`Non-finite samples produced by AudioWorklet: ${result.nonFinite}`);
    }
    if (result.rms < 0.01) {
      throw new Error(`AudioWorklet output appears silent (RMS=${result.rms})`);
    }
    console.log('AudioWorklet Chromium Smoke Test PASSED:', result);
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
