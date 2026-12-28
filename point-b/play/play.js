// The web round: today's five places on the app's globe, a score, and the way into the app.
// The flow is the app's own (PointB/Today/TodayFlow.swift), cut down to the daily round: guess, reveal, next.

import { Globe, CONFIG, grainLift } from './globe.js';
import { attachTouch } from './touch.js';
import { Satellite } from './satellite.js';
import { SETTINGS, WORDS } from './config.js';
import * as rules from './rules.js';
import { loadPlaces, loadRound, tally } from './round.js';
import { drawCard, send, shareWay } from './share.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// The app is for iPhone and iPad only (an iPad's browser calls itself a Mac, but has a touch screen).
const canHaveApp = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Numbers from GameConfig.swift and PlayOverlay.swift that only this file needs.
const LOOK = {
  pinGrabRadiusPoints: 30, guessPinPoints: 46, revealPinPoints: 30,
  revealClearTop: 64,            // the top bar's foot; the app's 104 also clears the phone's status bar
  revealLineSeconds: 0.5,        // Motion.revealLine
  lineSteps: 64,
  nearMissPoints: 76,           // closer than this on screen, the distance cannot sit on the line without covering the place
  tangerine: '#D9652B', card: '#FBF7F0', paper: '#FBF5E8',
};

// MARK: What this browser remembers

// Kept in this browser only: today's guesses, so a second visit shows the score and not a second go; the last day a
// round was finished here, for the day's tally; and the friend's score a link brought.
const KEY = 'pointb.play.1';
let kept = {};
function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return kept; } }
function keep(change) {
  kept = { ...read(), ...change };
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* a private window: kept for this visit only */ }
  return kept;
}

// MARK: State

let round = null;                // today's round
let picks = [];                  // one for each place guessed: { lat, lon, km, points }
let friend = null;               // { total, bands } from a friend's link, for today's round
let phase = 'landing';           // landing, guess, reveal, result
let index = 0;                   // which place is on screen
let pin = null;                  // the guess not yet confirmed
let dragging = null;             // the pin's offset from the finger while it is dragged
let shown = null;                // the answer on screen: { place, pick, info, path, progress }
let globe = null, satellite = null, mapTrouble = null;

const total = () => picks.reduce((sum, pick) => sum + pick.points, 0);

// MARK: The pin (Starburst.pin in DesignSystem/Shapes.swift)

function starburst(points, colour, dot) {
  const half = points / 2, backing = 2, r = half - backing, width = 0.092 * r;
  let rays = '';
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    rays += `M${(half + c * 0.52 * r).toFixed(2)} ${(half + s * 0.52 * r).toFixed(2)}L${(half + c * 0.955 * r).toFixed(2)} ${(half + s * 0.955 * r).toFixed(2)}`;
  }
  return `<svg viewBox="0 0 ${points} ${points}" aria-hidden="true"><path d="${rays}" fill="none" stroke="${LOOK.card}" stroke-width="${(width + backing * 2).toFixed(2)}" stroke-linecap="round"/>`
    + `<circle cx="${half}" cy="${half}" r="${(0.36 * r + backing).toFixed(2)}" fill="${LOOK.card}"/>`
    + `<path d="${rays}" fill="none" stroke="${colour}" stroke-width="${width.toFixed(2)}" stroke-linecap="round"/>`
    + `<circle cx="${half}" cy="${half}" r="${(0.36 * r).toFixed(2)}" fill="${colour}"/>`
    + (dot ? `<circle cx="${half}" cy="${half}" r="5" fill="${LOOK.paper}"/>` : '') + '</svg>';
}

// MARK: Screens

function go(screen) {
  document.body.dataset.screen = screen;
  window.scrollTo(0, 0);
  if (screen === 'round' && globe) { globe.resize(); layoutMap(); globe.invalidate(); }
}

function colourBlocks(element, bands) {
  Array.from(element.children).forEach((cell, n) => { cell.className = 'b' + bands[n]; });
}

function showLanding() {
  phase = 'landing';
  const next = round.places[Math.min(picks.length, rules.RULES.places - 1)];
  $('landing-eyebrow').textContent = (round.number ? `No. ${round.number} · ` : '') + rules.dateWords(round.date);
  $('landing-l1').textContent = friend ? `${rules.number(friend.total)} to beat.` : 'Where on Earth';
  $('landing-l2').textContent = friend ? 'Your turn.' : `is ${next.name}?`;
  $('landing-body').textContent = friend ? WORDS.friendBody : WORDS.landingBody;
  $('landing-title').classList.remove('pending');
  $('friend-card').hidden = !friend;
  if (friend) {
    $('friend-total').textContent = rules.number(friend.total);
    colourBlocks($('friend-blocks'), friend.bands);
    $('friend-card').setAttribute('aria-label', `A friend scored ${rules.number(friend.total)} today. You have not played yet.`);
  }
  $('already').hidden = !canHaveApp;
  $('open-app').href = SETTINGS.openApp;
  $('play').disabled = !!mapTrouble;
  if (mapTrouble) trouble(mapTrouble);
  go('landing');
}

function trouble(words, again) {
  $('trouble').textContent = words;
  $('trouble').hidden = false;
  if (again) {
    $('play-t').textContent = 'Try again'; $('play-s').textContent = '';
    $('play').disabled = false;
    $('play').onclick = () => window.location.reload();
  }
}

// MARK: The map

function startMap() {
  if (globe || mapTrouble) return;
  try {
    globe = new Globe($('map'));
  } catch (error) {
    mapTrouble = 'This browser cannot draw the map. Try it in Safari or Chrome.';
    return;
  }
  satellite = new Satellite(globe, $('apple'), { token: SETTINGS.mapToken });
  globe.onFrame = paint;
  attachTouch($('touch'), globe, { onTap: tapped, pinGrab: grabsPin, onPinDrag: dragPin });
  globe.start().catch(() => {
    $('map-trouble').textContent = 'The map did not load. Check your connection, then reload the page.';
    $('map-trouble').hidden = false;
  });
  new ResizeObserver(() => { if (phase === 'guess' || phase === 'reveal') { layoutMap(); if (phase === 'reveal') frameAnswer(0); } }).observe($('round'));
}

// Apple's logo and its Legal link sit at the foot of the imagery. The map is told how much of its foot the page's
// own controls cover, so the two stay in view above them.
function layoutMap() {
  if (!satellite) return;
  const height = $('round').clientHeight;
  const cover = phase === 'reveal' ? $('sheet').offsetHeight : height - $('foot').offsetTop + 4;
  satellite.setPadding({ bottom: Math.max(0, Math.round(cover)) });
}

function place(element, x, y) { element.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; }

let grainNow = -1, holeNow = '';

// Called after each drawing of the globe: puts everything that sits on the map where the map now is.
function paint() {
  if (!globe) return;
  const g = globe.geometry();
  if (g.zoom >= 2.5) satellite.want();
  satellite.place(g);

  // The paper grain steps back as the map zooms in (GrainQuiet), and is never laid over Apple's imagery.
  const grain = Math.round(0.45 * (1 - grainLift(g.zoom)) * (1 - globe.shown) * 200) / 200;
  if (grain !== grainNow) { grainNow = grain; $('map-grain').style.opacity = grain; $('map-grain').style.display = grain < 0.01 ? 'none' : ''; }

  // Where Apple's logo and Legal link show, touches are left to Apple's map.
  let hole = '';
  if (globe.shown > 0.05) {
    const c = satellite.legalCorner, x1 = c.x + c.width, y1 = c.y + c.height;
    hole = `polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,${c.x}px ${c.y}px,${x1}px ${c.y}px,${x1}px ${y1}px,${c.x}px ${y1}px,${c.x}px ${c.y}px)`;
  }
  if (hole !== holeNow) { holeNow = hole; $('touch').style.clipPath = hole; }

  const pinElement = $('pin');
  if (phase === 'guess') {
    const at = pin ? globe.project(pin.lon, pin.lat, g) : null;
    pinElement.hidden = !(at && at.visible);
    if (at && at.visible) place(pinElement, at.x, at.y);
  } else if (phase === 'reveal' && shown) {
    paintAnswer(g);
  }
}

// The guess, the true place, the dotted line between them and its labels (RevealOverlay in PlayOverlay.swift).
function paintAnswer(g) {
  const { place: truth, pick, info, path, progress } = shown;
  const width = g.W, sheetTop = g.H - $('sheet').offsetHeight;
  const guess = globe.project(pick.lon, pick.lat, g), answer = globe.project(truth.lon, truth.lat, g);

  let d = '';
  const seen = [];
  if (info.drawsLine && progress > 0) {
    const upto = progress * (path.length - 1);
    let pen = false;
    for (let i = 0; i <= Math.ceil(upto) && i < path.length; i++) {
      let point = path[i];
      if (i > upto) {                                   // the line's growing end, part-way along a step
        const from = path[i - 1], t = upto - (i - 1);
        point = { lon: from.lon + (((point.lon - from.lon + 540) % 360) - 180) * t, lat: from.lat + (point.lat - from.lat) * t };
      }
      const s = globe.project(point.lon, point.lat, g);
      if (!s.visible) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + s.x.toFixed(1) + ' ' + s.y.toFixed(1);
      pen = true; seen.push(s);
    }
  }
  $('line-under').setAttribute('d', d);
  $('line-ink').setAttribute('d', d);

  const pinElement = $('pin');
  pinElement.hidden = !guess.visible;
  if (guess.visible) place(pinElement, guess.x, guess.y);

  const out = progress > 0;
  $('answer').hidden = !(answer.visible && out);
  if (answer.visible) place($('answer'), answer.x, answer.y);

  // The name sits beside its dot, on the side away from the guess, so it is not on the line or the distance.
  const name = $('place-name');
  let nameBox = null;
  name.hidden = !(answer.visible && out);
  if (!name.hidden) {
    const w = name.offsetWidth, h = name.offsetHeight;
    const centre = Math.min(Math.max(answer.x, Math.min(70, width / 2)), Math.max(width - 70, width / 2));
    nameBox = { x: centre, y: answer.y + (guess.visible && guess.y > answer.y ? -32 : 32), w, h };
    place(name, nameBox.x - w / 2, nameBox.y - h / 2);
  }

  // The distance rides on the line, two fifths of the way along the part of it that is in the open.
  const chip = $('km-chip');
  const top = LOOK.revealClearTop + 30, bottom = sheetTop - 12;
  const open = seen.filter((s) => s.y > top && s.y < bottom && s.x > 10 && s.x < width - 10);
  const use = open.length ? open : seen;
  chip.hidden = !(use.length && out && info.drawsLine);
  if (!chip.hidden) {
    chip.textContent = progress >= 1 ? info.distanceText : rules.number(info.km * progress) + ' km';
    const mid = use[Math.floor(use.length * 2 / 5)];
    const w = chip.offsetWidth, h = chip.offsetHeight;
    // The app puts the distance up and to the right of the line. Where that would cover the pin, the place or its
    // name, the other sides of the line are tried; a near miss leaves the line no room at all, and the distance
    // then goes beyond the pin, on the side away from the name.
    const taken = [];
    if (guess.visible) taken.push({ x: guess.x, y: guess.y, w: LOOK.revealPinPoints + 6, h: LOOK.revealPinPoints + 6 });
    if (answer.visible) taken.push({ x: answer.x, y: answer.y, w: 30, h: 30 });
    if (nameBox) taken.push(nameBox);
    const clear = (at) => taken.every((box) => Math.abs(at.x - box.x) >= (w + box.w) / 2 || Math.abs(at.y - box.y) >= (h + box.h) / 2);
    const near = guess.visible && answer.visible && Math.hypot(guess.x - answer.x, guess.y - answer.y) < LOOK.nearMissPoints;
    const kept = (x, y) => ({ x: Math.min(Math.max(x, 60), width - 60), y });
    // Beside the middle of the line, straight out from it, above first.
    const half = use[Math.floor(use.length / 2)], from = use[0], to = use[use.length - 1];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    let nx = -(to.y - from.y) / length, ny = (to.x - from.x) / length;
    if (ny > 0) { nx = -nx; ny = -ny; }
    const reach = h / 2 + 12 + Math.abs(nx) * w / 2;
    const sides = [kept(mid.x + 26, mid.y - 16), kept(half.x + nx * reach, half.y + ny * reach), kept(half.x - nx * reach, half.y - ny * reach),
      kept(mid.x - 26, mid.y + 16), kept(mid.x + 26, mid.y + 16), kept(mid.x - 26, mid.y - 16)];
    const beyond = guess.visible ? kept(guess.x, guess.y + (answer.visible && guess.y < answer.y ? -32 : 32)) : sides[0];
    const at = near ? beyond : sides.find(clear) || sides[0];
    place(chip, at.x - w / 2, at.y - h / 2);
  }
}

// MARK: Guessing

function tapped(point) {
  if (phase !== 'guess') return;
  const at = globe.unproject(point.x, point.y);
  if (at) setPin(at);
}

function setPin(at) {
  pin = { lon: at.lon, lat: at.lat };
  $('confirm').disabled = false;
  $('hint').textContent = WORDS.hintPinned;
  paint();
}

function grabsPin(point) {
  if (phase !== 'guess' || !pin) return false;
  const at = globe.project(pin.lon, pin.lat);
  if (!at.visible || Math.hypot(at.x - point.x, at.y - point.y) > LOOK.pinGrabRadiusPoints) return false;
  dragging = { x: at.x - point.x, y: at.y - point.y };
  return true;
}

function dragPin(stage, point) {
  if (!dragging) return;
  if (stage === 'ended') { dragging = null; $('pin').classList.remove('lifted'); return; }
  if (stage === 'began') $('pin').classList.add('lifted');
  const at = globe.unproject(point.x + dragging.x, point.y + dragging.y);
  if (at) setPin(at);
}

function showPlace(i, first) {
  const next = round.places[i];
  index = i; phase = 'guess'; pin = null; shown = null; dragging = null;
  $('q-label').textContent = `Place ${i + 1} of ${rules.RULES.places} · City`;
  $('q-name').textContent = next.name;
  $('q-country').textContent = next.country;
  $('dots').setAttribute('aria-label', `Place ${i + 1} of ${rules.RULES.places}`);
  Array.from($('dots').children).forEach((dot, n) => { dot.className = n < i ? 'done' : n === i ? 'on' : ''; });
  $('pts').textContent = rules.number(total());
  $('hint').textContent = WORDS.hintEmpty;
  $('confirm').disabled = true;
  for (const id of ['sheet', 'answer', 'place-name', 'km-chip', 'pin']) $(id).hidden = true;
  for (const id of ['qcard', 'zoom', 'foot']) $(id).hidden = false;
  $('line-under').setAttribute('d', ''); $('line-ink').setAttribute('d', '');
  $('pin').className = 'pin';
  $('pin').innerHTML = starburst(LOOK.guessPinPoints, LOOK.tangerine, true);
  if (!globe) return;
  globe.showsRivers = false;
  layoutMap();
  // Back out to the whole globe for each new place, as the app does (TodayFlow.next).
  if (first) globe.jump({ ...CONFIG.home }, { x: 0, y: 0 });
  else globe.fly({ lon: globe.camera.lon, lat: globe.camera.lat, zoom: CONFIG.globeMinZoom }, { offset: { x: 0, y: 0 }, duration: reduceMotion() ? 0 : CONFIG.durationSlow });
  paint();
}

// MARK: The answer

function confirm() {
  if (phase !== 'guess' || !pin) return;
  const truth = round.places[index];
  const info = rules.reveal(pin, truth, round.decayKm);
  picks[index] = { lat: pin.lat, lon: pin.lon, km: info.km, points: info.points };
  keep({ date: round.date, picks });
  showAnswer(truth, picks[index], info, true);
}

function showAnswer(truth, pick, info, moving) {
  phase = 'reveal';
  shown = { place: truth, pick, info, path: Globe.greatCircle(pick, truth, LOOK.lineSteps), progress: 0 };
  $('pts').textContent = rules.number(total());
  $('r-label').textContent = `${truth.name}, ${truth.country}`;
  $('r-score').textContent = info.points;
  $('r-score').className = info.points >= rules.RULES.shareYellowMinPoints ? '' : 'low';
  $('r-km').textContent = info.distanceText;
  $('r-dir').textContent = info.directionText;
  $('r-where-block').hidden = !truth.where;
  $('r-where').textContent = truth.where || '';
  $('r-rem-block').hidden = !truth.remember;
  $('r-rem-label').textContent = `Remember ${truth.countryInSentence}`;
  $('r-rem').textContent = truth.remember || '';
  $('next-t').textContent = index === rules.RULES.places - 1 ? 'See your score' : 'Next place';
  $('place-name').textContent = truth.name;
  for (const id of ['qcard', 'zoom', 'foot']) $(id).hidden = true;
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  $('pin').className = 'pin small';
  $('pin').innerHTML = starburst(LOOK.revealPinPoints, LOOK.tangerine, false);
  if (!globe) return;
  globe.showsRivers = true;
  layoutMap();
  const seconds = moving && !reduceMotion() ? CONFIG.durationSlow : 0;
  frameAnswer(seconds);
  drawLine(seconds);
}

// Frames the guess and the answer in the part of the screen the sheet leaves free (TodayFlow.frameReveal).
function frameAnswer(seconds) {
  if (!shown || !globe) return;
  const width = globe.size.width, height = globe.size.height, sheet = $('sheet').offsetHeight;
  const top = Math.min(LOOK.revealClearTop, height * 0.2);
  const clear = { x: 0, y: top, width, height: Math.max(height - sheet - top, height * 0.15) };
  const framing = globe.revealFraming(shown.pick, shown.place, clear);
  globe.fly(framing.camera, { offset: framing.offset, duration: seconds });
}

// The line draws from the pin to the place once the map has come to rest, the distance counting up with it.
function drawLine(after) {
  const mine = shown;
  if (reduceMotion() || after === 0) { mine.progress = 1; paint(); return; }
  const start = performance.now() + after * 1000;
  const step = (now) => {
    if (shown !== mine) return;
    mine.progress = Math.max(0, Math.min(1, (now - start) / (LOOK.revealLineSeconds * 1000)));
    paint();
    if (mine.progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function next() {
  if (phase !== 'reveal') return;
  if (index >= rules.RULES.places - 1) finish(); else showPlace(index + 1, false);
}

// MARK: The score

function finish() {
  const before = read();
  // For the day's tally: was the round before this one finished in this browser too?
  const owed = { date: round.date, back: before.last === rules.dayBefore(round.date) };
  if (before.last !== round.date) keep({ last: round.date, owed });
  showResult();
  settleTally();
}

// Sends the day's one anonymous mark, and again on a later visit the same day if it did not get through.
async function settleTally() {
  const owed = read().owed;
  if (!owed || !round) return;
  if (owed.date !== round.date) { keep({ owed: null }); return; }
  if (await tally(owed.date, owed.back)) keep({ owed: null });
}

let ticking = 0;
function showCountdown() {
  const left = round.closesAt - (Date.now() + round.skew);
  if (left > 0) { $('countdown-label').textContent = 'Next round in'; $('countdown').textContent = rules.countdown(left); return; }
  clearInterval(ticking);
  $('countdown-label').textContent = 'The next round';
  $('countdown').innerHTML = '';
  const link = document.createElement('a');
  link.href = window.location.pathname; link.textContent = 'is open';
  $('countdown').appendChild(link);
}

function showResult() {
  phase = 'result';
  const sum = total(), bands = picks.map((pick) => rules.band(pick.points));
  $('result-eyebrow').textContent = `${round.number ? `No. ${round.number} · ` : ''}${rules.dateWords(round.date)} · Your round`;
  $('total').textContent = rules.number(sum);
  colourBlocks($('total-blocks'), bands);
  $('total-vs').hidden = !friend;
  if (friend) $('total-vs').textContent = rules.versus(sum, friend.total);

  // The invitation where the app can be had; where it cannot, the reason to come back.
  $('result-title').textContent = canHaveApp ? WORDS.scoreHeadline : WORDS.elsewhereHeadline;
  $('res-body').textContent = canHaveApp ? WORDS.scoreBody : WORDS.elsewhereBody;
  $('get').hidden = !canHaveApp;
  $('get').href = SETTINGS.appStore;
  $('share').hidden = !canHaveApp;
  $('share-main').hidden = canHaveApp;
  $('share-main-s').textContent = SETTINGS.share === 'card-and-link' ? 'A picture and a link to today’s round' : 'A picture of your score';
  $('after').classList.toggle('stack', !canHaveApp);

  const rows = $('rows');
  rows.textContent = '';
  round.places.forEach((spot, n) => {
    const row = document.createElement('li');
    row.innerHTML = '<span><span class="pn"></span><span class="pc"></span></span><span class="bar"><i></i></span><span class="sc"></span>';
    row.querySelector('.pn').textContent = spot.name;
    row.querySelector('.pc').textContent = spot.country;
    row.querySelector('.bar i').style.width = (picks[n].points / rules.RULES.maxPointsPerPlace * 100) + '%';
    row.querySelector('.sc').textContent = picks[n].points;
    rows.appendChild(row);
  });
  clearInterval(ticking);
  showCountdown();
  ticking = setInterval(showCountdown, 20000);
  go('result');
}

// MARK: Sharing

function score() { return { date: round.date, roundNumber: round.number, total: total(), bands: picks.map((pick) => rules.band(pick.points)) }; }

async function openShare() {
  const mine = score(), way = shareWay(), withLink = SETTINGS.share === 'card-and-link';
  $('scard').setAttribute('aria-label', `Point B, ${rules.dateWords(mine.date)}. ${rules.number(mine.total)} of 1,000.`);
  $('share-link').hidden = !(withLink && way === 'sheet');
  $('share-note').textContent = withLink
    ? 'No place names, so it never spoils the round. A friend who taps the link sees your score and plays the same five.'
    : 'No place names, so it never spoils the round.';
  $('share-t').textContent = way === 'sheet' ? 'Send to a chat' : way === 'link' ? 'Send the link' : 'Copy the link';
  $('share-s').textContent = way === 'copy' ? 'To paste into a chat' : 'Opens the share sheet';
  $('veil').hidden = false;
  await drawCard($('scard'), mine);
  $('share-send').focus();
}

async function sendShare() {
  const outcome = await send($('scard'), score());
  if (outcome === 'copied') $('share-s').textContent = 'Link copied';
  else if (outcome === 'failed') $('share-s').textContent = 'That did not work. Try again.';
  else if (outcome === 'sent') $('veil').hidden = true;
}

// MARK: Starting

function wire() {
  $('play').onclick = () => {
    if (!round || mapTrouble) return;
    go('round');
    showPlace(Math.min(picks.length, rules.RULES.places - 1), true);
  };
  $('confirm').addEventListener('click', confirm);
  $('next').addEventListener('click', next);
  $('zin').addEventListener('click', () => globe && globe.zoomBy(CONFIG.globeButtonZoomFactor, reduceMotion()));
  $('zout').addEventListener('click', () => globe && globe.zoomBy(1 / CONFIG.globeButtonZoomFactor, reduceMotion()));
  $('share').addEventListener('click', openShare);
  $('share-main').addEventListener('click', openShare);
  $('share-close').addEventListener('click', () => { $('veil').hidden = true; });
  $('share-send').addEventListener('click', sendShare);
  $('veil').addEventListener('click', (event) => { if (event.target === $('veil')) $('veil').hidden = true; });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') $('veil').hidden = true; });
  // The page itself is never pinched or double-tapped larger while the map is up: those belong to the map.
  for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (event) => { if (phase === 'guess' || phase === 'reveal') event.preventDefault(); }, { passive: false });
}

async function start() {
  wire();
  startMap();
  const link = rules.readShareQuery(window.location.search);
  try {
    const placeData = await loadPlaces();
    round = await loadRound(placeData);
  } catch (error) {
    trouble('Today’s round did not load. Check your connection, then try again.', true);
    return;
  }
  const before = read();
  if (before.date !== round.date) keep({ date: round.date, picks: [], friend: null });
  if (link && link.date === round.date) keep({ friend: { total: link.total, bands: link.bands } });
  const now = read();
  picks = Array.isArray(now.picks) ? now.picks.slice(0, rules.RULES.places).filter((pick) => pick && Number.isFinite(pick.points)) : [];
  friend = now.friend || null;
  if (picks.length >= rules.RULES.places) {
    // Already played today: straight to the score, and the day's tally is sent if it has not been.
    showResult();
    settleTally();
  } else {
    showLanding();
  }
}

start();

// A seam for the tests that drive this page from outside (nothing on the site sets it): the map's own model, so a
// test can turn the globe to a place without fingers. It gives nothing a visitor's own browser console does not.
if (typeof window.__pointBTest === 'function') window.__pointBTest({ globe: () => globe, satellite: () => satellite });
