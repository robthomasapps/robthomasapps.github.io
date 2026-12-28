// The daily round's rules, for the web. Pure: no page, no network. Each one is the app's own rule, named where it
// lives there; `site-tests/play-rules.test.mjs` holds them to the app's figures. Change a number in
// PointB/Game/GameConfig.swift and it changes here too.

const RAD = Math.PI / 180;

export const RULES = {
  earthRadiusKm: 6371,
  places: 5,
  maxPointsPerPlace: 200,
  perfectRadiusKm: 10,
  scoreDecayKmUnstamped: 1000,            // a round published before the curve was stamped on it
  scoreDecayKmStampRange: [250, 10000],
  shareGreenMinPoints: 180,
  shareYellowMinPoints: 140,
  revealLineMinKm: 1,                     // the dotted line is drawn only for a miss of more than this
  timeZone: 'America/New_York',
  roundOpenHour: 4,                       // rounds run 4:00 AM to 4:00 AM, New York time
};

// Geo.distanceKm: great-circle distance by the haversine formula.
export function distanceKm(a, b) {
  const p1 = a.lat * RAD, p2 = b.lat * RAD, dp = p2 - p1, dl = (b.lon - a.lon) * RAD;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * RULES.earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Geo.initialBearing: degrees clockwise from north, 0 to 360.
export function initialBearing(a, b) {
  const p1 = a.lat * RAD, p2 = b.lat * RAD, dl = (b.lon - a.lon) * RAD;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

// Geo.directionText: the side of the answer the guess landed on.
export function directionText(guess, answer) {
  const toward = Math.floor((initialBearing(guess, answer) % 360 + 22.5) / 45) % 8;
  return 'too far ' + COMPASS[(toward + 4) % 8];
}

// Scoring.decayKm(stamped:): the curve a round is scored on.
export function decayKm(stamped) {
  const [lo, hi] = RULES.scoreDecayKmStampRange;
  return typeof stamped === 'number' && stamped >= lo && stamped <= hi ? stamped : RULES.scoreDecayKmUnstamped;
}

// Scoring.points(distanceKm:decayKm:): 200 inside 10 km, otherwise round(200 · e^(−d / decayKm)).
export function points(km, decay) {
  if (km <= RULES.perfectRadiusKm) return RULES.maxPointsPerPlace;
  return Math.round(RULES.maxPointsPerPlace * Math.exp(-km / decay));
}

// The share card's colour for a place: 2 green, 1 mustard, 0 tangerine.
export function band(pts) {
  return pts >= RULES.shareGreenMinPoints ? 2 : pts >= RULES.shareYellowMinPoints ? 1 : 0;
}

// "1,000": numbers are written the way the app writes them.
export function number(n) { return Math.round(n).toLocaleString('en-US'); }

// TodayFlow.revealInfo's distance and direction.
export function reveal(guess, answer, decay) {
  const km = distanceKm(guess, answer);
  return {
    km, points: points(km, decay),
    distanceText: number(km) + ' km',
    directionText: km <= RULES.perfectRadiusKm ? 'right on it' : directionText(guess, answer),
    drawsLine: km > RULES.revealLineMinKm,
  };
}

// MARK: The day

// The round a moment belongs to, as "2026-12-28": the New York date, where the day turns over at 4:00 AM.
export function roundDate(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: RULES.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms - RULES.roundOpenHour * 3600000));
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function isDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(text + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === text;
}

// The round before a round.
export function dayBefore(date) {
  return new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// "December 28", or "Dec 28" on the share card.
export function dateWords(date, short = false) {
  const month = MONTHS[Number(date.slice(5, 7)) - 1];
  return (short ? month.slice(0, 3) : month) + ' ' + Number(date.slice(8, 10));
}

// "7 h 05 min" until the next round opens.
export function countdown(msLeft) {
  const minutes = Math.max(0, Math.ceil(msLeft / 60000));
  return Math.floor(minutes / 60) + ' h ' + String(minutes % 60).padStart(2, '0') + ' min';
}

// MARK: A friend's link

// What a shared link carries after the "?": the round's date, the total and the five colours. Never a place.
export function shareQuery({ date, total, bands }) {
  return `${date.replace(/-/g, '')}.${total}.${bands.join('')}`;
}

// Reads it back, or null for anything that is not one. A link can be edited by hand, so every part is checked.
export function readShareQuery(text) {
  const m = /^(\d{4})(\d{2})(\d{2})\.(\d{1,4})\.([012]{5})$/.exec(String(text || '').replace(/^\?/, ''));
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`, total = Number(m[4]);
  if (!isDate(date) || total > RULES.places * RULES.maxPointsPerPlace) return null;
  return { date, total, bands: m[5].split('').map(Number) };
}

// The line under the total when the round came from a friend's link.
export function versus(mine, theirs) {
  if (mine > theirs) return `You beat your friend’s ${number(theirs)} by ${number(mine - theirs)}.`;
  if (mine === theirs) return `Level with your friend on ${number(theirs)}.`;
  return `Your friend’s ${number(theirs)} stands, by ${number(theirs - mine)}.`;
}

// MARK: The round as the server gives it

// A Firestore document, as its REST interface writes it, into plain values.
function plain(value) {
  if (!value || typeof value !== 'object') return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return Date.parse(value.timestampValue);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(plain);
  if ('mapValue' in value) return fields(value.mapValue.fields);
  return undefined;
}
function fields(f) {
  const out = {};
  for (const key of Object.keys(f || {})) out[key] = plain(f[key]);
  return out;
}

// The day's round from its public document, with each place looked up in the web's place data.
// Throws, in plain words, on anything the page could not play.
export function readRound(document, placeData) {
  const f = fields(document && document.fields);
  if (!isDate(f.date) || !Number.isFinite(f.opensAt) || !Number.isFinite(f.closesAt) || !Array.isArray(f.places)) throw new Error('The round is not one this page can read.');
  if (f.places.length !== RULES.places) throw new Error('The round does not have five places.');
  const places = f.places.map((entry) => {
    const city = entry && entry.kind === 'city' ? placeData.cities[entry.id] : null;
    const country = city ? placeData.countries[city.c] : null;
    if (!city || !country) throw new Error('The round has a place this page does not know.');
    return {
      id: entry.id, name: city.n, lat: city.lat, lon: city.lon, capital: city.cap === 1,
      countryId: city.c, country: country.n, countryInSentence: country.the === 1 ? 'the ' + country.n : country.n,
      where: city.l || null, remember: country.h || null,
    };
  });
  return { date: f.date, number: Number.isFinite(f.number) ? f.number : null, opensAt: f.opensAt, closesAt: f.closesAt, decayKm: decayKm(f.scoreDecayKm), places };
}
