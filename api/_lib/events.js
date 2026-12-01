// Shared authoritative event catalog and participant/ID formatting helpers for Vercel API routes

export const EVENT_CATALOG = {
  // Individual Events
  impossible_to_sell: { name: 'Impossible to Sell', fee: 100, type: 'individual' },
  killer_game: { name: 'Killer Game', fee: 50, type: 'individual' },
  photo_booth: { name: 'Photography', fee: 100, type: 'individual' },
  photography: { name: 'Photography', fee: 100, type: 'individual' },
  // Team Events
  hackathon: { name: '24-Hour Hackathon', fee: 500, type: 'team' },
  tech_quiz: { name: 'TechQuiz', fee: 300, type: 'team' },
  bgmi: { name: 'BGMI Tournament', fee: 400, type: 'team' },
  free_fire: { name: 'Free Fire Tournament', fee: 400, type: 'team' },
  treasure_hunt: { name: 'Treasure Hunt', fee: 600, type: 'team' },
};

export function getEventConfig(eventId) {
  if (!eventId) return null;
  return EVENT_CATALOG[String(eventId).trim().toLowerCase()] || null;
}

export function buildEventPrefix(label) {
  return String(label || 'SPEC').replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'SPEC';
}

export function formatUniqueRegId(rawId, eventLabel, fallbackHex = '') {
  if (rawId && String(rawId).startsWith('SPEC-')) {
    return String(rawId);
  }
  const eventPrefix = buildEventPrefix(eventLabel);
  const suffix = rawId
    ? String(rawId).replace(/-/g, '').slice(0, 6).toUpperCase()
    : (fallbackHex || Date.now().toString(36).slice(-6)).toUpperCase();
  return `SPEC-${eventPrefix}-${suffix}`;
}

export function formatTeamMembers(rawMembers) {
  let parsedMembers = rawMembers;
  if (typeof parsedMembers === 'string') {
    try {
      parsedMembers = JSON.parse(parsedMembers);
    } catch {
      return parsedMembers.trim() || 'N/A';
    }
  }
  if (!Array.isArray(parsedMembers) || parsedMembers.length === 0) {
    return 'N/A';
  }
  return parsedMembers
    .map((m, i) => {
      if (typeof m === 'string') return m;
      let phoneStr = '';
      if (m.phone) {
        const clean = String(m.phone).trim();
        phoneStr = clean.startsWith('+91') ? clean : `+91 ${clean.replace(/^0+/, '')}`;
      }
      return `${m.name || `Member ${i + 2}`}${phoneStr ? ` (${phoneStr})` : ''}`;
    })
    .join(', ');
}

export function isTeamEventName(eventName, teamName) {
  const lower = String(eventName || '').toLowerCase();
  return Boolean(
    teamName &&
      teamName !== 'N/A' &&
      !lower.includes('impossible') &&
      !lower.includes('killer') &&
      !lower.includes('photo')
  );
}

/**
 * Posts payload to Google Apps Script webhook with timeout + automatic retry,
 * and verifies logical success (Apps Script returns HTTP 200 even when JSON contains { result: 'error' }).
 */
export async function postToSheetsWebhook(webhookUrl, payload, maxAttempts = 2) {
  let lastResult = { ok: false, status: 0, error: 'Webhook call not attempted' };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: AbortSignal.timeout(9000),
      });

      const text = await response.text();
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }

      const ok = response.ok && Boolean(parsed && parsed.result === 'success');
      lastResult = {
        ok,
        status: response.status,
        error: parsed?.error || (!response.ok ? `HTTP ${response.status}` : null),
      };
      if (ok) return lastResult;
    } catch (err) {
      lastResult = { ok: false, status: 0, error: err?.message || 'Network/timeout error' };
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  return lastResult;
}

/**
 * Shared helper that builds the Google Sheets payload for a paid Supabase registration
 * and marks synced_to_sheets = true once confirmed.
 */
export async function syncRecordToSheets(supabase, record, orderId, paymentId) {
  const sheetsWebhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
  const sheetsSecret = process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || '';
  if (!sheetsWebhookUrl || !record || record.synced_to_sheets) {
    return Boolean(record?.synced_to_sheets);
  }

  try {
    const eventName = record.event_name || 'Official Event';
    const uniqueRegId = formatUniqueRegId(record.unique_id || record.id, eventName);
    const rawTeamName = record.team_name || 'N/A';
    const isTeamEvent = isTeamEventName(eventName, rawTeamName);
    const membersFormatted = formatTeamMembers(record.team_members);

    const payload = {
      secret: sheetsSecret,
      registration_id: uniqueRegId,
      order_id: orderId || record.razorpay_order_id || record.id || 'N/A',
      participant_name: record.participant_name || record.name || '',
      email: record.email || '',
      phone: record.phone || '',
      college: record.college || 'N/A',
      event_name: eventName,
      theme: record.theme || 'General',
      accommodation:
        record.accommodation || (String(eventName).toLowerCase().includes('hackathon') ? 'Yes' : 'N/A'),
      team_name: isTeamEvent ? String(rawTeamName).trim() : 'N/A',
      team_members: isTeamEvent ? membersFormatted : 'N/A',
      amount_paid: Number(record.amount || record.fee || 0),
      razorpay_payment_id: paymentId || record.razorpay_payment_id || 'N/A',
      payment_status: 'PAID',
    };

    const sheetResult = await postToSheetsWebhook(sheetsWebhookUrl, payload);
    if (sheetResult.ok) {
      if (supabase && record.id) {
        await supabase
          .from('registrations')
          .update({ synced_to_sheets: true, updated_at: new Date().toISOString() })
          .eq('id', record.id);
      }
      record.synced_to_sheets = true;
      return true;
    }
    console.warn('Google Sheets sync error:', sheetResult.status, sheetResult.error);
  } catch (err) {
    console.error('Google Sheets sync exception:', err?.message || err);
  }

  return false;
}

