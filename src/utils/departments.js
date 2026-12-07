/** Canonical department codes. Legacy SURGERY maps to DENTAL. */
export function normalizeDepartmentCode(code) {
  const value = String(code || '').trim().toUpperCase();
  if (value === 'SURGERY') return 'DENTAL';
  return value;
}

export function isDentalDepartment(code) {
  const value = normalizeDepartmentCode(code);
  return value === 'DENTAL';
}

export function departmentLabel(code) {
  const value = normalizeDepartmentCode(code);
  if (value === 'SKIN') return 'Skin';
  if (value === 'DENTAL') return 'Dental';
  return value || '—';
}

export function otherDepartmentCode(code) {
  return normalizeDepartmentCode(code) === 'SKIN' ? 'DENTAL' : 'SKIN';
}
