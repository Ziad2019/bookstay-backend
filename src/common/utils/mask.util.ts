/** '29801011234567' -> '**********4567' */
export function maskTail(value: string, visible = 4): string {
  const v = value.replace(/\s+/g, '');
  if (v.length <= visible) return '*'.repeat(v.length);
  return '*'.repeat(v.length - visible) + v.slice(-visible);
}
