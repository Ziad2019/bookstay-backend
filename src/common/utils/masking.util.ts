// Path: src/common/utils/masking.util.ts

/**
 * Masks sensitive strings for safe API & UI display (SRS AUTH-07 / NFR-05).
 * Only the LAST 4 characters are kept. (The first digits of an Egyptian
 * National ID encode the birth century/date, so they must not be revealed.)
 * Examples:
 *  - maskNationalId("29805121234567") -> "XXXXXXXXXX4567"
 *  - maskFinancialIdentifier("12345678901234") -> "XXXXXXXXXX1234"
 */
export function maskNationalId(idNumber: string): string {
  return maskTail(idNumber.replace(/\s+/g, ''));
}

export function maskFinancialIdentifier(value: string): string {
  return maskTail(value.replace(/\s+/g, ''));
}

function maskTail(clean: string): string {
  if (clean.length <= 4) return 'XXXX';
  return 'X'.repeat(clean.length - 4) + clean.slice(-4);
}
