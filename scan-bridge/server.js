import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PORT = Number(process.env.SCAN_BRIDGE_PORT || 17890);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]);

function json(res, status, body, origin) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin || 'http://127.0.0.1:5173',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 40 * 1024 * 1024) {
        reject(new Error('Request is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function runPowershell(script, args = [], timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, script), ...args], {
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('The device did not respond in time'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((stderr || stdout || `Device command failed (${code})`).trim()));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

async function listScanners() {
  const output = await runPowershell('wia.ps1', ['-Action', 'list'], 30000);
  const parsed = parseJson(output, { devices: [] });
  if (Array.isArray(parsed)) return parsed;
  return parsed.devices || [];
}

async function scanPages(body) {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'erc-scan-'));
  const args = [
    '-Action', 'scan',
    '-DeviceId', String(body.deviceId || ''),
    '-OutDir', outDir,
    '-Dpi', String(body.dpi || 300),
  ];
  if (body.color !== false) args.push('-Color');
  if (body.feeder) args.push('-Feeder');
  try {
    const output = await runPowershell('wia.ps1', args, 180000);
    const parsed = parseJson(output, { files: [] });
    const files = parsed.files || [];
    const pages = [];
    for (const file of files) {
      const buffer = await fs.readFile(file);
      pages.push({
        filename: path.basename(file),
        mimeType: 'image/jpeg',
        data: buffer.toString('base64'),
      });
    }
    if (!pages.length) throw new Error('The scanner did not return a page');
    return pages;
  } finally {
    await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function captureCamera() {
  const outFile = path.join(os.tmpdir(), `erc-camera-${Date.now()}.jpg`);
  try {
    await runPowershell('camera-capture.ps1', ['-OutFile', outFile], 30000);
    const buffer = await fs.readFile(outFile);
    if (!buffer.length) throw new Error('The camera did not return a photo');
    return { filename: 'camera.jpg', mimeType: 'image/jpeg', data: buffer.toString('base64') };
  } finally {
    await fs.unlink(outFile).catch(() => {});
  }
}

async function listPrinters() {
  const output = await runPowershell('printers.ps1', [], 20000);
  const parsed = parseJson(output, { printers: [] });
  return parsed.printers || [];
}

async function printFile(body) {
  const printer = String(body.printer || '').trim();
  if (!printer) throw new Error('Choose a printer');
  const printers = await listPrinters();
  const match = printers.find((item) => item.name === printer);
  if (!match) throw new Error('Printer unavailable');
  if (match.available === false) throw new Error(`Printer unavailable: ${printer}`);
  const mime = String(body.mimeType || 'application/pdf');
  const ext = mime.includes('png') ? '.png' : mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : '.pdf';
  const filePath = path.join(os.tmpdir(), `erc-print-${Date.now()}${ext}`);
  await fs.writeFile(filePath, Buffer.from(String(body.data || ''), 'base64'));
  try {
    const args = [
      '-PrinterName', printer,
      '-FilePath', filePath,
      '-Orientation', body.orientation === 'landscape' ? 'landscape' : 'portrait',
      '-Copies', String(body.copies || 1),
    ];
    if (body.grayscale) args.push('-Grayscale');
    if (body.pages) args.push('-Pages', String(body.pages));
    const output = await runPowershell('print.ps1', args, 60000);
    return parseJson(output, { printed: true, printer });
  } finally {
    await fs.unlink(filePath).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  const allowOrigin = !origin || ALLOWED_ORIGINS.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
  if (!allowOrigin) {
    json(res, 403, { success: false, message: 'Origin is not allowed' }, 'http://127.0.0.1:5173');
    return;
  }
  if (req.method === 'OPTIONS') {
    json(res, 204, {}, origin);
    return;
  }
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      json(res, 200, { success: true, data: { service: 'erc-scan-bridge', host: HOST, port: PORT } }, origin);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/scanners') {
      json(res, 200, { success: true, data: await listScanners() }, origin);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/scan') {
      const body = await readBody(req);
      json(res, 200, { success: true, data: await scanPages(body) }, origin);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/camera') {
      json(res, 200, { success: true, data: await captureCamera() }, origin);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/printers') {
      json(res, 200, { success: true, data: await listPrinters() }, origin);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/print') {
      const body = await readBody(req);
      json(res, 200, { success: true, data: await printFile(body) }, origin);
      return;
    }
    json(res, 404, { success: false, message: 'Not found' }, origin);
  } catch (error) {
    const raw = String(error.message || 'Device request failed');
    const message = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('At ') && !line.startsWith('+') && !line.startsWith('CategoryInfo') && !line.startsWith('FullyQualifiedErrorId')) || 'Device request failed';
    json(res, 500, { success: false, message }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`ERC scan bridge listening on http://${HOST}:${PORT}`);
});
