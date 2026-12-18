import { Room, Client } from 'colyseus';
import { Schema, MapSchema, type } from '@colyseus/schema';
import { SLOTS, WEAPONS, WeaponId, ZONE, EYE, covers, heightAt, solidAt, step, Input } from '../shared/game';

class Player extends Schema {
  @type('string') name = ''; @type('number') x = 0; @type('number') y = 0; @type('number') z = 0;
  @type('number') vy = 0; @type('number') yaw = 0; @type('uint8') stance = 0;
  @type('number') hp = 100; @type('boolean') alive = true; @type('boolean') bot = false;
  @type('string') weapon = 'm416'; @type('uint8') ammo = 30; @type('boolean') reloading = false;
  @type('uint16') kills = 0; @type('uint32') seq = 0;
}
class State extends Schema {
  @type({ map: Player }) players = new MapSchema<Player>();
  @type('string') phase = 'lobby'; @type('number') countdown = 20; @type('boolean') fill = true;
  @type('number') zx = 0; @type('number') zz = 0; @type('number') zr = 260;
  @type('number') nx = 0; @type('number') nz = 0; @type('number') nr = 110; @type('string') winner = '';
}
type Brain = { cooldown: number; reloadT: number; ammo: Record<WeaponId, number>; damage: number; budget: number; tx: number; tz: number; think: number; target: string };
type Bullet = { x: number; y: number; z: number; vx: number; vy: number; vz: number; owner: string; w: WeaponId; life: number };

export class BattleRoom extends Room<State> {
  maxClients = SLOTS;
  data = new Map<string, Brain>();
  bullets: Bullet[] = [];
  stage = 0; zoneT = 0; from = { x: 0, z: 0, r: 260 }; time = 0;

  onCreate() {
    this.setState(new State());
    this.onMessage('input', (c, i: Input) => {
      const p = this.state.players.get(c.sessionId), d = this.data.get(c.sessionId);
      if (!p?.alive || this.state.phase !== 'play' || ![i?.dt, i?.mx, i?.mz, i?.yaw, i?.seq].every(Number.isFinite)) return;
      const dt = Math.min(Math.max(i.dt, 0), 0.05, d.budget); // stops speed hacks
      d.budget -= dt;
      step(p, { ...i, dt, stance: [0, 1, 2].includes(i.stance) ? i.stance : 0 });
      p.yaw = i.yaw; p.stance = i.stance; p.seq = i.seq;
    });
    this.onMessage('fire', (c, m: { x: number; y: number; z: number }) => {
      const len = Math.hypot(m?.x, m?.y, m?.z);
      if (len > 0.5 && len < 1.5) this.fire(c.sessionId, m.x / len, m.y / len, m.z / len);
    });
    this.onMessage('name', (c, n: string) => { const p = this.state.players.get(c.sessionId); if (p && typeof n === 'string') p.name = n.trim().slice(0, 12) || 'Player'; });
    this.onMessage('reload', c => this.reload(c.sessionId));
    this.onMessage('swap', c => {
      const p = this.state.players.get(c.sessionId), d = this.data.get(c.sessionId);
      if (!p?.alive) return;
      p.weapon = p.weapon === 'm416' ? 'kar98k' : 'm416';
      p.ammo = d.ammo[p.weapon as WeaponId]; p.reloading = false; d.cooldown = 0.5;
    });
    this.onMessage('fill', (_c, v: boolean) => { if (this.state.phase === 'lobby') this.state.fill = !!v; });
    this.onMessage('start', () => { if (this.state.phase === 'lobby') this.state.countdown = Math.min(this.state.countdown, 3); });
    this.setSimulationInterval(ms => this.tick(Math.min(ms / 1000, 0.1)), 1000 / 30);
  }
  onJoin(c: Client, o: { name?: string }) {
    this.add(c.sessionId, String(o?.name || 'Player').slice(0, 12), false);
  }
  onLeave(c: Client) { this.state.players.delete(c.sessionId); this.data.delete(c.sessionId); }

  add(id: string, name: string, bot: boolean) {
    const p = new Player(); p.name = name; p.bot = bot;
    let x = 0, z = 0;
    do { x = (Math.random() - 0.5) * 240; z = (Math.random() - 0.5) * 240; } while (heightAt(x, z) < 1 || solidAt(x, heightAt(x, z) + 1, z));
    p.x = x; p.z = z; p.y = heightAt(x, z);
    this.state.players.set(id, p);
    this.data.set(id, { cooldown: 0, reloadT: 0, ammo: { m416: 30, kar98k: 5 }, damage: 0, budget: 0.2, tx: x, tz: z, think: 0, target: '' });
  }
  fire(id: string, x: number, y: number, z: number) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (this.state.phase !== 'play' || !p?.alive || p.reloading || d.cooldown > 0.02) return;
    if (p.ammo <= 0) return this.reload(id);
    const w = p.weapon as WeaponId, s = WEAPONS[w], j = () => (Math.random() - 0.5) * s.spread * 2;
    d.cooldown = s.rate; p.ammo--; d.ammo[w] = p.ammo;
    const b = { x: p.x, y: p.y + EYE[p.stance], z: p.z, vx: (x + j()) * s.speed, vy: (y + j()) * s.speed, vz: (z + j()) * s.speed, owner: id, w, life: 1.5 };
    this.bullets.push(b);
    this.broadcast('shot', b);
  }
  reload(id: string) {
    const p = this.state.players.get(id), d = this.data.get(id);
    if (!p?.alive || p.reloading || p.ammo >= WEAPONS[p.weapon as WeaponId].mag) return;
    p.reloading = true; d.reloadT = WEAPONS[p.weapon as WeaponId].reload;
  }
  damage(id: string, amount: number, by: string, how: string) {
    const p = this.state.players.get(id);
    if (!p?.alive) return;
    const dealt = Math.min(p.hp, amount), a = this.data.get(by);
    p.hp -= dealt;
    if (a) { a.damage += dealt; this.clients.find(c => c.sessionId === by)?.send('hit'); }
    if (p.hp > 0) return;
    p.alive = false;
    const killer = this.state.players.get(by);
    if (killer) killer.kills++;
    this.broadcast('kill', `${killer?.name ?? 'Blue Zone'} eliminated ${p.name} (${how})`);
    this.stats(id);
  }
  stats(id: string) {
    const p = this.state.players.get(id);
    this.clients.find(c => c.sessionId === id)?.send('stats', { kills: p.kills, damage: Math.round(this.data.get(id).damage), time: Math.round(this.time) });
  }
  nextCircle() {
    const s = this.state, z = ZONE[this.stage];
    const a = Math.random() * 6.28, r = Math.random() * Math.max(0, Math.min(s.zr, 140) - z.r) * 0.7;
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
    if (k === 1 && this.stage < ZONE.length - 1) { this.stage++; this.nextCircle(); }

    s.players.forEach((p, id) => {
      const d = this.data.get(id);
      if (!p.alive) return;
      d.cooldown -= dt; d.budget = Math.min(0.25, d.budget + dt);
      if (p.reloading && (d.reloadT -= dt) <= 0) { p.reloading = false; p.ammo = d.ammo[p.weapon as WeaponId] = WEAPONS[p.weapon as WeaponId].mag; }
      if (Math.hypot(p.x - s.zx, p.z - s.zz) > s.zr) this.damage(id, z.dps * dt, '', 'zone');
      if (p.bot && p.alive) this.bot(id, p, d, dt);
    });
    this.moveBullets(dt);
    const alive = [...s.players.entries()].filter(([, p]) => p.alive);
    if (alive.length <= 1) {
      s.phase = 'over'; s.winner = alive[0]?.[1].name ?? 'Nobody';
      if (alive[0]) this.stats(alive[0][0]);
    }
  }
  moveBullets(dt: number) {
    this.bullets = this.bullets.filter(b => {
      const steps = Math.ceil((Math.hypot(b.vx, b.vy, b.vz) * dt) / 0.25), h = dt / steps;
      for (let n = 0; n < steps; n++) {
        b.vy -= 9.8 * h; b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
        if (solidAt(b.x, b.y, b.z)) return false;
        for (const [id, p] of this.state.players.entries()) {
          if (id === b.owner || !p.alive) continue;
          const dx = Math.hypot(b.x - p.x, b.z - p.z), up = b.y - p.y, top = EYE[p.stance] + 0.25;
          if (dx > 0.55 || up < 0 || up > top) continue;
          const s = WEAPONS[b.w];
          const head = up > top - 0.4 && dx < 0.3, limb = !head && (up < top * 0.45 || dx > 0.35);
          this.damage(id, s.dmg * (head ? s.head : limb ? 0.7 : 1), b.owner, s.name + (head ? ' headshot' : ''));
          return false;
        }
      }
      return (b.life -= dt) > 0;
    });
  }
  bot(id: string, p: Player, d: Brain, dt: number) {
    const s = this.state;
    if ((d.think -= dt) <= 0) {
      d.think = 0.4 + Math.random() * 0.4;
      const prev = d.target; let best = this.time < 25 ? 0 : 45; d.target = ''; // 25s of peace after the start
      s.players.forEach((o, oid) => {
        const dist = Math.hypot(o.x - p.x, o.z - p.z);
        if (oid === id || !o.alive || dist >= best) return;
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
      else if (Math.hypot(d.tx - p.x, d.tz - p.z) < 3 || Math.random() < 0.08) {
        const a = Math.random() * 6.28, r = Math.random() * Math.min(s.nr, 120) * 0.8;
        d.tx = s.nx + Math.cos(a) * r; d.tz = s.nz + Math.sin(a) * r;
      }
      if (Math.hypot(p.x - s.zx, p.z - s.zz) > s.zr - 5) { d.tx = s.nx; d.tz = s.nz; }
    }
    const enemy = s.players.get(d.target);
    const move = Math.atan2(d.tx - p.x, d.tz - p.z), far = Math.hypot(d.tx - p.x, d.tz - p.z) > 1;
    const before = Math.abs(p.x) + Math.abs(p.z);
    const look = enemy?.alive ? Math.atan2(enemy.x - p.x, enemy.z - p.z) : move;
    // movement is relative to where the bot looks
    step(p, { seq: 0, dt: dt * 0.85, mx: far ? -Math.sin(move - look) : 0, mz: far ? Math.cos(move - look) : 0, yaw: look, sprint: !enemy, jump: false, stance: 0 });
    p.yaw = look;
    if (far && Math.abs(Math.abs(p.x) + Math.abs(p.z) - before) < 0.01) { d.tx = p.x + (Math.random() - 0.5) * 30; d.tz = p.z + (Math.random() - 0.5) * 30; }
    if (enemy?.alive && d.cooldown <= 0) {
      const dist = Math.hypot(enemy.x - p.x, enemy.z - p.z), err = () => (Math.random() - 0.5) * 0.12;
      const x = (enemy.x - p.x) / dist + err(), y = (enemy.y + 1 - p.y - EYE[0]) / dist + err() + (4.9 * dist) / WEAPONS.m416.speed ** 2, z2 = (enemy.z - p.z) / dist + err();
      const len = Math.hypot(x, y, z2);
      this.fire(id, x / len, y / len, z2 / len);
      d.cooldown += 0.3 + Math.random() * 0.6; // bots fire in slow bursts
    }
  }
}
