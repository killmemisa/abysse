/* Abysse — space scene engine of the accepted Orbita mockup, as a module. */
/* Abysse — space scene engine. WebGL2, no dependencies.
   One continuous world: sky, layered stars, nebula clouds and dust at real depths, the planet
   with its atmosphere, routes and markers. Pages are camera shots; transitions are camera moves.
   Pointer parallax orbits the camera around the planet while the planet and its light stay put,
   so near and far layers separate and the globe visibly turns — depth, not a sliding picture. */
import { ORBITA_GEO } from './geo-data.js'

// The body keeps the mockup's indentation so it can be compared with its source line by line.

  const DEG = Math.PI / 180;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const ease = {
    inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    out: (t) => 1 - Math.pow(1 - t, 3),
    in: (t) => t * t * t,
  };

  // ---------- vectors ----------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  function geoPoint(lat, lon) {
    const la = lat * DEG, lo = lon * DEG;
    return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)];
  }
  function toLatLon(p) {
    return { lat: Math.asin(clamp(p[1], -1, 1)) / DEG, lon: Math.atan2(-p[2], p[0]) / DEG };
  }
  const angleBetween = (a, b) => Math.acos(clamp(dot(a, b), -1, 1));
  function midpoint(a, b) {
    const m = add(a, b);
    return len(m) < 1e-6 ? norm(cross(a, [0, 1, 0])) : norm(m);
  }
  const wrap180 = (x) => ((((x + 180) % 360) + 360) % 360) - 180;

  function hexToLinear(hex) {
    const v = parseInt(hex.replace('#', ''), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) => {
      const s = x / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
  }
  const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

  // Critically damped spring with the exact solution, stable for any frame time.
  class Spring {
    constructor(value, omega = 4) { this.value = value; this.target = value; this.velocity = 0; this.omega = omega; }
    step(dt) {
      const w = this.omega, x = this.value - this.target, v = this.velocity, e = Math.exp(-w * dt);
      this.value = this.target + (x + (v + w * x) * dt) * e;
      this.velocity = (v - (v + w * x) * w * dt) * e;
    }
    snap(v = this.target) { this.value = this.target = v; this.velocity = 0; }
  }

  // ---------- geo decoding ----------
  function decodeRings(str, alphabet) {
    const map = new Int16Array(128).fill(-1);
    for (let i = 0; i < alphabet.length; i++) map[alphabet.charCodeAt(i)] = i;
    let pos = 0;
    const read = () => {
      let result = 0, shift = 1, c;
      do { c = map[str.charCodeAt(pos++)]; result += (c & 31) * shift; shift *= 32; } while (c & 32);
      return result % 2 ? -(result + 1) / 2 : result / 2;
    };
    const rings = [];
    while (pos < str.length) {
      const n = read();
      const ring = new Float32Array(n * 2);
      let x = 0, y = 0;
      for (let i = 0; i < n; i++) { x += read(); y += read(); ring[i * 2] = x; ring[i * 2 + 1] = y; }
      rings.push(ring);
    }
    return rings;
  }
  function ringsToPath(rings, scale) {
    const path = new Path2D();
    for (const ring of rings) {
      path.moveTo(ring[0] * scale, ring[1] * scale);
      for (let i = 2; i < ring.length; i += 2) path.lineTo(ring[i] * scale, ring[i + 1] * scale);
      path.closePath();
    }
    return path;
  }

  // ---------- GLSL ----------
  const HEADER = `#version 300 es
precision highp float;
precision highp int;
`;
  const FULLSCREEN_VS = `#version 300 es
void main(){
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;
  const CAMERA = `
uniform vec2 uRes;
uniform vec3 uCamPos, uCamR, uCamU, uCamF;
uniform vec2 uTan;
// The space lens: the background is scaled about a point (the planet, in NDC) by a factor that
// lags behind the planet's size; nearer layers take more of it, so the scaling has depth.
// (0, 0, 1) leaves the view as it is; the planet and what sits on it always get that.
uniform vec3 uLens;
float lensK(float z){ return uLens.z > 0.0 ? pow(uLens.z, mix(1.35, 0.8, smoothstep(15.0, 90.0, z))) : 1.0; }
vec3 viewRay(vec2 frag){
  vec2 ndc = frag / uRes * 2.0 - 1.0;
  ndc = uLens.xy + (ndc - uLens.xy) / lensK(1e4);
  return normalize(uCamF + uCamR * ndc.x * uTan.x + uCamU * ndc.y * uTan.y);
}
vec4 projectWorld(vec3 P){
  vec3 rel = P - uCamPos;
  float z = dot(rel, uCamF);
  vec2 xy = vec2(dot(rel, uCamR) / uTan.x, dot(rel, uCamU) / uTan.y);
  xy = uLens.xy * z + (xy - uLens.xy * z) * lensK(z);
  return vec4(xy, 0.0, z);
}
`;
  const NOISE = `
float hash13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float gnoise(vec3 p){
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash33(i) * 2.0 - 1.0, f);
  float b = dot(hash33(i + vec3(1,0,0)) * 2.0 - 1.0, f - vec3(1,0,0));
  float c = dot(hash33(i + vec3(0,1,0)) * 2.0 - 1.0, f - vec3(0,1,0));
  float d = dot(hash33(i + vec3(1,1,0)) * 2.0 - 1.0, f - vec3(1,1,0));
  float e = dot(hash33(i + vec3(0,0,1)) * 2.0 - 1.0, f - vec3(0,0,1));
  float g = dot(hash33(i + vec3(1,0,1)) * 2.0 - 1.0, f - vec3(1,0,1));
  float h = dot(hash33(i + vec3(0,1,1)) * 2.0 - 1.0, f - vec3(0,1,1));
  float k = dot(hash33(i + vec3(1,1,1)) * 2.0 - 1.0, f - vec3(1,1,1));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}
float fbm(vec3 p, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++){ if (i >= oct) break; s += a * gnoise(p); p = p * 2.03 + vec3(3.1, 1.7, 4.3); a *= 0.5; }
  return s;
}
`;

  // Six-fold frost for the glass: a fern-like arm along each sixth of a turn, with barbs that leave
  // it at sixty degrees and grow shorter towards its tip. p is in units of the arm's length.
  const FERN = `
float fern(vec2 p){
  float r = length(p);
  if (r > 1.0) return 0.0;
  float a = mod(atan(p.y, p.x), 1.0471976) - 0.5235988;
  vec2 q = r * vec2(cos(a), abs(sin(a)));
  float w0 = 0.035 * (1.0 - 0.55 * q.x);
  float stem = 1.0 - smoothstep(w0 * 0.45, w0, q.y);
  // the barb that passes nearest: it leaves the stem at x0
  float x0 = floor((q.x - q.y * 0.57735) / 0.14 + 0.5) * 0.14;
  vec2 v = q - vec2(x0, 0.0);
  float along = v.x * 0.5 + v.y * 0.8660254, across = abs(v.x * 0.8660254 - v.y * 0.5);
  float len = 0.5 * (1.0 - x0) * step(0.1, x0);
  float barb = (1.0 - smoothstep(0.011, 0.024, across)) * step(0.0, along) * (1.0 - smoothstep(len * 0.8, len, along));
  return max(stem, barb) * (1.0 - smoothstep(0.92, 1.0, r));
}
`;

  const SKY_BAKE_FS = HEADER + NOISE + `
uniform int uFace;
uniform float uSize;
uniform vec3 uGal, uGalC, uNebA, uNebB;
out vec4 o;
vec3 faceDir(int face, vec2 st){
  float sc = st.x * 2.0 - 1.0, tc = st.y * 2.0 - 1.0;
  if (face == 0) return vec3(1.0, -tc, -sc);
  if (face == 1) return vec3(-1.0, -tc, sc);
  if (face == 2) return vec3(sc, 1.0, tc);
  if (face == 3) return vec3(sc, -1.0, -tc);
  if (face == 4) return vec3(sc, -tc, 1.0);
  return vec3(-sc, -tc, -1.0);
}
float angDist(vec3 a, vec3 b){ return acos(clamp(dot(a, b), -1.0, 1.0)); }
void main(){
  vec3 d = normalize(faceDir(uFace, gl_FragCoord.xy / uSize));
  vec3 warp = vec3(fbm(d * 1.6 + 1.0, 3), fbm(d * 1.6 + 7.0, 3), fbm(d * 1.6 + 13.0, 3));
  vec3 w = d * 2.4 + warp * 0.95;
  float gz = dot(d, uGal);
  float width = 0.15 + 0.06 * fbm(d * 2.2 + 5.0, 2);
  float band = exp(-gz * gz / (2.0 * width * width));
  float core = exp(-pow(angDist(d, uGalC), 2.0) / (2.0 * 0.6 * 0.6));
  float cloud = 0.5 + fbm(w * 1.5, 5);
  float mw = band * (0.18 + 0.95 * smoothstep(0.3, 0.92, cloud)) * (0.5 + 0.9 * core);
  float ridge = 1.0 - abs(fbm(w * 2.2 + 20.0, 4) * 1.9);
  ridge = ridge * ridge * ridge;
  float lane = exp(-pow(gz + 0.02 * gnoise(d * 6.0), 2.0) / (2.0 * 0.065 * 0.065));
  float dust = smoothstep(0.32, 0.86, ridge) * lane * (0.45 + 0.55 * core);
  float grain = smoothstep(0.6, 0.98, 0.5 + fbm(d * 34.0, 2)) * band;
  vec3 q = d * 2.6 + warp * 1.4;
  float nebA = exp(-pow(angDist(d, uNebA), 2.0) / (2.0 * 0.36 * 0.36));
  float n1 = 0.5 + fbm(q, 5);
  float nA = nebA * smoothstep(0.38, 0.96, n1) * (0.55 + 0.45 * smoothstep(0.45, 1.0, 0.5 + fbm(q * 3.1 + 2.0, 3)));
  float nebB = exp(-pow(angDist(d, uNebB), 2.0) / (2.0 * 0.48 * 0.48));
  float n2 = 0.5 + fbm(q * 0.85 + 30.0, 4);
  float nB = nebB * smoothstep(0.42, 1.0, n2);
  o = vec4(clamp(nA, 0.0, 1.0), clamp(nB, 0.0, 1.0), clamp(mw + grain * 0.22, 0.0, 1.0), clamp(dust, 0.0, 1.0));
}`;

  // Height (ridged mountains in belts), population density, light glow and albedo detail.
  const SURFACE_BAKE_FS = HEADER + NOISE + `
uniform sampler2D uLand;
uniform vec2 uSize;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uSize;
  float lon = (uv.x - 0.5) * 6.2831853;
  float lat = (0.5 - uv.y) * 3.14159265;
  vec3 p = vec3(cos(lat) * cos(lon), sin(lat), -cos(lat) * sin(lon));
  vec4 land = textureLod(uLand, uv, 0.0);
  float lm = land.r;
  float base = fbm(p * 2.0 + 3.0, 6);
  float rid = 0.0, amp = 0.5, freq = 4.2, prev = 1.0;
  for (int i = 0; i < 7; i++){
    float n = 1.0 - abs(gnoise(p * freq + vec3(11.0 + float(i) * 7.1)));
    n *= n;
    rid += n * amp * prev;
    prev = clamp(n * 1.7, 0.0, 1.0);
    freq *= 2.07; amp *= 0.5;
  }
  float zone = smoothstep(0.40, 0.72, 0.5 + fbm(p * 1.4 + 8.0, 3));
  float h = clamp(0.3 + base * 0.42 + rid * (0.18 + 0.72 * zone), 0.0, 1.0);
  h *= smoothstep(0.1, 0.85, land.b);
  float v = clamp(0.5 + 0.5 * fbm(p * 3.4 + 21.0, 4) + 0.24 * fbm(p * 28.0 + 5.0, 3), 0.0, 1.0);
  float alat = abs(lat) / 0.0174533;
  float latF = smoothstep(71.0, 55.0, alat) * step(-56.0, lat / 0.0174533);
  float coastal = 1.0 - smoothstep(0.6, 0.98, land.b);
  float clusters = smoothstep(0.38, 0.8, 0.5 + fbm(p * 5.2 + 40.0, 5));
  float pop = lm * latF * clamp(0.05 + coastal * 0.5 + clusters * 0.85, 0.0, 1.0);
  float glow = pop * (clusters * 0.75 + coastal * 0.25);
  o = vec4(h, pop, glow, v);
}`;

  // Soft cloud shapes for the depth layer, eight variants in a 4×2 atlas.
  const CLOUD_BAKE_FS = HEADER + NOISE + `
out vec4 o;
void main(){
  vec2 px = gl_FragCoord.xy;
  vec2 cell = floor(px / 128.0);
  vec2 uv = fract(px / 128.0) * 2.0 - 1.0;
  float seed = cell.x + cell.y * 4.0;
  vec3 q = vec3(uv * 1.5, seed * 7.31);
  vec3 w = vec3(fbm(q + 3.0, 4), fbm(q + 9.0, 4), 0.0);
  float n = 0.5 + fbm(q + w * 1.4, 6);
  float r = length(uv);
  float dens = smoothstep(0.38, 0.95, n) * pow(clamp(1.0 - r / 0.92, 0.0, 1.0), 1.4);
  float fil = smoothstep(0.55, 0.95, 1.0 - abs(fbm(q * 2.3 + 17.0, 4) * 2.0)) * 0.6;
  o = vec4(clamp(dens * (0.7 + fil), 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

  // The crystal's clouds on the sphere, by longitude and latitude: masses (r), billows (g), strands
  // drawn out along the parallels (b) and fine grain (a). Stretched across the parallels, the way
  // winds draw clouds out, and warped so the masses swirl.
  const CRYSTAL_BAKE_FS = HEADER + NOISE + `
uniform vec2 uSize;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uSize;
  float lon = (uv.x - 0.5) * 6.2831853;
  float lat = (0.5 - uv.y) * 3.14159265;
  vec3 p = vec3(cos(lat) * cos(lon), sin(lat), -cos(lat) * sin(lon));
  vec3 z = vec3(1.0, 1.7, 1.0);
  vec3 w = vec3(fbm(p * 1.3 + 2.0, 3), fbm(p * 1.3 + 8.0, 3), fbm(p * 1.3 + 14.0, 3));
  float mass = 0.5 + 1.6 * fbm((p + w * 0.55) * z * 1.9, 5);
  float billow = 0.5 + 1.6 * fbm((p + w * 0.3) * z * 4.6 + 20.0, 4);
  float streak = 1.0 - abs(fbm((p + w * 0.12) * vec3(1.8, 8.0, 1.8) + 40.0, 2) * 2.0);
  float grain = 0.5 + 1.6 * fbm(p * 12.0 + 60.0, 3);
  o = clamp(vec4(mass, billow, streak * streak, grain), 0.0, 1.0);
}`;

  // Frost on the inside of the crystal's glass, on the sphere by longitude and latitude: snow-crystal
  // ferns over a thin rime.
  const FROST_BAKE_FS = HEADER + NOISE + FERN + `
uniform vec2 uSize;
out vec4 o;
// Ferns scattered over the sphere: one to a cell of a grid in space, in the cells the sphere passes
// through, and of those a share. Each lies flat on the sphere, turned its own way.
float ferns(vec3 p, float scale, float least, float span, float share, float seed){
  vec3 i = floor(p * scale);
  float f = 0.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    vec3 cell = i + vec3(float(x), float(y), float(z));
    vec3 h = hash33(cell + seed);
    if (abs(length(cell + h) - scale) > 0.7 || hash13(cell + seed + 4.0) > share) continue;
    vec3 c = normalize(cell + h);
    vec3 e1 = normalize(cross(c, vec3(0.31, 0.83, 0.46)));
    vec3 e2 = cross(c, e1);
    float ang = 6.2831853 * h.y, ca = cos(ang), sa = sin(ang);
    vec2 t = vec2(dot(p - c, e1), dot(p - c, e2)) / (least + span * h.x);
    f = max(f, fern(vec2(ca * t.x - sa * t.y, sa * t.x + ca * t.y)) * (0.55 + 0.45 * h.z));
  }
  return f;
}
void main(){
  vec2 uv = gl_FragCoord.xy / uSize;
  float lon = (uv.x - 0.5) * 6.2831853;
  float lat = (0.5 - uv.y) * 3.14159265;
  vec3 p = vec3(cos(lat) * cos(lon), sin(lat), -cos(lat) * sin(lon));
  // a slow bend, so that no stem is ruled straight
  vec3 q = normalize(p + 0.03 * vec3(gnoise(p * 5.0), gnoise(p * 5.0 + 7.0), gnoise(p * 5.0 + 13.0)));
  // large ferns, small ones between them, and a thin rime over all
  float f = max(ferns(q, 5.0, 0.1, 0.09, 0.45, 5.0), 0.6 * ferns(q, 11.0, 0.04, 0.035, 0.5, 31.0));
  float rime = 0.5 + 1.6 * fbm(p * 30.0, 3);
  o = vec4(clamp(f + 0.1 * rime, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

  // ---------- smoke: a small stable-fluids solver on the GPU ----------
  // Velocity (xy, cells/s) + heat (z). The smoke field stores where the gas at each pixel came from
  // (xy, cells) and how fresh it is (z): stirred gas is shown displaced, then fades back to the
  // untouched nebula instead of springing back.
  const SIM = HEADER + `
uniform vec2 uTexel;
out vec4 o;
`;
  const ADVECT_VEL_FS = SIM + `
uniform sampler2D uVel;
uniform float uDt, uDamp, uCool;
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec2 v = texture(uVel, uv).xy;
  vec4 a = texture(uVel, uv - v * uTexel * uDt);
  // the screen edge is open space, not a wall: flow fades out there instead of running along it
  float edge = smoothstep(0.0, 0.06, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  o = vec4(a.xy * uDamp * mix(0.9, 1.0, edge), a.z * uCool, 0.0);
}`;
  const SPLAT_FS = SIM + `
uniform sampler2D uVel;
uniform vec2 uA, uB, uRadius, uForce;
uniform float uHeat, uLimit;
void main(){
  vec2 p = gl_FragCoord.xy;
  vec4 v = texture(uVel, p * uTexel);
  vec2 ab = uB - uA;
  float t = clamp(dot(p - uA, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
  vec2 q = (p - (uA + ab * t)) / uRadius;
  float dist = dot(q, q);
  float w = dist < 1.0 ? (1.0 - dist) * (1.0 - dist) : 0.0;
  v.xy += uForce * w;
  v.z = min(1.0, v.z + w * uHeat);
  float sp = length(v.xy);
  if (sp > uLimit) v.xy *= uLimit / sp;
  o = v;
}`;
  const CURL_FS = SIM + `
uniform sampler2D uVel;
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  float L = texture(uVel, uv - vec2(uTexel.x, 0.0)).y, R = texture(uVel, uv + vec2(uTexel.x, 0.0)).y;
  float B = texture(uVel, uv - vec2(0.0, uTexel.y)).x, T = texture(uVel, uv + vec2(0.0, uTexel.y)).x;
  o = vec4(0.5 * ((R - L) - (T - B)), 0.0, 0.0, 1.0);
}`;
  const VORTICITY_FS = SIM + `
uniform sampler2D uVel, uCurl;
uniform float uDt, uCurlK, uBuoy, uLimit;
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  float L = texture(uCurl, uv - vec2(uTexel.x, 0.0)).x, R = texture(uCurl, uv + vec2(uTexel.x, 0.0)).x;
  float B = texture(uCurl, uv - vec2(0.0, uTexel.y)).x, T = texture(uCurl, uv + vec2(0.0, uTexel.y)).x;
  float C = texture(uCurl, uv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 1e-5;
  force *= uCurlK * C;
  force.y *= -1.0;
  vec4 v = texture(uVel, uv);
  v.xy += force * uDt;
  v.y += v.z * uBuoy * uDt;
  float sp = length(v.xy);
  if (sp > uLimit) v.xy *= uLimit / sp;
  o = v;
}`;
  const DIVERGENCE_FS = SIM + `
uniform sampler2D uVel;
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  // open boundaries: no reflecting walls at the screen edge (they made the gas trace the frame)
  float L = textureLod(uVel, uv - vec2(uTexel.x, 0.0), 0.0).x, R = textureLod(uVel, uv + vec2(uTexel.x, 0.0), 0.0).x;
  float B = textureLod(uVel, uv - vec2(0.0, uTexel.y), 0.0).y, T = textureLod(uVel, uv + vec2(0.0, uTexel.y), 0.0).y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;
  const PRESSURE_FS = SIM + `
uniform sampler2D uPressure, uDiv;
float P(vec2 q){ return (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) ? 0.0 : textureLod(uPressure, q, 0.0).x; }
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  float L = P(uv - vec2(uTexel.x, 0.0)), R = P(uv + vec2(uTexel.x, 0.0));
  float B = P(uv - vec2(0.0, uTexel.y)), T = P(uv + vec2(0.0, uTexel.y));
  o = vec4((L + R + B + T - texture(uDiv, uv).x) * 0.25, 0.0, 0.0, 1.0);
}`;
  const GRADIENT_FS = SIM + `
uniform sampler2D uPressure, uVel;
float P(vec2 q){ return (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) ? 0.0 : textureLod(uPressure, q, 0.0).x; }
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  float L = P(uv - vec2(uTexel.x, 0.0)), R = P(uv + vec2(uTexel.x, 0.0));
  float B = P(uv - vec2(0.0, uTexel.y)), T = P(uv + vec2(0.0, uTexel.y));
  vec4 v = texture(uVel, uv);
  v.xy -= 0.5 * vec2(R - L, T - B);
  o = v;
}`;
  const ADVECT_SMOKE_FS = SIM + `
uniform sampler2D uVel, uSmoke;
uniform float uDt, uStir, uRegen;
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec2 v = texture(uVel, uv).xy;
  vec4 s = texture(uSmoke, uv - v * uTexel * uDt);
  vec2 D = s.xy + v * uDt;
  float F = s.z * exp(-length(v) * uStir * uDt);
  F += (1.0 - F) * (1.0 - exp(-uDt * uRegen));
  D *= 1.0 - smoothstep(0.975, 0.999, F);
  o = vec4(D, F, 1.0);
}`;

  // Moves a screen-space field to where its layer (a sphere of radius uLayerR around the planet,
  // 0 = infinitely far) lands after the camera moved, scaling vectors by the local magnification.
  const REPROJECT_FS = SIM + `
uniform sampler2D uSrc;
uniform vec3 uCurPos, uCurR, uCurU, uCurF, uPrevPos, uPrevR, uPrevU, uPrevF;
uniform vec2 uCurTan, uPrevTan;
uniform vec3 uCurLens, uPrevLens;   // the space lens of both frames (see CAMERA)
uniform float uLayerR;
uniform vec4 uFresh;
float layerLens(vec3 lens, float z){ return lens.z > 0.0 ? pow(lens.z, mix(1.35, 0.8, smoothstep(15.0, 90.0, z))) : 1.0; }
vec2 prevUV(vec2 uv){
  vec2 ndc = uv * 2.0 - 1.0;
  // the layer's depth picks how much of the lens it takes, as in CAMERA
  float zc = uLayerR > 0.0 ? uLayerR + length(uCurPos) : 1e4, zp = uLayerR > 0.0 ? uLayerR + length(uPrevPos) : 1e4;
  ndc = uCurLens.xy + (ndc - uCurLens.xy) / layerLens(uCurLens, zc);
  vec3 d = normalize(uCurF + uCurR * ndc.x * uCurTan.x + uCurU * ndc.y * uCurTan.y);
  vec3 rel = d;
  if (uLayerR > 0.0){
    float b = dot(uCurPos, d), c = dot(uCurPos, uCurPos) - uLayerR * uLayerR;
    rel = uCurPos + d * (-b + sqrt(max(b * b - c, 0.0))) - uPrevPos;
  }
  float z = max(dot(rel, uPrevF), 1e-4);
  vec2 p = vec2(dot(rel, uPrevR) / (z * uPrevTan.x), dot(rel, uPrevU) / (z * uPrevTan.y));
  p = uPrevLens.xy + (p - uPrevLens.xy) * layerLens(uPrevLens, zp);
  return p * 0.5 + 0.5;
}
void main(){
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec2 p = prevUV(uv);
  // gas coming into view continues the edge of the old view and fades to untouched over a few
  // cells, instead of meeting it at a hard seam
  vec2 outside = max(max(-p, p - 1.0), vec2(0.0)) / uTexel;
  float keep = 1.0 - smoothstep(0.0, 6.0, max(outside.x, outside.y));
  vec2 px = prevUV(uv + vec2(uTexel.x, 0.0)), py = prevUV(uv + vec2(0.0, uTexel.y));
  float sx = clamp(length(px - p) / uTexel.x, 1e-3, 1e3), sy = clamp(length(py - p) / uTexel.y, 1e-3, 1e3);
  vec4 s = texture(uSrc, clamp(p, 0.5 * uTexel, 1.0 - 0.5 * uTexel));
  o = mix(uFresh, vec4(s.x / sx, s.y / sy, s.z, s.w), keep);
}`;

  // Signed distance to the 0.5 contour of a coverage mask, built by jump flooding (+ inside, in
  // land-map texels). A filtered distance field keeps contours smooth when the map is magnified,
  // where a filtered coverage mask turns into stairs.
  const SDF_SEED_FS = HEADER + `
uniform sampler2D uMask;
uniform ivec2 uSize;
out vec4 o;
float m(ivec2 p){ p.x = (p.x + uSize.x) % uSize.x; p.y = clamp(p.y, 0, uSize.y - 1); return texelFetch(uMask, p, 0).r - 0.5; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  float c = m(p), l = m(p + ivec2(-1, 0)), r = m(p + ivec2(1, 0)), b = m(p + ivec2(0, -1)), t = m(p + ivec2(0, 1));
  bool inside = c >= 0.0;
  bool edge = abs(c) < 0.47 || inside != (l >= 0.0) || inside != (r >= 0.0) || inside != (b >= 0.0) || inside != (t >= 0.0);
  if (!edge){ o = vec4(1e4, 1e4, 0.0, 1.0); return; }
  vec2 g = vec2(r - l, t - b) * 0.5;
  float gg = dot(g, g);
  o = vec4(gg > 1e-6 ? clamp(-c * g / gg, vec2(-1.0), vec2(1.0)) : vec2(0.0), 0.0, 1.0);
}`;
  const SDF_JFA_FS = HEADER + `
uniform sampler2D uSrc;
uniform ivec2 uSize;
uniform int uStep;
out vec4 o;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 best = texelFetch(uSrc, p, 0).xy;
  float bl = best.x > 9e3 ? 1e9 : dot(best, best);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    if (x == 0 && y == 0) continue;
    ivec2 off = ivec2(x, y) * uStep;
    ivec2 q = p + off;
    if (q.y < 0 || q.y >= uSize.y) continue;
    q.x = (q.x + uSize.x) % uSize.x;
    vec2 v = texelFetch(uSrc, q, 0).xy;
    if (v.x > 9e3) continue;
    vec2 cand = vec2(off) + v;
    float cl = dot(cand, cand);
    if (cl < bl){ bl = cl; best = cand; }
  }
  o = vec4(best, 0.0, 1.0);
}`;
  const SDF_FINAL_FS = HEADER + `
uniform sampler2D uSrc, uMask;
uniform float uMax, uUnit;
out vec4 o;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 v = texelFetch(uSrc, p, 0).xy;
  float d = v.x > 9e3 ? uMax : min(length(v), uMax);
  o = vec4((texelFetch(uMask, p, 0).r >= 0.5 ? d : -d) * uUnit, 0.0, 0.0, 1.0);
}`;

  // Smooth (cubic B-spline) reads of the low-resolution smoke fields: bilinear reads crease the
  // image along the grid wherever the gas is pushed hard.
  const SMOKE_READ = `
vec4 bspline(sampler2D t, vec2 uv){
  vec2 res = vec2(textureSize(t, 0));
  vec2 st = uv * res - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / res, h1 = (i + 1.5 + w3 / g1) / res;
  return g0.y * (g0.x * textureLod(t, h0, 0.0) + g1.x * textureLod(t, vec2(h1.x, h0.y), 0.0))
       + g1.y * (g0.x * textureLod(t, vec2(h0.x, h1.y), 0.0) + g1.x * textureLod(t, h1, 0.0));
}
float edgeIn(vec2 q, float w){ return smoothstep(0.0, w, min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y))); }
float freshK(float F){ F = clamp(F, 0.0, 1.0); return F * F * (3.0 - 2.0 * F); }
// how far the gas shows displaced, in cells: long drags saturate smoothly instead of reaching for
// image that is far off screen
vec2 shownShift(vec2 D){ float m = length(D); return m > 1e-4 ? D * (18.0 * tanh(m / 18.0) / m) : D; }
`;

  // Sky plus the three cloud layers. Each layer is pushed by its own smoke field in screen space, so
  // stirred gas has no sprite edges and the far clouds move exactly with the sky behind them.
  const SKY_FS = HEADER + CAMERA + SMOKE_READ + `
uniform samplerCube uSky;
uniform vec3 uNebColA, uNebColB, uMWCol, uSun, uSunCol;
uniform float uSunVis, uSkyGain, uSmokeOn;
uniform sampler2D uSmoke0, uSmoke1, uSmoke2, uCloud0, uCloud1, uCloud2;
uniform vec2 uSmokeScale;
uniform float uGuard;     // the cloud buffers see a wider view than the screen, by this factor
out vec4 o;
vec3 cloudLayer(sampler2D C, vec4 sm, vec2 q, float k){
  vec3 a = textureLod(C, (q - 0.5) / uGuard + 0.5, 0.0).rgb;
  if (uSmokeOn < 0.5) return a;
  vec2 bq = (q - shownShift(sm.xy) * uSmokeScale / uRes - 0.5) / uGuard + 0.5;
  vec3 b = textureLod(C, bq, 0.0).rgb;
  return mix(b, a, mix(1.0, freshK(sm.z), k * edgeIn(bq, 0.03)));
}
void main(){
  vec2 q = gl_FragCoord.xy / uRes;
  vec3 d = viewRay(gl_FragCoord.xy);
  vec4 s = texture(uSky, d);
  vec4 sm0 = vec4(0.0, 0.0, 1.0, 1.0), sm1 = sm0, sm2 = sm0;
  float k = edgeIn(q, 0.03);
  if (uSmokeOn > 0.5){
    sm0 = bspline(uSmoke0, q); sm1 = bspline(uSmoke1, q); sm2 = bspline(uSmoke2, q);
    vec4 sdisp = texture(uSky, viewRay(gl_FragCoord.xy - shownShift(sm2.xy) * k * uSmokeScale));
    s = mix(sdisp, s, mix(1.0, freshK(sm2.z), k));
  }
  vec3 col = vec3(0.0010, 0.0009, 0.0021);
  float dust = s.a;
  col += uMWCol * s.b * s.b * (1.0 - 0.9 * dust) * 0.016;
  col += uNebColA * (s.r * 0.06 + s.r * s.r * 0.08) * (1.0 - 0.7 * dust);
  col += uNebColB * s.g * 0.04 * (1.0 - 0.5 * dust);
  col *= (1.0 - dust * 0.35) * uSkyGain;
  float sd = max(dot(d, uSun), 0.0);
  // no sun disc in the sky (it swept across the view between sections), only the soft light it spreads
  col += uSunCol * (pow(sd, 48.0) * 0.005 + pow(sd, 8.0) * 0.0014) * uSunVis;
  col += cloudLayer(uCloud0, sm0, q, k) + cloudLayer(uCloud1, sm1, q, k) + cloudLayer(uCloud2, sm2, q, k);
  o = vec4(col, 1.0);
}`;

  // The same sky for the monochrome style, alive. Each layer of the smoke of space flows slowly on a
  // soft current of its own and drifts to and fro, and its light breathes; the current lies on the
  // sky, so it turns with the camera. The smoke itself is silver and pearl: its dense hearts are
  // white, its edges towards the light catch a white rim, and over its bright crests lies a sheen as
  // on mother-of-pearl or liquid chrome. At uMono 0 this is the sky above.
  const SKY_MONO_FS = HEADER + CAMERA + NOISE + SMOKE_READ + `
uniform samplerCube uSky;
uniform vec3 uNebColA, uNebColB, uMWCol, uSun, uSunCol;
uniform float uSunVis, uSkyGain, uSmokeOn;
uniform sampler2D uSmoke0, uSmoke1, uSmoke2, uCloud0, uCloud1, uCloud2;
uniform vec2 uSmokeScale;
uniform float uGuard;     // the cloud buffers see a wider view than the screen, by this factor
uniform float uMono;
uniform float uHigh;      // the monochrome light variant: its smoke is drawn far brighter
uniform float uHazeT;     // the smoke's clock, seconds: it stands still with reduced motion
out vec4 o;
// (alpha: how dense the bright smoke is there)
vec4 cloudLayer(sampler2D C, vec4 sm, vec2 q, float k){
  vec4 a = textureLod(C, (q - 0.5) / uGuard + 0.5, 0.0);
  if (uSmokeOn < 0.5) return a;
  vec2 bq = (q - shownShift(sm.xy) * uSmokeScale / uRes - 0.5) / uGuard + 0.5;
  vec4 b = textureLod(C, bq, 0.0);
  return mix(b, a, mix(1.0, freshK(sm.z), k * edgeIn(bq, 0.03)));
}
void main(){
  vec2 q = gl_FragCoord.xy / uRes;
  vec3 d = viewRay(gl_FragCoord.xy);
  float t = uHazeT;
  // the current: a slow soft field on the sky; each layer takes it its own way
  vec2 cur = vec2(gnoise(d * 2.2 + vec3(0.0, 0.031 * t, 0.017 * t)), gnoise(d * 2.2 + vec3(7.3 + 0.023 * t, 1.9, 0.029 * t))) * uMono;
  vec2 q0 = q + cur * 0.03 + 0.007 * uMono * vec2(sin(0.05 * t), cos(0.041 * t));
  vec2 q1 = q + cur.yx * vec2(-0.022, 0.022) + 0.006 * uMono * vec2(cos(0.037 * t + 1.0), sin(0.046 * t + 2.0));
  vec2 q2 = q - cur * 0.015 + 0.004 * uMono * vec2(sin(0.03 * t + 4.0), cos(0.027 * t + 0.5));
  // its light breathes, here and there at its own time
  float breath = 1.0 + uMono * 0.4 * gnoise(d * 1.3 + vec3(0.0, 0.0, 0.06 * t));
  vec4 s = texture(uSky, normalize(d + (uCamR * cur.x + uCamU * cur.y) * 0.02));
  vec4 sm0 = vec4(0.0, 0.0, 1.0, 1.0), sm1 = sm0, sm2 = sm0;
  float k = edgeIn(q, 0.03);
  if (uSmokeOn > 0.5){
    sm0 = bspline(uSmoke0, q); sm1 = bspline(uSmoke1, q); sm2 = bspline(uSmoke2, q);
    vec4 sdisp = texture(uSky, viewRay(gl_FragCoord.xy - shownShift(sm2.xy) * k * uSmokeScale));
    s = mix(sdisp, s, mix(1.0, freshK(sm2.z), k));
  }
  vec3 col = vec3(0.0010, 0.0009, 0.0021);
  float dust = s.a;
  col += uMWCol * s.b * s.b * (1.0 - 0.9 * dust) * 0.016;
  col += uNebColA * (s.r * 0.06 + s.r * s.r * 0.08) * (1.0 - 0.7 * dust) * breath;
  col += uNebColB * s.g * 0.04 * (1.0 - 0.5 * dust) * breath;
  col *= (1.0 - dust * 0.35) * uSkyGain;
  float sd = max(dot(d, uSun), 0.0);
  col += uSunCol * (pow(sd, 48.0) * 0.005 + pow(sd, 8.0) * 0.0014) * uSunVis;
  vec4 smoke4 = cloudLayer(uCloud0, sm0, q0, k) + cloudLayer(uCloud1, sm1, q1, k) + cloudLayer(uCloud2, sm2, q2, k);
  vec3 smoke = smoke4.rgb;
  if (uMono > 0.0){
    // The bright smoke has a grain of its own, lumps and threads that drift with its current, and
    // small knots in it that glow white, as the hearts of a nebula do.
    float bright = smoothstep(0.02, 0.3, smoke4.a) * uMono;
    float knots = 0.0;
    if (bright > 0.0){
      vec3 p = d * 9.0 + vec3(cur * 0.5, 0.013 * t);
      float grain = clamp(0.5 + 0.9 * gnoise(p) + 0.45 * gnoise(p * 2.7 + 5.3), 0.0, 1.0);
      smoke *= mix(1.0, 0.15 + 1.5 * grain, bright);
      knots = pow(clamp(gnoise(d * 24.0 + vec3(4.7, 1.3, 0.011 * t)) * 2.2, 0.0, 1.0), 3.0) * grain * bright;
    }
    float light = dot(smoke, vec3(0.2126, 0.7152, 0.0722));
    // the smoke a few pixels on towards the light: where it is thinner there, this edge is lit
    vec2 sunScr = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
    vec2 on = sunScr / max(length(sunScr), 1e-4) * 8.0 / (uRes * uGuard);
    vec2 g0 = (q0 - 0.5) / uGuard + 0.5 + on, g1 = (q1 - 0.5) / uGuard + 0.5 + on, g2 = (q2 - 0.5) / uGuard + 0.5 + on;
    float ahead = dot(textureLod(uCloud0, g0, 0.0).rgb + textureLod(uCloud1, g1, 0.0).rgb + textureLod(uCloud2, g2, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
    // (measured against the dark variant's brightness: the light variant draws the smoke 2.8 times brighter)
    float level = light / (1.0 + 1.8 * uHigh);
    float crest = smoothstep(0.07, 0.26, level);
    float heart = smoothstep(0.1, 0.36, level);
    float rim = smoothstep(0.04, 0.34, (light - ahead) / (light + 0.04)) * smoothstep(0.02, 0.14, level);
    // The sheen follows the smoke's own lines of equal light, so it moves with the smoke: bands of
    // light and shade as on polished metal, and the thin colours of a film between them.
    float turn = level * 5.0 + 0.7 * cur.x + 0.015 * t;
    float bands = 0.5 + 0.5 * sin(6.2831853 * turn);
    vec3 film = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + 0.5 * turn + 0.15));
    vec3 pearl = mix(vec3(1.0), 0.6 + 0.8 * film, 0.6) * (0.86 + 0.28 * bands);
    // silver and pearl on the crests, the smoke's own colour left in its thin shade; then the white
    // of the hearts and of the lit rims
    smoke = mix(smoke, vec3(light) * pearl, 0.8 * crest * uMono);
    // (the light variant is white already: there the hearts and rims take a small part of this)
    // (in the bright smoke that white takes the pearl's colours, and its knots glow)
    vec3 white = mix(vec3(1.0, 1.0, 1.02), pearl, 0.5 * bright);
    smoke += white * (1.9 * light * heart + 1.1 * rim * (light + 0.05) + 5.0 * knots) * (1.0 - 0.85 * uHigh) * uMono;
  }
  col += smoke * breath;
  o = vec4(col, 1.0);
}`;

  // The monochrome scene's soft lights: a few lights out of focus in the foreground, drifting slowly,
  // each a point sprite laid straight on the screen. The nearer a light, the wider and fainter it is
  // and the more the camera's turn moves it, so they slide past the sky when the camera flies and
  // spread when it comes closer. They fade over the planet and behind the home screen's text.
  const LIGHT_VS = HEADER + `
layout(location=0) in vec4 aSeed;   // four numbers of its own
uniform vec2 uRes;
uniform vec3 uView;        // the camera's turn (yaw, pitch) and how close it has come
uniform vec3 uPlanetPx;    // the planet's disc on screen, in framebuffer pixels: centre, radius
uniform vec3 uTint;
uniform vec3 uKind;        // size from, size to (pixels), light
uniform float uColumn;     // the right edge of the home screen's column of text (x on screen, -1..1; -2: none)
uniform float uLifeT;
out vec3 vColor;
void main(){
  float depth = aSeed.z;                                   // 1: nearest
  vec2 p = (aSeed.xy * 2.0 - 1.0) * 1.3;
  p += vec2(0.11 * sin(uLifeT * (0.021 + 0.03 * aSeed.w) + aSeed.z * 40.0), 0.012 * uLifeT * (0.3 + aSeed.w) + 0.07 * sin(uLifeT * (0.017 + 0.02 * aSeed.x) + aSeed.w * 30.0));
  p -= uView.xy * (0.5 + 1.7 * depth);
  p = mod(p + 1.3, 2.6) - 1.3;                             // round and round, well outside the view
  p *= 1.0 + 0.35 * uView.z * depth;                       // as the camera comes closer they spread and grow
  gl_Position = vec4(p, 0.0, 1.0);
  float size = mix(uKind.x, uKind.y, depth * depth) * (1.0 + 0.3 * uView.z * depth);
  gl_PointSize = size;
  float edge = 1.0 - smoothstep(1.02, 1.28, max(abs(p.x), abs(p.y)));
  float breathe = 0.55 + 0.45 * sin(uLifeT * (0.11 + 0.2 * aSeed.w) + aSeed.x * 50.0);
  // over the planet they all but vanish: the planet is the picture
  vec2 px = (p * 0.5 + 0.5) * uRes;
  float clear = mix(0.25, 1.0, smoothstep(0.8, 1.25, length(px - uPlanetPx.xy) / max(uPlanetPx.z, 1.0)));
  // behind the home screen's column of text they are dimmer, so its small lines keep their contrast
  float beside = uColumn > -1.5 ? mix(0.7, 1.0, smoothstep(uColumn - 0.04, uColumn + 0.12, p.x)) : 1.0;
  vec3 tone = mix(uTint, vec3(1.0), 0.35 * step(0.6, aSeed.w));
  vColor = tone * uKind.z * edge * breathe * clear * beside * mix(1.0, 0.5, depth) * (0.55 + 0.45 * aSeed.y);
}`;
  const LIGHT_FS = HEADER + `
in vec3 vColor;
out vec4 o;
void main(){
  float r = length(gl_PointCoord * 2.0 - 1.0);
  // out of focus a light is an even disc with a soft edge and a slightly brighter rim
  o = vec4(vColor * ((1.0 - smoothstep(0.64, 1.0, r)) * 0.6 + exp(-pow((r - 0.8) / 0.1, 2.0)) * 0.2), 0.0);
}`;

  const STAR_VS = HEADER + CAMERA + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aProps; // size, brightness, temperature, phase (+2 when the star has spikes)
uniform float uTime, uPx, uTwinkle, uGain;
out vec3 vColor;
out float vSpike;
vec3 starColor(float t){
  vec3 cool = vec3(0.62, 0.74, 1.0), white = vec3(1.0, 0.97, 0.94), warm = vec3(1.0, 0.78, 0.55);
  return t < 0.5 ? mix(cool, white, t * 2.0) : mix(white, warm, (t - 0.5) * 2.0);
}
void main(){
  vec4 c = projectWorld(aPos);
  gl_Position = c;
  float ph = fract(aProps.w) * 6.2831;
  float tw = 1.0 + uTwinkle * (0.28 * sin(uTime * (0.9 + fract(aProps.w) * 2.3) + ph * 7.0) + 0.16 * sin(uTime * (2.7 + fract(aProps.w) * 4.1) + ph * 3.0));
  float size = aProps.x * uPx;
  float drawn = max(size, 2.2 * uPx);
  float energy = (size * size) / (drawn * drawn);
  float spikes = step(1.5, aProps.w) * smoothstep(0.4, 0.9, aProps.y);
  gl_PointSize = drawn * (1.0 + spikes * 5.0);
  vSpike = spikes;
  vColor = starColor(aProps.z) * aProps.y * tw * energy * uGain;
}`;
  // The stars the monochrome style adds to the sky, livelier than the standard ones. Each twinkles
  // at its own pace with a faint shimmer of colour, some pulse slowly and now and then one flares;
  // the brightest carry thin rays, four or six, in a soft halo.
  const MONO_STAR_VS = HEADER + CAMERA + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aProps; // size, brightness, a number of its own, phase (+2: four rays, +4: six)
uniform float uTime, uPx, uTwinkle, uGain;
uniform vec3 uTint;
uniform float uCamStir;   // 1 while the camera turns, flies or comes closer, fading out after it
uniform sampler2D uCloud0, uCloud1, uCloud2;   // the smoke of space, layer by layer
uniform float uGuard;     // the cloud buffers see a wider view than the screen, by this factor
uniform float uSmoky;     // 1: these are sparks in the smoke, lit by the smoke where they stand
out vec3 vColor;
out vec4 vRays;   // their strength, six or four, how far they reach (0..1), half the star's square in pixels
out float vCore;  // the square's side in widths of the star itself
float smokeAt(vec2 q){
  vec2 uv = (q - 0.5) / uGuard + 0.5;
  return dot(textureLod(uCloud0, uv, 0.0).rgb + textureLod(uCloud1, uv, 0.0).rgb + textureLod(uCloud2, uv, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
}
// how dense the bright smoke is there
float brightAt(vec2 q){
  vec2 uv = (q - 0.5) / uGuard + 0.5;
  return textureLod(uCloud0, uv, 0.0).a + textureLod(uCloud1, uv, 0.0).a + textureLod(uCloud2, uv, 0.0).a;
}
void main(){
  vec4 c = projectWorld(aPos);
  gl_Position = c;
  float ph = fract(aProps.w), own = aProps.z;
  float tw = 1.0 + uTwinkle * (0.34 * sin(uTime * (0.9 + ph * 2.3) + ph * 44.0) + 0.2 * sin(uTime * (2.7 + ph * 4.1) + ph * 19.0));
  float pulse = own > 0.8 ? 1.0 + uTwinkle * 0.3 * sin(uTime * 0.4 + own * 90.0) : 1.0;
  float flash = own > 0.93 ? min(uTwinkle, 1.0) * pow(max(sin(uTime * (0.05 + 0.7 * (own - 0.93)) + ph * 61.0), 0.0), 400.0) : 0.0;
  // Glitter. As a star crosses the view it flashes, each along a direction of its own and at its own
  // pace across the screen, so the sky sparkles while the camera turns, flies between screens or
  // comes closer. When the camera rests the flashes stand still and are faint.
  vec2 at = c.xy / max(c.w, 1e-3);
  float way = own * 43.98;
  float glit = pow(0.5 + 0.5 * cos(dot(vec2(cos(way), sin(way)), at) * (10.0 + 22.0 * ph) + own * 97.0), 10.0) * (0.25 + 0.75 * uCamStir);
  // A spark in the smoke shows only where the smoke is bright, most on its crests and its edges.
  float smoky = 1.0;
  if (uSmoky > 0.5){
    vec2 q = at * 0.5 + 0.5, e = vec2(5.0) / uRes;
    float here = smokeAt(q);
    float edge = length(vec2(smokeAt(q + vec2(e.x, 0.0)) - smokeAt(q - vec2(e.x, 0.0)), smokeAt(q + vec2(0.0, e.y)) - smokeAt(q - vec2(0.0, e.y)))) / (here + 0.04);
    // (in the bright smoke they burn brighter)
    smoky = smoothstep(0.04, 0.22, here) * (0.45 + 0.55 * smoothstep(0.05, 0.4, edge)) * (1.0 + 1.5 * glit) * (1.0 + 1.6 * smoothstep(0.02, 0.3, brightAt(q)));
  }
  float size = aProps.x * uPx;
  float drawn = max(size, 2.2 * uPx);
  float energy = (size * size) / (drawn * drawn);
  float rays = step(1.5, aProps.w) * smoothstep(0.4, 0.9, aProps.y);
  float square = drawn + rays * (20.0 + 34.0 * own) * uPx;
  gl_PointSize = square;
  vRays = vec4(rays, step(3.5, aProps.w), clamp(0.62 + 0.38 * flash + 0.25 * (tw - 1.0) + 0.3 * glit, 0.3, 1.0), 0.5 * square);
  vCore = square / drawn;
  vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + own + 0.12 * tw));
  // (a third of them are the accent's own colour)
  vColor = mix(mix(vec3(0.92, 0.95, 1.0), uTint, fract(own * 13.0) > 0.66 ? 0.7 : 0.16), hue, 0.2 * min(uTwinkle, 1.0)) * aProps.y * tw * pulse * (1.0 + 2.5 * flash) * (1.0 + 2.2 * glit) * energy * uGain * smoky;
}`;
  const MONO_STAR_FS = HEADER + `
in vec3 vColor;
in vec4 vRays;
in float vCore;
out vec4 o;
void main(){
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  vec2 q = c * vCore;
  float r2 = dot(q, q);
  float core = exp(-r2 * 4.2);
  float halo = exp(-r2 * 0.9) * 0.08;
  float rays = 0.0;
  if (vRays.x > 0.0){
    // Thin rays through the star, measured in pixels: a cross with the longer ray upright, or three
    // lines a sixth of a turn apart. They end inside the star's square.
    vec2 p = c * vRays.w;
    float len = vRays.z * vRays.w * 0.94;
    vec3 across, along;
    if (vRays.y > 0.5){
      vec2 p1 = vec2(p.x * 0.5 + p.y * 0.8660254, p.y * 0.5 - p.x * 0.8660254);
      vec2 p2 = vec2(p.x * 0.5 - p.y * 0.8660254, p.y * 0.5 + p.x * 0.8660254);
      across = abs(vec3(p.x, p1.x, p2.x));
      along = abs(vec3(p.y, p1.y, p2.y)) / (len * vec3(1.0, 0.82, 0.82));
    } else {
      across = vec3(abs(p), 1e3);
      along = vec3(abs(p.yx) / (len * vec2(1.0, 0.72)), 1.0);
    }
    vec3 a = max(1.0 - along, 0.0);
    rays = dot(exp(-across / 0.6), a * a * a) * vRays.x * 0.9;
    halo += vRays.x * exp(-dot(p, p) / 20.0) * 0.1;
  }
  o = vec4(vColor * (core + halo + rays), 1.0);
}`;
  const STAR_FS = HEADER + `
in vec3 vColor;
in float vSpike;
uniform float uSpikeK;
out vec4 o;
void main(){
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float k = 1.0 + vSpike * 5.0;
  vec2 q = c * k;
  float r2 = dot(q, q);
  float core = exp(-r2 * 4.2);
  float halo = exp(-r2 * 0.9) * 0.08;
  float spike = (exp(-abs(q.x) * 9.0) * exp(-abs(c.y) * 3.2) + exp(-abs(q.y) * 9.0) * exp(-abs(c.x) * 3.2)) * vSpike * 0.5 * uSpikeK;
  o = vec4(vColor * (core + halo + spike), 1.0);
}`;

  const DUST_VS = HEADER + CAMERA + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aProps; // world size, brightness, drift phase, accent mix
uniform float uTime, uPx, uGain;
uniform vec3 uAccent;
out vec3 vColor;
out vec3 vWorld;
out float vSoft;
out float vBehind;
void main(){
  vec3 P = aPos + vec3(sin(uTime * 0.05 + aProps.z * 6.28), cos(uTime * 0.04 + aProps.z * 4.0), sin(uTime * 0.03 + aProps.z * 9.0)) * 0.12;
  vec4 c = projectWorld(P);
  gl_Position = c;
  vWorld = P;
  vBehind = dot(P, uCamPos) < 0.0 ? 1.0 : 0.0;   // beyond the plane through the planet's centre
  float size = aProps.x * uPx * 900.0 / max(c.w, 0.5);
  float drawn = clamp(size, 1.6 * uPx, 9.0 * uPx);
  float energy = (size * size) / (drawn * drawn);
  gl_PointSize = drawn;
  vSoft = 0.0;
  vColor = mix(vec3(0.8, 0.82, 1.0), uAccent, aProps.w) * aProps.y * min(energy, 1.0) * uGain * smoothstep(1.4, 3.8, c.w);
}`;
  const DUST_FS = HEADER + `
uniform vec3 uCamPos;
uniform vec3 uPlanetPx;     // the planet's disc on screen, in framebuffer pixels: centre, radius
uniform float uScreenOcc;   // 1: the dust comes from the background camera, so the disc on screen hides it
in vec3 vColor;
in vec3 vWorld;
in float vSoft;
in float vBehind;
out vec4 o;
void main(){
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  float a = exp(-r2 * 3.5);
  float occ = 0.0;
  if (uScreenOcc > 0.5){
    // no dust lies within 1.6 of the centre, so what is beyond the centre plane and on the disc is behind it
    occ = vBehind * step(length(gl_FragCoord.xy - uPlanetPx.xy), uPlanetPx.z);
  } else {
    vec3 d = vWorld - uCamPos; float L = length(d); d /= L;
    float b = dot(uCamPos, d), cc = dot(uCamPos, uCamPos) - 1.0, disc = b * b - cc;
    if (disc > 0.0){ float t0 = -b - sqrt(disc); if (t0 > 0.0 && t0 < L) occ = 1.0; }
  }
  o = vec4(vColor * a * (1.0 - occ), 1.0);
}`;

  const CLOUD_VS = HEADER + CAMERA + `
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aPos;
layout(location=2) in vec4 aP;      // world size, colour mix, alpha, atlas cell (+8 turns the other way)
uniform float uTime, uLayerSel;
uniform vec3 uSun;
out vec2 vUv;
flat out vec4 vP;
flat out float vLit;
flat out float vLayer;
void main(){
  float spin = aP.w < 7.5 ? 1.0 : -1.0;
  float shell = length(aPos);
  vLayer = shell < 24.0 ? 0.0 : shell < 48.0 ? 1.0 : 2.0;
  float a = aP.w * 2.399 + uTime * 0.007 * spin;
  vec2 rc = mat2(cos(a), sin(a), -sin(a), cos(a)) * aCorner;
  vec3 P = aPos + (uCamR * rc.x + uCamU * rc.y) * aP.x;
  gl_Position = projectWorld(P);
  vUv = aCorner * 0.5 + 0.5;
  vP = aP;
  vec3 toCloud = aPos - uCamPos;
  float dist = length(toCloud);
  float forward = pow(max(dot(toCloud / dist, uSun), 0.0), 5.0);
  vLit = (0.8 + 1.8 * forward) * smoothstep(aP.x * 0.6, aP.x * 1.8, dist);
  if (abs(vLayer - uLayerSel) > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // drawn in another layer's pass
}`;
  const CLOUD_FS = HEADER + `
uniform sampler2D uAtlas;
uniform vec3 uColA, uColB;
uniform float uGain;
in vec2 vUv;
flat in vec4 vP;
flat in float vLit;
out vec4 o;
void main(){
  float cell = mod(vP.w, 8.0);
  vec2 base = vec2(mod(cell, 4.0), floor(cell / 4.0)) * vec2(0.25, 0.5);
  float dens = texture(uAtlas, base + (vUv * 0.96 + 0.02) * vec2(0.25, 0.5)).r;
  o = vec4(mix(uColA, uColB, vP.y) * dens * vP.z * vLit * uGain, 1.0);
}`;

  // The bright smoke's sprites (BRIGHT_SMOKE): the clouds' own colour, and in alpha how dense the
  // bank is there, so that the monochrome sky knows its brightest smoke from the rest.
  const BRIGHT_FS = HEADER + `
uniform sampler2D uAtlas;
uniform vec3 uColA, uColB;
uniform float uGain;
in vec2 vUv;
flat in vec4 vP;
flat in float vLit;
out vec4 o;
void main(){
  float cell = mod(vP.w, 8.0);
  vec2 base = vec2(mod(cell, 4.0), floor(cell / 4.0)) * vec2(0.25, 0.5);
  float dens = texture(uAtlas, base + (vUv * 0.96 + 0.02) * vec2(0.25, 0.5)).r;
  o = vec4(mix(uColA, uColB, vP.y) * dens * vP.z * vLit * uGain, dens * vP.z * vLit);
}`;

  const PLANET_FS = HEADER + CAMERA + NOISE + `
uniform mat3 uToLocal, uToWorld;
uniform vec3 uSun, uSunCol;
uniform sampler2D uLand, uSurf, uHL, uLandSdf, uHlSdf, uRt, uRtSdf;
uniform float uSdfOn, uRtK;
uniform float uCoastMode; // coast lines: 0 steady, 1 shimmering, 2 neon
uniform vec3 uAccent, uAtmoDay, uAtmoTwi, uCityCol, uOkCol;
uniform vec4 uStyle;      // day, lights, contour, grid
uniform vec4 uLook;       // glint, haze, flash, bump
uniform float uConn, uTime, uPx, uAtmoGain, uTexW;
uniform vec4 uSel, uOrig;
uniform vec2 uHLk;
out vec4 o;

// Point lights on a sphere: 2×2×2 neighbourhood is enough because dots are smaller than half a cell.
// Dots grow to the pixel footprint and dim to keep their energy, so they never shimmer.
float cityPoints(vec3 p, float scale, float density, float seed, float pxw, float r0){
  vec3 q = p * scale;
  vec3 i = floor(q), f = fract(q);
  vec3 o3 = step(0.5, f) - 1.0;
  float rad = max(r0, pxw * scale * 0.8);
  // dimmer than energy-conserving: far-away views stay dark, close views show crisp dots
  float energy = pow(r0 / rad, 3.2);
  float acc = 0.0;
  for (int z = 0; z < 2; z++) for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++){
    vec3 c = o3 + vec3(float(x), float(y), float(z));
    vec3 h = hash33(i + c + seed);
    float present = step(hash13(i + c + seed + 17.0), density);
    float dd = length(c + h - f);
    acc += present * (0.25 + 0.75 * h.x * h.x) * (1.0 - smoothstep(rad * 0.2, rad, dd));
  }
  return acc * energy;
}

// Height at map level 0 through a cubic B-spline: smooth relief where the map is magnified,
// instead of bilinear facets and 8-bit terraces.
float heightBS(vec2 uv){
  vec2 res = vec2(uTexW, uTexW * 0.5);
  vec2 st = uv * res - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / res, h1 = (i + 1.5 + w3 / g1) / res;
  return g0.y * (g0.x * textureLod(uSurf, h0, 0.0).r + g1.x * textureLod(uSurf, vec2(h1.x, h0.y), 0.0).r)
       + g1.y * (g0.x * textureLod(uSurf, vec2(h0.x, h1.y), 0.0).r + g1.x * textureLod(uSurf, h1, 0.0).r);
}

vec3 shadePlanet(vec3 P, vec3 N, vec3 V, float limbFade){
  vec3 L = uToLocal * N;
  float pxw = length(fwidth(L));
  float lon = atan(-L.z, L.x);
  float lat = asin(clamp(L.y, -1.0, 1.0));
  // Seam-free derivatives (two longitude parameterisations), scaled by cos(lat) because the
  // equirectangular map is oversampled towards the poles — no blur cone and no seam wedge.
  float u1 = lon / 6.2831853 + 0.5;
  float u2 = fract(lon / 6.2831853 + 1.0);
  float v = 0.5 - lat / 3.14159265;
  vec2 uv = vec2(u1, v);
  float d1x = dFdx(u1), d1y = dFdy(u1), d2x = dFdx(u2), d2y = dFdy(u2);
  float cl = max(cos(lat), 0.03);
  vec2 dx = vec2((abs(d1x) < abs(d2x) ? d1x : d2x) * cl, dFdx(v));
  vec2 dy = vec2((abs(d1y) < abs(d2y) ? d1y : d2y) * cl, dFdy(v));
  vec4 land = textureGrad(uLand, uv, dx, dy);
  vec4 surf = textureGrad(uSurf, uv, dx, dy);
  vec4 hl = textureGrad(uHL, uv, dx, dy);
  // Coverage masks are right while the map is minified. Magnified, they turn into stairs, so the
  // coast and the selected country switch to distance fields; the country is cut by the coast, so
  // the two outlines meet exactly.
  float fwl = fwidth(land.r), fwh = fwidth(hl.r);
  float lm = land.r;
  float coast = 1.0 - smoothstep(0.0, fwl * 1.4 + 1e-4, abs(lm - 0.5));
  float selFill = hl.r;
  float selLine = 1.0 - smoothstep(0.0, fwh * 1.3 + 1e-4, abs(hl.r - 0.5));
  // Exit countries of the other routes: the same fill and outline, weaker (uRtK is 0 without any).
  bool rtOn = uRtK > 0.001;
  float rt = rtOn ? textureGrad(uRt, uv, dx, dy).r : 0.0;
  float rtFill = rt;
  float rtLine = rtOn ? 1.0 - smoothstep(0.0, fwidth(rt) * 1.3 + 1e-4, abs(rt - 0.5)) : 0.0;
  float mag = 0.0, halo = 0.0;
  if (uSdfOn > 0.5){
    // true one-pixel steps in the map (the footprint used for filtering is shrunk by cos(lat))
    vec2 ex = vec2(abs(d1x) < abs(d2x) ? d1x : d2x, dFdx(v)), ey = vec2(abs(d1y) < abs(d2y) ? d1y : d2y, dFdy(v));
    float sd = textureGrad(uLandSdf, uv, dx, dy).r;
    float ss = min(sd, textureGrad(uHlSdf, uv, dx, dy).r + 1.5);
    float aa = max(fwidth(sd), 0.01), aas = max(fwidth(ss), 0.01);
    float rs = rtOn ? min(sd, textureGrad(uRtSdf, uv, dx, dy).r + 1.5) : 0.0;
    float aar = max(fwidth(rs), 0.01);
    float fp = pxw * uTexW / 6.2831853;            // land-map texels per pixel
    float magL = smoothstep(2.0, 1.0, fp);
    float magH = smoothstep(4.0, 2.0, fp);         // the highlight map has half the resolution
    mag = smoothstep(1.4, 0.8, fp);                // relief: only once the map is magnified
    lm = mix(lm, smoothstep(-0.8 * aa, 0.8 * aa, sd), magL);
    selFill = mix(selFill, smoothstep(-0.8 * aas, 0.8 * aas, ss), magH);
    if (rtOn) rtFill = mix(rtFill, smoothstep(-0.8 * aar, 0.8 * aar, rs), magH);
    if (abs(uCoastMode - 1.0) < 0.5){
      // «Мерцание»: one read per pixel, the way the first version drew the lines. A line thinner
      // than two pixels sparkles as the turning globe carries it between pixel centres.
      coast = mix(coast, 1.0 - smoothstep(0.0, aa * 1.4, abs(sd)), magL);
      selLine = mix(selLine, 1.0 - smoothstep(0.0, aas * 1.3, abs(ss)), magH);
      if (rtOn) rtLine = mix(rtLine, 1.0 - smoothstep(0.0, aar * 1.3, abs(rs)), magH);
    } else {
      // Coast and outline from the distance fields, averaged over four points inside the pixel:
      // a line thinner than two pixels otherwise flickers as the turning globe carries it between
      // pixel centres. Near the limb, where the map is squeezed, the lines fade instead of
      // turning into moiré.
      float cs = 0.0, os = 0.0, rsum = 0.0;
      for (int k = 0; k < 4; k++){
        vec2 o = k == 0 ? vec2(0.125, 0.375) : k == 1 ? vec2(-0.375, 0.125) : k == 2 ? vec2(-0.125, -0.375) : vec2(0.375, -0.125);
        vec2 q = uv + ex * o.x + ey * o.y;
        float d = textureGrad(uLandSdf, q, dx, dy).r;
        float h = min(d, textureGrad(uHlSdf, q, dx, dy).r + 1.5);
        cs += 1.0 - smoothstep(0.0, aa * 1.3, abs(d));
        os += 1.0 - smoothstep(0.0, aas * 1.2, abs(h));
        if (rtOn) rsum += 1.0 - smoothstep(0.0, aar * 1.2, abs(min(d, textureGrad(uRtSdf, q, dx, dy).r + 1.5)));
      }
      float squeeze = 1.0 - smoothstep(3.0, 9.0, fp);
      coast = cs * 0.25 * squeeze;
      selLine = os * 0.25 * mix(0.6, 1.0, squeeze);
      if (rtOn) rtLine = rsum * 0.25 * mix(0.6, 1.0, squeeze);
      if (uCoastMode > 1.5){
        // «Неон»: a soft halo hugs the line on both sides, about three pixels wide. It is wider than
        // a pixel, so one read is steady. The field only reaches 8 texels: once the map is minified
        // the halo comes from the pre-blurred coast (σ = 5 texels) instead.
        float w = clamp(fp * 1.6, 0.5, 2.2);
        float near = exp2(-abs(sd) / w) * (1.0 - smoothstep(4.0, 7.5, abs(sd)));
        float wide = (1.0 - abs(land.g - 0.5) * 2.0) * smoothstep(1.0, 2.4, fp);
        halo = max(near, wide) * mix(0.35, 1.0, squeeze);
      }
    }
  }

  // Relief from texture-space slopes; the step follows the pixel footprint, so detail matches the
  // screen at any zoom and stays still while the planet scales (screen derivatives crawled).
  // Magnified, the height is read through a B-spline, so slopes stay smooth between texels.
  float stepW = max(pxw * 0.8, mix(6.2831853, 3.7699112, mag) / uTexW);
  vec2 uvE = uv + vec2(stepW / (6.2831853 * cl), 0.0), uvN = uv - vec2(0.0, stepW / 3.14159265);
  float h0 = surf.r;
  float hE = textureGrad(uSurf, uvE, dx, dy).r;
  float hN = textureGrad(uSurf, uvN, dx, dy).r;
  if (mag > 0.001){
    h0 = mix(h0, heightBS(uv), mag);
    hE = mix(hE, heightBS(uvE), mag);
    hN = mix(hN, heightBS(uvN), mag);
  }
  vec3 east = normalize(uToWorld * vec3(-sin(lon), 0.0, -cos(lon)));
  vec3 north = normalize(uToWorld * vec3(-sin(lat) * cos(lon), cos(lat), sin(lat) * sin(lon)));
  vec3 slope = east * (hE - h0) + north * (hN - h0);
  vec3 Nb = normalize(N - slope / stepW * (0.011 * uLook.w * lm * limbFade));

  float ndl = dot(N, uSun);
  float ndlB = dot(Nb, uSun);
  float day = smoothstep(-0.10, 0.32, ndl);
  float diff = clamp((ndlB + 0.08) / 1.08, 0.0, 1.0) * smoothstep(-0.12, 0.12, ndl);
  float night = 1.0 - smoothstep(-0.30, 0.04, ndl);

  vec3 deep = vec3(0.0016, 0.0024, 0.0068) + uAccent * 0.0022;
  vec3 shallow = vec3(0.0045, 0.010, 0.026) + uAccent * 0.007;
  float shelf = land.b * (1.0 - lm);
  vec3 ocean = mix(deep, shallow, pow(shelf, 1.7)) * (0.94 + 0.12 * surf.a);
  vec3 low = vec3(0.022, 0.023, 0.031), high = vec3(0.078, 0.072, 0.088);
  vec3 landCol = mix(low, high, clamp(h0 * 1.05 + (surf.a - 0.5) * 0.6, 0.0, 1.0)) * (0.74 + 0.52 * surf.a);
  landCol = mix(landCol, landCol * (0.55 + uAccent * 1.4), 0.16);
  vec3 albedo = mix(ocean, landCol, lm);

  vec3 col = albedo * uSunCol * diff * uStyle.x * 1.4;
  col += albedo * uAccent * 0.014;
  vec3 H = normalize(uSun + V);
  float nh = max(dot(N, H), 0.0);
  col += mix(uSunCol, uAtmoDay, 0.25) * (pow(nh, 3600.0) * 0.12 + pow(nh, 280.0) * 0.007) * (1.0 - lm) * day * uStyle.x * uLook.x;

  float pop = surf.g;
  if (night > 0.004 && pop > 0.004 && uStyle.y > 0.001){
    float towns = cityPoints(L, 230.0, pop * 0.75, 3.0, pxw, 0.13);
    float cities = cityPoints(L, 92.0, pop * 0.4, 9.0, pxw, 0.15);
    float lights = towns * 0.85 + cities * 2.4 + surf.b * 0.12;
    col += mix(uCityCol, vec3(1.0, 0.93, 0.82), 0.25) * lights * night * uStyle.y * (1.0 + uConn * 0.2);
  }

  float coastGlow = (1.0 - lm) * smoothstep(0.08, 0.55, land.g);
  float coastLit = (0.05 + 0.6 * uStyle.z) * (0.4 + 0.8 * night + 0.25 * day);
  vec3 lineCol = uAccent;
  if (uCoastMode > 1.5){
    // neon: a brighter core, a touch whiter than the accent, inside the accent-coloured halo
    lineCol = (uAccent + vec3(0.12 * length(uAccent))) * 1.8;
    col += uAccent * halo * coastLit * 0.55;
  }
  col += lineCol * coast * coastLit + uAccent * coastGlow * (0.016 + 0.05 * uStyle.z) * (0.4 + night);

  if (uStyle.w > 0.001){
    vec2 g = vec2(lon, lat) / (15.0 * 0.0174533);
    vec2 gd = vec2(length(vec2(dx.x, dy.x)) * 6.2831853 / cl, length(vec2(dx.y, dy.y)) * 3.14159265) / (15.0 * 0.0174533);
    vec2 gf = abs(fract(g - 0.5) - 0.5) / max(gd, 1e-5);
    float grid = 1.0 - min(min(gf.x, gf.y), 1.0);
    col += uAccent * grid * 0.05 * uStyle.w * (0.5 + 0.5 * night);
  }

  col += uAccent * uHLk.x * (selFill * (0.07 + 0.14 * night) + selLine * (0.8 + 0.6 * night) + hl.g * 0.12);
  col += uAccent * uHLk.y * (hl.b * 0.3);
  col += uAccent * uRtK * (rtFill * (0.03 + 0.06 * night) + rtLine * (0.4 + 0.3 * night));

  if (uSel.w > 0.001){
    float a = length(L - uSel.xyz);
    float beacon = exp(-pow(a / 0.0075, 2.0)) * 2.4;
    for (int i = 0; i < 3; i++){
      float ph = fract(uTime * 0.42 + float(i) / 3.0);
      float r = ph * 0.095;
      float w = 0.003 + ph * 0.005;
      beacon += exp(-pow((a - r) / w, 2.0)) * (1.0 - ph) * (1.0 - ph) * 0.9;
    }
    col += uAccent * beacon * uSel.w;
  }
  if (uOrig.w > 0.001){
    float a = length(L - uOrig.xyz);
    float ph = fract(uTime * 0.35);
    float beacon = exp(-pow(a / 0.006, 2.0)) * 1.8 + exp(-pow((a - ph * 0.05) / 0.003, 2.0)) * (1.0 - ph) * 0.6;
    col += uOkCol * beacon * uOrig.w;
  }

  float nv = max(dot(N, V), 0.0);
  float rim = pow(1.0 - nv, 4.0);
  float sunside = smoothstep(-0.3, 0.7, ndl);
  float twi = exp(-pow((ndl - 0.02) / 0.2, 2.0));
  vec3 atmo = mix(uAtmoDay, uAtmoTwi, twi * 0.6) * rim * (0.025 + 0.5 * sunside + 0.12 * twi);
  col += atmo * uAtmoGain;
  col += uAtmoDay * 0.006 * day * (1.0 - nv * 0.6) * uAtmoGain * uLook.y;
  return col;
}

void main(){
  vec3 d = viewRay(gl_FragCoord.xy);
  vec3 C = uCamPos;
  float b = dot(C, d);
  float cc = dot(C, C) - 1.0;
  float h = sqrt(max(dot(C, C) - b * b, 0.0));
  if (b > 0.0 || h > 1.6){ o = vec4(0.0); return; }
  float aaw = uPx * sqrt(max(cc, 1e-4)) * 1.15;
  float cover = clamp((1.0 - h) / aaw + 0.5, 0.0, 1.0);
  // shading runs for the whole tile so screen derivatives stay valid across the limb
  float t = -b - sqrt(max(b * b - cc, 0.0));
  vec3 P = C + d * t;
  vec3 N = normalize(P);
  float nv = max(dot(N, -d), 0.0);
  vec3 col = shadePlanet(P, N, -d, smoothstep(0.04, 0.3, nv));
  vec4 result = vec4(col * cover, cover);
  float hh = max(h - 1.0, 0.0) / 0.05;
  vec3 Nc = normalize(C + d * (-b));
  float ls = dot(Nc, uSun);
  float sunside = smoothstep(-0.5, 0.55, ls);
  float fwd = pow(max(dot(d, uSun), 0.0), 6.0);
  float k = exp(-hh * 2.8) + 0.16 * exp(-hh * 0.6);
  vec3 tint = mix(uAtmoTwi, uAtmoDay, smoothstep(-0.15, 0.45, ls));
  vec3 halo = tint * k * (0.025 + 0.42 * sunside + 1.15 * fwd);
  result.rgb += halo * (1.0 - cover) * uAtmoGain;
  o = result;
}`;
  // The crystal planet of the monochrome style. It is a program of its own: its code in the standard
  // planet's shader made the compiler give that one more registers, and the standard style slower.
  // The butterflies inside the monochrome globe. The crystal's own program draws them in light; the
  // light variant draws them once more in ink.
  const LIFE = `
uniform vec3 uSun;
uniform float uPx;
uniform vec3 uTint;         // the style's accent, a light tint
uniform vec4 uFly[5];       // butterflies: centre in world space, size
uniform vec4 uFlyK[5];      // their heading on screen (x, y), how far the wings are open, hue

// A butterfly of frosted light inside the ball. It faces the eye, but its wings are two planes
// hinged at the body: as they beat each takes the light by its own tilt, so the pair shows its
// volume. A wing is drawn round its root: a forewing with a pointed tip and a rounder hindwing
// under it, veins that fan out from the root, a paler margin with spots between the veins. xyz is
// its light, w the distance along the ray (nought where the ray misses it).
vec4 flyLight(vec3 C, vec3 d, int i){
  vec3 w = uFly[i].xyz - C;
  float size = uFly[i].w;
  float t = dot(w, d);
  vec3 off = d * t - w;
  float r2 = dot(off, off) / (size * size);
  if (r2 > 1.25) return vec4(0.0);
  vec2 s = vec2(dot(off, uCamR), dot(off, uCamU)) / size;
  vec2 head = uFlyK[i].xy;
  // y runs along its flight, x across it; as the wings beat they fold towards the body
  vec2 p = vec2(s.x * head.y - s.y * head.x, dot(s, head));
  float open = uFlyK[i].z;
  float aa = max(uPx * t / size * 1.5, 0.03);   // a pixel and a half, in its own measure
  // the wing round its root: how far it reaches at each angle
  vec2 v = vec2(abs(p.x) / open, p.y - 0.05);
  float rho = length(v), th = atan(v.y, v.x);
  float fore = (1.0 - smoothstep(0.95, 1.22, th)) * mix(0.62, 1.0, smoothstep(0.0, 0.85, th)) * smoothstep(-0.1, 0.12, th);
  float hu = (th + 0.6) / 0.9;
  float hind = 0.74 * smoothstep(-1.52, -1.2, th) * (1.0 - 0.22 * hu * hu) * (1.0 - smoothstep(-0.02, 0.2, th));
  float reach = max(fore, hind);
  float wing = smoothstep(0.0, aa * 2.0, reach - rho);
  float m = clamp(rho / max(reach, 1e-3), 0.0, 1.0);   // 0 at the root, 1 at the margin
  float veins = pow(0.5 + 0.5 * cos(th * 21.0), 10.0) * smoothstep(0.12, 0.4, m);
  float cell = exp(-(m - 0.46) * (m - 0.46) / 0.0016);   // the cross vein that closes the wing's cell
  float margin = smoothstep(0.74, 0.97, m);
  float spots = margin * pow(0.5 - 0.5 * cos(th * 21.0), 3.0);
  float edge = wing * (1.0 - smoothstep(aa * 2.0, aa * 2.0 + 0.05, reach - rho));
  // the wing's tilt to the light, in the butterfly's own frame (x across, y along, z to the eye)
  vec2 sunS = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
  vec3 lb = vec3(sunS.x * head.y - sunS.y * head.x, dot(sunS, head), dot(uSun, -d));
  float lift = sqrt(max(1.0 - open * open, 0.0));
  float shade = 0.3 + 0.7 * clamp(0.5 + 0.5 * dot(vec3(-sign(p.x) * lift, 0.0, open), lb), 0.0, 1.0);
  // a curved wing: lighter across its swell and along its leading edge, darker at the body
  float camber = (0.55 + 0.45 * sin(m * 2.6 + 0.3)) * (0.85 + 0.3 * smoothstep(0.5, 1.15, th));
  // where the forewing lies over the hindwing, two layers show as one denser fold
  float fold = smoothstep(0.0, 0.05, min(fore, hind) - rho);
  float body = exp(-p.x * p.x / (0.0014 + aa * aa * 0.2)) * (1.0 - smoothstep(0.24, 0.36, abs(p.y)));
  // two antennae from the head
  vec2 pa = vec2(abs(p.x), p.y) - vec2(0.0, 0.3), ba = vec2(0.2, 0.34);
  vec2 da = pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  float feelers = exp(-dot(da, da) / (0.0004 + aa * aa * 0.2));
  // ice with the accent in it, and an iridescence that runs out along the wing and shifts as it beats
  vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + uFlyK[i].w + 0.45 * m + 0.1 * th + 0.15 * open));
  vec3 frostCol = mix(mix(vec3(0.84, 0.92, 1.0), uTint, 0.45), hue, 0.36);
  float light = wing * ((0.07 + 0.09 * m) * camber * (1.0 + 0.4 * fold) + veins * 0.13 + cell * 0.07 + margin * 0.09 + spots * 0.16) + edge * 0.2;
  vec3 col = frostCol * light * shade + vec3(body * 0.5 + feelers * 0.2);
  col += frostCol * exp(-r2 * 3.0) * 0.03;
  return vec4(col, t);
}
`;

  const CRYSTAL_FS = HEADER + CAMERA + NOISE + LIFE + `
uniform mat3 uToLocal, uToWorld;
uniform sampler2D uLand;
uniform vec3 uAccent, uAtmoDay, uAtmoTwi, uOkCol;
uniform float uTime, uAtmoGain;
uniform float uMono;
uniform vec4 uSel, uOrig;
uniform vec3 uPlanetPx;     // the planet's disc on screen, in framebuffer pixels: centre, radius
uniform sampler2D uCloudN;  // the crystal's cloud noise on the sphere, by longitude and latitude
uniform float uHigh;        // the monochrome light variant
uniform float uCloudT;      // the cloud clock, seconds: it runs with the globe's slow turn
uniform float uSwirl;       // 1 while connecting: the clouds turn faster and glow brighter
uniform vec4 uTune;         // a look stand's factors for cloud density, cloud glow and the wall mist (1 in the app)
uniform float uLifeT;       // the clock of what lives inside the crystal, seconds: it stands still with reduced motion
uniform sampler2D uFrost;   // frost ferns on the inside of the glass, by longitude and latitude
uniform mat3 uDust[2];      // space into the frame of each shell of star dust: the globe's own, behind it by the water's lag
uniform float uStir;        // 1 while the glass is turned or the water still turns in it, fading out after
uniform mat3 uToMist;       // space into the frame of the mist: the globe's own, behind it by the lag of the water by the wall
uniform float uWater;       // 1: the ball is full of water; 0 leaves the water out
uniform samplerCube uSkyMap;         // the sky's own map and its colours and gain, as the sky pass has them
uniform vec3 uSkyA, uSkyB, uSkyM;
uniform float uSkyK;
out vec4 o;

// A dust of small stars on a sphere of radius rr inside the ball. It turns with the globe, carried by
// the water in it: toDust takes space into the dust's own frame. Every star twinkles at its own pace
// with a faint shimmer of colour, some pulse slowly and now and then one flares; the brightest carry
// thin rays, four or six. Every star is also a grain with two facets: as the globe turns, or the eye
// moves, a facet passes between the light and the eye and the grain flashes, as glitter does. At
// rest that is a faint extra light on a few grains; a turn by hand brings it out in full. A star
// keeps at least a pixel's width and dims for it, so the dust never shimmers by itself.
vec3 starDust(vec3 C, vec3 d, mat3 toDust, float rr, float scale, float density, float seed){
  float b = dot(C, d);
  float di = b * b - (dot(C, C) - rr * rr);
  if (di <= 0.0) return vec3(0.0);
  float t = -b - sqrt(di);
  vec3 q = (toDust * ((C + d * t) / rr)) * scale;
  vec3 i = floor(q), f = fract(q);
  vec3 o3 = step(0.5, f) - 1.0;
  float px = uPx * t / rr * scale;   // one pixel, in cells
  float rad = max(0.09, px * 0.9);
  float energy = pow(0.09 / rad, 2.2);
  // the screen's axes in the dust's own frame: the rays lie along them
  vec3 ax = toDust * uCamR, ay = toDust * uCamU;
  // halfway between the light and the eye, in that frame: a facet turned that way flashes
  vec3 hf = toDust * normalize(uSun - d);
  vec3 acc = vec3(0.0);
  for (int z = 0; z < 2; z++) for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++){
    vec3 c = o3 + vec3(float(x), float(y), float(z));
    if (hash13(i + c + seed + 17.0) > density) continue;
    vec3 h = hash33(i + c + seed);
    vec3 v = c + h - f;
    float tw = 0.5 + 0.5 * sin(uLifeT * (0.7 + 2.6 * h.y) + 6.2831853 * h.z);
    float pulse = h.y > 0.7 ? 0.6 + 0.4 * sin(uLifeT * 0.35 + 40.0 * h.z) : 1.0;
    float flash = pow(max(sin(uLifeT * (0.09 + 0.07 * h.z) + 6.2831853 * h.x), 0.0), 300.0);
    vec3 g = hash33(i + c + seed + 31.0) * 2.0 - 1.0;
    vec3 n1 = normalize(g + 1e-3), n2 = normalize(cross(n1, g.yzx + vec3(0.37, -0.61, 0.23)) + 1e-5);
    float glint = pow(max(abs(dot(n1, hf)), abs(dot(n2, hf))), 160.0) * (0.3 + 0.7 * uStir);
    float light = (1.0 - smoothstep(rad * 0.2, rad, length(v))) * energy;
    float rayed = step(0.9, h.x);
    // a grain that flashes throws short rays of its own
    if (rayed + glint > 0.1){
      vec2 s = vec2(dot(v, ax), dot(v, ay));
      float len = (0.2 + 0.34 * h.z) * (rayed * (1.0 + 1.5 * flash) + 0.8 * glint), w = max(0.012, px * 0.7);
      float rays;
      if (h.y > 0.66){
        vec2 r1 = vec2(s.x * 0.5 + s.y * 0.8660254, s.y * 0.5 - s.x * 0.8660254);
        vec2 r2 = vec2(s.x * 0.5 - s.y * 0.8660254, s.y * 0.5 + s.x * 0.8660254);
        rays = exp(-abs(s.y) / w) * max(1.0 - abs(s.x) / len, 0.0) + exp(-abs(r1.y) / w) * max(1.0 - abs(r1.x) / len, 0.0) + exp(-abs(r2.y) / w) * max(1.0 - abs(r2.x) / len, 0.0);
      } else {
        rays = exp(-abs(s.y) / w) * max(1.0 - abs(s.x) / len, 0.0) + exp(-abs(s.x) / w) * max(1.0 - abs(s.y) / len, 0.0);
      }
      light += rays * rays * 0.45 * min(1.0, 0.03 / w);
    }
    vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + h.z + 0.25 * tw));
    // (nearly half the grains are the accent's own colour; the rest are white with a shimmer)
    vec3 grain = g.x > 0.1 ? mix(vec3(1.0), uTint * 1.25, 0.8) : mix(vec3(1.0), hue, 0.3);
    acc += light * (grain * (0.2 + 0.8 * h.x * h.x) * (0.45 + 0.55 * tw) * pulse * (1.0 + 3.0 * flash) + mix(vec3(1.0), grain, 0.4) * 3.4 * glint);
  }
  return acc;
}

// The flow the crystal's clouds follow: a few vortices that turn with the globe, each with its
// core's angular speed in radians per second of the cloud clock. advect() takes a point back along
// the flow by tau seconds, so the noise read there has been carried round the vortex.
const vec4 VORTEX[3] = vec4[3](vec4(0.55, 0.32, 0.77, 0.022), vec4(-0.62, -0.28, 0.73, -0.018), vec4(0.12, 0.84, -0.53, 0.015));
vec3 advect(vec3 p, float tau){
  for (int i = 0; i < 3; i++){
    vec3 a = normalize(VORTEX[i].xyz);
    // a standing twist of 80 s worth of turning gives each vortex its spiral arms; tau winds it on
    float th = -VORTEX[i].w * (tau + 80.0) * exp((dot(p, a) - 1.0) / 0.07);
    float c = cos(th), s = sin(th);
    p = p * c + cross(a, p) * s + a * dot(a, p) * (1.0 - c);
  }
  return p;
}
vec2 sphereUv(vec3 q){
  return vec2(atan(-q.z, q.x) / 6.2831853 + 0.5, 0.5 - asin(clamp(q.y, -1.0, 1.0)) / 3.14159265);
}

// The crystal's mist at a point, from the noise carried along the flow in two phases (uvA, uvB,
// weighted wA and 1 - wA): soft puffs without an edge, thin around and dense in the heart. On the
// outer shell (kind 0) the land gathers them, so the continents show only as brighter mist; the inner
// shells (kind 1) hold free puffs for depth. raw is the noise itself, which also gives the mist along
// the rim its billows. The ramps sit on the noise's spread (masses and billows: mean 0.52, deviation
// 0.13); blending two phases narrows that spread, so the blend is stretched back to it.
float cloudField(vec2 uvA, vec2 uvB, float wA, vec2 uvLand, float kind, float lod, out float raw){
  vec4 n = mix(textureLod(uCloudN, uvB, lod), textureLod(uCloudN, uvA, lod), wA);
  raw = 0.52 + (n.r * 0.7 + n.g * 0.3 - 0.52) * inversesqrt(wA * wA + (1.0 - wA) * (1.0 - wA));
  // the billows swell every puff into rounded lumps, like a cauliflower, without spreading it
  float lump = 0.45 + 1.1 * smoothstep(0.32, 0.78, n.g);
  if (kind > 0.5){
    float p = smoothstep(0.7, 0.94, raw);
    return p * p * 0.22 * lump;
  }
  float land = smoothstep(0.1, 0.7, textureLod(uLand, uvLand, 3.0).b);
  float m = smoothstep(0.5, 0.92, raw + 0.14 * land);
  return m * m * m * (0.06 + 0.6 * land) * lump;
}

// Long strands of mist inside the glass that turn with the globe: two along parallels, two along
// tilted great circles. Each runs along part of its circle, thin, and fades out towards both ends.
float strands(vec3 L){
  float s = 0.0;
  for (int i = 0; i < 4; i++){
    float off, ang;
    if (i < 2){
      off = L.y - (i == 0 ? 0.45 : -0.32);
      ang = atan(-L.z, L.x);
    } else {
      vec3 ax = i == 2 ? vec3(0.42, 0.88, 0.22) : vec3(-0.3, 0.9, -0.31);
      vec3 tx = normalize(cross(ax, vec3(0.0, 0.0, 1.0)));
      off = dot(L, ax);
      ang = atan(dot(L, cross(ax, tx)), dot(L, tx));
    }
    float u = fract(ang / 6.2831853 + 0.5 + float(i) * 0.29);
    float along = smoothstep(0.0, 0.14, u) * (1.0 - smoothstep(0.28, 0.46, u));
    float w = 0.022 + 0.009 * sin(u * 29.0 + float(i) * 2.0);
    s += exp(-off * off / (w * w)) * along;
  }
  return s;
}

// A few glints inside the ball: four-ray stars that turn with it.
const vec3 GLINTS[5] = vec3[5](vec3(0.38, 0.52, 0.5), vec3(-0.52, 0.22, 0.58), vec3(0.2, -0.58, 0.48), vec3(-0.36, -0.3, -0.62), vec3(0.6, -0.08, -0.42));
vec3 glints(vec3 C, vec3 d, float rPx){
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 5; i++){
    vec3 w = GLINTS[i] * uToMist - C;
    float t = dot(w, d);
    if (t <= 0.0) continue;
    vec3 off = w - d * t;
    vec2 s = abs(vec2(dot(off, uCamR), dot(off, uCamU))) / (uPx * t);   // framebuffer pixels from the ray
    float reach = rPx * (0.035 + 0.012 * float(i % 3));
    // only the pixels on its rays: elsewhere a glint adds nothing
    if (min(s.x, s.y) > 5.0 || max(s.x, s.y) > reach) continue;
    vec2 a = 1.0 - s / reach;
    float rays = exp(-s.y / 0.55) * a.x * a.x * a.x + exp(-s.x / 0.55) * a.y * a.y * a.y;
    float core = exp(-dot(s, s) / 1.8);
    acc += vec3(0.94, 0.96, 1.0) * (rays * 0.55 + core * 0.9) * (0.75 + 0.25 * sin(uTime * 1.1 + float(i) * 2.4));
  }
  return acc;
}

// The selected server and the user's own place: a soft glow on the glass around their stars.
vec3 crystalBeacons(vec3 L){
  vec3 col = vec3(0.0);
  if (uSel.w > 0.001){
    float a = length(L - uSel.xyz);
    float ph = fract(uTime * 0.3);
    float ring = (a - 0.025 - ph * 0.07) / 0.0035;
    // the accent's glow round a white heart
    col += (mix(uAccent, uTint, 0.8) * (exp(-a * a / 0.0036) * 0.2 + exp(-ring * ring) * (1.0 - ph) * 0.15) + uAccent * exp(-a * a / 0.000196) * 0.45) * uSel.w;
  }
  if (uOrig.w > 0.001){
    float a = length(L - uOrig.xyz);
    col += uOkCol * (exp(-a * a / 0.0016) * 0.08 + exp(-a * a / 0.0001) * 0.35) * uOrig.w;
  }
  return col;
}

// The crystal of the monochrome style: a ball of clear ice with a thick glass wall. Inside, soft mist
// on its shells gathers towards the rim, where the view runs longest through it, over a thin haze;
// a few long strands and glints. A pale ice fills the ball, with soft shafts of light in it, star
// dust, snow and butterflies of frosted light; frost lies on the glass. The colour comes
// premultiplied by its alpha: where the ball is clear, a little of the sky behind it shows through.
vec4 crystal(vec3 C, vec3 d, vec3 N, float h, float pxEdge){
  vec3 V = -d;
  // the accent at a half-tone's brightness: the colour of what lies in shade inside the ball
  vec3 shadeCol = min(uTint * (0.7 / max(dot(uTint, vec3(0.2126, 0.7152, 0.0722)), 0.25)), vec3(1.5));
  float nv = max(dot(N, V), 0.0);
  float b = dot(C, d), cd = dot(C, C);
  float rPx = max(uPlanetPx.z, 1.0);
  // the noise map has 1024 texels round the globe: its level follows texels per screen pixel
  float lod0 = log2(max(163.0 / rPx, 1.0));
  float detail = smoothstep(500.0, 900.0, rPx);
  vec3 sl = uToMist * uSun;   // the sun in the mist's own frame
  // in the light variant the side away from the sun is shaded more, so the white mist keeps a form
  float litFloor = mix(0.18, 0.08, uHigh);
  // light scattered towards the eye is stronger where the mist is seen against the sun
  float forward = 1.0 + 0.6 * pow(max(dot(d, uSun), 0.0), 3.0);
  // the side of the disc towards the light, on screen: the mist along the wall gathers there
  vec2 sp0 = gl_FragCoord.xy - uPlanetPx.xy;
  vec2 sunScr = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
  float towardSun = dot(sp0, sunScr) / max(length(sp0) * length(sunScr), 1e-4);
  float phi0 = atan(sp0.y, sp0.x);
  // The clouds run three times the cloud clock, so their drift and the vortices' turning show within
  // a few seconds. In two phases half a period (30 s of that) apart: the noise is carried along the
  // flow for at most a period and starts over while its weight is nought, so shapes billow and change
  // without the flow winding up.
  float ct = uCloudT * 3.0;
  float ph = fract(ct / 30.0);
  float tauA = ph * 30.0, tauB = fract(ph + 0.5) * 30.0;
  float wA = 1.0 - abs(2.0 * ph - 1.0);
  // Front to back: the near half of the outer shell, two inner shells, then the far half of the outer
  // shell, which only glows softly through the glass. The shells sit at different depths and drift
  // round the globe at their own pace, the inner ones slower, so the layers slide past each other.
  vec3 acc = vec3(0.0);
  float T = 1.0, Tnear = 1.0;
  vec4 shellA = vec4(0.0), shellT = vec4(1e9);
  for (int k = 0; k < 4; k++){
    float inner = (k == 1 || k == 2) ? 1.0 : 0.0, far = k == 3 ? 1.0 : 0.0;
    float r = k == 1 ? 0.875 : k == 2 ? 0.82 : 0.93;
    float drift = (k == 1 ? 0.00065 : k == 2 ? 0.0005 : 0.0008) * ct + (k == 1 ? 0.21 : k == 2 ? 0.37 : 0.0);
    float disc = b * b - (cd - r * r);
    if (disc > 0.0 && T > 0.02){
      float t = k == 3 ? -b + sqrt(disc) : -b - sqrt(disc);
      vec3 Pn = (C + d * t) / r;
      vec3 Ls = uToMist * Pn;
      vec2 uvLand = sphereUv(Ls);
      // Every layer reads the flow in both phases. One phase alone jumps back each time it starts
      // over: the far half of the outer shell once did, and the whole ball twitched with it.
      vec3 LA = advect(Ls, tauA), LB = advect(Ls, tauB);
      vec2 uvA = sphereUv(LA) + vec2(drift, 0.0);
      vec2 uvB = sphereUv(LB) + vec2(drift, 0.0);
      // the cosine can round past 1 at the middle of the disc: kept in range, or pow() below gives NaN
      float mu = clamp(abs(dot(Pn, d)), 0.06, 1.0);
      float lod = lod0 + 0.5 * log2(1.0 / mu) + 4.0 * far;
      float spread = inversesqrt(wA * wA + (1.0 - wA) * (1.0 - wA));   // two phases blended narrow the noise: this stretches it back
      float raw, dens = cloudField(uvA, uvB, wA, uvLand, inner, lod, raw), strand = 0.0;
      if (k == 0){
        if (detail > 0.0){
          // close up, fine fibres give the mist its texture: drawn out along the parallels and bent
          // a little, so they read as wisps rather than grain. The flow carries them with the puffs,
          // in the same two phases and with the shell's own drift.
          vec3 bend = vec3(gnoise(Ls * 9.0), gnoise(Ls * 9.0 + 7.0), gnoise(Ls * 9.0 + 13.0)) * 2.5;
          float turned = 6.2831853 * drift, tc = cos(turned), ts = sin(turned);
          vec3 qA = vec3(LA.x * tc + LA.z * ts, LA.y, LA.z * tc - LA.x * ts) * 70.0 + bend;
          vec3 qB = vec3(LB.x * tc + LB.z * ts, LB.y, LB.z * tc - LB.x * ts) * 70.0 + bend;
          float fibA = (0.5 + gnoise(qA * vec3(1.0, 3.0, 1.0))) * 0.65 + (0.5 + gnoise(qA * vec3(2.2, 6.6, 2.2) + 5.0)) * 0.35;
          float fibB = (0.5 + gnoise(qB * vec3(1.0, 3.0, 1.0))) * 0.65 + (0.5 + gnoise(qB * vec3(2.2, 6.6, 2.2) + 5.0)) * 0.35;
          float fib = 0.5 + (mix(fibB, fibA, wA) - 0.5) * spread;
          dens *= mix(1.0, 0.45 + fib * 1.1, detail);
        }
        // the strands run along the rim; through the middle of the disc they fade out, so none
        // crosses it as a straight line
        strand = strands(Ls) * smoothstep(0.15, 0.75, 1.0 - mu);
      }
      // A ray that meets a shell at a slant runs longer through it, so the mist gathers towards the
      // rim. A thin haze through the whole outer shell only shows there: face-on it is nearly nothing.
      // The strands thicken less towards the rim, so they stay soft along it.
      float slant = 1.0 / mu;
      // Face-on the mist is thinner still, so the middle of the ball stays dark and clear (less so
      // close up, where the middle is all there is to see). In the light variant the mist is denser,
      // or white on light would vanish. The haze along the rim billows with the noise.
      float faceOn = mix(0.42 + 0.48 * detail, 1.0, pow(max(1.0 - mu, 0.0), 1.5));
      float haze = 0.018 * (1.0 - inner) * pow(slant, 2.2) * (0.3 + 1.6 * smoothstep(0.42, 0.72, raw));
      // a wide band of billowing mist along the inner wall, thickest on the side towards the light;
      // its inner edge dissolves into the clear middle
      float band = k == 0 ? smoothstep(0.5, 0.88, h) * (0.45 + 0.55 * smoothstep(-0.5, 0.6, towardSun)) * (0.35 + 1.3 * smoothstep(0.35, 0.75, raw)) : 0.0;
      // under the clumps a thin unbroken haze, so that no hole opens between them
      float veil = 0.0;
      if (k == 2){
        float soft = mix(textureLod(uCloudN, uvB, 3.0).r, textureLod(uCloudN, uvA, 3.0).r, wA);
        veil = (0.05 + 0.24 * smoothstep(0.36, 0.7, 0.5 + (soft - 0.5) * spread)) * pow(slant, 0.4);
      }
      // and it flows slowly along the wall, as the snow does in a glass globe
      band *= 0.82 + 0.18 * sin(3.0 * phi0 - 0.015 * ct) + 0.1 * sin(7.0 * phi0 + 1.3 + 0.025 * ct);
      // Fuller towards the wall, by the density and glow chosen on the look stand (1.35 and 1.3);
      // the middle keeps its dark depth.
      float full = smoothstep(0.08, 0.45, 1.0 - mu);
      float od = (dens * (1.4 + uHigh) * slant * faceOn + strand * 0.35 * pow(slant, 0.3) + haze + veil) * (1.0 + 0.35 * full) * uTune.x;
      float lit = litFloor + (1.0 - litFloor) * smoothstep(-0.5, 0.8, dot(Pn, uSun));
      // On the dark side the mist thins out as well as dims, so it fades into the dark instead of
      // turning grey; the band along the wall keeps more of itself there. The light variant keeps
      // all of it: its shade gives the form there.
      float aMist = (1.0 - exp(-od)) * mix(mix(0.1, 1.0, lit), 1.0, uHigh);
      float aBand = (1.0 - exp(-band * 0.5 * uTune.z)) * mix(mix(0.5, 1.0, lit), 1.0, uHigh);
      float a = (1.0 - (1.0 - aMist) * (1.0 - aBand)) * (1.0 - 0.93 * far);
      float shade = 1.0;
      if (k == 0 && dens > 0.01){
        // the mist a little towards the sun: where it thickens that way, this side lies in its shade
        float cl = sqrt(max(1.0 - Ls.y * Ls.y, 1e-4));
        vec2 toSun = vec2(dot(sl, vec3(Ls.z, 0.0, -Ls.x)) / (6.2831853 * cl * cl), -dot(sl, vec3(-Ls.y * Ls.x, cl * cl, -Ls.y * Ls.z)) / (3.14159265 * cl)) * 0.05;
        float rawSun;
        // in the light variant the shade is deeper, so the white mist keeps its form against the light
        // the side towards the light gets a bright lining
        // each lump shades the side of its neighbour away from the light: that relief is their volume
        shade = clamp(1.0 + (2.6 + 0.6 * uHigh) * (dens - cloudField(uvA + toSun, uvB + toSun, wA, uvLand + toSun, inner, lod + 1.0, rawSun)), 0.42 - 0.12 * uHigh, 1.5);
      }
      // Brighter along the lit rim, where more light is scattered towards the eye, and while
      // connecting. Thin mist stays dark and clear; where it thickens, its heart glows nearly white.
      float heart = smoothstep(0.12, 0.8, a);
      float glow = mix(0.15, 1.0, lit) * shade * forward * (1.0 + 1.3 * (1.0 - mu) * lit) * (0.3 + 1.3 * heart) * (1.0 - 0.45 * far) * (1.0 + 0.3 * uHigh) * (1.0 + 0.35 * uSwirl) * (1.0 + 0.3 * full) * uTune.y;
      // white where the light falls, the accent in the mist's own shade
      vec3 tone = mix(mix(vec3(0.62, 0.68, 1.0), shadeCol, 0.8), vec3(1.0), smoothstep(0.25, 0.85, lit * min(shade, 1.0)));
      acc += T * a * glow * tone;
      T *= 1.0 - a;
      shellA[k] = a;
      shellT[k] = t;
    }
    if (k == 2) Tnear = T;
  }
  // The ball is not empty. A pale ice fills it, lighter towards the wall and deeper in the middle.
  // The light that enters on the lit side bleeds through it and fades across the ball, in soft
  // shafts that lie along the light and shift slowly, as light does through water or ice.
  float wallK = smoothstep(0.0, 0.95, h);
  vec2 sunDir = sunScr / max(length(sunScr), 1e-4);
  float deep = 1.0 - dot(sp0, sunDir) / rPx;                         // 0 at the lit limb, 2 at the far one
  float across = dot(sp0, vec2(-sunDir.y, sunDir.x)) / rPx;
  float shafts = 0.5 + 0.25 * sin(across * 11.0 + 0.6 * sin(deep * 2.4 + 0.11 * uLifeT) + 0.07 * uLifeT) + 0.25 * sin(across * 23.0 + 1.7 - 0.05 * uLifeT + 0.8 * sin(deep * 3.1 - 0.09 * uLifeT));
  // (the ice and the light in it are the accent's: deeper in the middle, paler by the wall)
  vec3 fill = mix(mix(vec3(0.3, 0.37, 0.6), shadeCol * 0.6, 0.75), mix(vec3(0.74, 0.82, 1.0), shadeCol, 0.55), wallK) * (0.02 + 0.05 * wallK) + mix(vec3(0.6, 0.72, 1.0), shadeCol, 0.65) * 0.11 * exp(-deep * 1.6) * (0.5 + 1.1 * shafts * shafts);
  // in the light variant light on light would wash the ball out: there the ice is thinner
  fill *= Tnear * (1.0 - 0.7 * uHigh);
  // What lives inside, between the near mist and the far: two depths of star dust and butterflies.
  // Each is dimmed by the shells of mist the ray has crossed before it. (The snow is drawn apart.)
  vec3 life = mix(vec3(0.9, 0.94, 1.0), uTint, 0.12) * (starDust(C, d, uDust[0], 0.52, 40.0, 0.5, 71.0) * 2.4 + starDust(C, d, uDust[1], 0.76, 54.0, 0.42, 37.0) * 1.8) * Tnear;
  for (int i = 0; i < 5; i++){
    vec4 l = flyLight(C, d, i);
    if (l.w <= 0.0) continue;
    vec4 behind = step(shellT, vec4(l.w));
    vec4 through = 1.0 - shellA * behind;
    life += l.rgb * through.x * through.y * through.z * through.w;
  }
  // The glass: a bright outer edge, a thin darker gap inside it, then a soft light band where the
  // inner wall turns; along the lit rim a few long arcs of reflected light.
  float sunside = smoothstep(-0.4, 0.7, dot(N, uSun));
  float e = (1.0 - h) / (pxEdge * 1.2);
  float outerEdge = exp(-e * e);
  float bw = (h - 0.952) / 0.022;
  float band = exp(-bw * bw);
  float wall = smoothstep(0.935, 0.96, h) * (1.0 - 0.85 * smoothstep(0.975, 0.99, h));
  vec3 glass = vec3(outerEdge * (0.8 + 0.8 * sunside) + band * (0.28 + 0.35 * sunside) + wall * 0.06);
  vec2 sp = gl_FragCoord.xy - uPlanetPx.xy;
  float phi = atan(sp.y, sp.x);
  float phiS = atan(dot(uSun, uCamU), dot(uSun, uCamR));
  float arcs = 0.0;
  for (int i = 0; i < 3; i++){
    float pc = phiS + (i == 0 ? -0.35 : i == 1 ? 0.3 : 0.75);
    float halfLen = i == 0 ? 0.6 : i == 1 ? 0.45 : 0.26;
    float hr = i == 0 ? 0.979 : i == 1 ? 0.962 : 0.97;
    float dphi = abs(mod(phi - pc + 3.14159265, 6.2831853) - 3.14159265);
    float dh = (h - hr) / (pxEdge * (i == 1 ? 2.4 : 1.5));
    arcs += exp(-dh * dh) * (1.0 - smoothstep(halfLen * 0.35, halfLen, dphi)) * (i == 1 ? 0.16 : 0.32) * (0.3 + 0.7 * sunside);
  }
  glass += vec3(arcs);
  float fr = (1.0 - nv) * (1.0 - nv) * (1.0 - nv);
  glass += vec3(fr * (0.04 + 0.08 * sunside));
  // a rainbow of thin film on the glass only: along its edge and inner band, and in the arcs of light
  vec3 film = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + (1.0 - nv) * 1.6 + phi * 0.16 + 0.1));
  glass += (film - 0.5) * (band * 0.45 + outerEdge * 0.35 + arcs * 0.7) * (0.35 + 0.65 * sunside);
  vec3 Hh = normalize(uSun + V);
  float nh = max(dot(N, Hh), 0.0);
  glass += vec3(1.0) * pow(nh, 6000.0) * 0.8;
  // Frost on the inside of the glass: its ferns show where the wall is seen aslant, towards the rim,
  // and turn with the globe; along the rim itself the ice glitters.
  vec3 Ng = uToLocal * N;
  float frost = textureLod(uFrost, sphereUv(Ng), log2(max(163.0 / rPx, 1.0)) + 0.6 * log2(1.0 / max(nv, 0.15))).r;
  float rimK = smoothstep(0.55, 0.95, h) * (1.0 - smoothstep(0.985, 1.0, h));
  // (the light variant draws the frost in ink instead)
  glass += mix(vec3(0.84, 0.92, 1.0), shadeCol, 0.5) * frost * rimK * (0.1 + 0.2 * sunside) * (1.0 - uHigh);
  glass += vec3(1.0) * pow(hash13(floor(Ng * 210.0)), 40.0) * smoothstep(0.86, 0.97, h) * (0.3 + 0.7 * sunside) * 0.5;
  // and a crust of small crystals lies along it
  glass += mix(vec3(0.9, 0.95, 1.0), shadeCol, 0.35) * pow(hash13(floor(Ng * 64.0)), 9.0) * smoothstep(0.9, 0.97, h) * (1.0 - smoothstep(0.985, 1.0, h)) * (0.25 + 0.75 * sunside) * 0.3;
  // how much of the sky behind shows through where the ball is clear: the glass dims it, so the ball
  // keeps a dark depth against bright nebulae
  float see = (1.0 - max(band, wall * 0.5)) * 0.1;
  // The ball is full of water, barely seen.
  vec3 water = vec3(0.0);
  if (uWater > 0.0){
    // What lies behind the ball shows through it bent, as through a ball of water, upside down and
    // small: the sky's own map read along the ray the water turns it to, in place of the straight view.
    vec3 din = refract(d, N, 0.752);
    vec3 nout = normalize(N + din * (2.0 * dot(-N, din)));
    vec3 dout = refract(din, -nout, 1.33);
    if (dot(dout, dout) < 0.5) dout = din;
    vec4 sk = texture(uSkyMap, dout);
    water += (uSkyM * sk.b * sk.b * 0.016 + uSkyA * (sk.r * 0.06 + sk.r * sk.r * 0.08) + uSkyB * sk.g * 0.04) * uSkyK * T * see * 3.0;
    // Faint streams of light lie in it, across the water's own turn, and are carried by that turn
    // with the snow; they show most while the water is stirred. Two sheets of them, one behind the
    // other, so they slide past each other as the eye moves.
    vec3 mid = C + d * (-b);
    float chord = sqrt(max(1.0 - h * h, 0.0));
    vec3 pa = uDust[0] * (mid - d * 0.3 * chord), pb = uDust[1] * (mid + d * 0.35 * chord);
    float sa = gnoise(vec3(pa.x * 1.5, pa.y * 6.5 + 0.02 * uLifeT, pa.z * 1.5));
    float sb = gnoise(vec3(pb.x * 1.9, pb.y * 8.0 - 0.015 * uLifeT, pb.z * 1.9) + 11.0);
    float streams = smoothstep(0.08, 0.42, sa) + 0.7 * smoothstep(0.1, 0.42, sb);
    water += mix(vec3(1.0), shadeCol, 0.45) * streams * streams * chord * (0.010 + 0.040 * uStir) * (1.0 - 0.8 * smoothstep(0.55, 0.9, h));
    // and the depth holds a trace of the accent
    water += shadeCol * 0.006 * chord * chord;
    water *= Tnear * uWater * (1.0 - 0.6 * uHigh);
  }
  // In the light variant light on light would vanish: there what lives inside also shades the mist
  // behind it, so it shows as a soft silhouette with its own tint.
  float shadeLife = uHigh * clamp(max(life.r, max(life.g, life.b)) * 3.0, 0.0, 1.0);
  vec3 rgb = (acc + T * (1.0 - see) * vec3(0.0018)) * (1.0 - 0.55 * shadeLife) + glints(C, d, rPx) * Tnear + fill + water + life * (1.0 - 0.4 * uHigh) + glass;
  // (with water in the ball the straight view through it gives way to the bent one)
  return vec4(rgb, 1.0 - T * see * (1.0 - uWater));
}

void main(){
  vec3 d = viewRay(gl_FragCoord.xy);
  vec3 C = uCamPos;
  float b = dot(C, d);
  float cc = dot(C, C) - 1.0;
  float h = sqrt(max(dot(C, C) - b * b, 0.0));
  if (b > 0.0 || h > 1.6){ o = vec4(0.0); return; }
  float aaw = uPx * sqrt(max(cc, 1e-4)) * 1.15;
  float cover = clamp((1.0 - h) / aaw + 0.5, 0.0, 1.0);
  float t = -b - sqrt(max(b * b - cc, 0.0));
  vec3 N = normalize(C + d * t);
  vec4 result = vec4(0.0);
  if (cover > 0.0){
    vec4 cr = crystal(C, d, N, h, aaw / 1.15);
    // the selected server's and the user's beacons stay over the glass: they are its only marks
    cr.rgb += crystalBeacons(uToLocal * N);
    result = cr * cover;
  }
  float hh = max(h - 1.0, 0.0) / 0.05;
  vec3 Nc = normalize(C + d * (-b));
  float ls = dot(Nc, uSun);
  float sunside = smoothstep(-0.5, 0.55, ls);
  float fwd = pow(max(dot(d, uSun), 0.0), 6.0);
  float k = exp(-hh * 2.8) + 0.16 * exp(-hh * 0.6);
  vec3 tint = mix(uAtmoTwi, uAtmoDay, smoothstep(-0.15, 0.45, ls));
  result.rgb += tint * k * (0.025 + 0.42 * sunside + 1.15 * fwd) * (1.0 - cover) * uAtmoGain;
  // the crystal's edge: a soft white glow hugging the glass, and a thin spectral fringe
  float e = (h - 1.0) / max(uPx * sqrt(max(cc, 1e-4)), 1e-6);
  vec3 f = (e - vec3(2.4, 1.5, 0.7)) / vec3(1.3, 1.1, 0.9);
  vec3 fringe = exp(-f * f);
  vec2 sp = gl_FragCoord.xy - uPlanetPx.xy;
  vec3 sheen = mix(mix(vec3(1.0), uTint, 0.55), 0.6 + 0.4 * cos(atan(sp.y, sp.x) + vec3(0.0, 2.1, 4.2)), 0.35);
  result.rgb += (fringe * (0.06 + 0.15 * sunside) + sheen * exp(-max(e, 0.0) / 3.5) * (0.04 + 0.08 * sunside)) * (1.0 - cover);
  // a soft shadow round the ball sets it off from the bright sky behind
  result.a = max(result.a, 0.7 * pow(1.0 - smoothstep(1.0, 1.45, h), 1.5) * (1.0 - cover));
  // while the style changes, the crystal fades in over the standard planet
  o = result * uMono;
}`;

  // Snow inside the monochrome globe: small six-fold ice crystals of four kinds, each a point
  // sprite. A flake is flat and tumbles: it is seen at its own tilt, and when it turns the light of
  // the lit side towards the eye it flares for a moment.
  const SNOW_VS = HEADER + CAMERA + `
layout(location=0) in vec3 aPos;      // in the globe's own frame, the globe's radius 1
layout(location=1) in vec3 aNormal;   // the flake's plane
layout(location=2) in vec3 aAxis;     // one of its arms
layout(location=3) in vec3 aProps;    // radius, kind, a number of its own
layout(location=4) in vec3 aSpeed;    // in the globe's frame, radii a second
uniform mat3 uToWorld;
uniform vec3 uSun, uTint;
uniform vec3 uPlanetPx;
uniform float uGain;
flat out vec4 vPlane;   // from an offset on screen, in the flake's radii, to the place on its plane
flat out vec4 vLook;    // kind, flare, a pixel and the sprite's half side in the flake's radii
flat out vec4 vColor;   // its light, and how strong its ink is in the light variant
flat out vec2 vSmear;   // how far it moves while the frame is taken, in its radii
void main(){
  vec3 P = uToWorld * aPos;
  vec4 c = projectWorld(P);
  gl_Position = c;
  float rpx = aProps.x * uRes.y / (2.0 * max(c.w, 0.1) * uTan.y);   // the flake's radius in pixels
  vec3 n = uToWorld * aNormal, a = uToWorld * aAxis, b = cross(n, a);
  vec2 A = vec2(dot(a, uCamR), dot(a, uCamU)), B = vec2(dot(b, uCamR), dot(b, uCamU));
  float det = A.x * B.y - A.y * B.x;
  det = (det < 0.0 ? -1.0 : 1.0) * max(abs(det), 0.35);            // edge on, it keeps a third of its width
  vPlane = vec4(B.y, -B.x, -A.y, A.x) / det;
  // it flares when it mirrors the sun to the eye, most on the side the light comes in
  vec3 V = normalize(uCamPos - P);
  float mirror = abs(dot(n, normalize(uSun + V)));
  float lit = smoothstep(-0.6, 0.7, dot(P, uSun));
  float flare = pow(mirror, 90.0) * (0.25 + 0.75 * lit);
  // the bright mist along the lit wall hides it
  vec2 sp = (c.xy / c.w * 0.5 + 0.5) * uRes - uPlanetPx.xy;
  vec2 sunScr = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
  float towardSun = dot(sp, sunScr) / max(length(sp) * length(sunScr), 1e-4);
  float wallMist = smoothstep(0.5, 0.88, length(sp) / max(uPlanetPx.z, 1.0)) * (0.45 + 0.55 * smoothstep(-0.5, 0.6, towardSun));
  float seen = (1.0 - 0.85 * wallMist) * uGain;
  // never thinner than a pixel and a third: a smaller flake keeps that size and dims
  float drawn = max(rpx, 1.3);
  float energy = rpx * rpx / (drawn * drawn);
  // a fast flake is drawn out along its way, as a camera would take it
  vec3 w = uToWorld * aSpeed;
  vSmear = vec2(dot(w, uCamR), dot(w, uCamU)) * (rpx / aProps.x) / 200.0 / drawn;
  float smear = length(vSmear);
  if (smear > 1.6) vSmear *= 1.6 / smear;
  smear = min(smear, 1.6);
  float side = 1.0 + max(2.6 * flare, smear);                       // room for the flare's rays and the smear
  gl_PointSize = 2.0 * drawn * side + 2.0;
  vLook = vec4(aProps.y, flare, 1.0 / drawn, side + 1.0 / drawn);
  vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + aProps.z));
  // (every third flake is the accent's, and so is its flare; the others are white ice)
  float own = step(0.66, fract(aProps.z * 7.0));
  vec3 ice = mix(vec3(0.86, 0.93, 1.0), uTint, 0.14 + 0.5 * own);
  float spread = 1.0 / (1.0 + 0.6 * smear);                         // the same light over a longer mark
  vColor = vec4(mix(ice, mix(hue, uTint, 0.3 + 0.6 * own), 0.4 * flare) * (0.42 + 0.38 * lit + 5.0 * flare) * energy * seen * spread, (0.34 + 0.45 * flare) * energy * seen * spread);
}`;
  const SNOW_FS = HEADER + `
flat in vec4 vPlane;
flat in vec4 vLook;
flat in vec4 vColor;
flat in vec2 vSmear;
uniform float uInk;     // 1 in the light variant: the flake's coverage for the ink, not its light
out vec4 o;
// How much of a pixel a shape covers at signed distance d from its edge (inside positive).
float cover(float d, float px){ return clamp(d / px + 0.5, 0.0, 1.0); }
// An arm of half-width w along x from x0 to x1. Thinner than a pixel, it keeps the pixel and dims.
float arm(vec2 q, float x0, float x1, float w, float px){
  float wide = max(w, 0.5 * px);
  return cover(wide - abs(q.y), px) * cover(q.x - x0, px) * cover(x1 - q.x, px) * (w / wide);
}
// A barb that leaves the arm at x0 at sixty degrees.
float barb(vec2 q, float x0, float len, float w, float px){
  vec2 v = q - vec2(x0, 0.0);
  return arm(vec2(v.x * 0.5 + v.y * 0.8660254, v.x * 0.8660254 - v.y * 0.5), 0.0, len, w, px);
}
void main(){
  vec2 c = vec2(gl_PointCoord.x * 2.0 - 1.0, 1.0 - gl_PointCoord.y * 2.0) * vLook.w;
  // the smear: every point along the flake's way within the frame shows the flake
  float way = length(vSmear);
  vec2 still = way > 1e-3 ? c - vSmear / way * clamp(dot(c, vSmear) / way, -way, way) : c;
  vec2 p = vec2(dot(vPlane.xy, still), dot(vPlane.zw, still));
  float r = length(p), px = vLook.z, flare = vLook.y;
  float shape = 0.0;
  if (r < 1.0 + px){
    // one sixth of the flake, its arm along x
    float ang = mod(atan(p.y, p.x), 1.0471976) - 0.5235988;
    vec2 q = r * vec2(cos(ang), abs(sin(ang)));
    int kind = int(vLook.x + 0.5);
    if (kind == 0){
      // a dendrite: an arm with three barbs to a side
      shape = max(arm(q, 0.0, 1.0, 0.05, px), max(barb(q, 0.32, 0.3, 0.04, px), max(barb(q, 0.54, 0.24, 0.04, px), barb(q, 0.76, 0.15, 0.04, px))));
    } else if (kind == 1){
      // a plain star: six arms, a fork near each tip
      shape = max(arm(q, 0.0, 1.0, 0.06, px), barb(q, 0.62, 0.22, 0.045, px));
    } else if (kind == 2){
      // a small plate with an arm from each corner
      float plate = cover(0.39 - (q.x * 0.8660254 + q.y * 0.5), px);
      shape = max(plate * 0.7, max(arm(q, 0.4, 1.0, 0.05, px), barb(q, 0.72, 0.17, 0.04, px)));
    } else {
      // broad arms that taper to a point
      shape = cover(0.03 + 0.2 * pow(max(1.0 - q.x, 0.0), 0.8) - q.y, px) * cover(1.0 - q.x, px) * 0.8;
    }
  }
  // the flare: a small star of light over the flake, upright
  float reach = vLook.w - px;
  vec2 fall = max(1.0 - abs(c) / reach, 0.0);
  float wide = max(0.1, 0.6 * px);
  float rays = (exp(-abs(c.y) / wide) * fall.x * fall.x + exp(-abs(c.x) / wide) * fall.y * fall.y) * 0.35 + exp(-dot(c, c) * 1.6) * 0.6;
  float light = shape + rays * flare;
  o = uInk > 0.5 ? vec4(0.0, 0.0, 0.0, min(shape * vColor.a, 0.7)) : vec4(vColor.rgb * light, 0.0);
}`;

  // Bubbles of air in the water of the monochrome globe: a clear middle that shows what lies behind
  // it a little bent, a thin rim of light in the accent, and the light's white glint on the side
  // the light comes from. The small ones are point sprites. The five large ones that stay are
  // squares of their own size, and each has a copy of its own of the picture behind it, so that
  // what shows through stays sharp however large the bubble is drawn.
  const BUBBLE_VS = HEADER + CAMERA + `
layout(location=0) in vec3 aPos;      // in the globe's own frame, the globe's radius 1
layout(location=1) in vec3 aProps;    // radius, how much of it is there, a number of its own (a large one: which copy is its own)
layout(location=2) in vec4 aBox;      // a large one: where its copy was taken on screen, its corner and one over its sides
uniform mat3 uToWorld;
uniform vec3 uSun;
uniform vec3 uPlanetPx;
uniform float uGain;
uniform vec4 uBox;          // the planet's square on screen, which the small ones share: its corner, one over its sides
uniform float uLarge;       // 1: the large bubbles, drawn as squares
flat out vec4 vLook;    // its radius in pixels, its strength, the light on its side of the ball, which copy is its own (-1: the shared one)
flat out vec3 vLight;   // the way to the light: to the right, up, towards the eye
flat out vec2 vAt;      // its centre, framebuffer pixels
flat out vec4 vBox;     // where the picture behind it was copied from
void main(){
  vec3 P = uToWorld * aPos;
  vec4 c = projectWorld(P);
  gl_Position = c;
  float rpx = aProps.x * uRes.y / (2.0 * max(c.w, 0.1) * uTan.y);
  // never under a pixel and a half across: a smaller bubble keeps that size and dims
  float drawn = max(rpx, 0.75);
  vAt = (c.xy / c.w * 0.5 + 0.5) * uRes;
  // the bright mist along the lit wall hides it, as it hides the snow
  vec2 sp = vAt - uPlanetPx.xy;
  vec2 sunScr = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
  float towardSun = dot(sp, sunScr) / max(length(sp) * length(sunScr), 1e-4);
  float wallMist = smoothstep(0.5, 0.88, length(sp) / max(uPlanetPx.z, 1.0)) * (0.45 + 0.55 * smoothstep(-0.5, 0.6, towardSun));
  gl_PointSize = 2.0 * drawn + 3.0;
  if (uLarge > 0.5){
    // (a corner of its square, a pixel and a half wider than the bubble)
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
    gl_Position.xy += corner * (drawn + 1.5) * 2.0 / uRes * c.w;
  }
  vLook = vec4(drawn, (1.0 - 0.8 * wallMist) * uGain * aProps.y * (rpx / drawn), smoothstep(-0.6, 0.7, dot(P, uSun)), uLarge > 0.5 ? aProps.z : -1.0);
  vLight = normalize(vec3(sunScr, dot(uSun, -uCamF)));
  vBox = uLarge > 0.5 ? aBox : uBox;
}`;
  const BUBBLE_FS = HEADER + `
flat in vec4 vLook;
flat in vec3 vLight;
flat in vec2 vAt;
flat in vec4 vBox;
uniform sampler2D uBehind;  // the picture behind the bubble, with the bubbles behind it: the planet's square, small, or the large ones' own copies side by side
uniform float uCopies;      // how many copies lie side by side there
uniform vec3 uTint;
uniform float uInk;         // 1 in the light variant: the bubble's coverage for the ink, not its light
out vec4 o;
void main(){
  vec2 c = (gl_FragCoord.xy - vAt) / vLook.x;   // from its centre, in its radii
  float r = length(c), px = 1.0 / vLook.x;
  float cover = clamp((1.0 - r) / px + 0.5, 0.0, 1.0);
  if (cover <= 0.0){ o = vec4(0.0); return; }
  float rr = min(r, 1.0);
  // how large it is drawn: a large bubble has room for a finer rim and more of the light's play
  float large = smoothstep(9.0, 20.0, vLook.x);
  // the rim: a thin ring, never thinner than a pixel and a third
  float ring = smoothstep(1.0 - max(0.2 - 0.11 * large, 1.3 * px), 1.0, rr);
  ring *= ring;
  float side = dot(c / max(r, 1e-4), normalize(vLight.xy + 1e-5));
  float crescent = smoothstep(0.5, 0.92, rr) * (1.0 - ring) * smoothstep(0.15, 1.0, -side);
  if (uInk > 0.5){
    // in pencil: the rim as a line, heavier on the side away from the light, a little shading
    // inside it there, and the whole inside a breath darker than the paper
    o = vec4(0.0, 0.0, 0.0, min((ring * (0.42 + 0.3 * smoothstep(-0.7, 0.7, -side)) + 0.12 * crescent + 0.05) * cover * vLook.y, 0.7));
    return;
  }
  // The rim's light, in the accent and whiter on the light's side; across from it a soft crescent
  // inside the rim, where the light that went through the bubble falls on its far wall.
  float rim = ring * (0.3 + 0.7 * smoothstep(-0.1, 1.0, side) + 0.25 * smoothstep(0.35, 1.0, -side));
  vec3 rimCol = mix(uTint * 1.15, vec3(1.0), 0.2 + 0.5 * smoothstep(0.2, 1.0, side));
  // (on a large bubble a thin film of colour runs round the rim)
  vec3 film = 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + atan(c.y, c.x) / 6.2831853 + 1.2 * rr));
  rimCol = mix(rimCol, mix(vec3(1.0), film, 0.55), 0.6 * large);
  // the glint: the light's small image on the surface, and a fainter one across from it; a large
  // bubble also mirrors the light as a long thin arc just inside its rim, on the light's side
  vec2 h = normalize(vLight + vec3(0.0, 0.0, 1.0)).xy;
  float spot = max(mix(0.17, 0.085, large), 1.1 * px);
  vec2 g1 = c - h * 0.82, g2 = c + h * 0.7;
  float glint = exp(-dot(g1, g1) / (spot * spot)) + 0.22 * exp(-dot(g2, g2) / (0.5 * spot * spot));
  float arc = exp(-pow((r - 0.84) / 0.028, 2.0)) * smoothstep(0.45, 1.0, side) * large;
  // Through it the view behind is a little bent: a bubble of air in water spreads the view, more
  // towards its rim; just inside the rim it darkens.
  vec2 bent = vAt + c * vLook.x * (1.2 + 1.0 * rr * rr);
  vec2 uv = (bent - vBox.xy) * vBox.zw;
  // (a copy of its own lies beside the others: kept clear of its neighbours' edges)
  uv = vLook.w < 0.0 ? clamp(uv, 0.0, 1.0) : vec2((vLook.w + clamp(uv.x, 0.004, 0.996)) / uCopies, clamp(uv.y, 0.004, 0.996));
  vec3 behind = texture(uBehind, uv).rgb * (1.0 - 0.3 * smoothstep(0.7, 0.97, rr)) * 0.92;
  float lit = 0.45 + 0.55 * vLook.z;
  // (a small bubble is its ring alone, a little stronger, with no glint: so it does not pass for a star)
  float small = 1.0 - smoothstep(1.6, 4.0, vLook.x);
  vec3 light = (rimCol * rim * (1.6 + 0.6 * small) + uTint * crescent * 0.16 + vec3(glint * 2.2 * (1.0 - small) + arc * 0.7)) * lit;
  o = vec4((behind + light) * cover * vLook.y, cover * vLook.y);
}`;

  const ARC_VS = HEADER + CAMERA + `
layout(location=0) in vec2 aVert;      // t, side
layout(location=1) in vec3 aA;
layout(location=2) in vec3 aB;
layout(location=3) in vec4 aP;         // lift, draw0, draw1, alpha
layout(location=4) in vec4 aC;         // rgb, style
uniform mat3 uToWorld;
uniform float uPx, uMono;
out float vT;
out float vSide;
out vec3 vWorld;
flat out vec4 vP;
flat out vec4 vC;
flat out float vFar;
vec3 arcPoint(float t){
  float ang = acos(clamp(dot(aA, aB), -1.0, 1.0));
  vec3 p = ang < 1e-4 ? aA : (sin((1.0 - t) * ang) * aA + sin(t * ang) * aB) / sin(ang);
  return normalize(p) * (1.0 + aP.x * sin(3.14159265 * t));
}
void main(){
  // 0 while both ends face the camera; 1 once one of them is a little beyond the limb
  vec3 cn = normalize(uCamPos);
  float behind = min(dot(uToWorld * aA, cn), dot(uToWorld * aB, cn)) - 1.0 / length(uCamPos);
  vFar = 1.0 - smoothstep(-0.08, 0.0, behind);
  float t = aVert.x;
  float dt = 0.004;
  vec3 P = uToWorld * arcPoint(t);
  vec3 Q = uToWorld * arcPoint(t < 1.0 - dt ? t + dt : t - dt);
  vec4 cp = projectWorld(P), cq = projectWorld(Q);
  vec2 sp = cp.xy / max(cp.w, 1e-4), sq = cq.xy / max(cq.w, 1e-4);
  vec2 dir = (sq - sp) * uRes;
  if (t >= 1.0 - dt) dir = -dir;
  dir = normalize(dir + 1e-6);
  vec2 n = vec2(-dir.y, dir.x);
  // monochrome routes are constellation lines: narrower, with little glow around them
  float width = (aC.w < 0.5 ? 3.4 : aC.w < 1.5 ? 2.4 : 2.0) * uPx * (1.0 - 0.25 * uMono);
  cp.xy += n * aVert.y * width / uRes * 2.0 * cp.w;
  gl_Position = cp;
  vT = t; vSide = aVert.y; vWorld = P; vP = aP; vC = aC;
}`;
  const ARC_FS = HEADER + `
uniform vec3 uCamPos;
uniform float uTime;
uniform float uPxAng;                  // view angle of one CSS pixel
uniform float uMono;
// What the alpha carries: nothing (0); in monochrome a soft dark band that lifts the line off white
// clouds (1); in its light variant the line's coverage, which the final pass inks (2).
uniform float uAlphaUse;
in float vT;
in float vSide;
in vec3 vWorld;
flat in vec4 vP;
flat in vec4 vC;
flat in float vFar;
out vec4 o;
void main(){
  // Behind the planet an arc is hidden, and past the disc's edge on screen it fades with vFar, so
  // an arc to an exit behind the limb ends on the edge instead of looping through the sky. With
  // both ends in view an arc never goes behind the planet and vFar is 0: vis stays exactly 1.
  float cl = length(uCamPos);
  float b = dot(uCamPos, normalize(vWorld - uCamPos));
  float onDisc = smoothstep(0.0, 14.0, (1.0 - sqrt(max(cl * cl - b * b, 0.0))) / (uPxAng * sqrt(max(cl * cl - 1.0, 1e-4))));
  float front = smoothstep(-0.03, 0.0, (dot(vWorld, uCamPos) - 1.0) / cl);
  float vis = 1.0 - (1.0 - onDisc) * vFar - onDisc * (1.0 - front);
  float draw = smoothstep(vP.y, vP.y + 0.015, vT) * (1.0 - smoothstep(vP.z - 0.004, vP.z, vT));
  float across = exp(-vSide * vSide * 3.0) * (1.0 - 0.7 * uMono);
  float core = exp(-vSide * vSide * 14.0);
  float style = vC.w;
  float intensity;
  if (style < 0.5){
    float pulses = 0.0;
    for (int i = 0; i < 3; i++){
      float pu = fract(uTime * 0.32 + float(i) / 3.0);
      pulses += exp(-pow((vT - pu) / 0.018, 2.0));
      float pd = fract(-uTime * 0.24 + float(i) / 3.0 + 0.17);
      pulses += exp(-pow((vT - pd) / 0.014, 2.0)) * 0.7;
    }
    float headGlow = vP.z < 0.999 ? exp(-pow((vT - vP.z) / 0.02, 2.0)) * 3.0 : 0.0;
    intensity = across * 0.55 + core * 0.9 + pulses * core * 2.2 + headGlow * across;
  } else if (style < 1.5){
    float ph = fract(vT * 42.0 - uTime * 1.2);
    float dash = smoothstep(0.35, 0.5, ph) * smoothstep(0.95, 0.8, ph);
    intensity = (across * 0.25 + core * 0.8) * (0.25 + 0.75 * dash);
  } else {
    float head = exp(-pow((vT - vP.z) / 0.05, 2.0));
    intensity = (across * 0.3 + core * 0.6) * (0.35 + 1.6 * head);
  }
  float endFade = smoothstep(0.0, 0.03, vT) * smoothstep(1.0, 0.97, vT);
  float fade = mix(1.0, endFade, 0.6);
  float shown = draw * vis * vP.w * fade;
  float alpha = uAlphaUse < 0.5 ? 1.0 : uAlphaUse < 1.5 ? exp(-vSide * vSide * 2.0) * 0.5 * shown * uMono : clamp(intensity * shown * 0.8, 0.0, 1.0);
  o = vec4(vC.rgb * intensity * draw * vis * vP.w * fade, alpha);
}`;

  const MARKER_VS = HEADER + CAMERA + `
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aPos;
layout(location=2) in vec4 aM;       // size px, kind, alpha, phase
layout(location=3) in vec3 aCol;
uniform mat3 uToWorld;
uniform float uPx, uMono;
out vec2 vUv;
flat out vec4 vM;
flat out vec3 vCol;
flat out float vS;
out float vFacing;
void main(){
  vec3 P = uToWorld * aPos * 1.004;
  vec3 toCam = normalize(uCamPos - P);
  // the mark of an exit beyond the limb sits on the limb itself
  vFacing = aM.y > 3.5 ? 1.0 : smoothstep(0.02, 0.28, dot(normalize(P), toCam));
  vec4 c = projectWorld(P);
  // a monochrome star carries four rays: its sprite is larger, the disc keeps its size inside it
  float s = aM.x * uPx * (1.0 + 0.9 * uMono);
  c.xy += aCorner * s / uRes * 2.0 * c.w;
  gl_Position = c;
  vUv = aCorner; vM = aM; vCol = aCol; vS = s;
}`;
  const MARKER_FS = HEADER + `
uniform float uTime, uMono;
uniform float uAlphaUse;             // as for the routes: nothing, a dark halo, or the ink's coverage
in vec2 vUv;
flat in vec4 vM;
flat in vec3 vCol;
flat in float vS;
in float vFacing;
out vec4 o;
void main(){
  vec2 uv = vUv * (1.0 + 0.9 * uMono);
  float r = length(uv);
  float kind = vM.y;
  float dotCore = exp(-r * r * 60.0);
  float halo = exp(-r * r * 9.0) * 0.25;
  float ring = 0.0;
  if (kind > 0.5 && kind < 1.5){
    float ph = fract(uTime * 0.5 + vM.w);
    ring = exp(-pow((r - 0.25 - ph * 0.6) / 0.035, 2.0)) * (1.0 - ph) * 0.9;
    ring += exp(-pow((r - 0.24) / 0.03, 2.0)) * 0.55;
  } else if (kind > 3.5){
    float ph = fract(uTime * 0.35 + vM.w);
    ring = exp(-pow((r - 0.2 - ph * 0.5) / 0.04, 2.0)) * (1.0 - ph) * 0.6;
  } else if (kind > 2.5){
    ring = exp(-pow((r - 0.3) / 0.04, 2.0)) * 0.7;
  }
  float a = (dotCore * 1.6 + halo + ring) * vM.z * vFacing;
  float rays = 0.0;
  if (uMono > 0.001){
    // four thin rays, about a pixel wide; the selected star's reach the whole sprite
    vec2 q = abs(vUv) * vS;
    float reach = vS * (kind > 0.5 && kind < 1.5 ? 1.0 : kind > 2.5 && kind < 3.5 ? 0.85 : 0.55);
    rays = (exp(-q.y / 0.75) * pow(max(1.0 - q.x / reach, 0.0), 2.0) + exp(-q.x / 0.75) * pow(max(1.0 - q.y / reach, 0.0), 2.0)) * 1.5 * uMono * vM.z * vFacing;
  }
  float alpha = 1.0;
  if (uAlphaUse > 1.5) alpha = clamp((dotCore * 1.6 + ring) * vM.z * vFacing + rays, 0.0, 1.0);
  else if (uAlphaUse > 0.5){
    // a dark disc and a wider dark cross under the light, so the star reads over white clouds
    vec2 q = abs(vUv) * vS;
    float reach = vS * (kind > 0.5 && kind < 1.5 ? 1.0 : kind > 2.5 && kind < 3.5 ? 0.85 : 0.55);
    float band = exp(-q.y / 1.8) * pow(max(1.0 - q.x / reach, 0.0), 2.0) + exp(-q.x / 1.8) * pow(max(1.0 - q.y / reach, 0.0), 2.0);
    alpha = clamp(max(exp(-r * r * 5.0) * 0.7, band * 0.55), 0.0, 1.0) * vM.z * vFacing * uMono;
  }
  o = vec4(vCol * (a + rays), alpha);
}`;

  const DOWN_FS = HEADER + `
uniform sampler2D uSrc;
uniform vec2 uSrcTexel, uDstRes;
uniform float uThreshold;
uniform int uFirst;
out vec4 o;
vec3 s(vec2 uv){ return texture(uSrc, uv).rgb; }
void main(){
  vec2 uv = gl_FragCoord.xy / uDstRes;
  vec2 t = uSrcTexel;
  vec3 a = s(uv + t * vec2(-2, 2)), b = s(uv + t * vec2(0, 2)), c = s(uv + t * vec2(2, 2));
  vec3 d = s(uv + t * vec2(-2, 0)), e = s(uv), f = s(uv + t * vec2(2, 0));
  vec3 g = s(uv + t * vec2(-2, -2)), h = s(uv + t * vec2(0, -2)), i = s(uv + t * vec2(2, -2));
  vec3 j = s(uv + t * vec2(-1, 1)), k = s(uv + t * vec2(1, 1)), l = s(uv + t * vec2(-1, -1)), m = s(uv + t * vec2(1, -1));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uFirst == 1){
    float br = max(col.r, max(col.g, col.b));
    float knee = uThreshold * 0.6;
    float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee + 1e-4);
    col *= max(soft, br - uThreshold) / max(br, 1e-4);
  }
  o = vec4(col, 1.0);
}`;
  const UP_FS = HEADER + `
uniform sampler2D uSrc;
uniform vec2 uSrcTexel, uDstRes;
uniform float uRadius;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uDstRes;
  vec2 t = uSrcTexel * uRadius;
  vec3 c = texture(uSrc, uv + t * vec2(-1, 1)).rgb + 2.0 * texture(uSrc, uv + t * vec2(0, 1)).rgb + texture(uSrc, uv + t * vec2(1, 1)).rgb
         + 2.0 * texture(uSrc, uv + t * vec2(-1, 0)).rgb + 4.0 * texture(uSrc, uv).rgb + 2.0 * texture(uSrc, uv + t * vec2(1, 0)).rgb
         + texture(uSrc, uv + t * vec2(-1, -1)).rgb + 2.0 * texture(uSrc, uv + t * vec2(0, -1)).rgb + texture(uSrc, uv + t * vec2(1, -1)).rgb;
  o = vec4(c / 16.0, 1.0);
}`;
  const FINAL_FS = HEADER + `
uniform sampler2D uHdr, uBloom;
uniform vec2 uRes;
uniform float uBloomK, uExposure, uTime;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 c = texture(uHdr, uv).rgb + texture(uBloom, uv).rgb * uBloomK;
  c *= uExposure;
  c = vec3(1.0) - exp(-c * 1.15);
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  vec2 p = uv - 0.5;
  c *= 1.0 - dot(p, p) * 0.42;
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;
  o = vec4(c, 1.0);
}`;
  // In the monochrome light variant the glass is drawn in ink as well: a thin graphite line just
  // outside its edge, and its clear inside a touch darker than the light around it, so the white mist
  // stands off. Light on light would not show, so the frost on the glass and the butterflies are
  // drawn in the same pencil, softly. The alpha keeps the coverage, as for the routes.
  const GLASS_INK_FS = HEADER + CAMERA + LIFE + `
uniform mat3 uToLocal;
uniform sampler2D uFrost;
uniform vec3 uPlanetPx;
out vec4 o;
void main(){
  vec3 d = viewRay(gl_FragCoord.xy);
  vec3 C = uCamPos;
  float b = dot(C, d), cc = dot(C, C);
  float h = sqrt(max(cc - b * b, 0.0));
  if (b > 0.0){ o = vec4(0.0); return; }
  float px = uPx * sqrt(max(cc - 1.0, 1e-4));   // one pixel at the limb, in planet radii
  float e = (h - 1.0) / px;
  float line = exp(-(e - 1.3) * (e - 1.3) / 0.7) * 0.8;
  float inside = clamp(0.5 - e, 0.0, 1.0) * 0.1;
  float ink = max(line, inside);
  if (h < 1.0){
    vec3 N = normalize(C + d * (-b - sqrt(max(b * b - cc + 1.0, 0.0))));
    vec3 Ng = uToLocal * N;
    float nv = max(dot(N, -d), 0.0);
    vec2 uv = vec2(atan(-Ng.z, Ng.x) / 6.2831853 + 0.5, 0.5 - asin(clamp(Ng.y, -1.0, 1.0)) / 3.14159265);
    float frost = textureLod(uFrost, uv, log2(max(163.0 / max(uPlanetPx.z, 1.0), 1.0)) + 0.6 * log2(1.0 / max(nv, 0.15))).r;
    ink = max(ink, frost * smoothstep(0.55, 0.95, h) * (1.0 - smoothstep(0.985, 1.0, h)) * 0.2);
    float life = 0.0;
    for (int i = 0; i < 5; i++){
      vec4 l = flyLight(C, d, i);
      life = max(life, max(l.r, max(l.g, l.b)));
    }
    // the mist along the lit wall hides them, as it does in the dark variant
    vec2 sp = gl_FragCoord.xy - uPlanetPx.xy;
    vec2 sunScr = vec2(dot(uSun, uCamR), dot(uSun, uCamU));
    float towardSun = dot(sp, sunScr) / max(length(sp) * length(sunScr), 1e-4);
    float wallMist = smoothstep(0.5, 0.88, h) * (0.45 + 0.55 * smoothstep(-0.5, 0.6, towardSun));
    ink = max(ink, clamp(life * 1.2, 0.0, 0.34) * (1.0 - 0.8 * wallMist));
  }
  o = vec4(0.0, 0.0, 0.0, ink);
}`;
  // The final pass of the monochrome style. It is a program of its own: any change to the standard
  // one's code lets the shader compiler round its arithmetic differently, by a level in a few pixels.
  const FINAL_MONO_FS = HEADER + `
uniform sampler2D uHdr, uBloom;
uniform sampler2D uGlow;     // the wide levels of the bloom alone
uniform vec2 uRes;
uniform float uBloomK, uExposure, uTime, uMono, uHighKey;
uniform vec4 uFlare;         // the sun's glint on the glass: its place on screen (0..1), strength, the screen's aspect
uniform vec3 uTint;          // the style's accent, a light tint
out vec4 o;
// The lens answers the sun's glint on the glass as a camera does: rays of diffraction through it,
// four long and four short between them, each thin at the glint and wider and fainter as it runs
// out, its tip a little red and its root a little blue; and a soft streak sideways. They move with
// the light and the camera and never flicker.
vec3 lensFlare(vec2 uv){
  vec2 d = (uv - uFlare.xy) * vec2(uFlare.w, 1.0);
  vec3 star = vec3(0.0);
  for (int i = 0; i < 4; i++){
    float a = 0.35 + float(i) * 0.7853982;
    vec2 u = vec2(cos(a), sin(a));
    bool major = (i & 1) == 0;
    float along = abs(dot(d, u)), across = d.x * u.y - d.y * u.x;
    float wide = 0.0008 + along * 0.014;
    star += exp(-along / ((major ? 0.1 : 0.045) * vec3(1.18, 1.0, 0.84))) * exp(-across * across / (wide * wide)) * (0.0008 / wide) * (major ? 1.0 : 0.6);
  }
  float streak = exp(-d.y * d.y / 0.000012 - abs(d.x) / 0.15) * 0.1 + exp(-d.y * d.y / 0.00012 - abs(d.x) / 0.08) * 0.035;
  return (mix(vec3(1.0), uTint, 0.3) * star * 0.6 + mix(vec3(0.82, 0.9, 1.0), uTint, 0.45) * streak + vec3(exp(-dot(d, d) * 9000.0) * 0.4)) * uFlare.z;
}
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 glow = texture(uBloom, uv).rgb;
  vec3 c = texture(uHdr, uv).rgb;
  if (uMono > 0.001){
    // A dreamy softness. The glow leans to the accent and its red and blue sit a little apart, which
    // leaves a rainbow fringe on the brightest edges; the wide glow lies over the picture as a haze;
    // the brightest places are drawn out sideways into soft rays, as a lens stretches them.
    vec3 lilac = uTint;
    vec2 apart = (uv - 0.5) * 0.007;
    vec3 fringed = vec3(texture(uBloom, uv + apart).r, glow.g, texture(uBloom, uv - apart).b);
    glow = mix(glow, fringed * mix(vec3(1.0), lilac, 0.55), uMono);
    vec3 rays = vec3(0.0);
    for (int i = 1; i <= 3; i++){
      vec2 dx = vec2(float(i) * 0.017, 0.0);
      rays += (texture(uGlow, uv + dx).rgb + texture(uGlow, uv - dx).rgb) / float(i + 1);
    }
    c += (texture(uGlow, uv).rgb * 0.2 + rays * 0.035) * lilac * uMono;
    if (uFlare.z > 0.0) c += lensFlare(uv) * uMono;
  }
  c += glow * uBloomK;
  c *= uExposure;
  c = vec3(1.0) - exp(-c * 1.15);
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  // the accent as a direction away from grey, on screen
  vec3 shown = pow(uTint, vec3(1.0 / 2.2));
  vec3 hue = shown - dot(shown, vec3(0.2126, 0.7152, 0.0722));
  hue /= max(length(hue), 1e-3);
  if (uMono > 0.001){
    // Two colours and the dark. White keeps the brightest light; the accent takes the half-tones
    // and the shade; the deep of space stays dark. Most of the colour the scene has of its own
    // turns to the accent's hue, so the mist's shade, the ice and the veins of the nebulae take it
    // while their bright hearts stay white. The picture is not flooded: by themselves the
    // half-tones carry only a hint of the accent. The glass keeps part of its rainbow.
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 own = c - l;
    float white = smoothstep(0.5, 0.95, l);
    float halfTone = smoothstep(0.04, 0.3, l) * (1.0 - white);
    vec3 g = vec3(l) + own * mix(0.3, 0.6, white) + hue * (length(own) * mix(0.9, 0.2, white) + 0.014 * halfTone);
    g = 1.0 - (1.0 - g) * (1.0 - (vec3(0.018) + hue * 0.005));
    c = mix(c, g, uMono);
  }
  vec2 p = uv - 0.5;
  c *= 1.0 - dot(p, p) * 0.42;
  if (uHighKey > 0.001){
    // the light variant: a high-key haze screened over the picture, a pastel of the accent in its
    // half-tones and shade and white in its light; routes and stars are drawn in graphite ink over
    // it, their coverage kept in the scene's alpha
    vec3 pearl = mix(vec3(0.328), vec3(0.32), uv.x) - hue * 0.05;
    c = mix(c, 1.0 - (1.0 - c) * pearl, uHighKey);
    float ink = clamp(1.0 - texture(uHdr, uv).a, 0.0, 1.0);
    c = mix(c, vec3(0.17, 0.18, 0.21), ink * uHighKey);
  }
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;
  o = vec4(c, 1.0);
}`;

  // ---------- shot presets (stage-relative) ----------
  // cx, cy: planet centre as a fraction of the stage; r: radius as a fraction of stage height.
  // sun: light relative to the line of sight to the planet (x right, y up, z towards the viewer).
  const SHOTS = {
    intro:       { cx: 0.5,  cy: 0.5,  r: 0.10, yaw: 0.55,  pitch: 0.1,  roll: 0.0,   sun: [0.04, 0.03, -1.0],   sky: 0.0,  atmo: 1.0 },
    home:        { cx: 0.685, cy: 0.5, r: 0.345, yaw: 0.0,  pitch: 0.03, roll: 0.0,   sun: [-0.90, 0.33, 0.27],  sky: 1.0,  atmo: 1.0 },
    picker:      { cx: 0.75, cy: 0.52, r: 0.6,  yaw: 0.05, pitch: 0.02, roll: 0.0,   sun: [-0.80, 0.38, 0.46],  sky: 1.0,  atmo: 1.0 },
    profiles:    { cx: 0.5,  cy: 1.66, r: 1.12, yaw: -0.24, pitch: 0.17, roll: -0.09, sun: [0.30, -0.20, -0.93], sky: 1.0,  atmo: 1.3 },
    routing:     { cx: 0.97, cy: 1.2,  r: 0.8,  yaw: 0.22,  pitch: 0.07, roll: 0.05,  sun: [-0.60, 0.55, 0.58],  sky: 0.92, atmo: 1.2 },
    connections: { cx: 1.02, cy: 0.5,  r: 0.5,  yaw: 0.26,  pitch: -0.05, roll: 0.03, sun: [-0.62, 0.40, 0.55],  sky: 0.9,  atmo: 1.1 },
    logs:        { cx: 0.10, cy: 1.24, r: 0.84, yaw: 0.48,  pitch: 0.09, roll: 0.07,  sun: [0.80, 0.10, -0.59],  sky: 0.85, atmo: 1.1 },
    settings:    { cx: -0.02, cy: 0.5, r: 0.5,  yaw: -0.3,  pitch: 0.08, roll: 0.03,  sun: [0.45, 0.22, -0.86],  sky: 1.0,  atmo: 1.35 },
  };
  const OVERLAY = { intro: 0, home: 1, picker: 1, profiles: 0, routing: 0, connections: 0.75, logs: 0.25, settings: 0 };
  const STYLES = {
    atlas:   [1.0, 0.85, 0.30, 0.0],
    night:   [0.34, 1.6, 0.22, 0.0],
    contour: [0.22, 0.45, 1.0, 1.0],
  };
  // how the coastlines are drawn (the stand's «Границы суши»)
  const COAST_MODES = { steady: 0, shimmer: 1, neon: 2 };
  const CAM_OMEGA = { cx: 3.6, cy: 3.6, lr: 3.6, fit: 3.6, yaw: 3.2, pitch: 3.2, roll: 3.2, sx: 2.6, sy: 2.6, sz: 2.6, sky: 2.0, atmo: 2.4 };
  // The home shot keeps its planet clear of the home column. The disc's leftmost point may lie
  // HOME_REACH px left of the column's right edge, as in the default 1180 × 760 window it was
  // tuned for (25 px there): beside that point the column holds only the round button, and its
  // full-width rows sit lower, where the limb has curved away. Where the stage is too narrow for
  // that, the planet moves right and shrinks, HOME_SHRINK of the distance by size.
  const HOME_REACH = 28;
  const HOME_SHRINK = 0.3;
  // how quickly the camera drifts after the pointer (critically damped; lower is calmer)
  const PARALLAX_OMEGA = 1.1;
  // Behind other windows the scene stops this long after the last change at the earliest: the
  // smoke's lifetime, so a stir fades out rather than freezing.
  const REST_MS = 3000;
  // The calls that change the picture: each wakes a sleeping scene. The pointer is not one of them;
  // behind other windows its smoke waits for the window to come forward.
  const WAKING = ['setStage', 'setHomeInset', 'setMotion', 'setLook', 'setAccent', 'setTint', 'setStyle', 'setTone', 'setShot', 'setOrigin', 'setServers', 'setServer', 'setRoutes', 'setHover', 'setConnection', 'zoomBy', 'focusCountry', 'resetView', 'beginDrag', 'drag', 'endDrag', 'setPaused', 'setSmoke', 'tween', 'addArc', 'removeArc'];
  // The monochrome scene's look, as factors on the values its shaders were first tuned to: the
  // clouds' density and glow, the mist along the wall, the pace of the cloud clock, the sky's
  // nebulae, star density and twinkle.
  const MONO_LOOK = { cloudDensity: 1.1, cloudGlow: 0.9, wallMist: 1.15, cloudSpeed: 3, nebula: 1.6, starDensity: 1, twinkle: 0.9 };
  // A look-tuning stand outside the app may put factors on globalThis.__abysseSceneTuning to scale
  // that look live; the scene only reads them. The app never sets it, so every factor stays 1 there.
  const TUNING = ['cloudDensity', 'cloudGlow', 'wallMist', 'cloudSpeed', 'nebula', 'starDensity', 'twinkle'];
  // the monochrome style's accent until the app sets one: lavender
  const LILAC = [0.52, 0.37, 1.0];
  // The snow in the monochrome globe: how many flakes, and the inner wall they cannot pass (the
  // globe's radius is 1).
  const SNOW_COUNT = 360, SNOW_WALL = 0.88;
  // the two shells of star dust in the crystal, by radius (CRYSTAL_FS draws them)
  const DUST_SHELLS = [0.52, 0.76];
  // The monochrome globe is full of water, barely seen: the sky behind the ball shows through it
  // bent, faint streams of light turn with the water, the depth holds a trace of the accent. This
  // one switch takes the water out.
  const MAGIC_WATER = true;
  // The glass's slow turn at rest stays under this pace (radians a second): up to it the water
  // counts as still, and the star dust's facets and the streams in the water keep their rest.
  const REST_PACE = 0.12;
  // the pace of a long turn the app makes itself in monochrome, degrees a second
  const TURN_PACE = 57;
  // The bubbles of air in the monochrome globe's water: how many at most, and the radii of the
  // smallest and the largest (the globe's radius is 1; two to twelve pixels across on the home screen).
  const BUBBLE_MAX = 48, BUBBLE_SMALL = 0.0032, BUBBLE_BIG = 0.0175;
  // the water's turn is kept at this many depths from the middle of the ball to the wall, for the bubbles
  const WATER_LAYERS = 6;
  // the side of the small copy of the picture the bubbles bend, pixels
  const BEHIND_SIDE = 512;
  // The five large bubbles that stay in the ball. Each: its radius (twenty to forty pixels across
  // on the home screen), the depth it hangs at (a share of the way to the wall) and where it
  // starts on screen (to the right, up, towards the eye).
  const LARGE_BUBBLES = [
    [0.061, 0.36, [-0.34, 0.42, 0.5]],
    [0.053, 0.64, [0.52, -0.08, 0.55]],
    [0.046, 0.5, [0.05, -0.62, 0.4]],
    [0.038, 0.76, [0.5, 0.52, -0.2]],
    [0.031, 0.58, [-0.5, -0.3, -0.45]],
  ];
  // how long a large bubble takes to take up the water's turn, seconds: it is heavy on the move
  const LARGE_TAKE = 2.2;
  // the side of a large bubble's own copy of the picture behind it, pixels
  const LARGE_COPY = 256;
  // Bright smoke in the monochrome sky: banks far denser than the rest of the smoke, so that their
  // hearts burn white. They are sprites of the clouds' own kind at several depths, so the camera's
  // flight moves them as it moves the rest of the sky. Each bank is an ellipse on the sky: the
  // direction of its middle, seen from the home shot's background camera in the default window with
  // the pointer at rest (HOME_EYE); how far it lies; its half-width and half-height there (as
  // directions, to the right and up) and its tilt (radians, the right end up); the width of a heart's
  // and of a wisp's sprite as a share of the distance; how many sprites it has, how many of them
  // make the heart near its middle, how dense it is, how many sparks of their own live in it, and how
  // many large four-ray glints stand on its rim.
  const HOME_EYE = [-0.9, -0.14, 3.75];
  const BRIGHT_SMOKE = [
    // the upper left of the home screen, between the sidebar and the planet, above the wordmark
    { dir: [-0.235, 0.318, -0.92], dist: 34, spread: [0.17, 0.06], tilt: 0.18, size: [0.055, 0.09], count: 26, core: 9, glow: 1.45, sparks: 320, glints: 3 },
    // the lower right, beyond the planet's dark limb: across the picture from the first
    { dir: [0.39, -0.226, -0.89], dist: 36, spread: [0.12, 0.05], tilt: -0.3, size: [0.05, 0.08], count: 16, core: 5, glow: 1, sparks: 200, glints: 2 },
    // the lower left corner, below and left of the home column's last rows: a plume that rises along
    // the sidebar's edge, nearer than the others, most of it behind the sidebar's glass
    { dir: [-0.307, -0.286, -0.91], dist: 27, spread: [0.09, 0.085], tilt: 0.6, size: [0.055, 0.09], count: 22, core: 8, glow: 1.3, sparks: 240, glints: 2 },
    // and a light wisp beyond the planet's upper right limb, along it, farther than the others
    { dir: [0.392, 0.2326, -0.89], dist: 44, spread: [0.075, 0.03], tilt: -0.7, size: [0.045, 0.07], count: 10, core: 3, glow: 0.45, sparks: 70, glints: 1 },
  ];
  // a place on a bank's ellipse: its share of the way out from the middle, and its angle
  function bankDir(bank, r, a) {
    const x = r * Math.cos(a) * bank.spread[0], y = r * Math.sin(a) * bank.spread[1];
    const c = Math.cos(bank.tilt), s = Math.sin(bank.tilt);
    return norm([bank.dir[0] + x * c - y * s, bank.dir[1] + x * s + y * c, bank.dir[2]]);
  }
  const BRIGHT_GAIN = 0.22, BRIGHT_HIGH = 0.4;
  function readTuning(out) {
    const given = globalThis.__abysseSceneTuning;
    for (const key of TUNING) {
      const v = given ? Number(given[key]) : NaN;
      out[key] = MONO_LOOK[key] * (Number.isFinite(v) ? clamp(v, 0, 4) : 1);
    }
    return out;
  }
  // The space lens («Отдаление и приближение» → «С задержкой», as in the previous stand): the
  // background answers the planet's size the other way round and a beat later. The planet shrinks,
  // then space comes closer; the planet grows, then space recedes. Its amount is the planet's log
  // size against the home shot, followed by a critically damped spring behind the camera's own.
  const LENS_REF = Math.log(SHOTS.home.r);
  const LENS_OMEGA = 3.2;       // behind the camera's own spring (3.6): the background visibly answers later
  const LENS_K = 0.17;          // background scale per unit of log size at «Глубина камеры» 55 %

  // ---------- engine ----------
  class SpaceEngine {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.listeners = {};
      this.reducedMotion = !!options.reducedMotion;
      this.animated = options.animated !== false;
      this.depth = options.depth ?? 0.6;
      this.look = { day: 1, lights: 1, atmo: 1, coast: 1, coastStyle: 'steady', glint: 1, bump: 1, size: 1, spin: 1, stars: 1, nebula: 1, twinkle: 1, camSpeed: 1, spaceLens: 'delay', lensDepth: 1 };
      this.lens = new Spring(0, LENS_OMEGA);
      this.bgBlend = new Spring(1, 3);   // 1: the background camera keeps the home distance (see updateCamera)
      this.lensInit = false;
      this.time = 0;
      this.paused = false;
      this.ready = false;
      this.stage = { left: 0, top: 0, width: 2, height: 2 };
      this.pointer = { x: 0, y: 0, nx: 0, ny: 0, stir: 0, lastX: 0, lastY: 0, inside: false };
      this.parallax = { x: new Spring(0, PARALLAX_OMEGA), y: new Spring(0, PARALLAX_OMEGA) };

      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
      if (!gl) throw new Error('WebGL2 unavailable');
      this.gl = gl;
      this.hdrFloat = !!gl.getExtension('EXT_color_buffer_float');
      this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');

      this.programs = {
        skyBake: this.program(FULLSCREEN_VS, SKY_BAKE_FS),
        surfBake: this.program(FULLSCREEN_VS, SURFACE_BAKE_FS),
        cloudBake: this.program(FULLSCREEN_VS, CLOUD_BAKE_FS),
        sky: this.program(FULLSCREEN_VS, SKY_FS),
        stars: this.program(STAR_VS, STAR_FS),
        clouds: this.program(CLOUD_VS, CLOUD_FS),
        advectVel: this.program(FULLSCREEN_VS, ADVECT_VEL_FS),
        splat: this.program(FULLSCREEN_VS, SPLAT_FS),
        curl: this.program(FULLSCREEN_VS, CURL_FS),
        vorticity: this.program(FULLSCREEN_VS, VORTICITY_FS),
        divergence: this.program(FULLSCREEN_VS, DIVERGENCE_FS),
        pressure: this.program(FULLSCREEN_VS, PRESSURE_FS),
        gradient: this.program(FULLSCREEN_VS, GRADIENT_FS),
        advectSmoke: this.program(FULLSCREEN_VS, ADVECT_SMOKE_FS),
        reproject: this.program(FULLSCREEN_VS, REPROJECT_FS),
        sdfSeed: this.program(FULLSCREEN_VS, SDF_SEED_FS),
        sdfJfa: this.program(FULLSCREEN_VS, SDF_JFA_FS),
        sdfFinal: this.program(FULLSCREEN_VS, SDF_FINAL_FS),
        dust: this.program(DUST_VS, DUST_FS),
        planet: this.program(FULLSCREEN_VS, PLANET_FS),
        arc: this.program(ARC_VS, ARC_FS),
        marker: this.program(MARKER_VS, MARKER_FS),
        down: this.program(FULLSCREEN_VS, DOWN_FS),
        up: this.program(FULLSCREEN_VS, UP_FS),
        final: this.program(FULLSCREEN_VS, FINAL_FS),
      };
      this.emptyVao = gl.createVertexArray();

      const s = (v, w) => new Spring(v, w);
      const intro = SHOTS.intro;
      this.cam = {
        cx: s(intro.cx, 3.6), cy: s(intro.cy, 3.6), lr: s(Math.log(intro.r), 3.6),
        yaw: s(intro.yaw, 3.2), pitch: s(intro.pitch, 3.2), roll: s(intro.roll, 3.2),
        sx: s(intro.sun[0], 2.6), sy: s(intro.sun[1], 2.6), sz: s(intro.sun[2], 2.6),
        sky: s(0, 2.0), atmo: s(1, 2.4), exposure: s(0, 1.6), zoom: s(0, 5),
        // share of homeFit applied: 1 in the home shot, 0 elsewhere, moving like the shot itself
        fit: s(0, 3.6),
      };
      this.homeInset = null;
      this.homeFitCache = { key: '', dcx: 0, dlr: 0 };
      this.globe = { lat: s(30, 2.6), lon: s(20, 2.6), dLat: 0, dLon: 0, vLat: 0, vLon: 0, dragging: false, lastInput: -10, spin: 2.2, samples: [], mode: '', spinLon: 20, backLat: s(0, 1.5), backLon: s(0, 1.5), homing: false };
      this.styleMix = STYLES.atlas.map((v) => s(v, 3));
      this.tone = { mono: s(0, 2.2), high: s(0, 2.2) };
      this.shotName = 'intro';
      this.focus = null;

      this.setAccent('#c49bff', true);
      this.tint = LILAC.slice();
      this.tintTarget = LILAC.slice();
      // Where the user is: unknown until the app says, and nothing is drawn for it until then.
      this.origin = null;
      this.server = null;
      this.servers = [];
      this.hoverCode = null;
      this.conn = { phase: 'off', value: s(0, 2.4), flash: 0 };
      // the crystal's cloud clock, and how much the clouds swirl while connecting
      this.cloudT = 0;
      this.lifeT = 0;
      // how much the camera is moving: the monochrome sky's stars glitter with it
      this.camStir = 0;
      this.camWas = null;
      // the extra turn of the monochrome sky's clouds so far
      this.hazeSpin = 0;
      // the camera's turn and how close it has come, for the monochrome scene's soft lights
      this.viewTurn = [0, 0, 0];
      this.swirl = s(0, 1.6);
      this.tuning = readTuning({});
      this.tweens = [];
      this.arcs = [];
      this.routeArc = null;
      this.previewArc = null;
      this.highlight = { sel: s(0, 4), hov: s(0, 6), selCode: null, hovCode: null };
      this.routes = { codes: [], k: s(0, 4) };
      this.overlayAlpha = s(1, 3);
      this.frameTimes = [];
      this.slowWindows = 0;
      this.scaleLock = 0;
      this.smoke = { radius: 65, force: 25, lifetime: 3, curl: 35, enabled: true, segments: [], lastStir: -1e9, recover: 0 };
      this.renderScale = 1;
      this.lastSize = '';

      this.buildGeometry();
      this.buildLand();
      this.buildBakeTargets();
      this.resize();
      this.bakeQueue = this.makeBakeQueue();

      // The display calls back on every refresh, 120 or 165 times a second on a fast monitor; the
      // scene draws by its own budget (frameBudget), measured against that refresh. The app says
      // whether its window is in front (setFocused): behind other windows the scene sleeps once at
      // rest (asleep), and a hidden page draws nothing.
      this.focused = true;
      this._restAt = 0;
      this.refresh = 1000 / 60;
      this._called = 0;
      this._drawn = -1e9;
      this._loop = this.loop.bind(this);
      this._last = performance.now();
      this._frame = requestAnimationFrame(this._loop);
      this._onVisibility = () => { this._last = performance.now(); this.wake(); };
      document.addEventListener('visibilitychange', this._onVisibility);
      for (const name of WAKING) {
        const call = this[name];
        this[name] = (...args) => { const out = call.apply(this, args); this.wake(); return out; };
      }
    }

    // The app can remount its layout; the mockup page lived as long as its tab.
    destroy() {
      this.destroyed = true;
      cancelAnimationFrame(this._frame);
      clearTimeout(this._hlTimer);
      clearInterval(this._probeTimer);
      document.removeEventListener('visibilitychange', this._onVisibility);
      this.listeners = {};
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }

    on(event, cb) { (this.listeners[event] ||= []).push(cb); }
    off(event, cb) { this.listeners[event] = (this.listeners[event] || []).filter((x) => x !== cb); }
    emit(event, data) { (this.listeners[event] || []).forEach((cb) => cb(data)); }

    // ---------- GL utilities ----------
    program(vsSrc, fsSrc) {
      const gl = this.gl;
      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          const log = gl.getShaderInfoLog(sh);
          console.error(log, src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
          throw new Error('Shader compile failed: ' + log);
        }
        return sh;
      };
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Link failed: ' + gl.getProgramInfoLog(prog));
      const uniforms = {};
      const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(prog, i);
        uniforms[info.name.replace(/\[0\]$/, '')] = { loc: gl.getUniformLocation(prog, info.name), type: info.type };
      }
      return { prog, uniforms, units: 0 };
    }
    use(p) { this.gl.useProgram(p.prog); p.units = 0; this.current = p; return p; }
    set(name, value) {
      const gl = this.gl, u = this.current.uniforms[name];
      if (!u) return;
      switch (u.type) {
        case gl.FLOAT: gl.uniform1f(u.loc, value); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, value); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, value); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, value); break;
        case gl.INT: case gl.BOOL: gl.uniform1i(u.loc, value); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, value); break;
        case gl.SAMPLER_2D: case gl.SAMPLER_CUBE: {
          const unit = this.current.units++;
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(u.type === gl.SAMPLER_CUBE ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, value);
          gl.uniform1i(u.loc, unit);
          break;
        }
        default: break;
      }
    }
    texture2D(w, h, { internal, format, type, data = null, mip = false, wrapS, filter } = {}) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal ?? gl.RGBA8, w, h, 0, format ?? gl.RGBA, type ?? gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : (filter ?? gl.LINEAR));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter ?? gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS ?? gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }
    target(w, h, hdr) {
      const gl = this.gl;
      const internal = hdr && this.hdrFloat ? gl.RGBA16F : gl.RGBA8;
      const type = hdr && this.hdrFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
      const tex = this.texture2D(w, h, { internal, type });
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo, w, h };
    }
    fullscreen() { const gl = this.gl; gl.bindVertexArray(this.emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    instanced(attrs, stride, maxCount, perInstanceFloats) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const qb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, qb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, ib);
      gl.bufferData(gl.ARRAY_BUFFER, maxCount * perInstanceFloats * 4, gl.DYNAMIC_DRAW);
      for (const [loc, size, off] of attrs) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindVertexArray(null);
      return { vao, buffer: ib };
    }

    // ---------- content ----------
    buildGeometry() {
      const gl = this.gl;
      const rand = mulberry(7);

      // Stars in three depths. The near shell sits just beyond the camera's reach (≥12 units),
      // so it never crosses the planet but separates clearly from the far shell when the camera moves.
      const gal = norm(cross(norm([-0.8, -0.52, -1]), norm([0.95, 0.58, -0.9])));
      this.galNormal = gal;
      const starCount = 7600;
      const data = new Float32Array(starCount * 7);
      for (let i = 0; i < starCount; i++) {
        let d;
        for (;;) {
          d = norm([rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]);
          const z = dot(d, gal);
          if (rand() < 0.35 + 0.65 * Math.exp(-z * z / (2 * 0.22 * 0.22))) break;
        }
        const layer = rand();
        const near = layer >= 0.82;
        const dist = layer < 0.5 ? 220 + rand() * 180 : !near ? 32 + rand() * 46 : 12.5 + rand() * 14;
        const m = Math.pow(rand(), 6.5);
        const spike = rand() < 0.006;
        const size = 0.9 + m * 2.6 + (near ? 0.55 : 0) + (spike ? 0.8 : 0);
        const bright = spike ? 0.75 + rand() * 0.35 : 0.04 + m * 1.0 + rand() * 0.07 + (near ? 0.05 : 0);
        data.set([d[0] * dist, d[1] * dist, d[2] * dist, size, Math.min(bright, 1.1), rand() < 0.3 ? rand() * 0.45 : 0.4 + rand() * 0.6, rand() + (spike ? 2 : 0)], i * 7);
      }
      this.starCount = starCount;
      this.starVao = gl.createVertexArray();
      gl.bindVertexArray(this.starVao);
      const sb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, sb);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

      // Monochrome's second set of stars in the same three depths, nearly white. It draws from a
      // generator of its own, so the stream above, and with it every standard star, dust grain and
      // cloud, stays as it is.
      const monoRand = mulberry(71);
      const monoCount = 36000;
      const md = new Float32Array(monoCount * 7);
      for (let i = 0; i < monoCount; i++) {
        let d;
        for (;;) {
          d = norm([monoRand() * 2 - 1, monoRand() * 2 - 1, monoRand() * 2 - 1]);
          const z = dot(d, gal);
          if (monoRand() < 0.35 + 0.65 * Math.exp(-z * z / (2 * 0.22 * 0.22))) break;
        }
        const layer = monoRand();
        const near = layer >= 0.85, far = layer < 0.45;
        const dist = far ? 220 + monoRand() * 180 : !near ? 32 + monoRand() * 46 : 12.5 + monoRand() * 14;
        const m = Math.pow(monoRand(), 5);
        const spike = !far && monoRand() < 0.03;
        // the far depth is a little out of focus: its stars are soft spots, larger and dimmer
        const size = far ? 2.8 + m * 2.4 : 1.5 + m * 2.6 + (near ? 0.6 : 0) + (spike ? 0.8 : 0);
        const bright = spike ? 0.75 + monoRand() * 0.35 : (0.24 + m * 0.9 + monoRand() * 0.3 + (near ? 0.06 : 0)) * (far ? 0.42 : 1);
        md.set([d[0] * dist, d[1] * dist, d[2] * dist, size, Math.min(bright, 1.1), monoRand(), monoRand() * 0.999 + (spike ? (monoRand() < 0.4 ? 4 : 2) : 0)], i * 7);
      }
      this.monoStarCount = monoCount;
      this.monoStarVao = gl.createVertexArray();
      gl.bindVertexArray(this.monoStarVao);
      const mb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, mb);
      gl.bufferData(gl.ARRAY_BUFFER, md, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

      // Monochrome's sparks in the smoke of space: stars of their own at the smoke's middle depth,
      // evenly over the sky, half of them with rays. The stars' program lights each by the smoke
      // where it stands. They draw from a generator of their own as well.
      const sparkRand = mulberry(1913);
      const sparkCount = 6000;
      const kd = new Float32Array(sparkCount * 7);
      for (let i = 0; i < sparkCount; i++) {
        let d;
        do {
          d = [sparkRand() * 2 - 1, sparkRand() * 2 - 1, sparkRand() * 2 - 1];
        } while (dot(d, d) > 1 || dot(d, d) < 0.01);
        d = norm(d);
        const dist = 40 + sparkRand() * 60;
        const m = sparkRand() ** 2.2;
        const rays = sparkRand() < 0.5;
        kd.set([d[0] * dist, d[1] * dist, d[2] * dist, 1.7 + m * 2.4 + (rays ? 0.7 : 0), 0.55 + 0.55 * sparkRand(), sparkRand(), sparkRand() * 0.999 + (rays ? (sparkRand() < 0.3 ? 4 : 2) : 0)], i * 7);
      }
      // and in the bright smoke a cloud of sparks of its own, and its large four-ray glints, after them
      const glints = [];
      for (const bank of BRIGHT_SMOKE) {
        for (let i = 0; i < bank.sparks; i++) {
          const d = bankDir(bank, Math.sqrt(sparkRand()), sparkRand() * 6.2831853);
          const p = add(HOME_EYE, mul(d, 40 + 50 * sparkRand()));
          const m = sparkRand() ** 2.6;
          const rays = sparkRand() < 0.22;
          glints.push([p[0], p[1], p[2], 1.4 + m * 2.6 + (rays ? 0.6 : 0), 0.55 + 0.6 * sparkRand(), sparkRand(), sparkRand() * 0.999 + (rays ? (sparkRand() < 0.3 ? 4 : 2) : 0)]);
        }
      }
      for (const bank of BRIGHT_SMOKE) {
        for (let i = 0; i < bank.glints; i++) {
          const d = bankDir(bank, 0.7 + 0.3 * sparkRand(), sparkRand() * 6.2831853);
          const p = add(HOME_EYE, mul(d, 45 + 20 * sparkRand()));
          glints.push([p[0], p[1], p[2], 5.2 + 1.6 * sparkRand(), 1.5 + 0.5 * sparkRand(), 0.955 + 0.04 * sparkRand(), sparkRand() * 0.999 + 2]);
        }
      }
      const kdAll = new Float32Array(kd.length + glints.length * 7);
      kdAll.set(kd);
      kdAll.set(glints.flat(), kd.length);
      this.sparkCount = sparkCount + glints.length;
      this.sparkVao = gl.createVertexArray();
      gl.bindVertexArray(this.sparkVao);
      const kb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, kb);
      gl.bufferData(gl.ARRAY_BUFFER, kdAll, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

      // Dust around the planet, some of it in front: the strongest depth cue. A few large soft
      // particles read as out-of-focus bokeh close to the lens.
      const dustCount = 700;
      const dd = new Float32Array(dustCount * 7);
      for (let i = 0; i < dustCount; i++) {
        let p;
        do { p = [(rand() * 2 - 1) * 10, (rand() * 2 - 1) * 6.5, (rand() * 2 - 1) * 10]; } while (len(p) < 1.6);
        dd.set([p[0], p[1], p[2], 0.004 + rand() * 0.011, 0.04 + Math.pow(rand(), 3) * 0.24, rand(), rand() * 0.6], i * 7);
      }
      this.dustCount = dustCount;
      this.dustVao = gl.createVertexArray();
      gl.bindVertexArray(this.dustVao);
      const db = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, db);
      gl.bufferData(gl.ARRAY_BUFFER, dd, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

      // Nebula clouds in three depth bands, mostly where the shots look. Near wisps move a lot when
      // the camera moves, far banks barely: that separation is what reads as volume.
      const clouds = [];
      const centres = [norm([-0.42, 0.30, -1.0]), norm([0.75, -0.25, -0.62]), norm([0.1, 0.05, -1.0]), norm([-0.9, -0.2, -0.4]),
        norm([0.35, 0.28, -1.0]), norm([-0.3, -0.35, -1.0]), norm([0.6, 0.32, -0.75]), norm([-0.62, 0.38, -0.7])];
      const bands = [[14, 48, 92, 0.2, 0.32, 0.07, 0.13], [18, 24, 48, 0.16, 0.26, 0.075, 0.15], [16, 12, 24, 0.1, 0.18, 0.06, 0.12]];
      let ci = 0;
      for (const [count, d0, d1, s0, s1, a0, a1] of bands) {
        for (let i = 0; i < count; i++, ci++) {
          const c = centres[ci % centres.length];
          const d = norm(add(c, [(rand() * 2 - 1) * 0.6, (rand() * 2 - 1) * 0.42, (rand() * 2 - 1) * 0.45]));
          const dist = d0 + rand() * (d1 - d0);
          clouds.push([d[0] * dist, d[1] * dist, d[2] * dist, dist * (s0 + rand() * (s1 - s0)), rand(), a0 + rand() * (a1 - a0), Math.floor(rand() * 8) + (rand() < 0.5 ? 8 : 0)]);
        }
      }
      this.cloudCount = clouds.length;
      this.cloudData = new Float32Array(clouds.flat());
      this.cloudGeo = this.instanced([[1, 3, 0], [2, 4, 12]], 28, this.cloudCount, 7);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cloudGeo.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.cloudData);
      // The bright smoke's sprites (BRIGHT_SMOKE), from a generator of their own: a dense heart near
      // the bank's middle at its own distance, and wisps round it, nearer and farther.
      const brightRand = mulberry(4211);
      const bright = [];
      for (const bank of BRIGHT_SMOKE) {
        for (let i = 0; i < bank.count; i++) {
          const heart = i < bank.core;
          const d = bankDir(bank, (heart ? 0.45 : 1) * Math.sqrt(brightRand()), brightRand() * 6.2831853);
          const dist = bank.dist * (heart ? 0.9 + 0.2 * brightRand() : 0.55 + 1.1 * brightRand());
          const p = add(HOME_EYE, mul(d, dist));
          const size = dist * (heart ? bank.size[0] : bank.size[1]) * (0.75 + 0.5 * brightRand());
          bright.push([p[0], p[1], p[2], size, 0.1 * brightRand(), bank.glow * (heart ? 0.42 + 0.16 * brightRand() : 0.12 + 0.1 * brightRand()), Math.floor(brightRand() * 8) + (brightRand() < 0.5 ? 8 : 0)]);
        }
      }
      this.brightCount = bright.length;
      this.brightGeo = this.instanced([[1, 3, 0], [2, 4, 12]], 28, this.brightCount, 7);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.brightGeo.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(bright.flat()));

      // arcs: shared strip + instance data
      const SEG = 128;
      this.arcVerts = (SEG + 1) * 2;
      const strip = new Float32Array(this.arcVerts * 2);
      for (let i = 0; i <= SEG; i++) strip.set([i / SEG, -1, i / SEG, 1], i * 4);
      this.arcMax = 28;
      this.arcData = new Float32Array(this.arcMax * 14);
      this.arcVao = gl.createVertexArray();
      gl.bindVertexArray(this.arcVao);
      const ab = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, ab);
      gl.bufferData(gl.ARRAY_BUFFER, strip, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      this.arcInstBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.arcInstBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.arcData.byteLength, gl.DYNAMIC_DRAW);
      for (const [loc, size, off] of [[1, 3, 0], [2, 3, 12], [3, 4, 24], [4, 4, 40]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 56, off);
        gl.vertexAttribDivisor(loc, 1);
      }

      // markers
      this.markerMax = 40;
      this.markerData = new Float32Array(this.markerMax * 10);
      this.markerGeo = this.instanced([[1, 3, 0], [2, 4, 12], [3, 3, 28]], 40, this.markerMax, 10);
      gl.bindVertexArray(null);
    }

    buildLand() {
      const gl = this.gl;
      const geo = ORBITA_GEO;
      const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      const W = maxTex >= 4096 ? 4096 : 2048, H = W / 2;
      this.texW = W;
      const scale = W / (360 * geo.q);
      const path = ringsToPath(decodeRings(geo.land, geo.alphabet), scale);
      this.countryRings = {};
      for (const [code, c] of Object.entries(geo.countries)) this.countryRings[code] = decodeRings(c.data, geo.alphabet);

      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      const fillWrapped = (color, blur) => {
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        ctx.fillStyle = color;
        for (const off of [-W, 0, W]) { ctx.save(); ctx.translate(off, 0); ctx.fill(path, 'evenodd'); ctx.restore(); }
      };
      fillWrapped('rgb(0,0,255)', Math.round(W / 150));
      fillWrapped('rgb(0,255,0)', Math.round(W / 820));
      fillWrapped('rgb(255,0,0)', 0);
      ctx.filter = 'none';
      this.landTex = this.texture2D(W, H, { mip: true, wrapS: gl.REPEAT });
      gl.bindTexture(gl.TEXTURE_2D, this.landTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 16);

      this.hlCanvas = document.createElement('canvas');
      this.hlCanvas.width = 2048; this.hlCanvas.height = 1024;
      this.hlCtx = this.hlCanvas.getContext('2d');
      this.hlTex = this.texture2D(2048, 1024, { mip: true, wrapS: gl.REPEAT });
      this.drawHighlight();
      if (this.routes.codes.length) this.drawRoutes();
    }

    drawHighlight() {
      const gl = this.gl, ctx = this.hlCtx, W = 2048, H = 1024;
      const scale = W / (360 * ORBITA_GEO.q);
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      const draw = (code, color, blur) => {
        const rings = code && this.countryRings[code];
        if (!rings) return;
        const path = ringsToPath(rings, scale);
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        ctx.fillStyle = color;
        for (const off of [-W, 0, W]) { ctx.save(); ctx.translate(off, 0); ctx.fill(path, 'evenodd'); ctx.restore(); }
      };
      draw(this.highlight.selCode, 'rgb(255,0,0)', 0);
      draw(this.highlight.selCode, 'rgb(0,255,0)', 9);
      if (this.highlight.hovCode && this.highlight.hovCode !== this.highlight.selCode) draw(this.highlight.hovCode, 'rgb(0,0,255)', 5);
      ctx.filter = 'none';
      gl.bindTexture(gl.TEXTURE_2D, this.hlTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.hlCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      // the selected country's outline as a distance field (2048×1024, six short passes)
      if (this.hdrFloat) {
        this.hlSdfState = this.sdfPasses(this.hlTex, W, H, 8, this.texW / W, this.hlSdfState);
        if (this.hlSdfState) this.hlSdfState.passes.forEach((pass) => pass());
        this.hlSdf = this.hlSdfState ? this.hlSdfState.out.tex : null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }

    // The exit countries of the other routes, filled like the selected country in drawHighlight. The
    // map and its distance field are made on the first route; the field borrows the scratch textures
    // of the selected country's, since each is built in one go.
    drawRoutes() {
      if (!this.hlCtx) return;
      const gl = this.gl, W = 2048, H = 1024;
      if (!this.rtCanvas) {
        this.rtCanvas = document.createElement('canvas');
        this.rtCanvas.width = W; this.rtCanvas.height = H;
        this.rtCtx = this.rtCanvas.getContext('2d');
        this.rtTex = this.texture2D(W, H, { mip: true, wrapS: gl.REPEAT });
      }
      const ctx = this.rtCtx, scale = W / (360 * ORBITA_GEO.q);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      for (const code of this.routes.codes) {
        const rings = this.countryRings[code];
        if (!rings) continue;
        const path = ringsToPath(rings, scale);
        for (const off of [-W, 0, W]) { ctx.save(); ctx.translate(off, 0); ctx.fill(path, 'evenodd'); ctx.restore(); }
      }
      gl.bindTexture(gl.TEXTURE_2D, this.rtTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.rtCanvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (this.hdrFloat && this.hlSdfState) {
        this.rtSdfState = this.sdfPasses(this.rtTex, W, H, 8, this.texW / W, this.rtSdfState || { tmp: this.hlSdfState.tmp });
        if (this.rtSdfState) this.rtSdfState.passes.forEach((pass) => pass());
        this.rtSdf = this.rtSdfState ? this.rtSdfState.out.tex : null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }

    buildBakeTargets() {
      const gl = this.gl;
      this.skySize = 768;
      this.skyTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyTex);
      for (let f = 0; f < 6; f++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA8, this.skySize, this.skySize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      this.skyFbo = gl.createFramebuffer();

      this.surfW = this.texW; this.surfH = this.texW / 2;
      this.surfTex = this.texture2D(this.surfW, this.surfH, { mip: true, wrapS: gl.REPEAT });
      gl.generateMipmap(gl.TEXTURE_2D);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 16);
      this.surfFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.surfFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.surfTex, 0);

      this.cloudTex = this.texture2D(512, 256, { mip: true });
      gl.generateMipmap(gl.TEXTURE_2D);
      this.cloudFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloudFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cloudTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    makeBakeQueue() {
      const gl = this.gl, queue = [];
      queue.push(() => {
        this.use(this.programs.cloudBake);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloudFbo);
        gl.viewport(0, 0, 512, 256);
        gl.disable(gl.BLEND);
        this.fullscreen();
        gl.bindTexture(gl.TEXTURE_2D, this.cloudTex);
        gl.generateMipmap(gl.TEXTURE_2D);
      });
      const strips = 8;
      for (let i = 0; i < strips; i++) {
        queue.push(() => {
          this.use(this.programs.surfBake);
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.surfFbo);
          gl.viewport(0, 0, this.surfW, this.surfH);
          gl.enable(gl.SCISSOR_TEST);
          const h = this.surfH / strips;
          gl.scissor(0, Math.floor(i * h), this.surfW, Math.ceil(h));
          gl.disable(gl.BLEND);
          this.set('uLand', this.landTex);
          this.set('uSize', [this.surfW, this.surfH]);
          this.fullscreen();
          gl.disable(gl.SCISSOR_TEST);
          if (i === strips - 1) { gl.bindTexture(gl.TEXTURE_2D, this.surfTex); gl.generateMipmap(gl.TEXTURE_2D); }
        });
      }
      const nebA = norm([-0.42, 0.30, -1.0]);
      const nebB = norm([0.75, -0.25, -0.62]);
      const galC = norm([0.35, -0.2, -1.0]);
      for (let f = 0; f < 6; f++) {
        for (let half = 0; half < 2; half++) {
          queue.push(() => {
            this.use(this.programs.skyBake);
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.skyFbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, this.skyTex, 0);
            gl.viewport(0, 0, this.skySize, this.skySize);
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(0, half * this.skySize / 2, this.skySize, this.skySize / 2);
            gl.disable(gl.BLEND);
            this.set('uFace', f);
            this.set('uSize', this.skySize);
            this.set('uGal', this.galNormal);
            this.set('uGalC', galC);
            this.set('uNebA', nebA);
            this.set('uNebB', nebB);
            this.fullscreen();
            gl.disable(gl.SCISSOR_TEST);
            if (f === 5 && half === 1) { gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyTex); gl.generateMipmap(gl.TEXTURE_CUBE_MAP); }
          });
        }
      }
      // coastline distance field, one pass per frame
      const landSdf = this.hdrFloat ? this.sdfPasses(this.landTex, this.texW, this.texW / 2, 8, 1) : null;
      if (landSdf) {
        landSdf.passes.forEach((pass) => queue.push(pass));
        queue.push(() => {
          landSdf.tmp.forEach((t) => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); });
          gl.deleteFramebuffer(landSdf.out.fbo);
          this.landSdf = landSdf.out.tex;
        });
      }
      return queue;
    }

    // Signed distance field of maskTex's red channel (R16F, mipmapped), in land-map texels (× unit).
    // Returns the passes, so a large map can be spread over several frames.
    sdfPasses(maskTex, w, h, maxDist, unit, state) {
      const gl = this.gl, P = this.programs;
      const make = (internal, format, mip) => {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.HALF_FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mip ? gl.LINEAR : gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mip ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (!ok) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); return null; }
        return { tex, fbo };
      };
      const st = state && state.out ? state : { tmp: (state && state.tmp) || [make(gl.RG16F, gl.RG, false), make(gl.RG16F, gl.RG, false)], out: make(gl.R16F, gl.RED, true) };
      if (!st.tmp[0] || !st.tmp[1] || !st.out) return null;
      const begin = (prog, fbo) => {
        this.use(prog);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
        gl.disable(gl.BLEND);
        gl.disable(gl.SCISSOR_TEST);
        if (this.current.uniforms.uSize) gl.uniform2i(this.current.uniforms.uSize.loc, w, h);
      };
      const passes = [() => { begin(P.sdfSeed, st.tmp[0].fbo); this.set('uMask', maskTex); this.fullscreen(); }];
      let src = 0;
      for (let step = 1 << Math.ceil(Math.log2(maxDist)); step >= 1; step >>= 1) {
        const from = src, to = 1 - src;
        src = to;
        passes.push(() => { begin(P.sdfJfa, st.tmp[to].fbo); this.set('uSrc', st.tmp[from].tex); this.set('uStep', step); this.fullscreen(); });
      }
      const last = src;
      passes.push(() => {
        begin(P.sdfFinal, st.out.fbo);
        this.set('uSrc', st.tmp[last].tex);
        this.set('uMask', maskTex);
        this.set('uMax', maxDist);
        this.set('uUnit', unit);
        this.fullscreen();
        gl.bindTexture(gl.TEXTURE_2D, st.out.tex);
        gl.generateMipmap(gl.TEXTURE_2D);
        if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 16);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      });
      st.passes = passes;
      return st;
    }

    // ---------- public API ----------
    setStage(rect) { this.stage = rect; }
    // The right edge of the home column, in stage pixels (null: no column to keep clear of). It glides
    // to a new place: the column narrows by a step at the CSS breakpoint, the planet should not.
    setHomeInset(px) {
      if (px == null) this.homeInset = null;
      else if (!this.homeInset) this.homeInset = new Spring(px, 9);
      else this.homeInset.target = px;
    }
    setPointer(x, y, inside = true) {
      const p = this.pointer;
      const dx = x - p.lastX, dy = y - p.lastY;
      if (inside) p.stir = Math.min(1.4, p.stir + Math.hypot(dx, dy) * 0.004);
      if (inside && p.wasInside && !this.globe.dragging && this.smoke.segments.length < 12 && (dx || dy)) this.smoke.segments.push([p.lastX, p.lastY, x, y]);
      p.wasInside = inside;
      p.lastX = x; p.lastY = y; p.x = x; p.y = y; p.inside = inside;
      p.nx = clamp((x / this.cssW) * 2 - 1, -1, 1);
      p.ny = clamp(1 - (y / this.cssH) * 2, -1, 1);
    }
    setMotion({ reduced, animated, depth } = {}) {
      if (reduced !== undefined) this.reducedMotion = reduced;
      if (animated !== undefined) this.animated = animated;
      if (depth !== undefined) this.depth = depth;
    }
    setLook(partial = {}) {
      Object.assign(this.look, partial);
      if (partial.orbit !== undefined) this.parallax.x.omega = this.parallax.y.omega = PARALLAX_OMEGA * Math.max(0.05, partial.orbit);
      if (partial.camSpeed !== undefined && !this.inIntro) this.applyCamSpeed();
    }
    applyCamSpeed() {
      const k = this.look.camSpeed;
      for (const [key, w] of Object.entries(CAM_OMEGA)) this.cam[key].omega = w * k;
    }
    setAccent(hex, immediate) {
      const a = hexToLinear(hex);
      this.accentTarget = a;
      if (immediate || !this.accent) this.accent = a.slice();
    }
    // The monochrome style's accent: a light tint in its glow, flares, marks and what lives in the
    // crystal. The standard style does not use it.
    setTint(hex) {
      this.tintTarget = hexToLinear(hex);
    }
    setStyle(name) {
      const st = STYLES[name] || STYLES.atlas;
      this.styleMix.forEach((sp, i) => { sp.target = st[i]; });
    }
    // The monochrome style: white light over graphite (mono), and the high-key haze of its light
    // variant (high). Both ease over like the planet styles; instant settles them, as at start-up.
    setTone({ mono = false, high = false } = {}, { instant = false } = {}) {
      this.tone.mono.target = mono ? 1 : 0;
      this.tone.high.target = high ? 1 : 0;
      if (instant || this.reducedMotion) { this.tone.mono.snap(); this.tone.high.snap(); }
    }
    // The crystal's cloud noise, baked once on the first monochrome frame: the standard style never
    // needs it.
    bakeCrystalClouds() {
      const gl = this.gl, W = 1024, H = 512;
      this.programs.crystalBake ||= this.program(FULLSCREEN_VS, CRYSTAL_BAKE_FS);
      this.crystalTex = this.texture2D(W, H, { mip: true, wrapS: gl.REPEAT });
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.crystalTex, 0);
      gl.viewport(0, 0, W, H);
      gl.disable(gl.BLEND);
      this.use(this.programs.crystalBake);
      this.set('uSize', [W, H]);
      this.fullscreen();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.crystalTex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    // The frost on the crystal's glass, baked once on the first monochrome frame like its clouds.
    bakeFrost() {
      const gl = this.gl, W = 1024, H = 512;
      this.programs.frostBake ||= this.program(FULLSCREEN_VS, FROST_BAKE_FS);
      this.frostTex = this.texture2D(W, H, { mip: true, wrapS: gl.REPEAT });
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.frostTex, 0);
      gl.viewport(0, 0, W, H);
      gl.disable(gl.BLEND);
      this.use(this.programs.frostBake);
      this.set('uSize', [W, H]);
      this.fullscreen();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.frostTex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    // The butterflies inside the crystal, for this frame: where they are, which way they fly on screen
    // and how far their wings are open. They fly deep in the ball and the water there carries them,
    // as it does the inner shell of star dust; the shader takes them in world space, the planet at
    // the origin.
    crystalLife(cs) {
      // (a butterfly's place is given in that shell's frame: the mat3 takes space into it, so its rows lead back)
      const t = this.lifeT, M = this.dustFrames();
      const world = (p) => [M[0] * p[0] + M[1] * p[1] + M[2] * p[2], M[3] * p[0] + M[4] * p[1] + M[5] * p[2], M[6] * p[0] + M[7] * p[1] + M[8] * p[2]];
      this.life ||= { fly: new Float32Array(20), flyK: new Float32Array(20) };
      const out = this.life;
      for (let i = 0; i < 5; i++) {
        // a slow loop about its own place, with a small bob
        const at = (time) => {
          const a = time * (0.16 + 0.03 * i) + i * 1.9;
          const R = 0.26 + 0.05 * Math.sin(i * 3.1);
          return [0.3 * Math.sin(i * 2.4 + 0.5) + R * Math.cos(a), 0.26 * Math.sin(i * 1.7 + 2) + R * 0.55 * Math.sin(2 * a + i) + 0.02 * Math.sin(time * 2.3 + i * 4), 0.3 * Math.cos(i * 2.9) + R * Math.sin(a)];
        };
        const p = world(at(t));
        const v = sub(world(at(t + 0.3)), p);
        const hx = dot(v, cs.R), hy = dot(v, cs.U) + 1e-4;
        const hl = Math.hypot(hx, hy);
        out.fly.set([p[0], p[1], p[2], 0.055 + 0.012 * Math.sin(i * 5)], i * 4);
        // the wings beat a little under twice a second
        const beat = 0.5 + 0.5 * Math.sin(t * (9 + i) + i * 2);
        out.flyK.set([hx / hl, hy / hl, 0.2 + 0.8 * beat, 0.17 * i], i * 4);
      }
      return out;
    }
    // The snow in the monochrome globe. Every flake has a place, a speed and a tilt in the globe's
    // own frame, so the slow turn and the flights between screens carry the snow along untouched.
    makeSnow() {
      const gl = this.gl, N = SNOW_COUNT, rand = mulberry(913);
      const s = {
        pos: new Float32Array(N * 3), vel: new Float32Array(N * 3), own: new Float32Array(N * 3), lag: new Float32Array(N * 3),
        nrm: new Float32Array(N * 3), arm: new Float32Array(N * 3), axis: new Float32Array(N * 3),
        rate: new Float32Array(N), home: new Float32Array(N), data: new Float32Array(N * 15),
        facing: null, turn: [0, 0, 0], shear: [0, 0, 0], storm: 0, clock: 0, stir: 0, flow: 0,
        // What floats in the water as one body at one depth (q: the share of the way to the wall):
        // the water's lag there, and the body's turn against the glass so far. The two shells of
        // star dust, and the mist by the wall.
        dust: DUST_SHELLS.map((r) => ({ q: r / SNOW_WALL, lag: [0, 0, 0], frame: [1, 0, 0, 0, 1, 0, 0, 0, 1] })),
        mist: { q: 1, lag: [0, 0, 0], frame: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        // the water's lag at even steps of depth, from the middle to the wall: the bubbles read it
        layers: new Float32Array(WATER_LAYERS * 3),
      };
      s.bodies = [...s.dust, s.mist];
      const unit = () => {
        for (;;) {
          const v = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1], l = len(v);
          if (l > 0.1 && l <= 1) return [v[0] / l, v[1] / l, v[2] / l];
        }
      };
      for (let i = 0; i < N; i++) {
        const d = unit(), r = SNOW_WALL * Math.cbrt(rand());
        const n = unit(), a = norm(cross(n, unit())), k = unit();
        for (let j = 0; j < 3; j++) {
          s.pos[i * 3 + j] = d[j] * r; s.nrm[i * 3 + j] = n[j]; s.arm[i * 3 + j] = a[j]; s.axis[i * 3 + j] = k[j];
        }
        s.rate[i] = 0.35 + 0.9 * rand();
        s.home[i] = r;
        // four to ten pixels across on the home screen, most of them small
        s.data.set([0.005 + 0.0074 * rand() ** 1.5, Math.floor(rand() * 4), rand()], i * 15 + 9);
      }
      s.vao = gl.createVertexArray();
      gl.bindVertexArray(s.vao);
      s.buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
      gl.bufferData(gl.ARRAY_BUFFER, s.data.byteLength, gl.DYNAMIC_DRAW);
      for (let a = 0; a < 5; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 60, a * 12); }
      gl.bindVertexArray(null);
      return s;
    }
    // One step of the snow, as in a snow globe. At rest the flakes float slowly through the whole
    // ball. When the glass turns, the water inside turns as one body, behind it: the flakes first
    // stay where they were while the globe turns under them, are then carried the way of the turn,
    // and go on circling that way for seconds after the glass has stopped, the layer by the wall
    // coming to rest first and the middle of the ball last. Every turn of the glass does this
    // alike: by hand, thrown, back home, to a server or a route. Its slow turn at rest the water
    // simply follows. Turning the globe to and fro adds a light turbulence over that turn.
    stepSnow(dt) {
      this.snow ||= this.makeSnow();
      const s = this.snow, g = this.globe, N = SNOW_COUNT;
      // The glass's turn since the last frame, as its own frame sees a point that stays in space.
      const la = g.lat.value * DEG, lo = g.lon.value * DEG;
      const f = geoPoint(g.lat.value, g.lon.value);
      const up = [-Math.sin(la) * Math.cos(lo), Math.cos(la), Math.sin(la) * Math.sin(lo)];
      const facing = [f, up, cross(up, f)];
      const seen = [0, 0, 0];
      if (s.facing && dt > 0) {
        // new axes laid on the old ones: half the difference of the turn and its mirror is the turn's vector
        const m = (i, j) => facing[0][i] * s.facing[0][j] + facing[1][i] * s.facing[1][j] + facing[2][i] * s.facing[2][j];
        seen[0] = (m(2, 1) - m(1, 2)) / (2 * dt); seen[1] = (m(0, 2) - m(2, 0)) / (2 * dt); seen[2] = (m(1, 0) - m(0, 1)) / (2 * dt);
      }
      s.facing = facing;
      // (a turn faster than any hand's is the view set anew, not a turn: the water goes with it)
      const turn = dot(seen, seen) < 900 ? seen : s.turn;
      const jolt = sub(turn, s.turn);
      s.turn = turn;
      // how hard the water shears against the glass: it feeds the turbulence, and both die down
      const calm = Math.exp(-dt / 0.8);
      for (let j = 0; j < 3; j++) s.shear[j] = s.shear[j] * calm + jolt[j];
      s.storm = Math.min(1, s.storm * Math.exp(-dt / 1.5) + 0.06 * dot(s.shear, s.shear) * dt);
      s.clock += dt * (1 + 2 * s.storm);
      const t = s.clock, storm = s.storm;
      // The water at a depth (q2: the squared share of the way to the wall) turns in space with the
      // glass's turn plus its own turn against the glass (lx, ly, lz, the jolt already in it). While
      // the glass outruns it, the glass drags it along, the layer by the wall soonest. Once the
      // glass is the slower one the water runs on by itself and dies down slowly, the middle last.
      const glass2 = dot(turn, turn);
      const keepOf = (q2, lx, ly, lz) => {
        const wx = lx - turn[0], wy = ly - turn[1], wz = lz - turn[2];
        return Math.exp(-dt / (glass2 > wx * wx + wy * wy + wz * wz ? lerp(1.3, 0.45, q2) : lerp(3.6, 1.3, q2)));
      };
      // The star dust and the mist float in the same water: each shell of dust turns as the snow at
      // its depth does, the mist as the layer by the wall, so they slide against each other.
      s.bodies.forEach((body) => {
        const l = body.lag;
        for (let j = 0; j < 3; j++) l[j] += jolt[j];
        const keep = keepOf(body.q * body.q, l[0], l[1], l[2]);
        for (let j = 0; j < 3; j++) l[j] *= keep;
        const ang = len(l) * dt;
        if (ang < 1e-7) return;
        // the body's frame turned about the lag's axis, then set square again
        const [kx, ky, kz] = norm(l), co = Math.cos(ang), si = Math.sin(ang), m = body.frame;
        for (let col = 0; col < 3; col++) {
          const px = m[col], py = m[3 + col], pz = m[6 + col], kd = (kx * px + ky * py + kz * pz) * (1 - co);
          m[col] = px * co + (ky * pz - kz * py) * si + kx * kd;
          m[3 + col] = py * co + (kz * px - kx * pz) * si + ky * kd;
          m[6 + col] = pz * co + (kx * py - ky * px) * si + kz * kd;
        }
        const a = norm([m[0], m[3], m[6]]), b0 = [m[1], m[4], m[7]], along = dot(a, b0);
        const b = norm([b0[0] - along * a[0], b0[1] - along * a[1], b0[2] - along * a[2]]), c2 = cross(a, b);
        for (let row = 0; row < 3; row++) { m[row * 3] = a[row]; m[row * 3 + 1] = b[row]; m[row * 3 + 2] = c2[row]; }
      });
      for (let k = 0; k < WATER_LAYERS; k++) {
        const o = k * 3, q = k / (WATER_LAYERS - 1), L = s.layers;
        const lx = L[o] + jolt[0], ly = L[o + 1] + jolt[1], lz = L[o + 2] + jolt[2];
        const keep = keepOf(q * q, lx, ly, lz);
        L[o] = lx * keep; L[o + 1] = ly * keep; L[o + 2] = lz * keep;
      }
      // how fast the water still turns against the glass, deep in the ball
      s.flow = len(s.dust[0].lag);
      // how much the glass is being turned, or the water still turns in it: the star dust's facets
      // flash in full then
      s.stir = Math.max(s.stir * Math.exp(-dt / 0.6), clamp((Math.max(len(turn), s.flow) - REST_PACE) / 0.5, 0, 1));
      // A flow without sources or sinks: each part depends only on the other two coordinates. One
      // slow and wide for the drift at rest, two finer ones for the turbulence.
      const flow = (x, y, z, k, ph, out) => {
        out[0] = Math.sin(k * y + ph) + Math.cos(k * z + 1.7 * ph + 1.0);
        out[1] = Math.sin(k * z + 1.3 * ph + 2.0) + Math.cos(k * x + 0.8 * ph + 4.0);
        out[2] = Math.sin(k * x + 1.1 * ph + 5.0) + Math.cos(k * y + 1.5 * ph + 3.0);
      };
      const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
      const ease = 1 - Math.exp(-dt / 0.18);
      for (let i = 0; i < N; i++) {
        const o = i * 3;
        let x = s.pos[o], y = s.pos[o + 1], z = s.pos[o + 2];
        const r = Math.hypot(x, y, z) || 1e-6, q = r / SNOW_WALL;
        // the water's turn at this flake's depth
        let lx = s.lag[o] + jolt[0], ly = s.lag[o + 1] + jolt[1], lz = s.lag[o + 2] + jolt[2];
        const keep = keepOf(q * q, lx, ly, lz);
        lx *= keep; ly *= keep; lz *= keep;
        s.lag[o] = lx; s.lag[o + 1] = ly; s.lag[o + 2] = lz;
        flow(x, y, z, 3.1, 0.05 * t + i, a);
        flow(x, y, z, 4.1, 0.5 * t, b);
        flow(x, y, z, 8.3, 0.9 * t + 2.0, c);
        // each flake has a depth it comes back to, slowly: a storm throws the snow at the wall, and
        // this fills the middle again
        const back = 0.15 * (s.home[i] - r) / r;
        // the flake's own drift in the water: the calm float, the turbulence, the way back to its depth
        let ux = 0.012 * a[0] + storm * (0.13 * b[0] + 0.06 * c[0]) + back * x;
        let uy = 0.012 * a[1] + storm * (0.13 * b[1] + 0.06 * c[1]) + back * y;
        let uz = 0.012 * a[2] + storm * (0.13 * b[2] + 0.06 * c[2]) + back * z;
        // near the wall the calm drift runs along it, so nothing piles up there; turbulence does
        // throw flakes at the wall
        const out = (ux * x + uy * y + uz * z) / r;
        if (out > 0) {
          const hold = smoothstep(0.75, 1, q) * (1 - Math.min(storm, 1));
          ux -= out * hold * x / r; uy -= out * hold * y / r; uz -= out * hold * z / r;
        }
        let vx = s.own[o] + (ux - s.own[o]) * ease, vy = s.own[o + 1] + (uy - s.own[o + 1]) * ease, vz = s.own[o + 2] + (uz - s.own[o + 2]) * ease;
        // The water's turn carries the flake round at once, about the turn's axis, so the flake
        // keeps its depth; on a flick it stays where it was in space. Its own drift moves it on.
        const lw = Math.hypot(lx, ly, lz), swing = lw * dt;
        let rx = x, ry = y, rz = z;
        if (swing > 1e-7) {
          const ax = lx / lw, ay = ly / lw, az = lz / lw, cs = Math.cos(swing), sn = Math.sin(swing), ad = (ax * x + ay * y + az * z) * (1 - cs);
          rx = x * cs + (ay * z - az * y) * sn + ax * ad;
          ry = y * cs + (az * x - ax * z) * sn + ay * ad;
          rz = z * cs + (ax * y - ay * x) * sn + az * ad;
        }
        // (its whole speed against the glass, for the smear)
        s.vel[o] = (rx - x) / dt + vx; s.vel[o + 1] = (ry - y) / dt + vy; s.vel[o + 2] = (rz - z) / dt + vz;
        x = rx + vx * dt; y = ry + vy * dt; z = rz + vz * dt;
        const far = Math.hypot(x, y, z);
        if (far > SNOW_WALL) {
          // the inner wall: back inside, and the drift towards it turned round and halved
          const nx = x / far, ny = y / far, nz = z / far, into = vx * nx + vy * ny + vz * nz;
          x = nx * SNOW_WALL; y = ny * SNOW_WALL; z = nz * SNOW_WALL;
          if (into > 0) { vx -= 1.55 * into * nx; vy -= 1.55 * into * ny; vz -= 1.55 * into * nz; }
        }
        s.pos[o] = x; s.pos[o + 1] = y; s.pos[o + 2] = z;
        s.own[o] = vx; s.own[o + 1] = vy; s.own[o + 2] = vz;
        // it tumbles about its own axis, faster the faster it drifts and the harder the water shears
        const ang = s.rate[i] * (1 + 6 * Math.min(Math.hypot(vx, vy, vz) + 0.25 * lw * r, 1.5)) * dt;
        const co = Math.cos(ang), si = Math.sin(ang), kx = s.axis[o], ky = s.axis[o + 1], kz = s.axis[o + 2];
        for (const v of [s.nrm, s.arm]) {
          const px = v[o], py = v[o + 1], pz = v[o + 2], kd = (kx * px + ky * py + kz * pz) * (1 - co);
          v[o] = px * co + (ky * pz - kz * py) * si + kx * kd;
          v[o + 1] = py * co + (kz * px - kx * pz) * si + ky * kd;
          v[o + 2] = pz * co + (kx * py - ky * px) * si + kz * kd;
        }
      }
      this.stepBubbles(dt, flow, jolt);
    }
    // The screen's own directions as the globe's frame has them: up, to the right, towards the eye.
    screenAxes() {
      const cs = this.camState, L = this.toLocal;
      const local = (v) => [L[0] * v[0] + L[3] * v[1] + L[6] * v[2], L[1] * v[0] + L[4] * v[1] + L[7] * v[2], L[2] * v[0] + L[5] * v[1] + L[8] * v[2]];
      return [local(cs.U), local(cs.R), local(norm(cs.C))];
    }
    // The bubbles of air in the monochrome globe's water. Each has a place in the globe's own
    // frame, a size (0 the smallest, 1 the largest), an age and a number of its own. A few are on
    // their way up from the start, so that there are bubbles to see where nothing moves.
    makeBubbles() {
      const gl = this.gl, B = BUBBLE_MAX;
      const a = {
        pos: new Float32Array(B * 3), size: new Float32Array(B), age: new Float32Array(B), gone: new Float32Array(B),
        own: new Float32Array(B), live: new Uint8Array(B), data: new Float32Array(B * 6), count: 0,
        rand: mulberry(4409), next: 1.5, burst: 0,
      };
      a.vao = gl.createVertexArray();
      gl.bindVertexArray(a.vao);
      a.buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, a.buf);
      gl.bufferData(gl.ARRAY_BUFFER, a.data.byteLength, gl.DYNAMIC_DRAW);
      for (let k = 0; k < 2; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 3, gl.FLOAT, false, 24, k * 12); }
      gl.bindVertexArray(null);
      const axes = this.screenAxes(), from = this.bubbleSource(axes, 0);
      for (let i = 0; i < 8; i++) {
        const way = 1.45 * (i + 0.2 + 0.6 * a.rand()) / 8;
        const at = this.addBubble(a, [from[0] + axes[0][0] * way, from[1] + axes[0][1] * way, from[2] + axes[0][2] * way], 0.2 + 0.8 * a.rand() ** 1.2);
        a.age[at] = 1 + 20 * a.rand();
      }
      // The large ones: a place each, and the water's turn as each has taken it up so far. They are
      // drawn as squares, one for each, with its copy's place on screen.
      const n = LARGE_BUBBLES.length;
      a.large = { pos: new Float32Array(n * 3), lag: new Float32Array(n * 3), data: new Float32Array(n * 10) };
      LARGE_BUBBLES.forEach(([, depth, [x, y, z]], i) => {
        const way = norm([axes[1][0] * x + axes[0][0] * y + axes[2][0] * z, axes[1][1] * x + axes[0][1] * y + axes[2][1] * z, axes[1][2] * x + axes[0][2] * y + axes[2][2] * z]);
        a.large.pos.set(mul(way, depth * SNOW_WALL), i * 3);
      });
      a.large.vao = gl.createVertexArray();
      gl.bindVertexArray(a.large.vao);
      a.large.buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, a.large.buf);
      gl.bufferData(gl.ARRAY_BUFFER, a.large.data.byteLength, gl.DYNAMIC_DRAW);
      [[0, 3, 0], [1, 3, 12], [2, 4, 24]].forEach(([at, size, offset]) => {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, 40, offset);
        gl.vertexAttribDivisor(at, 1);
      });
      gl.bindVertexArray(null);
      return a;
    }
    // Where the thin stream of bubbles leaves at rest: one place low in the ball, in front of its
    // middle, that wanders a little.
    bubbleSource([up, right, eye], t) {
      const x = 0.16 + 0.06 * Math.sin(0.05 * t), y = -0.7, z = 0.3 + 0.05 * Math.sin(0.037 * t + 1);
      return [right[0] * x + up[0] * y + eye[0] * z, right[1] * x + up[1] * y + eye[1] * z, right[2] * x + up[2] * y + eye[2] * z];
    }
    // A new bubble in a free place of the list, if there is one; its place there.
    addBubble(a, p, size) {
      const i = a.live.indexOf(0);
      if (i < 0) return -1;
      a.live[i] = 1; a.size[i] = size; a.age[i] = 0; a.gone[i] = 0; a.own[i] = a.rand();
      a.pos[i * 3] = p[0]; a.pos[i * 3 + 1] = p[1]; a.pos[i * 3 + 2] = p[2];
      return i;
    }
    // One step of the bubbles. A bubble rises towards the top of the screen: a small one slowly and
    // straight, a large one faster and swaying from side to side. The water carries it round as it
    // does the snow, and the turbulence throws it about. At rest a thin stream of them leaves one
    // place low in the ball; shaking the globe scatters small ones all through it. Where a bubble
    // meets the wall in the upper part of the ball it is gone; it never leaves the glass.
    stepBubbles(dt, flow, jolt) {
      this.bubbles ||= this.makeBubbles();
      const s = this.snow, a = this.bubbles;
      const axes = this.screenAxes(), [up, right, eye] = axes, rand = a.rand;
      a.next -= dt;
      if (a.next <= 0) {
        a.next = 1 + 1.6 * rand();
        const from = this.bubbleSource(axes, s.clock);
        this.addBubble(a, [from[0] + 0.024 * (rand() - 0.5), from[1] + 0.024 * (rand() - 0.5), from[2] + 0.024 * (rand() - 0.5)], 0.2 + 0.8 * rand() ** 1.2);
      }
      // A shake: every sharp change of the glass's turn, either way, breaks out small bubbles, by
      // how much of the change was sharper than a calm hand or the app's own turns ever are.
      a.burst = Math.min(a.burst + 2.5 * Math.max(len(jolt) - 8 * dt, 0), BUBBLE_MAX);
      for (; a.burst >= 1; a.burst -= 1) {
        let p;
        do {
          p = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
        } while (dot(p, p) > 1);
        this.addBubble(a, mul(p, 0.8), 0.55 * rand() ** 1.3);
      }
      const t = s.clock, storm = s.storm, L = s.layers, top = WATER_LAYERS - 1;
      const b = [0, 0, 0], c = [0, 0, 0];
      for (let i = 0; i < BUBBLE_MAX; i++) {
        if (!a.live[i]) continue;
        a.age[i] += dt;
        if (a.gone[i] > 0) {
          a.gone[i] += dt;
          if (a.gone[i] > 0.3) a.live[i] = 0;
          continue;
        }
        const o = i * 3, size = a.size[i];
        let x = a.pos[o], y = a.pos[o + 1], z = a.pos[o + 2];
        // the water's turn at its depth carries it round
        const depth = Math.min(Math.hypot(x, y, z) / SNOW_WALL, 1) * top, k = Math.min(Math.floor(depth), top - 1), f = depth - k;
        const lx = lerp(L[k * 3], L[k * 3 + 3], f), ly = lerp(L[k * 3 + 1], L[k * 3 + 4], f), lz = lerp(L[k * 3 + 2], L[k * 3 + 5], f);
        const lw = Math.hypot(lx, ly, lz), swing = lw * dt;
        if (swing > 1e-7) {
          const ax = lx / lw, ay = ly / lw, az = lz / lw, cs = Math.cos(swing), sn = Math.sin(swing), ad = (ax * x + ay * y + az * z) * (1 - cs);
          const rx = x * cs + (ay * z - az * y) * sn + ax * ad, ry = y * cs + (az * x - ax * z) * sn + ay * ad;
          z = z * cs + (ax * y - ay * x) * sn + az * ad; x = rx; y = ry;
        }
        // it rises, the larger the faster; a large one sways across its way as it goes, mostly
        // across the screen
        const rise = 0.035 + 0.115 * size ** 0.8;
        const sway = 0.7 * smoothstep(0.2, 0.7, size) * rise * Math.cos((a.age[i] * 6.2832) / lerp(1.7, 1.3, size) + 6.2832 * a.own[i]);
        const lean = (a.own[i] - 0.5) * 1.4, sx = sway * Math.cos(lean), sz = sway * Math.sin(lean);
        let vx = up[0] * rise + right[0] * sx + eye[0] * sz, vy = up[1] * rise + right[1] * sx + eye[1] * sz, vz = up[2] * rise + right[2] * sx + eye[2] * sz;
        if (storm > 0.01) {
          flow(x, y, z, 4.1, 0.5 * t, b);
          flow(x, y, z, 8.3, 0.9 * t + 2.0, c);
          vx += storm * (0.13 * b[0] + 0.06 * c[0]); vy += storm * (0.13 * b[1] + 0.06 * c[1]); vz += storm * (0.13 * b[2] + 0.06 * c[2]);
        }
        x += vx * dt; y += vy * dt; z += vz * dt;
        // the wall: lower down the bubble slides up along it
        const far = Math.hypot(x, y, z), wall = SNOW_WALL - (BUBBLE_SMALL + (BUBBLE_BIG - BUBBLE_SMALL) * size);
        if (far > wall) {
          x *= wall / far; y *= wall / far; z *= wall / far;
          if ((x * up[0] + y * up[1] + z * up[2]) / wall > 0.3) a.gone[i] = 1e-6;
        }
        a.pos[o] = x; a.pos[o + 1] = y; a.pos[o + 2] = z;
      }
      // The five large bubbles stay: they neither rise nor go. Each hangs at its own depth and
      // drifts slowly. The same water turns them, but they are heavy on the move: a jolt of the
      // glass leaves them where they were, as it leaves the water, and then they take up the
      // water's turn late and let it go late; the turbulence moves them less than half as much as
      // the snow. Near the glass they are turned aside softly and slide along it, and they keep
      // clear of each other.
      const g = a.large, take = 1 - Math.exp(-dt / LARGE_TAKE), d = [0, 0, 0];
      for (let i = 0; i < LARGE_BUBBLES.length; i++) {
        const o = i * 3, rad = LARGE_BUBBLES[i][0], home = LARGE_BUBBLES[i][1] * SNOW_WALL;
        let x = g.pos[o], y = g.pos[o + 1], z = g.pos[o + 2];
        const r = Math.hypot(x, y, z) || 1e-6;
        const depth = Math.min(r / SNOW_WALL, 1) * top, k = Math.min(Math.floor(depth), top - 1), f = depth - k;
        let lx = g.lag[o] + jolt[0], ly = g.lag[o + 1] + jolt[1], lz = g.lag[o + 2] + jolt[2];
        lx += (lerp(L[k * 3], L[k * 3 + 3], f) - lx) * take;
        ly += (lerp(L[k * 3 + 1], L[k * 3 + 4], f) - ly) * take;
        lz += (lerp(L[k * 3 + 2], L[k * 3 + 5], f) - lz) * take;
        g.lag[o] = lx; g.lag[o + 1] = ly; g.lag[o + 2] = lz;
        const lw = Math.hypot(lx, ly, lz), swing = lw * dt;
        if (swing > 1e-7) {
          const ax = lx / lw, ay = ly / lw, az = lz / lw, cs = Math.cos(swing), sn = Math.sin(swing), ad = (ax * x + ay * y + az * z) * (1 - cs);
          const rx = x * cs + (ay * z - az * y) * sn + ax * ad, ry = y * cs + (az * x - ax * z) * sn + ay * ad;
          z = z * cs + (ax * y - ay * x) * sn + az * ad; x = rx; y = ry;
        }
        // its slow drift, and the way back to its own depth
        flow(x, y, z, 2.3, 0.02 * t + 7.0 * i, d);
        const back = 0.06 * (home - r) / r;
        let vx = 0.008 * d[0] + back * x, vy = 0.008 * d[1] + back * y, vz = 0.008 * d[2] + back * z;
        if (storm > 0.01) {
          flow(x, y, z, 4.1, 0.5 * t, b);
          flow(x, y, z, 8.3, 0.9 * t + 2.0, c);
          vx += 0.4 * storm * (0.13 * b[0] + 0.06 * c[0]); vy += 0.4 * storm * (0.13 * b[1] + 0.06 * c[1]); vz += 0.4 * storm * (0.13 * b[2] + 0.06 * c[2]);
        }
        for (let j = 0; j < LARGE_BUBBLES.length; j++) {
          if (j === i) continue;
          const ex = x - g.pos[j * 3], ey = y - g.pos[j * 3 + 1], ez = z - g.pos[j * 3 + 2];
          const apart = Math.hypot(ex, ey, ez) || 1e-6, room = (rad + LARGE_BUBBLES[j][0]) * 1.6;
          if (apart < room) {
            const push = 0.04 * (1 - apart / room) / apart;
            vx += ex * push; vy += ey * push; vz += ez * push;
          }
        }
        // the glass: what carries it towards the wall fades out as it comes near, and it is eased back
        const wall = SNOW_WALL - rad, near = smoothstep(wall - 0.12, wall, r);
        const out = (vx * x + vy * y + vz * z) / r, off = (out > 0 ? out * near : 0) + 0.03 * near;
        vx -= off * x / r; vy -= off * y / r; vz -= off * z / r;
        x += vx * dt; y += vy * dt; z += vz * dt;
        const far = Math.hypot(x, y, z);
        if (far > wall) { x *= wall / far; y *= wall / far; z *= wall / far; }
        g.pos[o] = x; g.pos[o + 1] = y; g.pos[o + 2] = z;
      }
    }
    // Space into a frame that has turned against the glass (m: its axes in the globe's own frame),
    // written into out from the given place on.
    frameIn(m, out, at) {
      const L = this.toLocal;
      for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) {
        out[at + col * 3 + row] = m[row] * L[col * 3] + m[3 + row] * L[col * 3 + 1] + m[6 + row] * L[col * 3 + 2];
      }
      return out;
    }
    // Space into the frame of each shell of star dust: the globe's own frame, turned back by the
    // shell's lag behind the glass.
    dustFrames() {
      this.dustMats ||= new Float32Array(18);
      for (let k = 0; k < 2; k++) this.frameIn(this.snow ? this.snow.dust[k].frame : [1, 0, 0, 0, 1, 0, 0, 0, 1], this.dustMats, k * 9);
      return this.dustMats;
    }
    // Space into the frame of the mist: the globe's own, turned back by the lag of the water by the wall.
    mistFrame() {
      this.mistMat ||= new Float32Array(9);
      return this.frameIn(this.snow ? this.snow.mist.frame : [1, 0, 0, 0, 1, 0, 0, 0, 1], this.mistMat, 0);
    }
    // The snow's flakes, after the crystal: as light, or in the light variant as ink.
    drawSnow(cs, mono, high, planetPx, W, H) {
      this.snow ||= this.makeSnow();
      const gl = this.gl, s = this.snow, N = SNOW_COUNT, d = s.data, turn = s.turn;
      for (let i = 0; i < N; i++) {
        const o = i * 3, at = i * 15;
        d[at] = s.pos[o]; d[at + 1] = s.pos[o + 1]; d[at + 2] = s.pos[o + 2];
        d[at + 3] = s.nrm[o]; d[at + 4] = s.nrm[o + 1]; d[at + 5] = s.nrm[o + 2];
        d[at + 6] = s.arm[o]; d[at + 7] = s.arm[o + 1]; d[at + 8] = s.arm[o + 2];
        // its speed across the picture: against the glass, plus the glass's own turn
        d[at + 12] = s.vel[o] + s.pos[o + 1] * turn[2] - s.pos[o + 2] * turn[1];
        d[at + 13] = s.vel[o + 1] + s.pos[o + 2] * turn[0] - s.pos[o] * turn[2];
        d[at + 14] = s.vel[o + 2] + s.pos[o] * turn[1] - s.pos[o + 1] * turn[0];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, d);
      this.programs.snow ||= this.program(SNOW_VS, SNOW_FS);
      this.use(this.programs.snow);
      this.set('uRes', [W, H]);
      this.set('uCamPos', cs.C); this.set('uCamR', cs.R); this.set('uCamU', cs.U); this.set('uCamF', cs.F);
      this.set('uTan', [cs.tanX, cs.tanY]);
      this.set('uLens', [0, 0, 1]);
      this.set('uToWorld', this.toWorld);
      this.set('uSun', cs.sun);
      this.set('uTint', this.tint);
      this.set('uPlanetPx', planetPx);
      gl.bindVertexArray(s.vao);
      // light where the style is dark, ink where it is light; while one turns into the other, both
      if (high < 0.999) {
        this.set('uInk', 0);
        this.set('uGain', mono * (1 - high));
        gl.drawArrays(gl.POINTS, 0, N);
      }
      if (high > 0.001) {
        this.set('uInk', 1);
        this.set('uGain', mono * high);
        gl.colorMask(false, false, false, true);
        gl.drawArrays(gl.POINTS, 0, N);
        gl.colorMask(true, true, true, true);
      }
    }
    // The bubbles, after the snow: as light over a bent view of what lies behind them, or in the
    // light variant as ink.
    drawBubbles(cs, mono, high, planetPx, W, H) {
      this.bubbles ||= this.makeBubbles();
      const gl = this.gl, a = this.bubbles, d = a.data;
      let n = 0;
      for (let i = 0; i < BUBBLE_MAX; i++) {
        if (!a.live[i]) continue;
        const o = i * 3, at = n * 6, gone = a.gone[i] / 0.3;
        d[at] = a.pos[o]; d[at + 1] = a.pos[o + 1]; d[at + 2] = a.pos[o + 2];
        // it grows into its size, and where it is gone it widens and fades
        d[at + 3] = (BUBBLE_SMALL + (BUBBLE_BIG - BUBBLE_SMALL) * a.size[i]) * (0.5 + 0.5 * smoothstep(0, 0.5, a.age[i])) * (1 + 0.4 * gone);
        d[at + 4] = Math.min(a.age[i] / 0.4, 1) * (1 - gone);
        d[at + 5] = a.own[i];
        n++;
      }
      a.count = n;
      // the planet's square on screen: the picture in it is what the small bubbles bend
      const x0 = clamp(Math.floor(planetPx[0] - planetPx[2]), 0, W), x1 = clamp(Math.ceil(planetPx[0] + planetPx[2]), 0, W);
      const y0 = clamp(Math.floor(planetPx[1] - planetPx[2]), 0, H), y1 = clamp(Math.ceil(planetPx[1] + planetPx[2]), 0, H);
      if (x1 - x0 < 2 || y1 - y0 < 2) return;
      this.behind ||= this.target(BEHIND_SIDE, BEHIND_SIDE, true);
      this.programs.bubble ||= this.program(BUBBLE_VS, BUBBLE_FS);
      const g = a.large, T = this.toWorld, count = LARGE_BUBBLES.length;
      this.behindLarge ||= this.target(LARGE_COPY * count, LARGE_COPY, true);
      const light = high < 0.999;
      // light where the style is dark (it takes the picture's place inside the bubble and leaves the
      // ink's coverage alone), ink where it is light; while one turns into the other, both
      const draw = (first, many, large) => {
        if (light) {
          this.set('uInk', 0);
          this.set('uGain', mono * (1 - high));
          gl.colorMask(true, true, true, false);
          if (large) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, many); else gl.drawArrays(gl.POINTS, first, many);
        }
        if (high > 0.001) {
          this.set('uInk', 1);
          this.set('uGain', mono * high);
          gl.colorMask(false, false, false, true);
          if (large) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, many); else gl.drawArrays(gl.POINTS, first, many);
        }
        gl.colorMask(true, true, true, true);
      };
      const ready = (behind, copies, large) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fbo);
        this.use(this.programs.bubble);
        this.set('uRes', [W, H]);
        this.set('uCamPos', cs.C); this.set('uCamR', cs.R); this.set('uCamU', cs.U); this.set('uCamF', cs.F);
        this.set('uTan', [cs.tanX, cs.tanY]);
        this.set('uLens', [0, 0, 1]);
        this.set('uToWorld', this.toWorld);
        this.set('uSun', cs.sun);
        this.set('uTint', this.tint);
        this.set('uPlanetPx', planetPx);
        this.set('uBehind', behind);
        this.set('uCopies', copies);
        this.set('uLarge', large);
        this.set('uBox', [x0, y0, 1 / (x1 - x0), 1 / (y1 - y0)]);
      };
      // Where each bubble lies on screen and how far from the eye: a bubble shows what lies behind
      // it by bending a copy of the picture, so the bubbles are drawn from the farthest to the
      // nearest and each copy is taken once those behind it are in the picture.
      const place = (px, py, pz, rad) => {
        const rel = [T[0] * px + T[3] * py + T[6] * pz - cs.C[0], T[1] * px + T[4] * py + T[7] * pz - cs.C[1], T[2] * px + T[5] * py + T[8] * pz - cs.C[2]];
        const deep = Math.max(dot(rel, cs.F), 0.1);
        return {
          deep,
          x: ((dot(rel, cs.R) / (deep * cs.tanX)) * 0.5 + 0.5) * W,
          y: ((dot(rel, cs.U) / (deep * cs.tanY)) * 0.5 + 0.5) * H,
          r: (rad * H) / (2 * deep * cs.tanY),
        };
      };
      const order = [];
      for (let k = 0; k < n; k++) order.push({ large: false, k, ...place(d[k * 6], d[k * 6 + 1], d[k * 6 + 2], d[k * 6 + 3]) });
      for (let i = 0; i < count; i++) order.push({ large: true, k: i, ...place(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2], LARGE_BUBBLES[i][0]) });
      order.sort((p, q) => q.deep - p.deep);
      // the small ones go into their buffer in that order, so that each run of them is one range
      a.sorted ||= new Float32Array(BUBBLE_MAX * 6);
      const sorted = a.sorted;
      let m = 0;
      for (const b of order) if (!b.large) { sorted.set(d.subarray(b.k * 6, b.k * 6 + 6), m * 6); b.at = m++; }
      if (n) {
        gl.bindBuffer(gl.ARRAY_BUFFER, a.buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, sorted.subarray(0, n * 6));
      }
      // The large ones' places and the parts of the picture each bends, taken at the picture's own
      // sharpness: where it stands on screen, and as far round it as the bubble reaches.
      for (let i = 0; i < count; i++) {
        const o = i * 3, b = order.find((e) => e.large && e.k === i);
        const reach = Math.ceil(2.3 * b.r) + 1;
        const bx = Math.round(b.x) - reach, by = Math.round(b.y) - reach, side = 2 * reach;
        g.data.set([g.pos[o], g.pos[o + 1], g.pos[o + 2], LARGE_BUBBLES[i][0], 1, i, bx, by, 1 / side, 1 / side], i * 10);
        b.box = [bx, by, side];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, g.data);
      // A run of small ones shares one copy of the planet's square, as long as none of them covers
      // another; they are drawn together.
      let first = 0, many = 0;
      const run = [];
      const flush = () => {
        if (!many) return;
        if (light) {
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.hdr.fbo);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.behind.fbo);
          gl.blitFramebuffer(x0, y0, x1, y1, 0, 0, BEHIND_SIDE, BEHIND_SIDE, gl.COLOR_BUFFER_BIT, gl.LINEAR);
        }
        ready(this.behind.tex, 1, 0);
        gl.bindVertexArray(a.vao);
        draw(first, many, false);
        first += many;
        many = 0;
        run.length = 0;
      };
      for (const b of order) {
        if (!b.large) {
          const reach = Math.max(b.r, 0.75) + 1.5;
          if (run.some((e) => Math.hypot(e.x - b.x, e.y - b.y) < e.reach + reach)) flush();
          run.push({ x: b.x, y: b.y, reach });
          many++;
          continue;
        }
        flush();
        // a large one: its own copy, taken now, and it alone
        const i = b.k, [bx, by, side] = b.box;
        if (light) {
          const sx0 = clamp(bx, 0, W), sx1 = clamp(bx + side, 0, W), sy0 = clamp(by, 0, H), sy1 = clamp(by + side, 0, H);
          if (sx1 > sx0 && sy1 > sy0) {
            const k = LARGE_COPY / side;
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.hdr.fbo);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.behindLarge.fbo);
            gl.blitFramebuffer(sx0, sy0, sx1, sy1, Math.round(i * LARGE_COPY + (sx0 - bx) * k), Math.round((sy0 - by) * k), Math.round(i * LARGE_COPY + (sx1 - bx) * k), Math.round((sy1 - by) * k), gl.COLOR_BUFFER_BIT, gl.LINEAR);
          }
        }
        ready(this.behindLarge.tex, count, 1);
        gl.bindVertexArray(g.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
        // (its instance alone: the attributes start at its record)
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, i * 40);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, i * 40 + 12);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, i * 40 + 24);
        draw(0, 1, true);
      }
      flush();
    }
    setShot(name, { instant = false } = {}) {
      if (!SHOTS[name]) return;
      this.shotName = name;
      const sh = SHOTS[name];
      const c = this.cam;
      c.cx.target = sh.cx; c.cy.target = sh.cy; c.lr.target = Math.log(sh.r);
      c.yaw.target = sh.yaw; c.pitch.target = sh.pitch; c.roll.target = sh.roll;
      c.sx.target = sh.sun[0]; c.sy.target = sh.sun[1]; c.sz.target = sh.sun[2];
      c.sky.target = sh.sky; c.atmo.target = sh.atmo;
      c.fit.target = name === 'home' ? 1 : 0;
      if (name !== 'home' && name !== 'picker') c.zoom.target = 0;
      if (instant || this.reducedMotion) { Object.values(c).forEach((sp) => { if (sp !== c.exposure) sp.snap(sp.target); }); this.lensInit = false; }
      this.smoke.recover = 1.2;
    }
    setOrigin(o) {
      const next = o ? { lat: o.lat, lon: o.lon } : null;
      const prev = this.origin;
      this.origin = next;
      if ((!prev && !next) || (prev && next && prev.lat === next.lat && prev.lon === next.lon)) return;
      // The route starts at the user's point: it is drawn again from the new one, or not at all.
      if (this.routeArc) { this.removeArc(this.routeArc); this.routeArc = null; }
      const connected = this.conn.phase === 'on' || this.conn.phase === 'connecting';
      if (next && this.server && connected)
        this.routeArc = this.addArc(next, this.server, { style: 0, draw1: 1, alpha: this.conn.phase === 'connecting' ? 0.5 : 1 });
    }
    setServers(list) { this.servers = list; }
    // Countries other routes leave through (a module sent through another server or group). The
    // map keeps the last countries while their outline fades out.
    setRoutes(codes) {
      const next = [...new Set(codes)].sort();
      if (next.join(',') === this.routes.codes.join(',')) return;
      this.routes.codes = next;
      if (next.length) this.drawRoutes();
    }
    setServer(server, { animate = true } = {}) {
      const prev = this.server;
      this.server = server;
      this.highlight.selCode = server ? server.code : null;
      this.drawHighlight();
      if (!server) {
        if (this.routeArc) { const old = this.routeArc; this.routeArc = null; this.tween(old, 'alpha', 0, 0.4, ease.out, 0, () => this.removeArc(old)); }
        return;
      }
      if (this.conn.phase === 'on' || this.conn.phase === 'connecting') {
        if (prev && prev.code !== server.code && this.routeArc) {
          const old = this.routeArc;
          this.routeArc = null;
          this.tween(old, 'draw0', 1, 0.6, ease.inOut);
          this.tween(old, 'alpha', 0, 0.7, ease.out, 0.1, () => this.removeArc(old));
        }
        if (!this.routeArc && this.origin) {
          this.routeArc = this.addArc(this.origin, server, { style: 0, draw1: animate ? 0 : 1, alpha: this.conn.phase === 'connecting' ? 0.5 : 1 });
          if (animate) this.tween(this.routeArc, 'draw1', 1, 1.1, ease.inOut, 0.25);
        }
      }
    }
    setHover(code) {
      if (this.hoverCode === code) return;
      this.hoverCode = code;
      this.highlight.hovCode = code;
      clearTimeout(this._hlTimer);
      this._hlTimer = setTimeout(() => this.drawHighlight(), 40);
      if (this.previewArc) {
        const old = this.previewArc;
        this.previewArc = null;
        this.tween(old, 'alpha', 0, 0.25, ease.out, 0, () => this.removeArc(old));
      }
      const target = code && this.servers.find((x) => x.code === code);
      if (target) {
        this.focus = { code, lat: target.lat, lon: target.lon };
        if (this.origin && (!this.server || target.code !== this.server.code)) {
          this.previewArc = this.addArc(this.origin, target, { style: 1, draw1: 0, alpha: 0 });
          this.tween(this.previewArc, 'draw1', 1, 0.55, ease.out);
          this.tween(this.previewArc, 'alpha', 1, 0.25, ease.out);
        }
      } else {
        this.focus = null;
      }
    }
    setConnection(phase) {
      this.conn.phase = phase;
      const c = this.conn;
      const fast = this.reducedMotion;
      clearInterval(this._probeTimer);
      if (phase === 'connecting') {
        c.value.target = 1;
        if (this.server && this.origin) {
          if (this.routeArc) this.removeArc(this.routeArc);
          // not there yet: the route is drawn faint, and once it is out, pulses keep running along it
          this.routeArc = this.addArc(this.origin, this.server, { style: 0, draw1: 0, alpha: 0.5 });
          this.tween(this.routeArc, 'draw1', 1, fast ? 0.01 : 1.25, ease.inOut, fast ? 0 : 0.35);
          if (!fast) this._probeTimer = setTimeout(() => { this.probeRoute(); this._probeTimer = setInterval(() => this.probeRoute(), 1600); }, 2200);
        }
      } else if (phase === 'on') {
        c.value.target = 1;
        c.flash = 1;
        this.tween(c, 'flash', 0, fast ? 0.01 : 1.6, ease.out);
        if (this.server && this.origin && !this.routeArc) this.routeArc = this.addArc(this.origin, this.server, { style: 0, draw1: 1 });
        else if (this.routeArc) {
          // established: the faint route lights up to full
          this.killTweens(this.routeArc); this.routeArc.draw1 = 1; this.routeArc.draw0 = 0;
          this.tween(this.routeArc, 'alpha', 1, fast ? 0.01 : 0.6, ease.out);
        }
      } else {
        c.value.target = 0;
        if (this.routeArc) {
          const old = this.routeArc;
          this.routeArc = null;
          const d = fast ? 0.01 : 0.85;
          this.tween(old, 'draw0', 1, d, ease.inOut);
          this.tween(old, 'alpha', 0, d * 1.1, ease.in, 0, () => this.removeArc(old));
        }
      }
    }
    // one pulse from you to the server along the route, while the connection is still coming up
    probeRoute() {
      if (this.conn.phase !== 'connecting' || !this.server || !this.origin || this.arcs.length > this.arcMax - 4) { if (this.conn.phase !== 'connecting') clearInterval(this._probeTimer); return; }
      const arc = this.addArc(this.origin, this.server, { style: 2, draw0: 0, draw1: 0, alpha: 0.95, color: this.accentSoft || this.accent });
      this.tween(arc, 'draw1', 1, 1.0, ease.inOut);
      this.tween(arc, 'draw0', 1, 0.9, ease.inOut, 0.32, () => this.removeArc(arc));
    }
    zoomBy(deltaY) {
      const z = this.cam.zoom;
      z.target = clamp(z.target - deltaY * 0.0012, -0.25, 0.45);
      this.globe.zoomBack = null;   // the wheel's zoom is the user's own: nothing puts it back
    }
    // One click on a country brings it close: the globe turns it to the front, the camera leans in and
    // the slow turn waits. Six seconds after the last touch the globe comes home, as after a drag.
    focusCountry(lat, lon) {
      const g = this.globe;
      if (g.dragging) return;
      g.dLat = clamp(lat - 6 - (g.baseLat ?? 25), -80, 80);
      g.dLon = wrap180(lon - (g.baseLon ?? 20));
      g.vLat = g.vLon = 0; g.homing = false; g.held = true;
      g.lastInput = this.time; g.flyUntil = this.time + 1.6;
      if (g.zoomBack == null) g.zoomBack = this.cam.zoom.target;
      this.cam.zoom.target = Math.max(this.cam.zoom.target, 0.3);
    }
    resetView() { const g = this.globe; g.dLat = g.dLon = g.vLat = g.vLon = 0; g.homing = false; this.cam.zoom.target = 0; }
    beginDrag() {
      const g = this.globe;
      g.dragging = true; g.homing = false; g.samples = []; g.vLat = g.vLon = 0; g.lastInput = this.time;
      g.held = false; g.flyUntil = 0;
    }
    drag(dx, dy) {
      const g = this.globe;
      const k = (180 / Math.PI) / Math.max(this.planetPx || 300, 40);
      const dl = -dx * k, dt = dy * k;
      g.dLon += dl;
      g.dLat = clamp(g.dLat + dt, -80, 80);
      const now = performance.now();
      g.samples.push([now, dl, dt]);
      while (g.samples.length && now - g.samples[0][0] > 100) g.samples.shift();
      g.lastInput = this.time;
    }
    endDrag() {
      const g = this.globe;
      g.dragging = false;
      g.lastInput = this.time;
      const now = performance.now();
      const recent = g.samples.filter((s) => now - s[0] < 90);
      if (recent.length >= 2) {
        const span = Math.max(16, now - recent[0][0]) / 1000;
        let sl = 0, st = 0;
        for (const s of recent) { sl += s[1]; st += s[2]; }
        g.vLon = clamp(sl / span, -320, 320);
        g.vLat = clamp(st / span, -220, 220);
      } else { g.vLon = g.vLat = 0; }
      g.samples = [];
    }
    spawnTraffic(code) {
      if (!this.server || this.arcs.length > this.arcMax - 4) return;
      const dest = this.servers.find((x) => x.code === code);
      if (!dest) return;
      const arc = this.addArc(this.server, dest, { style: 2, draw1: 0, draw0: 0, alpha: 0.85, color: this.accentSoft || this.accent });
      this.tween(arc, 'draw1', 1, 0.9, ease.out);
      this.tween(arc, 'draw0', 1, 0.9, ease.in, 0.55, () => this.removeArc(arc));
    }
    pick(x, y) {
      if (!this.camState) return null;
      const { C, R, U, F, tanX, tanY } = this.camState;
      const nx = (x / this.cssW) * 2 - 1, ny = 1 - (y / this.cssH) * 2;
      const d = norm(add(F, add(mul(R, nx * tanX), mul(U, ny * tanY))));
      const b = dot(C, d), c = dot(C, C) - 1, disc = b * b - c;
      if (disc < 0 || b > 0) return { hit: false };
      const t = -b - Math.sqrt(disc);
      const P = add(C, mul(d, t));
      return { hit: true, ...toLatLon(this.mulMat(this.toLocal, P)) };
    }
    project(lat, lon, alt = 0) {
      if (!this.camState) return null;
      const { C, R, U, F, tanX, tanY } = this.camState;
      const P = this.mulMat(this.toWorld, mul(geoPoint(lat, lon), 1 + alt));
      const rel = sub(P, C);
      const z = dot(rel, F);
      if (z <= 0.01) return { x: 0, y: 0, visible: 0 };
      const nx = dot(rel, R) / (z * tanX), ny = dot(rel, U) / (z * tanY);
      const facing = dot(norm(P), norm(sub(C, P)));
      return { x: (nx * 0.5 + 0.5) * this.cssW, y: (0.5 - ny * 0.5) * this.cssH, visible: clamp((facing - 0.02) / 0.22, 0, 1) };
    }
    startIntro() {
      const c = this.cam;
      if (this.reducedMotion) { c.exposure.snap(1); this.setShot(this.shotName === 'intro' ? 'home' : this.shotName, { instant: true }); return; }
      this.inIntro = true;
      [c.cx, c.cy, c.lr, c.fit, c.yaw, c.pitch, c.roll].forEach((sp) => { sp.omega = 1.45; });
      [c.sx, c.sy, c.sz].forEach((sp) => { sp.omega = 1.25; });
      c.sky.omega = 0.9; c.exposure.omega = 1.6;
      c.exposure.target = 1;
      clearTimeout(this._introTimer);
      this._introTimer = setTimeout(() => { this.inIntro = false; this.applyCamSpeed(); }, 3600);
    }
    replayIntro(target = 'home') {
      const c = this.cam, sh = SHOTS.intro;
      this.shotName = 'intro';
      c.cx.snap(sh.cx); c.cy.snap(sh.cy); c.lr.snap(Math.log(sh.r)); c.fit.snap(0);
      c.yaw.snap(sh.yaw); c.pitch.snap(sh.pitch); c.roll.snap(sh.roll);
      c.sx.snap(sh.sun[0]); c.sy.snap(sh.sun[1]); c.sz.snap(sh.sun[2]);
      c.sky.snap(0); c.exposure.snap(0);
      this.lensInit = false;   // the space lens starts from the far shot too, not from where it was
      this.setShot(target);
      this.startIntro();
    }
    setPaused(p) { this.paused = p; }

    // ---------- tweens & arcs ----------
    tween(obj, key, to, duration, fn = ease.inOut, delay = 0, done) {
      this.tweens = this.tweens.filter((t) => !(t.obj === obj && t.key === key));
      this.tweens.push({ obj, key, from: obj[key], to, duration: Math.max(duration, 0.001), fn, delay, t: 0, done });
    }
    killTweens(obj) { this.tweens = this.tweens.filter((t) => t.obj !== obj); }
    stepTweens(dt) {
      const finished = [];
      for (const tw of this.tweens) {
        if (tw.delay > 0) { tw.delay -= dt; if (tw.delay > 0) continue; tw.from = tw.obj[tw.key]; }
        tw.t = Math.min(1, tw.t + dt / tw.duration);
        tw.obj[tw.key] = lerp(tw.from, tw.to, tw.fn(tw.t));
        if (tw.t >= 1) finished.push(tw);
      }
      if (finished.length) {
        this.tweens = this.tweens.filter((t) => !finished.includes(t));
        finished.forEach((t) => t.done && t.done());
      }
    }
    addArc(from, to, opts = {}) {
      const a = geoPoint(from.lat, from.lon), b = geoPoint(to.lat, to.lon);
      const arc = { a, b, lift: Math.min(0.022 + angleBetween(a, b) * 0.15, 0.2), draw0: opts.draw0 ?? 0, draw1: opts.draw1 ?? 1, alpha: opts.alpha ?? 1, style: opts.style ?? 0, color: opts.color || null };
      this.arcs.push(arc);
      return arc;
    }
    removeArc(arc) {
      this.arcs = this.arcs.filter((a) => a !== arc);
      this.killTweens(arc);
      if (this.routeArc === arc) this.routeArc = null;
      if (this.previewArc === arc) this.previewArc = null;
    }
    // Where an arc to an exit behind the limb fades out on the disc's edge, as ARC_VS and ARC_FS
    // draw it: a marker position (globe frame) and its strength; null while both ends are in view.
    arcEdge(a, cs) {
      const M = this.toWorld, C = cs.C, cl = len(C), cn = mul(C, 1 / cl);
      const ea = dot(this.mulMat(M, a.a), cn) - 1 / cl, eb = dot(this.mulMat(M, a.b), cn) - 1 / cl;
      const far = 1 - smoothstep(-0.08, 0, Math.min(ea, eb));
      if (far < 0.01) return null;
      const ang = angleBetween(a.a, a.b), s = Math.sin(ang);
      const at = (t) => mul(norm(ang < 1e-4 ? a.a : add(mul(a.a, Math.sin((1 - t) * ang) / s), mul(a.b, Math.sin(t * ang) / s))), 1 + a.lift * Math.sin(Math.PI * t));
      const px = ((2 * cs.tanY) / this.cssH) * Math.sqrt(Math.max(cl * cl - 1, 1e-4));
      // pixels inside the limb; behind the horizon counts as outside
      const inside = (t) => {
        const P = this.mulMat(M, at(t));
        if (dot(P, C) < 1) return -1;
        const b = dot(C, norm(sub(P, C)));
        return (1 - Math.sqrt(Math.max(cl * cl - b * b, 0))) / px;
      };
      // from the end in view towards the hidden one, to where the arc has nearly faded
      const from = ea >= eb ? 0 : 1, to = 1 - from, mark = 4;
      if (inside(from) < mark) return null;
      let lo = from, hi = from;
      for (let i = 1; i <= 48 && hi === from; i++) {
        const t = from + ((to - from) * i) / 48;
        if (inside(t) < mark) hi = t;
        else lo = t;
      }
      if (hi === from) return null;
      for (let i = 0; i < 10; i++) {
        const t = (lo + hi) / 2;
        if (inside(t) < mark) hi = t;
        else lo = t;
      }
      const drawn = smoothstep(lo, lo + 0.04, a.draw1) * (1 - smoothstep(lo - 0.04, lo, a.draw0));
      return { p: mul(at(lo), 1 / 1.004), alpha: far * drawn };
    }
    mulMat(m, v) {
      return [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
    }

    // ---------- frame ----------
    resize() {
      const cssW = this.canvas.clientWidth || 2, cssH = this.canvas.clientHeight || 2;
      let dpr = Math.min(window.devicePixelRatio || 1, 2) * this.renderScale;
      const cap = 4.6e6;
      if (cssW * cssH * dpr * dpr > cap) dpr = Math.sqrt(cap / (cssW * cssH));
      const w = Math.max(2, Math.round(cssW * dpr)), h = Math.max(2, Math.round(cssH * dpr));
      this.cssW = cssW; this.cssH = cssH; this.pxScale = w / cssW;
      const key = `${w}x${h}`;
      if (key === this.lastSize) return;
      this.lastSize = key;
      this.canvas.width = w; this.canvas.height = h;
      const gl = this.gl;
      const free = (t) => { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } };
      free(this.hdr);
      (this.bloom || []).forEach(free);
      (this.cloudRT || []).forEach(free);
      this.hdr = this.target(w, h, true);
      // half resolution, with a guard band around the screen so pushed gas never reaches for
      // image that was not drawn
      this.cloudGuard = 1.2;
      const cw = Math.max(2, Math.round((w / 2) * this.cloudGuard)), ch = Math.max(2, Math.round((h / 2) * this.cloudGuard));
      this.cloudRT = [0, 1, 2].map(() => this.target(cw, ch, true));
      this.buildSmoke(cssW, cssH);
      this.bloom = [];
      let bw = w, bh = h;
      for (let i = 0; i < 6; i++) {
        bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1);
        this.bloom.push(this.target(bw, bh, true));
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    buildSmoke(cssW, cssH) {
      const gl = this.gl;
      if (!this.hdrFloat) { this.sim = null; return; }
      const sw = 192, sh = Math.max(48, Math.round(192 * cssH / Math.max(cssW, 1)));
      if (this.sim && this.sim.w === sw && this.sim.h === sh) return;
      if (this.sim) [...this.sim.vel, ...this.sim.smoke.flat(), ...this.sim.pres, this.sim.div, this.sim.curl].forEach((t) => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); });
      const t = () => this.target(sw, sh, true);
      // three layers: near clouds, mid clouds, far clouds and the sky (radius 0 = infinitely far)
      this.smokeLayers = [17, 38, 0];
      this.sim = { w: sw, h: sh, vel: [t(), t()], smoke: this.smokeLayers.map(() => [t(), t()]), pres: [t(), t()], div: t(), curl: t() };
      this.resetSmoke();
    }
    resetSmoke() {
      const gl = this.gl, S = this.sim;
      if (!S) return;
      const clear = (target, r, g, b, a) => { gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.clearColor(r, g, b, a); gl.clear(gl.COLOR_BUFFER_BIT); };
      S.vel.forEach((x) => clear(x, 0, 0, 0, 0));
      S.smoke.flat().forEach((x) => clear(x, 0, 0, 1, 1));
      S.pres.forEach((x) => clear(x, 0, 0, 0, 0));
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 1);
      this.smoke.lastStir = -1e9;
    }
    setSmoke(p = {}) { Object.assign(this.smoke, p); }
    stepSmoke(dt) {
      const gl = this.gl, S = this.sim, sm = this.smoke;
      if (!S || dt <= 0) return;
      const now = performance.now() / 1000;
      if (sm.segments.length && sm.enabled && sm.force > 0) sm.lastStir = now;
      if (now - sm.lastStir > sm.lifetime * 4 + 3) { sm.segments.length = 0; return; }
      const P = this.programs;
      const texel = [1 / S.w, 1 / S.h];
      const swap = (pair) => { const tmp = pair[0]; pair[0] = pair[1]; pair[1] = tmp; };
      const pass = (prog, target, uniforms) => {
        this.use(prog);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        this.set('uTexel', texel);
        for (const k in uniforms) this.set(k, uniforms[k]);
        this.fullscreen();
      };
      gl.disable(gl.BLEND);
      gl.viewport(0, 0, S.w, S.h);
      // camera moved since the last frame: carry every layer along with its own depth
      const cs = this.camState, pc = this.prevCam;
      if (cs && pc) {
        const lensMoved = Math.abs(cs.lens[2] - pc.lens[2]) > 1e-7 || (cs.lens[2] !== 1 && Math.abs(cs.lens[0] - pc.lens[0]) + Math.abs(cs.lens[1] - pc.lens[1]) > 1e-6);
        // the gas belongs to the background, so it moves with the background camera
        const moved = Math.abs(cs.bgC[0] - pc.bgC[0]) + Math.abs(cs.bgC[1] - pc.bgC[1]) + Math.abs(cs.bgC[2] - pc.bgC[2]) > 1e-6 || dot(cs.F, pc.F) < 0.99999999 || Math.abs(cs.tanX - pc.tanX) > 1e-7 || lensMoved;
        if (moved) {
          const cam = { uCurPos: cs.bgC, uCurR: cs.R, uCurU: cs.U, uCurF: cs.F, uCurTan: [cs.tanX, cs.tanY], uCurLens: cs.lens, uPrevPos: pc.bgC, uPrevR: pc.R, uPrevU: pc.U, uPrevF: pc.F, uPrevTan: [pc.tanX, pc.tanY], uPrevLens: pc.lens };
          pass(P.reproject, S.vel[1], { ...cam, uSrc: S.vel[0].tex, uLayerR: 38, uFresh: [0, 0, 0, 0] });
          swap(S.vel);
          this.smokeLayers.forEach((radius, i) => {
            pass(P.reproject, S.smoke[i][1], { ...cam, uSrc: S.smoke[i][0].tex, uLayerR: radius, uFresh: [0, 0, 1, 1] });
            swap(S.smoke[i]);
          });
        }
      }
      const steps = Math.max(1, Math.ceil(dt / 0.025));
      const h = dt / steps;
      const limit = 64;
      const force = sm.force / 100;
      const cellsX = (S.w - 1) / this.cssW, cellsY = (S.h - 1) / this.cssH;
      const rad = [Math.max(2, sm.radius * cellsX), Math.max(2, sm.radius * cellsY)];
      for (let s = 0; s < steps; s++) {
        pass(P.advectVel, S.vel[1], { uVel: S.vel[0].tex, uDt: h, uDamp: Math.exp(-h / sm.lifetime), uCool: Math.exp(-h / (sm.lifetime * 0.8)) });
        swap(S.vel);
        if (s === 0 && sm.enabled && force > 0) {
          for (const seg of sm.segments) {
            const ax = seg[0] * cellsX, ay = (this.cssH - seg[1]) * cellsY, bx = seg[2] * cellsX, by = (this.cssH - seg[3]) * cellsY;
            const travel = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
            if (travel < 0.1 || travel > Math.max(100, this.cssW * 0.3)) continue;
            pass(P.splat, S.vel[1], { uVel: S.vel[0].tex, uA: [ax, ay], uB: [bx, by], uRadius: rad, uForce: [(bx - ax) * 6 * force, (by - ay) * 6 * force], uHeat: Math.min(travel / 45, 0.4) * force, uLimit: limit });
            swap(S.vel);
          }
        }
        pass(P.curl, S.curl, { uVel: S.vel[0].tex });
        pass(P.vorticity, S.vel[1], { uVel: S.vel[0].tex, uCurl: S.curl.tex, uDt: h, uCurlK: (sm.curl / 100) * 3.2, uBuoy: 2.2, uLimit: limit });
        swap(S.vel);
        pass(P.divergence, S.div, { uVel: S.vel[0].tex });
        gl.bindFramebuffer(gl.FRAMEBUFFER, S.pres[0].fbo);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 1);
        for (let i = 0; i < 28; i++) { pass(P.pressure, S.pres[1], { uPressure: S.pres[0].tex, uDiv: S.div.tex }); swap(S.pres); }
        pass(P.gradient, S.vel[1], { uPressure: S.pres[0].tex, uVel: S.vel[0].tex });
        swap(S.vel);
        const regen = (1.25 / Math.max(1.5, sm.lifetime * 0.8)) * (sm.recover > 0 ? 6 : 1);
        for (const layer of S.smoke) {
          pass(P.advectSmoke, layer[1], { uVel: S.vel[0].tex, uSmoke: layer[0].tex, uDt: h, uStir: 0.2, uRegen: regen });
          swap(layer);
        }
      }
      sm.segments.length = 0;
      if (sm.recover > 0) sm.recover -= dt;
    }

    basis(yaw, pitch, roll) {
      const F = norm([-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]);
      let R = norm(cross(F, [0, 1, 0]));
      let U = cross(R, F);
      const cr = Math.cos(roll), sr = Math.sin(roll);
      return { F, R: add(mul(R, cr), mul(U, sr)), U: sub(mul(U, cr), mul(R, sr)) };
    }

    // Screen x of the left edge of the disc updateCamera draws at (px, py) with radius rpx: its
    // perspective makes the disc a little narrower and further right than the plain circle.
    // Exact on the planet's own row, where the home shot's disc is widest.
    discLeft(px, py, rpx, W, H, tanY) {
      const tanX = tanY * (W / H);
      const nx = (px / W) * 2 - 1, ny = 1 - (py / H) * 2;
      const cos = 1 / Math.hypot(1, nx * tanX, ny * tanY);
      const A = Math.atan(((2 * rpx) / H) * tanY * Math.pow(cos, 1.5));
      return (Math.tan(Math.atan(nx * tanX) - A) / tanX * 0.5 + 0.5) * W;
    }

    // How far the home shot moves off SHOTS.home on this stage (see HOME_REACH). It is applied as
    // cam.fit of it rather than through the shot's springs: a resize is followed at once, and a
    // flight to or from the home shot blends it in or out.
    homeFit(W, H, tanY) {
      const st = this.stage, sh = SHOTS.home, inset = this.homeInset?.value, fit = this.homeFitCache;
      const key = `${W} ${H} ${st.left} ${st.top} ${st.width} ${st.height} ${inset} ${this.look.size}`;
      if (fit.key === key) return fit;
      fit.key = key; fit.dcx = 0; fit.dlr = 0;
      if (inset == null || !(st.width > 0 && st.height > 0)) return fit;
      const px = st.left + sh.cx * st.width, py = st.top + sh.cy * st.height;
      const r = sh.r * st.height * this.look.size;
      const left = this.discLeft(px, py, r, W, H, tanY);
      const want = st.left + inset - HOME_REACH;
      if (left >= want) return fit;
      // the left edge moves by d: (1 - HOME_SHRINK) d from the centre, HOME_SHRINK d from the size
      const half = px - left;
      const scale = (d) => Math.max(0.6, 1 - (HOME_SHRINK * d) / half);
      let d = want - left;
      for (let i = 0; i < 4; i++) d += want - this.discLeft(px + (1 - HOME_SHRINK) * d, py, r * scale(d), W, H, tanY);
      fit.dcx = ((1 - HOME_SHRINK) * d) / st.width;
      fit.dlr = Math.log(scale(d));
      return fit;
    }

    updateCamera(dt) {
      const c = this.cam;
      Object.values(c).forEach((sp) => sp.step(dt));
      const par = this.parallax;
      const depth = this.reducedMotion ? 0 : this.depth;
      if (!this.globe.dragging) {
        par.x.target = this.pointer.inside ? this.pointer.nx : 0;
        par.y.target = this.pointer.inside ? this.pointer.ny : 0;
      }
      par.x.step(dt); par.y.step(dt);

      const W = this.cssW, H = this.cssH, st = this.stage;
      const tanY = Math.tan(18 * DEG), tanX = tanY * (W / H);
      const base = this.basis(c.yaw.value, c.pitch.value, c.roll.value);
      const sway = this.animated && !this.reducedMotion ? 0.012 : 0;
      const live = this.basis(c.yaw.value + par.x.value * 0.11 * depth + Math.sin(this.time * 0.06) * sway, c.pitch.value + par.y.value * 0.07 * depth + Math.sin(this.time * 0.045 + 1.3) * sway * 0.6, c.roll.value);

      if (this.homeInset) { if (this.reducedMotion) this.homeInset.snap(); else this.homeInset.step(dt); }
      const fit = this.homeFit(W, H, tanY);
      const lr = c.lr.value + fit.dlr * c.fit.value;
      const zoom = Math.exp(c.zoom.value) * this.look.size;
      const px = st.left + (c.cx.value + fit.dcx * c.fit.value) * st.width;
      const py = st.top + c.cy.value * st.height;
      const rpx = Math.exp(lr) * st.height * zoom;
      this.planetPx = rpx;
      const nx = (px / W) * 2 - 1, ny = 1 - (py / H) * 2;
      const lineOfSight = (B) => norm(add(B.F, add(mul(B.R, nx * tanX), mul(B.U, ny * tanY))));
      const u = lineOfSight(live);
      const theta = Math.acos(clamp(dot(u, live.F), -1, 1));
      const tanA = ((2 * rpx) / H) * tanY * Math.pow(Math.cos(theta), 1.5);
      const D = 1 / Math.sin(Math.max(Math.atan(tanA), 0.002));
      const C = mul(u, -D);
      this.planetCircle = { x: px, y: py, r: rpx };

      // The space lens (see LENS_OMEGA): scale the background about the planet, a beat after its size.
      // In «С задержкой» the background is also seen from its own camera, which keeps the distance of
      // the home shot: the camera's flight in and out never reaches the background. Otherwise the near
      // clouds, stars and dust first came closer with the camera and only then fell back with the lens.
      const L = this.look;
      const lensOn = L.spaceLens === 'delay' && !this.reducedMotion;
      const homeLr = LENS_REF + fit.dlr;   // the home shot as this stage frames it
      this.lens.target = lensOn ? clamp(lr + c.zoom.value - homeLr, -1.5, 1.6) * L.lensDepth : 0;
      this.bgBlend.target = lensOn ? 1 : 0;
      if (!this.lensInit || this.reducedMotion) { this.lens.snap(); this.bgBlend.snap(); this.lensInit = true; }
      this.lens.omega = LENS_OMEGA * (this.inIntro ? 0.6 : Math.max(0.2, L.camSpeed));
      this.lens.step(dt);
      this.bgBlend.step(dt);
      const lens = [clamp(nx, -1, 1), clamp(ny, -1, 1), Math.exp(-LENS_K * this.lens.value)];
      // one fixed distance (the home shot's), whatever the planet's place on screen: no flight in or out at all
      const tanHome = ((2 * Math.exp(homeLr) * st.height * L.size) / H) * tanY;
      const Dhome = 1 / Math.sin(Math.max(Math.atan(tanHome), 0.002));
      const bgC = mul(u, -lerp(D, Dhome, this.bgBlend.value));

      // Light and globe orientation come from the parallax-free camera: while the pointer orbits
      // the camera, the planet and its terminator stay fixed in space and visibly turn.
      const uB = lineOfSight(base);
      const Zp = mul(uB, -1);
      const Xp = norm(sub(base.R, mul(Zp, dot(base.R, Zp))));
      const Yp = cross(Zp, Xp);
      const sunCam = norm([c.sx.value, c.sy.value, c.sz.value]);
      const sun = norm(add(add(mul(Xp, sunCam[0]), mul(Yp, sunCam[1])), mul(Zp, sunCam[2])));

      const g = this.globe;
      const Cdir = Zp;
      const Up = norm(sub(base.U, mul(Cdir, dot(base.U, Cdir))));
      const Rt = cross(Up, Cdir);
      const f = geoPoint(g.lat.value, g.lon.value);
      const la = g.lat.value * DEG, lo = g.lon.value * DEG;
      const n = [-Math.sin(la) * Math.cos(lo), Math.cos(la), Math.sin(la) * Math.sin(lo)];
      const e = cross(n, f);
      const Wb = [Cdir, Up, Rt], Lb = [f, n, e];
      const M = new Float32Array(9);
      for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) {
        let sum = 0;
        for (let k = 0; k < 3; k++) sum += Wb[k][row] * Lb[k][col];
        M[col * 3 + row] = sum;
      }
      this.toWorld = M;
      this.toLocal = new Float32Array([M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);
      // How much the camera is moving: turning, flying between screens, coming closer. The stars of
      // the monochrome sky glitter with it.
      const was = this.camWas;
      if (was && dt > 0) {
        const turning = Math.acos(clamp(dot(live.F, was.F), -1, 1)) / dt;
        const closing = (Math.abs(Math.log(D / was.D)) + Math.abs(this.lens.value - was.lens)) / dt;
        this.camStir = Math.max(this.camStir * Math.exp(-dt / 0.5), Math.min(1, turning / 0.12 + closing / 0.5));
      }
      this.camWas = { F: live.F, D, lens: this.lens.value };
      // the camera's turn and how close it has come, for the soft lights in the foreground
      this.viewTurn = [c.yaw.value + par.x.value * 0.11 * depth, c.pitch.value + par.y.value * 0.07 * depth, lr + c.zoom.value - homeLr];
      this.camState = { C, R: live.R, U: live.U, F: live.F, tanX, tanY, sun, D, lens, bgC };
    }

    updateGlobe(dt) {
      const g = this.globe;
      if (!g.dragging && !g.homing) {
        // a throw coasts and slows down; once it is slow, the return below takes over
        g.dLon += g.vLon * dt;
        g.dLat = clamp(g.dLat + g.vLat * dt, -80, 80);
        const decay = Math.exp(-dt * 3.2);
        g.vLon *= decay; g.vLat *= decay;
        if (Math.abs(g.vLon) < 0.4) g.vLon = 0;
        if (Math.abs(g.vLat) < 0.4) g.vLat = 0;
      }
      const shot = this.shotName;
      const connected = this.conn.phase === 'on' || this.conn.phase === 'connecting';
      const route = this.server && this.origin
        ? toLatLon(midpoint(geoPoint(this.origin.lat, this.origin.lon), geoPoint(this.server.lat, this.server.lon)))
        : this.server ? { lat: this.server.lat, lon: this.server.lon } : { lat: 40, lon: 30 };
      let mode, baseLat = 25, baseLon = 20;
      if (shot === 'picker' && (this.focus || this.server)) {
        const t = this.focus || this.server;
        mode = 'focus:' + (t.code || 'x'); baseLat = t.lat - 6; baseLon = t.lon;
      } else if (shot === 'home' || shot === 'picker') {
        if (connected && this.server) { mode = 'route:' + this.server.code; baseLat = route.lat - 9; baseLon = route.lon; }
        else mode = 'spin';
      } else {
        mode = 'shot:' + shot;
        if (shot === 'profiles') { baseLat = route.lat - 50; baseLon = route.lon + 6; }
        else if (shot === 'connections') { baseLat = (this.server ? this.server.lat : 45) - 12; baseLon = (this.server ? this.server.lon : 20) - 18; }
        else if (shot === 'logs') { baseLat = route.lat - 32; baseLon = route.lon + 28; }
        else if (shot === 'settings') { baseLat = 18; baseLon = route.lon; }
        else if (shot === 'routing') { baseLat = 14; baseLon = 22; }
      }
      if (mode !== g.mode) {
        g.mode = mode;
        if (!g.dragging) { g.dLon = 0; g.dLat = 0; g.vLon = 0; g.vLat = 0; g.homing = false; }
        if (mode === 'spin') g.spinLon = g.lon.value - g.dLon;
        // a country held up close lets go when the view changes; on the home screen its zoom goes back
        if (g.zoomBack != null && !mode.startsWith('shot:')) this.cam.zoom.target = g.zoomBack;
        g.zoomBack = null; g.held = false; g.flyUntil = 0;
      }
      let targetLat, targetLon;
      if (mode === 'spin') {
        // without a connection the globe leans towards where you are and turns slowly
        const speed = this.reducedMotion || !this.animated ? 0 : g.spin * this.look.spin;
        if (!g.homing && !g.held) g.spinLon += speed * dt;   // the turn waits while the globe comes home or holds a country
        g.baseLat = clamp((this.origin ? this.origin.lat : 40) - 10, -60, 60); g.baseLon = g.spinLon;
        targetLon = g.spinLon + g.dLon;
        targetLat = clamp(g.baseLat + g.dLat, -80, 80);
      } else {
        const sway = mode.startsWith('route') && this.animated && !this.reducedMotion && !g.held ? 4 * Math.sin(this.time * 0.07) : 0;
        g.baseLat = baseLat; g.baseLon = baseLon + sway;
        targetLon = g.baseLon + g.dLon;
        targetLat = clamp(baseLat + g.dLat, -80, 80);
      }
      const idle = this.time - g.lastInput;
      const coasting = Math.abs(g.vLon) > 6 || Math.abs(g.vLat) > 6;
      const moving = g.dragging || coasting;
      // Six seconds after the globe was let go, it turns back home the short way round, never
      // unwinding every turn it was spun: without a connection to where you are (the slow turn then
      // carries on from there), connected to the route, in the server list to the chosen country.
      if (g.dragging) g.homing = false;
      else if (!coasting && idle > 6 && (g.homing || g.dLat !== 0 || g.dLon !== 0)) {
        if (!g.homing) {
          g.homing = true;
          g.held = false; g.flyUntil = 0;
          if (g.zoomBack != null) { this.cam.zoom.target = g.zoomBack; g.zoomBack = null; }
          if (mode === 'spin') {
            const cur = g.spinLon + g.dLon;
            g.spinLon = this.origin ? cur + wrap180(this.origin.lon - cur) : cur;
            g.dLon = cur - g.spinLon;
          }
          g.backLat.snap(g.dLat); g.backLon.snap(wrap180(g.dLon));
          g.vLat = 0; g.vLon = 0;
          g.backLat.target = 0; g.backLon.target = 0;
        }
        g.backLat.step(dt); g.backLon.step(dt);
        g.dLat = g.backLat.value; g.dLon = g.backLon.value;
        if (Math.abs(g.dLat) < 0.02 && Math.abs(g.dLon) < 0.02 && Math.abs(g.backLat.velocity) + Math.abs(g.backLon.velocity) < 0.05) { g.dLat = 0; g.dLon = 0; g.homing = false; }
      }
      g.lat.target = targetLat;
      g.lon.target = g.lon.value + wrap180(targetLon - g.lon.value);
      // bringing a country close is a soft flight, not the tight follow a drag gets
      const flying = !g.dragging && g.flyUntil > this.time;
      const w = flying ? 3.2 : moving || idle < 0.3 ? 16 : mode === 'spin' ? 6 : 2.6;
      g.lat.omega = g.lon.omega = w;
      // In monochrome the water in the globe takes every turn of the glass. A long turn the app
      // makes itself (to a server, to a route, to a country brought close, back home) goes there
      // at an even pace instead of rushing its first half, so the water is drawn along rather than
      // whirled. (A spring kept this far behind its goal moves at that pace; the two turns, about
      // the globe's axis and across it, share the pace.)
      if (w < 16 && this.tone.mono.value > 0.5) {
        const reach = (2 * TURN_PACE) / w, toLon = g.lon.target - g.lon.value, toLat = g.lat.target - g.lat.value;
        const far = Math.hypot(toLon, toLat);
        if (far > reach) {
          g.lon.target = g.lon.value + (toLon * reach) / far;
          g.lat.target = g.lat.value + (toLat * reach) / far;
        }
      }
      g.lat.step(dt); g.lon.step(dt);
      if (Math.abs(g.lon.value) > 3600) {
        const k = Math.round(g.lon.value / 360) * 360;
        g.lon.value -= k; g.lon.target -= k; g.spinLon -= k;
      }
    }

    loop(now) {
      this._frame = 0;
      // hidden, or asleep behind other windows: no callback is asked for until the page shows
      // again or something wakes the scene
      if (this.destroyed || document.hidden || this.asleep(now)) return;
      this._frame = requestAnimationFrame(this._loop);
      // Callbacks come on refreshes; a late one only makes a longer gap, so shorter gaps are
      // followed quickly and longer ones slowly (the window moved to another monitor).
      const gap = now - this._called;
      this._called = now;
      if (gap > 2 && gap < 50) this.refresh += (gap - this.refresh) * (gap < this.refresh ? 0.5 : 0.02);
      const every = Math.max(1, Math.round(this.frameBudget() / this.refresh));
      if (now - this._drawn < (every - 0.5) * this.refresh) return;
      this._drawn = now;
      let dt = (now - this._last) / 1000;
      this._last = now;
      if (!(dt > 0)) dt = 0.016;
      this.frame(Math.min(dt, 1 / 20), (every * this.refresh) / 1000);
    }

    // Milliseconds per drawn frame. The slow turn, the drift after the pointer and the gas look the
    // same at 60 frames a second as at a monitor's 174; the bakes, a drag, a throw, a zoom and a
    // flight between screens get every refresh. Behind other windows the scene moves at 30.
    frameBudget() {
      if (this.bakeQueue.length) return 0;
      if (!this.focused) return 1000 / 30;
      const g = this.globe, c = this.cam;
      if (g.dragging || Math.abs(g.vLon) > 6 || Math.abs(g.vLat) > 6) return 0;
      for (const sp of [c.cx, c.cy, c.lr, c.fit, c.yaw, c.pitch, c.roll, c.zoom]) {
        if (Math.abs(sp.target - sp.value) > 1e-3 || Math.abs(sp.velocity) > 1e-3) return 0;
      }
      return 1000 / 60;
    }

    setFocused(focused) {
      if (this.focused === focused) return;
      this.focused = focused;
      this.frameTimes.length = 0;
      this.wake();
    }
    // Behind other windows the scene stops once everything the app last changed has played out
    // (springs still, no tweens, no drag or throw, REST_MS gone): only the slow turn would go on,
    // and a still frame costs the graphics card nothing, as a minimized window does. The parallax
    // counts as still within 0.01 (a fraction of a pixel), as it creeps back slowly.
    asleep(now) {
      if (this.focused || now < this._restAt || this.bakeQueue.length || this.tweens.length) return false;
      const g = this.globe;
      if (g.dragging || g.homing || g.flyUntil > this.time || Math.abs(g.vLon) > 0.05 || Math.abs(g.vLat) > 0.05) return false;
      // the water in the monochrome globe comes to rest first; its last slow turn does not count
      if (this.snow && this.tone.mono.value > 0.001 && (this.snow.storm > 0.06 || this.snow.flow > 0.12 || dot(this.snow.shear, this.snow.shear) > 0.09)) return false;
      const still = (sp, near = 1e-3) => Math.abs(sp.target - sp.value) < near && Math.abs(sp.velocity) < near;
      const springs = [...Object.values(this.cam), this.lens, this.bgBlend, this.conn.value, this.highlight.sel, this.highlight.hov, this.routes.k, this.overlayAlpha, ...this.styleMix, this.tone.mono, this.tone.high, this.swirl];
      if (this.homeInset) springs.push(this.homeInset);
      return springs.every((sp) => still(sp)) && still(this.parallax.x, 0.01) && still(this.parallax.y, 0.01);
    }
    // Anything the app tells the scene wakes it: behind other windows it then draws until that has
    // played out.
    wake() {
      this._restAt = performance.now() + REST_MS;
      if (this.destroyed || this._frame || document.hidden) return;
      this._last = performance.now();
      this._frame = requestAnimationFrame(this._loop);
    }

    frame(dt, budget) {
      if (this.bakeQueue.length) {
        const job = this.bakeQueue.shift();
        job();
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
        if (!this.bakeQueue.length) { this.ready = true; this.emit('ready'); }
        return;
      }
      const animate = this.animated && !this.paused;
      if (animate) this.time += dt;
      // the cloud clock runs with the globe's slow turn, faster while connecting
      this.swirl.target = this.conn.phase === 'connecting' ? 1 : 0;
      this.swirl.step(dt);
      readTuning(this.tuning);
      if (animate && !this.reducedMotion) this.cloudT += dt * (1 + 3 * this.swirl.value) * this.tuning.cloudSpeed;
      // what lives inside the crystal keeps an even pace of its own
      if (animate && !this.reducedMotion) this.lifeT += dt;
      // in monochrome the clouds of space turn about themselves three times as fast
      if (animate && !this.reducedMotion) this.hazeSpin += 2 * dt * this.tone.mono.value;
      this.snowDt = animate && !this.reducedMotion ? dt : 0;
      this.resize();
      this.updateCamera(dt);
      this.updateGlobe(dt);
      // the snow stands still with reduced motion and with the animations off: no turn moves it
      if (this.snowDt > 0 && this.tone.mono.value > 0.001) this.stepSnow(this.snowDt);
      else if (this.snow) { this.snow.facing = null; this.snow.turn.fill(0); }   // a turn made meanwhile is not the water's
      this.stepTweens(dt);
      this.conn.value.step(dt);
      this.styleMix.forEach((sp) => sp.step(dt));
      this.tone.mono.step(dt);
      this.tone.high.step(dt);
      this.highlight.sel.target = this.server ? 1 : 0;
      this.highlight.hov.target = this.hoverCode ? 1 : 0;
      this.highlight.sel.step(dt); this.highlight.hov.step(dt);
      this.routes.k.target = this.routes.codes.length && this.rtTex ? 1 : 0;
      this.routes.k.step(dt);
      this.overlayAlpha.target = OVERLAY[this.shotName] ?? 1;
      this.overlayAlpha.step(dt);
      for (let i = 0; i < 3; i++) this.accent[i] = lerp(this.accent[i], this.accentTarget[i], 1 - Math.exp(-dt * 6));
      for (let i = 0; i < 3; i++) this.tint[i] = lerp(this.tint[i], this.tintTarget[i], 1 - Math.exp(-dt * 6));
      this.pointer.stir *= Math.exp(-dt * 1.4);
      if (animate) this.stepSmoke(dt); else this.smoke.segments.length = 0;
      this.render();
      this.prevCam = this.camState;
      this.measure(dt, budget);
      this.emit('frame', this);
    }

    // Frames slower than 30 a second, or well behind their budget, mean the GPU cannot keep up:
    // the resolution steps down. It steps back once frames come in their budget again.
    measure(dt, budget) {
      const ft = this.frameTimes;
      ft.push(dt, budget);
      if (ft.length >= 240) {
        let spent = 0, planned = 0;
        for (let i = 0; i < ft.length; i += 2) { spent += ft[i]; planned += ft[i + 1]; }
        const avg = spent / 120, want = planned / 120;
        ft.length = 0;
        if (this.scaleLock > 0) this.scaleLock--;
        if (avg > Math.max(0.034, want * 1.6)) {
          if (++this.slowWindows >= 2 && this.renderScale > 0.75) { this.renderScale = Math.max(0.75, this.renderScale - 0.1); this.slowWindows = 0; this.scaleLock = 15; }
        } else {
          this.slowWindows = 0;
          if (avg < Math.max(0.013, want * 1.15) && this.renderScale < 1 && this.scaleLock === 0) this.renderScale = Math.min(1, this.renderScale + 0.05);
        }
      }
    }

    render() {
      const gl = this.gl;
      const cs = this.camState;
      const W = this.canvas.width, H = this.canvas.height;
      const c = this.cam, L = this.look;
      const accent = this.accent;
      const mono = this.tone.mono.value, high = this.tone.high.value;
      const conn = this.conn.value.value;
      const atmoDay = mix3(mix3([0.16, 0.36, 1.0], accent, 0.28 + 0.42 * conn), mix3([0.94, 0.95, 1.0], this.tint, 0.4), mono);
      const atmoTwi = mix3(mix3([0.85, 0.32, 0.55], accent, 0.3), mix3([0.8, 0.8, 0.9], this.tint, 0.55), mono);
      const city = mix3(mix3([1.0, 0.70, 0.40], accent, 0.38), [0.95, 0.96, 1.0], mono);
      this.accentSoft = mix3(accent, [1, 1, 1], 0.25);
      const style = this.styleMix.map((sp) => sp.value);
      const overlay = this.overlayAlpha.value;
      const skyGain = c.sky.value;

      const camUniforms = () => {
        this.set('uRes', [W, H]);
        this.set('uCamPos', cs.C); this.set('uCamR', cs.R); this.set('uCamU', cs.U); this.set('uCamF', cs.F);
        this.set('uTan', [cs.tanX, cs.tanY]);
        this.set('uLens', [0, 0, 1]);   // the background passes below set the space lens themselves
      };
      const smokeOn = this.sim && this.smoke.enabled ? 1 : 0;
      const smokeScale = this.sim ? [W / this.sim.w, H / this.sim.h] : [1, 1];
      if (mono > 0.001 && !this.crystalTex) this.bakeCrystalClouds();
      if (mono > 0.001 && !this.frostTex) this.bakeFrost();
      // In monochrome the same clouds, sky, stars and dust turn silver: brighter nebulae with white
      // hearts and a second set of stars over the standard one. A look-tuning stand's factors
      // (readTuning) scale them; at mono 0 every factor here is exactly 1.
      const tune = this.tuning;
      const nebK = lerp(1, (2.8 + 5.0 * high) * tune.nebula, mono);
      // the accent deeper than its tint: the colour of the smoke's veins and edges
      const deepest = Math.max(this.tint[0] ** 2, this.tint[1] ** 2, this.tint[2] ** 2, 1e-3);
      const tintDeep = this.tint.map((v) => v ** 2 / deepest);

      // nebula clouds: each depth layer into its own half-resolution buffer; the sky pass then
      // pushes every layer with its own smoke field and adds them up
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.use(this.programs.clouds);
      camUniforms();
      this.set('uTan', [cs.tanX * this.cloudGuard, cs.tanY * this.cloudGuard]);
      // the buffers see the guard band's wider view, so the planet sits closer to their centre there
      this.set('uLens', [cs.lens[0] / this.cloudGuard, cs.lens[1] / this.cloudGuard, cs.lens[2]]);
      this.set('uCamPos', cs.bgC);
      this.set('uAtlas', this.cloudTex);
      // in monochrome the clouds of space are silver smoke, part of it in the accent
      this.set('uColA', mix3(mix3(accent.map((v) => v * v * 1.4), [0.85, 0.25, 0.8], 0.2).map((v) => v * 0.72), [0.94, 0.95, 0.99], mono));
      this.set('uColB', mix3(mix3([0.1, 0.25, 1.0], accent, 0.25).map((v) => v * 0.58), mix3([0.52, 0.55, 0.64], tintDeep.map((v) => v * 0.7), 0.7), mono));
      this.set('uGain', skyGain * L.nebula * nebK);
      this.set('uTime', this.time + this.hazeSpin);
      this.set('uSun', cs.sun);
      gl.bindVertexArray(this.cloudGeo.vao);
      gl.viewport(0, 0, this.cloudRT[0].w, this.cloudRT[0].h);
      gl.clearColor(0, 0, 0, 0);
      // (in monochrome the clouds leave the layers' alpha clear: the bright smoke marks itself there)
      const brightOn = mono > 0.001;
      this.cloudRT.forEach((rt, i) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.set('uLayerSel', i);
        if (brightOn) gl.colorMask(true, true, true, false);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.cloudCount);
        if (brightOn) gl.colorMask(true, true, true, true);
      });
      if (brightOn) {
        // the bright smoke, into the same layers; it turns about itself on the crystal's clock, which
        // stands with reduced motion
        this.programs.bright ||= this.program(CLOUD_VS, BRIGHT_FS);
        this.use(this.programs.bright);
        camUniforms();
        this.set('uTan', [cs.tanX * this.cloudGuard, cs.tanY * this.cloudGuard]);
        this.set('uLens', [cs.lens[0] / this.cloudGuard, cs.lens[1] / this.cloudGuard, cs.lens[2]]);
        this.set('uCamPos', cs.bgC);
        this.set('uAtlas', this.cloudTex);
        this.set('uColA', [0.94, 0.95, 0.99]);
        this.set('uColB', mix3([0.52, 0.55, 0.64], tintDeep.map((v) => v * 0.7), 0.7));
        this.set('uGain', skyGain * L.nebula * nebK * mono * BRIGHT_GAIN * lerp(1, BRIGHT_HIGH, high));
        this.set('uTime', this.lifeT * 3);
        this.set('uSun', cs.sun);
        gl.bindVertexArray(this.brightGeo.vao);
        this.cloudRT.forEach((rt, i) => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
          this.set('uLayerSel', i);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.brightCount);
        });
      }
      gl.clearColor(0, 0, 0, 1);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fbo);
      gl.viewport(0, 0, W, H);
      gl.disable(gl.BLEND);

      // sky (infinitely far) with the cloud layers; in monochrome its own program, where the smoke is alive
      if (mono > 0.001) this.programs.skyMono ||= this.program(FULLSCREEN_VS, SKY_MONO_FS);
      this.use(mono > 0.001 ? this.programs.skyMono : this.programs.sky);
      camUniforms();
      if (mono > 0.001) {
        this.set('uMono', mono);
        this.set('uHigh', high);
        this.set('uHazeT', this.lifeT);
      }
      this.set('uLens', cs.lens);
      this.set('uCamPos', cs.bgC);
      this.set('uSky', this.skyTex);
      const nebColA = mix3(mix3(accent.map((v) => v * v * 1.6), [0.9, 0.2, 0.75], 0.2), [0.95, 0.96, 1.0], mono);
      const nebColB = mix3(mix3([0.12, 0.28, 1.0], accent, 0.2), mix3([0.5, 0.53, 0.6], tintDeep.map((v) => v * 0.7), 0.8), mono);
      const mwCol = mix3(mix3([0.42, 0.52, 1.0], accent, 0.35), mix3([0.86, 0.88, 0.95], this.tint, 0.35), mono);
      this.set('uNebColA', nebColA);
      this.set('uNebColB', nebColB);
      this.set('uMWCol', mwCol);
      this.set('uSun', cs.sun);
      this.set('uSunCol', mix3([1.0, 0.95, 0.9], [1, 1, 1], mono));
      this.set('uSunVis', 1);
      this.set('uSkyGain', skyGain * L.nebula * nebK);
      this.set('uSmokeOn', smokeOn);
      const smokeTex = this.sim ? this.sim.smoke.map((layer) => layer[0].tex) : [this.cloudTex, this.cloudTex, this.cloudTex];
      this.set('uSmoke0', smokeTex[0]); this.set('uSmoke1', smokeTex[1]); this.set('uSmoke2', smokeTex[2]);
      this.set('uCloud0', this.cloudRT[0].tex); this.set('uCloud1', this.cloudRT[1].tex); this.set('uCloud2', this.cloudRT[2].tex);
      this.set('uGuard', this.cloudGuard);
      this.set('uSmokeScale', smokeScale);
      this.fullscreen();

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);

      // stars
      this.use(this.programs.stars);
      camUniforms();
      this.set('uLens', cs.lens);
      this.set('uCamPos', cs.bgC);
      this.set('uTime', this.time);
      this.set('uPx', this.pxScale);
      this.set('uTwinkle', this.reducedMotion ? 0 : L.twinkle * lerp(1, tune.twinkle, mono));
      const starGain = 0.85 * (0.15 + 0.85 * skyGain) * L.stars;
      this.set('uGain', starGain);
      this.set('uSpikeK', 1 + 0.9 * mono);
      gl.bindVertexArray(this.starVao);
      gl.drawArrays(gl.POINTS, 0, this.starCount);
      // monochrome's second set of stars, in a program of their own; the stand's star density draws
      // more or fewer of them
      if (mono > 0.001) {
        this.programs.monoStars ||= this.program(MONO_STAR_VS, MONO_STAR_FS);
        this.use(this.programs.monoStars);
        camUniforms();
        this.set('uLens', cs.lens);
        this.set('uCamPos', cs.bgC);
        this.set('uTime', this.time);
        this.set('uPx', this.pxScale);
        this.set('uTwinkle', this.reducedMotion ? 0 : L.twinkle * tune.twinkle);
        this.set('uGain', starGain * mono);
        this.set('uTint', this.tint);
        this.set('uCamStir', this.camStir);
        this.set('uCloud0', this.cloudRT[0].tex); this.set('uCloud1', this.cloudRT[1].tex); this.set('uCloud2', this.cloudRT[2].tex);
        this.set('uGuard', this.cloudGuard);
        this.set('uSmoky', 0);
        gl.bindVertexArray(this.monoStarVao);
        gl.drawArrays(gl.POINTS, 0, Math.round(this.monoStarCount * clamp(tune.starDensity / 1.5, 0, 1)));
        // the sparks in the smoke, brighter than the stars around them
        this.set('uSmoky', 1);
        this.set('uGain', starGain * mono * 3.2);
        gl.bindVertexArray(this.sparkVao);
        gl.drawArrays(gl.POINTS, 0, this.sparkCount);
      }

      // planet, limited to its bounding square
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const pc = this.planetCircle, ps = this.pxScale;
      const reach = pc.r * 1.85 + 12;
      const x0 = clamp(Math.floor((pc.x - reach) * ps), 0, W), x1 = clamp(Math.ceil((pc.x + reach) * ps), 0, W);
      const y0 = clamp(Math.floor(H - (pc.y + reach) * ps), 0, H), y1 = clamp(Math.ceil(H - (pc.y - reach) * ps), 0, H);
      const sel = this.server ? geoPoint(this.server.lat, this.server.lon) : [0, 0, 0];
      const selStrength = this.server ? (0.25 + 0.75 * conn) * this.highlight.sel.value * (0.3 + 0.7 * overlay) : 0;
      const org = this.origin ? geoPoint(this.origin.lat, this.origin.lon) : [0, 0, 0];
      // the crystal has no air: only a thin glow stays around it
      const atmoGain = c.atmo.value * L.atmo * (1 + this.conn.flash * 0.6) * (1 - 0.6 * mono);
      const okCol = mix3([0.45, 0.95, 0.72], [1, 1, 1], mono);
      if (x1 > x0 && y1 > y0 && mono < 0.999) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x0, y0, x1 - x0, y1 - y0);
        this.use(this.programs.planet);
        camUniforms();
        this.set('uToLocal', this.toLocal);
        this.set('uToWorld', this.toWorld);
        this.set('uSun', cs.sun);
        this.set('uSunCol', mix3([1.0, 0.96, 0.92], [1, 1, 1], mono));
        this.set('uLand', this.landTex);
        this.set('uSurf', this.surfTex);
        this.set('uHL', this.hlTex);
        const sdfOn = this.landSdf && this.hlSdf ? 1 : 0;
        this.set('uSdfOn', sdfOn);
        if (sdfOn) { this.set('uLandSdf', this.landSdf); this.set('uHlSdf', this.hlSdf); }
        const rtOn = !!this.rtTex && this.routes.k.value > 0.001 && (!sdfOn || !!this.rtSdf);
        this.set('uRt', rtOn ? this.rtTex : this.hlTex);
        if (sdfOn) this.set('uRtSdf', rtOn ? this.rtSdf : this.hlSdf);
        this.set('uCoastMode', COAST_MODES[L.coastStyle] ?? 0);
        this.set('uAccent', accent);
        this.set('uAtmoDay', atmoDay);
        this.set('uAtmoTwi', atmoTwi);
        this.set('uCityCol', city);
        this.set('uOkCol', okCol);
        this.set('uStyle', [style[0] * L.day, style[1] * L.lights, style[2] * L.coast, style[3]]);
        this.set('uLook', [L.glint, 1, this.conn.flash, L.bump]);
        this.set('uConn', conn);
        this.set('uTime', this.time);
        this.set('uPx', (2 * cs.tanY) / H);
        this.set('uTexW', this.surfW);
        this.set('uAtmoGain', atmoGain);
        this.set('uSel', [sel[0], sel[1], sel[2], selStrength]);
        this.set('uOrig', [org[0], org[1], org[2], this.origin ? (0.35 + 0.65 * conn) * overlay : 0]);
        this.set('uHLk', [this.highlight.sel.value * (0.35 + 0.65 * conn), this.highlight.hov.value]);
        this.set('uRtK', rtOn ? this.routes.k.value * (0.35 + 0.65 * conn) : 0);
        this.fullscreen();
        gl.disable(gl.SCISSOR_TEST);
      }
      // the crystal of the monochrome style, over the standard planet while the style changes
      if (x1 > x0 && y1 > y0 && mono > 0.001) {
        this.programs.crystal ||= this.program(FULLSCREEN_VS, CRYSTAL_FS);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x0, y0, x1 - x0, y1 - y0);
        this.use(this.programs.crystal);
        camUniforms();
        this.set('uToLocal', this.toLocal);
        this.set('uToWorld', this.toWorld);
        this.set('uSun', cs.sun);
        this.set('uLand', this.landTex);
        this.set('uCloudN', this.crystalTex);
        this.set('uAccent', accent);
        this.set('uAtmoDay', atmoDay);
        this.set('uAtmoTwi', atmoTwi);
        this.set('uOkCol', okCol);
        this.set('uTime', this.time);
        this.set('uPx', (2 * cs.tanY) / H);
        this.set('uAtmoGain', atmoGain);
        this.set('uMono', mono);
        this.set('uHigh', high);
        this.set('uSel', [sel[0], sel[1], sel[2], selStrength]);
        this.set('uOrig', [org[0], org[1], org[2], this.origin ? (0.35 + 0.65 * conn) * overlay : 0]);
        this.set('uPlanetPx', [pc.x * ps, H - pc.y * ps, pc.r * ps]);
        this.set('uCloudT', this.cloudT);
        this.set('uSwirl', this.swirl.value);
        this.set('uTune', [this.tuning.cloudDensity, this.tuning.cloudGlow, this.tuning.wallMist, 0]);
        const life = this.crystalLife(cs);
        this.set('uTint', this.tint);
        this.set('uFrost', this.frostTex);
        this.set('uLifeT', this.lifeT);
        this.set('uDust', this.dustFrames());
        this.set('uToMist', this.mistFrame());
        this.set('uWater', MAGIC_WATER ? 1 : 0);
        this.set('uSkyMap', this.skyTex);
        this.set('uSkyA', nebColA);
        this.set('uSkyB', nebColB);
        this.set('uSkyM', mwCol);
        this.set('uSkyK', skyGain * L.nebula * nebK);
        this.set('uStir', this.snow ? this.snow.stir : 0);
        this.set('uFly', life.fly);
        this.set('uFlyK', life.flyK);
        this.fullscreen();
        gl.disable(gl.SCISSOR_TEST);
      }

      // dust (after the planet, occluded by it). It is part of the background: in «С задержкой» it is
      // seen from the background camera through the lens, so the planet hides it by its disc on screen.
      gl.blendFunc(gl.ONE, gl.ONE);
      this.use(this.programs.dust);
      camUniforms();
      this.set('uLens', cs.lens);
      this.set('uCamPos', cs.bgC);
      this.set('uScreenOcc', this.bgBlend.value > 0.001 ? 1 : 0);
      this.set('uPlanetPx', [pc.x * ps, H - pc.y * ps, pc.r * ps]);
      this.set('uTime', this.time);
      this.set('uPx', this.pxScale);
      this.set('uGain', (this.reducedMotion ? 0.7 : 1) * L.stars);
      this.set('uAccent', accent);
      gl.bindVertexArray(this.dustVao);
      gl.drawArrays(gl.POINTS, 0, this.dustCount);

      // In monochrome the routes and stars below also use the alpha: a soft dark band darkens what
      // lies behind them, so they stand off white clouds; in the light variant the alpha, reset to 1
      // here, keeps how much of each pixel they cover, and the final pass inks that over the haze.
      const alphaUse = mono > 0.001 ? (high > 0.001 ? 2 : 1) : 0;
      if (alphaUse) {
        gl.colorMask(false, false, false, true);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.colorMask(true, true, true, true);
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      }
      if (alphaUse === 2 && x1 > x0 && y1 > y0) {
        this.programs.glassInk ||= this.program(FULLSCREEN_VS, GLASS_INK_FS);
        this.use(this.programs.glassInk);
        camUniforms();
        this.set('uPx', (2 * cs.tanY) / H);
        const life = this.crystalLife(cs);
        this.set('uToLocal', this.toLocal);
        this.set('uSun', cs.sun);
        this.set('uTint', this.tint);
        this.set('uFrost', this.frostTex);
        this.set('uPlanetPx', [pc.x * ps, H - pc.y * ps, pc.r * ps]);
        this.set('uFly', life.fly);
        this.set('uFlyK', life.flyK);
        gl.colorMask(false, false, false, true);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x0, y0, x1 - x0, y1 - y0);
        this.fullscreen();
        gl.disable(gl.SCISSOR_TEST);
        gl.colorMask(true, true, true, true);
      }

      if (mono > 0.001 && x1 > x0 && y1 > y0) {
        this.drawSnow(cs, mono, high, [pc.x * ps, H - pc.y * ps, pc.r * ps], W, H);
        this.drawBubbles(cs, mono, high, [pc.x * ps, H - pc.y * ps, pc.r * ps], W, H);
      }

      // arcs
      const arcs = this.arcs.slice(0, this.arcMax);
      if (arcs.length) {
        const ad = this.arcData;
        arcs.forEach((a, i) => {
          // in monochrome the routes take a little of the accent
          const col = mix3(a.color || (a.style === 1 ? mix3(accent, [1, 1, 1], 0.35) : mix3(accent, [1, 1, 1], 0.12)), this.tint, 0.3 * mono);
          const boost = a.style === 0 ? 1.6 : a.style === 1 ? 1.2 : 1.1;
          ad.set([a.a[0], a.a[1], a.a[2], a.b[0], a.b[1], a.b[2], a.lift, a.draw0, a.draw1, a.alpha * (a.style === 2 ? 1 : overlay), col[0] * boost, col[1] * boost, col[2] * boost, a.style], i * 14);
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, this.arcInstBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, ad.subarray(0, arcs.length * 14));
        this.use(this.programs.arc);
        camUniforms();
        this.set('uToWorld', this.toWorld);
        this.set('uPx', this.pxScale);
        this.set('uPxAng', (2 * cs.tanY) / this.cssH);
        this.set('uTime', this.time);
        this.set('uMono', mono);
        this.set('uAlphaUse', alphaUse);
        gl.bindVertexArray(this.arcVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.arcVerts, arcs.length);
      }

      // markers
      const md = this.markerData;
      let mc = 0;
      const seen = new Set();
      const pushPoint = (p, size, kind, alpha, color) => {
        if (mc >= this.markerMax || alpha <= 0.001) return;
        md.set([p[0], p[1], p[2], size, kind, alpha, 0, color[0], color[1], color[2]], mc * 10);
        mc++;
      };
      const pushMarker = (lat, lon, size, kind, alpha, color) => pushPoint(geoPoint(lat, lon), size, kind, alpha, color);
      for (const sv of this.servers) {
        if (seen.has(sv.code)) continue;
        seen.add(sv.code);
        const isSel = this.server && sv.code === this.server.code;
        const isHov = this.hoverCode === sv.code;
        if (isSel) pushMarker(sv.lat, sv.lon, 22, 1, overlay * (0.6 + 0.4 * conn), mix3(mix3(accent, [1, 1, 1], 0.3), this.tint, 0.6 * mono));
        else if (isHov) pushMarker(sv.lat, sv.lon, 20, 3, overlay, mix3(accent, [1, 1, 1], 0.45));
        else pushMarker(sv.lat, sv.lon, 10, 0, overlay * 0.55, mix3(accent, [1, 1, 1], 0.5));
      }
      if (this.origin) pushMarker(this.origin.lat, this.origin.lon, 12, 2, overlay * 0.9, mix3([0.55, 1.0, 0.8], [1, 1, 1], mono));
      // a route that goes over the limb ends there with a mark: its exit is beyond it
      for (const a of arcs) {
        const edge = a.style === 0 ? this.arcEdge(a, cs) : null;
        if (edge) pushPoint(edge.p, 16, 4, edge.alpha * a.alpha * overlay, mix3(accent, [1, 1, 1], 0.3));
      }
      if (mc) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.markerGeo.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, md.subarray(0, mc * 10));
        this.use(this.programs.marker);
        camUniforms();
        this.set('uToWorld', this.toWorld);
        this.set('uPx', this.pxScale);
        this.set('uTime', this.time);
        this.set('uMono', mono);
        this.set('uAlphaUse', alphaUse);
        gl.bindVertexArray(this.markerGeo.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mc);
      }
      if (alphaUse) gl.blendFunc(gl.ONE, gl.ONE);

      // the monochrome scene's soft lights, in front of everything; they add light only
      if (mono > 0.001) {
        if (!this.lightVao) {
          const rand = mulberry(2741), seeds = new Float32Array(15 * 4);
          for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
          this.lightVao = gl.createVertexArray();
          gl.bindVertexArray(this.lightVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
          gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
        }
        this.programs.light ||= this.program(LIGHT_VS, LIGHT_FS);
        this.use(this.programs.light);
        const vt = this.viewTurn;
        this.set('uRes', [W, H]);
        this.set('uView', [vt[0] * 0.9, vt[1] * 0.9, this.reducedMotion ? 0 : vt[2]]);
        this.set('uPlanetPx', [pc.x * ps, H - pc.y * ps, pc.r * ps]);
        this.set('uTint', this.tint);
        this.set('uLifeT', this.lifeT);
        this.set('uColumn', this.homeInset ? ((this.stage.left + this.homeInset.value) / this.cssW) * 2 - 1 : -2);
        // (in the light variant light on light hardly shows: there they are stronger)
        this.set('uKind', [36 * ps, 160 * ps, 0.34 * (1 + 2.2 * high) * mono * skyGain]);
        gl.colorMask(true, true, true, false);
        gl.bindVertexArray(this.lightVao);
        gl.drawArrays(gl.POINTS, 0, 15);
        gl.colorMask(true, true, true, true);
      }

      // bloom
      gl.disable(gl.BLEND);
      let src = this.hdr;
      this.use(this.programs.down);
      this.bloom.forEach((dst, i) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.viewport(0, 0, dst.w, dst.h);
        this.set('uSrc', src.tex);
        this.set('uSrcTexel', [1 / src.w, 1 / src.h]);
        this.set('uDstRes', [dst.w, dst.h]);
        // monochrome glows from dimmer light: its picture is softer
        this.set('uThreshold', lerp(0.7, 0.46, mono));
        this.set('uFirst', i === 0 ? 1 : 0);
        this.fullscreen();
        src = dst;
      });
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.use(this.programs.up);
      for (let i = this.bloom.length - 1; i > 0; i--) {
        const from = this.bloom[i], to = this.bloom[i - 1];
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
        gl.viewport(0, 0, to.w, to.h);
        this.set('uSrc', from.tex);
        this.set('uSrcTexel', [1 / from.w, 1 / from.h]);
        this.set('uDstRes', [to.w, to.h]);
        this.set('uRadius', 1.0);
        this.fullscreen();
      }
      gl.disable(gl.BLEND);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      if (mono > 0.001) this.programs.finalMono ||= this.program(FULLSCREEN_VS, FINAL_MONO_FS);
      this.use(mono > 0.001 ? this.programs.finalMono : this.programs.final);
      this.set('uHdr', this.hdr.tex);
      this.set('uBloom', this.bloom[0].tex);
      this.set('uRes', [W, H]);
      this.set('uBloomK', 0.35 + 0.27 * mono);
      this.set('uMono', mono);
      this.set('uHighKey', high);
      if (mono > 0.001) {
        this.set('uGlow', this.bloom[2].tex);
        // The sun's glint on the glass, where the lens flare starts: the point of the ball whose
        // normal lies halfway between the light and the eye. It fades towards the limb and off screen.
        const eye = norm(cs.C);
        const glint = norm(add(cs.sun, eye));
        const rel = sub(glint, cs.C);
        const depth = dot(rel, cs.F);
        const gx = dot(rel, cs.R) / (depth * cs.tanX), gy = dot(rel, cs.U) / (depth * cs.tanY);
        const seen = smoothstep(0.2, 0.55, dot(glint, eye)) * (1 - smoothstep(0.9, 1.15, Math.max(Math.abs(gx), Math.abs(gy))));
        this.set('uFlare', [0.5 + 0.5 * gx, 0.5 + 0.5 * gy, seen * c.sky.value, W / H]);
        this.set('uTint', this.tint);
      }
      this.set('uExposure', c.exposure.value);
      this.set('uTime', this.time);
      this.fullscreen();
    }
  }

  function mulberry(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

export { SpaceEngine, geoPoint, SHOTS }
