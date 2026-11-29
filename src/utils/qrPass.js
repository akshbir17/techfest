/**
 * Builds the scannable verification URL encoded inside each Spectrum 1.0 Pass QR code.
 */
export function buildPassQrUrl({ orderId, paymentId, uniqueId, token, origin }) {
  const baseOrigin =
    origin || (typeof window !== 'undefined' ? window.location.origin : 'https://spectrum10.vercel.app');
  const params = new URLSearchParams();
  if (orderId) params.set('order_id', orderId);
  if (paymentId) params.set('payment_id', paymentId);
  if (uniqueId) params.set('unique_id', uniqueId);
  if (token) params.set('token', token);
  return `${baseOrigin}/checkin?${params.toString()}`;
}

/**
 * Parses scanned QR text (supports full /checkin URLs, JSON payloads, or raw SPEC-* IDs / emails).
 */
export function parseQrPayload(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // 1. Try URL format (e.g. https://spectrum10.vercel.app/checkin?order_id=...&token=...)
  try {
    const normalized = text.startsWith('http') ? text : `https://spectrum10.vercel.app${text.startsWith('/') ? '' : '/'}${text}`;
    if (text.includes('order_id=') || text.includes('unique_id=') || text.includes('/checkin')) {
      const url = new URL(normalized);
      const order_id = url.searchParams.get('order_id') || '';
      const payment_id = url.searchParams.get('payment_id') || '';
      const unique_id = url.searchParams.get('unique_id') || '';
      const token = url.searchParams.get('token') || '';
      if (order_id || unique_id) {
        return { order_id, payment_id, unique_id, token, query: '' };
      }
    }
  } catch {
    // Fall through to JSON / raw text
  }

  // 2. Try JSON format
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      return {
        order_id: parsed.order_id || parsed.orderId || '',
        payment_id: parsed.payment_id || parsed.paymentId || '',
        unique_id: parsed.unique_id || parsed.uniqueId || '',
        token: parsed.token || '',
        query: parsed.query || '',
      };
    } catch {
      // Fall through
    }
  }

  // 3. Raw Registration ID / Phone / Email / Team Name
  return {
    order_id: text.startsWith('order_') ? text : '',
    payment_id: '',
    unique_id: text.toUpperCase().startsWith('SPEC-') ? text.toUpperCase() : '',
    token: '',
    query: text,
  };
}
