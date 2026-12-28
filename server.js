// LASER ARENA AR : node server.js  (npm i express@4 socket.io@4)
const express = require('express'), http = require('http'), crypto = require('crypto');
const app = express(), srv = http.createServer(app), io = new (require('socket.io').Server)(srv, { maxHttpBufferSize: 2000 });

const W = { // dégâts, délai ms, chargeur, recharge ms, demi-angle de visée
  blaster: { n: 'Laser Blaster', d: 20, cd: 350, a: 20, r: 1500, c: 8, f: 600 },
  plasma:  { n: 'Plasma Gun', d: 45, cd: 1100, a: 6, r: 2200, c: 9, f: 180 },
  rapid:   { n: 'Rapid Fire', d: 9, cd: 120, a: 40, r: 2000, c: 8, f: 900 },
  sniper:  { n: 'Sniper Laser', d: 70, cd: 1800, a: 4, r: 2600, c: 3, f: 1200 },
  shock:   { n: 'Shockwave', d: 25, cd: 1500, a: 4, r: 2500, c: 40, f: 90 }
};
const SP = ['invisible', 'vitesse', 'multi', 'emp'], MODES = ['ffa', 'team', 'survival', 'capture'];
const CHAT = ['Prêt ?', 'Bien joué !', 'On y va !', 'Attends-moi', 'Revanche !'];
// Position virtuelle d'une cible : même calcul sur le serveur et les téléphones
function pos(i, t) { const s = t / 1000; return { y: (i * 47 + s * (i % 2 ? 7 : -6) + 25 * Math.sin(s / 2 + i)) % 360, p: 10 * Math.sin(s / 1.7 + i * 2) }; }
const diff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;

const rooms = new Map(), sessions = new Map();
const list = r => [...r.players.values()];
const clean = s => String(s || '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 14) || 'Joueur';
const num = v => Number.isFinite(v) ? v : 0;
const send = r => io.to(r.code).emit('state', {
  code: r.code, host: r.host, mode: r.mode, phase: r.phase, now: Date.now(), start: r.start, end: r.end, team: r.team, win: r.win, box: r.box,
  players: list(r).map(({ sid, sock, last, aim, ...p }) => p)
});
function player(sock, pr = {}, i) {
  return { id: crypto.randomUUID().slice(0, 8), sid: crypto.randomUUID(), sock: sock.id, i, name: clean(pr.name),
    av: Math.min(11, Math.max(0, num(pr.av) | 0)), col: /^#[0-9a-f]{6}$/i.test(pr.col) ? pr.col : '#3df5ff',
    w: W[pr.w] ? pr.w : 'blaster', sp: SP.includes(pr.sp) ? pr.sp : 'invisible', ready: false, on: true, last: {}, aim: null };
}
function reset(p) {
  Object.assign(p, { hp: 100, ammo: W[p.w].a, lives: 3, dead: 0, reload: 0, shield: 0, inv: 0, fx: 0, safe: 0,
    k: 0, d: 0, shAt: 0, spAt: 0, streak: 0, boost: 0, shots: 0, hits: 0, pts: 0, last: {}, aim: null });
}
function begin(r) {
  const ps = list(r);
  if (r.phase !== 'lobby' || ps.length < 2 || ps.some(p => !p.ready && p.id !== r.host)) return;
  ps.forEach((p, n) => { reset(p); p.team = n % 2; });
  Object.assign(r, { phase: 'play', start: Date.now() + 4000, end: Date.now() + 184000, team: [0, 0], win: '', box: null, nextBox: Date.now() + 14000 });
  send(r);
}
function finish(r) {
  if (r.phase !== 'play') return;
  r.phase = 'over';
  const ps = list(r);
  if (r.mode === 'team' || r.mode === 'capture') r.win = r.team[0] === r.team[1] ? 'draw' : 'team' + (r.team[0] > r.team[1] ? 0 : 1);
  else {
    const score = p => (r.mode === 'survival' ? p.lives * 100000 + p.hp * 100 : 0) + p.pts;
    ps.sort((a, b) => score(b) - score(a));
    r.win = ps.length > 1 && score(ps[0]) === score(ps[1]) ? 'draw' : ps[0]?.id;
  }
  ps.forEach(p => p.ready = !!p.bot);
  send(r);
}
function check(r) {
  const ps = list(r).filter(p => p.on);
  if (ps.length < 2) return finish(r);
  if (r.mode === 'survival' && ps.filter(p => p.lives > 0).length < 2) finish(r);
  if (r.mode === 'team' && (Math.max(...r.team) >= 20 || new Set(ps.map(p => p.team)).size < 2)) finish(r);
  if (r.mode === 'ffa' && ps.some(p => p.k >= 10)) finish(r);
}
function hurt(r, a, v, dmg, crit) {
  const now = Date.now();
  if (v.shield > now) return io.to(r.code).emit('fx', { type: 'block', to: v.id });
  v.hp -= dmg; v.safe = now + 400; a.hits++; a.pts += dmg;
  const kill = v.hp <= 0;
  if (kill) {
    a.k++; a.pts += 100; v.d++; v.hp = 0;
    if (r.mode === 'team') r.team[a.team]++;
    if (r.mode === 'survival') v.lives--;
    v.dead = now + 3000; v.streak = 0;
    if (++a.streak === 3 || a.streak === 5) io.to(r.code).emit('fx', { type: 'streak', a: a.name, n: a.streak });
  }
  io.to(r.code).emit('fx', { type: kill ? 'kill' : 'hit', from: a.id, to: v.id, a: a.name, v: v.name, crit });
}
function fire(r, p, y, q) {
  const now = Date.now(), w = W[p.w], fast = p.sp === 'vitesse' && p.fx > now;
  if (now < r.start || p.hp <= 0 || p.reload > now || p.ammo < 1 || now - (p.last.fire || 0) < w.cd * (fast ? .6 : 1)) return;
  p.last.fire = now; p.ammo--; p.shots++; p.inv = 0;
  const cone = w.c * (p.sp === 'multi' && p.fx > now ? 3 : 1);
  let t = list(r).filter(v => v !== p && v.on && v.hp > 0 && v.safe < now && v.inv < now
      && !((r.mode === 'team' || r.mode === 'capture') && v.team === p.team))
    .map(v => { const at = pos(v.i, now - r.start); return { v, e: Math.hypot(diff(at.y, y), at.p - q) }; })
    .filter(x => x.e <= cone + 3).sort((a, b) => a.e - b.e);
  if (p.w !== 'shock' && !(p.sp === 'multi' && p.fx > now)) t = t.slice(0, 1);
  io.to(r.code).emit('fx', { type: 'shot', from: p.id, w: p.w, col: p.col });
  const boost = p.boost > now ? 2 : 1;
  t.forEach(x => hurt(r, p, x.v, Math.round(w.d * boost * (x.e <= 2.5 && !p.bot ? 1.5 : 1)), x.e <= 2.5 && !p.bot));
  if (r.box && !p.bot) {
    const at = pos(9, now - r.start);
    if (Math.hypot(diff(at.y, y), at.p - q) <= cone + 4) {
      if (r.box === 'soin') p.hp = Math.min(100, p.hp + 50); else p.boost = now + 8000;
      io.to(r.code).emit('fx', { type: 'box', from: p.id, box: r.box }); r.box = null; r.nextBox = now + 18000;
    }
  }
  check(r); send(r);
}

io.on('connection', sock => {
  let r, p, n = 0, win = Date.now();
  sock.use((pk, next) => { if (Date.now() - win > 1000) { win = Date.now(); n = 0; } if (++n <= 40) next(); });
  const enter = (room, pl) => { r = room; p = pl; sock.join(r.code); sessions.set(p.sid, { r, p }); sock.emit('joined', { sid: p.sid, id: p.id }); send(r); };
  const leave = () => {
    if (!r) return;
    sessions.delete(p.sid); r.players.delete(p.id); sock.leave(r.code);
    if (!list(r).some(x => !x.bot)) rooms.delete(r.code);
    else { if (r.host === p.id) r.host = list(r).find(x => !x.bot).id; if (r.phase === 'play') check(r); send(r); }
    r = p = null;
  };
  sock.on('create', pr => {
    leave();
    if (rooms.size > 500) return sock.emit('err', 'Serveur plein, réessayez.');
    let code; do code = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(code));
    const pl = player(sock, pr || {}, 0); reset(pl);
    const room = { code, host: pl.id, mode: 'ffa', phase: 'lobby', players: new Map([[pl.id, pl]]), team: [0, 0] };
    rooms.set(code, room); enter(room, pl);
  });
  let tries = 0;
  sock.on('join', m => {
    const room = rooms.get(String(m?.code).toUpperCase());
    if (++tries > 15) return sock.emit('err', 'Trop d’essais. Rechargez la page.');
    if (!room || room.phase !== 'lobby' || room.players.size >= 8) return sock.emit('err', 'Code introuvable, salle pleine ou partie en cours.');
    leave();
    let i = 0; while (list(room).some(x => x.i === i)) i++;
    const pl = player(sock, m.pr || {}, i); reset(pl); room.players.set(pl.id, pl); enter(room, pl);
  });
  sock.on('resume', sid => {
    const s = sessions.get(sid);
    if (!s) return sock.emit('gone');
    s.p.sock = sock.id; s.p.on = true; enter(s.r, s.p);
  });
  sock.on('leave', leave);
  sock.on('bot', add => {
    if (!p || r.host !== p.id || r.phase !== 'lobby') return;
    if (!add) { const b = list(r).reverse().find(x => x.bot); if (b) r.players.delete(b.id); }
    else if (r.players.size < 8) {
      let i = 0; while (list(r).some(x => x.i === i)) i++;
      const b = player({ id: null }, { name: 'Bot ' + (i + 1), av: i + 4, col: '#ffd23d' }, i);
      reset(b); b.bot = b.ready = true; r.players.set(b.id, b);
    }
    send(r);
  });
  sock.on('ready', () => { if (p && r.phase === 'lobby') { p.ready = !p.ready; send(r); } });
  sock.on('mode', m => { if (p && r.host === p.id && r.phase === 'lobby' && MODES.includes(m)) { r.mode = m; send(r); } });
  sock.on('start', () => { if (p && r.host === p.id) { begin(r); if (r.phase === 'lobby') sock.emit('err', 'Il faut au moins 2 joueurs, tous prêts.'); } });
  sock.on('again', () => { if (p && r.phase === 'over') { r.phase = 'lobby'; send(r); } });
  sock.on('chat', i => { if (p && CHAT[i] && Date.now() - (p.last.chat || 0) > 1000) { p.last.chat = Date.now(); io.to(r.code).emit('chat', p.name + ' : ' + CHAT[i]); } });
  sock.on('aim', m => { if (p) p.aim = { y: num(m?.y), p: num(m?.p), t: Date.now() }; });
  sock.on('fire', m => { if (p && r.phase === 'play') fire(r, p, num(m?.y), num(m?.p)); });
  sock.on('reload', () => { const now = Date.now(); if (p && r.phase === 'play' && p.reload < now && p.ammo < W[p.w].a) { p.reload = now + W[p.w].r; send(r); } });
  sock.on('shield', () => { const now = Date.now(); if (p && r.phase === 'play' && p.hp > 0 && now - (p.last.sh || 0) > 12000) { p.last.sh = now; p.shAt = now + 12000; p.shield = now + 3000; send(r); } });
  sock.on('special', () => {
    const now = Date.now();
    if (!p || r.phase !== 'play' || now < r.start || p.hp <= 0 || now - (p.last.sp || 0) < 20000) return;
    p.last.sp = now; p.spAt = now + 20000;
    if (p.sp === 'emp') list(r).filter(v => v !== p && v.hp > 0 && (r.mode === 'ffa' || r.mode === 'survival' || v.team !== p.team))
      .forEach(v => { v.shield = 0; v.fx = 0; v.reload = now + 3000; io.to(r.code).emit('fx', { type: 'emp', to: v.id }); });
    else if (p.sp === 'invisible') p.inv = now + 5000;
    else p.fx = now + 6000;
    send(r);
  });
  sock.on('disconnect', () => {
    if (!p || p.sock !== sock.id) return;
    p.on = false; send(r);
    const gone = p;
    setTimeout(() => { if (!gone.on && sessions.has(gone.sid)) leave(); }, 30000);
  });
});

setInterval(() => rooms.forEach(r => {
  if (r.phase !== 'play') return;
  const now = Date.now();
  list(r).forEach(p => {
    if (p.reload && p.reload <= now) { p.reload = 0; p.ammo = W[p.w].a; }
    if (p.dead && p.dead <= now && (r.mode !== 'survival' || p.lives > 0)) { p.dead = 0; p.hp = 100; p.safe = now + 2000; p.ammo = W[p.w].a; }
  });
  if (r.mode === 'capture' && now > r.start) {
    const held = list(r).filter(p => p.on && p.hp > 0 && p.aim && now - p.aim.t < 1000 && Math.hypot(diff(p.aim.y, 0), p.aim.p) < 15);
    const teams = new Set(held.map(p => p.team));
    if (teams.size === 1) { r.team[held[0].team] += .25; held.forEach(p => p.pts += 2); }
    if (Math.max(...r.team) >= 30) return finish(r);
  }
  if (now > r.start) {
    list(r).filter(b => b.bot && b.hp > 0).forEach(b => {
      if (r.mode === 'capture' && Math.floor(now / 5000 + b.i) % 3 === 0) b.aim = { y: 0, p: 0, t: now };
      if (b.ammo < 1 && !b.reload) b.reload = now + W[b.w].r;
      if (r.phase !== 'play' || Math.random() > .14) return;
      const foes = list(r).filter(v => v !== b && v.on && v.hp > 0 && !((r.mode === 'team' || r.mode === 'capture') && v.team === b.team));
      const v = foes[Math.random() * foes.length | 0];
      if (v) { const at = pos(v.i, now - r.start); fire(r, b, at.y + (Math.random() < .4 ? 4 : 60), at.p); }
    });
    if (!r.box && now > r.nextBox) r.box = Math.random() < .5 ? 'soin' : 'double';
  }
  if (r.phase !== 'play') return;
  if (now >= r.end) finish(r); else send(r);
}), 250);

function client(W, CHAT, pos) {
  const $ = id => document.getElementById(id), sock = io(), diff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const AV = [['Nova','🤖','#3df5ff'],['Vex','👾','#c86bff'],['Kira','🦊','#ff8a3d'],['Orion','👨‍🚀','#6b9dff'],['Zed','💀','#e8e8ff'],['Lumi','👽','#63ff8f'],['Raze','🐲','#ff4d6d'],['Echo','🦉','#ffd23d'],['Byte','🐙','#ff6bd6'],['Fang','🐺','#9fb4c7'],['Pyra','🔥','#ff5a1f'],['Aqua','🦈','#2bd9c5']];
  const get = (k, d) => { try { return JSON.parse(localStorage[k]); } catch (e) { return d; } };
  const set = (k, v) => { try { localStorage[k] = JSON.stringify(v); } catch (e) {} };
  let me, S, off = 0, stats = get('stats', { games: 0, wins: 0, k: 0, d: 0, pts: 0 });
  let alpha = 0, zero = null, sensor = { y: 0, p: 0 }, drag = { y: 0, p: 0 }, fx = [], counted, ac, musicOn = get('mus', true), sfxOn = get('sfx', true), beat = 0;
  const weak = (navigator.deviceMemory || 4) <= 2 || (navigator.hardwareConcurrency || 4) <= 4;
  let quality = get('q', weak ? 0 : (navigator.hardwareConcurrency >= 8 ? 2 : 1)), slow = 0, prev = 0;

  function tone(f, d, type, vol, to) {
    if (!ac) return;
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(to || f / 3, t + d);
    g.gain.setValueAtTime(vol || .12, t); g.gain.exponentialRampToValueAtTime(.001, t + d);
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(t + d);
  }
  const sfx = (...a) => sfxOn && tone(...a);
  const jingle = notes => notes.forEach((f, i) => setTimeout(() => sfx(f, .25, 'triangle', .2, f), i * 160));
  setInterval(() => {
    if (!musicOn) return;
    const fight = S && S.phase === 'play', i = beat++, root = [110, 87, 131, 98][(i >> 3) % 4];
    if (fight && i % 2 === 0) tone(120, .15, 'sine', .15, 40);
    if (fight && i % 2) tone(root, .18, 'sawtooth', .035, root * .9);
    if (fight || i % 2 === 0) { const f = root * [2, 3, 4, 3][i % 4] * (fight ? 2 : 1); tone(f, fight ? .1 : .5, 'triangle', .03, f * .99); }
  }, 220);

  function orient(e) {
    if (e.alpha == null || xs) return;
    const R = Math.PI / 180, a = e.alpha * R, b = e.beta * R, g = e.gamma * R;
    const x = -(Math.cos(a) * Math.sin(g) + Math.cos(g) * Math.sin(a) * Math.sin(b));
    const y = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.cos(g) * Math.sin(b));
    alpha = Math.atan2(x, y) / R;
    if (zero === null) zero = alpha;
    sensor = { y: diff(alpha, zero), p: Math.asin(Math.max(-1, Math.min(1, -Math.cos(b) * Math.cos(g)))) / R };
  }
  async function unlock() {
    if (!ac) { const A = window.AudioContext || window.webkitAudioContext; if (A) ac = new A(); }
    if (ac) ac.resume();
    awake();
    try { const D = window.DeviceOrientationEvent; if (D && D.requestPermission) await D.requestPermission(); } catch (e) {}
    addEventListener('deviceorientation', orient);
  }
  const awake = () => navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {});
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S) { awake(); const v = $('cam'); if (v.srcObject) v.play().catch(() => {}); } });
  // Personnage dessiné : corps, yeux et coiffe propres à chaque avatar
  function bot(g, cx, cy, s, av, ring, t) {
    const col = AV[av][2], body = av % 3, top = av % 4, eyes = (av / 4 | 0) + 1;
    g.save(); g.translate(cx, cy + Math.sin(t / 250 + av) * 3); g.scale(s, s);
    g.fillStyle = col; g.strokeStyle = ring; g.lineWidth = 4;
    g.beginPath();
    if (body === 0) g.arc(0, 0, 28, 0, 7);
    else if (body === 1) g.rect(-26, -24, 52, 48);
    else for (let i = 0; i < 6; i++) g[i ? 'lineTo' : 'moveTo'](31 * Math.cos(i * 1.047), 31 * Math.sin(i * 1.047));
    g.closePath(); g.fill(); g.stroke();
    g.beginPath();
    if (top === 0) { g.moveTo(0, -26); g.lineTo(0, -44); g.arc(0, -44, 4, 0, 7); }
    if (top === 1) { g.moveTo(-22, -20); g.lineTo(-30, -42); g.lineTo(-8, -27); g.moveTo(22, -20); g.lineTo(30, -42); g.lineTo(8, -27); }
    if (top === 2) g.ellipse(0, -39, 22, 6, 0, 0, 7);
    if (top === 3) { g.moveTo(-28, -10); g.lineTo(-44, 0); g.lineTo(-28, 10); g.moveTo(28, -10); g.lineTo(44, 0); g.lineTo(28, 10); }
    g.stroke();
    g.fillStyle = '#070a24'; g.fillRect(-21, -12, 42, 18);
    g.fillStyle = '#fff'; const open = (t / 200 + av) % 15 < 1 ? 2 : 8;
    for (let i = 0; i < eyes; i++) g.fillRect((i - (eyes - 1) / 2) * 13 - 4, -3 - open / 2, 8, open);
    g.restore();
  }
  async function camera() {
    if ($('cam').srcObject) return;
    try { $('cam').srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); await $('cam').play(); }
    catch (e) { toast('Caméra indisponible : mode arène virtuelle. Glissez pour viser.'); }
  }
  const aim = () => ({ y: sensor.y + drag.y, p: sensor.p + drag.p });
  const toast = t => { $('toast').textContent = t; clearTimeout(toast.h); toast.h = setTimeout(() => $('toast').textContent = '', 2500); };
  const show = id => document.querySelectorAll('section').forEach(s => s.hidden = s.id !== id);
  const profile = () => { const pr = { name: $('name').value, av: +$('av').value, col: $('col').value, w: $('w').value, sp: $('sp').value }; set('pr', pr); set('ret', $('ret').value); return pr; };

  AV.forEach((a, i) => { const need = i < 4 ? 0 : (i - 3) * 500, o = new Option(a[1] + ' ' + a[0] + (stats.pts < need ? ' (' + need + ' pts)' : ''), i); o.disabled = stats.pts < need; $('av').add(o); });
  Object.entries(W).forEach(([k, w]) => $('w').add(new Option(w.n, k)));
  Object.entries(get('pr', {})).forEach(([k, v]) => $(k) && ($(k).value = v));
  $('ret').value = get('ret', '+');
  setInterval(() => { if ($('home').hidden) return; const g = $('prev').getContext('2d'); g.clearRect(0, 0, 110, 110); bot(g, 55, 62, 1.1, +$('av').value, $('col').value, Date.now()); }, 100);
  $('skin').value = get('skin', 0); $('skin').onchange = e => set('skin', e.target.value);
  const stat = () => $('stats').textContent = stats.games + ' parties, ' + stats.wins + ' victoires, ' + stats.k + ' éliminations, ' + stats.d + ' morts, ' + stats.pts + ' points';
  stat();
  $('create').onclick = async () => { await unlock(); sock.emit('create', profile()); };
  $('join').onclick = async () => { await unlock(); sock.emit('join', { code: $('code').value.trim(), pr: profile() }); };
  $('ready').onclick = async () => { await unlock(); camera(); sock.emit('ready'); };
  $('start').onclick = () => { camera(); sock.emit('start'); };
  $('mode').onchange = e => sock.emit('mode', e.target.value);
  $('share').onclick = () => { const url = location.origin + '/?c=' + S.code; if (navigator.share) navigator.share({ url }).catch(() => {}); else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Lien copié')); };
  document.querySelectorAll('.leave').forEach(b => b.onclick = () => { sock.emit('leave'); S = null; sessionStorage.removeItem('sid'); show('home'); });
  $('again').onclick = () => sock.emit('again');
  CHAT.forEach((t, i) => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => sock.emit('chat', i); $('chat').append(b); });
  $('mus').checked = musicOn; $('sfx').checked = sfxOn; $('q').value = quality;
  $('mus').onchange = e => set('mus', musicOn = e.target.checked);
  $('sfx').onchange = e => set('sfx', sfxOn = e.target.checked);
  $('q').onchange = e => set('q', quality = +e.target.value);
  $('code').value = new URLSearchParams(location.search).get('c') || '';
  $('addbot').onclick = () => sock.emit('bot', true);
  $('delbot').onclick = () => sock.emit('bot', false);
  const say = t => { if (!sfxOn || !window.speechSynthesis) return; const u = new SpeechSynthesisUtterance(t); u.lang = 'fr-FR'; u.rate = 1.15; speechSynthesis.speak(u); };
  let feed = [];
  const log = t => { feed = [...feed.slice(-2), t]; $('feed').textContent = feed.join('\n'); setTimeout(() => { feed = feed.filter(f => f !== t); $('feed').textContent = feed.join('\n'); }, 4000); };
  const shoot = () => sock.emit('fire', aim());
  let auto;
  $('fire').onpointerdown = e => { e.preventDefault(); shoot(); clearInterval(auto); auto = setInterval(shoot, 130); };
  ['pointerup', 'pointercancel', 'blur'].forEach(n => addEventListener(n, () => clearInterval(auto)));
  $('reload').onclick = () => { sock.emit('reload'); sfx(300, .4, 'sine', .2, 900); };
  $('shield').onclick = () => { sock.emit('shield'); sfx(200, .6, 'sine', .2, 800); };
  $('special').onclick = () => sock.emit('special');
  let touch;
  $('fxc').onpointerdown = e => touch = e;
  $('fxc').onpointermove = e => { if (touch && e.buttons) { drag.y -= (e.clientX - touch.clientX) / 6; drag.p += (e.clientY - touch.clientY) / 6; touch = e; } };

  sock.on('connect', () => { let sid; try { sid = sessionStorage.sid; } catch (e) {} if (sid) sock.emit('resume', sid); });
  sock.on('disconnect', () => toast('Connexion perdue, reconnexion…'));
  sock.on('gone', () => { sessionStorage.removeItem('sid'); S = null; show('home'); });
  sock.on('joined', m => { me = m.id; try { sessionStorage.sid = m.sid; } catch (e) {} });
  sock.on('err', toast); sock.on('chat', toast);
  sock.on('state', s => {
    const before = S && S.phase; S = s; off = s.now - Date.now();
    const P = s.players.find(p => p.id === me); if (!P) return;
    if (s.phase === 'lobby') {
      show('lobby'); $('room').textContent = s.code; $('mode').value = s.mode; $('mode').disabled = s.host !== me; $('start').hidden = $('bots').hidden = s.host !== me;
      $('count').textContent = s.players.length + '/8 joueurs';
      $('list').replaceChildren(...s.players.map(p => { const li = document.createElement('li'); li.textContent = AV[p.av][1] + ' ' + p.name + (p.id === s.host ? ' (hôte)' : p.ready ? ' ✅' : ' ⏳') + (p.on ? '' : ' 📴'); li.style.borderColor = p.col; return li; }));
    } else if (s.phase === 'play') {
      if (before !== 'play') { show('game'); say('Combat !'); feed = []; $('feed').textContent = ''; const el = document.documentElement; if (el.requestFullscreen) el.requestFullscreen().catch(() => {}); zero = alpha; sensor.y = 0; drag = { y: 0, p: 0 }; counted = false; camera(); resize(); }
    } else if (before !== 'over') {
      show('over'); clearInterval(auto); if (xs) xs.end();
      const won = s.win === me || s.win === 'team' + P.team;
      $('result').textContent = s.win === 'draw' ? 'Égalité' : won ? '🏆 Victoire !' : 'Défaite';
      jingle(won ? [523, 659, 784, 1046] : [392, 330, 262, 196]);
      if (before === 'play' && !counted) { counted = true; stats.games++; stats.wins += won ? 1 : 0; stats.k += P.k; stats.d += P.d; stats.pts += P.pts; set('stats', stats); stat(); }
      $('board').replaceChildren(...[...s.players].sort((a, b) => b.pts - a.pts).map((p, i) => { const li = document.createElement('li'); li.textContent = (i ? '' : '⭐ ') + p.name + ' : ' + p.pts + ' pts, ' + p.k + ' élim., ' + p.d + ' morts, ratio ' + (p.k / Math.max(1, p.d)).toFixed(1) + ', précision ' + Math.min(100, Math.round(100 * p.hits / Math.max(1, p.shots))) + ' %'; return li; }));
    }
  });
  function burst(x, y, col, n) { for (let i = 0; i < n * [6, 16, 36][quality]; i++) { const a = Math.random() * 7, v = Math.random() * 7; fx.push({ x, y, dx: Math.cos(a) * v, dy: Math.sin(a) * v, col, l: 30 }); } }
  sock.on('fx', e => {
    if (!S) return;
    const mine = e.to === me;
    if (e.type === 'shot' && e.from === me) { fx.push({ beam: e.col, l: 8 }); sfx({ plasma: 300, rapid: 1100, sniper: 1800, shock: 120 }[e.w] || 800, e.w === 'shock' ? .5 : .15); }
    if (e.type === 'streak') { toast(e.a + ' : ' + e.n + ' à la suite !'); say(e.n === 3 ? 'Triplé !' : 'Imparable !'); }
    if (e.type === 'box' && e.from === me) { toast(e.box === 'soin' ? '+50 vie' : 'Dégâts doublés !'); jingle([660, 990]); }
    if (e.type === 'kill') log(e.a + ' ⚡ ' + e.v);
    if (e.crit && e.from === me) { toast('CRITIQUE !'); sfx(1400, .2, 'square', .15); }
    if (e.type === 'block') sfx(1500, .1, 'sine');
    if (e.type === 'emp' && mine) { toast('EMP ! Armes bloquées'); sfx(2000, .8, 'sawtooth', .2, 40); }
    if (e.type === 'hit' || e.type === 'kill') {
      if (mine) { $('dmg').animate([{ opacity: .7 }, { opacity: 0 }], 400); navigator.vibrate && navigator.vibrate(e.type === 'kill' ? [200, 80, 200] : 80); sfx(150, .25, 'sawtooth', .2); }
      if (e.from === me) { fx.push({ zap: 1, l: 10 }); if (e.type === 'kill') fx.push({ ring: 1, l: 24 }); burst(innerWidth / 2, innerHeight / 2, '#ffd23d', e.type === 'kill' ? 3 : 1); sfx(600, .12, 'triangle', .2); }
      if (e.type === 'kill') { toast(e.a + ' a éliminé ' + e.v); sfx(90, .7, 'sawtooth', .25, 30); }
    }
  });

  const c = $('fxc'), x = c.getContext('2d');
  // Couche 3D : si Three.js ou WebGL manque, le jeu reste en 2D
  const T = window.THREE, R = Math.PI / 180, models = new Map();
  let renderer, scene, eye, xs = null, hitSrc = null, xz = 0, heading = 0, marker, base;
  try {
    renderer = new T.WebGLRenderer({ canvas: $('gl'), alpha: true, antialias: quality > 0 });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, [1, 1.5, 2][quality]));
    scene = new T.Scene(); eye = new T.PerspectiveCamera(65, 1, .05, 50);
    scene.add(new T.HemisphereLight(0xffffff, 0x331166, 1.2));
    const disc = (r, tube, col) => { const m = new T.Mesh(new T.TorusGeometry(r, tube, 8, 32), new T.MeshBasicMaterial({ color: col })); m.rotation.x = Math.PI / 2; m.visible = false; scene.add(m); return m; };
    marker = disc(.12, .01, 0xffffff); base = disc(.45, .04, 0x3df5ff);
  } catch (e) { renderer = null; }
  function model(key, av, col, y, p, now) {
    let m = models.get(key);
    if (!m) {
      m = new T.Group();
      const skin = new T.MeshStandardMaterial({ color: AV[av][2], emissive: AV[av][2], emissiveIntensity: .25, metalness: .4, roughness: .35, flatShading: true });
      const part = (g, mat, px, py, pz) => { const q = new T.Mesh(g, mat); q.position.set(px, py, pz); m.add(q); return q; };
      part([new T.IcosahedronGeometry(.3, 1), new T.BoxGeometry(.48, .45, .4), new T.OctahedronGeometry(.36)][av % 3], skin, 0, 0, 0);
      const white = new T.MeshBasicMaterial({ color: 0xffffff }), eyes = (av / 4 | 0) + 1;
      part(new T.BoxGeometry(.38, .14, .05), new T.MeshBasicMaterial({ color: 0x070a24 }), 0, .02, .29);
      for (let i = 0; i < eyes; i++) part(new T.SphereGeometry(.04, 8, 8), white, (i - (eyes - 1) / 2) * .11, .02, .32);
      for (let i = 0; i <= av % 4; i++) part(new T.ConeGeometry(.05, .2, 6), skin, (i - (av % 4) / 2) * .13, .38, 0);
      m.userData.ring = part(new T.TorusGeometry(.46, .018, 8, 32), new T.MeshBasicMaterial({ color: col }), 0, -.35, 0);
      scene.add(m); models.set(key, m);
    }
    m.visible = true; m.position.copy(world(y, p)); m.position.y += Math.sin(now / 300 + av) * .06;
    m.lookAt(eye.position); m.userData.ring.rotation.set(Math.PI / 2, 0, now / 500);
  }
  function world(y, p) { const a = (y + xz) * R, b = p * R; return new T.Vector3(Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)).multiplyScalar(5).add(eye.position); }
  function view(y, p) {
    const v = world(y, p), front = v.clone().applyMatrix4(eye.matrixWorldInverse).z < 0; v.project(eye);
    return { vis: front && Math.abs(v.x) < 1 && Math.abs(v.y) < 1, sx: (v.x + 1) / 2 * c.width, sy: (1 - v.y) / 2 * c.height };
  }
  // Met à jour la caméra 3D et, en WebXR, la visée et la surface détectée
  function track(f) {
    if (xs && f) {
      const ref = renderer.xr.getReferenceSpace(), pose = f.getViewerPose(ref);
      if (pose) {
        const t = pose.transform;
        eye.position.copy(t.position); eye.quaternion.copy(t.orientation); eye.projectionMatrix.fromArray(pose.views[0].projectionMatrix);
        const d = new T.Vector3(0, 0, -1).applyQuaternion(eye.quaternion);
        heading = Math.atan2(d.x, -d.z) / R; sensor = { y: diff(heading, xz), p: Math.asin(d.y) / R }; drag = { y: 0, p: 0 };
      }
      const hit = hitSrc && f.getHitTestResults(hitSrc)[0];
      marker.visible = !!hit; if (hit) marker.position.copy(hit.getPose(ref).transform.position);
      $('anchor').hidden = !hit;
    } else {
      const A = aim(); eye.rotation.set(A.p * R, -A.y * R, 0, 'YXZ');
    }
    eye.updateMatrixWorld(true);
    models.forEach(m => m.visible = false);
  }
  async function startXR() {
    try {
      const v = $('cam'); if (v.srcObject) v.srcObject.getTracks().forEach(t => t.stop()); v.srcObject = null;
      const session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['dom-overlay'], optionalFeatures: ['hit-test'], domOverlay: { root: $('game') } });
      xs = session; xz = 0; $('xr').textContent = 'Quitter AR';
      session.addEventListener('end', () => { xs = null; hitSrc = null; xz = 0; eye.position.set(0, 0, 0); marker.visible = base.visible = false; $('anchor').hidden = true; $('xr').textContent = 'AR 3D'; zero = alpha; sensor = { y: 0, p: 0 }; resize(); if (S && S.phase === 'play') camera(); });
      renderer.xr.enabled = true; renderer.xr.setReferenceSpaceType('local');
      await renderer.xr.setSession(session);
      try { hitSrc = await session.requestHitTestSource({ space: await session.requestReferenceSpace('viewer') }); } catch (e) {}
    } catch (e) { toast('AR 3D indisponible sur ce téléphone.'); if (xs) xs.end(); else camera(); }
  }
  $('xr').onclick = () => xs ? xs.end() : startXR();
  $('anchor').onclick = () => { base.position.copy(marker.position); base.visible = true; };
  $('recal').onclick = () => { if (xs) xz = heading; else { zero = alpha; sensor.y = 0; drag = { y: 0, p: -sensor.p }; } };
  if (renderer && navigator.xr) navigator.xr.isSessionSupported('immersive-ar').then(ok => $('xr').hidden = !ok).catch(() => {});
  function zap(x1, y1, x2, y2) { x.beginPath(); x.moveTo(x1, y1); for (let i = 1; i < 8; i++) x.lineTo(x1 + (x2 - x1) * i / 8 + Math.random() * 30 - 15, y1 + (y2 - y1) * i / 8 + Math.random() * 30 - 15); x.lineTo(x2, y2); x.stroke(); }
  function resize() { c.width = innerWidth; c.height = innerHeight; if (renderer && !xs) { renderer.setSize(c.width, c.height, false); eye.aspect = c.width / c.height; eye.updateProjectionMatrix(); } }
  addEventListener('resize', resize);
  let lastAim = 0;
  function frame(ts, xf) {
    if (!S || S.phase !== 'play') return;
    // Baisse automatique de la qualité si l'appareil rame
    if (ts - prev > 45) slow++; else if (slow) slow--;
    prev = ts; if (slow > 60 && quality > 0) { quality--; slow = 0; $('q').value = quality; }
    const P = S.players.find(p => p.id === me); if (!P) return;
    const W2 = c.width / 2, H2 = c.height / 2, k = Math.max(W2, H2) / 30, now = Date.now() + off, A = aim(), teams = S.mode === 'team' || S.mode === 'capture';
    if (now - lastAim > 250) { lastAim = now; sock.emit('aim', A); }
    if (renderer) track(xf);
    x.clearRect(0, 0, c.width, c.height);
    x.textAlign = 'center'; x.font = '14px system-ui';
    let locked = false;
    const draw = (y, p, label, icon, col, hp) => {
      const dx = diff(y, A.y); let sx = W2 + dx * k, sy = H2 - (p - A.p) * k;
      if (renderer) { const v = view(y, p); sx = v.vis ? v.sx : dx > 0 ? c.width + 1 : -1; sy = v.sy; }
      if (sx < 0 || sx > c.width) { x.fillStyle = col; x.font = '30px system-ui'; x.fillText(dx > 0 ? '▶' : '◀', dx > 0 ? c.width - 20 : 20, Math.max(120, Math.min(c.height - 200, sy))); x.font = '14px system-ui'; return; }
      const sc = 1 + .12 * Math.sin(now / 300 + y / 20);
      const flat = !renderer || typeof icon !== 'number';
      x.strokeStyle = flat ? col : 'transparent'; x.lineWidth = 3; x.shadowColor = col; x.shadowBlur = quality * 10;
      x.beginPath(); x.ellipse(sx, sy + 38 * sc, 34 * sc, 9, 0, 0, 7); x.stroke(); x.beginPath(); x.arc(sx, sy, 34 * sc, 0, 7); x.stroke(); x.shadowBlur = 0;
      if (typeof icon === 'number') { if (renderer) model(label.replace(' 🛡', '') + icon + col, icon, col, y, p, now); else bot(x, sx, sy, sc, icon, col, now); if (!(teams && col === ['#ff4d6d', '#4d8dff'][P.team]) && Math.hypot(dx, p - A.p) < W[P.w].c + 3) locked = true; } else { x.font = '40px system-ui'; x.fillText(icon, sx, sy + 14); }
      x.fillStyle = '#fff'; x.font = '14px system-ui'; x.fillText(label, sx, sy - 58);
      if (hp != null) { x.fillStyle = col; x.fillRect(sx - 30, sy - 53, .6 * hp, 4); }
    };
    if (S.box) { const at = pos(9, now - S.start); draw(at.y, at.p, S.box === 'soin' ? 'Soin : tirez dessus' : 'Double dégâts : tirez dessus', S.box === 'soin' ? '💊' : '⚡', '#63ff8f'); }
    if (S.mode === 'capture') draw(0, 0, 'Zone : visez pour capturer', '🚩', '#ffd23d');
    S.players.forEach(p => { if (p.id === me || !p.on || p.hp <= 0 || p.inv > now) return; const at = pos(p.i, now - S.start), col = teams ? ['#ff4d6d', '#4d8dff'][p.team] : p.col; draw(at.y, at.p, p.name + (p.shield > now ? ' 🛡' : ''), p.av, col, p.hp); });
    fx = fx.filter(f => f.l-- > 0);
    fx.forEach(f => {
      const skin = $('skin').value;
      if (f.beam) { x.strokeStyle = f.beam; x.lineWidth = f.l; x.setLineDash(skin === '2' ? [18, 12] : []); [0, c.width].forEach(sx => { if (skin === '1') zap(sx, c.height, W2, H2); else { x.beginPath(); x.moveTo(sx, c.height); x.lineTo(W2, H2); x.stroke(); } }); x.setLineDash([]); }
      else if (f.zap) { x.strokeStyle = '#bff6ff'; x.lineWidth = 2; for (let i = 0; i < 4; i++) zap(W2, H2, W2 + Math.random() * 160 - 80, H2 + Math.random() * 160 - 80); }
      else if (f.ring) { x.strokeStyle = '#ff8a3d'; x.lineWidth = f.l; x.beginPath(); x.arc(W2, H2, (24 - f.l) * 12, 0, 7); x.stroke(); }
      else { f.x += f.dx; f.y += f.dy; x.fillStyle = f.col; x.globalAlpha = f.l / 30; x.fillRect(f.x, f.y, 4, 4); x.globalAlpha = 1; }
    });
    if (P.shield > now) { x.strokeStyle = '#3df5ff99'; x.lineWidth = 12; x.beginPath(); x.arc(W2, H2, Math.min(W2, H2) - 10, 0, 7); x.stroke(); }
    x.fillStyle = locked ? '#ff2d55' : P.col; x.font = (locked ? 64 : 48) + 'px system-ui'; x.fillText($('ret').value, W2, H2 + 16);
    const rx = c.width - 52, ry = c.height - 260;
    x.fillStyle = '#0009'; x.beginPath(); x.arc(rx, ry, 40, 0, 7); x.fill(); x.fillStyle = '#fff'; x.fillRect(rx - 1, ry - 40, 2, 12);
    S.players.forEach(p => { if (p.id === me || !p.on || p.hp <= 0 || p.inv > now) return; const a = diff(pos(p.i, now - S.start).y, A.y) * Math.PI / 180; x.fillStyle = teams ? ['#ff4d6d', '#4d8dff'][p.team] : p.col; x.beginPath(); x.arc(rx + 30 * Math.sin(a), ry - 30 * Math.cos(a), 5, 0, 7); x.fill(); });
    [[P.hp / 100, P.hp > 35 ? '#63ff8f' : '#ff4d6d'], [P.ammo / W[P.w].a, '#ffd23d']].forEach(([v, col], i) => { x.fillStyle = '#0009'; x.fillRect(12, c.height - 232 + i * 14, 140, 9); x.fillStyle = col; x.fillRect(12, c.height - 232 + i * 14, 140 * Math.max(0, v), 9); });
    [['shield', P.shAt, 'Bouclier'], ['special', P.spAt, 'Spécial']].forEach(([id, at, label]) => { const t = Math.ceil((at - now) / 1000), txt = t > 0 ? label + ' ' + t + ' s' : label; if ($(id).textContent !== txt) $(id).textContent = txt; });
    const left = Math.ceil((S.start - now) / 1000);
    if (left > 0) { x.fillStyle = '#fff'; x.font = 'bold 110px system-ui'; x.fillText(left, W2, H2 - 70); }
    else if (P.hp <= 0) { x.font = 'bold 28px system-ui'; x.fillStyle = '#ff4d6d'; x.fillText(S.mode === 'survival' && !P.lives ? 'Éliminé : spectateur' : 'Réapparition…', W2, H2 - 80); }
    const score = teams ? 'Rouge ' + Math.floor(S.team[0]) + ' / Bleu ' + Math.floor(S.team[1]) : P.pts + ' pts, ' + P.k + ' élim.';
    if (renderer) renderer.render(scene, eye);
    $('hud').textContent = '❤ ' + P.hp + '  🔫 ' + (P.reload ? '…' : P.ammo) + (S.mode === 'survival' ? '  vies ' + P.lives : '') + '\n' + score + '  ⏱ ' + Math.max(0, Math.ceil((S.end - now) / 1000)) + ' s\n' + S.players.filter(p => p.id !== me).map(p => p.name + ' ' + p.hp).join(', ');
  }
  if (renderer) renderer.setAnimationLoop(frame);
  else requestAnimationFrame(function loop(ts) { requestAnimationFrame(loop); frame(ts); });
}

const HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no"><title>LASER ARENA AR</title><style>
*{box-sizing:border-box}body{margin:0;background:radial-gradient(#24135c,#070a24);color:#fff;font:16px system-ui;min-height:100vh;touch-action:manipulation;user-select:none;-webkit-user-select:none}
[hidden]{display:none!important}section{max-width:480px;margin:auto;padding:max(16px,env(safe-area-inset-top)) 16px 30px}h1{font-size:38px;text-align:center;color:#3df5ff;text-shadow:0 0 18px #c86bff}
button,input,select{font:inherit;padding:12px;margin:4px 0;border-radius:12px;border:2px solid #3df5ff;background:#111a4a;color:#fff}input:not([type=checkbox]),select,.big{width:100%}li{list-style:none;border-left:5px solid;padding:8px;margin:4px 0}ul{padding:0}
#game{position:fixed;inset:0;max-width:none;padding:0;overflow:hidden}#gl,#cam,#fxc,#dmg{position:absolute;inset:0;width:100%;height:100%}#cam{object-fit:cover}#gl{pointer-events:none}#fxc{touch-action:none}#dmg{background:#f03;opacity:0;pointer-events:none}
#hud{position:absolute;top:max(8px,env(safe-area-inset-top));left:8px;right:8px;white-space:pre-line;background:#0008;border-radius:10px;padding:8px;font-size:14px;pointer-events:none}
#pad{position:absolute;bottom:max(8px,env(safe-area-inset-bottom));left:8px;right:8px;display:grid;grid-template-columns:1fr 1fr 1.6fr;gap:8px}#pad button{touch-action:none;min-height:52px}#fire{grid-column:3;grid-row:1/3;background:#d9164f;font-size:24px}
#toast{position:fixed;top:30%;width:100%;text-align:center;text-shadow:0 0 6px #000;font-weight:700;pointer-events:none;z-index:9}
</style></head><body><div id="toast"></div>
<section id="home"><h1>LASER ARENA AR</h1><input id="name" maxlength="14" placeholder="Pseudonyme"><canvas id="prev" width="110" height="110" style="display:block;margin:auto"></canvas><select id="av"></select><select id="skin"><option value="0">Faisceau pur</option><option value="1">Faisceau électrique</option><option value="2">Faisceau pointillé</option></select>
<label>Couleur du laser <select id="col"><option value="#ff4d6d">Rouge</option><option value="#4d8dff">Bleu</option><option value="#63ff8f">Vert</option><option value="#c86bff">Violet</option></select></label>
<select id="w"></select><select id="sp"><option value="invisible">Invisibilité</option><option value="vitesse">Accélération</option><option value="multi">Tir multiple</option><option value="emp">Explosion EMP</option></select>
<label>Réticule <select id="ret"><option>+</option><option>⊕</option><option>◎</option><option>✛</option></select></label>
<button class="big" id="create">Créer une partie</button><input id="code" maxlength="6" placeholder="Code de la partie"><button class="big" id="join">Rejoindre la partie</button>
<details><summary>Paramètres et statistiques</summary><p><label><input type="checkbox" id="mus"> Musique</label> <label><input type="checkbox" id="sfx"> Effets sonores</label></p><select id="q"><option value="0">Économique</option><option value="1">Équilibré</option><option value="2">Ultra</option></select><p id="stats"></p></details>
<p>Jouez dans un espace dégagé et regardez où vous marchez.</p></section>
<section id="lobby" hidden><h1 id="room"></h1><button class="big" id="share">Partager le lien</button><select id="mode"><option value="ffa">Chacun pour soi (10 élim.)</option><option value="team">Équipes (20 élim.)</option><option value="survival">Survie (3 vies)</option><option value="capture">Capture de zone</option></select><p id="count"></p><ul id="list"></ul><div id="chat"></div><button class="big" id="ready">Prêt</button><div id="bots"><button id="addbot">+ Bot</button> <button id="delbot">− Bot</button></div><button class="big" id="start">Lancer la partie</button><button class="big leave">Quitter la salle</button></section>
<section id="game" hidden><video id="cam" playsinline muted autoplay></video><canvas id="gl"></canvas><canvas id="fxc"></canvas><div id="dmg"></div><div id="hud"></div><div id="feed" style="position:absolute;top:110px;left:8px;font-size:13px;text-shadow:0 0 4px #000;white-space:pre-line;pointer-events:none"></div><div id="pad"><button id="reload">Recharger</button><button id="shield">Bouclier</button><button id="fire">FIRE</button><button id="special">Spécial</button><button id="recal">Recentrer</button><button id="xr" hidden>AR 3D</button><button id="anchor" hidden>Poser la base</button></div></section>
<section id="over" hidden><h1 id="result"></h1><ul id="board"></ul><button class="big" id="again">Rejouer</button><button class="big leave">Accueil</button></section>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script><script src="/socket.io/socket.io.js"></script><script>CLIENT</script></body></html>`;

const script = '(' + client + ')(' + JSON.stringify(W) + ',' + JSON.stringify(CHAT) + ',' + pos + ')';
app.get('/', (q, res) => res.send(HTML.replace('CLIENT', () => script)));
srv.listen(process.env.PORT || 3000, () => console.log('LASER ARENA AR prêt'));
