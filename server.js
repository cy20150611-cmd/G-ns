// G-ns game server.
// Each game mode + map is its own room. Players move on their own computer (smooth feel);
// the server checks shots and runs health, kills, teams, modes, bots and the undead.
// It also stores the gun sets players build so everyone can search them.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const S = require('./public/shared.js');
const { MAX_HP, WEAPONS, PRIMARIES, SECONDARIES, BLADES, EQUIPMENT, OPERATORS, BACKUP, GRENADE, SUMMON, DEFAULT_SETS, cleanSet, ONESHOT_GUN,
  MODES, GUNGAME_ORDER, GUNGAME_KILLS_PER_LEVEL, HORDE_WAVES, MAPS, collides, moveBody } = S;

const PORT = process.env.PORT || 3000;
const TICK = 30;
const SEND_EVERY = 2;
const RESPAWN_TIME = 3;
const SPAWN_PROTECT = 3;
const MATCH_TIME = Number(process.env.MATCH_TIME) || 5 * 60;
const INTERMISSION = Number(process.env.INTERMISSION) || 10;
const ROOM_IDLE_CLOSE = 60;
const BOT_NAMES = ['Viper', 'Ghost', 'Rex', 'Nova', 'Blaze', 'Shadow', 'Tank', 'Hawk', 'Jinx', 'Raven', 'Bolt', 'Spike',
  'Frost', 'Ace', 'Duke', 'Echo', 'Fang', 'Gunner', 'Havoc', 'Iron', 'Kilo', 'Lynx', 'Moose', 'Ninja', 'Onyx', 'Pixel'];

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const r2 = v => Math.round(v * 100) / 100;
function cleanName(name) {
  const s = String(name || '').replace(/[^\w \-.]/g, '').trim().slice(0, 16);
  return s || 'Player';
}

// ---------- geometry ----------
function rayBox(o, d, b, maxT) {
  let tmin = 0, tmax = maxT;
  const mins = [b.x, b.y, b.z], maxs = [b.x + b.w, b.y + b.h, b.z + b.d];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < mins[i] || o[i] > maxs[i]) return Infinity;
    } else {
      let t1 = (mins[i] - o[i]) / d[i], t2 = (maxs[i] - o[i]) / d[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
      if (tmin > tmax) return Infinity;
    }
  }
  return tmin;
}
const eyeOf = e => [e.x, e.y + (e.crouch ? 1.1 : 1.6), e.z];
const chestOf = e => [e.x, e.y + (e.crouch ? 0.8 : 1.2), e.z];
const dist2d = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// ---------- navigation grid (one per map) ----------
const navCache = {};
function getNav(mapId) {
  if (navCache[mapId]) return navCache[mapId];
  const boxes = MAPS[mapId].boxes;
  const STEP = 2, MIN = -38, N = Math.floor((38 - MIN) / STEP) + 1;
  const free = new Uint8Array(N * N);
  const nodeXZ = i => [MIN + (i % N) * STEP, MIN + Math.floor(i / N) * STEP];
  for (let i = 0; i < free.length; i++) {
    const [x, z] = nodeXZ(i);
    free[i] = collides(boxes, x, 0.02, z, 0.5, 1.7) ? 0 : 1;
  }
  const freeNodes = [...free.keys()].filter(i => free[i]);
  // spawn points: open spots (not hugging walls)
  const open = freeNodes.filter(i => { const [x, z] = nodeXZ(i); return !collides(boxes, x, 0.02, z, 1.2, 1.8); });
  const toSpawn = i => { const [x, z] = nodeXZ(i); return [x, 0, z, Math.atan2(x, z)]; };
  const spawns = {
    ffa: open.filter((_, k) => k % 3 === 0).map(toSpawn),
    team: [open.filter(i => nodeXZ(i)[1] < -26).map(toSpawn), open.filter(i => nodeXZ(i)[1] > 26).map(toSpawn)],
  };
  function nearestNode(x, z) {
    const cx = Math.round((x - MIN) / STEP), cz = Math.round((z - MIN) / STEP);
    for (let r = 0; r < 6; r++) {
      let best = -1, bd = Infinity;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        const gx = cx + dx, gz = cz + dz;
        if (gx < 0 || gz < 0 || gx >= N || gz >= N) continue;
        const i = gz * N + gx;
        if (!free[i]) continue;
        const [nx, nz] = nodeXZ(i);
        const d = Math.hypot(nx - x, nz - z);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) return best;
    }
    return freeNodes[0];
  }
  function neighbors(i) {
    const gx = i % N, gz = Math.floor(i / N), out = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const nx = gx + dx, nz = gz + dz;
      if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
      const j = nz * N + nx;
      if (!free[j]) continue;
      if (dx && dz && (!free[gz * N + nx] || !free[nz * N + gx])) continue;
      out.push([j, dx && dz ? 1.414 : 1]);
    }
    return out;
  }
  function findPath(fx, fz, tx, tz) {
    const start = nearestNode(fx, fz), goal = nearestNode(tx, tz);
    if (start === goal) return [nodeXZ(goal)];
    const [gxw, gzw] = nodeXZ(goal);
    const g = new Map([[start, 0]]), came = new Map();
    const openList = [[0, start]];
    let steps = 0;
    while (openList.length && steps++ < 2500) {
      let mi = 0;
      for (let k = 1; k < openList.length; k++) if (openList[k][0] < openList[mi][0]) mi = k;
      const [, cur] = openList.splice(mi, 1)[0];
      if (cur === goal) break;
      for (const [nb, cost] of neighbors(cur)) {
        const ng = g.get(cur) + cost;
        if (ng < (g.has(nb) ? g.get(nb) : Infinity)) {
          g.set(nb, ng); came.set(nb, cur);
          const [nx, nz] = nodeXZ(nb);
          openList.push([ng + Math.hypot(nx - gxw, nz - gzw) / STEP, nb]);
        }
      }
    }
    if (!came.has(goal)) return null;
    const out = [];
    for (let c = goal; c !== start; c = came.get(c)) out.push(nodeXZ(c));
    return out.reverse();
  }
  return (navCache[mapId] = { freeNodes, nodeXZ, findPath, spawns });
}

// ---------- rooms ----------
const rooms = new Map();
let nextId = 1;

class Room {
  constructor(mode, mapId) {
    this.key = `${mode}:${mapId}`;
    this.mode = mode;
    this.mapId = mapId;
    this.map = MAPS[mapId];
    this.boxes = this.map.boxes;
    this.wallBoxes = this.boxes.filter(b => b.kind !== 'ground');
    this.nav = getNav(mapId);
    this.ents = new Map();
    this.minions = new Map();
    this.grenades = [];
    this.clock = 0;
    this.tickCount = 0;
    this.emptySince = 0;
    this.match = { over: false, endsAt: 0, nextAt: 0, winner: '', teamScore: [0, 0], wave: 0, waveState: 'wait', waveAt: 0, infectAt: 0, hillTeam: -1 };
    this.startMatch();
  }

  get humans() { return [...this.ents.values()].filter(e => !e.bot && e.joined); }
  fighters() { return [...this.ents.values()].filter(e => e.joined); }
  get modeInfo() { return MODES[this.mode]; }
  get teamMode() { return !!this.modeInfo.teams; }

  lineBlocked(a, b) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    if (len < 1e-6) return false;
    const n = [d[0] / len, d[1] / len, d[2] / len];
    const lim = len - 0.4;
    for (const box of this.wallBoxes) if (rayBox(a, n, box, lim) < lim) return true;
    return false;
  }

  isEnemy(a, b) {
    const oa = a.minion ? a.owner : a.id, ob = b.minion ? b.owner : b.id;
    if (oa === ob) return false;
    if (this.teamMode || this.mode === 'horde') return a.team !== b.team;
    return true;
  }
  isProtected(e) { return !e.minion && this.clock - e.spawnedAt < SPAWN_PROTECT && e.lastShot < e.spawnedAt; }
  infected(e) { return this.mode === 'infection' && e.team === 1; }

  loadout(e) {
    switch (this.mode) {
      case 'gungame': return [GUNGAME_ORDER[Math.min(e.gunLevel, GUNGAME_ORDER.length - 1)]];
      case 'oneshot': return [ONESHOT_GUN, e.set.blade];
      case 'snipers': return ['awm', e.set.blade];
      case 'knives': return [e.set.blade];
      case 'infection': if (e.team === 1) return ['claws']; break;
    }
    if (e.minion) return [e.weapon];
    return [e.set.primary, e.set.secondary, e.set.blade];
  }
  specialOf(e) {
    if (e.minion) return null;
    if (['gungame', 'oneshot', 'snipers', 'knives'].includes(this.mode) || this.infected(e)) return null;
    return e.set.equipment;
  }
  currentWeapon(e) { const lo = this.loadout(e); return lo.includes(e.weapon) ? e.weapon : lo[0]; }
  maxHp(e) { return this.infected(e) ? (e.alpha ? 2000 : 700) : MAX_HP; }
  startAmmo(w) { return this.mode === 'oneshot' && w === ONESHOT_GUN ? 1 : WEAPONS[w].mag; }

  // ----- spawning -----
  pickSpawn(e) {
    let pool = this.nav.spawns.ffa;
    if (this.teamMode && this.mode !== 'infection') pool = this.nav.spawns.team[e.team];
    if (!pool.length) pool = this.nav.spawns.ffa;
    let best = pool[0], bestScore = -Infinity;
    const threats = [...this.ents.values(), ...this.minions.values()].filter(q => !q.dead && (q.minion || q.joined) && this.isEnemy(e, q));
    for (let k = 0; k < 24; k++) {
      const s = pick(pool);
      let nearest = 999;
      for (const q of threats) nearest = Math.min(nearest, Math.hypot(q.x - s[0], q.z - s[2]));
      const score = Math.min(nearest, 40) + Math.random() * 6;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }
  spawn(e) {
    if (e.nextSet) { e.set = e.nextSet; e.nextSet = null; }
    const s = this.pickSpawn(e);
    Object.assign(e, { x: s[0], y: s[1], z: s[2], yaw: s[3], pitch: 0, vx: 0, vy: 0, vz: 0, onGround: false, crouch: false });
    e.hp = this.maxHp(e);
    e.dead = false;
    e.spawnSeq++;
    e.weapon = this.loadout(e)[0];
    e.spawnedAt = this.clock;
    if (e.bot) Object.assign(e, { target: null, path: null, pathAt: -9, ammo: this.startAmmo(e.weapon), reloadUntil: 0, seenAt: -9 });
    this.send(e, { t: 'spawn', seq: e.spawnSeq, x: e.x, y: e.y, z: e.z, yaw: e.yaw, weapons: this.loadout(e), special: this.specialOf(e), hp: e.hp, mhp: this.maxHp(e), ammo1: this.mode === 'oneshot' });
  }
  balanceTeam() {
    if (this.mode === 'infection' || this.mode === 'horde') return 0;
    const c = [0, 0];
    for (const q of this.ents.values()) if (q.joined) c[q.team]++;
    return c[0] <= c[1] ? 0 : 1;
  }
  newEntity(bot, ws) {
    const e = {
      id: nextId++, bot, ws, name: 'Player', team: 0, joined: false, set: cleanSet(DEFAULT_SETS[0]), nextSet: null,
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0.35, h: 1.8, onGround: false, yaw: 0, pitch: 0, crouch: false, slide: false,
      hp: MAX_HP, dead: true, respawnAt: 0, spawnSeq: 0, spawnedAt: 0, kills: 0, deaths: 0, lastShot: -9, weapon: 'rifle',
      gunLevel: 0, abilityReady: 0,
    };
    this.ents.set(e.id, e);
    return e;
  }

  // ----- bots -----
  targetPlayers() { return this.mode === 'horde' ? 6 : 20; }
  addBot() {
    const used = new Set([...this.ents.values()].map(e => e.name));
    const e = this.newEntity(true, null);
    e.name = BOT_NAMES.find(n => !used.has(n)) || 'Bot' + e.id;
    e.set = Math.random() < 0.6 ? cleanSet(pick(DEFAULT_SETS))
      : cleanSet({ name: 'Bot', primary: pick(PRIMARIES), secondary: pick(SECONDARIES), blade: pick(BLADES), equipment: pick(Object.keys(EQUIPMENT)), operator: pick(Object.keys(OPERATORS)), color: pick(S.COLORS) });
    e.team = this.balanceTeam();
    e.joined = true;
    e.skill = rand(0.55, 0.9);
    if (this.mode === 'horde' && this.match.waveState === 'fight') { e.dead = true; e.respawnAt = Infinity; }
    else this.spawn(e);
  }
  removeBot() {
    const c = [0, 0];
    for (const q of this.ents.values()) if (q.joined) c[q.team]++;
    const bigger = c[0] > c[1] ? 0 : 1;
    const bots = [...this.ents.values()].filter(e => e.bot);
    const v = bots.find(b => b.team === bigger) || bots[0];
    if (v) { this.removeMinionsOf(v.id); this.ents.delete(v.id); }
  }
  fillBots() {
    let total = this.fighters().length;
    const want = this.targetPlayers();
    while (total < want) { this.addBot(); total++; }
    while (total > want && [...this.ents.values()].some(e => e.bot)) { this.removeBot(); total--; }
  }

  botThink(b, dt) {
    const wName = this.currentWeapon(b);
    const w = WEAPONS[wName];
    const C = this.clock;
    const backup = b.minion && b.type === 'backup';
    const owner = backup ? this.ents.get(b.owner) : null;
    const leader = backup && b.role !== 'leader' ? [...this.minions.values()].find(m => m.type === 'backup' && m.owner === b.owner && m.role === 'leader') : null;
    if (!b.nextScan || C >= b.nextScan) {
      b.nextScan = C + 0.25;
      let best = null, bd = Infinity;
      const eye = eyeOf(b);
      const canSee = q => !q.dead && this.isEnemy(b, q) && !this.isProtected(q) && dist3(b, q) <= 70 && !this.lineBlocked(eye, chestOf(q));
      // backup soldiers shoot whatever their leader picked, if they can see it
      if (leader && leader.target && canSee(leader.target)) best = leader.target;
      else {
        const consider = q => {
          if (!canSee(q)) return;
          const d = dist3(b, q);
          if (d < bd) { best = q; bd = d; }
        };
        for (const q of this.ents.values()) if (q.joined) consider(q);
        for (const z of this.minions.values()) consider(z);
      }
      if (best && best !== b.target) b.seenAt = C;
      b.target = best;
    }
    let mx = 0, mz = 0;
    const speed = 5.2 * w.speed;
    const t = b.target && !b.target.dead && (this.ents.has(b.target.id) || this.minions.has(b.target.id)) ? b.target : null;
    const eq = this.specialOf(b);
    const blind = C < (b.blindUntil || 0);
    if (eq && C >= b.abilityReady) {
      const d = t ? dist3(b, t) : 99;
      if ((eq === 'equipment4' && b.hp < 200) || (eq === 'equipment8' && b.hp < 250) ||
          (t && eq === 'm67' && d > 7 && d < 30) || (t && eq === 'equipment2') || (t && eq === 'equipment7' && b.hp < 300) ||
          (t && eq === 'equipment6' && d < 12) || (t && eq === 'equipment5')) {
        const dir = t ? [t.x - b.x, t.y + 1 - b.y - 1.6, t.z - b.z] : null;
        this.useAbility(b, dir ? { dir } : {});
      }
    }
    if (t && !blind) {
      const dx = t.x - b.x, dz = t.z - b.z, d = Math.hypot(dx, dz) || 1;
      b.yaw = Math.atan2(-dx, -dz);
      b.pitch = Math.atan2((t.y + 1.2) - (b.y + 1.6), d);
      const want = w.melee || w.pellets > 1 ? 1.5 : w.scope ? 28 : backup ? 9 : 13;
      const fwd = d > want + 3 ? 1 : d < want - 3 ? -0.6 : 0;
      if (!b.strafeUntil || C > b.strafeUntil) { b.strafeDir = Math.random() < 0.5 ? -1 : 1; b.strafeUntil = C + rand(0.6, 1.8); }
      const side = w.melee ? 0.3 : 0.8;
      mx = -Math.sin(b.yaw) * fwd + Math.cos(b.yaw) * b.strafeDir * side;
      mz = -Math.cos(b.yaw) * fwd - Math.sin(b.yaw) * b.strafeDir * side;
      b.path = null;
      // grenadier throws grenades that get faster and stronger every level
      if (backup && b.role === 'grenadier' && C >= (b.nextNade || 0) && d > 5 && d < 32) {
        b.nextNade = C + BACKUP.grenadeEvery[b.lvl - 1];
        this.throwGrenade(b, [t.x - b.x, (t.y + 1) - (b.y + 1.6), t.z - b.z], BACKUP.grenadeDamage[b.lvl - 1], true);
      }
      if (C - b.seenAt > 0.6 / b.skill) this.botFire(b, t, d);
    } else if (blind) {
      b.yaw += dt * 2;
    } else if (backup && owner) {
      // no enemy: stay close to the player who called you
      const d = dist2d(b, owner);
      if (d > 5) {
        if (!b.path || !b.path.length || C - b.pathAt > 1.5) { b.pathAt = C; b.path = this.nav.findPath(b.x, b.z, owner.x, owner.z); }
        if (b.path && b.path.length) {
          const [px, pz] = b.path[0];
          const dx = px - b.x, dz = pz - b.z, dd = Math.hypot(dx, dz);
          if (dd < 0.8) b.path.shift(); else { mx = dx / dd; mz = dz / dd; b.yaw = Math.atan2(-dx, -dz); }
        }
        if (d > 12 && (!b.path || !b.path.length)) { const dx = owner.x - b.x, dz = owner.z - b.z; mx = dx / d; mz = dz / d; }
      } else b.yaw += Math.sin(C + b.id) * dt * 0.5;
      if (!w.melee && b.ammo < w.mag && C > b.reloadUntil) { b.reloadUntil = C + w.reload; b.ammo = w.mag; }
    } else {
      if (!b.path || !b.path.length || C - b.pathAt > 4) {
        b.pathAt = C;
        let gx, gz;
        if (this.mode === 'koth' && Math.random() < 0.8) {
          [gx, gz] = [this.map.hill[0] + rand(-3, 3), this.map.hill[1] + rand(-3, 3)];
        } else {
          let goal = null, bd = Infinity;
          if (Math.random() < 0.7) {
            for (const q of [...this.ents.values(), ...this.minions.values()]) {
              if (q.dead || (!q.minion && !q.joined) || !this.isEnemy(b, q)) continue;
              const d = dist2d(b, q);
              if (d < bd) { bd = d; goal = q; }
            }
          }
          [gx, gz] = goal ? [goal.x, goal.z] : this.nav.nodeXZ(pick(this.nav.freeNodes));
        }
        b.path = this.nav.findPath(b.x, b.z, gx, gz);
      }
      if (b.path && b.path.length) {
        const [px, pz] = b.path[0];
        const dx = px - b.x, dz = pz - b.z, d = Math.hypot(dx, dz);
        if (d < 0.8) b.path.shift();
        else { mx = dx / d; mz = dz / d; b.yaw = Math.atan2(-dx, -dz); b.pitch *= 0.9; }
      }
      if (!w.melee && b.ammo < this.startAmmo(wName) && C > b.reloadUntil && this.mode !== 'oneshot') { b.reloadUntil = C + w.reload; b.ammo = w.mag; }
    }
    // pick the right weapon: blade up close, secondary instead of a scope at short range
    const lo = this.loadout(b);
    if (lo.length > 1) {
      const d = t ? dist3(b, t) : 99;
      const blade = lo.find(x => WEAPONS[x].melee);
      const prev = b.weapon;
      if (blade && (d < 3 || (this.mode === 'oneshot' && b.ammo <= 0 && b.weapon !== blade))) b.weapon = blade;
      else if (WEAPONS[lo[0]].scope && d < 8 && lo[1] && !WEAPONS[lo[1]].melee) b.weapon = lo[1];
      else b.weapon = lo[0];
      if (b.weapon !== prev && !WEAPONS[b.weapon].melee && this.mode !== 'oneshot') b.ammo = WEAPONS[b.weapon].mag;
    }
    const len = Math.hypot(mx, mz);
    const sp = len > 0 ? speed / Math.max(1, len) : 0;
    b.vx = mx * sp; b.vz = mz * sp;
    moveBody(b, dt, this.boxes);
    if (b.blocked && b.onGround) { b.vy = 7; if (!t) b.path = null; }
  }

  botFire(b, t, d) {
    const wName = this.currentWeapon(b);
    const w = WEAPONS[wName];
    const C = this.clock;
    if (C - b.lastShot < w.fireDelay * (w.auto ? 1.3 : 1.6) || C < b.reloadUntil) return;
    if (w.melee && d > w.range) return;
    if (!w.melee && b.ammo <= 0) {
      if (this.mode !== 'oneshot') { b.reloadUntil = C + w.reload; b.ammo = w.mag; }
      return;
    }
    b.lastShot = C;
    if (!w.melee) b.ammo--;
    const base = ({ ar: 0.3, ak: 0.29, battle: 0.3, sil: 0.3, smg: 0.27, shotgun: 0.45, autoshot: 0.45, lmg: 0.26, dmr: 0.35, sniper: 0.4, pistol: 0.3, compact: 0.28, heavy: 0.3, machpist: 0.25, deagle: 0.3, revolver: 0.3, magnum: 0.3, blade: 0.8, claws: 0.85 })[w.type] || 0.3;
    const tSpeed = Math.hypot(t.vx || 0, t.vz || 0);
    const ends = [];
    let total = 0, head = false;
    for (let i = 0; i < w.pellets; i++) {
      let p = base * b.skill * Math.max(0.12, 1 - d / (w.range * 0.9)) * (tSpeed > 3 ? 0.7 : 1);
      if (w.pellets > 1 && d > 15) p *= 0.4;
      const c = chestOf(t);
      if (Math.random() < p) {
        const isHead = Math.random() < 0.12;
        head = head || isHead;
        total += this.damageAt(w, d, isHead);
        ends.push([r2(c[0]), r2(c[1] + (isHead ? 0.45 : 0)), r2(c[2])]);
      } else {
        ends.push([r2(c[0] + rand(-1.5, 1.5)), r2(c[1] + rand(-0.8, 1)), r2(c[2] + rand(-1.5, 1.5))]);
      }
    }
    this.broadcast({ t: 'shot', id: b.id, w: wName, ends: w.melee ? [] : ends.slice(0, 9) });
    if (total > 0) this.applyDamage(b, t, Math.round(total), wName, head);
  }

  damageAt(w, dist, head) {
    if (this.mode === 'oneshot') return 9999;
    let dmg = w.damage;
    if (dist > w.falloffStart) {
      const k = Math.min(1, (dist - w.falloffStart) / Math.max(1, w.range - w.falloffStart));
      dmg *= 1 - k * 0.6;
    }
    return head ? dmg * w.headMult : dmg;
  }

  // ----- specials -----
  // ----- equipment (Q) -----
  useAbility(e, msg = {}) {
    const eq = this.specialOf(e);
    if (!eq || e.dead || this.match.over || this.clock < e.abilityReady) return;
    e.abilityReady = this.clock + EQUIPMENT[eq].cooldown;
    const C = this.clock;
    let dir = Array.isArray(msg.dir) && msg.dir.length === 3 && msg.dir.every(Number.isFinite) ? msg.dir : null;
    if (!dir) dir = [-Math.sin(e.yaw) * Math.cos(e.pitch), Math.sin(e.pitch), -Math.cos(e.yaw) * Math.cos(e.pitch)];
    switch (eq) {
      case 'm67': this.throwGrenade(e, dir, 400, false); break;
      case 'equipment2': this.callBackup(e); break;
      case 'equipment4': e.hp = Math.min(this.maxHp(e), e.hp + 250); break;
      case 'equipment5': e.focusUntil = C + 8; break;
      case 'equipment6': this.flashlight(e, dir); break;
      case 'equipment7': e.shieldUntil = C + 6; break;
      case 'equipment8': e.hp = Math.min(this.maxHp(e), e.hp + 150); break;
      // drone, night vision and camera sensor are effects on the player's own screen
    }
    this.send(e, { t: 'equip', eq });
  }

  flashlight(e, dir) {
    const len = Math.hypot(...dir) || 1;
    const f = dir.map(v => v / len);
    for (const q of [...this.ents.values(), ...this.minions.values()]) {
      if (q.dead || (!q.minion && !q.joined) || !this.isEnemy(e, q) || q.isUndead) continue;
      const v = [q.x - e.x, q.y + 1.5 - (e.y + 1.6), q.z - e.z];
      const d = Math.hypot(...v);
      if (d > 16 || d < 0.1) continue;
      if ((v[0] * f[0] + v[1] * f[1] + v[2] * f[2]) / d < Math.cos(0.6)) continue;
      if (this.lineBlocked(eyeOf(e), eyeOf(q))) continue;
      q.blindUntil = this.clock + 2.5;
      this.send(q, { t: 'blind', dur: 2.5 });
    }
    this.broadcast({ t: 'flash', id: e.id });
  }

  // ----- grenades -----
  throwGrenade(thrower, dir, damage, lob) {
    const len = Math.hypot(...dir) || 1;
    const n = dir.map(v => v / len);
    const sp = lob ? Math.min(GRENADE.speed, 6 + len * 0.45) : GRENADE.speed;
    const eye = eyeOf(thrower);
    this.grenades.push({
      id: nextId++, thrower, owner: thrower.minion ? thrower.owner : thrower.id, team: thrower.team,
      x: eye[0] + n[0] * 0.5, y: eye[1] + n[1] * 0.5, z: eye[2] + n[2] * 0.5,
      vx: n[0] * sp, vy: n[1] * sp + 3.5, vz: n[2] * sp, fuse: GRENADE.fuse, damage,
    });
  }
  tickGrenades(dt) {
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.vy -= 22 * dt;
      for (const axis of ['x', 'y', 'z']) {
        const v = 'v' + axis;
        const old = g[axis];
        g[axis] += g[v] * dt;
        if (collides(this.boxes, g.x, g.y - 0.08, g.z, 0.08, 0.16)) {
          g[axis] = old;
          g[v] *= axis === 'y' ? -0.35 : -0.45;
          if (axis === 'y') { g.vx *= 0.7; g.vz *= 0.7; }
        }
      }
      g.fuse -= dt;
      if (g.fuse > 0) continue;
      this.grenades.splice(i, 1);
      this.broadcast({ t: 'boom', x: r2(g.x), y: r2(g.y), z: r2(g.z) });
      const attacker = this.ents.get(g.thrower.id) || this.minions.get(g.thrower.id) || { minion: true, owner: g.owner, team: g.team, x: g.x, z: g.z, id: -2 };
      const victims = [...this.ents.values()].filter(q => q.joined && !q.dead).concat([...this.minions.values()]);
      for (const q of victims) {
        const own = q.minion ? q.owner : q.id;
        if (own !== g.owner && !this.isEnemy(attacker, q)) continue;
        if (own === g.owner && q.id !== g.owner) continue;   // your grenades don't hurt your backup
        const c = chestOf(q);
        const d = Math.hypot(c[0] - g.x, c[1] - g.y, c[2] - g.z);
        if (d > GRENADE.radius || this.lineBlocked([g.x, g.y + 0.3, g.z], c)) continue;
        let dmg = g.damage * (1 - d / GRENADE.radius);
        if (q.id === g.owner) dmg *= 0.35;                   // a little self damage
        if (dmg > 5) this.applyDamage(attacker, q, Math.round(dmg), 'm67', false, true);
      }
    }
  }

  // ----- Field Radio backup squad -----
  callBackup(o) {
    this.removeMinionsOf(o.id);
    o.backupLevel = Math.min(BACKUP.maxLevel, (o.backupLevel || 0) + 1);
    const lvl = o.backupLevel;
    const roles = ['leader', 'gunner', 'grenadier'];
    const names = { leader: 'Leader', gunner: 'Gunner', grenadier: 'Grenadier' };
    roles.forEach((role, i) => {
      let x = o.x, z = o.z;
      for (let tries = 0; tries < 16; tries++) {
        const a = (i / 3) * Math.PI * 2 + rand(-0.4, 0.4), r = rand(1.6, 2.8);
        const cx = o.x + Math.cos(a) * r, cz = o.z + Math.sin(a) * r;
        if (!collides(this.boxes, cx, o.y + 0.05, cz, 0.35, 1.8)) { x = cx; z = cz; break; }
      }
      const weapon = BACKUP[role][lvl - 1];
      const id = nextId++;
      this.minions.set(id, {
        id, minion: true, type: 'backup', role, lvl, owner: o.id, team: o.team, name: `${names[role]} Lv${lvl}`, op: o.set.operator,
        x, y: o.y + 0.05, z, vx: 0, vy: 0, vz: 0, r: 0.35, h: 1.8, onGround: false, yaw: o.yaw, pitch: 0, crouch: false,
        hp: BACKUP.hp(lvl) + (role === 'leader' ? 100 : 0), mhp: BACKUP.hp(lvl) + (role === 'leader' ? 100 : 0),
        dead: false, dieAt: this.clock + BACKUP.life, weapon, ammo: WEAPONS[weapon].mag, reloadUntil: 0, lastShot: -9,
        skill: 0.72 + lvl * 0.05, seenAt: -9, target: null, path: null, pathAt: -9, nextNade: this.clock + 2, spawnedAt: -99,
      });
    });
    this.broadcast({ t: 'backup', id: o.id, name: o.name, lvl });
  }

  // ----- undead -----
  makeUndead(owner, team, x, y, z, hp, damage) {
    const id = nextId++;
    this.minions.set(id, {
      id, minion: true, isUndead: true, type: 'undead', owner, team, name: 'Undead', x, y, z, vx: 0, vy: 0, vz: 0, r: 0.35, h: 1.8, onGround: false, yaw: 0,
      hp, damage, dead: false, dieAt: Infinity, lastHit: -9, target: null, path: null, pathAt: -9, rise: this.clock,
    });
  }
  removeMinionsOf(ownerId) { for (const [id, z] of this.minions) if (z.owner === ownerId) this.minions.delete(id); }
  undeadThink(z, dt) {
    const C = this.clock;
    if (C - z.rise < 0.8) { moveBody(z, dt, this.boxes); return; }
    if (!z.nextScan || C >= z.nextScan) {
      z.nextScan = C + 0.3;
      let best = null, bd = z.owner === -1 ? 999 : 45;
      for (const q of this.ents.values()) {
        if (!q.joined || q.dead || !this.isEnemy(z, q) || this.isProtected(q)) continue;
        const d = dist3(z, q);
        if (d < bd) { bd = d; best = q; }
      }
      if (!best) for (const q of this.minions.values()) {   // summoned undead also fight horde undead
        if (q === z || !this.isEnemy(z, q)) continue;
        const d = dist3(z, q);
        if (d < bd && d < 25) { bd = d; best = q; }
      }
      z.target = best;
    }
    let mx = 0, mz = 0;
    const t = z.target && !z.target.dead && (this.ents.has(z.target.id) || this.minions.has(z.target.id)) ? z.target : null;
    if (t) {
      const d = dist3(z, t);
      const direct = d < 4 || !this.lineBlocked([z.x, z.y + 0.6, z.z], [t.x, t.y + 0.6, t.z]);
      let dx = t.x - z.x, dz = t.z - z.z;
      if (!direct) {
        if (!z.path || !z.path.length || C - z.pathAt > 1.5) { z.pathAt = C; z.path = this.nav.findPath(z.x, z.z, t.x, t.z); }
        if (z.path && z.path.length) {
          [dx, dz] = [z.path[0][0] - z.x, z.path[0][1] - z.z];
          if (Math.hypot(dx, dz) < 0.8) z.path.shift();
        }
      }
      const len = Math.hypot(dx, dz) || 1;
      if (d > 1.1) { mx = dx / len; mz = dz / len; }
      z.yaw = Math.atan2(-(t.x - z.x), -(t.z - z.z));
      if (d < 1.5 && C - z.lastHit > SUMMON.hitDelay) {
        z.lastHit = C;
        this.broadcast({ t: 'claw', id: z.id });
        this.applyDamage(z, t, z.damage, 'undead', false);
      }
    }
    z.vx = mx * SUMMON.speed; z.vz = mz * SUMMON.speed;
    moveBody(z, dt, this.boxes);
    if (z.blocked && z.onGround) z.vy = 6.5;
  }

  // ----- damage -----
  applyDamage(attacker, victim, amount, wName, head) {
    if (victim.dead || this.match.over || this.isProtected(victim)) return;
    if (!attacker.minion && this.clock < (attacker.focusUntil || 0)) amount = Math.round(amount * 1.5);   // rangefinder
    if (this.clock < (victim.shieldUntil || 0)) amount = Math.round(amount * 0.3);                         // ballistic shield
    victim.hp -= amount;
    const shooter = attacker.minion ? null : attacker;
    if (shooter && !shooter.bot) this.send(shooter, { t: 'hit', head, kill: victim.hp <= 0 });
    if (!victim.minion) this.send(victim, { t: 'hurt', from: [attacker.x, attacker.z], amount });
    if (victim.hp > 0) return;
    if (victim.minion) {
      this.minions.delete(victim.id);
      this.broadcast({ t: 'minionDie', id: victim.id });
      if (this.mode === 'horde' && victim.owner === -1 && shooter) shooter.kills++;
      return;
    }
    const killer = attacker.minion ? this.ents.get(attacker.owner) : attacker;
    victim.hp = 0;
    victim.dead = true;
    victim.deaths++;
    victim.respawnAt = this.mode === 'horde' ? Infinity : this.clock + RESPAWN_TIME;
    this.removeMinionsOf(victim.id);
    const kName = killer ? killer.name : 'Undead';
    this.send(victim, { t: 'died', by: kName, in: this.mode === 'horde' ? -1 : RESPAWN_TIME });
    this.broadcast({ t: 'kill', killer: kName, kt: killer ? killer.team : 1, victim: victim.name, vt: victim.team, w: wName, head });
    if (this.mode === 'infection' && victim.team === 0 && (!killer || killer.team === 1 || attacker.isUndead)) {
      victim.team = 1;
      this.broadcast({ t: 'info', text: `${victim.name} got infected!` });
    }
    if (!killer || killer === victim) { this.checkWin(null); return; }
    killer.kills++;
    if (this.mode === 'tdm') this.match.teamScore[killer.team]++;
    if (this.mode === 'oneshot') {
      if (killer.bot) killer.ammo++; else this.send(killer, { t: 'ammo', w: ONESHOT_GUN, add: 1 });
    }
    if (this.mode === 'gungame' && !attacker.minion) {
      killer.levelKills = (killer.levelKills || 0) + 1;
      if (killer.levelKills >= GUNGAME_KILLS_PER_LEVEL) {
        killer.levelKills = 0;
        killer.gunLevel++;
        if (killer.gunLevel < GUNGAME_ORDER.length) {
          killer.weapon = GUNGAME_ORDER[killer.gunLevel];
          if (killer.bot) killer.ammo = WEAPONS[killer.weapon].mag;
          this.send(killer, { t: 'weapons', weapons: this.loadout(killer) });
        }
      }
    }
    this.checkWin(killer);
  }

  handleShot(p, msg) {
    if (!p.joined || p.dead || this.match.over) return;
    const wName = this.currentWeapon(p);
    const w = WEAPONS[wName];
    if (msg.weapon !== wName) return;
    if (this.clock - p.lastShot < w.fireDelay * 0.75) return;
    p.lastShot = this.clock;
    if (Array.isArray(msg.ends)) this.broadcastExcept(p, { t: 'shot', id: p.id, w: wName, ends: msg.ends.slice(0, 9) });
    if (!Array.isArray(msg.hits)) return;
    const byTarget = new Map();
    for (const h of msg.hits.slice(0, w.pellets)) {
      const target = this.ents.get(h.id) || this.minions.get(h.id);
      if (!target || target.dead || (!target.minion && !target.joined) || !this.isEnemy(p, target)) continue;
      const eye = eyeOf(p);
      const d = Math.hypot(eye[0] - target.x, eye[1] - target.y - 1, eye[2] - target.z);
      if (d > w.range + 4) continue;
      if (this.lineBlocked(eye, chestOf(target)) && this.lineBlocked(eye, [target.x, target.y + 1.6, target.z])) continue;
      const prev = byTarget.get(target) || { dmg: 0, head: false };
      prev.dmg += this.damageAt(w, d, !!h.head);
      prev.head = prev.head || !!h.head;
      byTarget.set(target, prev);
    }
    for (const [target, { dmg, head }] of byTarget) this.applyDamage(p, target, Math.round(dmg), wName, head);
  }

  // ----- match flow -----
  startMatch() {
    const time = this.modeInfo.time || MATCH_TIME;
    Object.assign(this.match, { over: false, endsAt: this.clock + time, teamScore: [0, 0], winner: '', wave: 0, waveState: 'wait', waveAt: this.clock + 6, infectAt: this.clock + 8, infectDone: false, hillTeam: -1 });
    this.minions.clear();
    this.grenades = [];
    const list = this.fighters().sort(() => Math.random() - 0.5).sort((a, b) => a.bot - b.bot);
    list.forEach((e, i) => { e.team = this.mode === 'infection' || this.mode === 'horde' ? 0 : i % 2; });
    for (const e of list) {
      Object.assign(e, { kills: 0, deaths: 0, gunLevel: 0, levelKills: 0, abilityReady: 0, alpha: false, backupLevel: 0 });
      this.spawn(e);
    }
    this.broadcast({ t: 'match', mode: this.mode });
  }
  endMatch(winner) {
    if (this.match.over) return;
    Object.assign(this.match, { over: true, winner, nextAt: this.clock + INTERMISSION });
    this.broadcast({ t: 'matchEnd', winner });
  }
  checkWin(k) {
    const m = this.match;
    if (m.over) return;
    switch (this.mode) {
      case 'tdm': if (k && m.teamScore[k.team] >= MODES.tdm.limit) this.endMatch(k.team === 0 ? 'Red team' : 'Blue team'); break;
      case 'gungame': if (k && k.gunLevel >= GUNGAME_ORDER.length) this.endMatch(k.name); break;
      case 'infection': {
        const survivors = this.fighters().filter(e => e.team === 0);
        if (m.infectDone && !survivors.length) this.endMatch('The Infected');
        break;
      }
      case 'horde': {
        const alive = this.fighters().filter(e => !e.dead);
        if (!alive.length) this.endMatch(`The Undead (you reached wave ${m.wave})`);
        break;
      }
      case 'koth': break;
      default: if (k && MODES[this.mode].limit && k.kills >= MODES[this.mode].limit) this.endMatch(k.name);
    }
  }
  timeUpWinner() {
    const m = this.match;
    if (this.mode === 'infection') return 'The Survivors';
    if (this.mode === 'horde') return `The Undead (you reached wave ${m.wave})`;
    if (this.teamMode) {
      const [r, b] = m.teamScore.map(Math.floor);
      return r === b ? 'Draw' : r > b ? 'Red team' : 'Blue team';
    }
    const list = this.fighters();
    if (!list.length) return 'Nobody';
    const key = this.mode === 'gungame' ? e => e.gunLevel * 100 + (e.levelKills || 0) : e => e.kills;
    return list.sort((a, b) => key(b) - key(a))[0].name;
  }

  modeTick(dt) {
    const m = this.match, C = this.clock;
    if (this.mode === 'koth') {
      const [hx, hz, hr] = this.map.hill;
      const inside = [0, 0];
      for (const e of this.ents.values()) if (e.joined && !e.dead && Math.hypot(e.x - hx, e.z - hz) < hr && e.y < 3) inside[e.team]++;
      m.hillTeam = inside[0] && !inside[1] ? 0 : inside[1] && !inside[0] ? 1 : inside[0] ? 2 : -1;
      if (m.hillTeam === 0 || m.hillTeam === 1) {
        m.teamScore[m.hillTeam] += dt;
        if (m.teamScore[m.hillTeam] >= MODES.koth.limit) this.endMatch(m.hillTeam === 0 ? 'Red team' : 'Blue team');
      }
    }
    if (this.mode === 'infection' && !m.infectDone && C >= m.infectAt) {
      m.infectDone = true;
      const list = this.fighters();
      if (list.length) {
        const first = pick(list);
        first.team = 1;
        first.alpha = true;
        this.removeMinionsOf(first.id);
        this.broadcast({ t: 'info', text: `☣ ${first.name} is the first infected with 2000 HP! RUN!` });
        this.spawn(first);
      }
    }
    if (this.mode === 'horde') {
      if (m.waveState === 'wait' && C >= m.waveAt) {
        m.wave++;
        m.waveState = 'fight';
        const count = 4 + m.wave * 3;
        const spots = [...this.nav.spawns.ffa].sort(() => Math.random() - 0.5);
        const fighters = this.fighters().filter(e => !e.dead);
        spots.sort((a, b) => {
          const da = Math.min(...fighters.map(f => Math.hypot(f.x - a[0], f.z - a[2])), 999);
          const db = Math.min(...fighters.map(f => Math.hypot(f.x - b[0], f.z - b[2])), 999);
          return db - da;
        });
        for (let i = 0; i < count; i++) {
          const s = spots[i % Math.max(1, Math.floor(spots.length / 2))];
          this.makeUndead(-1, 1, s[0] + rand(-0.5, 0.5), 0.05, s[2] + rand(-0.5, 0.5), 150 + m.wave * 30, 40 + m.wave * 4);
        }
        this.broadcast({ t: 'wave', wave: m.wave, count });
      } else if (m.waveState === 'fight' && ![...this.minions.values()].some(z => z.owner === -1)) {
        if (m.wave >= HORDE_WAVES) { this.endMatch('Everyone! You survived all 10 waves!'); return; }
        m.waveState = 'wait';
        m.waveAt = C + 8;
        for (const e of this.fighters()) { if (e.dead) this.spawn(e); else e.hp = this.maxHp(e); }
        this.broadcast({ t: 'waveClear', wave: m.wave });
      }
    }
  }

  // ----- networking -----
  send(e, msg) { if (e.ws && e.ws.readyState === 1) e.ws.send(JSON.stringify(msg)); }
  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const e of this.ents.values()) if (e.ws && e.ws.readyState === 1) e.ws.send(data);
  }
  broadcastExcept(ex, msg) {
    const data = JSON.stringify(msg);
    for (const e of this.ents.values()) if (e !== ex && e.ws && e.ws.readyState === 1) e.ws.send(data);
  }
  snapshot() {
    const m = this.match, C = this.clock;
    return JSON.stringify({
      t: 'state', mode: this.mode, map: this.mapId,
      timeLeft: m.over ? 0 : Math.max(0, Math.round(m.endsAt - C)),
      over: m.over, nextIn: m.over ? Math.max(0, Math.ceil(m.nextAt - C)) : 0, winner: m.winner,
      teamScore: m.teamScore.map(Math.floor), hillTeam: m.hillTeam,
      wave: m.wave, waveIn: this.mode === 'horde' && m.waveState === 'wait' ? Math.max(0, Math.ceil(m.waveAt - C)) : 0,
      horde: this.mode === 'horde' ? [...this.minions.values()].filter(z => z.owner === -1).length : 0,
      nades: this.grenades.map(g => [g.id, r2(g.x), r2(g.y), r2(g.z)]),
      players: this.fighters().map(e => ({
        id: e.id, name: e.name, team: e.team, bot: e.bot ? 1 : 0, col: e.set.color, set: e.set.name,
        x: r2(e.x), y: r2(e.y), z: r2(e.z), yaw: r2(e.yaw), pitch: r2(e.pitch),
        c: e.crouch ? 1 : 0, s: e.slide ? 1 : 0, j: (e.bot ? !e.onGround : e.air) ? 1 : 0,
        hp: Math.max(0, Math.round(e.hp)), mhp: this.maxHp(e), sp: this.isProtected(e) ? 1 : 0, dead: e.dead,
        k: e.kills, d: e.deaths, w: this.currentWeapon(e), lvl: e.gunLevel,
        inf: this.infected(e) ? 1 : 0, cd: Math.max(0, Math.ceil(e.abilityReady - C)), op: e.set.operator,
        sh: C < (e.shieldUntil || 0) ? 1 : 0, bl: e.backupLevel || 0,
      })),
      backup: [...this.minions.values()].filter(z => z.type === 'backup').map(z => ({
        id: z.id, o: z.owner, team: z.team, name: z.name, role: z.role, lvl: z.lvl, op: z.op, w: z.weapon,
        x: r2(z.x), y: r2(z.y), z: r2(z.z), yaw: r2(z.yaw), pitch: r2(z.pitch || 0), hp: Math.round(z.hp), j: z.onGround ? 0 : 1,
      })),
      undead: [...this.minions.values()].filter(z => z.type === 'undead').map(z => ({
        id: z.id, o: z.owner, team: z.team, x: r2(z.x), y: r2(z.y), z: r2(z.z), yaw: r2(z.yaw),
        rise: Math.min(1, r2((C - z.rise) / 0.8)),
      })),
    });
  }

  // ----- player join / leave -----
  join(p, msg) {
    p.name = cleanName(msg.name);
    p.set = cleanSet(msg.set);
    p.team = this.balanceTeam();
    p.joined = true;
    this.send(p, { t: 'welcome', id: p.id, mode: this.mode, map: this.mapId });
    if (this.mode === 'horde' && this.match.waveState === 'fight') {
      p.dead = true; p.respawnAt = Infinity;
      this.send(p, { t: 'died', by: 'waiting for the next wave', in: -1 });
    } else this.spawn(p);
    this.fillBots();
    this.broadcast({ t: 'info', text: `${p.name} joined` });
  }
  leave(p) {
    this.ents.delete(p.id);
    this.removeMinionsOf(p.id);
    if (p.joined) { this.broadcast({ t: 'info', text: `${p.name} left` }); this.fillBots(); }
    this.checkWin(null);
  }

  tick(dt) {
    this.clock += dt;
    const C = this.clock, m = this.match;
    const humans = this.humans.length > 0;
    if (!humans) {
      if (!this.emptySince) this.emptySince = C;
      return C - this.emptySince < ROOM_IDLE_CLOSE;   // false = close this room
    }
    this.emptySince = 0;
    if (m.over) {
      if (C >= m.nextAt) this.startMatch();
    } else if (C >= m.endsAt) {
      this.endMatch(this.timeUpWinner());
    } else {
      for (const e of this.ents.values()) {
        if (!e.joined) continue;
        if (e.dead) { if (C >= e.respawnAt) this.spawn(e); continue; }
        if (e.bot) this.botThink(e, dt);
      }
      for (const z of this.minions.values()) {
        if (C >= z.dieAt || (z.owner !== -1 && !this.ents.has(z.owner))) { this.minions.delete(z.id); this.broadcast({ t: 'minionDie', id: z.id, gone: 1 }); continue; }
        if (z.type === 'backup') this.botThink(z, dt); else this.undeadThink(z, dt);
      }
      this.tickGrenades(dt);
      this.modeTick(dt);
      if (this.mode === 'infection' || this.mode === 'horde') this.checkWin(null);
    }
    if (++this.tickCount % SEND_EVERY === 0) {
      const data = this.snapshot();
      for (const e of this.ents.values()) if (e.ws && e.ws.readyState === 1) e.ws.send(data);
    }
    return true;
  }
}

function getRoom(mode, map) {
  if (!MODES[mode]) mode = 'ffa';
  if (!MAPS[map]) map = 'yard';
  const key = `${mode}:${map}`;
  if (!rooms.has(key)) rooms.set(key, new Room(mode, map));
  return rooms.get(key);
}

// ---------- saved gun sets (searchable by everyone) ----------
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SETS_FILE = path.join(DATA_DIR, 'sets.json');
let savedSets = [];
try { savedSets = JSON.parse(fs.readFileSync(SETS_FILE, 'utf8')); } catch { savedSets = []; }
let saveTimer = null;
function saveSetsSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SETS_FILE, JSON.stringify(savedSets)); } catch (e) { console.error('save sets', e.message); }
  }, 1000);
}
const postLog = new Map();   // ip -> [timestamps]
function rateOk(ip) {
  const now = Date.now();
  const list = (postLog.get(ip) || []).filter(t => now - t < 60000);
  if (list.length >= 15) return false;
  list.push(now);
  postLog.set(ip, list);
  return true;
}

// ---------- HTTP ----------
const vendorDir = path.join(__dirname, 'node_modules', 'three', 'build');
const addonsDir = path.join(__dirname, 'node_modules', 'three', 'examples', 'jsm');
const publicDir = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.bin': 'application/octet-stream' };
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(data));
}
// version of the game: changes on every new deploy, so installed apps know to update
const VERSION = (() => {
  if (process.env.RENDER_GIT_COMMIT) return process.env.RENDER_GIT_COMMIT.slice(0, 12);
  const crypto = require('crypto');
  const h = crypto.createHash('sha1');
  const walk = dir => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p); else h.update(f.name).update(fs.readFileSync(p));
    }
  };
  try { walk(path.join(__dirname, 'public')); h.update(fs.readFileSync(__filename)); } catch {}
  return h.digest('hex').slice(0, 12);
})();
// the old address (g-ns.onrender.com) sends everyone to the new one when REDIRECT_TO is set
const REDIRECT_TO = (process.env.REDIRECT_TO || '').replace(/\/+$/, '');
const MOVED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gun Bloodshot moved</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;
font-family:system-ui,sans-serif;text-align:center}img{width:120px;border-radius:24px}a{color:#ff4d4d;font-weight:800;font-size:20px}</style></head>
<body><div><img src="${REDIRECT_TO}/icons/icon-192.png" alt=""><h1>Gun Bloodshot has a new home!</h1>
<p><a href="${REDIRECT_TO}/">${REDIRECT_TO.replace('https://', '')}</a></p>
<p style="opacity:.8">Taking you there… If you installed the app, install it again from the new link.</p></div>
<script>try{navigator.serviceWorker&&navigator.serviceWorker.getRegistrations().then(r=>r.forEach(x=>x.unregister()))}catch(e){}
setTimeout(function(){location.replace(${JSON.stringify(REDIRECT_TO + '/')})},2500)</script></body></html>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const urlPath = decodeURIComponent(url.pathname);
  if (REDIRECT_TO) {
    if (urlPath === '/' || urlPath === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return res.end(MOVED_PAGE);
    }
    res.writeHead(301, { Location: REDIRECT_TO + req.url });
    return res.end();
  }

  if (urlPath === '/api/version') return json(res, 200, { v: VERSION });
  if (urlPath === '/api/rooms') {
    return json(res, 200, [...rooms.values()].map(r => ({ mode: r.mode, map: r.mapId, humans: r.humans.length })).filter(r => r.humans > 0));
  }
  if (urlPath === '/api/models') {
    let files = [];
    try { files = fs.readdirSync(path.join(publicDir, 'models', 'guns')).filter(f => /\.(glb|gltf)$/i.test(f)); } catch {}
    return json(res, 200, files);
  }
  if (urlPath === '/api/sets' && req.method === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().trim();
    const hits = savedSets.filter(s => !q || s.name.toLowerCase().includes(q) || s.author.toLowerCase().includes(q) ||
      WEAPONS[s.primary].name.toLowerCase().includes(q) || WEAPONS[s.secondary].name.toLowerCase().includes(q));
    return json(res, 200, hits.slice(-60).reverse());
  }
  if (urlPath === '/api/sets' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      if (!rateOk(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many sets, wait a minute.' });
      let data;
      try { data = JSON.parse(body); } catch { return json(res, 400, { error: 'bad data' }); }
      const set = cleanSet(data.set);
      set.author = cleanName(data.author);
      set.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      savedSets.push(set);
      if (savedSets.length > 5000) savedSets.shift();
      saveSetsSoon();
      json(res, 200, set);
    });
    return;
  }

  let base = publicDir, rel = urlPath === '/' ? 'index.html' : urlPath;
  if (urlPath.startsWith('/vendor/addons/')) { base = addonsDir; rel = urlPath.slice('/vendor/addons/'.length); }
  else if (urlPath.startsWith('/vendor/')) { base = vendorDir; rel = urlPath.slice('/vendor/'.length); }
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server });
wss.on('connection', ws => {
  if (REDIRECT_TO) { ws.close(); return; }
  let room = null, p = null;
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'join') {
      if (room && p) room.leave(p);
      room = getRoom(msg.mode, msg.map);
      p = room.newEntity(false, ws);
      room.join(p, msg);
      return;
    }
    if (!room || !p || !p.joined) return;
    switch (msg.t) {
      case 'rename': {
        const old = p.name;
        p.name = cleanName(msg.name);
        if (old !== p.name) room.broadcast({ t: 'info', text: `${old} is now ${p.name}` });
        break;
      }
      case 'set': p.nextSet = cleanSet(msg.set); break;
      case 'pos':
        if (p.dead || msg.seq !== p.spawnSeq) return;
        if ([msg.x, msg.y, msg.z, msg.yaw, msg.pitch].every(Number.isFinite)) {
          if (Math.hypot(msg.x - p.x, msg.z - p.z) < 8) {
            p.vx = (msg.x - p.x) * 20; p.vz = (msg.z - p.z) * 20;
            p.x = msg.x; p.y = msg.y; p.z = msg.z;
          }
          p.yaw = msg.yaw; p.pitch = msg.pitch;
          p.crouch = !!msg.c; p.slide = !!msg.s; p.air = !!msg.a;
        }
        break;
      case 'weapon': if (room.loadout(p).includes(msg.weapon)) p.weapon = msg.weapon; break;
      case 'shoot': room.handleShot(p, msg); break;
      case 'ability': room.useAbility(p, msg); break;
    }
  });
  ws.on('close', () => { if (room && p) room.leave(p); });
});

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  for (const [key, room] of rooms) if (!room.tick(dt)) rooms.delete(key);
}, 1000 / TICK);

server.listen(PORT, () => console.log(`G-ns server running on http://localhost:${PORT}`));
