// GET /api/config -> services and staff for the booking page
import { getServices, getStaff, settings, todayInLondon } from './_lib/phorest.js';
import { send, fail } from './_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const [services, staff] = await Promise.all([getServices(), getStaff()]);
    const s = settings();
    send(res, 200, {
      today: todayInLondon(),
      maxDaysAhead: s.maxDaysAhead,
      services: services.map(sv => ({
        id: sv.serviceId,
        name: sv.internetName || sv.name,
        description: sv.internetDescription || '',
        category: sv.internetServiceCategories?.[0]?.name || sv.categoryName || '',
        price: sv.price ?? null,
        duration: sv.duration ?? null,
        disqualifiedStaff: sv.disqualifiedStaff || [],
      })),
      staff: staff.map(st => ({
        id: st.staffId,
        name: [st.firstName, st.lastName].filter(Boolean).join(' ').trim() || 'Team member',
        firstName: st.firstName || '',
        imageUrl: st.imageUrl || '',
        disqualifiedServices: st.disqualifiedServices || [],
      })),
    });
  } catch (err) {
    fail(res, err, 'Online booking is unavailable right now. Please try again shortly.');
  }
}
