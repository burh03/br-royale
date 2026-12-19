import { Room, Client } from 'colyseus';
import { Schema, MapSchema, type } from '@colyseus/schema';
import {
  SLOTS, WEAPONS, WeaponId, ZONE, EYE, VEHICLES, VehicleKind, LootKind, LOOT_WEIGHTS, SCOPES, SCOPE_IDS, ScopeId,
  buildings, towns, covers, heightAt, solidAt, surfaceAt, blocked, isRoad, step, Input,
} from '../shared/game';

class Player extends Schema {
  @type('string') name = ''; @type('number') x = 0; @type('number') y = 0; @type('number') z = 0;
  @type('number') vy = 0; @type('number') yaw = 0; @type('uint8') stance = 0;
  @type('number') hp = 100; @type('number') armor = 0; @type('boolean') helmet = false;
  @type('boolean') alive = true; @type('boolean') bot = false;
  @type('string') weapon = 'pistol'; @type('string') other = ''; @type('uint8') ammo = 15; @type('boolean') reloading = false;
  @type('uint8') meds = 0; @type('uint8') nades = 2; @type('string') vehicle = '';
  @type('uint16') kills = 0; @type('uint32') seq = 0;
  @type('uint8') scopes = 0; // scope items you own (bit flags, see SCOPES in shared/game.ts)
  @type('boolean') voice = false; @type('boolean') talk = false; // voice chat joined / currently speaking
}
class Loot extends Schema { @type('string') kind = ''; @type('number') x = 0; @type('number') y = 0; @type('number') z = 0; }
class Vehicle extends Schema {
  @type('string') kind = 'jeep'; @type('number') x = 0; @type('number') y = 0; @type('number') z = 0; @type('number') yaw = 0;
  @type('number') speed = 0; @type('number') hp = 300; @type('string') driver = ''; @type('string') rider = '';
}
class Nade extends Schema { @type('number') x = 0; @type('number') y = 0; @type('number') z = 0; }
class State extends Schema {
  @type({ map: Player }) players = new MapSchema<Player>();
  @type({ map: Loot }) loot = new MapSchema<Loot>();
  @type({ map: Vehicle }) vehicles = new MapSchema<Vehicle>();
  @type({ map: Nade }) nades = new MapSchema<Nade>();
  @type('string') phase = 'lobby'; @type('number') countdown = 20; @type('boolean') fill = true;
  @type('number') zx = 0; @type('number') zz = 0; @type('number') zr = 380;
  @type('number') nx = 0; @type('number') nz = 0; @type('number') nr = 230; @type('string') winner = '';
  @type('number') zt = 0; @type('boolean') shrinking = false;
}
type Drive = { t: number; s: number; b: boolean };
type Brain = {
  cooldown: number; reloadT: number; ammo: Record<WeaponId, number>; damage: number; budget: number; tx: number; tz: number;
  think: number; target: string; drive: Drive; nadeCd: number; healCd: number; loot: string;
};
type Bullet = { x: number; y: number; z: number; vx: number; vy: number; vz: number; owner: string; w: WeaponId; life: number; dist: number; snd: boolean };
type Grenade = { vx: number; vy: number; vz: number; t: number; owner: string };

const freshAmmo = () => Object.fromEntries(Object.entries(WEAPONS).map(([k, w]) => [k, w.mag])) as Record<WeaponId, number>;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : 0));
const altitude = (p: { x: number; y: number; z: number }) => p.y - heightAt(p.x, p.z);

export class BattleRoom extends Room<State> {
  maxClients = SLOTS;
  data = new Map<string, Brain>();
  bullets: Bullet[] = [];
  grenades = new Map<string, Grenade>();
  roadT = new Map<string, number>();
  chatAt = new Map<string, number>();
  stage = 0; zoneT = 0; from = { x: 0, z: 0, r: 380 }; time = 0; uid = 0;

  onCreate() {
    this.setState(new State());
    this.world();
    this.onMessage('input', (c, i: Input) => {
      const p = this.state.players.get(c.sessionId), d = this.data.get(c.sessionId);
      if (!p?.alive || p.vehicle || this.state.phase !== 'play' || ![i?.dt, i?.mx, i?.mz, i?.yaw, i?.seq].every(Number.isFinite)) return;
      const dt = Math.min(Math.max(i.dt, 0), 0.05, d.budget); // stops speed hacks
      d.budget -= dt;
      step(p, { ...i, dt, stance: [0, 1, 2].includes(i.stance) ? i.stance : 0 });
      p.yaw = i.yaw; p.stance = [0, 1, 2].includes(i.stance) ? i.stance : 0; p.seq = i.seq;
    });
    this.onMessage('drive', (c, m: Drive) => {
      const p = this.state.players.get(c.sessionId), d = this.data.get(c.sessionId), v = this.state.vehicles.get(p?.vehicle);
      if (p?.alive && v && v.driver === c.sessionId) d.drive = { t: clamp(m?.t, -1, 1), s: clamp(m?.s, -1, 1), b: !!m?.b };
    });
    this.onMessage('fire', (c, m: { x: number; y: number; z: number }) => {
      const len = Math.hypot(m?.x, m?.y, m?.z);
      if (len > 0.5 && len < 1.5) this.fire(c.sessionId, m.x / len, m.y / len, m.z / len);
    });
    this.onMessage('throw', (c, m: { x: number; y: number; z: number }) => {
      const len = Math.hypot(m?.x, m?.y, m?.z);
      if (len > 0.5 && len < 1.5) this.throwNade(c.sessionId, m.x / len, m.y / len, m.z / len);
    });
    this.onMessage('name', (c, n: string) => { const p = this.state.players.get(c.sessionId); if (p && typeof n === 'string') p.name = n.trim().slice(0, 12) || 'Player'; });

    // ----- voice chat: the server only relays the WebRTC handshake, audio goes player to player -----
    this.onMessage('voice', (c, v: boolean) => { const p = this.state.players.get(c.sessionId); if (p) { p.voice = !!v; if (!v) p.talk = false; } });
    this.onMessage('talk', (c, v: boolean) => { const p = this.state.players.get(c.sessionId); if (p?.voice) p.talk = !!v; });
    this.onMessage('rtc', (c, m: { to: string; d: any }) => {
      const a = this.state.players.get(c.sessionId), b = this.state.players.get(m?.to);
      if (!a?.voice || !b?.voice || b.bot || !m.d || JSON.stringify(m.d).length > 6000) return;
      this.clients.find(x => x.sessionId === m.to)?.send('rtc', { from: c.sessionId, d: m.d });
    });
    // ----- text chat: everyone hears the living, the dead only talk to the dead -----
    this.onMessage('chat', (c, t: string) => {
      const p = this.state.players.get(c.sessionId), now = Date.now();
      if (!p || typeof t !== 'string' || now - (this.chatAt.get(c.sessionId) ?? 0) < 700) return;
      t = t.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
      if (!t) return;
      this.chatAt.set(c.sessionId, now);
      const msg = { name: p.name, text: t, dead: !p.alive };
      for (const cl of this.clients) if (p.alive || this.state.players.get(cl.sessionId)?.alive === false) cl.send('chat', msg);
    });

    this.onMessage('reload', c => this.reload(c.sessionId));
    this.onMessage('use', c => this.use(c.sessionId));
    this.onMessage('heal', c => this.heal(c.sessionId));
    this.onMessage('swap', c => this.swap(c.sessionId));
    this.onMessage('fill', (_c, v: boolean) => { if (this.state.phase === 'lobby') this.state.fill = !!v; });
    this.onMessage('start', () => { if (this.state.phase === 'lobby') this.state.countdown = Math.min(this.state.countdown, 3); });
    this.setSimulationInterval(ms => this.tick(Math.min(ms / 1000, 0.1)), 1000 / 30);
  }
  onJoin(c: Client, o: { name?: string }) {
    this.add(c.sessionId, String(o?.name || 'Player').slice(0, 12), false);
  }
  onLeave(c: Client) { this.unseat(c.sessionId); this.state.players.delete(c.sessionId); this.data.delete(c.sessionId); this.chatAt.delete(c.sessionId); }

  // ---------- world: loot and vehicles ----------
  roll(): LootKind {
    const e = Object.entries(LOOT_WEIGHTS) as [LootKind, number][];
    let r = Math.random() * e.reduce((a, [, w]) => a + w, 0);
    for (const [k, w] of e) if ((r -= w) <= 0) return k;
    return 'medkit';
  }
  spawnLoot(kind: string, x: number, z: number) {
    const l = new Loot(); l.kind = kind; l.x = x; l.z = z; l.y = heightAt(x, z);
    this.state.loot.set('l' + ++this.uid, l);
  }
  spawnVehicle(x: number, z: number) {
    const y = heightAt(x, z);
    if (y < 1.5 || blocked(x, z, y, 3.2)) return;
    const v = new Vehicle(), kind: VehicleKind = Math.random() < 0.5 ? 'jeep' : 'buggy';
    v.kind = kind; v.hp = VEHICLES[kind].hp; v.x = x; v.z = z; v.y = y; v.yaw = Math.random() * 6.28;
    this.state.vehicles.set('v' + ++this.uid, v);
  }
  world() {
    for (const b of buildings) for (let k = 0; k < 4; k++) this.spawnLoot(this.roll(), b.x + (Math.random() - 0.5) * (b.w - 3), b.z + (Math.random() - 0.5) * (b.d - 3));
    for (const [cx, cz] of towns) for (let k = 0; k < 8; k++) {
      const x = cx + (Math.random() - 0.5) * 70, z = cz + (Math.random() - 0.5) * 70;
      if (heightAt(x, z) > 1) this.spawnLoot(this.roll(), x, z);
    }
    for (let k = 0; k < 60; k++) {
      const a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * 300, x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (heightAt(x, z) > 1.5 && heightAt(x, z) < 45) this.spawnLoot(this.roll(), x, z);
    }
    for (const [cx, cz] of towns) for (let k = 0; k < 3; k++) this.spawnVehicle(cx + (Math.random() - 0.5) * 70, cz + (Math.random() - 0.5) * 70);
    for (let k = 0; k < 14; k++) { const a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * 290; this.spawnVehicle(Math.cos(a) * r, Math.sin(a) * r); }
  }

  add(id: string, name: string, bot: boolean) {
    const p = new Player(); p.name = name; p.bot = bot;
    let x = 0, z = 0, tries = 0;
    do { const a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * 290; x = Math.cos(a) * r; z = Math.sin(a) * r; }
    while ((heightAt(x, z) < 1.5 || blocked(x, z, heightAt(x, z), 1)) && ++tries < 200);
    p.x = x; p.z = z; p.y = heightAt(x, z);
    this.state.players.set(id, p);
    this.data.set(id, { cooldown: 0, reloadT: 0, ammo: freshAmmo(), damage: 0, budget: 0.2, tx: x, tz: z, think: 0, target: '', drive: { t: 0, s: 0, b: false }, nadeCd: 0, healCd: 0, loot: '' });
  }

  // ---------- inventory ----------
  swap(id: string) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (!p?.alive || !p.other || p.vehicle) return;
    [p.weapon, p.other] = [p.other, p.weapon];
    p.ammo = d.ammo[p.weapon as WeaponId]; p.reloading = false; d.cooldown = 0.5;
  }
  useful(p: Player, kind: string) {
    if (kind in WEAPONS) return WEAPONS[kind as WeaponId].tier > WEAPONS[p.weapon as WeaponId].tier;
    return kind === 'medkit' ? p.meds < 3 : kind === 'armor' ? p.armor <= 0 : kind === 'helmet' ? !p.helmet : false;
  }
  pickup(id: string, lid: string) {
    const p = this.state.players.get(id), d = this.data.get(id), l = this.state.loot.get(lid);
    if (!p || !l) return false;
    const k = l.kind;
    if (k in WEAPONS) {
      const w = k as WeaponId;
      if (p.weapon === w || p.other === w) { d.ammo[w] = WEAPONS[w].mag; if (p.weapon === w) p.ammo = d.ammo[w]; } // already have it: refill
      else {
        if (p.other) this.spawnLoot(p.weapon, p.x + 0.9, p.z + 0.9); // bag full: drop what you were holding
        else p.other = p.weapon;
        p.weapon = w; p.ammo = d.ammo[w] = WEAPONS[w].mag; p.reloading = false; d.cooldown = 0.4;
      }
    } else if (k in SCOPES) {
      const bit = SCOPES[k as ScopeId].bit;
      if (p.scopes & bit) return false; // already have this scope: leave it on the ground
      p.scopes |= bit;
    } else if (k === 'medkit') p.meds = Math.min(4, p.meds + 1);
    else if (k === 'armor') p.armor = 100;
    else if (k === 'helmet') p.helmet = true;
    else if (k === 'grenade') p.nades = Math.min(5, p.nades + 1);
    this.state.loot.delete(lid);
    return true;
  }
  heal(id: string) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (!p?.alive || p.meds <= 0 || p.hp >= 100 || d.healCd > 0) return;
    p.meds--; p.hp = Math.min(100, p.hp + 45); d.healCd = 1.5;
  }
  use(id: string) {
    const p = this.state.players.get(id);
    if (!p?.alive || this.state.phase !== 'play') return;
    if (p.vehicle) return this.exitVehicle(id);
    if (altitude(p) > 3) return;
    let best = '', bd = 3;
    this.state.loot.forEach((l, k) => { const d = Math.hypot(l.x - p.x, l.z - p.z); if (d < bd) { bd = d; best = k; } });
    if (best && this.pickup(id, best)) return;
    let bv = '', vd = 5;
    this.state.vehicles.forEach((v, k) => {
      const d = Math.hypot(v.x - p.x, v.z - p.z);
      if (d < vd && (!v.driver || (!v.rider && VEHICLES[v.kind as VehicleKind].seats > 1))) { vd = d; bv = k; }
    });
    if (bv) this.enter(id, bv);
  }

  // ---------- vehicles ----------
  enter(id: string, vid: string) {
    const p = this.state.players.get(id), v = this.state.vehicles.get(vid);
    if (!p || !v) return;
    if (!v.driver) v.driver = id; else v.rider = id;
    p.vehicle = vid; p.stance = 0; p.reloading = false;
    this.data.get(id).drive = { t: 0, s: 0, b: false };
  }
  unseat(id: string) {
    const p = this.state.players.get(id);
    if (!p?.vehicle) return null;
    const v = this.state.vehicles.get(p.vehicle); p.vehicle = '';
    if (!v) return null;
    if (v.driver === id) { v.driver = v.rider; v.rider = ''; } else if (v.rider === id) v.rider = '';
    return v;
  }
  exitVehicle(id: string) {
    const p = this.state.players.get(id), v = this.unseat(id);
    if (!p || !v) return;
    for (const side of [2.6, -2.6]) {
      const x = v.x + Math.cos(v.yaw) * side, z = v.z - Math.sin(v.yaw) * side;
      if (!blocked(x, z, heightAt(x, z), 0.5)) { p.x = x; p.z = z; break; }
    }
    p.y = heightAt(p.x, p.z); p.vy = 0;
  }
  hurtVehicle(vid: string, v: Vehicle, amount: number, by: string) {
    if (!this.state.vehicles.has(vid)) return;
    v.hp -= amount;
    if (v.hp > 0) return;
    for (const o of [v.driver, v.rider]) { const p = this.state.players.get(o); if (p) { p.vehicle = ''; p.x = v.x; p.z = v.z; p.y = v.y; } }
    v.driver = v.rider = '';
    this.state.vehicles.delete(vid);
    this.explode(v.x, v.y + 1, v.z, 10, 110, by, 'Vehicle explosion');
  }
  explode(x: number, y: number, z: number, r: number, dmg: number, by: string, how: string) {
    this.broadcast('boom', { x, y, z, r });
    this.state.players.forEach((p, id) => {
      const d = Math.hypot(p.x - x, p.y + 1 - y, p.z - z);
      if (p.alive && d < r) this.damage(id, dmg * (1 - d / r), by, how, false, { x, z });
    });
    for (const [vid, v] of [...this.state.vehicles.entries()]) {
      const d = Math.hypot(v.x - x, v.y - y, v.z - z);
      if (d < r) this.hurtVehicle(vid, v, dmg * 2.5 * (1 - d / r), by);
    }
  }
  tickVehicles(dt: number) {
    const s = this.state;
    s.vehicles.forEach((v, vid) => {
      const spec = VEHICLES[v.kind as VehicleKind], dr = this.data.get(v.driver), inp = dr?.drive ?? { t: 0, s: 0, b: false };
      const max = spec.max * (isRoad(v.x, v.z) ? 1 : 0.8);
      if (inp.b) v.speed *= Math.max(0, 1 - 4 * dt);
      else if (inp.t !== 0) v.speed += (inp.t * (inp.t > 0 ? max : max * 0.4) - v.speed) * Math.min(1, spec.acc * dt);
      else v.speed *= Math.max(0, 1 - 0.8 * dt);
      if (!dr) v.speed *= Math.max(0, 1 - 2 * dt);
      v.yaw -= inp.s * spec.turn * clamp(v.speed / 8, -1, 1) * dt;
      const dx = Math.sin(v.yaw) * v.speed * dt, dz = Math.cos(v.yaw) * v.speed * dt, dist = Math.hypot(dx, dz);
      if (dist > 0 && blocked(v.x + dx, v.z + dz, v.y, 1.7, dist * 0.9 + 0.01)) {
        const sp = Math.abs(v.speed);
        v.speed *= -0.25;
        if (sp > 7) { this.hurtVehicle(vid, v, sp * 3.5, v.driver); if (!s.vehicles.has(vid)) return; }
      } else { v.x += dx; v.z += dz; }
      v.y = heightAt(v.x, v.z);
      if (Math.abs(v.speed) > 5 && v.driver) s.players.forEach((p, pid) => { // run people over
        if (!p.alive || p.vehicle || Math.hypot(p.x - v.x, p.z - v.z) > 2.2 || Math.abs(p.y - v.y) > 2.5) return;
        if (this.time - (this.roadT.get(pid) ?? -9) < 0.6) return;
        this.roadT.set(pid, this.time);
        this.damage(pid, Math.abs(v.speed) * 4, v.driver, 'Roadkill', false, { x: v.x, z: v.z });
      });
    });
    s.players.forEach(p => { // passengers ride along
      if (!p.vehicle) return;
      const v = s.vehicles.get(p.vehicle);
      if (!v) { p.vehicle = ''; return; }
      p.x = v.x; p.y = v.y; p.z = v.z; p.yaw = v.yaw;
    });
  }

  // ---------- weapons, grenades ----------
  fire(id: string, x: number, y: number, z: number) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (this.state.phase !== 'play' || !p?.alive || p.vehicle || p.reloading || d.cooldown > 0.02 || altitude(p) > 6) return;
    if (p.ammo <= 0) return this.reload(id);
    const w = p.weapon as WeaponId, s = WEAPONS[w], j = () => (Math.random() - 0.5) * s.spread * 2;
    d.cooldown = s.rate; p.ammo--; d.ammo[w] = p.ammo;
    for (let n = 0; n < s.pellets; n++) {
      const b: Bullet = { x: p.x, y: p.y + EYE[p.stance], z: p.z, vx: (x + j()) * s.speed, vy: (y + j()) * s.speed, vz: (z + j()) * s.speed, owner: id, w, life: s.pellets > 1 ? 0.5 : 1.5, dist: 0, snd: n === 0 };
      this.bullets.push(b);
      this.broadcast('shot', b);
    }
  }
  reload(id: string) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (!p?.alive || p.vehicle || p.reloading || p.ammo >= WEAPONS[p.weapon as WeaponId].mag) return;
    p.reloading = true; d.reloadT = WEAPONS[p.weapon as WeaponId].reload;
  }
  throwNade(id: string, x: number, y: number, z: number) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (this.state.phase !== 'play' || !p?.alive || p.vehicle || p.nades <= 0 || d.nadeCd > 0 || altitude(p) > 6) return;
    p.nades--; d.nadeCd = 1;
    const n = new Nade(); n.x = p.x; n.y = p.y + EYE[p.stance]; n.z = p.z;
    const nid = 'n' + ++this.uid;
    this.state.nades.set(nid, n);
    this.grenades.set(nid, { vx: x * 17, vy: y * 17 + 3, vz: z * 17, t: 2.6, owner: id });
  }
  tickNades(dt: number) {
    this.grenades.forEach((g, nid) => {
      const n = this.state.nades.get(nid);
      if (!n) { this.grenades.delete(nid); return; }
      g.vy -= 14 * dt;
      let nx = n.x + g.vx * dt, ny = n.y + g.vy * dt, nz = n.z + g.vz * dt;
      const gr = heightAt(nx, nz) + 0.12;
      if (ny < gr) { ny = gr; g.vy = Math.abs(g.vy) * 0.35; g.vx *= 0.7; g.vz *= 0.7; if (g.vy < 1) g.vy = 0; }
      if (solidAt(nx, ny, nz)) { g.vx *= -0.4; g.vz *= -0.4; nx = n.x; nz = n.z; }
      n.x = nx; n.y = ny; n.z = nz;
      if ((g.t -= dt) <= 0) { this.state.nades.delete(nid); this.grenades.delete(nid); this.explode(n.x, n.y, n.z, 9, 130, g.owner, 'Grenade'); }
    });
  }
  damage(id: string, amount: number, by: string, how: string, head = false, from?: { x: number; z: number }) {
    const p = this.state.players.get(id);
    if (!p?.alive) return;
    if (head && p.helmet) amount *= 0.6;
    if (p.armor > 0 && how !== 'zone') { const ab = Math.min(p.armor, amount * 0.5); p.armor -= ab; amount -= ab; }
    const dealt = Math.min(p.hp, amount), a = this.data.get(by);
    p.hp -= dealt;
    if (a && by !== id) { a.damage += dealt; this.clients.find(c => c.sessionId === by)?.send('hit'); }
    if (from) this.clients.find(c => c.sessionId === id)?.send('dmg', from);
    if (p.hp > 0) return;
    p.alive = false; p.talk = false;
    this.unseat(id);
    for (const [i, w] of [p.weapon, p.other].filter(w => w && w !== 'pistol').entries()) this.spawnLoot(w, p.x + i * 0.9, p.z); // death drop
    if (p.meds) this.spawnLoot('medkit', p.x - 0.9, p.z);
    SCOPE_IDS.filter(sid => p.scopes & SCOPES[sid].bit).forEach((sid, i) => this.spawnLoot(sid, p.x - 0.9, p.z + 0.9 * (i + 1))); // scopes drop too
    const killer = this.state.players.get(by);
    if (killer && by !== id) killer.kills++;
    this.broadcast('kill', `${killer && by !== id ? killer.name : 'Blue Zone'} eliminated ${p.name} (${how})`);
    this.stats(id);
  }
  stats(id: string) {
    const p = this.state.players.get(id);
    this.clients.find(c => c.sessionId === id)?.send('stats', { kills: p.kills, damage: Math.round(this.data.get(id).damage), time: Math.round(this.time) });
  }
  nextCircle() {
    const s = this.state, z = ZONE[this.stage];
    const a = Math.random() * 6.28, r = Math.random() * Math.max(0, s.zr - z.r) * 0.7;
    this.from = { x: s.zx, z: s.zz, r: s.zr };
    s.nx = s.zx + Math.cos(a) * r; s.nz = s.zz + Math.sin(a) * r; s.nr = z.r; this.zoneT = 0;
  }
  tick(dt: number) {
    const s = this.state;
    if (s.phase === 'lobby') {
      const enough = s.fill ? s.players.size > 0 : s.players.size > 1;
      s.countdown = enough ? s.countdown - dt : 20;
      if (s.countdown <= 0) {
        this.lock();
        if (s.fill) for (let i = 1; s.players.size < SLOTS; i++) this.add('bot' + i, 'Bot_' + i, true);
        s.players.forEach(p => { p.y = heightAt(p.x, p.z) + 300; p.vy = 0; }); // everyone jumps from the plane
        s.phase = 'play'; this.nextCircle();
      }
      return;
    }
    if (s.phase !== 'play') return;
    this.time += dt;
    // blue zone
    const z = ZONE[this.stage];
    this.zoneT += dt;
    const k = Math.min(1, Math.max(0, (this.zoneT - z.wait) / z.shrink));
    s.zx = this.from.x + (s.nx - this.from.x) * k; s.zz = this.from.z + (s.nz - this.from.z) * k; s.zr = this.from.r + (s.nr - this.from.r) * k;
    s.shrinking = this.zoneT >= z.wait; s.zt = Math.max(0, s.shrinking ? z.wait + z.shrink - this.zoneT : z.wait - this.zoneT);
    if (k === 1 && this.stage < ZONE.length - 1) { this.stage++; this.nextCircle(); }

    s.players.forEach((p, id) => {
      const d = this.data.get(id);
      if (!p.alive) return;
      d.cooldown -= dt; d.nadeCd -= dt; d.healCd -= dt; d.budget = Math.min(0.25, d.budget + dt);
      if (p.reloading && (d.reloadT -= dt) <= 0) { p.reloading = false; p.ammo = d.ammo[p.weapon as WeaponId] = WEAPONS[p.weapon as WeaponId].mag; }
      if (Math.hypot(p.x - s.zx, p.z - s.zz) > s.zr) this.damage(id, z.dps * dt, '', 'zone');
      if (p.bot && p.alive) this.bot(id, p, d, dt);
    });
    this.tickVehicles(dt);
    this.tickNades(dt);
    this.moveBullets(dt);
    const alive = [...s.players.entries()].filter(([, p]) => p.alive);
    if (alive.length <= 1) {
      s.phase = 'over'; s.winner = alive[0]?.[1].name ?? 'Nobody';
      if (alive[0]) this.stats(alive[0][0]);
    }
  }

  // ---------- bullet impacts (the client draws holes, dust, blood and sparks from these) ----------
  // kind: 0 ground · 1 wall · 2 tree · 3 rock · 4 player · 5 vehicle
  mark(k: number, x: number, y: number, z: number, nx: number, ny: number, nz: number) {
    this.broadcast('hole', [k, x, y, z, nx, ny, nz].map(v => Math.round(v * 100) / 100));
  }
  splat(k: number, b: Bullet) { // hit a player or vehicle: the "surface" faces back along the bullet
    const l = Math.hypot(b.vx, b.vy, b.vz) || 1;
    this.mark(k, b.x, b.y, b.z, -b.vx / l, -b.vy / l, -b.vz / l);
  }
  impact(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    let lo = 0, hi = 1; // find the exact point where the bullet entered the solid
    for (let i = 0; i < 5; i++) {
      const m = (lo + hi) / 2;
      if (solidAt(ax + (bx - ax) * m, ay + (by - ay) * m, az + (bz - az) * m)) hi = m; else lo = m;
    }
    const h = surfaceAt(ax + (bx - ax) * hi, ay + (by - ay) * hi, az + (bz - az) * hi);
    this.mark(h.k, h.x, h.y, h.z, h.nx, h.ny, h.nz);
  }
  moveBullets(dt: number) {
    this.bullets = this.bullets.filter(b => {
      const sp = Math.hypot(b.vx, b.vy, b.vz), steps = Math.ceil((sp * dt) / 0.25), h = dt / steps, s = WEAPONS[b.w];
      for (let n = 0; n < steps; n++) {
        const px = b.x, py = b.y, pz = b.z;
        b.vy -= 9.8 * h; b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h; b.dist += sp * h;
        if (solidAt(b.x, b.y, b.z)) { this.impact(px, py, pz, b.x, b.y, b.z); return false; }
        const fall = b.dist <= s.range * 0.5 ? 1 : Math.max(0.4, 1 - (b.dist - s.range * 0.5) / (s.range * 1.2)); // damage drops with distance
        for (const [vid, v] of this.state.vehicles.entries()) {
          if (b.owner === v.driver || b.owner === v.rider) continue;
          if (Math.hypot(b.x - v.x, b.z - v.z) < 1.7 && b.y > v.y && b.y < v.y + 1.8) { this.splat(5, b); this.hurtVehicle(vid, v, s.dmg * 0.6 * fall, b.owner); return false; }
        }
        for (const [id, p] of this.state.players.entries()) {
          if (id === b.owner || !p.alive || p.vehicle) continue;
          const dx = Math.hypot(b.x - p.x, b.z - p.z), up = b.y - p.y, top = EYE[p.stance] + 0.25;
          if (dx > 0.55 || up < 0 || up > top) continue;
          const head = up > top - 0.4 && dx < 0.3, limb = !head && (up < top * 0.45 || dx > 0.35), o = this.state.players.get(b.owner);
          this.splat(4, b);
          this.damage(id, s.dmg * fall * (head ? s.head : limb ? 0.7 : 1), b.owner, s.name + (head ? ' headshot' : ''), head, o && { x: o.x, z: o.z });
          return false;
        }
      }
      return (b.life -= dt) > 0;
    });
  }

  // ---------- bots ----------
  seekLoot(p: Player, d: Brain) {
    const cur = this.state.loot.get(d.loot);
    if (cur && this.useful(p, cur.kind)) return true;
    d.loot = ''; let bd = 70;
    this.state.loot.forEach((l, k) => {
      const dist = Math.hypot(l.x - p.x, l.z - p.z);
      if (dist < bd && this.useful(p, l.kind)) { bd = dist; d.loot = k; }
    });
    const l = this.state.loot.get(d.loot);
    if (l) { d.tx = l.x; d.tz = l.z; return true; }
    return false;
  }
  bot(id: string, p: Player, d: Brain, dt: number) {
    const s = this.state, alt = altitude(p), ws = WEAPONS[p.weapon as WeaponId];
    if (p.hp < 55 && p.meds > 0) this.heal(id);
    if (d.loot && alt < 6) {
      const l = s.loot.get(d.loot);
      if (!l) d.loot = '';
      else if (Math.hypot(l.x - p.x, l.z - p.z) < 2) { if (this.useful(p, l.kind)) this.pickup(id, d.loot); d.loot = ''; }
    }
    if ((d.think -= dt) <= 0) {
      d.think = 0.4 + Math.random() * 0.4;
      const prev = d.target; let best = this.time < 40 || alt > 6 ? 0 : Math.max(45, Math.min(110, ws.range * 0.6)); d.target = ''; // peace while everyone lands
      s.players.forEach((o, oid) => {
        const dist = Math.hypot(o.x - p.x, o.z - p.z);
        if (oid === id || !o.alive || o.vehicle || dist >= best) return;
        for (let t = 1; t < dist; t += 1) {
          const f = t / dist;
          if (solidAt(p.x + (o.x - p.x) * f, p.y + 1.5 + (o.y - p.y) * f, p.z + (o.z - p.z) * f)) return;
        }
        best = dist; d.target = oid;
        if (oid !== prev) d.cooldown = 1; // reaction time
      });
      const enemy = s.players.get(d.target);
      if (enemy && p.hp < 50) { // hide behind the nearest tree or rock
        const c = covers.reduce((a, b) => (Math.hypot(b.x - p.x, b.z - p.z) < Math.hypot(a.x - p.x, a.z - p.z) ? b : a));
        const len = Math.hypot(c.x - enemy.x, c.z - enemy.z) || 1;
        d.tx = c.x + ((c.x - enemy.x) / len) * (c.r + 0.8); d.tz = c.z + ((c.z - enemy.z) / len) * (c.r + 0.8);
      } else if (enemy) { d.tx = p.x + (Math.random() - 0.5) * 10; d.tz = p.z + (Math.random() - 0.5) * 10; }
      else if (alt < 6 && this.seekLoot(p, d)) { /* heading to loot */ }
      else if (Math.hypot(d.tx - p.x, d.tz - p.z) < 3 || Math.random() < 0.08) {
        const a = Math.random() * 6.28, r = Math.random() * Math.min(s.nr, 200) * 0.8;
        d.tx = s.nx + Math.cos(a) * r; d.tz = s.nz + Math.sin(a) * r;
      }
      if (Math.hypot(p.x - s.zx, p.z - s.zz) > s.zr - 5) { d.tx = s.nx; d.tz = s.nz; d.loot = ''; }
    }
    const enemy = s.players.get(d.target);
    const move = Math.atan2(d.tx - p.x, d.tz - p.z), far = Math.hypot(d.tx - p.x, d.tz - p.z) > 1;
    const before = Math.abs(p.x) + Math.abs(p.z);
    const look = enemy?.alive ? Math.atan2(enemy.x - p.x, enemy.z - p.z) : move;
    // movement is relative to where the bot looks
    step(p, { seq: 0, dt: dt * 0.85, mx: far ? -Math.sin(move - look) : 0, mz: far ? Math.cos(move - look) : 0, yaw: look, sprint: !enemy, jump: false, stance: 0 });
    p.yaw = look;
    if (alt < 6 && far && Math.abs(Math.abs(p.x) + Math.abs(p.z) - before) < 0.01) { d.tx = p.x + (Math.random() - 0.5) * 30; d.tz = p.z + (Math.random() - 0.5) * 30; d.loot = ''; }
    if (enemy?.alive && d.cooldown <= 0) {
      const dist = Math.hypot(enemy.x - p.x, enemy.z - p.z), err = () => (Math.random() - 0.5) * 0.12;
      const x = (enemy.x - p.x) / dist + err(), y = (enemy.y + 1 - p.y - EYE[0]) / dist + err() + (4.9 * dist) / ws.speed ** 2, z2 = (enemy.z - p.z) / dist + err();
      const len = Math.hypot(x, y, z2);
      this.fire(id, x / len, y / len, z2 / len);
      d.cooldown += 0.3 + Math.random() * 0.6; // bots fire in slow bursts
    }
  }
}
