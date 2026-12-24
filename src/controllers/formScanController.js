import { asyncHandler } from '../utils/asyncHandler.js';
import * as scans from '../services/formScanService.js';

export const create = asyncHandler(async (req, res) => {
  res.status(201).json({
    success: true,
    data: await scans.createScan(req.file, req.body.departmentCode, req.user, req),
  });
});

export const list = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await scans.listScans(req.query, req.user) });
});

export const detail = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await scans.getScan(req.params.id, req.user) });
});

export const viewFile = asyncHandler(async (req, res) => {
  const file = await scans.readScanFile(req.params.id, req.user);
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${String(file.filename).replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(file.buffer);
});

export const fill = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await scans.markFilled(req.params.id, req.body.submissionId, req.user, req) });
});
