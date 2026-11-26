// Gun Bloodshot 3D client: menu, gun sets, maps, first-person controls, shooting, HUD and networking.
import * as THREE from 'three';
import { texture, skyTexture } from './textures.js';
import { ViewModel, Avatar, loadGunModels, loadedModels, grenadeModel, buildGun } from './models.js';
import { buildModel } from './armory.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { pickQuality, loadManifest, surfaceFor, loadSurface, tintColor, loadSky, createComposer, Decals, Weather } from './graphics.js';
import * as SFX from './audio.js';

const G = window.GNS;
const { MAX_HP, WEAPONS, PRIMARIES, SECONDARIES, BLADES, EQUIPMENT, OPERATORS, BACKUP, ONESHOT_GUN, COLORS, DEFAULT_SETS, cleanSet, MODES, MAPS, GUNGAME_ORDER, HORDE_WAVES, collides, moveBody } = G;
const $ = id => document.getElementById(id);
const TEAM_COLORS = ['#d63a2f', '#2e6fd8'];
const TEAM_TAG = ['#ff7b6e', '#7fb2ff'];
const MODE_STYLE = {
  ffa: ['🔫', '#ff4d4d', '#ff9f1a'], tdm: ['⚔️', '#d63a2f', '#2e6fd8'], koth: ['👑', '#ffb300', '#ff6b00'],
  gungame: ['🎯', '#00b894', '#00c2ff'], infection: ['☣️', '#39a845', '#1b5e20'], horde: ['🧟', '#5b8c3a', '#3a2a5b'],
  oneshot: ['💥', '#ff2bd6', '#7b5cff'], snipers: ['🔭', '#2b6cb0', '#00f0ff'], knives: ['🔪', '#6d6d6d', '#ff4d4d'],
};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowS = () => performance.now() / 1000;

// ---------- settings ----------
const settings = Object.assign({ sens: 1, fov: 75, vol: 0.8, device: 'auto', gfx: 'auto' }, store.get('gns-settings', {}));
SFX.setVolume(settings.vol);

// load custom .glb gun models first (if any were added)
await Promise.race([loadGunModels(), new Promise(r => setTimeout(r, 4000))]);
const texManifest = await loadManifest();

// ---------- renderer & scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const phone = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);
const quality = pickQuality(settings.gfx, phone);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === 'low' ? 1 : quality === 'ultra' ? 2 : 1.5));
const aniso = Math.min(renderer.capabilities.getMaxAnisotropy(), quality === 'low' ? 4 : quality === 'ultra' ? 16 : 8);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.autoClear = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(settings.fov, innerWidth / innerHeight, 0.05, 400);
camera.rotation.order = 'YXZ';
const hemi = new THREE.HemisphereLight(0xdcecff, 0x4a4434, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
sun.position.set(30, 55, 18);
sun.castShadow = true;
const shadowRes = quality === 'low' ? 1024 : quality === 'ultra' ? 4096 : 2048;
sun.shadow.mapSize.set(shadowRes, shadowRes);
Object.assign(sun.shadow.camera, { left: -48, right: 48, top: 48, bottom: -48, near: 1, far: 140 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);

const vmScene = new THREE.Scene();
const vmCamera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.01, 10);
vmScene.add(new THREE.HemisphereLight(0xeef4ff, 0x6a6050, 2.2));
const vmSun = new THREE.DirectionalLight(0xffffff, 1.6);
vmSun.position.set(1, 2, 1);
vmScene.add(vmSun);
const viewModel = new ViewModel('#55606e');
// reflections so metal guns look like metal instead of black
const envTex = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
vmScene.environment = envTex;
vmScene.environmentIntensity = 0.9;
vmScene.add(viewModel.root);
const pmrem = new THREE.PMREMGenerator(renderer);
const post = createComposer(renderer, scene, camera, vmScene, vmCamera, quality);
const decals = new Decals(scene);
const weather = new Weather(scene);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  if (post) post.setSize(innerWidth, innerHeight);
  camera.aspect = vmCamera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  vmCamera.updateProjectionMatrix();
});

// ---------- maps ----------
let mapId = null, mapBoxes = MAPS.yard.boxes, mapGroup = null, hillMesh = null;
function worldUV(geo, ox, oy, oz, scale) {
  const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + ox, y = pos.getY(i) + oy, z = pos.getZ(i) + oz;
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i));
    let u, v;
    if (nx > 0.5) { u = z; v = y; } else if (ny > 0.5) { u = x; v = z; } else { u = x; v = y; }
    uv.setXY(i, u / scale, v / scale);
  }
}
const BLOOM = { yard: [0.22, 0.9], desert: [0.38, 0.82], neon: [0.95, 0.5], snow: [0.18, 0.92] };
let skyEnv = null;
function buildMap(id) {
  if (mapId === id) return;
  mapId = id;
  const map = MAPS[id];
  mapBoxes = map.boxes;
  if (mapGroup) {
    scene.remove(mapGroup);
    mapGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  }
  decals.clear();
  mapGroup = new THREE.Group();
  const th = map.theme;
  const skyInfo = texManifest.skies[id];
  // placeholder sky until the real one has loaded
  scene.background = skyTexture(th.sky);
  scene.environment = null;
  const fogColor = skyInfo ? skyInfo.fog : th.fog;
  scene.fog = new THREE.Fog(fogColor, th.night ? 40 : 70, th.night ? 150 : 230);
  sun.color.set(th.sun);
  sun.intensity = th.sunI * (th.night ? 0.55 : 1);
  hemi.intensity = th.hemi * 0.6;
  hemi.color.set(th.night ? '#8a7bd6' : '#dcecff');
  hemi.groundColor.set(th.night ? '#2a1640' : '#4a4434');
  renderer.toneMappingExposure = th.night ? 1.25 : 1;
  // point the sun the same way as the sun in the sky picture, so shadows match
  if (skyInfo) {
    const d = new THREE.Vector3(...skyInfo.sun);
    if (th.night) d.set(-0.35, 0.85, 0.4);
    d.y = Math.max(d.y, 0.32);
    d.normalize();
    sun.position.copy(d.multiplyScalar(75));
  }
  if (post) post.setBloom(...(BLOOM[id] || BLOOM.yard));
  loadSky(id, quality).then(tex => {
    if (!tex || mapId !== id) return;
    scene.background = tex;
    scene.backgroundIntensity = th.night ? 1.1 : 1.25;
    if (skyEnv) skyEnv.dispose();
    skyEnv = pmrem.fromEquirectangular(tex).texture;
    scene.environment = skyEnv;
    scene.environmentIntensity = th.night ? 0.45 : id === 'desert' ? 1.05 : 0.75;
  });

  const mats = new Map();
  for (const b of map.boxes) {
    const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, cz = b.z + b.d / 2;
    const surf = surfaceFor(b, id);
    if (b.kind !== 'crate' && b.kind !== 'neon') worldUV(geo, cx, cy, cz, surf ? surf.tile : b.kind === 'ground' ? 6 : 2.5);
    const key = surf ? `${surf.id}|${surf.gray ? 'g' : ''}|${b.c}` : b.kind + b.c;
    if (!mats.has(key)) {
      let m;
      if (b.kind === 'neon') m = new THREE.MeshStandardMaterial({ color: b.c, emissive: b.c, emissiveIntensity: 2.6, roughness: 0.4 });
      else if (b.kind === 'ice') m = new THREE.MeshStandardMaterial({ map: texture('ice', b.c), roughness: 0.08, metalness: 0.15, transparent: true, opacity: 0.8 });
      else m = new THREE.MeshStandardMaterial({ map: texture(b.kind, b.c), roughness: b.kind === 'metal' ? 0.55 : 0.92, metalness: b.kind === 'metal' ? 0.35 : 0 });
      mats.set(key, m);
      if (surf) {
        // swap in the photo-scanned textures as soon as they arrive
        loadSurface(surf, quality, aniso).then(({ map: tex, normalMap, arm }) => {
          if (!tex || mapId !== id) return;
          m.map = tex;
          m.color.copy(tintColor(surf));
          if (normalMap) { m.normalMap = normalMap; m.normalScale.set(1.15, 1.15); }
          if (arm) {
            m.aoMap = arm; m.aoMapIntensity = 1;
            m.roughnessMap = arm; m.roughness = 1;
            if (surf.metal) { m.metalnessMap = arm; m.metalness = 0.85; } else m.metalness = 0;
          }
          m.needsUpdate = true;
        });
      }
    }
    const mesh = new THREE.Mesh(geo, mats.get(key));
    mesh.position.set(cx, cy, cz);
    mesh.receiveShadow = true;
    mesh.castShadow = b.kind !== 'ground' && b.kind !== 'neon';
    mesh.userData.box = b;
    mapGroup.add(mesh);
  }
  // neon lights for the neon map
  if (th.night) {
    for (const b of map.boxes.filter(b => b.kind === 'neon').slice(0, quality === 'low' ? 4 : 10)) {
      const l = new THREE.PointLight(b.c, 14, 18);
      l.position.set(b.x + b.w / 2, b.y + 1, b.z + b.d / 2);
      mapGroup.add(l);
    }
  }
  // king of the hill zone
  const [hx, hz, hr] = map.hill;
  hillMesh = new THREE.Mesh(new THREE.CylinderGeometry(hr, hr, 2.5, 40, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffe600, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
  hillMesh.position.set(hx, 1.25, hz);
  hillMesh.visible = false;
  mapGroup.add(hillMesh);
  scene.add(mapGroup);
  weather.set(id, quality);
}
buildMap('yard');

// ---------- local player ----------
const me = {
  id: null, joined: false, alive: false, seq: 0, team: 0, weapons: ['hk416', 'g17', 'kabar'], weapon: 'hk416', special: null,
  x: 0, y: 10, z: 30, vx: 0, vy: 0, vz: 0, r: 0.35, h: 1.8, onGround: false,
  yaw: 0, pitch: -0.3, crouch: false, slideT: 0, eyeH: 1.62, dashT: 0, dashReady: 0,
  hp: MAX_HP, mhp: MAX_HP, ammo: {}, reloadUntil: 0, lastShot: -9, diedAt: 0, killer: '', respawnIn: 3, oneshot: false,
};
const keys = new Set();
let fireHeld = false, firePressed = false, adsHeld = false, playing = false;
let adsT = 0, bobPhase = 0, kick = 0, swayX = 0, swayY = 0, switchT = 0, landDip = 0, stabT = 0, strafeTilt = 0, lastStep = 0;
let fov = settings.fov;
let snap = null;
let banner = { until: 0, title: '', text: '' };
let room = null;    // { mode, map } we are in
const avatars = new Map();
const undeadAvatars = new Map();
const backupAvatars = new Map();
const grenadeMeshes = new Map();

// ---------- gun sets (saved in this browser) ----------
let mySets = store.get('gns-sets', null);
if (!Array.isArray(mySets) || !mySets.length) mySets = DEFAULT_SETS.map(cleanSet);
mySets = mySets.map(cleanSet);
let equipped = Math.min(store.get('gns-equipped', 0), mySets.length - 1);
const saveSets = () => { store.set('gns-sets', mySets); store.set('gns-equipped', equipped); };
const currentSet = () => mySets[equipped] || mySets[0];

// ---------- networking ----------
let ws = null;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => { if (typeof checkForUpdate === 'function') setTimeout(checkForUpdate, 500); $('status').textContent = `Connected ✓ · ${DEVICE_ICON[deviceMode]} · Bots fill every match to 20 players`; };
  ws.onclose = () => {
    $('status').textContent = 'Disconnected — reconnecting…';
    me.joined = false; me.alive = false; room = null;
    if (playing) showMenu();
    setTimeout(connect, 2000);
  };
  ws.onmessage = ev => onMessage(JSON.parse(ev.data));
}
connect();
const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

function onMessage(m) {
  switch (m.t) {
    case 'state': onState(m); break;
    case 'welcome':
      me.id = m.id; me.joined = true; room = { mode: m.mode, map: m.map };
      buildMap(m.map);
      clearAvatars();
      showBanner(MODES[m.mode].name, MODES[m.mode].desc);
      break;
    case 'spawn': onSpawn(m); break;
    case 'weapons': setWeapons(m.weapons); break;
    case 'ammo': me.ammo[m.w] = (me.ammo[m.w] || 0) + m.add; break;
    case 'shot': onRemoteShot(m); break;
    case 'equip': onEquip(m.eq); break;
    case 'blind': blindT = m.dur; blindMax = m.dur; SFX.playHurt(); break;
    case 'flash': { const av = avatars.get(m.id); if (av) { flashLight.position.copy(av.muzzleWorld); flashLight.intensity = 20; flashUntil = nowS() + 0.15; } break; }
    case 'boom': onBoom(m); break;
    case 'backup': if (m.id !== me.id) addFeedText(`📻 ${m.name} called backup Lv${m.lvl}!`); else showBanner(`📻 Backup Lv${m.lvl}`, levelText(m.lvl)); break;
    case 'hit': onHit(m); break;
    case 'hurt': hurtT = 0.5; SFX.playHurt(); break;
    case 'healed': SFX.playHeal(); healT = 0.6; break;
    case 'died':
      me.alive = false; me.diedAt = nowS(); me.killer = m.by; me.respawnIn = m.in;
      break;
    case 'kill': addFeed(m); break;
    case 'info': addFeedText(m.text); break;
    case 'match': showBanner(MODES[m.mode].name, MODES[m.mode].desc); break;
    case 'wave': showBanner(`🧟 Wave ${m.wave}`, `${m.count} undead are coming!`); SFX.playWave(); break;
    case 'waveClear': showBanner(`Wave ${m.wave} cleared!`, 'Everyone is back. Get ready…'); break;
    case 'claw': { const av = undeadAvatars.get(m.id); if (av) av.attack(); break; }
    case 'minionDie': {
      for (const map of [undeadAvatars, backupAvatars]) {
        const av = map.get(m.id);
        if (av) { if (!m.gone) puff(av.display.clone().setY(av.display.y + 1), map === undeadAvatars ? 0x6a8a4a : 0x999999, 1.6); scene.remove(av.root); map.delete(m.id); }
      }
      break;
    }
    case 'summon': {
      const s = snap && snap.players.find(p => p.id === m.id);
      if (s && m.id !== me.id) addFeedText(`${s.name} raised the undead!`);
      break;
    }
  }
}

function onSpawn(m) {
  Object.assign(me, { x: m.x, y: m.y, z: m.z, yaw: m.yaw, pitch: 0, vx: 0, vy: 0, vz: 0, seq: m.seq, alive: true, hp: m.hp, mhp: m.mhp,
    slideT: 0, crouch: false, h: 1.8, special: m.special, oneshot: !!m.ammo1 });
  markUntil = nvUntil = focusUntil = shieldUntil = 0; blindT = 0;
  me.ammo = {};
  for (const w of Object.keys(WEAPONS)) me.ammo[w] = WEAPONS[w].mag;
  if (me.oneshot) me.ammo.revolver = 1;
  me.reloadUntil = 0;
  setWeapons(m.weapons, true);
}
function setWeapons(list, force) {
  me.weapons = list;
  if (force || !list.includes(me.weapon)) switchWeapon(list[0], true);
  else renderWeaponList();
}
function switchWeapon(w, force) {
  if (!force && (w === me.weapon || !me.weapons.includes(w))) return;
  me.weapon = w;
  me.reloadUntil = 0;
  switchT = 0.3;
  viewModel.setWeapon(w);
  send({ t: 'weapon', weapon: w });
  renderWeaponList();
}
function clearAvatars() {
  for (const av of avatars.values()) scene.remove(av.root);
  for (const av of undeadAvatars.values()) scene.remove(av.root);
  avatars.clear(); undeadAvatars.clear();
}

function onState(m) {
  snap = m;
  if (m.map !== mapId) buildMap(m.map);
  const mine = m.players.find(p => p.id === me.id);
  const teamMode = MODES[m.mode].teams;
  if (mine) {
    me.hp = mine.hp; me.mhp = mine.mhp; me.team = mine.team; me.cd = mine.cd; me.inf = mine.inf;
    if (mine.dead && me.alive) me.alive = false;
    if (m.mode === 'gungame' && mine.w !== me.weapon && me.alive) setWeapons([mine.w], true);
  }
  viewModel.setSleeve(me.inf ? '#3a3530' : (OPERATORS[currentSet().operator] || OPERATORS.man).color);
  hillMesh.visible = m.mode === 'koth';
  if (hillMesh.visible) hillMesh.material.color.set(m.hillTeam === 0 ? TEAM_COLORS[0] : m.hillTeam === 1 ? TEAM_COLORS[1] : m.hillTeam === 2 ? '#ffffff' : '#ffe600');

  const seen = new Set();
  for (const p of m.players) {
    if (p.id === me.id) continue;
    seen.add(p.id);
    const kind = p.inf ? 'infected' : 'soldier';
    let av = avatars.get(p.id);
    if (av && av.kind !== kind) { scene.remove(av.root); av = null; }
    if (!av) { av = new Avatar(p.id, kind); scene.add(av.root); avatars.set(p.id, av); }
    av.state = p;
    if (!p.inf) av.setOutfit(p.op);
    const shirt = p.inf ? '#3a3530' : teamMode && m.mode !== 'infection' ? TEAM_COLORS[p.team] : p.col;
    const tag = p.inf ? '#9dff4a' : teamMode && m.mode !== 'infection' ? TEAM_TAG[p.team] : '#ffffff';
    av.setLook(p.name, shirt, tag);
  }
  for (const [id, av] of avatars) if (!seen.has(id)) { scene.remove(av.root); avatars.delete(id); }

  const useen = new Set();
  for (const z of m.undead) {
    useen.add(z.id);
    let av = undeadAvatars.get(z.id);
    if (!av) { av = new Avatar(z.id, 'undead'); scene.add(av.root); undeadAvatars.set(z.id, av); }
    const friendly = z.o === me.id || ((teamMode || m.mode === 'horde') && z.team === me.team);
    av.state = { x: z.x, y: z.y, z: z.z, yaw: z.yaw, pitch: 0, c: 0, s: 0, j: 0, dead: false, rise: z.rise, o: z.o, team: z.team };
    av.setLook(friendly ? 'Your undead' : 'Undead', '#3a3530', friendly ? '#9dff4a' : '#ff6b5a');
  }
  for (const [id, av] of undeadAvatars) if (!useen.has(id)) { scene.remove(av.root); undeadAvatars.delete(id); }

  // backup soldiers (Field Radio)
  const bseen = new Set();
  for (const b of m.backup || []) {
    bseen.add(b.id);
    let av = backupAvatars.get(b.id);
    if (!av) { av = new Avatar(b.id, 'soldier'); scene.add(av.root); backupAvatars.set(b.id, av); }
    const mineB = b.o === me.id, friendly = mineB || ((teamMode || m.mode === 'horde') && b.team === me.team);
    av.state = { x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, c: 0, s: 0, j: b.j, dead: false, hp: b.hp, w: b.w, o: b.o, team: b.team };
    av.setOutfit(b.op);
    av.setLook((mineB ? '★ ' : '') + b.name, friendly ? '#3ddc84' : '#ff4d4d', friendly ? '#9dff4a' : '#ff6b5a');
  }
  for (const [id, av] of backupAvatars) if (!bseen.has(id)) { scene.remove(av.root); backupAvatars.delete(id); }

  // grenades in the air
  const gseen = new Set();
  for (const [id, x, y, z] of m.nades || []) {
    gseen.add(id);
    let g = grenadeMeshes.get(id);
    if (!g) { g = grenadeModel(); scene.add(g); grenadeMeshes.set(id, g); g.position.set(x, y, z); }
    g.userData.target = new THREE.Vector3(x, y, z);
  }
  for (const [id, g] of grenadeMeshes) if (!gseen.has(id)) { scene.remove(g); grenadeMeshes.delete(id); }
}

// ---------- input ----------
const typing = e => e.target instanceof HTMLInputElement;
addEventListener('keydown', e => {
  if (typing(e)) { if (e.code === 'Enter' && e.target.id === 'name') $('play').click(); if (e.code === 'Enter' && e.target.id === 'searchBox') $('searchBtn').click(); return; }
  keys.add(e.code);
  if (e.code === 'Tab') e.preventDefault();
  if (!playing) return;
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  if (e.code === 'Digit1' && me.weapons[0]) switchWeapon(me.weapons[0]);
  if (e.code === 'Digit2' && me.weapons[1]) switchWeapon(me.weapons[1]);
  if (e.code === 'Digit3' && me.weapons[2]) switchWeapon(me.weapons[2]);
  if (e.code === 'KeyR') startReload();
  if (e.code === 'KeyQ') useSpecial();
  if (e.code === 'KeyC') trySlide();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); fireHeld = false; adsHeld = false; });
canvas.addEventListener('mousedown', e => {
  if (!playing) return;
  if (document.pointerLockElement !== canvas) { lockPointer(); return; }
  if (e.button === 0) { fireHeld = true; firePressed = true; }
  if (e.button === 2) adsHeld = true;
});
addEventListener('mouseup', e => { if (e.button === 0) fireHeld = false; if (e.button === 2) adsHeld = false; });
addEventListener('contextmenu', e => { if (playing) e.preventDefault(); });
addEventListener('wheel', e => {
  if (!playing || me.weapons.length < 2) return;
  const i = me.weapons.indexOf(me.weapon);
  switchWeapon(me.weapons[(i + (e.deltaY > 0 ? 1 : -1) + me.weapons.length) % me.weapons.length]);
});
document.addEventListener('mousemove', e => {
  if (document.pointerLockElement !== canvas || !me.alive) return;
  if (Math.abs(e.movementX) > 250 || Math.abs(e.movementY) > 250) return;
  const sens = 0.0022 * settings.sens * (fov / settings.fov);
  me.yaw -= e.movementX * sens;
  me.pitch = Math.max(-1.5, Math.min(1.5, me.pitch - e.movementY * sens));
  swayX = Math.max(-0.04, Math.min(0.04, swayX - e.movementX * 0.0002));
  swayY = Math.max(-0.04, Math.min(0.04, swayY + e.movementY * 0.0002));
});
function lockPointer() {
  try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch {}
}
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== canvas && playing) showMenu();
});

// ---------- touch controls (phones and tablets) ----------
// device detector: phones/tablets get touch controls, computers use keyboard + mouse
function detectDevice() {
  const ua = navigator.userAgent;
  const tablet = /iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const phone = /Android.+Mobile|iPhone|iPod|Windows Phone|Mobi/i.test(ua);
  const coarse = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  return phone ? 'phone' : tablet || coarse ? 'tablet' : 'computer';
}
const detectedDevice = detectDevice();
const deviceMode = settings.device && settings.device !== 'auto' ? settings.device : detectedDevice;
const isTouch = deviceMode !== 'computer';
window.__device = { detected: detectedDevice, used: deviceMode };
const DEVICE_ICON = { phone: '📱 Phone', tablet: '📱 Tablet', computer: '💻 Computer' };
const stick = { id: null, x0: 0, y0: 0, fx: 0, sx: 0 };
const look = new Map();          // pointerId -> last x/y of fingers that turn the camera
let touchAds = false;
if (isTouch) {
  document.body.classList.add('touch');
  const ui = $('touch');
  const knob = $('stickKnob'), base = $('stickBase');
  const R = 60;
  const turn = (dx, dy) => {
    if (!me.alive) return;
    const sens = 0.0055 * settings.sens * (fov / settings.fov);
    me.yaw -= dx * sens;
    me.pitch = Math.max(-1.5, Math.min(1.5, me.pitch - dy * sens));
    swayX = Math.max(-0.04, Math.min(0.04, swayX - dx * 0.0004));
  };
  ui.addEventListener('pointerdown', e => {
    if (!playing) return;
    const btn = e.target.closest('[data-act]');
    ui.setPointerCapture(e.pointerId);
    if (btn) {
      const a = btn.dataset.act;
      btn.classList.add('down');
      if (a === 'fire') { fireHeld = true; firePressed = true; look.set(e.pointerId, { x: e.clientX, y: e.clientY, btn }); }
      else look.set(e.pointerId, { x: e.clientX, y: e.clientY, btn, noTurn: true });
      if (a === 'aim') { touchAds = !touchAds; adsHeld = touchAds; btn.classList.toggle('on', touchAds); }
      if (a === 'jump') keys.add('Space');
      if (a === 'crouch') { keys.add('KeyC'); trySlide(); }
      if (a === 'reload') startReload();
      if (a === 'equip') useSpecial();
      if (a === 'swap' && me.weapons.length > 1) switchWeapon(me.weapons[(me.weapons.indexOf(me.weapon) + 1) % me.weapons.length]);
      if (a === 'menu') showMenu();
      if (a === 'score') keys.add('Tab');
      e.preventDefault();
      return;
    }
    if (e.clientX < innerWidth * 0.42 && stick.id === null) {
      Object.assign(stick, { id: e.pointerId, x0: e.clientX, y0: e.clientY, fx: 0, sx: 0 });
      base.style.left = (e.clientX - 70) + 'px'; base.style.top = (e.clientY - 70) + 'px';
      base.classList.add('on');
      knob.style.transform = 'translate(0px,0px)';
    } else {
      look.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    e.preventDefault();
  });
  ui.addEventListener('pointermove', e => {
    if (e.pointerId === stick.id) {
      let dx = e.clientX - stick.x0, dy = e.clientY - stick.y0;
      const d = Math.hypot(dx, dy);
      if (d > R) { dx *= R / d; dy *= R / d; }
      knob.style.transform = `translate(${dx}px,${dy}px)`;
      stick.sx = dx / R; stick.fx = -dy / R;
      return;
    }
    const l = look.get(e.pointerId);
    if (!l) return;
    if (!l.noTurn) turn(e.clientX - l.x, e.clientY - l.y);
    l.x = e.clientX; l.y = e.clientY;
  });
  const end = e => {
    if (e.pointerId === stick.id) {
      stick.id = null; stick.fx = stick.sx = 0;
      base.classList.remove('on');
    }
    const l = look.get(e.pointerId);
    if (l && l.btn) {
      const a = l.btn.dataset.act;
      l.btn.classList.remove('down');
      if (a === 'fire') fireHeld = false;
      if (a === 'jump') keys.delete('Space');
      if (a === 'crouch') keys.delete('KeyC');
      if (a === 'score') keys.delete('Tab');
    }
    look.delete(e.pointerId);
  };
  ui.addEventListener('pointerup', end);
  ui.addEventListener('pointercancel', end);
}
function goFullscreen() {
  if (!isTouch || document.fullscreenElement) return;
  const el = document.documentElement;
  try {
    const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : null;
    if (r && r.then) r.then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {});
  } catch {}
}

// ---------- movement ----------
function trySlide() {
  if (!me.alive || !me.onGround || me.slideT > 0) return;
  const sp = Math.hypot(me.vx, me.vz);
  if (sp < 6.5) return;
  me.slideT = 0.8;
  const boost = 12.5 / sp;
  me.vx *= boost; me.vz *= boost;
}
function useSpecial() {
  if (!me.alive || !me.special) return;
  const mine = snap && snap.players.find(p => p.id === me.id);
  if (mine && mine.cd > 0) { SFX.playEmpty(); return; }
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  send({ t: 'ability', dir: [+f.x.toFixed(3), +f.y.toFixed(3), +f.z.toFixed(3)] });
}
let markUntil = 0, nvUntil = 0, focusUntil = 0, shieldUntil = 0, sensor = null, blindT = 0, blindMax = 1;
const levelText = l => `Leader: ${WEAPONS[BACKUP.leader[l - 1]].name} · Gunner: ${WEAPONS[BACKUP.gunner[l - 1]].name} · Grenadier: grenades every ${BACKUP.grenadeEvery[l - 1]}s`;
function onEquip(eq) {
  const t = nowS();
  switch (eq) {
    case 'drone': markUntil = t + 8; showBanner('🛸 Drone up', 'All enemies are marked for 8 seconds'); break;
    case 'm67': SFX.playClick(); break;
    case 'equipment3': nvUntil = t + 15; break;
    case 'equipment4': SFX.playHeal(); healT = 0.6; break;
    case 'equipment5': focusUntil = t + 8; SFX.playClick(); break;
    case 'equipment6': flashLight.position.copy(camera.position); flashLight.intensity = 25; flashUntil = t + 0.15; break;
    case 'equipment7': shieldUntil = t + 6; SFX.playClick(); break;
    case 'equipment8':
      for (const w of me.weapons) me.ammo[w] = WEAPONS[w].mag;
      me.reloadUntil = 0; SFX.playHeal(); healT = 0.6; break;
    case 'equipment9': sensor = { x: me.x, y: me.y, z: me.z, until: t + 40 }; placeSensor(); SFX.playClick(); break;
  }
}
const sensorMesh = (() => {
  const g = buildModel('equipment9');
  const b = new THREE.Box3().setFromObject(g), sz = b.getSize(new THREE.Vector3());
  g.scale.setScalar(0.35 / Math.max(sz.x, sz.y, sz.z, 0.01));
  const wrap = new THREE.Group(); wrap.add(g); wrap.visible = false; scene.add(wrap);
  return wrap;
})();
function placeSensor() { sensorMesh.position.set(sensor.x, sensor.y + 0.15, sensor.z); sensorMesh.visible = true; }
function onBoom(m) {
  const p = new THREE.Vector3(m.x, m.y + 0.3, m.z);
  puff(p, 0xff8a1a, 7); puff(p, 0x444444, 9);
  flashLight.position.copy(p); flashLight.intensity = 40; flashUntil = nowS() + 0.12;
  const d = Math.hypot(m.x - me.x, m.y - me.y, m.z - me.z);
  SFX.playBoom(1 / (1 + d / 12));
  shake = Math.max(shake, Math.max(0, 0.4 - d * 0.03));
}
let shake = 0;

function updateMovement(dt) {
  const k = c => keys.has(c);
  const w = WEAPONS[me.weapon];
  const clamp1 = v => Math.max(-1, Math.min(1, v));
  const fx = clamp1((k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0) + stick.fx);
  const sx = clamp1((k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0) + stick.sx);
  const ads = adsHeld && !w.melee;
  // on a phone, pushing the stick all the way forward makes you sprint
  me.sprinting = (k('ShiftLeft') || k('ShiftRight') || (stick.fx > 0.92 && Math.abs(stick.sx) < 0.45)) && fx > 0 && !ads && !me.crouch && me.slideT <= 0;
  if (k('KeyC') || me.slideT > 0) { me.crouch = true; me.h = 1.2; }
  else if (me.crouch && !collides(mapBoxes, me.x, me.y, me.z, me.r, 1.8)) { me.crouch = false; me.h = 1.8; }

  const fwdX = -Math.sin(me.yaw), fwdZ = -Math.cos(me.yaw), rightX = Math.cos(me.yaw), rightZ = -Math.sin(me.yaw);
  let wx = fwdX * fx + rightX * sx, wz = fwdZ * fx + rightZ * sx;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  if (me.slideT > 0) {
    me.slideT -= dt;
    const f = Math.exp(-dt * 1.5);
    me.vx *= f; me.vz *= f;
    if (Math.hypot(me.vx, me.vz) < 3.5) me.slideT = 0;
  } else {
    const speed = (me.crouch ? 2.8 : ads ? 3.4 : me.sprinting ? 8.6 : 5.6) * w.speed;
    const rate = me.onGround ? 11 : 2.5;      // a little smoother start/stop, like a real person
    const a = Math.min(1, rate * dt);
    if (me.onGround || wl > 0) { me.vx += (wx * speed - me.vx) * a; me.vz += (wz * speed - me.vz) * a; }
  }
  if (k('Space') && me.onGround) {
    me.vy = 7.6;
    if (me.slideT > 0) { me.slideT = 0; me.vx *= 1.05; me.vz *= 1.05; }
  }
  strafeTilt += ((-sx * (me.onGround ? 0.025 : 0.01)) - strafeTilt) * Math.min(1, dt * 8);
  const wasGround = me.onGround, fallSpeed = me.vy;
  const steps = Math.ceil(dt / (1 / 120));
  for (let i = 0; i < steps; i++) moveBody(me, dt / steps, mapBoxes);
  if (!wasGround && me.onGround && fallSpeed < -7) { landDip = Math.min(0.18, -fallSpeed * 0.013); SFX.playStep(1.6); }
  if (me.y < -20) me.y = 1;
}

// ---------- shooting ----------
function rayBoxT(o, d, b, maxT, inflate = 0) {
  let tmin = 0, tmax = maxT;
  const mins = [b.x - inflate, b.y - inflate, b.z - inflate], maxs = [b.x + b.w + inflate, b.y + b.h + inflate, b.z + b.d + inflate];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < mins[i] || o[i] > maxs[i]) return Infinity; }
    else {
      let t1 = (mins[i] - o[i]) / d[i], t2 = (maxs[i] - o[i]) / d[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
      if (tmin > tmax) return Infinity;
    }
  }
  return tmin;
}
function raySphereT(o, d, c, r) {
  const ox = o[0] - c[0], oy = o[1] - c[1], oz = o[2] - c[2];
  const b = ox * d[0] + oy * d[1] + oz * d[2];
  const h = b * b - (ox * ox + oy * oy + oz * oz - r * r);
  if (h < 0) return Infinity;
  const t = -b - Math.sqrt(h);
  return t >= 0 ? t : Infinity;
}
function isEnemyTeam(team) {
  if (!snap) return true;
  return MODES[snap.mode].teams || snap.mode === 'horde' ? team !== me.team : true;
}
function targets() {
  const list = [];
  if (!snap) return list;
  for (const [id, av] of avatars) {
    const s = av.state;
    if (!s || s.dead || !isEnemyTeam(s.team) || snap.mode === 'horde') continue;
    list.push({ id, pos: av.display, crouch: s.c || s.s });
  }
  for (const [id, av] of undeadAvatars) {
    const s = av.state;
    if (!s || s.o === me.id || !isEnemyTeam(s.team) || s.rise < 1) continue;
    list.push({ id, pos: av.display, crouch: false });
  }
  for (const [id, av] of backupAvatars) {
    const s = av.state;
    if (!s || s.o === me.id || !isEnemyTeam(s.team) || snap.mode === 'horde') continue;
    list.push({ id, pos: av.display, crouch: false });
  }
  return list;
}
function castRay(o, d, range, inflate) {
  let best = range, hit = null, wall = false, box = null;
  for (const b of mapBoxes) {
    const t = rayBoxT(o, d, b, best);
    if (t < best) { best = t; wall = true; box = b; }
  }
  for (const t of targets()) {
    const p = t.pos, top = t.crouch ? 1.25 : 1.85;
    const th = raySphereT(o, d, [p.x, p.y + top - 0.22, p.z], 0.2 + inflate);
    const tb = rayBoxT(o, d, { x: p.x - 0.3, y: p.y, z: p.z - 0.3, w: 0.6, h: top - 0.42, d: 0.6 }, best, inflate);
    if (th < best && th <= tb) { best = th; hit = { id: t.id, head: true }; wall = false; }
    else if (tb < best) { best = tb; hit = { id: t.id, head: false }; wall = false; }
  }
  return { t: best, hit, wall: wall && best < range, box: wall ? box : null };
}
// which side of a box a point is on (for bullet holes)
function boxNormal(b, p) {
  const c = [[Math.abs(p.x - b.x), -1, 0, 0], [Math.abs(p.x - b.x - b.w), 1, 0, 0], [Math.abs(p.y - b.y), 0, -1, 0],
    [Math.abs(p.y - b.y - b.h), 0, 1, 0], [Math.abs(p.z - b.z), 0, 0, -1], [Math.abs(p.z - b.z - b.d), 0, 0, 1]];
  c.sort((u, v) => u[0] - v[0]);
  return new THREE.Vector3(c[0][1], c[0][2], c[0][3]);
}
function startReload() {
  const w = WEAPONS[me.weapon];
  if (w.melee || me.reloadUntil > 0 || me.ammo[me.weapon] >= w.mag || !me.alive) return;
  if (me.oneshot && me.weapon === ONESHOT_GUN) return;
  me.reloadUntil = nowS() + w.reload;
  SFX.playReload();
}
let flashUntil = 0;
const flashLight = new THREE.PointLight(0xffc670, 0, 8);
scene.add(flashLight);
function tryFire() {
  const w = WEAPONS[me.weapon];
  const t = nowS();
  if (!me.alive || !playing || (snap && snap.over)) return;
  if (!w.auto && !firePressed) return;
  if (t - me.lastShot < w.fireDelay || me.reloadUntil > 0 || switchT > 0.15) return;
  if (!w.melee && me.ammo[me.weapon] <= 0) { if (firePressed) SFX.playEmpty(); startReload(); firePressed = false; return; }
  firePressed = false;
  me.lastShot = t;
  if (!w.melee) me.ammo[me.weapon]--;
  me.slideT = Math.min(me.slideT, 0.3);

  camera.updateMatrixWorld();
  const o = [camera.position.x, camera.position.y, camera.position.z];
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  const speed = Math.hypot(me.vx, me.vz);
  let spread = w.spread;
  if (!w.melee) {
    if (adsT < 0.5) spread += w.type === 'sniper' ? 0.06 : w.type === 'dmr' ? 0.02 : 0.01;
    spread += Math.min(1, speed / 8.6) * 0.025;
    if (!me.onGround) spread += 0.04;
    if (me.crouch && me.slideT <= 0) spread *= 0.7;
    if (adsT > 0.5) spread *= w.pellets > 1 ? 0.85 : 0.45;
  }
  const hits = [], ends = [];
  const muzzle = camera.position.clone().addScaledVector(right, 0.18).addScaledVector(up, -0.12).addScaledVector(fwd, 0.6);
  for (let i = 0; i < w.pellets; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * spread;
    const d = fwd.clone().addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
    const res = castRay(o, [d.x, d.y, d.z], w.range, w.melee ? 0.25 : 0);
    const end = camera.position.clone().addScaledVector(d, res.t);
    if (res.hit) { hits.push(res.hit); puff(end, 0xb01818, 0.5); }
    else if (res.wall) {
      const metal = res.box && res.box.kind === 'metal';
      puff(end, metal ? 0xffc46b : 0xb8b0a0, metal ? 0.4 : 0.6);
      if (res.box && res.box.kind !== 'neon' && !w.melee) decals.add(end, boxNormal(res.box, end));
    }
    if (!w.melee) { ends.push([+end.x.toFixed(2), +end.y.toFixed(2), +end.z.toFixed(2)]); tracer(muzzle, end); }
  }
  send({ t: 'shoot', weapon: me.weapon, hits, ends });
  if (w.melee) { stabT = 0.25; SFX.playEmpty(); }
  else {
    SFX.playShot(w.type, 1);
    viewModel.flash.visible = true;
    viewModel.flash.rotation.z = Math.random() * Math.PI;
    flashUntil = t + 0.05;
    flashLight.position.copy(muzzle);
    flashLight.intensity = 6;
    kick = Math.min(0.12, kick + Math.min(0.09, 0.02 + w.recoil * 1.2));
    me.pitch = Math.min(1.5, me.pitch + w.recoil * (adsT > 0.5 ? 0.6 : 1));
    me.yaw += (Math.random() - 0.5) * w.recoil * 0.5;
    if (me.ammo[me.weapon] === 0) setTimeout(startReload, 200);
  }
}

// ---------- effects ----------
const fx = [];
const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffe2a0, transparent: true, opacity: 0.85 });
const tracerGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 4);
tracerGeo.translate(0, 0.5, 0);
tracerGeo.rotateX(Math.PI / 2);
function tracer(from, to) {
  const len = from.distanceTo(to);
  if (len < 0.5) return;
  const m = new THREE.Mesh(tracerGeo, tracerMat.clone());
  m.position.copy(from);
  m.lookAt(to);
  m.scale.set(1, 1, len);
  scene.add(m);
  fx.push({ obj: m, life: 0.07, max: 0.07, kind: 'tracer' });
}
const puffTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
function puff(pos, color, size) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffTex, color, transparent: true, depthWrite: false }));
  s.position.copy(pos);
  s.scale.setScalar(size * 0.3);
  scene.add(s);
  fx.push({ obj: s, life: 0.4, max: 0.4, kind: 'puff', size });
}
function updateFx(dt) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i];
    f.life -= dt;
    const k = Math.max(0, f.life / f.max);
    f.obj.material.opacity = k * (f.kind === 'tracer' ? 0.85 : 0.8);
    if (f.kind === 'puff') f.obj.scale.setScalar(f.size * (0.3 + (1 - k) * 0.7));
    if (f.life <= 0) { scene.remove(f.obj); f.obj.material.dispose(); fx.splice(i, 1); }
  }
}
function onRemoteShot(m) {
  const av = avatars.get(m.id) || backupAvatars.get(m.id);
  if (!av) return;
  if (WEAPONS[m.w] && WEAPONS[m.w].melee) { av.attack(); return; }
  const from = av.muzzleWorld;
  for (const e of m.ends) tracer(from, new THREE.Vector3(e[0], e[1], e[2]));
  SFX.playShot(WEAPONS[m.w] ? WEAPONS[m.w].type : 'ar', 1 / (1 + Math.hypot(av.display.x - me.x, av.display.z - me.z) / 10));
}
let hitTimer = 0, hurtT = 0, healT = 0;
function onHit(m) {
  const hm = $('hitmarker');
  hm.className = m.head ? 'head' : '';
  hm.style.opacity = 1;
  hitTimer = m.kill ? 0.35 : 0.15;
  if (m.kill) SFX.playKill(); else SFX.playHit(m.head);
}

// ---------- enemy markers (drone, camera sensor, night vision) ----------
const markTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#ff2b2b'; g.strokeStyle = '#fff'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(32, 58); g.lineTo(8, 14); g.lineTo(56, 14); g.closePath(); g.fill(); g.stroke();
  return new THREE.CanvasTexture(c);
})();
function updateMarks(t) {
  const drone = t < markUntil, nv = t < nvUntil;
  const check = (av, enemy) => {
    let on = false;
    if (enemy && av.state && !av.state.dead) {
      const p = av.display;
      on = drone || (sensor && Math.hypot(p.x - sensor.x, p.z - sensor.z) < 20) || (nv && Math.hypot(p.x - me.x, p.z - me.z) < 45);
    }
    if (on && !av.mark) {
      av.mark = new THREE.Sprite(new THREE.SpriteMaterial({ map: markTex, depthTest: false, transparent: true }));
      av.mark.scale.set(0.45, 0.45, 1); av.mark.position.y = 2.55; av.mark.renderOrder = 999;
      av.root.add(av.mark);
    }
    if (av.mark) av.mark.visible = on;
  };
  for (const av of avatars.values()) check(av, av.state && isEnemyTeam(av.state.team) && snap && snap.mode !== 'horde');
  for (const av of backupAvatars.values()) check(av, av.state && av.state.o !== me.id && isEnemyTeam(av.state.team));
  for (const av of undeadAvatars.values()) check(av, av.state && av.state.o !== me.id && isEnemyTeam(av.state.team));
}

// ---------- HUD ----------
function addFeed(m) {
  const teams = snap && (MODES[snap.mode].teams && snap.mode !== 'infection');
  const col = t => (teams ? TEAM_TAG[t] : '#fff');
  const wn = m.w === 'undead' ? '☠ undead' : m.w === 'm67' ? '💣 grenade' : WEAPONS[m.w] ? WEAPONS[m.w].name : m.w;
  addFeedHtml(`<span style="color:${col(m.kt)}">${esc(m.killer)}</span><span class="w">[${wn}${m.head ? ' · headshot' : ''}]</span><span style="color:${col(m.vt)}">${esc(m.victim)}</span>`);
}
function addFeedText(t) { addFeedHtml(`<span style="color:#ccc">${esc(t)}</span>`); }
function addFeedHtml(h) {
  const d = document.createElement('div');
  d.innerHTML = h;
  $('feed').prepend(d);
  while ($('feed').children.length > 6) $('feed').lastChild.remove();
  setTimeout(() => d.remove(), 6000);
}
function showBanner(title, text) { banner = { until: nowS() + 4, title, text }; }
function renderWeaponList() {
  $('weapons').innerHTML = me.weapons.map((w, i) => `<div class="${w === me.weapon ? 'on' : ''}">${i + 1} ${WEAPONS[w].name}</div>`).join('');
}
const fmtTime = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const cache = {};
function setHTML(id, html) { if (cache[id] !== html) { $(id).innerHTML = html; cache[id] = html; } }

function updateHud(dt) {
  if (!snap) return;
  const w = WEAPONS[me.weapon];
  const mode = snap.mode;
  const mine = snap.players.find(p => p.id === me.id);
  const ranked = [...snap.players].sort((a, b) => mode === 'gungame' ? b.lvl - a.lvl || b.k - a.k : b.k - a.k);
  let top = `<span class="mode">${MODE_STYLE[mode][0]} ${MODES[mode].short}</span><span>${fmtTime(snap.timeLeft)}</span>`;
  if (mode === 'tdm' || mode === 'koth') {
    top += `<span class="red">RED ${snap.teamScore[0]}</span>–<span class="blue">${snap.teamScore[1]} BLUE</span><span class="${me.team ? 'blue' : 'red'}">(you: ${me.team ? 'Blue' : 'Red'})</span>`;
    if (mode === 'koth') top += `<span>Hill: ${['<span class="red">Red</span>', '<span class="blue">Blue</span>', 'Fighting!', 'Empty'][snap.hillTeam === -1 ? 3 : snap.hillTeam]}</span>`;
  } else if (mode === 'infection') {
    const inf = snap.players.filter(p => p.inf).length;
    top += `<span>Survivors ${snap.players.length - inf}</span><span class="green">Infected ${inf}</span><span class="${me.inf ? 'green' : ''}">(you: ${me.inf ? 'INFECTED' : 'survivor'})</span>`;
  } else if (mode === 'horde') {
    top += `<span class="green">Wave ${snap.wave}/${HORDE_WAVES}</span><span>${snap.waveIn ? 'Next wave in ' + snap.waveIn : snap.horde + ' undead left'}</span>`;
  } else if (ranked[0]) {
    const sc = p => mode === 'gungame' ? 'gun ' + (p.lvl + 1) + '/' + GUNGAME_ORDER.length : p.k;
    top += `<span>Leader: ${esc(ranked[0].name)} ${sc(ranked[0])}</span>${mine ? `<span>You: ${sc(mine)}</span>` : ''}`;
  }
  setHTML('topbar', top);

  const hpPct = Math.max(0, me.hp / me.mhp * 100);
  $('hpfill').style.width = hpPct + '%';
  $('hpfill').style.background = healT > 0 ? '#9dff4a' : hpPct > 40 ? 'linear-gradient(90deg,#3ddc84,#9dff4a)' : 'linear-gradient(90deg,#ff2b2b,#ff7b00)';
  healT = Math.max(0, healT - dt);
  setHTML('hptext', `${Math.max(0, me.hp)} / ${me.mhp} HP${mine && mine.sp ? ' · 🛡 protected' : ''}`);
  setHTML('ammo', w.melee ? '∞' : `${me.ammo[me.weapon]}<small> / ${me.oneshot && me.weapon === ONESHOT_GUN ? '∞' : w.mag}</small>`);
  setHTML('wname', w.name);
  setHTML('reloading', me.reloadUntil > 0 ? 'RELOADING…' : !w.melee && me.ammo[me.weapon] === 0 ? (me.oneshot ? 'NO BULLETS — USE THE KNIFE!' : 'PRESS R TO RELOAD') : '');
  setHTML('ggbar', mode === 'gungame' && mine ? `GUN ${mine.lvl + 1} / ${GUNGAME_ORDER.length}` : '');
  let ab = '';
  if (me.special && mine) {
    const cd = mine.cd, nm = EQUIPMENT[me.special].name;
    ab = cd > 0 ? `<span style="color:#aaa">[Q] ${nm}: ${cd}s</span>` : `<span style="color:#9dff4a">[Q] ${nm}: READY</span>`;
    if (me.special === 'equipment2') ab += `<br><span style="color:#ffe600">Next backup: Lv${Math.min(BACKUP.maxLevel, (mine.bl || 0) + 1)}</span>`;
    const t = nowS();
    if (t < focusUntil) ab += `<br><span style="color:#ff9f1a">🎯 +50% damage ${Math.ceil(focusUntil - t)}s</span>`;
    if (t < shieldUntil) ab += `<br><span style="color:#00c2ff">🛡 Shield ${Math.ceil(shieldUntil - t)}s</span>`;
  }
  setHTML('ability', ab);

  const scoped = w.type === 'sniper' && adsT > 0.85;
  $('scope').classList.toggle('hidden', !scoped);
  const ch = $('crosshair');
  ch.style.display = scoped || (adsT > 0.6 && !w.melee) ? 'none' : '';
  const gap = 5 + (w.spread + Math.min(1, Math.hypot(me.vx, me.vz) / 8.6) * 0.025 + (me.onGround ? 0 : 0.04)) * 380;
  const L = 8, T = 2, parts = ch.children;
  const set = (el, x, y, wd, ht) => { el.style.left = x + 'px'; el.style.top = y + 'px'; el.style.width = wd + 'px'; el.style.height = ht + 'px'; };
  set(parts[0], -gap - L, -T / 2, L, T); set(parts[1], gap, -T / 2, L, T);
  set(parts[2], -T / 2, -gap - L, T, L); set(parts[3], -T / 2, gap, T, L);

  hitTimer -= dt;
  if (hitTimer <= 0) $('hitmarker').style.opacity = 0;
  hurtT = Math.max(0, hurtT - dt);
  $('vignette').style.opacity = Math.max(hurtT, hpPct < 30 && me.alive ? 0.35 : 0);

  let center = '';
  if (snap.over) center = `<h2>🏆 ${esc(snap.winner)} wins!</h2><p>Next match in ${snap.nextIn}…</p>`;
  else if (!me.alive && me.joined && me.diedAt) {
    if (me.respawnIn < 0) center = `<h2>💀 You're down</h2><p>${mode === 'horde' ? 'You come back when this wave is cleared.' : esc(me.killer)}</p>`;
    else center = `<h2>Killed by ${esc(me.killer)}</h2><p>Respawning in ${Math.max(0, Math.ceil(me.respawnIn - (nowS() - me.diedAt)))}…</p>`;
  } else if (nowS() < banner.until) center = `<h2>${esc(banner.title)}</h2><p>${esc(banner.text)}</p>`;
  setHTML('center', center);

  const sb = $('scoreboard');
  if (keys.has('Tab')) {
    sb.classList.remove('hidden');
    const teams = MODES[mode].teams && mode !== 'infection';
    const row = p => `<tr class="${p.id === me.id ? 'me' : ''}"><td style="color:${p.inf ? '#9dff4a' : teams ? TEAM_TAG[p.team] : p.col}">${esc(p.name)}${p.bot ? ' <small style="color:#888">BOT</small>' : ''}</td><td>${mode === 'gungame' ? 'Gun ' + (p.lvl + 1) : p.inf ? 'Infected' : esc(p.set)}</td><td>${p.k}</td><td>${p.d}</td></tr>`;
    setHTML('scoreboard', `<h3>${MODE_STYLE[mode][0]} ${MODES[mode].name} · ${MAPS[snap.map].name}</h3><table><tr><th>Player</th><th>${mode === 'gungame' ? 'Level' : 'Gun set'}</th><th>Kills</th><th>Deaths</th></tr>${ranked.map(row).join('')}</table>`);
  } else sb.classList.add('hidden');
}

// ---------- menu ----------
let selMode = store.get('gns-mode', 'ffa'), selMap = store.get('gns-map', 'yard');
if (!MODES[selMode]) selMode = 'ffa';
if (!MAPS[selMap]) selMap = 'yard';
$('name').value = store.get('gns-name', '');
let roomCounts = {};

document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + b.dataset.tab));
}));

function renderModes() {
  $('modes').innerHTML = Object.entries(MODES).map(([k, m]) => {
    const [e, c1, c2] = MODE_STYLE[k];
    const n = Object.entries(roomCounts).filter(([key]) => key.startsWith(k + ':')).reduce((a, [, v]) => a + v, 0);
    return `<button class="pick ${k === selMode ? 'on' : ''}" data-mode="${k}" style="background:linear-gradient(135deg,${c1},${c2})">
      ${n ? `<span class="count">${n} playing</span>` : ''}<span class="emoji">${e}</span>${m.name}<small>${m.desc}</small></button>`;
  }).join('');
}
function renderMaps() {
  $('maps').innerHTML = Object.entries(MAPS).map(([k, m]) => {
    const n = roomCounts[`${selMode}:${k}`] || 0;
    return `<button class="pick ${k === selMap ? 'on' : ''}" data-map="${k}" style="background:linear-gradient(180deg,${m.theme.sky[0]},${m.theme.sky[1]} 55%,${m.theme.ground})">
      ${n ? `<span class="count">${n} playing</span>` : ''}${m.name}<small>${m.desc}</small></button>`;
  }).join('');
}
$('modes').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (!b) return; selMode = b.dataset.mode; store.set('gns-mode', selMode); renderModes(); renderMaps(); updatePlayButton(); });
$('maps').addEventListener('click', e => { const b = e.target.closest('[data-map]'); if (!b) return; selMap = b.dataset.map; store.set('gns-map', selMap); renderMaps(); updatePlayButton(); if (!me.joined) { buildMap(selMap); } });
async function refreshRooms() {
  try {
    const list = await (await fetch('/api/rooms')).json();
    roomCounts = {};
    for (const r of list) roomCounts[`${r.mode}:${r.map}`] = r.humans;
    renderModes(); renderMaps();
  } catch {}
}
setInterval(() => { if (!playing) refreshRooms(); }, 5000);

const setLine = s => `${WEAPONS[s.primary].name} · ${WEAPONS[s.secondary].name} · ${WEAPONS[s.blade].name} · ${EQUIPMENT[s.equipment].name} · ${OPERATORS[s.operator].name}`;
function renderEquipped() {
  const s = currentSet();
  $('equipped').innerHTML = `<span class="dot" style="background:${s.color}"></span><div class="info"><b>${esc(s.name)}</b><span>${setLine(s)}</span></div><button class="btn small" id="changeSet">Change</button>`;
  $('changeSet').onclick = () => document.querySelector('#tabs [data-tab="sets"]').click();
}
function updatePlayButton() {
  const inRoom = me.joined && room;
  const same = inRoom && room.mode === selMode && room.map === selMap;
  $('play').textContent = !inRoom ? 'PLAY ▶' : same ? 'RESUME ▶' : `SWITCH TO ${MODES[selMode].short} ▶`;
  $('rename').classList.toggle('hidden', !inRoom);
  $('leave').classList.toggle('hidden', !inRoom);
}
$('play').addEventListener('click', () => {
  SFX.initAudio();
  const name = $('name').value.trim();
  store.set('gns-name', name);
  if (!ws || ws.readyState !== 1) { $('msg').textContent = 'Still connecting… try again in a second.'; return; }
  const same = me.joined && room && room.mode === selMode && room.map === selMap;
  if (!same) {
    me.joined = false; me.alive = false;
    send({ t: 'join', name, mode: selMode, map: selMap, set: currentSet() });
  }
  startMusicIfSaved();
  hideMenu();
  if (isTouch) goFullscreen(); else lockPointer();
});
$('rename').addEventListener('click', () => {
  const name = $('name').value.trim();
  if (!name) { $('msg').textContent = 'Type a name first.'; return; }
  store.set('gns-name', name);
  send({ t: 'rename', name });
  $('msg').textContent = `Name changed to ${name}!`;
});
$('leave').addEventListener('click', () => { location.reload(); });
function showMenu() {
  playing = false;
  fireHeld = adsHeld = false;
  keys.clear();
  $('menu').classList.remove('hidden');
  $('hud').classList.add('hidden');
  document.body.classList.remove('ingame');
  if (isTouch) { $('touch').classList.add('hidden'); touchAds = false; document.querySelectorAll('#touch .on').forEach(b => b.classList.remove('on')); }
  updatePlayButton();
  refreshRooms();
  if (updateReady) applyUpdate();
}
function hideMenu() {
  playing = true;
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  if (isTouch) $('touch').classList.remove('hidden');
  document.body.classList.add('ingame');
  $('msg').textContent = '';
}

// ----- gun set builder (same sections as the G-NS Armory) -----
const SECTIONS = {
  primary:   { label: 'Primary',   list: PRIMARIES },
  secondary: { label: 'Secondary', list: SECONDARIES },
  blade:     { label: 'Blades',    list: BLADES },
  equipment: { label: 'Equipment', list: Object.keys(EQUIPMENT) },
  operator:  { label: 'Operators', list: Object.keys(OPERATORS) },
};
const TYPE_NAMES = { ar: 'Assault rifle', ak: 'AK rifle', battle: 'Battle rifle', sil: 'Silenced rifle', smg: 'SMG', shotgun: 'Pump shotgun', autoshot: 'Auto shotgun',
  lmg: 'Machine gun', dmr: 'Marksman rifle', sniper: 'Sniper rifle', pistol: 'Pistol', compact: 'Compact pistol', heavy: 'Heavy pistol', machpist: 'Machine pistol',
  deagle: 'Hand cannon', revolver: 'Revolver', magnum: 'Magnum revolver', blade: 'Blade' };
const itemName = (key, id) => key === 'equipment' ? EQUIPMENT[id].name : key === 'operator' ? OPERATORS[id].name : WEAPONS[id].name;
const draft = cleanSet({ name: '' });
let secKey = 'primary';
function renderBuilder() {
  $('secTabs').innerHTML = Object.entries(SECTIONS).map(([k, v]) =>
    `<button class="chip ${k === secKey ? 'on' : ''}" data-sec="${k}">${v.label} <small style="opacity:.7">${v.list.length}</small></button>`).join('');
  const q = $('itemSearch').value.toLowerCase().trim();
  const items = SECTIONS[secKey].list.filter(id => itemName(secKey, id).toLowerCase().includes(q) ||
    (WEAPONS[id] && TYPE_NAMES[WEAPONS[id].type].toLowerCase().includes(q)));
  $('itemList').innerHTML = items.length ? items.map(id => {
    const sub = WEAPONS[id] ? TYPE_NAMES[WEAPONS[id].type] : secKey === 'equipment' ? `Q · ${EQUIPMENT[id].cooldown}s` : (OPERATORS[id].woman ? 'Woman' : 'Man');
    return `<button class="item ${draft[secKey] === id ? 'on' : ''}" data-id="${id}"><b>${esc(itemName(secKey, id))}</b><span>${sub}</span></button>`;
  }).join('') : '<div style="opacity:.7;padding:8px">Nothing found.</div>';
  $('picked').innerHTML = Object.keys(SECTIONS).map(k =>
    `<span class="pick-${k === secKey ? 'on' : 'off'}" data-sec="${k}"><small>${SECTIONS[k].label}</small>${esc(itemName(k, draft[k]))}</span>`).join('');
  $('pColor').innerHTML = COLORS.map(v => `<button class="swatch ${draft.color === v ? 'on' : ''}" data-v="${v}" style="background:${v}"></button>`).join('');
  renderInfo();
}
function bar(label, v, txt) {
  return `<div class="stat"><span>${label}</span><i><b style="width:${Math.max(4, Math.min(100, v * 100))}%"></b></i><em>${txt}</em></div>`;
}
function renderInfo() {
  const id = draft[secKey];
  let html = `<h4>${esc(itemName(secKey, id))}</h4>`;
  const w = WEAPONS[id];
  if (w && secKey !== 'equipment' && secKey !== 'operator') {
    const dmg = w.damage * w.pellets;
    html += `<div class="sub">${TYPE_NAMES[w.type]}</div>` +
      bar('Damage', dmg / 330, Math.round(dmg)) +
      (w.melee ? bar('Speed', 0.25 / w.fireDelay, (1 / w.fireDelay).toFixed(1) + '/s') + bar('Reach', w.range / 3, w.range + 'm')
        : bar('Fire rate', 0.045 / w.fireDelay, Math.round(60 / w.fireDelay) + ' rpm') + bar('Range', w.range / 250, w.range + 'm') + bar('Magazine', w.mag / 100, w.mag)) +
      bar('Mobility', (w.speed - 0.8) / 0.35, Math.round(w.speed * 100) + '%');
  } else if (secKey === 'equipment') {
    html += `<div class="sub">Press Q · cooldown ${EQUIPMENT[id].cooldown}s</div><p>${EQUIPMENT[id].desc}</p>`;
    if (id === 'equipment2') html += `<p style="font-size:12px;opacity:.85">Lv1: ${levelText(1)}<br>Lv5: ${levelText(5)}</p>`;
  } else {
    html += `<div class="sub">Operator outfit${draft.equipment === 'equipment2' ? ' · your backup squad wears it too' : ''}</div>`;
  }
  $('itemInfo').innerHTML = html;
  showPreview(secKey, id);
}
$('secTabs').addEventListener('click', e => { const b = e.target.closest('[data-sec]'); if (!b) return; secKey = b.dataset.sec; $('itemSearch').value = ''; renderBuilder(); });
$('picked').addEventListener('click', e => { const b = e.target.closest('[data-sec]'); if (!b) return; secKey = b.dataset.sec; $('itemSearch').value = ''; renderBuilder(); });
$('itemSearch').addEventListener('input', renderBuilder);
$('itemList').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (!b) return; draft[secKey] = b.dataset.id; renderBuilder(); });
$('pColor').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; draft.color = b.dataset.v; renderBuilder(); });

// 3D preview of the picked item
let pv = null;
function showPreview(key, id) {
  if (!pv) {
    const c = $('preview');
    const r = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.4));
    const dl = new THREE.DirectionalLight(0xffffff, 3); dl.position.set(2, 3, 4); sc.add(dl);
    const cam = new THREE.PerspectiveCamera(32, 2, 0.01, 50);
    const pivot = new THREE.Group(); sc.add(pivot);
    pv = { r, sc, cam, pivot, obj: null, key: '' };
    const loop = () => {
      requestAnimationFrame(loop);
      if (document.getElementById('tab-sets').classList.contains('hidden') || !playingMenuVisible()) return;
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== Math.floor(w * r.getPixelRatio())) { r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
      pivot.rotation.y += 0.012;
      r.render(sc, cam);
    };
    loop();
  }
  if (pv.key === key + id) return;
  pv.key = key + id;
  if (pv.obj) pv.pivot.remove(pv.obj);
  let obj;
  if (WEAPONS[id] && key !== 'equipment' && key !== 'operator') { obj = buildGun(id); obj.rotation.y = Math.PI / 2; }
  else obj = buildModel(id);
  const wrap = new THREE.Group(); wrap.add(obj);
  const b = new THREE.Box3().setFromObject(wrap), size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3());
  obj.position.sub(center);
  const big = Math.max(size.x, size.y, size.z) || 1;
  pv.obj = wrap;
  pv.pivot.add(wrap);
  pv.cam.position.set(0, big * 0.35, big * 1.9);
  pv.cam.lookAt(0, 0, 0);
}
const playingMenuVisible = () => !$('menu').classList.contains('hidden');

function renderMySets() {
  $('mySets').innerHTML = mySets.map((s, i) => `<div class="setrow ${i === equipped ? 'on' : ''}">
    <span class="dot" style="background:${s.color}"></span><div class="info"><b>${esc(s.name)}</b><span>${setLine(s)}</span></div>
    <button class="btn small go" data-eq="${i}">${i === equipped ? 'Equipped' : 'Equip'}</button>
    <button class="btn small" data-edit="${i}">Edit</button>
    <button class="btn small red" data-del="${i}">✕</button></div>`).join('');
}
$('mySets').addEventListener('click', e => {
  const t = e.target;
  if (t.dataset.eq !== undefined) equipSet(+t.dataset.eq);
  if (t.dataset.edit !== undefined) { Object.assign(draft, mySets[+t.dataset.edit]); $('setName').value = draft.name; renderBuilder(); $('setMsg').textContent = 'Editing — save to add it as a new set.'; document.getElementById('setName').scrollIntoView({ behavior: 'smooth' }); }
  if (t.dataset.del !== undefined) {
    if (mySets.length <= 1) { $('setMsg').textContent = 'You need at least one set.'; return; }
    const i = +t.dataset.del;
    mySets.splice(i, 1);
    if (equipped >= mySets.length || equipped === i) equipped = 0;
    saveSets(); renderMySets(); renderEquipped();
  }
});
function equipSet(i) {
  equipped = i;
  saveSets(); renderMySets(); renderEquipped();
  if (me.joined) { send({ t: 'set', set: currentSet() }); $('setMsg').textContent = 'Equipped! It starts when you respawn.'; }
  else $('setMsg').textContent = `Equipped "${currentSet().name}"!`;
}
$('saveSet').addEventListener('click', async () => {
  draft.name = $('setName').value.trim() || `${WEAPONS[draft.primary].name} ${OPERATORS[draft.operator].name.split(' ')[0]}`;
  const set = cleanSet(draft);
  mySets.push(set);
  equipped = mySets.length - 1;
  saveSets(); renderMySets(); renderEquipped();
  if (me.joined) send({ t: 'set', set });
  $('setMsg').textContent = `Saved and equipped "${set.name}"!`;
  if ($('share').checked) {
    try {
      const r = await fetch('/api/sets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ set, author: $('name').value || 'Player' }) });
      $('setMsg').textContent += r.ok ? ' Shared — others can search for it.' : ' (Sharing failed, try later.)';
    } catch { $('setMsg').textContent += ' (Sharing failed.)'; }
  }
});
$('newSet').addEventListener('click', () => { Object.assign(draft, cleanSet({ name: '' })); $('setName').value = ''; renderBuilder(); $('setMsg').textContent = ''; });
let lastResults = [];
$('searchBtn').addEventListener('click', async () => {
  $('results').innerHTML = 'Searching…';
  try {
    lastResults = await (await fetch('/api/sets?q=' + encodeURIComponent($('searchBox').value))).json();
    $('results').innerHTML = lastResults.length ? lastResults.map((s, i) => `<div class="setrow"><span class="dot" style="background:${s.color}"></span>
      <div class="info"><b>${esc(s.name)}</b><span>${setLine(s)} · by ${esc(s.author)}</span></div>
      <button class="btn small go" data-add="${i}">+ Add & equip</button></div>`).join('') : '<div style="opacity:.8">No sets found. Build one and share it!</div>';
  } catch { $('results').textContent = 'Search failed. Try again.'; }
});
$('results').addEventListener('click', e => {
  const i = e.target.dataset.add;
  if (i === undefined) return;
  mySets.push(cleanSet(lastResults[+i]));
  equipSet(mySets.length - 1);
  $('setMsg').textContent = `Added "${lastResults[+i].name}" to your sets!`;
  document.querySelector('#tabs [data-tab="sets"]').click();
});

// ----- settings -----
function renderSettings() {
  $('sens').value = settings.sens; $('sensV').textContent = (+settings.sens).toFixed(2);
  $('fovS').value = settings.fov; $('fovV').textContent = settings.fov;
  $('vol').value = settings.vol; $('volV').textContent = Math.round(settings.vol * 100) + '%';
  const lm = loadedModels();
  $('modelsInfo').textContent = lm.length ? lm.join(', ') : 'None yet — put .glb files in public/models/guns/ (rifle.glb, sniper.glb, …).';
}
for (const [id, key] of [['sens', 'sens'], ['fovS', 'fov'], ['vol', 'vol']]) {
  $(id).addEventListener('input', () => {
    settings[key] = +$(id).value;
    store.set('gns-settings', settings);
    SFX.setVolume(settings.vol);
    renderSettings();
  });
}

// ----- music (YouTube) -----
function ytId(link) {
  const m = String(link).match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/);
  return m ? m[1] : (/^[\w-]{11}$/.test(link) ? link : null);
}
let musicOn = false;
function playMusic(link) {
  const id = ytId(link);
  if (!id) { $('ytMsg').textContent = "That doesn't look like a YouTube link."; return false; }
  store.set('gns-music', link);
  const box = $('ytbox');
  box.innerHTML = `<iframe src="https://www.youtube.com/embed/${id}?autoplay=1&loop=1&playlist=${id}" allow="autoplay; encrypted-media" title="Music"></iframe>`;
  box.classList.remove('hidden');
  box.classList.toggle('mini', !$('ytShow').checked);
  musicOn = true;
  $('ytMsg').textContent = '🎵 Playing! It keeps playing during the game.';
  return true;
}
function startMusicIfSaved() { const l = store.get('gns-music', ''); if (l && !musicOn) playMusic(l); }
$('ytLink').value = store.get('gns-music', '');
$('ytPlay').addEventListener('click', () => playMusic($('ytLink').value.trim()));
$('ytStop').addEventListener('click', () => { $('ytbox').innerHTML = ''; $('ytbox').classList.add('hidden'); musicOn = false; $('ytMsg').textContent = 'Stopped.'; });
$('ytShow').addEventListener('change', () => $('ytbox').classList.toggle('mini', !$('ytShow').checked));

$('deviceInfo').textContent = `Detected: ${DEVICE_ICON[detectedDevice]} · Using: ${DEVICE_ICON[deviceMode]} controls`;
$('deviceSel').value = settings.device;
$('gfxSel').value = settings.gfx;
$('gfxInfo').textContent = `Now using: ${quality.toUpperCase()}`;
$('gfxSel').addEventListener('change', () => { settings.gfx = $('gfxSel').value; store.set('gns-settings', settings); location.reload(); });
$('deviceSel').addEventListener('change', () => { settings.device = $('deviceSel').value; store.set('gns-settings', settings); location.reload(); });
// ----- auto-updater: when a new version is online, the app updates by itself -----
let myVersion = null, updateReady = false;
async function checkForUpdate() {
  try {
    const { v } = await (await fetch('/api/version', { cache: 'no-store' })).json();
    if (!myVersion) { myVersion = v; return; }
    if (v !== myVersion && !updateReady) {
      updateReady = true;
      if (!playing) applyUpdate();
      else addFeedText('🔄 A new version of Gun Bloodshot is ready — it installs when you open the menu.');
    }
  } catch {}
}
async function applyUpdate() {
  $('updating').classList.remove('hidden');
  setTimeout(() => location.reload(), 2500);   // reload even if cleaning up below gets stuck
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.update().catch(() => {});
    for (const k of await caches.keys()) await caches.delete(k);
  } catch {}
  setTimeout(() => location.reload(), 600);
}
checkForUpdate();
setInterval(checkForUpdate, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });

// ----- install as an app (phones and computers) -----
let installEvt = null;
const standalone = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('installBtn').classList.remove('hidden'); });
addEventListener('appinstalled', () => { $('installBtn').classList.add('hidden'); $('appAd').classList.add('hidden'); $('msg').textContent = 'Installed! Open Gun Bloodshot from your home screen / desktop.'; });
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
if (!standalone && ios) $('installBtn').classList.remove('hidden');
if (standalone) $('appAd').classList.add('hidden');
$('adInstall').addEventListener('click', () => $('installBtn').click());
$('installBtn').addEventListener('click', async () => {
  if (installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; return; }
  $('installText').innerHTML = ios
    ? 'On iPhone / iPad: tap the <b>Share</b> button <b>⬆</b> in Safari, then <b>Add to Home Screen</b>.'
    : 'In Chrome or Edge: open the browser menu <b>⋮</b> and choose <b>Install Gun Bloodshot</b> (or <b>Add to Home screen</b> on a phone).';
  $('installHelp').classList.remove('hidden');
});
renderModes(); renderMaps(); renderEquipped(); renderBuilder(); renderMySets(); renderSettings(); updatePlayButton(); refreshRooms();

// ---------- main loop ----------
let last = performance.now(), sendAcc = 0, menuSpin = 0;
function frame(nowMs) {
  const dt = Math.min((nowMs - last) / 1000, 0.05);
  last = nowMs;
  const t = nowS();

  if (me.alive && playing) updateMovement(dt);
  else if (me.alive) { me.vx = me.vz = 0; const s = Math.ceil(dt / (1 / 120)); for (let i = 0; i < s; i++) moveBody(me, dt / s, mapBoxes); }
  if (me.reloadUntil > 0 && t >= me.reloadUntil) { me.ammo[me.weapon] = WEAPONS[me.weapon].mag; me.reloadUntil = 0; }
  if (fireHeld || firePressed) tryFire();
  if (!fireHeld) firePressed = false;

  const w = WEAPONS[me.weapon];
  const ads = adsHeld && me.alive && playing && !w.melee && me.reloadUntil === 0;
  adsT += ((ads ? 1 : 0) - adsT) * Math.min(1, dt * 14);
  const speed = Math.hypot(me.vx, me.vz);
  if (!me.joined) {
    // menu: slow camera flight around the map
    menuSpin += dt * 0.06;
    camera.position.set(Math.sin(menuSpin) * 34, 14, Math.cos(menuSpin) * 34);
    camera.rotation.set(-0.32, menuSpin, 0);
  } else {
    const targetEye = me.alive ? (me.crouch ? 1.12 : 1.62) : 0.35;
    me.eyeH += (targetEye - me.eyeH) * Math.min(1, dt * (me.alive ? 12 : 3));
    const prevPhase = bobPhase;
    if (me.onGround && speed > 0.5 && me.slideT <= 0) bobPhase += dt * speed * 1.15;
    if (Math.floor(prevPhase / Math.PI) !== Math.floor(bobPhase / Math.PI) && me.onGround) SFX.playStep(me.sprinting ? 1.2 : me.crouch ? 0.4 : 0.8);
    const bobAmt = me.onGround && me.slideT <= 0 ? Math.min(1, speed / 6) * (1 - adsT * 0.8) : 0;
    landDip *= Math.exp(-dt * 10);
    camera.position.set(me.x + Math.cos(bobPhase) * 0.02 * bobAmt * Math.cos(me.yaw), me.y + me.eyeH + Math.sin(bobPhase * 2) * 0.04 * bobAmt - landDip, me.z - Math.cos(bobPhase) * 0.02 * bobAmt * Math.sin(me.yaw));
    const roll = me.slideT > 0 ? 0.07 : !me.alive ? 0.4 : strafeTilt;
    camera.rotation.set(me.pitch, me.yaw, roll);
  }
  const targetFov = settings.fov / (adsT > 0.01 ? 1 + (w.zoom - 1) * adsT : 1) + (me.sprinting && speed > 6 ? 7 : 0) + (me.slideT > 0 || false ? 10 : 0);
  fov += (targetFov - fov) * Math.min(1, dt * 10);
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

  // first-person weapon pose
  const bobAmt = me.onGround && me.slideT <= 0 ? Math.min(1, speed / 6) * (1 - adsT * 0.8) : 0;
  kick *= Math.exp(-dt * 12);
  swayX *= Math.exp(-dt * 8); swayY *= Math.exp(-dt * 8);
  switchT = Math.max(0, switchT - dt);
  stabT = Math.max(0, stabT - dt);
  const melee = w.melee;
  const hip = melee ? [0.24, -0.24, -0.4] : [0.17, -0.19, -0.48];
  const aim = [0, -viewModel.sight, -0.3];
  const h = viewModel.holder;
  const sprintPose = me.sprinting && speed > 6 ? 1 : 0;
  h.position.set(
    hip[0] + (aim[0] - hip[0]) * adsT + swayX + Math.cos(bobPhase) * 0.012 * bobAmt - sprintPose * 0.04,
    hip[1] + (aim[1] - hip[1]) * adsT + swayY + Math.abs(Math.sin(bobPhase)) * 0.012 * bobAmt - switchT * 0.6 - sprintPose * 0.03 + (me.onGround ? 0 : 0.02),
    hip[2] + (aim[2] - hip[2]) * adsT + kick * 0.6 - Math.sin(stabT / 0.25 * Math.PI) * 0.25,
  );
  const reloadP = me.reloadUntil > 0 ? 1 - (me.reloadUntil - t) / w.reload : 0;
  h.rotation.set(kick * 1.2 - Math.sin(reloadP * Math.PI) * 0.7, sprintPose * 0.6 + (w.melee ? 0.3 : 0.1 * (1 - adsT)), sprintPose * 0.3 + Math.sin(reloadP * Math.PI) * 0.4);
  viewModel.root.visible = me.alive && me.joined && !(w.type === 'sniper' && adsT > 0.85);
  if (t > flashUntil) { viewModel.flash.visible = false; flashLight.intensity = 0; }
  vmCamera.fov = 70 - adsT * 12;
  vmCamera.updateProjectionMatrix();

  for (const av of avatars.values()) if (av.state) av.update(dt, av.state);
  for (const av of undeadAvatars.values()) {
    if (!av.state) continue;
    av.update(dt, av.state);
    av.root.position.y -= (1 - av.state.rise) * 1.7;
  }
  for (const av of backupAvatars.values()) if (av.state) av.update(dt, av.state);
  for (const g of grenadeMeshes.values()) if (g.userData.target) { g.position.lerp(g.userData.target, Math.min(1, dt * 15)); g.rotation.x += dt * 8; }
  updateMarks(t);
  if (shake > 0) { camera.position.x += (Math.random() - 0.5) * shake; camera.position.y += (Math.random() - 0.5) * shake; shake = Math.max(0, shake - dt * 1.2); }
  if (sensor && t > sensor.until) { sensor = null; sensorMesh.visible = false; }
  blindT = Math.max(0, blindT - dt);
  $('blindfx').style.opacity = Math.min(1, blindT / Math.max(0.5, blindMax) * 1.6);
  const nv = t < nvUntil;
  canvas.style.filter = nv ? 'brightness(1.7) saturate(0.2) sepia(1) hue-rotate(60deg) saturate(3)' : '';
  $('shieldfx').style.opacity = t < shieldUntil ? 1 : 0;
  if (hillMesh && hillMesh.visible) hillMesh.material.opacity = 0.18 + Math.sin(t * 3) * 0.06;
  updateFx(dt);

  sendAcc += dt;
  if (sendAcc >= 0.05 && me.alive && me.joined) {
    sendAcc = 0;
    send({ t: 'pos', seq: me.seq, x: +me.x.toFixed(3), y: +me.y.toFixed(3), z: +me.z.toFixed(3), yaw: +me.yaw.toFixed(3), pitch: +me.pitch.toFixed(3), c: me.crouch ? 1 : 0, s: me.slideT > 0 ? 1 : 0, a: me.onGround ? 0 : 1 });
  }
  if (playing) updateHud(dt);
  weather.update(dt, camera.position);
  viewModel.root.visible = viewModel.root.visible && me.joined;
  if (post) post.render();
  else {
    renderer.clear();
    renderer.render(scene, camera);
    renderer.clearDepth();
    if (me.joined) renderer.render(vmScene, vmCamera);
  }
  requestAnimationFrame(frame);
}
renderWeaponList();
requestAnimationFrame(frame);
window.__gns = { me, get snap() { return snap; }, avatars, undeadAvatars, camera, decals, quality, fire: () => { firePressed = true; tryFire(); } };
