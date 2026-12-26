/** Strips a pasted receipt link (e.g. https://mbreciept.cbe.com.et/<token>), query and fragment, and upper-cases. */
export function cleanTransactionId(input: string | undefined | null): string {
  let v = (input ?? '').trim();
  if (!v) return '';
  if (v.includes('/')) {
    const parts = v.split('/').map((p) => p.trim()).filter(Boolean);
    v = parts[parts.length - 1] ?? '';
  }
  const cut = v.search(/[?#]/);
  if (cut !== -1) v = v.slice(0, cut);
  return v.toUpperCase();
}

export const digitsOnly = (s: string | undefined | null) => (s ?? '').replace(/\D/g, '');
