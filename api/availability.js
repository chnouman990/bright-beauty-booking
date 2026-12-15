// POST /api/availability { serviceId, staffId?, date: "YYYY-MM-DD" } -> { slots: [{ at, staffId }] }
import { getAvailability, getServices, settings, todayInLondon, addDays } from './_lib/phorest.js';
import { readJson, send, fail, rateLimited } from './_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (rateLimited(req, 'avail', 120, 60e3)) return send(res, 429, { error: 'Too many requests, please wait a moment.' });
  try {
    const { serviceId, staffId, date } = await readJson(req);
    if (!serviceId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return send(res, 400, { error: 'Missing service or date' });
    const today = todayInLondon();
    if (date < today || date > addDays(today, settings().maxDaysAhead)) return send(res, 200, { slots: [] });
    const services = await getServices();
    if (!services.some(s => s.serviceId === serviceId)) return send(res, 400, { error: 'Unknown service' });
    const slots = await getAvailability({ serviceId, staffId: staffId || undefined, date });
    send(res, 200, { slots: slots.map(s => ({ at: s.at, staffId: s.staffId })) });
  } catch (err) {
    fail(res, err, 'Could not load times. Please try again.');
  }
}
