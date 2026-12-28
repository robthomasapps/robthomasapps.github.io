// Talking to the game's server: today's five places, and the anonymous tally of rounds played.
// Nothing here knows who is playing. No sign-in, no cookie, no identifier of any kind is sent.

import { SETTINGS } from './config.js';
import { roundDate, readRound, isDate } from './rules.js';

const WAIT = 8000;

async function ask(url, options = {}) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), WAIT);
  try { return await fetch(url, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: stop.signal, ...options }); }
  finally { clearTimeout(timer); }
}

// With the site's key first, then without it, as the site's other pages read the server.
async function post(url, body) {
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const keyed = SETTINGS.apiKey ? await ask(`${url}?key=${SETTINGS.apiKey}`, options).catch(() => null) : null;
  if (keyed && (keyed.ok || keyed.status === 404)) return keyed;
  const plain = await ask(url, options).catch(() => null);
  if (plain) return plain;
  if (keyed) return keyed;
  throw new Error('offline');
}

export async function loadPlaces() {
  const response = await fetch(new URL('./data/places.json', import.meta.url));
  if (!response.ok) throw new Error('places ' + response.status);
  return response.json();
}

// `root` is the database's documents address; a document's own name is the part of it from "projects/".
const named = (root, path) => root.slice(root.indexOf('projects/')) + '/' + path;

// The request for a day's public round (functions/src/webRound.ts makes it): the five places and its times, never the
// mystery country. Asked for in the form whose answer carries the server's own time, found or not.
export function readRequest(date, root = SETTINGS.firestore) {
  return { url: `${root}:batchGet`, body: { documents: [named(root, `webRounds/${date}`)] } };
}

// The answer to it: the round's document (null when that day has none) and the server's clock.
export function readAnswer(answer) {
  const entry = Array.isArray(answer) ? answer.find((part) => part && (part.found || part.missing)) : null;
  const serverNow = entry ? Date.parse(entry.readTime) : NaN;
  if (!entry || !Number.isFinite(serverNow)) throw new Error('The server gave an answer this page cannot read.');
  return { document: entry.found || null, serverNow };
}

// One mark on a day's tally: a round was finished, and whether the same browser finished the day before's too.
// That is all that is sent, and the server's rules let a page do nothing else to a tally.
export function tallyRequest(date, playedYesterday, root = SETTINGS.firestore) {
  const transforms = [{ fieldPath: 'played', increment: { integerValue: '1' } }];
  if (playedYesterday) transforms.push({ fieldPath: 'back', increment: { integerValue: '1' } });
  return { url: `${root}:commit`, body: { writes: [{
    update: { name: named(root, `webCounts/${date}`), fields: {} }, updateMask: { fieldPaths: [] },
    updateTransforms: transforms, currentDocument: { exists: true },
  }] } };
}

async function readDay(date) {
  const request = readRequest(date);
  const response = await post(request.url, request.body);
  // A day whose round has not opened is refused outright.
  if (response.status === 403) return { document: null, serverNow: NaN };
  if (!response.ok) throw new Error('round ' + response.status);
  return readAnswer(await response.json());
}

// Has the server put today's round out and make its public copy. Only the day's first visitor ever needs this.
async function publishToday() {
  const response = await ask(SETTINGS.webToday, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"data":{}}' });
  if (!response.ok) throw new Error('today ' + response.status);
  const answer = (await response.json()).result || {};
  if (!isDate(answer.roundDate)) throw new Error('today');
  return { date: answer.roundDate, serverNow: Number(answer.real) || Number(answer.now) };
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// Today's round. The server decides what day it is: the phone's clock only picks which day to ask for first, and
// the server's own time, which comes back with every answer, has the last word.
export async function loadRound(placeData) {
  let date = roundDate(Date.now());
  let answer = await readDay(date);
  const today = Number.isFinite(answer.serverNow) ? roundDate(answer.serverNow) : null;
  if (today && today !== date) { date = today; answer = await readDay(date); }
  if (!answer.document) {
    const server = await publishToday();
    date = server.date;
    answer = { document: null, serverNow: server.serverNow };
    // The copy is written before the server answers; a second look covers a slow moment.
    for (let attempt = 0; attempt < 3 && !answer.document; attempt++) {
      if (attempt) await wait(1200);
      const again = await readDay(date);
      answer = { document: again.document, serverNow: Number.isFinite(again.serverNow) ? again.serverNow : server.serverNow };
    }
  }
  if (!answer.document) throw new Error('no round');
  const round = readRound(answer.document, placeData);
  if (round.date !== date) throw new Error('wrong round');
  return { ...round, skew: Number.isFinite(answer.serverNow) ? answer.serverNow - Date.now() : 0 };
}

// Sends the mark. Resolves true once it is settled, false if it should be tried again on a later visit.
export async function tally(date, playedYesterday) {
  const request = tallyRequest(date, playedYesterday);
  try {
    const response = await post(request.url, request.body);
    // An answer of any kind settles it: a round that has closed is refused, and asking again would not change that.
    return response.ok || (response.status >= 400 && response.status < 500);
  } catch { return false; }
}
