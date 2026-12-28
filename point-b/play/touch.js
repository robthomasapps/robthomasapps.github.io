// Fingers on the globe: the web's GlobeTouchLayer (PointB/Globe/GlobeView.swift). One finger turns the globe or drags
// the pin, two zoom about the spot between them, a tap is passed on, and a mouse wheel or trackpad zooms about the pointer.

const TAP_SLOP = 8;              // points a finger may wander and still be a tap
const TAP_SECONDS = 0.6;

export function attachTouch(layer, globe, { onTap, pinGrab, onPinDrag, onHandle } = {}) {
  layer.style.touchAction = 'none';
  const fingers = new Map();
  let mode = null;               // 'wait' (down, not yet moved), 'pan', 'pin', 'pinch'
  let down = null, last = null, trail = [], gap = 0, wheelTimer = 0;

  const place = (event) => {
    const box = globe.container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const middle = () => {
    const [a, b] = [...fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  layer.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const p = place(event);
    fingers.set(event.pointerId, p);
    try { layer.setPointerCapture(event.pointerId); } catch { /* a pointer that has already gone */ }
    if (fingers.size === 1) {
      down = { ...p, time: performance.now() };
      last = p; trail = [{ ...p, time: performance.now() }];
      if (pinGrab && pinGrab(p)) { mode = 'pin'; if (onPinDrag) { onPinDrag('began', p); onPinDrag('moved', p); } }
      else mode = 'wait';
    } else if (fingers.size === 2) {
      if (mode === 'pin' && onPinDrag) onPinDrag('ended', p);
      if (mode !== 'pan' && mode !== 'pinch') { globe.beginTouch(); if (onHandle) onHandle(); }
      mode = 'pinch';
      const m = middle();
      last = m; gap = m.gap;
    }
    event.preventDefault();
  });

  layer.addEventListener('pointermove', (event) => {
    if (!fingers.has(event.pointerId)) return;
    const p = place(event);
    fingers.set(event.pointerId, p);
    if (mode === 'pin') { if (onPinDrag) onPinDrag('moved', p); return; }
    if (mode === 'pinch' && fingers.size >= 2) {
      const m = middle();
      globe.pan(m.x - last.x, m.y - last.y);
      if (gap > 0 && m.gap > 0) globe.pinch(m.gap / gap, m.x, m.y);
      last = m; gap = m.gap;
      return;
    }
    if (mode === 'wait' && Math.hypot(p.x - down.x, p.y - down.y) > TAP_SLOP) {
      mode = 'pan'; last = p;
      globe.beginTouch();
      if (onHandle) onHandle();
      return;
    }
    if (mode === 'pan') {
      globe.pan(p.x - last.x, p.y - last.y);
      last = p;
      const now = performance.now();
      trail.push({ ...p, time: now });
      while (trail.length > 2 && now - trail[0].time > 120) trail.shift();
    }
  });

  const lift = (event) => {
    if (!fingers.has(event.pointerId)) return;
    const p = place(event);
    fingers.delete(event.pointerId);
    if (mode === 'pin') { if (onPinDrag) onPinDrag('ended', p); mode = null; return; }
    if (mode === 'wait') {
      mode = null;
      if (event.type === 'pointerup' && (performance.now() - down.time) / 1000 < TAP_SECONDS && onTap) onTap(p);
      return;
    }
    if (mode === 'pinch') {
      if (fingers.size === 1) { mode = 'pan'; last = [...fingers.values()][0]; trail = [{ ...last, time: performance.now() }]; }
      else if (fingers.size === 0) { mode = null; globe.endTouch(); }
      return;
    }
    if (mode === 'pan' && fingers.size === 0) {
      mode = null;
      let vx = 0, vy = 0;
      const first = trail[0], end = trail[trail.length - 1];
      if (event.type === 'pointerup' && trail.length > 1 && end.time > first.time && performance.now() - end.time < 80) {
        vx = (end.x - first.x) / ((end.time - first.time) / 1000); vy = (end.y - first.y) / ((end.time - first.time) / 1000);
      }
      globe.endTouch(vx, vy);
    }
  };
  layer.addEventListener('pointerup', lift);
  layer.addEventListener('pointercancel', lift);

  layer.addEventListener('wheel', (event) => {
    event.preventDefault();
    const p = place(event);
    if (!globe.touching) { globe.beginTouch(); if (onHandle) onHandle(); }
    globe.pinch(Math.exp(-event.deltaY * (event.ctrlKey ? 0.012 : 0.0018)), p.x, p.y);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => globe.endTouch(), 160);
  }, { passive: false });
}
