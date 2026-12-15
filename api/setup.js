// GET /api/setup?key=SETUP_KEY -> branches, services and staff, to help fill in the settings.
import { getBranches, getServices, getStaff, settings } from './_lib/phorest.js';
import { send } from './_lib/http.js';

export default async function handler(req, res) {
  const s = settings();
  const key = new URL(req.url, 'http://x').searchParams.get('key');
  if (!s.setupKey || key !== s.setupKey) return send(res, 404, { error: 'Not found' });
  const out = { configured: { businessId: !!s.businessId, username: !!s.username, password: !!s.password, branchId: s.branchId || '(first branch)' } };
  try {
    out.branches = (await getBranches()).map(b => ({ branchId: b.branchId, name: b.name }));
    out.services = (await getServices({ all: true })).map(x => ({
      serviceId: x.serviceId, name: x.name, onlineName: x.internetName, price: x.price, duration: x.duration,
      onlineBookable: !!x.internetEnabled, archived: !!x.archived, shownOnBookingPage: false,
    }));
    const shown = new Set((await getServices()).map(x => x.serviceId));
    out.services.forEach(x => { x.shownOnBookingPage = shown.has(x.serviceId); });
    out.staff = (await getStaff({ all: true })).map(x => ({
      staffId: x.staffId, name: `${x.firstName || ''} ${x.lastName || ''}`.trim(), hiddenOnline: !!x.hideFromOnlineBookings, archived: !!x.archived,
    }));
    send(res, 200, out);
  } catch (err) {
    send(res, 200, { ...out, error: err.message, status: err.status, phorest: err.body ?? null });
  }
}
