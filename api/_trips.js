// Field-visit trips: Home → customer → customer → … → Home, paid per road km (fuel reimbursement).
// The person only taps Start trip / Check in / End trip; every tap stores the phone's GPS point.
// Each leg's km is the road distance between the two points (Google Routes API, else OSRM), and rules decide
// automatically whether a leg is paid: start/end at the approved home, check-in at the customer's place,
// believable speed and usable GPS. A failed rule leaves that leg unpaid and flagged; an admin may allow it.
import { send, audit, clean, cleanMulti, isAdmin, canEdit } from './_lib.js';

export const TRIP_RATE = () => Number(process.env.TRIP_RATE_PER_KM) || 3.5;      // ₹ per km
const NEAR_M = 300;          // check-in must be within this many metres of home / the customer's saved place
const BAD_ACC_M = 500;       // GPS reading worse than this is not trusted
const MAX_KMPH = 90;         // faster than this between two stops is not believable
const ROUND = n => Math.round(n * 10) / 10;

export const userKey = me => me.email || (me.emp_code ? 'emp:' + String(me.emp_code).toLowerCase() : 'uid:' + me.id);

export async function tripSchema(sql) {
  await sql`CREATE TABLE IF NOT EXISTS crm_trip_home (user_key TEXT PRIMARY KEY, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, acc INT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT now(), approved_by TEXT, approved_at TIMESTAMPTZ)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_trips (id SERIAL PRIMARY KEY, user_key TEXT NOT NULL, trip_date DATE NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ, total_km NUMERIC(10,1), pay_km NUMERIC(10,1), rate NUMERIC(8,2), amount NUMERIC(12,2),
    computed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await sql`CREATE INDEX IF NOT EXISTS crm_trips_user ON crm_trips(user_key, trip_date DESC)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_trip_stops (id SERIAL PRIMARY KEY, trip_id INT NOT NULL, seq INT NOT NULL, kind TEXT NOT NULL,   -- start | customer | other | end
    label TEXT, card_code TEXT, lead_id INT, place_key TEXT, other_type TEXT, note TEXT,
    lat DOUBLE PRECISION, lng DOUBLE PRECISION, acc INT, at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ref_dist_m INT, place_new BOOLEAN NOT NULL DEFAULT false,
    leg_km NUMERIC(10,1), leg_src TEXT, flag TEXT, allowed BOOLEAN NOT NULL DEFAULT false, allowed_by TEXT)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_trip_stops_trip ON crm_trip_stops(trip_id, seq)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_place_geo (place_key TEXT PRIMARY KEY, label TEXT, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
    set_by TEXT, set_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
}

// straight-line distance in metres
export function haversine(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// road km between two points: Google Routes API (GOOGLE_MAPS_KEY) → OSRM → straight line × 1.3 (marked estimated)
export async function roadKm(a, b) {
  if (haversine(a, b) < 50) return { km: 0, src: 'same place' };
  const key = String(process.env.GOOGLE_MAPS_KEY || '').trim();
  if (key) {
    try {
      const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST', signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.distanceMeters' },
        body: JSON.stringify({ origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } }, destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
          travelMode: process.env.TRIP_TRAVEL_MODE || 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', units: 'METRIC' }) });
      const j = await r.json().catch(() => ({}));
      const m = j.routes?.[0]?.distanceMeters;
      if (r.ok && Number.isFinite(m)) return { km: ROUND(m / 1000), src: 'google' };
    } catch { /* fall through */ }
  }
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`, { signal: AbortSignal.timeout(12000) });
    const j = await r.json().catch(() => ({}));
    const m = j.routes?.[0]?.distance;
    if (r.ok && Number.isFinite(m)) return { km: ROUND(m / 1000), src: 'osrm' };
  } catch { /* fall through */ }
  return { km: ROUND(haversine(a, b) * 1.3 / 1000), src: 'estimated' };
}

const pt = b => {
  const lat = Number(b.lat), lng = Number(b.lng), acc = Math.round(Number(b.acc));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat: +lat.toFixed(6), lng: +lng.toFixed(6), acc: Number.isFinite(acc) ? acc : null };
};
const NO_LOC = 'The phone\'s location was not received. Turn on location (GPS) and allow it for crm.bharatsteels.in, then try again.';

// recompute every leg of a trip and its totals
export async function computeTrip(sql, id) {
  const [t] = await sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE id = ${id}`; if (!t) return null;
  const stops = await sql`SELECT * FROM crm_trip_stops WHERE trip_id = ${id} ORDER BY seq`;
  const [home] = await sql`SELECT * FROM crm_trip_home WHERE user_key = ${t.user_key}`;
  let total = 0, pay = 0, prevBad = false;   // a stop that fails its place check makes both legs touching it unpaid
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i], flags = [];
    if (s.acc != null && s.acc > BAD_ACC_M) flags.push(`weak GPS (±${s.acc} m)`);
    if (s.kind === 'start' || s.kind === 'end') {
      if (!home) flags.push('home location not set');
      else {
        if (!home.approved_at) flags.push('home location not yet approved');
        const d = Math.round(haversine(s, home));
        await sql`UPDATE crm_trip_stops SET ref_dist_m = ${d} WHERE id = ${s.id}`;
        if (d > NEAR_M) flags.push(`${s.kind === 'start' ? 'started' : 'ended'} ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : d + ' m'} away from home`);
      }
    } else if (s.kind === 'customer' && s.ref_dist_m != null && s.ref_dist_m > NEAR_M && !s.place_new) {
      flags.push(`checked in ${s.ref_dist_m >= 1000 ? (s.ref_dist_m / 1000).toFixed(1) + ' km' : s.ref_dist_m + ' m'} away from the customer's saved location`);
    }
    const placeBad = flags.length > 0;
    if (i === 0) { await sql`UPDATE crm_trip_stops SET leg_km = NULL, leg_src = NULL, flag = ${flags.join('; ') || null} WHERE id = ${s.id}`; prevBad = placeBad; continue; }
    const p = stops[i - 1];
    const leg = await roadKm(p, s);
    const hrs = (new Date(s.at) - new Date(p.at)) / 36e5;
    if (leg.km > 2 && (hrs <= 0 || leg.km / hrs > MAX_KMPH)) flags.push(`${leg.km} km in ${Math.max(1, Math.round(hrs * 60))} min is too fast`);
    if (prevBad) flags.push(`leaves from a flagged stop (${p.kind === 'start' ? 'home' : p.label})`);
    prevBad = placeBad;
    const flag = flags.join('; ') || null;
    await sql`UPDATE crm_trip_stops SET leg_km = ${leg.km}, leg_src = ${leg.src}, flag = ${flag} WHERE id = ${s.id}`;
    total += leg.km; if (!flag || s.allowed) pay += leg.km;
  }
  const rate = TRIP_RATE();
  await sql`UPDATE crm_trips SET total_km = ${ROUND(total)}, pay_km = ${ROUND(pay)}, rate = ${rate}, amount = ${Math.round(pay * rate * 100) / 100}, computed_at = now() WHERE id = ${id}`;
  return true;
}

async function tripsWithStops(sql, where) {
  const trips = await where;
  if (!trips.length) return [];
  const stops = await sql`SELECT * FROM crm_trip_stops WHERE trip_id = ANY(${trips.map(t => t.id)}) ORDER BY trip_id, seq`;
  const by = new Map(); stops.forEach(s => { if (!by.has(s.trip_id)) by.set(s.trip_id, []); by.get(s.trip_id).push(s); });
  return trips.map(t => ({ ...t, total_km: t.total_km == null ? null : +t.total_km, pay_km: t.pay_km == null ? null : +t.pay_km, amount: t.amount == null ? null : +t.amount, rate: t.rate == null ? null : +t.rate,
    stops: (by.get(t.id) || []).map(s => ({ ...s, leg_km: s.leg_km == null ? null : +s.leg_km })) }));
}

export async function tripsApi(sql, me, b, res) {
  const a = b.action;
  if (!a.startsWith('trip_')) return false;
  const mine = userKey(me), admin = isAdmin(me);
  const writes = ['trip_home_set', 'trip_start', 'trip_stop', 'trip_end', 'trip_discard', 'trip_undo_stop'];
  if (writes.includes(a) && !canEdit(me)) { send(res, 403, { error: 'You have view-only access' }); return true; }

  if (a === 'trip_state') {   // my home + my open trip + today's trips
    const [home] = await sql`SELECT * FROM crm_trip_home WHERE user_key = ${mine}`;
    const open = await tripsWithStops(sql, sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE user_key = ${mine} AND status = 'open' ORDER BY id DESC LIMIT 1`);
    const pending = admin ? await sql`SELECT h.*, u.name FROM crm_trip_home h LEFT JOIN crm_users u ON lower(u.email) = lower(h.user_key) WHERE h.approved_at IS NULL ORDER BY h.set_at` : [];
    send(res, 200, { home: home || null, open: open[0] || null, rate: TRIP_RATE(), near_m: NEAR_M, pending_homes: pending, maps: process.env.GOOGLE_MAPS_KEY ? 'google' : 'osrm' });
    return true;
  }
  if (a === 'trip_home_set') {   // (re)set my home: needs admin approval before home legs are paid
    const p = pt(b); if (!p) { send(res, 400, { error: NO_LOC }); return true; }
    if (p.acc != null && p.acc > 150) { send(res, 400, { error: `GPS is not precise enough (±${p.acc} m). Step outside or near a window, wait a few seconds and try again.` }); return true; }
    if ((await sql`SELECT 1 FROM crm_trips WHERE user_key = ${mine} AND status = 'open'`).length) { send(res, 400, { error: 'End your current trip before changing your home location.' }); return true; }
    await sql`INSERT INTO crm_trip_home (user_key, lat, lng, acc) VALUES (${mine}, ${p.lat}, ${p.lng}, ${p.acc})
      ON CONFLICT (user_key) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, acc = EXCLUDED.acc, set_at = now(), approved_by = NULL, approved_at = NULL`;
    await audit(me.email, 'trip_home_set', { lat: p.lat, lng: p.lng, acc: p.acc });
    send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_home_approve') {
    if (!admin) { send(res, 403, { error: 'Admins only' }); return true; }
    const u = clean(b.user, 160);
    if (b.reject) await sql`DELETE FROM crm_trip_home WHERE user_key = ${u} AND approved_at IS NULL`;
    else await sql`UPDATE crm_trip_home SET approved_by = ${me.email}, approved_at = now() WHERE user_key = ${u}`;
    // trips already made from this home are re-checked
    if (!b.reject) for (const t of await sql`SELECT id FROM crm_trips WHERE user_key = ${u} AND status = 'closed' AND trip_date >= CURRENT_DATE - 45`) await computeTrip(sql, t.id);
    await audit(me.email, b.reject ? 'trip_home_reject' : 'trip_home_approve', { user: u });
    send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_start') {
    const p = pt(b); if (!p) { send(res, 400, { error: NO_LOC }); return true; }
    const [home] = await sql`SELECT * FROM crm_trip_home WHERE user_key = ${mine}`;
    if (!home) { send(res, 400, { error: 'Set your home location first (tap "Set my home location" while you are at home).' }); return true; }
    if ((await sql`SELECT 1 FROM crm_trips WHERE user_key = ${mine} AND status = 'open'`).length) { send(res, 400, { error: 'A trip is already running. End it first.' }); return true; }
    const d = Math.round(haversine(p, home));
    if (d > NEAR_M && !b.force) { send(res, 409, { far: d, error: `You are ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : d + ' m'} away from your saved home. Trips start at home — the first leg will not be paid if you start here.` }); return true; }
    const [t] = await sql`INSERT INTO crm_trips (user_key, trip_date) VALUES (${mine}, (now() AT TIME ZONE 'Asia/Kolkata')::date) RETURNING id`;
    await sql`INSERT INTO crm_trip_stops (trip_id, seq, kind, label, lat, lng, acc, ref_dist_m) VALUES (${t.id}, 1, 'start', 'Home', ${p.lat}, ${p.lng}, ${p.acc}, ${d})`;
    send(res, 200, { ok: true, id: t.id }); return true;
  }
  if (a === 'trip_stop') {   // check in at a customer or another stop
    const p = pt(b); if (!p) { send(res, 400, { error: NO_LOC }); return true; }
    const [t] = await sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE user_key = ${mine} AND status = 'open' ORDER BY id DESC LIMIT 1`;
    if (!t) { send(res, 400, { error: 'Start a trip first.' }); return true; }
    const kind = b.kind === 'other' ? 'other' : 'customer';
    const label = clean(b.label, 200);
    if (!label) { send(res, 400, { error: kind === 'customer' ? 'Pick or type the customer' : 'Say where you stopped (e.g. Office, Transporter name)' }); return true; }
    const card = clean(b.card_code, 30) || null, lead = Number(b.lead_id) || null;
    let ref = null, isNew = false, key = null;
    if (kind === 'customer') {
      key = card ? 'c:' + card.toUpperCase() : lead ? 'l:' + lead : 'n:' + label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const [g] = await sql`SELECT * FROM crm_place_geo WHERE place_key = ${key}`;
      if (g) ref = Math.round(haversine(p, g));
      else if (p.acc == null || p.acc <= 150) { await sql`INSERT INTO crm_place_geo (place_key, label, lat, lng, set_by) VALUES (${key}, ${label}, ${p.lat}, ${p.lng}, ${mine}) ON CONFLICT DO NOTHING`; isNew = true; }
    }
    const [{ n }] = await sql`SELECT COALESCE(MAX(seq), 0)::int + 1 AS n FROM crm_trip_stops WHERE trip_id = ${t.id}`;
    await sql`INSERT INTO crm_trip_stops (trip_id, seq, kind, label, card_code, lead_id, place_key, other_type, note, lat, lng, acc, ref_dist_m, place_new)
      VALUES (${t.id}, ${n}, ${kind}, ${label}, ${card}, ${lead}, ${key}, ${kind === 'other' ? clean(b.other_type, 40) || 'Other' : null}, ${cleanMulti(b.note, 500) || null},
        ${p.lat}, ${p.lng}, ${p.acc}, ${ref}, ${isNew})`;
    send(res, 200, { ok: true, ref_dist_m: ref, place_new: isNew, near_m: NEAR_M }); return true;
  }
  if (a === 'trip_undo_stop') {   // remove my last check-in (wrong customer picked) while the trip is open
    const [t] = await sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE user_key = ${mine} AND status = 'open' ORDER BY id DESC LIMIT 1`;
    if (!t) { send(res, 400, { error: 'No running trip' }); return true; }
    const [s] = await sql`SELECT * FROM crm_trip_stops WHERE trip_id = ${t.id} ORDER BY seq DESC LIMIT 1`;
    if (!s || s.kind === 'start') { send(res, 400, { error: 'Nothing to undo' }); return true; }
    if (Date.now() - new Date(s.at) > 15 * 60e3) { send(res, 400, { error: 'A check-in can only be undone within 15 minutes.' }); return true; }
    await sql`DELETE FROM crm_trip_stops WHERE id = ${s.id}`;
    if (s.place_new) await sql`DELETE FROM crm_place_geo WHERE place_key = ${s.place_key} AND set_by = ${mine} AND set_at >= ${s.at}`;
    send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_end') {
    const p = pt(b); if (!p) { send(res, 400, { error: NO_LOC }); return true; }
    const [t] = await sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE user_key = ${mine} AND status = 'open' ORDER BY id DESC LIMIT 1`;
    if (!t) { send(res, 400, { error: 'No running trip' }); return true; }
    const [home] = await sql`SELECT * FROM crm_trip_home WHERE user_key = ${mine}`;
    const d = home ? Math.round(haversine(p, home)) : null;
    if (d != null && d > NEAR_M && !b.force) { send(res, 409, { far: d, error: `You are ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : d + ' m'} away from your saved home. End the trip when you reach home — if you end it here, the last leg will not be paid.` }); return true; }
    const [{ n }] = await sql`SELECT COALESCE(MAX(seq), 0)::int + 1 AS n FROM crm_trip_stops WHERE trip_id = ${t.id}`;
    await sql`INSERT INTO crm_trip_stops (trip_id, seq, kind, label, lat, lng, acc, ref_dist_m) VALUES (${t.id}, ${n}, 'end', 'Home', ${p.lat}, ${p.lng}, ${p.acc}, ${d})`;
    await sql`UPDATE crm_trips SET status = 'closed', ended_at = now() WHERE id = ${t.id}`;
    await computeTrip(sql, t.id);
    const out = await tripsWithStops(sql, sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE id = ${t.id}`);
    await audit(me.email, 'trip_end', { id: t.id, km: out[0]?.total_km, pay: out[0]?.pay_km });
    send(res, 200, { ok: true, trip: out[0] }); return true;
  }
  if (a === 'trip_discard') {   // throw away my running trip (started by mistake)
    const [t] = await sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE user_key = ${mine} AND status = 'open' ORDER BY id DESC LIMIT 1`;
    if (!t) { send(res, 400, { error: 'No running trip' }); return true; }
    await sql`DELETE FROM crm_trip_stops WHERE trip_id = ${t.id}`; await sql`DELETE FROM crm_trips WHERE id = ${t.id}`;
    send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_list') {   // trips in a period: admins see everyone, others their own
    const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const who = admin ? (clean(b.user, 160) || null) : mine;
    const trips = await tripsWithStops(sql, sql`SELECT *, trip_date::text AS trip_day FROM crm_trips WHERE trip_date BETWEEN ${from}::date AND ${to}::date AND (${who}::text IS NULL OR user_key = ${who}) ORDER BY trip_date DESC, id DESC LIMIT 3000`);
    const homes = admin ? await sql`SELECT user_key, approved_at FROM crm_trip_home` : await sql`SELECT user_key, approved_at FROM crm_trip_home WHERE user_key = ${mine}`;
    send(res, 200, { trips, from, to, rate: TRIP_RATE(), homes, admin }); return true;
  }
  if (a === 'trip_allow') {   // admin: pay (or stop paying) a flagged leg
    if (!admin) { send(res, 403, { error: 'Admins only' }); return true; }
    const [s] = await sql`UPDATE crm_trip_stops SET allowed = ${!!b.allowed}, allowed_by = ${b.allowed ? me.email : null} WHERE id = ${Number(b.stop_id)} RETURNING trip_id`;
    if (!s) { send(res, 404, { error: 'Not found' }); return true; }
    await computeTrip(sql, s.trip_id);
    await audit(me.email, 'trip_allow', { stop: Number(b.stop_id), allowed: !!b.allowed });
    send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_recompute') {
    if (!admin) { send(res, 403, { error: 'Admins only' }); return true; }
    await computeTrip(sql, Number(b.id)); send(res, 200, { ok: true }); return true;
  }
  if (a === 'trip_delete') {
    if (!admin) { send(res, 403, { error: 'Admins only' }); return true; }
    await sql`DELETE FROM crm_trip_stops WHERE trip_id = ${Number(b.id)}`; await sql`DELETE FROM crm_trips WHERE id = ${Number(b.id)}`;
    await audit(me.email, 'trip_delete', { id: Number(b.id) });
    send(res, 200, { ok: true }); return true;
  }
  send(res, 400, { error: 'Unknown trip action' }); return true;
}
