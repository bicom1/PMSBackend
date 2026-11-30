export function formatHeight(totalInches) {
  const inches = Number(totalInches);
  if (!Number.isFinite(inches) || inches <= 0) return '';
  const feet = Math.floor(inches / 12);
  const rem = Math.round(inches % 12);
  if (rem === 0) return `${feet} feet`;
  return `${feet} feet ${rem} inches`;
}
