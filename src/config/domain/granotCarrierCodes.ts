export function normalizeGranotCarrierCode(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}
