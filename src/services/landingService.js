import { ROLES } from '../constants/index.js';
import { cachedLanding } from './landingCache.js';

export function getCachedDashboard(actor) {
  return cachedLanding(actor, 'dashboard', async () => {
    const dashboard = await import('./dashboardService.js');
    switch (actor.role) {
      case ROLES.ADMIN: return dashboard.adminDashboard(actor);
      case ROLES.CLINIC_MANAGER: return dashboard.managerDashboard(actor);
      case ROLES.DOCTOR: return dashboard.doctorDashboard(actor);
      case ROLES.RECEPTIONIST: return dashboard.receptionistDashboard(actor);
      default: throw new Error('This role does not have a dashboard');
    }
  });
}

export function getCachedInitialReport(actor) {
  return cachedLanding(actor, 'reports', async () => {
    const reports = await import('./reportService.js');
    return reports.listReport({ page: 1, limit: 10 }, actor);
  });
}

export async function getInitialLandingData(actor) {
  if (actor.role === ROLES.SALES_AGENT) {
    return { kind: 'reports', body: { success: true, ...(await getCachedInitialReport(actor)) } };
  }
  if ([ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR, ROLES.RECEPTIONIST].includes(actor.role)) {
    return { kind: 'dashboard', body: { success: true, data: await getCachedDashboard(actor) } };
  }
  return null;
}
