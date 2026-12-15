// Runs the API handlers against the fake Phorest and checks the results.
import assert from 'node:assert/strict';
import { startMock } from './mock-phorest.js';

Object.assign(process.env, {
  PHOREST_API_BASE: 'http://localhost:4001', PHOREST_USERNAME: 'global/test@example.com', PHOREST_PASSWORD: 'secret',
  PHOREST_BUSINESS_ID: 'BIZ', PHOREST_BRANCH_ID: '', MIN_NOTICE_HOURS: '0', SETUP_KEY: 'k',
  GHL_API_BASE: 'http://localhost:4001/ghl', GHL_API_KEY: 'pit-test', GHL_LOCATION_ID: 'LOC1',
});
const { server, log, booked } = await startMock();
const ph = await import('../api/_lib/phorest.js');

function call(mod, { method = 'GET', body, url = '/' } = {}) {
  return new Promise((resolve) => {
    const req = { method, body, url, headers: { 'x-forwarded-for': '1.2.3.' + Math.floor(Math.random() * 200) }, socket: {} };
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, json: JSON.parse(s) }); } };
    mod.default(req, res);
  });
}
const config = await import('../api/config.js');
const availability = await import('../api/availability.js');
const book = await import('../api/book.js');
const setup = await import('../api/setup.js');
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

await t('time helpers handle GMT and BST', () => {
  assert.equal(ph.londonToDate('2026-12-12', '10:00').toISOString(), '2026-12-12T10:00:00.000Z');
  assert.equal(ph.londonToDate('2026-07-01', '10:00').toISOString(), '2026-07-01T09:00:00.000Z');
  assert.equal(ph.londonToDate('2026-03-29', '00:00').toISOString(), '2026-03-29T00:00:00.000Z');
  assert.equal(ph.londonToDate('2026-03-30', '00:00').toISOString(), '2026-03-29T23:00:00.000Z');
  assert.equal(ph.parsePhorestTime('2026-07-01T10:00:00').toISOString(), '2026-07-01T09:00:00.000Z');
  assert.equal(ph.parsePhorestTime('2026-07-01T10:00:00Z').toISOString(), '2026-07-01T10:00:00.000Z');
});
await t('UK phone normalising', () => {
  assert.equal(ph.normaliseUkPhone('07700 900123'), '447700900123');
  assert.equal(ph.normaliseUkPhone('+44 7700 900123'), '447700900123');
  assert.equal(ph.isValidUkMobile('0207 123 4567'), false);
});
await t('config lists only online services and visible staff, with basic auth', async () => {
  const r = await call(config);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.services.map(s => s.id), ['svc-biab', 'svc-lip']);
  assert.equal(r.json.services[0].name, 'BIAB Full Set (new clients)');
  assert.deepEqual(r.json.staff.map(s => s.id), ['st-carla']);
  assert.ok(!JSON.stringify(r.json).includes('secret'));
});
const date = ph.addDays(ph.todayInLondon(), 7);
let slots;
await t('availability returns slots for the day', async () => {
  const r = await call(availability, { method: 'POST', body: { serviceId: 'svc-biab', date } });
  assert.equal(r.status, 200);
  slots = r.json.slots;
  assert.equal(slots.length, 3);
  const sent = log.filter(l => l.path.endsWith('/availability')).pop().body;
  assert.equal(sent.isOnlineAvailability, true);
  assert.equal(sent.clientServiceSelections[0].serviceSelections[0].serviceId, 'svc-biab');
});
await t('availability rejects unknown service', async () => {
  const r = await call(availability, { method: 'POST', body: { serviceId: 'svc-hidden', date } });
  assert.equal(r.status, 400);
});
const person = { firstName: 'Amy', lastName: 'Test', phone: '07700 900222', email: 'Amy@Example.com', marketingConsent: true, source: 'utm_source=meta', utm: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'BIAB £40 Dec', fbclid: 'abc', evil: 'x' } };
await t('booking a new client creates the client then the booking', async () => {
  const r = await call(book, { method: 'POST', body: { serviceId: 'svc-biab', at: slots[0].at, ...person } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.booking.bookingId, 'bk-1');
  assert.equal(r.json.booking.staffName, 'Carla');
  const created = log.filter(l => l.path.endsWith('/client') && l.method === 'POST').pop().body;
  assert.equal(created.mobile, '447700900222');
  assert.equal(created.email, 'amy@example.com');
  assert.equal(created.smsMarketingConsent, true);
  assert.equal(created.gender, 'NOT_SPECIFIED');
  const bk = log.filter(l => l.path.endsWith('/booking')).pop().body;
  assert.equal(bk.bookingStatus, 'ACTIVE');
  assert.equal(bk.clientAppointmentSchedules[0].serviceSchedules[0].roomId, 'room1');
  assert.match(bk.note, /utm_source=meta/);
  const up = log.find(l => l.path === '/ghl/contacts/upsert');
  assert.ok(up, 'GHL contact upsert was called');
  assert.equal(up.body.locationId, 'LOC1');
  assert.equal(up.body.phone, '+447700900222');
  assert.equal(up.body.source, undefined);
  assert.equal(up.body.tags, undefined);
  const puts = log.filter(l => l.path === '/ghl/contacts/ghl-c1' && l.method === 'PUT').map(l => l.body);
  assert.equal(puts.find(b => b.source).source, 'Meta Ads');
  const cf = puts.find(b => b.customFields).customFields;
  assert.deepEqual(cf.map(f => f.key), ['booking_date', 'booking_time', 'booking_service', 'booking_with']);
  assert.equal(cf[3].field_value, 'Carla');
  const tags = log.find(l => l.path === '/ghl/contacts/ghl-c1/tags').body.tags;
  assert.ok(tags.includes('source - meta ads'));
  assert.ok(tags.includes('campaign - biab 40 dec'));
  assert.deepEqual(tags, ['booked online', 'source - meta ads', 'send booking confirmation', 'campaign - biab 40 dec']);
  const note = log.find(l => l.path === '/ghl/contacts/ghl-c1/notes').body.body;
  assert.match(note, /utm_campaign: BIAB £40 Dec/);
  assert.match(note, /fbclid: abc/);
  assert.doesNotMatch(note, /evil/);
});
await t('lead source labels', async () => {
  const { leadSource } = await import('../api/_lib/ghl.js');
  assert.equal(leadSource({ utm_source: 'ig', utm_medium: 'social' }), 'Instagram (organic)');
  assert.equal(leadSource({ fbclid: 'x' }), 'Meta Ads');
  assert.equal(leadSource({ gclid: 'x' }), 'Google Ads');
  assert.equal(leadSource({ referrer: 'www.google.com' }), 'Google');
  assert.equal(leadSource({}), 'Booking page (direct)');
});
await t('a GHL failure does not fail the booking', async () => {
  process.env.GHL_API_KEY = 'pit-wrong';
  const r = await call(book, { method: 'POST', body: { serviceId: 'svc-lip', at: slots[2].at, ...person, email: 'zed@example.com', phone: '07700900333' } });
  process.env.GHL_API_KEY = 'pit-test';
  assert.equal(r.status, 200);
});
await t('booking the same time again says the slot is taken', async () => {
  const r = await call(book, { method: 'POST', body: { serviceId: 'svc-biab', at: slots[0].at, ...person } });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'slot_taken');
});
await t('existing client is matched by email, not duplicated', async () => {
  const before = log.filter(l => l.path.endsWith('/client') && l.method === 'POST').length;
  const r = await call(book, { method: 'POST', body: { serviceId: 'svc-biab', at: slots[1].at, firstName: 'Jo', lastName: 'Bloggs', phone: '07700900111', email: 'jo@example.com' } });
  assert.equal(r.status, 200);
  assert.equal(log.filter(l => l.path.endsWith('/client') && l.method === 'POST').length, before);
  assert.equal(log.filter(l => l.path.endsWith('/booking')).pop().body.clientId, 'c-existing');
});
await t('bad details are rejected before calling Phorest', async () => {
  const n = log.length;
  const r = await call(book, { method: 'POST', body: { serviceId: 'svc-biab', at: slots[2].at, firstName: '', lastName: 'x', phone: '123', email: 'nope' } });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.json.fields).sort(), ['email', 'firstName', 'phone']);
  assert.equal(log.length, n);
});
await t('setup page needs the key', async () => {
  assert.equal((await call(setup, { url: '/api/setup' })).status, 404);
  const r = await call(setup, { url: '/api/setup?key=k' });
  assert.equal(r.json.branches[0].branchId, 'BR1');
  assert.equal(r.json.services.find(s => s.serviceId === 'svc-hidden').shownOnBookingPage, false);
});
server.close();
console.log(`\n${passed} tests passed`);
