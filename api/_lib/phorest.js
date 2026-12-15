// Phorest Third-Party API client. Runs on the server only: the login never reaches the browser.
// Docs: https://developer.phorest.com  (OpenAPI: https://platform.phorest.com/third-party-api-server/v3/api-docs)

const TZ = 'Europe/London';

function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export function settings() {
  return {
    base: env('PHOREST_API_BASE', 'https://platform.phorest.com/third-party-api-server').replace(/\/+$/, ''),
    username: env('PHOREST_USERNAME'),
    password: env('PHOREST_PASSWORD'),
    businessId: env('PHOREST_BUSINESS_ID'),
    branchId: env('PHOREST_BRANCH_ID'),
    allowedServiceIds: env('ALLOWED_SERVICE_IDS').split(',').map(s => s.trim()).filter(Boolean),
    hiddenStaffIds: env('HIDDEN_STAFF_IDS').split(',').map(s => s.trim()).filter(Boolean),
    minNoticeHours: Number(env('MIN_NOTICE_HOURS', '2')),
    maxDaysAhead: Number(env('MAX_DAYS_AHEAD', '42')),
    ghlWebhookUrl: env('GHL_WEBHOOK_URL'),
    setupKey: env('SETUP_KEY'),
  };
}

export class PhorestError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function phorest(path, { method = 'GET', query, body } = {}) {
  const s = settings();
  if (!s.username || !s.password || !s.businessId) {
    throw new PhorestError(500, 'Phorest is not configured: set PHOREST_USERNAME, PHOREST_PASSWORD and PHOREST_BUSINESS_ID');
  }
  let url = `${s.base}/api/business/${encodeURIComponent(s.businessId)}${path}`;
  if (query) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    const qs = q.toString();
    if (qs) url += `?${qs}`;
  }
  const auth = Buffer.from(`${s.username}:${s.password}`).toString('base64');
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (res.ok) return data;
    // Retry only on rate limit / temporary server errors, and never retry a booking create.
    lastErr = new PhorestError(res.status, `Phorest ${method} ${path} failed with ${res.status}`, data);
    const retryable = res.status === 429 || res.status === 502 || res.status === 503;
    if (!retryable || method !== 'GET') break;
    await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
  }
  throw lastErr;
}

// ---------- small in-memory cache (lives as long as the serverless instance) ----------
const cache = new Map();
export async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, exp: Date.now() + ttlMs });
  return value;
}

async function allPages(path, embeddedKey, query = {}) {
  const out = [];
  for (let page = 0; page < 20; page++) {
    const data = await phorest(path, { query: { ...query, size: 200, page } });
    const items = data?._embedded?.[embeddedKey] || [];
    out.push(...items);
    const totalPages = data?.page?.totalPages ?? 1;
    if (page + 1 >= totalPages) break;
  }
  return out;
}

export async function getBranches() {
  return cached('branches', 10 * 60e3, () => allPages('/branch', 'branches'));
}

export async function getBranchId() {
  const s = settings();
  if (s.branchId) return s.branchId;
  const branches = await getBranches();
  if (!branches.length) throw new PhorestError(500, 'No Phorest branch found for this business');
  return branches[0].branchId;
}

export async function getServices({ all = false } = {}) {
  const branchId = await getBranchId();
  const services = await cached(`services:${branchId}`, 5 * 60e3, () =>
    allPages(`/branch/${branchId}/service`, 'services'));
  if (all) return services;
  const s = settings();
  return services.filter(sv => !sv.archived && !sv.isAddonOnly &&
    (s.allowedServiceIds.length ? s.allowedServiceIds.includes(sv.serviceId) : sv.internetEnabled));
}

export async function getStaff({ all = false } = {}) {
  const branchId = await getBranchId();
  const staff = await cached(`staff:${branchId}`, 5 * 60e3, () =>
    allPages(`/branch/${branchId}/staff`, 'staffs'));
  if (all) return staff;
  const s = settings();
  return staff.filter(st => !st.archived && !st.hideFromOnlineBookings && !s.hiddenStaffIds.includes(st.staffId));
}

// ---------- time helpers (Europe/London, daylight saving aware) ----------

// Minutes that London is ahead of UTC at a given instant (0 in winter, 60 in summer).
export function londonOffsetMinutes(date) {
  const part = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, timeZoneName: 'shortOffset' })
    .formatToParts(date).find(p => p.type === 'timeZoneName')?.value || 'GMT';
  const m = part.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3] || 0);
  return m[1] === '-' ? -mins : mins;
}

// London wall-clock "YYYY-MM-DD" + "HH:MM" -> Date (the real instant)
export function londonToDate(ymd, hm = '00:00') {
  const [y, mo, d] = ymd.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi));
  const off = londonOffsetMinutes(new Date(guess.getTime() - londonOffsetMinutes(guess) * 60e3));
  return new Date(guess.getTime() - off * 60e3);
}

// Phorest times may come with or without an offset. Without one, treat them as London local time.
export function parsePhorestTime(str) {
  if (!str) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(str)) return new Date(str);
  const [ymd, rest = '00:00'] = str.split('T');
  return londonToDate(ymd, rest.slice(0, 5));
}

export function todayInLondon() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------- availability ----------

export async function getAvailability({ serviceId, staffId, date }) {
  const branchId = await getBranchId();
  const start = londonToDate(date, '00:00');
  const end = londonToDate(addDays(date, 1), '00:00');
  const selection = { serviceId };
  if (staffId) selection.staffId = staffId;
  const data = await phorest(`/branch/${branchId}/appointments/availability`, {
    method: 'POST',
    body: {
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      isOnlineAvailability: true,
      clientServiceSelections: [{ serviceSelections: [selection] }],
    },
  });
  const s = settings();
  const earliest = Date.now() + s.minNoticeHours * 3600e3;
  const slots = [];
  for (const a of data?.data || []) {
    const when = parsePhorestTime(a.startTime);
    if (!when || when.getTime() < earliest) continue;
    if (when < start || when >= end) continue;
    const schedules = a.clientSchedules?.[0]?.serviceSchedules || [];
    if (!schedules.length) continue;
    if (staffId && schedules[0].staffId !== staffId) continue;
    slots.push({ startTime: a.startTime, at: when.toISOString(), staffId: schedules[0].staffId, serviceSchedules: schedules });
  }
  slots.sort((x, y) => x.at.localeCompare(y.at));
  // "Anyone available": one slot per start time
  const seen = new Set();
  return slots.filter(sl => (seen.has(sl.at) ? false : (seen.add(sl.at), true)));
}

// ---------- clients ----------

// UK mobile -> "447700900123" (country code, digits only, as in Phorest's examples)
export function normaliseUkPhone(raw) {
  let d = String(raw || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('0044')) d = d.slice(2);
  if (d.startsWith('0')) d = '44' + d.slice(1);
  if (/^7\d{9}$/.test(d)) d = '44' + d;
  return d;
}

export function isValidUkMobile(raw) {
  return /^447\d{9}$/.test(normaliseUkPhone(raw));
}

async function searchClients(query) {
  const data = await phorest('/client', { query: { ...query, size: 20 } });
  return (data?._embedded?.clients || []).filter(c => !c.deleted && !c.archived && !c.mergedToClientId);
}

export async function findOrCreateClient({ firstName, lastName, phone, email, marketingConsent }) {
  const mobile = normaliseUkPhone(phone);
  const local = '0' + mobile.slice(2);
  const emailLc = email.trim().toLowerCase();

  let matches = await searchClients({ email: emailLc });
  if (!matches.length) matches = await searchClients({ phone: mobile });
  if (!matches.length) matches = await searchClients({ phone: local });
  if (matches.length) {
    const exact = matches.find(c => (c.email || '').toLowerCase() === emailLc) || matches[0];
    if (exact.banned) throw new PhorestError(403, 'Client cannot book online');
    return { client: exact, created: false };
  }

  const branchId = await getBranchId();
  const client = await phorest('/client', {
    method: 'POST',
    body: {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      mobile,
      email: emailLc,
      creatingBranchId: branchId,
      // Phorest otherwise defaults new clients to FEMALE
      gender: 'NOT_SPECIFIED',
      smsReminderConsent: true,
      emailReminderConsent: true,
      smsMarketingConsent: !!marketingConsent,
      emailMarketingConsent: !!marketingConsent,
    },
  });
  return { client, created: true };
}

// ---------- booking ----------

export async function createBooking({ clientId, serviceSchedules, note }) {
  const branchId = await getBranchId();
  const schedules = serviceSchedules.map(s => ({
    serviceId: s.serviceId,
    staffId: s.staffId,
    startTime: s.startTime,
    ...(s.endTime ? { endTime: s.endTime } : {}),
    ...(s.roomId ? { roomId: s.roomId } : {}),
    ...(s.machineId ? { machineId: s.machineId } : {}),
  }));
  let booking = await phorest(`/branch/${branchId}/booking`, {
    method: 'POST',
    body: {
      clientId,
      bookingStatus: 'ACTIVE',
      ...(note ? { note } : {}),
      clientAppointmentSchedules: [{ clientId, serviceSchedules: schedules }],
    },
  });
  if (booking?.bookingStatus === 'RESERVED' && booking.bookingId) {
    booking = (await phorest(`/branch/${branchId}/booking/${booking.bookingId}/activate`, { method: 'POST', body: {} })) || booking;
  }
  return booking;
}
