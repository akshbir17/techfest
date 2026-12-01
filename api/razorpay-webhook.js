import crypto from 'crypto';
import { syncRecordToSheets } from './_lib/events.js';
import { getSupabaseAdmin, timingSafeMatch, updateRegistrationSafe } from './_lib/security.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Server-to-server Razorpay Webhook receiver.
 * Ensures paid registrations are reconciled in Supabase and synced to Google Sheets
 * even if the user closes their browser immediately after UPI/card payment.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return res.status(503).json({ error: 'Razorpay webhook is not configured on server.' });
  }

  try {
    const rawBody = await readRawBody(req);
    const signature = String(req.headers['x-razorpay-signature'] || '');
    const expectedSig = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!signature || !timingSafeMatch(signature, expectedSig)) {
      return res.status(400).json({ error: 'Invalid webhook signature.' });
    }

    const event = JSON.parse(rawBody);
    const eventType = event?.event;
    if (eventType !== 'payment.captured' && eventType !== 'order.paid') {
      return res.status(200).json({ ignored: true, event: eventType });
    }

    const paymentEntity = event?.payload?.payment?.entity;
    const orderEntity = event?.payload?.order?.entity;
    const orderId = paymentEntity?.order_id || orderEntity?.id;
    const paymentId = paymentEntity?.id;

    if (!orderId) {
      return res.status(200).json({ ignored: true, reason: 'Missing orderId' });
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return res.status(500).json({ error: 'Database service unavailable.' });
    }

    const { data: existing } = await supabase
      .from('registrations')
      .select('*')
      .eq('razorpay_order_id', orderId)
      .maybeSingle();

    if (!existing) {
      return res.status(200).json({ ok: true, note: 'No staged registration found for order.' });
    }

    let record = existing;
    if (String(existing.payment_status || '').toLowerCase() !== 'paid') {
      const { data: updated } = await updateRegistrationSafe(supabase, orderId, {
        payment_status: 'paid',
        razorpay_payment_id: paymentId || existing.razorpay_payment_id,
        updated_at: new Date().toISOString(),
      });
      record = updated || { ...existing, payment_status: 'paid', razorpay_payment_id: paymentId };
    }

    const sheetsSynced = await syncRecordToSheets(supabase, record, orderId, paymentId || record.razorpay_payment_id);
    return res.status(200).json({ ok: true, orderId, sheetsSynced });
  } catch (err) {
    console.error('Razorpay webhook error:', err?.message || err);
    return res.status(500).json({ error: 'Webhook processing error.' });
  }
}
