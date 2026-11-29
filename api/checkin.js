import { formatUniqueRegId } from './_lib/events.js';
import {
  applyCors,
  checkRateLimit,
  clampString,
  getSupabaseAdmin,
  timingSafeMatch,
  verifyPassToken,
} from './_lib/security.js';

function formatCheckinRecord(record) {
  const eventName = record.event_name || 'Official Event';
  const uniqueId = formatUniqueRegId(record.unique_id || record.id, eventName);
  const isPaid = String(record.payment_status || '').toLowerCase() === 'paid';

  return {
    id: record.id,
    uniqueId,
    eventName,
    participantName: record.participant_name || record.name || '',
    email: record.email || '',
    phone: record.phone || '',
    college: record.college || '',
    teamName: record.team_name || '',
    teamMembers: Array.isArray(record.team_members) ? record.team_members : [],
    theme: record.theme || '',
    accommodation: record.accommodation || 'N/A',
    amount: Number(record.amount || 0),
    orderId: record.razorpay_order_id || '',
    paymentId: record.razorpay_payment_id || '',
    paymentStatus: isPaid ? 'paid' : 'pending',
    checkedInAt: record.checked_in_at || null,
    createdAt: record.created_at || null,
  };
}

export default async function handler(req, res) {
  applyCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const limit = checkRateLimit(req, 'checkin', 60, 60_000);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Too many scan requests. Please wait a moment.' });
  }

  try {
    const {
      order_id = '',
      payment_id = '',
      unique_id = '',
      token = '',
      query = '',
      pin = '',
      action = 'verify',
    } = req.body || {};

    // Enforce Organizer Passkey on all check-in actions
    const configuredPin = process.env.ORGANIZER_CHECKIN_PIN || 'mangoice';
    if (!timingSafeMatch(String(pin || '').trim(), configuredPin.trim())) {
      return res.status(401).json({
        valid: false,
        requiresPin: true,
        error: 'Invalid or missing Organizer Passkey.',
      });
    }

    if (action === 'unlock') {
      return res.status(200).json({ unlocked: true });
    }

    const cleanOrderId = clampString(order_id, 100);
    const cleanPaymentId = clampString(payment_id, 100);
    const cleanUniqueId = clampString(unique_id, 60).toUpperCase();
    const cleanToken = clampString(token, 128);
    const cleanQuery = clampString(query, 120);

    // Optional: fetch all checked-in registrations from Supabase if checked_in_at column exists
    if (action === 'list') {
      const supabaseList = getSupabaseAdmin();
      if (!supabaseList) {
        return res.status(200).json({ records: [] });
      }
      const { data: checkedRows, error: listErr } = await supabaseList
        .from('registrations')
        .select('*')
        .not('checked_in_at', 'is', null)
        .order('checked_in_at', { ascending: false })
        .limit(100);

      if (listErr) {
        // Gracefully return empty if checked_in_at column has not been added yet
        return res.status(200).json({ records: [] });
      }
      return res.status(200).json({
        records: (checkedRows || []).map(formatCheckinRecord),
      });
    }

    if (action === 'clear_all') {
      const supabaseClear = getSupabaseAdmin();
      if (supabaseClear) {
        const { error: clearErr } = await supabaseClear
          .from('registrations')
          .update({ checked_in_at: null })
          .not('checked_in_at', 'is', null);
        if (clearErr) {
          console.warn('Clear checked_in_at warning:', clearErr.message);
        }
      }
      return res.status(200).json({ cleared: true });
    }

    if (!cleanOrderId && !cleanUniqueId && !cleanQuery) {
      return res.status(400).json({ valid: false, error: 'Missing QR pass data or search query.' });
    }

    const tokenVerified = Boolean(
      cleanOrderId && cleanPaymentId && cleanToken && verifyPassToken(cleanOrderId, cleanPaymentId, cleanToken)
    );

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      // Graceful fallback when running locally without Supabase secrets
      if (tokenVerified) {
        return res.status(200).json({
          valid: true,
          source: 'hmac_only',
          record: {
            uniqueId: cleanUniqueId || 'VERIFIED-TOKEN',
            orderId: cleanOrderId,
            paymentId: cleanPaymentId,
            paymentStatus: 'paid',
          },
        });
      }
      return res.status(503).json({
        valid: false,
        error: 'Database credentials are not configured in this local environment.',
      });
    }

    let record = null;

    if (cleanOrderId) {
      const { data, error } = await supabase
        .from('registrations')
        .select('*')
        .eq('razorpay_order_id', cleanOrderId)
        .limit(1)
        .maybeSingle();
      if (error) console.error('Check-in order lookup error:', error.message);
      record = data || null;
    }

    if (!record && cleanUniqueId) {
      const { data, error } = await supabase
        .from('registrations')
        .select('*')
        .eq('unique_id', cleanUniqueId)
        .limit(1)
        .maybeSingle();
      if (error) console.error('Check-in uniqueId lookup error:', error.message);
      record = data || null;
    }

    if (!record && cleanQuery) {
      const lower = cleanQuery.toLowerCase();
      const digits = lower.replace(/\D/g, '');
      let builder = supabase.from('registrations').select('*');

      if (lower.includes('@')) {
        builder = builder.ilike('email', `%${lower}%`);
      } else if (digits.length >= 6) {
        builder = builder.ilike('phone', `%${digits}%`);
      } else if (lower.startsWith('spec-')) {
        builder = builder.ilike('unique_id', `%${cleanQuery.toUpperCase()}%`);
      } else {
        builder = builder.or(`team_name.ilike.%${cleanQuery}%,participant_name.ilike.%${cleanQuery}%`);
      }

      const { data, error } = await builder.order('created_at', { ascending: false }).limit(5);
      if (error) console.error('Check-in search error:', error.message);
      if (Array.isArray(data) && data.length > 0) {
        // Prefer latest paid record if multiple exist
        record = data.find((r) => String(r.payment_status || '').toLowerCase() === 'paid') || data[0];
      }
    }

    if (!record) {
      return res.status(404).json({
        valid: false,
        error: 'No matching registration found for this QR code or query.',
      });
    }

    const formatted = formatCheckinRecord(record);
    const isPaid = formatted.paymentStatus === 'paid';

    // Optional check-in timestamp persistence (does not break if checked_in_at column isn't added yet)
    let persistedInDb = false;
    if (action === 'mark_checkin' && isPaid && record.id) {
      const nowIso = new Date().toISOString();
      const { data: updated, error: updErr } = await supabase
        .from('registrations')
        .update({ checked_in_at: nowIso, updated_at: nowIso })
        .eq('id', record.id)
        .select('checked_in_at')
        .maybeSingle();

      if (!updErr && updated) {
        formatted.checkedInAt = updated.checked_in_at || nowIso;
        persistedInDb = true;
      } else {
        formatted.checkedInAt = formatted.checkedInAt || nowIso;
      }
    }

    return res.status(200).json({
      valid: isPaid,
      tokenVerified,
      persistedInDb,
      record: formatted,
    });
  } catch (err) {
    console.error('Unexpected check-in error:', err);
    return res.status(500).json({ valid: false, error: 'Failed to verify pass. Please try again.' });
  }
}
