// POST /api/book -> checks the time is still free, finds or creates the client in Phorest, books it.
import {
  getAvailability, getServices, getStaff, findOrCreateClient, createBooking,
  isValidUkMobile, normaliseUkPhone, settings, PhorestError,
} from './_lib/phorest.js';
import { readJson, send, fail, rateLimited } from './_lib/http.js';
import { ghlEnabled, pushBookingToGhl, leadSource } from './_lib/ghl.js';

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'fbclid', 'gclid', 'ad_id', 'adset_id', 'campaign_id', 'referrer'];

const clean = (v, max = 80) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (rateLimited(req, 'book', 8, 10 * 60e3)) return send(res, 429, { error: 'Too many attempts. Please call the clinic to book.' });

  const b = await readJson(req);
  // Honeypot field: real people never fill it in
  if (b.website) return send(res, 200, { ok: true, booking: { bookingId: 'ok' } });

  const input = {
    serviceId: clean(b.serviceId, 64),
    staffId: clean(b.staffId, 64),
    at: clean(b.at, 40),
    firstName: clean(b.firstName, 40),
    lastName: clean(b.lastName, 40),
    phone: clean(b.phone, 20),
    email: clean(b.email, 120),
    marketingConsent: b.marketingConsent === true,
    source: clean(b.source, 300),
    utm: Object.fromEntries(UTM_KEYS.filter(k => b.utm && b.utm[k]).map(k => [k, clean(b.utm[k], 150)])),
  };
  input.phoneE164 = '+' + normaliseUkPhone(input.phone);
  const errors = {};
  if (!input.firstName) errors.firstName = 'Please enter your first name';
  if (!input.lastName) errors.lastName = 'Please enter your last name';
  if (!isValidUkMobile(input.phone)) errors.phone = 'Please enter a UK mobile number';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.email)) errors.email = 'Please enter a valid email';
  const when = new Date(input.at);
  if (!input.serviceId || isNaN(when)) errors.slot = 'Please pick a time';
  if (Object.keys(errors).length) return send(res, 400, { error: 'Please check your details', fields: errors });

  try {
    const services = await getServices();
    const service = services.find(s => s.serviceId === input.serviceId);
    if (!service) return send(res, 400, { error: 'That service is not available online' });

    // 1. Make sure the time is still free (and use Phorest's own schedule for it)
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(when);
    const slots = await getAvailability({ serviceId: input.serviceId, staffId: input.staffId || undefined, date });
    const slot = slots.find(s => s.at === when.toISOString());
    if (!slot) return send(res, 409, { error: 'Sorry, that time has just been taken. Please pick another time.', code: 'slot_taken' });

    // 2. Find the client by email or mobile, or create them
    const { client, created } = await findOrCreateClient(input);

    // 3. Book it
    const note = clean(`Booked online (simple booking page)${input.source ? ' | ' + input.source : ''}`, 500);
    let booking;
    try {
      booking = await createBooking({ clientId: client.clientId, serviceSchedules: slot.serviceSchedules, note });
    } catch (err) {
      if (err instanceof PhorestError && (err.status === 400 || err.status === 409)) {
        console.error('[booking] create rejected', JSON.stringify(err.body || '').slice(0, 2000));
        return send(res, 409, { error: 'Sorry, that time has just been taken. Please pick another time.', code: 'slot_taken' });
      }
      throw err;
    }

    const staff = await getStaff({ all: true }).catch(() => []);
    const st = staff.find(x => x.staffId === slot.staffId);
    const summary = {
      bookingId: booking?.bookingId || null,
      service: service.internetName || service.name,
      price: service.price ?? null,
      duration: service.duration ?? null,
      at: slot.at,
      staffName: st ? (st.firstName || '').trim() : '',
    };

    // 4. Tell GoHighLevel straight away, with the lead source. A GHL problem never fails the booking.
    if (ghlEnabled()) {
      try { await pushBookingToGhl({ input, summary, created, phorestClientId: client.clientId, phorestServiceName: service.name }); }
      catch (e) { console.error('[booking] GHL push failed', e.message); }
    }
    const hook = settings().ghlWebhookUrl;
    if (hook) {
      try {
        await fetch(hook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            first_name: input.firstName, last_name: input.lastName,
            phone: input.phoneE164, email: input.email.toLowerCase(),
            marketing_consent: input.marketingConsent,
            service: summary.service, price: summary.price, staff: summary.staffName,
            appointment_start: summary.at, phorest_client_id: client.clientId, phorest_booking_id: summary.bookingId,
            new_phorest_client: created, lead_source: leadSource(input.utm), ...input.utm,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (e) { console.error('[booking] GHL webhook failed', e.message); }
    }

    send(res, 200, { ok: true, booking: summary });
  } catch (err) {
    fail(res, err, 'We could not complete your booking. Please try again or call the clinic.');
  }
}
