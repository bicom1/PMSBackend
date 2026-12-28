import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import { clearLandingCache } from './landingCache.js';

const instance = crypto.randomBytes(6).toString('hex');
const events = new EventEmitter();
events.setMaxListeners(0);

let dataRevision = 0;
let remarksRevision = 0;
let timer = null;
let pendingData = false;
let pendingRemarks = false;
let pendingExternal = false;
let watchTimer = null;
let watchers = 0;
let lastSnapshot = null;
let checking = false;
let baselineVersion = 0;
let baselinePending = false;

export function liveState() {
  return {
    version: `${instance}:${dataRevision}:${remarksRevision}`,
    data: `${instance}:${dataRevision}`,
    remarks: `${instance}:${remarksRevision}`,
  };
}

function flush() {
  timer = null;
  clearLandingCache();
  const changedData = pendingData;
  const external = pendingExternal;
  if (pendingData) dataRevision += 1;
  if (pendingRemarks) remarksRevision += 1;
  pendingData = false;
  pendingRemarks = false;
  pendingExternal = false;
  events.emit('change');
  if (changedData && !external && watchTimer) syncBaseline();
}

// Record the database state already announced by this process, avoiding a second refresh.
async function syncBaseline() {
  const version = ++baselineVersion;
  baselinePending = true;
  try {
    const next = await snapshot();
    if (version === baselineVersion && next !== null && watchTimer) lastSnapshot = next;
  } catch {
    // The periodic check will detect any remaining change.
  } finally {
    if (version === baselineVersion) baselinePending = false;
  }
}

export function publishChange(type = 'data') {
  clearLandingCache();
  if (type === 'remarks') pendingRemarks = true;
  else pendingData = true;
  if (!timer) timer = setTimeout(flush, 50);
}

async function snapshot() {
  if (mongoose.connection.readyState !== 1) return null;
  const db = mongoose.connection.db;
  const collections = ['submissions', 'patients'];
  const parts = await Promise.all(collections.map(async (name) => {
    const collection = db.collection(name);
    const [count, latest] = await Promise.all([
      collection.countDocuments({ isDeleted: false }),
      collection.find({}, { projection: { _id: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(1).toArray(),
    ]);
    return `${count}:${latest[0]?._id || ''}:${latest[0]?.updatedAt ? new Date(latest[0].updatedAt).getTime() : ''}`;
  }));
  return parts.join('|');
}

// Detect writes made by another server process sharing the same database.
async function checkDatabase() {
  if (checking) return;
  if (baselinePending || pendingData) return;
  checking = true;
  const version = baselineVersion;
  try {
    const next = await snapshot();
    if (next === null) return;
    if (version !== baselineVersion || baselinePending || pendingData) return;
    if (lastSnapshot !== null && lastSnapshot !== next) {
      pendingExternal = true;
      publishChange('data');
    }
    lastSnapshot = next;
  } catch {
    // Direct change events continue to work if this check fails.
  } finally {
    checking = false;
  }
}

function startWatching() {
  watchers += 1;
  if (watchTimer || process.env.NODE_ENV === 'test') return;
  checkDatabase();
  watchTimer = setInterval(checkDatabase, 4000);
  watchTimer.unref?.();
}

let stopTimer = null;
function stopWatching() {
  watchers = Math.max(0, watchers - 1);
  if (watchers || !watchTimer) return;
  clearTimeout(stopTimer);
  stopTimer = setTimeout(() => {
    if (watchers || !watchTimer) return;
    clearInterval(watchTimer);
    watchTimer = null;
    lastSnapshot = null;
  }, 10_000);
  stopTimer.unref?.();
}

export function trackLiveChanges(req, res, next) {
  const path = req.path;
  const method = req.method;
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && path.startsWith('/api/') && !path.startsWith('/api/auth/')) {
    res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 400) return;
      if (['/api/public/intake/open', '/api/public/intake/identify', '/api/patients/identify', '/api/doctor/voice/realtime-session', '/api/voice/realtime-session'].includes(path)) return;
      if (/\/voice-recordings(?:\/|$)|\/remarks(?:\/|$)|\/prescriptions(?:\/|$)/.test(path)) {
        if (path.endsWith('/audio') || (method === 'PATCH' && ['recording', 'paused'].includes(req.body?.status))) return;
        publishChange('remarks');
      } else {
        publishChange('data');
      }
    });
  }
  next();
}

export function waitForChanges(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const requested = typeof req.query.version === 'string' ? req.query.version : '';
  const current = liveState();
  if (!requested || requested !== current.version) {
    res.json({ success: true, data: current });
    return;
  }

  let finished = false;
  startWatching();
  const finish = (send = true) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    events.off('change', onChange);
    res.off('close', onClose);
    stopWatching();
    if (send && !res.writableEnded) res.json({ success: true, data: liveState() });
  };
  const onChange = () => finish(true);
  const onClose = () => finish(false);
  const timeout = setTimeout(() => finish(true), 20_000);
  events.on('change', onChange);
  res.on('close', onClose);
}
