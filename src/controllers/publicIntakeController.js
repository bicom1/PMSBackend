import { asyncHandler } from '../utils/asyncHandler.js';
import * as publicIntake from '../services/publicIntakeService.js';

export const bundle = asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  res.json({ success: true, data: await publicIntake.getPublicIntakeBundle(req.params.departmentCode) });
});

export const identify = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await publicIntake.identifyPublicPatient(req.body) });
});

export const submit = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await publicIntake.submitPublicIntake(req.body, req) });
});

export const scanBases = asyncHandler(async (req, res) => {
  const port = Number(req.query.port) || 5173;
  res.json({
    success: true,
    data: { lanOrigins: publicIntake.listLanScanOrigins(port) },
  });
});

export const openForm = asyncHandler(async (req, res) => {
  res.status(201).json({
    success: true,
    data: await publicIntake.openPublicForm(req.body.departmentCode, req.body.openId),
  });
});

export const fillForm = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await publicIntake.fillPublicForm(req.params.id, req.body.submissionId),
  });
});

export const listOpens = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await publicIntake.listQrFormOpens(req.query, req.user) });
});
