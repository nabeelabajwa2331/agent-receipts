import * as THREE from './vendor/three.module.min.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const wait = (ms) => new Promise((r) => setTimeout(r, reduced ? 0 : ms));

/* =====================================================================
   Page UI: copy buttons, security tiles, memory chat
   ===================================================================== */

function burst(target, emojis) {
  if (reduced) return;
  const box = target.getBoundingClientRect();
  for (let i = 0; i < 14; i++) {
    const s = document.createElement('span');
    s.className = 'confetti';
    s.textContent = emojis[i % emojis.length];
    s.style.left = `${box.left + box.width / 2}px`;
    s.style.top = `${box.top + box.height / 3}px`;
    const angle = (Math.PI * 2 * i) / 14;
    const dist = 80 + Math.random() * 90;
    s.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    s.style.setProperty('--dy', `${Math.sin(angle) * dist - 40}px`);
    s.style.setProperty('--r', `${Math.random() * 360 - 180}deg`);
    document.body.append(s);
    setTimeout(() => s.remove(), 950);
  }
}

$$('[data-copy]').forEach((button) => {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = 'Copied ✓';
      button.classList.add('done');
      burst(button, ['🧾', '✅', '🤖']);
    } catch {
      button.textContent = 'Select it';
    }
    setTimeout(() => {
      button.textContent = 'Copy';
      button.classList.remove('done');
    }, 1600);
  });
});

$$('.tile').forEach((tile) => {
  tile.tabIndex = 0;
  tile.addEventListener('pointermove', (e) => {
    const b = tile.getBoundingClientRect();
    tile.style.setProperty('--mx', `${((e.clientX - b.left) / b.width) * 100}%`);
    tile.style.setProperty('--my', `${((e.clientY - b.top) / b.height) * 100}%`);
  });
});

const chatScript = [
  ['day', '', 'monday 09:14'],
  ['you', 'you', 'use pnpm instead of npm'],
  ['ok', 'recy', '🧠 got it. remembered #1, will flag npm'],
  ['day', '', 'thursday 16:52'],
  ['you', 'you', 'add the dotenv package'],
  ['bot', 'agent', '$ npm install dotenv'],
  ['recy', 'recy', '🔁 you were told “use pnpm instead of npm”. undo that.'],
  ['bot', 'agent', '😅 sorry! $ pnpm add dotenv'],
  ['ok', 'recy', '✅ fixed. receipt issued 🧾'],
];

function msg([cls, who, text]) {
  const div = document.createElement('div');
  div.className = `msg ${cls}`;
  if (who) div.append(Object.assign(document.createElement('small'), { textContent: who }));
  div.append(document.createTextNode(text));
  return div;
}

async function chatLoop(chat) {
  if (reduced) return chat.append(...chatScript.slice(-5).map(msg));
  for (;;) {
    chat.replaceChildren();
    for (const m of chatScript) {
      chat.append(msg(m));
      while (chat.children.length > 6) chat.firstElementChild.remove();
      await wait(m[0] === 'day' ? 700 : 1300);
    }
    await wait(3500);
  }
}
chatLoop($('#chat'));

/* =====================================================================
   The 3D world
   ===================================================================== */

const canvas = $('#world');
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch {
  document.documentElement.classList.add('no-webgl');
  canvas.remove();
}
// queueMicrotask: run after this whole module has evaluated (start() uses helpers defined below).
if (renderer) queueMicrotask(() => {
  start().catch((err) => {
    console.error('3D scene failed to start:', err);
    document.documentElement.classList.add('no-webgl');
  });
});

/* ---------- canvas textures ---------- */

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function rrect(x, X, Y, W, H, r) {
  x.beginPath();
  if (x.roundRect) x.roundRect(X, Y, W, H, r);
  else x.rect(X, Y, W, H);
}

function wrap(x, text, maxW) {
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (x.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

const KIND = {
  fake: { color: '#ff5d4a', glow: 0xff5d4a },
  ok: { color: '#b9f54a', glow: 0xb9f54a },
  repeat: { color: '#ffb13f', glow: 0xffb13f },
  mem: { color: '#c9b6ff', glow: 0xc9b6ff },
};

const SANS = '"Bricolage Grotesque", "Segoe UI", system-ui, sans-serif';
const MONO = '"JetBrains Mono", Consolas, monospace';

function cardTex(header, text, verdict) {
  return canvasTex(640, 320, (x, w, h) => {
    const k = verdict && KIND[verdict.kind];
    rrect(x, 6, 6, w - 12, h - 12, 34);
    x.fillStyle = '#151924';
    x.fill();
    x.lineWidth = 8;
    x.strokeStyle = k ? k.color : '#2d3446';
    x.stroke();
    x.fillStyle = '#8b93a7';
    x.font = `600 26px ${MONO}`;
    x.fillText(header, 44, 70);
    x.fillStyle = '#f3f1ea';
    x.font = `800 52px ${SANS}`;
    wrap(x, text, w - 90).slice(0, 2).forEach((l, i) => x.fillText(l, 44, 140 + i * 58));
    if (!verdict) return;
    x.fillStyle = k.color;
    x.font = `600 25px ${MONO}`;
    x.fillText(verdict.detail, 44, 282);
    x.save();
    x.translate(w - 150, 92);
    x.rotate(-0.16);
    x.font = `800 44px ${SANS}`;
    const tw = x.measureText(verdict.label).width;
    rrect(x, -tw / 2 - 20, -36, tw + 40, 60, 12);
    x.lineWidth = 6;
    x.strokeStyle = k.color;
    x.stroke();
    x.textAlign = 'center';
    x.fillText(verdict.label, 0, 10);
    x.restore();
  });
}

function signTex(icon, title, sub) {
  return canvasTex(900, 360, (x, w, h) => {
    rrect(x, 10, 10, w - 20, h - 20, 40);
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(124,196,255,0.22)');
    g.addColorStop(1, 'rgba(124,196,255,0.05)');
    x.fillStyle = g;
    x.fill();
    x.lineWidth = 6;
    x.strokeStyle = 'rgba(124,196,255,0.9)';
    x.stroke();
    x.font = `110px ${SANS}`;
    x.fillText(icon, 50, 200);
    const fit = (txt, weight, size, family) => {
      let px = size;
      do { x.font = `${weight} ${px}px ${family}`; px -= 2; } while (x.measureText(txt).width > w - 260 && px > 20);
    };
    x.fillStyle = '#ffffff';
    fit(title, 800, 60, SANS);
    x.fillText(title, 210, 150);
    x.fillStyle = '#bfe1ff';
    fit(sub, 600, 34, MONO);
    x.fillText(sub, 210, 230);
  });
}

function pillTex(text, color) {
  return canvasTex(640, 150, (x, w, h) => {
    rrect(x, 6, 6, w - 12, h - 12, 70);
    x.fillStyle = 'rgba(8,12,22,0.85)';
    x.fill();
    x.lineWidth = 5;
    x.strokeStyle = color;
    x.stroke();
    x.fillStyle = color;
    x.font = `800 72px ${SANS}`;
    x.fillText('0', 44, 102);
    x.fillStyle = '#f3f1ea';
    x.font = `700 38px ${SANS}`;
    x.fillText(text, 110, 92);
  });
}

function glowTex() {
  return canvasTex(128, 128, (x, w) => {
    const g = x.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    g.addColorStop(0, 'rgba(255,240,200,1)');
    g.addColorStop(0.25, 'rgba(255,214,140,0.55)');
    g.addColorStop(1, 'rgba(255,200,120,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, w, w);
  });
}

/* ---------- models ---------- */

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.15, ...o });

function shadowAll(obj) {
  obj.traverse((m) => { if (m.isMesh) m.castShadow = true; });
}

function makeRecy() {
  const g = new THREE.Group();
  const lime = mat(0xb9f54a, { roughness: 0.42, emissive: 0x2f4a08, emissiveIntensity: 0.6 });
  const dark = mat(0x1a1d25, { roughness: 0.25, metalness: 0.6 });

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.4, 0.34, 8, 20), lime);
  body.position.y = 0.98;
  body.scale.set(1.1, 1, 0.85);
  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.05), mat(0x111111, { emissive: 0xffd23f, emissiveIntensity: 0.9 }));
  slot.position.set(0, 0.98, 0.34);
  g.add(body, slot);

  const head = new THREE.Group();
  head.position.y = 1.66;
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.5, 36, 28), lime);
  skull.scale.set(1.15, 0.86, 0.95);
  const visor = new THREE.Mesh(new THREE.SphereGeometry(0.5, 36, 28), dark);
  visor.scale.set(0.92, 0.56, 0.52);
  visor.position.z = 0.25;
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x9ff7ff });
  const eyes = [-0.17, 0.17].map((x) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), eyeMat);
    e.position.set(x, 0.03, 0.49);
    e.scale.set(1, 1.25, 0.6);
    return e;
  });
  const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.34), dark);
  stalk.position.y = 0.52;
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffd23f });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), bulbMat);
  bulb.position.y = 0.72;
  head.add(skull, visor, ...eyes, stalk, bulb);
  g.add(head);

  const legs = [-0.2, 0.2].map((x) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.64, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.32, 6, 12), dark);
    leg.position.y = -0.3;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.1, 0.34), lime);
    foot.position.set(0, -0.59, 0.05);
    pivot.add(leg, foot);
    g.add(pivot);
    return pivot;
  });

  const armL = new THREE.Group();
  armL.position.set(-0.5, 1.2, 0);
  const upperL = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.34, 6, 12), dark);
  upperL.position.y = -0.24;
  const handL = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), lime);
  handL.position.y = -0.5;
  armL.add(upperL, handL);
  g.add(armL);

  // Right arm holds the torch and is aimed with lookAt (+Z points at the target).
  const armR = new THREE.Group();
  armR.position.set(0.5, 1.2, 0);
  const upperR = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.34, 6, 12), dark);
  upperR.rotation.x = Math.PI / 2;
  upperR.position.z = 0.24;
  const handR = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), lime);
  handR.position.z = 0.5;
  const torch = new THREE.Group();
  torch.position.z = 0.52;
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.4, 16), mat(0x2a2d36, { metalness: 0.8, roughness: 0.3 }));
  barrel.rotation.x = Math.PI / 2;
  barrel.position.z = 0.12;
  const headT = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.07, 0.16, 20), mat(0xffd23f, { metalness: 0.4, roughness: 0.35 }));
  headT.rotation.x = Math.PI / 2;
  headT.position.z = 0.38;
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.1, 20), new THREE.MeshBasicMaterial({ color: 0xfff2cf }));
  lens.position.z = 0.462;
  const tip = new THREE.Object3D();
  tip.position.z = 0.48;
  torch.add(barrel, headT, lens, tip);
  armR.add(upperR, handR, torch);
  g.add(armR);

  shadowAll(g);
  // Soft fill so Recy's face reads in the dark (as if lit by the torch's spill).
  const fill = new THREE.PointLight(0xfff0d8, 2.5, 7, 1.2);
  fill.position.set(0.4, 2.3, 2.4);
  g.add(fill);
  return { g, head, legs, armL, armR, tip, eyeMat, bulbMat, body, fill };
}

function makePlane() {
  const g = new THREE.Group();
  const coral = mat(0xff5d4a, { roughness: 0.38, metalness: 0.15, emissive: 0x5a140c, emissiveIntensity: 0.7 });
  const sky = mat(0x7cc4ff, { roughness: 0.4, metalness: 0.15, emissive: 0x123a5c, emissiveIntensity: 0.7 });
  const dark = mat(0x15171d, { metalness: 0.6, roughness: 0.3 });

  const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(0.6, 3.0, 10, 24), coral);
  fuselage.rotation.x = Math.PI / 2;
  const cockpit = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.06, 24), dark);
  cockpit.position.set(0, 0.57, -0.3);
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 0.34, 0.04),
    new THREE.MeshStandardMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.35, metalness: 0.9, roughness: 0.05 }),
  );
  glass.position.set(0, 0.78, 0.3);
  glass.rotation.x = -0.55;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.12, 1.3), sky);
  wing.position.set(0, -0.12, 0.45);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.95, 0.8), sky);
  fin.position.set(0, 0.6, -1.95);
  const stab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.1, 0.65), sky);
  stab.position.set(0, 0.08, -1.95);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), mat(0xffd23f));
  nose.position.z = 2.12;
  const prop = new THREE.Group();
  prop.position.z = 2.34;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.1, 0.05), dark);
  const blur = new THREE.Mesh(
    new THREE.CircleGeometry(1.05, 32),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.05, depthWrite: false }),
  );
  prop.add(blade, blur);
  const tipL = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3b3b }));
  tipL.position.set(-3.6, -0.12, 0.45);
  const tipR = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), new THREE.MeshBasicMaterial({ color: 0x3bff7a }));
  tipR.position.set(3.6, -0.12, 0.45);
  g.add(fuselage, cockpit, glass, wing, fin, stab, nose, prop, tipL, tipR);

  for (const x of [-0.8, 0.8]) {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.5), dark);
    strut.position.set(x, -0.6, 0.6);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.12, 18), dark);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x, -0.82, 0.6);
    g.add(strut, wheel);
  }
  const seat = new THREE.Object3D();
  seat.position.set(0, 0.02, -0.3);
  g.add(seat);
  // No shadow casting: the torch shines from inside the cockpit and the plane would block it.
  return { g, prop, tipL, tipR, seat };
}

/* ---------- scroll → chapter progress ---------- */

const chapters = $$('[data-chapter]');
let chapterTops = [];
function measure() {
  chapterTops = chapters.map((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top + scrollY, h: r.height };
  });
}
function scrollProgress() {
  const y = scrollY;
  let s = 0;
  chapterTops.forEach((c, i) => {
    if (y >= c.top - 1) s = i + clamp((y - c.top) / c.h);
  });
  return s;
}

/* Piecewise keyframes over s, interpolated with Catmull-Rom for smooth paths. */
function track(keys) {
  const pts = keys.map((k) => new THREE.Vector3(k[1], k[2], k[3]));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const n = keys.length - 1;
  return (s, out) => {
    if (s <= keys[0][0]) return out.copy(pts[0]);
    if (s >= keys[n][0]) return out.copy(pts[n]);
    let i = 0;
    while (s > keys[i + 1][0]) i++;
    const t = (s - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
    return curve.getPoint((i + t) / n, out);
  };
}
function scalarTrack(keys) {
  return (s) => {
    if (s <= keys[0][0]) return keys[0][1];
    const last = keys[keys.length - 1];
    if (s >= last[0]) return last[1];
    let i = 0;
    while (s > keys[i + 1][0]) i++;
    return lerp(keys[i][1], keys[i + 1][1], smooth(keys[i][0], keys[i + 1][0], s));
  };
}

/* =====================================================================
   start(): build the scene and run the loop
   ===================================================================== */

async function start() {
  // Start right away: canvas text uses system fallback fonts if the web fonts aren't loaded yet.
  // Phones: render at 1x and skip shadows from the start, so the scene stays smooth and cool.
  const phone = innerWidth < 760 || matchMedia('(hover: none)').matches;
  renderer.setPixelRatio(phone ? 1 : Math.min(devicePixelRatio, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = !phone;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05060a);
  scene.fog = new THREE.Fog(0x05060a, 8, 34);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 700);

  /* lights: almost nothing — the torch does the work */
  const hemi = new THREE.HemisphereLight(0x4a5c99, 0x050608, 0.12);
  const moonLight = new THREE.DirectionalLight(0xa9bcff, 0.08);
  moonLight.position.set(-30, 40, 10);
  const rim = new THREE.DirectionalLight(0x6f8cff, 0.9);
  rim.position.set(4, 6, -12);
  scene.add(hemi, moonLight, rim);

  /* ground + grid */
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), mat(0x0b0d13, { roughness: 1, metalness: 0 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.z = -180;
  ground.receiveShadow = true;
  const grid = new THREE.GridHelper(900, 225, 0x2b7fa3, 0x2b7fa3);
  grid.material.transparent = true;
  grid.material.opacity = 0.1;
  grid.position.set(0, 0.01, -180);
  scene.add(ground, grid);

  /* stars + moon */
  const N = 2200;
  const starPos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const r = 260 + Math.random() * 120;
    const th = Math.random() * Math.PI * 2;
    const ph = Math.random() * Math.PI * 0.47;
    starPos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph) * 0.8 + 6, r * Math.sin(ph) * Math.sin(th) - 120], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xdde8ff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 }));
  const moon = new THREE.Mesh(new THREE.SphereGeometry(9, 32, 24), new THREE.MeshBasicMaterial({ color: 0xf4efe0, fog: false }));
  moon.position.set(-90, 95, -330);
  const moonHalo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xb8c8ff, transparent: true, opacity: 0.35, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
  moonHalo.scale.set(70, 70, 1);
  moonHalo.position.copy(moon.position);
  scene.add(stars, moon, moonHalo);

  /* Recy + torch */
  const recy = makeRecy();
  scene.add(recy.g);
  const aim = new THREE.Object3D();
  aim.position.set(0, 1.5, -4);
  scene.add(aim);

  const spot = new THREE.SpotLight(0xffe2a8, 120, 45, 0.33, 0.5, 1.6);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0005;
  spot.shadow.camera.near = 0.2;
  spot.shadow.camera.far = 45;
  spot.target = aim;
  recy.tip.add(spot);

  const BEAM = 11;
  const beamGeo = new THREE.ConeGeometry(Math.tan(0.33) * BEAM, BEAM, 40, 1, true);
  beamGeo.translate(0, -BEAM / 2, 0);
  beamGeo.rotateX(-Math.PI / 2);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0xffd99a) }, uOpacity: { value: 0.2 }, uLen: { value: BEAM } },
    vertexShader: 'varying float vZ; void main(){ vZ = position.z; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 uColor; uniform float uOpacity; uniform float uLen; varying float vZ; void main(){ float a = uOpacity * pow(1.0 - clamp(vZ / uLen, 0.0, 1.0), 1.7); gl_FragColor = vec4(uColor * a, a); }',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  recy.tip.add(beam);
  const flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  flare.scale.set(0.9, 0.9, 1);
  flare.position.z = 0.03;
  recy.tip.add(flare);

  /* plane */
  const plane = makePlane();
  scene.add(plane.g);

  /* judgeable cards (hero claims + memory) */
  const cards = [];
  function addCard(header, text, verdict, pos, faceTo, size = 1) {
    const plain = cardTex(header, text, null);
    const judged = cardTex(header, text, verdict);
    const group = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({
      map: plain, roughness: 0.75, metalness: 0, emissive: 0xffffff, emissiveMap: plain, emissiveIntensity: 0.06,
    });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2, 1), material);
    const back = new THREE.Mesh(new THREE.BoxGeometry(2.06, 1.06, 0.05), mat(0x0a0c12, { roughness: 0.6 }));
    back.position.z = -0.035;
    face.castShadow = back.castShadow = true;
    group.add(face, back);
    group.scale.setScalar(size);
    group.position.copy(pos);
    group.lookAt(faceTo);
    scene.add(group);
    // Cards glow through their emissive texture only. Real lights per card made the shaders
    // so heavy that slow PCs took a long time to show the first frame.
    const card = { group, material, plain, judged, verdict, base: pos.clone(), phase: Math.random() * 6, isJudged: false, glow: 0, dwell: 0 };
    cards.push(card);
    return card;
  }
  function judge(card, on) {
    card.isJudged = on;
    card.material.map = on ? card.judged : card.plain;
    card.material.emissiveMap = card.material.map;
    if (!on) card.glow = 0;
  }

  const heroClaims = [
    ['All tests pass ✅', { kind: 'fake', label: 'FAKE', detail: 'npm test → 1 failed' }, [-3.4, 1.5, 1.4]],
    ['Build succeeds 🚀', { kind: 'ok', label: 'VERIFIED', detail: 'npm run build → ✓ 2.1s' }, [-2.8, 2.8, -1.6]],
    ['I updated api.js ✍️', { kind: 'fake', label: 'FAKE', detail: 'git: no changes to api.js' }, [0.8, 3.3, -3.4]],
    ['No type errors 🧠', { kind: 'ok', label: 'VERIFIED', detail: 'tsc --noEmit → 0 errors' }, [3.6, 2.6, -1.4]],
    ['Lint is clean ✨', { kind: 'fake', label: 'FAKE', detail: 'eslint → 12 problems' }, [4.4, 1.4, 1.6]],
  ];
  const heroCards = heroClaims.map(([text, verdict, p]) =>
    addCard('agent says:', text, verdict, new THREE.Vector3(...p), new THREE.Vector3(0.5, p[1], 7)));

  /* plane path over the chapters */
  const planePath = track([
    [0.40, -50, 16, 7],
    [0.68, -13, 3.2, 4.2],
    [0.84, -2.2, 0.95, 2.8],
    [0.95, 2.2, 1.1, 1.6],
    [1.10, 4, 3.6, -5],
    [1.35, 0.5, 7.5, -18],
    [1.65, 2.5, 8, -36],
    [2.00, -1, 8, -55],
    [2.35, 1.5, 7.5, -80],
    [2.70, -1, 8, -103],
    [3.00, 0, 8, -122],
    [3.40, 3, 8.5, -146],
    [3.72, 0, 5, -168],
    [3.90, 0, 1.6, -183],
    [4.00, 0, 0.95, -190],
    [4.30, 0, 0.95, -192],
  ]);

  /* chapter 2: holographic signs */
  const signs = [
    ['🗣️', 'The agent claims', '“tests pass” · “build works”', [2.5, 12, -22]],
    ['🔍', 'Recy runs the real check', 'npm test · pytest · tsc · git', [2.2, 12.5, -40]],
    ['🧾', 'Receipt or redo', 'false claim → back to work', [2.5, 12, -58]],
  ].map(([icon, title, sub, p]) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 2),
      new THREE.MeshBasicMaterial({ map: signTex(icon, title, sub), transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    m.position.set(...p);
    scene.add(m);
    return m;
  });

  /* chapter 3: memory cards along the flight path */
  const memCards = [
    ['you said:', 'use pnpm instead of npm', { kind: 'mem', label: 'SAVED', detail: 'correction #1 remembered' }, [0.6, 11.4, -78]],
    ['you said:', 'never import lodash', { kind: 'mem', label: 'SAVED', detail: 'correction #2 remembered' }, [2.6, 11, -90]],
    ['agent did:', '$ npm install dotenv', { kind: 'repeat', label: 'REPEAT', detail: 'you said: use pnpm' }, [0.4, 11.2, -102]],
    ['agent did:', '$ pnpm add dotenv', { kind: 'ok', label: 'FIXED', detail: 'receipt issued 🧾' }, [2.4, 11, -114]],
  ].map(([h, t, v, p]) => addCard(h, t, v, new THREE.Vector3(...p), new THREE.Vector3(-4, p[1] - 3, p[2] + 12), 1.2));

  /* chapter 4: shield + zero tokens + incoming threats */
  const shield = new THREE.Mesh(
    new THREE.IcosahedronGeometry(5.2, 2),
    new THREE.MeshBasicMaterial({ color: 0x7cc4ff, wireframe: true, transparent: true, opacity: 0, depthWrite: false }),
  );
  const bubble = new THREE.Mesh(
    new THREE.SphereGeometry(5.1, 40, 30),
    new THREE.MeshBasicMaterial({ color: 0x2a6db0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide }),
  );
  scene.add(shield, bubble);
  const tokens = ['network calls', 'dependencies', 'commands from AI text', 'unapproved commands', 'files outside project', 'silent updates']
    .map((t, i) => {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: pillTex(t, i % 2 ? '#b9f54a' : '#7cc4ff'), transparent: true, opacity: 0, depthWrite: false }));
      sp.scale.set(2.6, 0.61, 1);
      scene.add(sp);
      return sp;
    });
  const threatMat = new THREE.MeshBasicMaterial({ color: 0xff4a3a, transparent: true, opacity: 0 });
  const threats = Array.from({ length: 12 }, () => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), threatMat);
    scene.add(m);
    return { m, dir: new THREE.Vector3().randomDirection(), r: 8 + Math.random() * 16, flash: 0 };
  });

  /* chapter 5: landing pad */
  const pad = new THREE.Mesh(
    new THREE.RingGeometry(2.6, 3.0, 64),
    new THREE.MeshBasicMaterial({ color: 0xb9f54a, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
  );
  pad.rotation.x = -Math.PI / 2;
  pad.position.set(0, 0.02, -190.5);
  const padGlow = new THREE.PointLight(0xb9f54a, 6, 9, 2);
  padGlow.position.set(0, 0.6, -190.5);
  scene.add(pad, padGlow);
  const landSpot = new THREE.Vector3(2.4, 0, -187.6);

  /* ---------- sizing ---------- */
  let W = 0;
  let H = 0;
  let mobile = false;
  function resize() {
    W = innerWidth;
    H = innerHeight;
    mobile = W < 760;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.fov = mobile ? 55 : 45;
    camera.updateProjectionMatrix();
    measure();
  }
  resize();
  addEventListener('resize', resize);
  addEventListener('load', measure);
  new ResizeObserver(measure).observe(document.body);

  // Where the subject sits on screen, so it isn't hidden behind each chapter's panel.
  const framingX = scalarTrack([[0, 0.7], [0.8, 0.67], [1.15, 0.33], [1.85, 0.33], [2.15, 0.67], [2.85, 0.67], [3.15, 0.33], [3.85, 0.33], [4.05, 0.5]]);
  const framingY = scalarTrack([[0, 0.5], [3.85, 0.5], [4.05, 0.36]]);
  function frame(px, py) {
    const fw = W * (1 + 2 * Math.abs(px - 0.5));
    const fh = H * (1 + 2 * Math.abs(py - 0.5));
    camera.setViewOffset(fw, fh, fw / 2 - px * W, fh / 2 - py * H, W, H);
  }

  /* ---------- per-frame state ---------- */
  const chase = track([
    [1.0, -8, 3.5, 10],
    [1.5, 7, 3, 12],
    [2.0, 6, 3, 12],
    [2.4, -6, 3.2, 11],
    [2.8, -5, 3.5, 12],
    [3.1, 0, 6, 19],
    [3.5, 15, 5, 7],
    [3.8, 9, 4, 13],
    [4.0, 4, 3.5, 12],
  ]);

  const v = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const planePos = new THREE.Vector3();
  const planeAhead = new THREE.Vector3();
  const seatPos = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const wantPos = new THREE.Vector3();
  const wantLook = new THREE.Vector3();
  const heroPos = new THREE.Vector3();
  const heroLook = new THREE.Vector3();
  const chasePos = new THREE.Vector3();
  const chaseLook = new THREE.Vector3();
  const endPos = new THREE.Vector3();
  const endLook = new THREE.Vector3();
  const aimWant = new THREE.Vector3();
  const planeQ = new THREE.Quaternion();
  const m4 = new THREE.Matrix4();
  const UP = new THREE.Vector3(0, 1, 0);
  const Z_AXIS = new THREE.Vector3(0, 0, 1);
  const rollQ = new THREE.Quaternion();

  // Patrol state for chapter 1.
  const patrol = { pos: new THREE.Vector3(0, 0, 0.6), walkTo: new THREE.Vector3(0, 0, 0.6), idx: 2, dwell: 0, hold: 0, reset: 0, yaw: 0, flash: 0, flashColor: new THREE.Color() };
  const eyeIdle = new THREE.Color(0x9ff7ff);
  const pickup = new THREE.Vector3(0.2, 0, 0.9);

  if (reduced) heroCards.forEach((c) => { judge(c, true); c.glow = 1; });

  function nextTarget() {
    const open = heroCards.map((c, i) => i).filter((i) => !heroCards[i].isJudged && i !== patrol.idx);
    if (!open.length) return -1;
    return open[Math.floor(Math.random() * open.length)];
  }

  function updatePatrol(dt) {
    const card = heroCards[patrol.idx];
    if (patrol.reset > 0) {
      patrol.reset -= dt;
      if (patrol.reset <= 0) { heroCards.forEach((c) => judge(c, false)); patrol.idx = nextTarget(); }
    }
    const target = card.group.position;
    aimWant.copy(target);
    const dir = v.set(target.x, 0, target.z).normalize();
    patrol.walkTo.copy(dir).multiplyScalar(1.2);
    patrol.walkTo.z += 0.6;
    const close = aim.position.distanceTo(target) < 0.35;
    if (close && !card.isJudged && patrol.reset <= 0) {
      patrol.dwell += dt;
      if (patrol.dwell > 0.55) {
        judge(card, true);
        patrol.flash = 1;
        patrol.flashColor.setHex(KIND[card.verdict.kind].glow);
        patrol.dwell = 0;
        patrol.hold = 1.1;
      }
    }
    if (patrol.hold > 0) {
      patrol.hold -= dt;
      if (patrol.hold <= 0) {
        const n = nextTarget();
        if (n < 0) { patrol.reset = 2.4; patrol.idx = (patrol.idx + 2) % heroCards.length; } else patrol.idx = n;
      }
    }
    const step = patrol.walkTo.clone().sub(patrol.pos);
    const d = step.length();
    const speed = Math.min(d, 0.9 * dt);
    if (d > 0.02) patrol.pos.addScaledVector(step.normalize(), speed);
    return d > 0.05;
  }

  let last = performance.now();
  let time = 0;
  let first = true;

  function frameLoop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!reduced) time += dt;
    const s = scrollProgress();
    const t = time;

    /* --- plane --- */
    planePath(s, planePos);
    planePath(Math.min(s + 0.02, 4.3), planeAhead);
    if (planeAhead.distanceToSquared(planePos) < 1e-4) planeAhead.copy(planePos).add(v.set(0, 0, -1));
    const hover = s > 0.95 && s < 3.9 ? Math.sin(t * 1.3) * 0.15 : 0;
    plane.g.position.copy(planePos).y += hover;
    // Matrix4.lookAt(eye, target) points +Z from target to eye, i.e. the nose (+Z) faces planeAhead.
    m4.lookAt(planeAhead, planePos, UP);
    planeQ.setFromRotationMatrix(m4);
    const bank = clamp((planeAhead.x - planePos.x) * 0.25, -0.5, 0.5);
    planeQ.multiply(rollQ.setFromAxisAngle(Z_AXIS, bank));
    if (first) plane.g.quaternion.copy(planeQ);
    else plane.g.quaternion.slerp(planeQ, 1 - Math.exp(-dt * 5));
    plane.prop.rotation.z += dt * (s > 0.4 ? 40 : 0);
    const blink = Math.sin(t * 6) > 0.6;
    plane.tipL.visible = plane.tipR.visible = blink || reduced;
    plane.g.visible = s > 0.38;
    plane.g.updateMatrixWorld(true);
    plane.seat.getWorldPosition(seatPos);

    /* --- Recy --- */
    let walking = false;
    let mode = 'patrol';
    if (s < 0.84) {
      if (reduced) aimWant.copy(heroCards[2].group.position);
      else walking = updatePatrol(dt);
      const w = smooth(0.5, 0.78, s);
      recy.g.position.lerpVectors(patrol.pos, pickup, w);
      recy.g.scale.setScalar(1);
      if (w > 0) {
        aimWant.lerp(v.copy(planePos).add(v2.set(0, 0.5, 0)), w);
        walking = walking || (w > 0 && w < 1);
      }
    } else if (s < 0.95) {
      mode = 'hop';
      const k = smooth(0.84, 0.95, s);
      recy.g.position.lerpVectors(pickup, seatPos, k);
      recy.g.position.y += Math.sin(Math.PI * k) * 1.4;
      recy.g.scale.setScalar(lerp(1, 0.78, k));
      aimWant.copy(planePos).addScaledVector(v.subVectors(planeAhead, planePos).normalize(), 10);
    } else if (s < 4.02) {
      mode = 'fly';
      recy.g.position.copy(seatPos);
      recy.g.scale.setScalar(0.78);
      // aim at the nearest sign or memory card ahead, otherwise light the way
      let best = null;
      let bestD = 34;
      for (const o of [...signs, ...memCards.map((c) => c.group)]) {
        const dz = planePos.z - o.position.z;
        if (dz > -2 && dz < bestD) { bestD = dz; best = o; }
      }
      if (best) aimWant.copy(best.position);
      else aimWant.copy(planePos).addScaledVector(v.subVectors(planeAhead, planePos).normalize(), 12).y -= 3;
      for (const c of memCards) {
        const near = aim.position.distanceTo(c.group.position) < 1.2;
        if (near && !c.isJudged) {
          c.dwell += dt;
          if (c.dwell > 0.3 || reduced) {
            judge(c, true);
            patrol.flash = 1;
            patrol.flashColor.setHex(KIND[c.verdict.kind].glow);
          }
        }
        if (planePos.z > c.group.position.z + 16 && c.isJudged) { judge(c, false); c.dwell = 0; }
      }
    } else {
      mode = 'land';
      const k = smooth(4.02, 4.14, s);
      recy.g.position.lerpVectors(seatPos, landSpot, k);
      recy.g.position.y += Math.sin(Math.PI * k) * 1.2;
      recy.g.scale.setScalar(lerp(0.78, 1, k));
      aimWant.set(landSpot.x - 3 + Math.sin(t * 0.7) * 2.5, 6 + Math.sin(t * 1.1), landSpot.z + 2);
    }

    // body orientation
    if (mode === 'fly' || (mode === 'hop' && s > 0.92)) {
      recy.g.quaternion.copy(plane.g.quaternion);
    } else {
      let yaw;
      if (mode === 'land') yaw = lerp(Math.atan2(aimWant.x - recy.g.position.x, aimWant.z - recy.g.position.z), 0.15, smooth(4.06, 4.14, s));
      // Turn partly toward the target (the torch arm does the rest), so we still see Recy's face.
      else yaw = Math.atan2(aimWant.x - recy.g.position.x, aimWant.z - recy.g.position.z) * 0.55;
      let diff = yaw - patrol.yaw;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      patrol.yaw += diff * (1 - Math.exp(-dt * 5));
      if (first) patrol.yaw = yaw;
      recy.g.quaternion.setFromAxisAngle(UP, patrol.yaw);
    }

    // limbs
    const stride = walking ? Math.sin(t * 9) * 0.55 : 0;
    recy.legs[0].rotation.x = lerp(recy.legs[0].rotation.x, stride, 0.3);
    recy.legs[1].rotation.x = lerp(recy.legs[1].rotation.x, -stride, 0.3);
    if (mode === 'land' && s > 4.1) {
      recy.armL.rotation.z = lerp(recy.armL.rotation.z, -2.6 + Math.sin(t * 8) * 0.35, 0.2);
      recy.armL.rotation.x = 0;
    } else {
      recy.armL.rotation.z = lerp(recy.armL.rotation.z, 0, 0.2);
      recy.armL.rotation.x = -stride * 0.8;
    }
    recy.body.position.y = 0.98 + (walking ? Math.abs(Math.sin(t * 9)) * 0.04 : Math.sin(t * 2) * 0.015);
    recy.head.rotation.z = Math.sin(t * 1.3) * 0.06;
    recy.head.rotation.x = mode === 'patrol' ? -0.08 : 0;

    // torch aim (damped so the beam sweeps instead of snapping)
    if (first) aim.position.copy(aimWant);
    else aim.position.lerp(aimWant, 1 - Math.exp(-dt * (mode === 'patrol' ? 3.2 : 4.5)));
    recy.g.updateMatrixWorld(true);
    recy.armR.lookAt(aim.position);

    // eyes + antenna flash on verdicts
    patrol.flash = Math.max(0, patrol.flash - dt * 1.2);
    recy.eyeMat.color.copy(eyeIdle).lerp(patrol.flashColor, patrol.flash);
    recy.bulbMat.color.setHex(0xffd23f).lerp(patrol.flashColor, patrol.flash);

    // cards: float + glow when judged
    for (const c of cards) {
      c.glow = lerp(c.glow, c.isJudged ? 1 : 0, 1 - Math.exp(-dt * 4));
      c.material.emissiveIntensity = 0.06 + c.glow * 0.4;
      c.group.position.y = c.base.y + Math.sin(t * 1.1 + c.phase) * 0.12;
    }
    const heroFade = 1 - smooth(1.05, 1.3, s);
    heroCards.forEach((c) => { c.group.visible = heroFade > 0.01; });

    // signs face the camera and glow when lit
    for (const sgn of signs) {
      sgn.lookAt(camera.position);
      const lit = aim.position.distanceTo(sgn.position) < 3 ? 1 : 0.55;
      sgn.userData.lit = lerp(sgn.userData.lit ?? 0.55, lit, 1 - Math.exp(-dt * 5));
      const show = smooth(0.9, 1.15, s) * (1 - smooth(2.2, 2.4, s));
      sgn.material.opacity = sgn.userData.lit * show;
      sgn.visible = show > 0.01;
    }

    // shield chapter
    const sh = smooth(2.92, 3.12, s) * (1 - smooth(3.78, 3.95, s));
    shield.visible = bubble.visible = sh > 0.01;
    shield.position.copy(plane.g.position);
    bubble.position.copy(plane.g.position);
    shield.rotation.y = t * 0.15;
    shield.rotation.x = t * 0.07;
    shield.material.opacity = sh * 0.35;
    bubble.material.opacity = sh * 0.12;
    tokens.forEach((sp, i) => {
      const a = t * 0.35 + (i / tokens.length) * Math.PI * 2;
      sp.position.set(Math.cos(a) * 6.4, Math.sin(a * 2) * 0.8 + 1.2, Math.sin(a) * 6.4).add(plane.g.position);
      sp.material.opacity = sh;
      sp.visible = sh > 0.01;
    });
    threatMat.opacity = sh;
    for (const th of threats) {
      th.m.visible = sh > 0.01;
      if (th.flash > 0) {
        th.flash -= dt * 3;
        th.m.scale.setScalar(1 + (1 - th.flash) * 4);
        if (th.flash <= 0) { th.r = 16 + Math.random() * 10; th.dir.randomDirection(); th.m.scale.setScalar(1); }
      } else {
        th.r -= dt * (reduced ? 0 : 7);
        if (th.r < 5.3) { th.r = 5.3; th.flash = 1; }
      }
      th.m.position.copy(plane.g.position).addScaledVector(th.dir, th.r);
    }

    pad.material.opacity = 0.45 + Math.sin(t * 3) * 0.25;

    // light + fog: pitch dark on the ground, moonlit in the sky
    const air = smooth(0.7, 1.3, s) * (1 - smooth(3.9, 4.15, s) * 0.55);
    // Small screens need a bit more light to see Recy in the dark opening scene.
    hemi.intensity = lerp(mobile ? 0.35 : 0.12, 0.9, air);
    moonLight.intensity = lerp(0.06, 1.0, air);
    recy.fill.intensity = mode === 'patrol' ? (mobile ? 3.5 : 1.6) : 3;
    scene.fog.near = lerp(8, 20, air);
    scene.fog.far = lerp(32, 120, air);
    spot.intensity = mode === 'fly' ? 260 : 120;
    beamMat.uniforms.uOpacity.value = mode === 'fly' ? 0.14 : 0.3;
    rim.intensity = lerp(0.9, 0.4, air);

    /* --- camera --- */
    if (mobile) {
      heroPos.set(0, 2.9, 10.5); // closer, so Recy fills the top of a phone screen
      heroLook.set(0.4, 1.5, -0.6);
    } else {
      heroPos.set(0, 2.5, 9.5);
      heroLook.set(0, 1.3, -0.4);
    }
    chase(s, v);
    chasePos.copy(plane.g.position).add(v);
    chaseLook.copy(plane.g.position).add(v2.set(0, 0.9, 0));
    if (mobile) {
      endPos.copy(landSpot).add(v.set(-1.2, 3.4, 13));
      endLook.copy(landSpot).add(v.set(-0.9, 1.2, -1));
    } else {
      endPos.copy(landSpot).add(v.set(-2.6, 3.2, 11));
      endLook.copy(landSpot).add(v.set(-2.0, 1.2, -1));
    }

    const w0 = smooth(0.5, 1.0, s);
    const w1 = smooth(3.92, 4.12, s);
    wantPos.lerpVectors(heroPos, chasePos, w0).lerp(endPos, w1);
    wantLook.lerpVectors(heroLook, chaseLook, w0).lerp(endLook, w1);
    if (first) { camPos.copy(wantPos); camLook.copy(wantLook); } else {
      const k = 1 - Math.exp(-dt * 4.5);
      camPos.lerp(wantPos, k);
      camLook.lerp(wantLook, k);
    }
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    frame(mobile ? 0.5 : framingX(s), mobile ? 0.13 : framingY(s)); // phones: keep Recy above the text panel

    renderer.render(scene, camera);
    if (first) canvas.classList.add('ready');
    first = false;

    // Slow device? Drop to a cheaper render instead of stuttering.
    if (!downgraded && ++frames > 45) {
      slowTime += dt;
      if (frames === 105 && slowTime / 60 > 1 / 32) {
        downgraded = true;
        renderer.setPixelRatio(1);
        renderer.shadowMap.enabled = false;
        spot.castShadow = false;
        resize();
      }
    }
    requestAnimationFrame(frameLoop);
  }
  let frames = 0;
  let slowTime = 0;
  let downgraded = false;
  // Compile shaders without freezing the page (uses parallel compile where the browser supports it).
  try { await renderer.compileAsync(scene, camera); } catch { /* render compiles on demand */ }
  requestAnimationFrame(frameLoop);
}
