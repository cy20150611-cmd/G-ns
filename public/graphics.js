// Gun Bloodshot graphics: photo-scanned PBR textures (Poly Haven, CC0), real skies with matching sun,
// bloom / ambient-occlusion post effects, bullet-hole decals and weather particles.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';

// ---------- graphics quality ----------
// low  = phones: smaller textures, no post effects
// high = computers: full textures, glow (bloom), anti-aliasing
// ultra = high + ambient occlusion, sharper shadows and textures
export function pickQuality(setting, isPhone) {
  if (setting === 'low' || setting === 'high' || setting === 'ultra') return setting;
  return isPhone ? 'low' : 'high';
}

let manifest = null;
export async function loadManifest() {
  if (manifest) return manifest;
  try { manifest = await (await fetch('/textures/manifest.json')).json(); } catch { manifest = { textures: {}, skies: {} }; }
  return manifest;
}

// ---------- which texture goes on which surface ----------
const MAP_GROUND = { yard: ['rocky_terrain_02', 9, 1], desert: ['sand_01', 3.5, 1.55], neon: ['asphalt_02', 5, 1], snow: ['snow_02', 3.5, 1.45] };
const DESERT_HOUSE = ['#d8a86a', '#c98b55', '#e6c08a', '#a8784a', '#c99a62'];
// returns { id, gray (use the black-and-white version and tint it), tint, strength, tile (meters per texture repeat), metal }
export function surfaceFor(b, mapId) {
  const c = (b.c || '').toLowerCase();
  const container = b.kind === 'metal' && b.h > 2.4 && b.h < 2.8 && (Math.abs(b.w - 6) < 0.01 || Math.abs(b.d - 6) < 0.01 || Math.abs(b.w - 2.5) < 0.01);
  switch (b.kind) {
    case 'ground': { const [id, tile, boost] = MAP_GROUND[mapId] || MAP_GROUND.yard; return { id, tile, boost }; }
    case 'crate': return { id: 'wood_planks', tile: 1.5, perFace: true };
    case 'metal':
      if (container) return { id: 'container_side', gray: true, tint: c, strength: 1, tile: 2.6, metal: true };
      if (mapId === 'neon' && c === '#3a3458') return { id: 'corrugated_iron_02', gray: true, tint: c, strength: 1, tile: 2.7, metal: true };
      if (mapId === 'neon') return { id: 'painted_metal_shutter', gray: true, tint: c, strength: 1, tile: 2, metal: true };
      return { id: 'corrugated_iron_02', gray: true, tint: c, strength: 1, tile: 2.7, metal: true };
    case 'brick':
      if (mapId === 'yard' && c === '#b8ab93') return { id: 'white_sandstone_bricks', tile: 2 };
      if (mapId === 'yard') return { id: 'brick_wall_02', tile: 2 };
      if (mapId === 'desert') return { id: 'white_sandstone_bricks', tile: 2.2, boost: 1.1 };
      if (mapId === 'snow') return { id: 'sandstone_blocks_05', gray: true, tint: c, strength: 0.85, tile: 3 };
      return { id: 'brick_wall_02', tile: 2 };
    case 'concrete':
      if (mapId === 'desert' && DESERT_HOUSE.includes(c)) return { id: 'sandstone_blocks_05', tint: c, strength: 0.35, tile: 3, boost: 1.1 };
      if (mapId === 'desert') return { id: 'clay_plaster', gray: true, tint: c, strength: 1, tile: 2 };
      if (mapId === 'neon') return { id: 'concrete_wall_008', gray: true, tint: c, strength: 1, tile: 2.7 };
      if (mapId === 'snow') return { id: 'sandstone_blocks_05', gray: true, tint: c, strength: 0.9, tile: 3 };
      return { id: 'concrete_wall_008', tile: 2.7 };
  }
  return null;   // neon strips, ice, leaves keep their own look
}

// ---------- texture loading ----------
const loader = new THREE.TextureLoader();
const texCache = new Map();
function loadTex(url, srgb, aniso) {
  if (texCache.has(url)) return texCache.get(url);
  const p = new Promise(resolve => {
    loader.load(url, t => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = aniso;
      resolve(t);
    }, undefined, () => resolve(null));
  });
  texCache.set(url, p);
  return p;
}
export async function loadSurface(surf, quality, aniso) {
  const res = quality === 'low' ? '512' : '1k';
  const base = `/textures/${surf.id}/`;
  const [map, normalMap, arm] = await Promise.all([
    loadTex(`${base}${surf.gray ? 'gray' : 'diff'}_${res}.jpg`, true, aniso),
    loadTex(`${base}nor_${res}.jpg`, false, aniso),
    loadTex(`${base}arm_${res}.jpg`, false, aniso),
  ]);
  return { map, normalMap, arm };
}

// material color that makes the texture's average come out as the wanted color
export function tintColor(surf) {
  const out = new THREE.Color(1, 1, 1).multiplyScalar(surf.boost || 1);
  if (!surf.tint || !manifest) return out;
  const info = manifest.textures[surf.id];
  if (!info) return out;
  const want = new THREE.Color(surf.tint);     // converted to linear by three.js
  const avg = surf.gray ? [info.grayAvg, info.grayAvg, info.grayAvg] : info.avg;
  const k = surf.strength ?? 1;
  out.setRGB(
    Math.min(4, 1 + (want.r / Math.max(avg[0], 0.01) - 1) * k),
    Math.min(4, 1 + (want.g / Math.max(avg[1], 0.01) - 1) * k),
    Math.min(4, 1 + (want.b / Math.max(avg[2], 0.01) - 1) * k)).multiplyScalar(surf.boost || 1);
  return out;
}

// ---------- skies ----------
export function loadSky(mapId, quality) {
  return new Promise(resolve => {
    loader.load(`/skies/${mapId}_${quality === 'low' ? '1k' : '2k'}.jpg`, t => {
      t.mapping = THREE.EquirectangularReflectionMapping;
      t.colorSpace = THREE.SRGBColorSpace;
      resolve(t);
    }, undefined, () => resolve(null));
  });
}

// ---------- post effects ----------
export function createComposer(renderer, scene, camera, vmScene, vmCamera, quality) {
  if (quality === 'low') return null;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  let ao = null;
  if (quality === 'ultra') {
    ao = new GTAOPass(scene, camera, size.x, size.y);
    ao.output = GTAOPass.OUTPUT.Default;
    ao.blendIntensity = 1;
    ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1, samples: 12 });
    composer.addPass(ao);
  }
  const vm = new RenderPass(vmScene, vmCamera);
  vm.clear = false;
  vm.clearDepth = true;
  composer.addPass(vm);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.3, 0.45, 0.88);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  return {
    composer, bloom, ao,
    render() { composer.render(); },
    setSize(w, h) { composer.setSize(w, h); },
    setBloom(strength, threshold) { bloom.strength = strength; bloom.threshold = threshold; },
  };
}

// ---------- bullet holes ----------
const holeTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const rg = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  rg.addColorStop(0, 'rgba(5,5,5,1)'); rg.addColorStop(0.28, 'rgba(15,12,10,.95)');
  rg.addColorStop(0.45, 'rgba(40,35,30,.55)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
  g.strokeStyle = 'rgba(20,18,15,.6)'; g.lineWidth = 1.2;
  for (let i = 0; i < 7; i++) {   // little cracks
    const a = Math.random() * Math.PI * 2, r1 = 8, r2 = 14 + Math.random() * 14;
    g.beginPath(); g.moveTo(32 + Math.cos(a) * r1, 32 + Math.sin(a) * r1); g.lineTo(32 + Math.cos(a) * r2, 32 + Math.sin(a) * r2); g.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const holeMat = new THREE.MeshStandardMaterial({ map: holeTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, roughness: 1 });
const holeGeo = new THREE.PlaneGeometry(0.11, 0.11);
export class Decals {
  constructor(scene, max = 90) { this.scene = scene; this.max = max; this.list = []; }
  add(point, normal) {
    const m = new THREE.Mesh(holeGeo, holeMat);
    m.position.copy(point).addScaledVector(normal, 0.006);
    m.lookAt(point.clone().add(normal));
    m.rotateZ(Math.random() * Math.PI * 2);
    m.scale.setScalar(0.8 + Math.random() * 0.5);
    this.scene.add(m);
    this.list.push(m);
    if (this.list.length > this.max) this.scene.remove(this.list.shift());
  }
  clear() { for (const m of this.list) this.scene.remove(m); this.list = []; }
}

// ---------- weather / ambient particles ----------
const WEATHER = {
  yard:   { count: 260, color: 0xfff6d0, size: 0.05, fall: 0.05, drift: 0.25, opacity: 0.55, additive: false },
  desert: { count: 520, color: 0xffd9a0, size: 0.06, fall: 0.02, drift: 0.9, opacity: 0.5, additive: false },
  neon:   { count: 420, color: 0xff6bf0, size: 0.09, fall: -0.15, drift: 0.3, opacity: 0.9, additive: true, color2: 0x00f0ff },
  snow:   { count: 2600, color: 0xffffff, size: 0.09, fall: 1.4, drift: 0.6, opacity: 0.95, additive: false },
};
const dotTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d'); const rg = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.4, 'rgba(255,255,255,.8)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
})();
export class Weather {
  constructor(scene) { this.scene = scene; this.points = null; this.t = 0; }
  set(mapId, quality) {
    if (this.points) { this.scene.remove(this.points); this.points.geometry.dispose(); this.points = null; }
    const w = WEATHER[mapId];
    if (!w) return;
    this.cfg = w;
    const n = Math.round(w.count * (quality === 'low' ? 0.35 : quality === 'ultra' ? 1.4 : 1));
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const c1 = new THREE.Color(w.color), c2 = new THREE.Color(w.color2 ?? w.color);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 70; pos[i * 3 + 1] = Math.random() * 24; pos[i * 3 + 2] = (Math.random() - 0.5) * 70;
      const c = Math.random() < 0.5 ? c1 : c2;
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size: w.size, map: dotTex, vertexColors: true, transparent: true, opacity: w.opacity, depthWrite: false,
      blending: w.additive ? THREE.AdditiveBlending : THREE.NormalBlending, sizeAttenuation: true });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.seed = Array.from({ length: n }, () => Math.random() * 100);
    this.scene.add(this.points);
  }
  update(dt, center) {
    if (!this.points) return;
    this.t += dt;
    const w = this.cfg, p = this.points.geometry.attributes.position, a = p.array, n = p.count;
    for (let i = 0; i < n; i++) {
      const s = this.seed[i];
      let x = a[i * 3] + Math.sin(this.t * 0.7 + s) * w.drift * dt, y = a[i * 3 + 1] - w.fall * dt * (0.7 + (s % 1) * 0.6), z = a[i * 3 + 2] + Math.cos(this.t * 0.6 + s) * w.drift * dt;
      // keep the particles in a box around the player
      if (x - center.x > 35) x -= 70; else if (center.x - x > 35) x += 70;
      if (z - center.z > 35) z -= 70; else if (center.z - z > 35) z += 70;
      if (y < 0) y += 24; else if (y > 24) y -= 24;
      a[i * 3] = x; a[i * 3 + 1] = y; a[i * 3 + 2] = z;
    }
    p.needsUpdate = true;
  }
}
