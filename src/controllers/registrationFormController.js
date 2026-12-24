import { asyncHandler } from '../utils/asyncHandler.js';
import * as forms from '../services/registrationFormService.js';

export const lookup = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.lookupPatients(req.query, req.user) });
});

export const stats = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.formScanStats(req.user) });
});

export const list = asyncHandler(async (req, res) => {
  const data = await forms.listForms(req.query, req.user);
  res.json({ success: true, ...data });
});

export const create = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await forms.createForm(req.body, req.user, req) });
});

export const detail = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.getForm(req.params.id, req.user) });
});

export const addPages = asyncHandler(async (req, res) => {
  res.status(201).json({
    success: true,
    data: await forms.addPages(req.params.id, req.files, req.user, req, {
      source: req.body?.source,
      width: req.body?.width,
      height: req.body?.height,
      replace: req.body?.replace === 'true' || req.body?.replace === true,
    }),
  });
});

export const savePdf = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.savePdf(req.params.id, req.file, req.user, req) });
});

export const removePage = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.removePage(req.params.id, req.params.pageId, req.user, req) });
});

export const reorder = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.reorderPages(req.params.id, req.body.order, req.user) });
});

export const submit = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.submitForm(req.params.id, req.user, req) });
});

export const review = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.reviewForm(req.params.id, req.body, req.user, req) });
});

function sendFile(res, file, inline) {
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${file.filename.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(file.buffer);
}

export const viewPdf = asyncHandler(async (req, res) => {
  sendFile(res, await forms.readFormFile(req.params.id, req.user, { pdf: true }), true);
});

export const downloadPdf = asyncHandler(async (req, res) => {
  sendFile(res, await forms.readFormFile(req.params.id, req.user, { pdf: true }), false);
});

export const viewPage = asyncHandler(async (req, res) => {
  sendFile(res, await forms.readFormFile(req.params.id, req.user, { pageId: req.params.pageId }), true);
});

export const printed = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await forms.recordPrint(req.params.id, req.user, req, req.body) });
});
