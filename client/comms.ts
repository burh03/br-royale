import * as THREE from 'three';
import type { Room } from 'colyseus.js';

// Voice + text chat.
//  - Voice is WebRTC, peer to peer. The game server only relays the handshake ("rtc" messages).
//  - It is proximity voice: you only hear players near you, louder when closer, panned left/right.
//  - Modes: Off · Open mic (voice-activated, tap the mic button to mute) · Push to talk (hold the button / V).
//  - Text chat: quick-chat buttons (easy on a phone) + typed messages. Dead players only talk to dead players.

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
type Mode = 'off' | 'open' | 'ptt';
type Peer = {
  id: string; pc: RTCPeerConnection; tr?: RTCRtpTransceiver; queue: RTCIceCandidateInit[]; ready: boolean;
  src?: MediaStreamAudioSourceNode; gain?: GainNode; pan?: StereoPannerNode; el?: HTMLAudioElement;
};

const HEAR = 70;      // metres you can hear someone
const CONNECT = 80;   // start a voice link inside this distance…
const DROP = 100;     // …and drop it outside this one (hysteresis)
const MAX_PEERS = 6;  // at most this many live voice links (saves battery and data on phones)
const QUICK = ['👀 Enemy spotted!', '🆘 I need help!', '🎒 Loot here', '🔵 Move to the zone', '👍 Nice!', '🙏 Thanks'];

// STUN works for most Wi-Fi. Mobile data often needs a TURN relay: set VITE_TURN_URL / VITE_TURN_USER / VITE_TURN_PASS at build time.
const ice: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const env = (import.meta as any).env ?? {};
if (env.VITE_TURN_URL) ice.push({ urls: String(env.VITE_TURN_URL).split(','), username: env.VITE_TURN_USER, credential: env.VITE_TURN_PASS });

export function createComms(room: Room, camera: THREE.Camera, coarse: boolean, lockPointer: () => void) {
  const bMic = $('#bMic'), bChat = $('#bChat'), box = $('#chatBox'), input = $<HTMLInputElement>('#chatIn');
  const log = $('#chatLog'), sel = $<HTMLSelectElement>('#voiceSel'), menu = $('#menu');
  const me = () => room.sessionId;

  let mode: Mode = 'off', pref: Mode = 'open';
  try { const v = localStorage.getItem('voice'); if (v === 'open' || v === 'ptt') { pref = v; sel.value = v; } } catch {}
  let ctx: AudioContext | null = null, local: MediaStream | null = null, track: MediaStreamTrack | null = null, an: AnalyserNode | null = null;
  let ptt = false, muted = false, tx = false, sent = false, hang = 0, acc = 0, typing = false, busy = false;
  const peers = new Map<string, Peer>();
  const buf = new Uint8Array(512), fwd = new THREE.Vector3();

  // ---------- small UI helpers ----------
  function line(name: string, text: string, cls = '') {
    const d = document.createElement('div'); d.className = cls;
    if (name) { const b = document.createElement('b'); b.textContent = name + ': '; d.append(b); }
    d.append(text);
    log.append(d); while (log.children.length > 6) log.firstElementChild!.remove();
    setTimeout(() => d.remove(), 12000);
  }
  const notice = (t: string) => line('', t, 'sys');
  function ui() {
    const s = mode === 'off' ? 'off' : tx ? 'live' : muted ? 'muted' : mode === 'ptt' ? 'ptt' : 'idle';
    bMic.dataset.s = s; bMic.textContent = s === 'off' || s === 'muted' ? '🔇' : '🎤';
  }

  // ---------- voice: signalling ----------
  const send = (to: string, d: any) => room.send('rtc', { to, d });
  const attach = (p: Peer) => { p.tr?.sender.replaceTrack(track).catch(() => {}); };

  function close(p: Peer) {
    if (peers.get(p.id) === p) peers.delete(p.id);
    p.pc.onicecandidate = null; p.pc.ontrack = null; p.pc.onconnectionstatechange = null;
    try { p.pc.close(); p.src?.disconnect(); p.gain?.disconnect(); p.pan?.disconnect(); } catch {}
    if (p.el) p.el.srcObject = null;
  }
  function hear(p: Peer, stream: MediaStream) {
    if (!ctx) return;
    try {
      p.el = new Audio(); p.el.muted = true; p.el.srcObject = stream; p.el.play().catch(() => {}); // Chrome needs the stream attached to an element
      p.src = ctx.createMediaStreamSource(stream);
      p.gain = ctx.createGain(); p.gain.gain.value = 0; p.src.connect(p.gain);
      if (ctx.createStereoPanner) { p.pan = ctx.createStereoPanner(); p.gain.connect(p.pan); p.pan.connect(ctx.destination); }
      else p.gain.connect(ctx.destination);
    } catch {}
  }
  function makePeer(id: string, offerer: boolean) {
    const pc = new RTCPeerConnection({ iceServers: ice }), p: Peer = { id, pc, queue: [], ready: false };
    if (offerer) { p.tr = pc.addTransceiver('audio', { direction: 'sendrecv' }); if (track) attach(p); }
    pc.onicecandidate = e => { if (e.candidate) send(id, { c: e.candidate.toJSON() }); };
    pc.ontrack = e => hear(p, e.streams[0] ?? new MediaStream([e.track]));
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close(p); };
    peers.set(id, p); return p;
  }
  async function flush(p: Peer) {
    p.ready = true;
    for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
  }
  async function call(id: string) {
    const p = makePeer(id, true);
    try {
      await p.pc.setLocalDescription(await p.pc.createOffer());
      const d = p.pc.localDescription!; send(id, { s: { type: d.type, sdp: d.sdp } });
    } catch { close(p); }
  }
  room.onMessage('rtc', async (m: { from: string; d: any }) => {
    if (mode === 'off' || !m?.d) return;
    try {
      let p = peers.get(m.from);
      if (m.d.s) {
        if (m.d.s.type === 'offer') {
          if (p) close(p);
          if (peers.size >= MAX_PEERS + 2) return;
          p = makePeer(m.from, false);
          await p.pc.setRemoteDescription(m.d.s);
          const tr = p.pc.getTransceivers()[0]; tr.direction = 'sendrecv'; p.tr = tr; if (track) attach(p);
          await flush(p);
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          const d = p.pc.localDescription!; send(m.from, { s: { type: d.type, sdp: d.sdp } });
        } else if (p) { await p.pc.setRemoteDescription(m.d.s); await flush(p); }
      } else if (m.d.c && p) { if (p.ready) await p.pc.addIceCandidate(m.d.c); else p.queue.push(m.d.c); }
    } catch {}
  });

  // ---------- voice: mic ----------
  async function start() {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!ctx && AC) ctx = new AC();
    ctx?.resume();
    room.send('voice', true);
    if (local) return;
    if (!navigator.mediaDevices?.getUserMedia) { notice('Mic needs a secure (https) connection. You can still hear others.'); return; }
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (mode === 'off') { st.getTracks().forEach(t => t.stop()); return; }
      local = st; track = st.getAudioTracks()[0]; track.enabled = false;
      if (ctx) { // voice-activity detector
        an = ctx.createAnalyser(); an.fftSize = 512;
        const z = ctx.createGain(); z.gain.value = 0; // silent sink so every browser keeps the analyser running
        ctx.createMediaStreamSource(st).connect(an); an.connect(z); z.connect(ctx.destination);
      }
      peers.forEach(attach);
      notice(mode === 'ptt' ? 'Mic ready. Hold the 🎤 button to talk.' : 'Open mic is on. Tap 🎤 to mute.');
    } catch { notice('Mic blocked. Allow microphone access in your browser settings to talk.'); }
  }
  function stop() {
    room.send('voice', false); room.send('talk', false);
    [...peers.values()].forEach(close);
    local?.getTracks().forEach(t => t.stop()); local = null; track = null; an = null; tx = sent = false;
  }
  async function setMode(m: Mode) {
    if (m === mode) { ctx?.resume(); return; }
    mode = m; sel.value = m; muted = false;
    if (m !== 'off') pref = m;
    try { localStorage.setItem('voice', m); } catch {}
    if (m === 'off') { stop(); ui(); return; }
    if (busy) return;
    busy = true; try { await start(); } finally { busy = false; ui(); }
  }

  // ---------- voice: connect to nearby players, set volume and pan ----------
  function manage(s: any, cp: THREE.Vector3) {
    const near: [string, number][] = [];
    s.players.forEach((o: any, id: string) => {
      if (id === me() || o.bot || !o.voice) return;
      const d = Math.hypot(o.x - cp.x, o.y + 1.5 - cp.y, o.z - cp.z);
      if (d < (peers.has(id) ? DROP : CONNECT)) near.push([id, d]);
    });
    near.sort((a, b) => a[1] - b[1]);
    const keep = new Set(near.slice(0, MAX_PEERS).map(n => n[0]));
    [...peers.values()].forEach(p => { if (!keep.has(p.id)) close(p); });
    keep.forEach(id => { if (!peers.has(id) && me() < id) call(id); }); // the lower id always makes the call, so both sides never call at once
  }
  function update(s: any, p: any, dt: number) {
    const alive = !!p?.alive;
    if (track) { // decide whether my mic is sending right now
      let vad = true;
      if (an) {
        an.getByteTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        hang = Math.sqrt(sum / buf.length) > 0.025 ? 0.35 : Math.max(0, hang - dt);
        vad = hang > 0;
      }
      tx = alive && (mode === 'ptt' ? ptt : mode === 'open' && !muted && vad);
      track.enabled = tx;
    } else tx = false;
    if (tx !== sent) { sent = tx; room.send('talk', tx); ui(); }

    if (mode === 'off' || !ctx) return;
    camera.getWorldDirection(fwd);
    const rx = -fwd.z, rz = fwd.x, rl = Math.hypot(rx, rz) || 1, cp = camera.position;
    if ((acc += dt) > 0.5) { acc = 0; manage(s, cp); }
    peers.forEach((pe, id) => {
      const o = s.players.get(id);
      if (!o || !pe.gain) return;
      const vx = o.x - cp.x, vz = o.z - cp.z, d = Math.hypot(vx, o.y + 1.5 - cp.y, vz);
      const audible = o.alive || !alive; // dead players can only be heard by other dead players
      const vol = audible && d < HEAR ? Math.min(1.5, Math.pow(1 - d / HEAR, 1.6) * 1.6) : 0;
      const t = ctx!.currentTime;
      pe.gain.gain.setTargetAtTime(vol, t, 0.06);
      if (pe.pan) pe.pan.pan.setTargetAtTime(d < 1.5 ? 0 : Math.max(-1, Math.min(1, (vx * rx + vz * rz) / (rl * (Math.hypot(vx, vz) || 1)))), t, 0.06);
    });
  }

  // ---------- text chat ----------
  function openChat(focus: boolean) {
    typing = true; box.hidden = false; document.exitPointerLock?.();
    if (focus && !coarse) setTimeout(() => input.focus(), 0); // on phones don't pop the keyboard up unless they tap the box
  }
  function closeChat() {
    typing = false; box.hidden = true; input.value = ''; input.blur();
    if (!coarse && menu.hidden) lockPointer();
  }
  function sendChat(t: string) { t = t.trim(); if (t) room.send('chat', t); closeChat(); }
  const quick = $('#quick');
  QUICK.forEach(t => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => sendChat(t); quick.append(b); });
  $('#chatSend').onclick = () => sendChat(input.value);
  $('#chatX').onclick = closeChat;
  bChat.onclick = () => (typing ? closeChat() : openChat(false));
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); sendChat(input.value); } };
  room.onMessage('chat', (m: { name: string; text: string; dead: boolean }) => line(m.dead ? '☠ ' + m.name : m.name, m.text, m.dead ? 'dead' : ''));

  // ---------- buttons and keys ----------
  bMic.onpointerdown = e => {
    e.preventDefault(); ctx?.resume();
    if (mode === 'off') { setMode(pref); return; }
    if (mode === 'ptt') { ptt = true; bMic.setPointerCapture(e.pointerId); } else muted = !muted;
    ui();
  };
  const released = () => { if (ptt) { ptt = false; ui(); } };
  bMic.onpointerup = released; bMic.onpointercancel = released; bMic.onlostpointercapture = released;
  addEventListener('pointerdown', () => { if (ctx?.state === 'suspended') ctx.resume(); }); // phones pause audio when the app is backgrounded
  addEventListener('keydown', e => {
    if (typing) { if (e.code === 'Escape') closeChat(); return; }
    if (e.repeat || !menu.hidden || (e.target instanceof HTMLInputElement && e.target.type === 'text')) return;
    if (e.code === 'KeyV') { if (mode === 'off') setMode(pref); else if (mode === 'ptt') ptt = true; else muted = !muted; ui(); }
    if (e.code === 'Enter') { e.preventDefault(); openChat(true); }
  });
  addEventListener('keyup', e => { if (e.code === 'KeyV') released(); });
  addEventListener('blur', released);

  ui();
  return { update, applyMenu: () => setMode(sel.value as Mode), typing: () => typing };
}
