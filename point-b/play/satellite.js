// Apple's satellite imagery under the globe: the web's stand-in for PointB/Globe/SatelliteImagery.swift.
//
// In the app the imagery is pictures the globe wears. A browser gets it only as Apple's own flat map (MapKit JS), so
// that map sits under the globe's canvas, shows nothing but imagery (the Satellite type has no roads or names), takes
// no touches of its own, and is put exactly where the globe's own flat projection says, every frame. Paint only: taps
// and scores never read it.
//
// Apple's terms for the map (Developer Program License Agreement, Attachment 6) shape two things here: the Apple Maps
// logo and the Legal link are never covered (the map is padded so they clear the page's own controls, and the touch
// layer leaves them reachable), and no imagery is ever copied out of the map (nothing here reads its pixels).

const TAU = Math.PI * 2;
const SCRIPT = 'https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js';

export class Satellite {
  // `host` is an empty element under the globe's canvas, the same size as the globe's container.
  constructor(globe, host, { token, onChange } = {}) {
    this.globe = globe; this.host = host; this.token = token; this.onChange = onChange;
    this.state = 'idle';                 // idle, loading, ready, failed
    this.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    this.map = null; this.last = ''; this.showing = false;
    host.style.visibility = 'hidden';
  }

  // Starts loading Apple's map. Safe to call often; it loads once.
  want() {
    if (this.state !== 'idle' || !this.token) return;
    this.state = 'loading';
    const name = '__pointBMapKit' + Math.random().toString(36).slice(2);
    window[name] = () => {
      delete window[name];
      try { this.begin(); } catch (error) { this.fail(error); }
    };
    const script = document.createElement('script');
    script.src = SCRIPT; script.async = true; script.crossOrigin = 'anonymous';
    script.dataset.callback = name; script.dataset.libraries = 'map'; script.dataset.token = this.token;
    script.onerror = () => this.fail(new Error('Apple’s map did not load'));
    document.head.appendChild(script);
  }

  begin() {
    const mapkit = window.mapkit;
    // A token Apple refuses (the wrong site, or withdrawn) is reported here; the globe then simply stays a globe.
    mapkit.addEventListener('error', (event) => this.fail(new Error('Apple’s map: ' + (event && event.status))));
    const P = this.padding;
    this.map = new mapkit.Map(this.host, {
      mapType: mapkit.Map.MapTypes.Satellite,
      showsCompass: mapkit.FeatureVisibility.Hidden, showsScale: mapkit.FeatureVisibility.Hidden,
      showsZoomControl: false, showsMapTypeControl: false, showsUserLocationControl: false, showsPointsOfInterest: false,
      isRotationEnabled: false, isScrollEnabled: false, isZoomEnabled: false,
      padding: new mapkit.Padding(P.top, P.right, P.bottom, P.left),
    });
    this.state = 'ready';
    this.globe.flatReady = true;
    this.globe.invalidate();
    if (this.onChange) this.onChange(this);
  }

  fail(error) {
    if (this.state === 'failed') return;
    console.warn(String(error && error.message || error));
    this.state = 'failed';
    this.globe.flatReady = false; this.globe.imageryFade = 0;
    this.host.style.visibility = 'hidden';
    this.globe.invalidate();
    if (this.onChange) this.onChange(this);
  }

  // Room kept clear at the map's edges, in points: Apple's logo and Legal link sit inside it, above the page's controls.
  setPadding(padding) {
    this.padding = { ...this.padding, ...padding };
    if (this.map) { const P = this.padding; this.map.padding = new window.mapkit.Padding(P.top, P.right, P.bottom, P.left); this.last = ''; }
  }

  // Where Apple's logo and Legal link are, in the container's points: the touch layer leaves this corner to the map.
  get legalCorner() {
    const P = this.padding, H = this.globe.size.height;
    return { x: P.left, y: H - P.bottom - 34, width: 112, height: 34 };
  }

  // Puts the map where the globe's flat projection is. Called after each drawing of the globe, with its geometry.
  place(g) {
    if (this.state !== 'ready') return;
    // From well before any imagery shows, so the pictures for the place are already there when it does.
    const near = g.flat > 0.3;
    if (near !== this.showing) { this.showing = near; this.host.style.visibility = near ? 'visible' : 'hidden'; }
    if (!near) return;
    const P = this.padding, world = TAU * g.R * g.cos0;      // the whole world's width at this zoom, in points
    let x = (g.lon0 + Math.PI) / TAU - (g.cx - P.left) / world;
    x -= Math.floor(x);
    const y = 0.5 - g.m0 / TAU - (g.cy - P.top) / world;
    const w = (g.W - P.left - P.right) / world, h = (g.H - P.top - P.bottom) / world;
    const key = [x, y, w, h].join();
    if (key !== this.last) {
      this.last = key;
      this.map.visibleMapRect = new window.mapkit.MapRect(x, y, w, h);
    }
    if (!this.fading && this.globe.imageryFade < 1) this.fadeIn();
  }

  // The imagery comes in over a moment, a little after the map is first put in place, so its first pictures have arrived.
  fadeIn() {
    this.fading = true;
    const start = performance.now() + 700, length = 350;
    const step = () => {
      if (this.state !== 'ready') return;
      const t = Math.max(0, Math.min(1, (performance.now() - start) / length));
      this.globe.imageryFade = t * t * (3 - 2 * t);
      this.globe.invalidate();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}
