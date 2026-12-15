// A fake Phorest API for tests. Records requests so tests can check what was sent.
import http from 'node:http';

export function startMock(port = 4001) {
  const log = [];
  const clients = [{ clientId: 'c-existing', firstName: 'Jo', lastName: 'Bloggs', email: 'jo@example.com', mobile: '447700900111' }];
  const booked = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : null;
    log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: json, auth: req.headers.authorization });
    const send = (s, d) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (url.pathname.startsWith('/ghl/')) {
      if (req.headers.authorization !== 'Bearer pit-test' || req.headers.version !== '2021-07-28') return send(401, { message: 'Invalid JWT' });
      if (url.pathname === '/ghl/contacts/upsert') return send(200, { new: true, contact: { id: 'ghl-c1' } });
      if (url.pathname === '/ghl/contacts/ghl-c1/notes') return send(201, { note: { id: 'n1' } });
      if (url.pathname === '/ghl/contacts/ghl-c1/tags') return send(201, { tags: json.tags });
      if (url.pathname === '/ghl/contacts/ghl-c1' && req.method === 'PUT') return send(200, { contact: { id: 'ghl-c1' } });
      return send(404, {});
    }
    const p = url.pathname.replace('/api/business/BIZ', '');
    if (req.headers.authorization !== 'Basic ' + Buffer.from('global/test@example.com:secret').toString('base64')) return send(401, { error: 'unauthorized' });
    if (p === '/branch') return send(200, { _embedded: { branches: [{ branchId: 'BR1', name: 'Bright beauty clinic' }] }, page: { totalPages: 1 } });
    if (p === '/branch/BR1/service') return send(200, { _embedded: { services: [
      { serviceId: 'svc-biab', name: 'BIAB Full Set', internetName: 'BIAB Full Set (new clients)', price: 40, duration: 60, internetEnabled: true, categoryName: 'Nails' },
      { serviceId: 'svc-lip', name: '1ml Lip Filler', price: 150, duration: 45, internetEnabled: true, categoryName: 'Aesthetics' },
      { serviceId: 'svc-hidden', name: 'Staff only', price: 10, duration: 15, internetEnabled: false },
    ] }, page: { totalPages: 1 } });
    if (p === '/branch/BR1/staff') return send(200, { _embedded: { staffs: [
      { staffId: 'st-carla', firstName: 'Carla', lastName: 'X' },
      { staffId: 'st-hidden', firstName: 'Hidden', hideFromOnlineBookings: true },
    ] }, page: { totalPages: 1 } });
    if (p === '/branch/BR1/appointments/availability') {
      const start = new Date(json.startTime);
      const data = [];
      for (const h of [10, 11, 14]) {
        const t = new Date(start.getTime() + h * 3600e3);
        // Phorest-style local time without offset (London), to exercise parsing
        const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London', dateStyle: 'short', timeStyle: 'medium' }).format(t).replace(' ', 'T');
        if (booked.has(local)) continue;
        data.push({ startTime: local, clientSchedules: [{ serviceSchedules: [{ serviceId: json.clientServiceSelections[0].serviceSelections[0].serviceId, staffId: 'st-carla', startTime: local, endTime: local, roomId: 'room1' }] }] });
      }
      return send(200, { data });
    }
    if (p === '/client' && req.method === 'GET') {
      const q = url.searchParams;
      const found = clients.filter(c => (q.get('email') && c.email === q.get('email')) || (q.get('phone') && c.mobile === q.get('phone')));
      return send(200, { _embedded: { clients: found }, page: { totalPages: 1 } });
    }
    if (p === '/client' && req.method === 'POST') {
      const c = { ...json, clientId: 'c-new-' + clients.length };
      clients.push(c);
      return send(201, c);
    }
    if (p === '/branch/BR1/booking' && req.method === 'POST') {
      const st = json.clientAppointmentSchedules[0].serviceSchedules[0].startTime;
      if (booked.has(st)) return send(400, { detail: 'slot unavailable' });
      booked.add(st);
      return send(201, { bookingId: 'bk-' + booked.size, bookingStatus: 'ACTIVE', clientId: json.clientId, clientAppointmentSchedules: json.clientAppointmentSchedules });
    }
    send(404, { error: 'mock: not found ' + p });
  });
  return new Promise(r => server.listen(port, () => r({ server, log, booked })));
}
