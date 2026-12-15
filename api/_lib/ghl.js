// GoHighLevel (LeadConnector API v2): create/update the contact the moment someone books,
// with where they came from (source, UTM tags) and a note with the booking details.
// The Make scenario "Phorest to GHL" adds the appointment itself, so this does NOT create one (no duplicates).

const ghlBase = () => (process.env.GHL_API_BASE || 'https://services.leadconnectorhq.com').replace(/\/+$/, '');

function ghlSettings() {
  return {
    token: process.env.GHL_API_KEY || '',
    locationId: process.env.GHL_LOCATION_ID || '',
    confirmTag: process.env.GHL_CONFIRM_TAG ?? 'send booking confirmation',
    extraTags: (process.env.GHL_TAGS || 'booked online').split(',').map(s => s.trim()).filter(Boolean),
  };
}

export function ghlEnabled() {
  const s = ghlSettings();
  return !!(s.token && s.locationId);
}

async function ghl(path, body, method = 'POST') {
  const s = ghlSettings();
  const res = await fetch(ghlBase() + path, {
    method,
    headers: {
      Authorization: `Bearer ${s.token}`,
      Version: '2021-07-28',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`GHL ${path} ${res.status}: ${String(text).slice(0, 500)}`);
  return data;
}

const slug = v => String(v || '').toLowerCase().replace(/[^a-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// Turn UTM values into a readable lead source, e.g. "Meta Ads", "Google Ads", "Instagram (organic)"
export function leadSource(utm = {}) {
  const src = slug(utm.utm_source), med = slug(utm.utm_medium);
  const paid = /cpc|paid|ads?$|ppc|cpm|social[-_ ]?paid/.test(med) || !!utm.fbclid || !!utm.gclid || !!utm.ad_id;
  if (/facebook|^fb$|meta|instagram|^ig$/.test(src) || utm.fbclid) {
    if (paid || /meta|fb|facebook/.test(src) && utm.utm_campaign) return 'Meta Ads';
    return /instagram|^ig$/.test(src) ? 'Instagram (organic)' : 'Facebook (organic)';
  }
  if (/google/.test(src) || utm.gclid) return paid ? 'Google Ads' : 'Google';
  if (/tiktok/.test(src)) return paid ? 'TikTok Ads' : 'TikTok';
  if (src) return src.replace(/\b\w/g, c => c.toUpperCase());
  if (utm.referrer) {
    const r = slug(utm.referrer);
    if (/google\./.test(r)) return 'Google';
    if (/facebook|instagram/.test(r)) return 'Facebook/Instagram';
    return `Website (${r})`;
  }
  return 'Booking page (direct)';
}

export function ghlTags({ utm = {}, service, created }) {
  const st = ghlSettings();
  const tags = [...st.extraTags, `source - ${slug(leadSource(utm))}`];
  if (st.confirmTag) tags.push(st.confirmTag);
  if (utm.utm_campaign) tags.push(`campaign - ${slug(utm.utm_campaign)}`);
  // The service tag and client/booking tags come from the Make sync, so they're not repeated here.
  return [...new Set(tags)];
}

export async function pushBookingToGhl({ input, summary, created, phorestClientId, phorestServiceName }) {
  const s = ghlSettings();
  const utm = input.utm || {};
  const source = leadSource(utm);
  // Upsert only the identity fields. Tags are ADDED separately (upsert would replace existing tags), and
  // the source is set only on brand-new contacts, so an existing lead keeps GHL's own ad attribution
  // (same rule as the Make sync).
  const upsert = await ghl('/contacts/upsert', {
    locationId: s.locationId,
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email.toLowerCase(),
    phone: input.phoneE164,
  });
  const contactId = upsert?.contact?.id;
  if (!contactId) return { ok: false };
  const isNew = upsert?.new === true;
  await ghl(`/contacts/${contactId}/tags`, { tags: ghlTags({ utm, service: phorestServiceName || summary.service, created }) })
    .catch(e => console.error('[booking] GHL tags failed', e.message));
  // Booking details in custom fields, so a GHL workflow can send the confirmation with the date and time.
  // Create these contact fields in GHL first (Settings > Custom Fields): Booking Date, Booking Time, Booking Service, Booking With.
  const at = new Date(summary.at);
  const fmt = o => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', ...o }).format(at);
  await ghl(`/contacts/${contactId}`, {
    customFields: [
      { key: 'booking_date', field_value: fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) },
      { key: 'booking_time', field_value: fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) },
      { key: 'booking_service', field_value: summary.service },
      { key: 'booking_with', field_value: summary.staffName || 'our team' },
    ],
  }, 'PUT').catch(e => console.error('[booking] GHL custom fields failed (create the Booking fields in GHL)', e.message));
  if (isNew) {
    await ghl(`/contacts/${contactId}`, { source }, 'PUT').catch(e => console.error('[booking] GHL source failed', e.message));
  }

  const when = new Date(summary.at);
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(when);
  const lines = [
    `Booked online: ${summary.service}${summary.price != null ? ` (£${summary.price})` : ''}`,
    `When: ${local}${summary.staffName ? ` with ${summary.staffName}` : ''}`,
    `Lead source: ${source}`,
    ...Object.entries(utm).map(([k, v]) => `${k}: ${v}`),
    `Marketing consent: ${input.marketingConsent ? 'yes' : 'no'}`,
    `${created ? 'New' : 'Existing'} Phorest client ${phorestClientId}, booking ${summary.bookingId || '-'}`,
  ];
  await ghl(`/contacts/${contactId}/notes`, { body: lines.join('\n') }).catch(e => console.error('[booking] GHL note failed', e.message));
  return { ok: true, contactId };
}
