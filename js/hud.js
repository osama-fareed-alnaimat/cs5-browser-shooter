// =====================================================================
// hud.js — DOM based HUD: vitals, ammo, money, timer, scores, crosshair,
// kill feed, scoreboard, chat, hit marker, damage direction, buy menu,
// center messages, scope overlay and the match summary.
// All player-provided text is inserted with textContent (no XSS).
// =====================================================================
import { WEAPONS, ARMOR, MEDKIT, BUY_ITEMS, TEAM_NAMES } from './config.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const teamClass = t => (t === 'CT' ? 'ct' : t === 'T' ? 't' : 'ffa');

let centerTimer = 0, subTimer = 0, hitTimer = 0;
const cache = {};
/** Only touch the DOM when a value actually changed (keeps 60 FPS). */
function setText(id, v) {
  if (cache[id] === v) return;
  cache[id] = v;
  $(id).textContent = v;
}

export const HUD = {
  // ------------------------------------------------------------ per-frame values
  /** Health and armor bars (0-100). Health turns yellow at 50 and red, pulsing, at 25. */
  vitals(hp, armor) {
    setText('hp', String(hp));
    setText('armor', String(armor));
    const key = hp + '/' + armor;
    if (cache.vitals === key) return;
    cache.vitals = key;
    const hpFill = $('hp-fill');
    hpFill.style.width = Math.max(0, Math.min(100, hp)) + '%';
    hpFill.classList.toggle('mid', hp <= 50 && hp > 25);
    hpFill.classList.toggle('low', hp <= 25);
    $('hp-row').classList.toggle('low', hp <= 25);
    $('armor-fill').style.width = Math.max(0, Math.min(100, armor)) + '%';
  },
  money(v) { setText('money', '$' + v); },
  ammo(weaponId, a, reloading) {
    setText('weapon-name', WEAPONS[weaponId].name + (reloading ? ' — reloading…' : ''));
    if (!a) setText('ammo', weaponId === 'grenade' ? '' : '∞');
    else setText('ammo', `${a.mag} / ${a.reserve}`);
    $('ammo').classList.toggle('low', !!a && a.mag <= Math.ceil(WEAPONS[weaponId].mag * 0.2));
  },
  slots(ws) {
    const key = [1, 2, 3, 4].map(s => (ws.weaponIn(s) || '-') + (s === ws.slot ? '*' : '')).join('|') + ws.inv.grenades + '/' + (ws.inv.medkits || 0);
    if (cache.slots === key) return;
    cache.slots = key;
    const box = $('slots');
    box.textContent = '';
    for (const s of [1, 2, 3, 4]) {
      const w = ws.weaponIn(s);
      if (!w) continue;
      const label = `${s} ${WEAPONS[w].name}${w === 'grenade' ? ' x' + ws.inv.grenades : ''}`;
      box.appendChild(el('div', 'slot' + (s === ws.slot ? ' active' : ''), label));
    }
    if (ws.inv.medkits > 0) box.appendChild(el('div', 'slot medkit', 'H Medkit x' + ws.inv.medkits));
  },
  timer(phase, seconds) {
    let txt = '';
    if (seconds >= 0) {
      const s = Math.ceil(seconds);
      txt = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    } else txt = 'DM';
    setText('timer', txt);
    $('timer').classList.toggle('freeze', phase === 'freeze');
  },
  scores(mode, sc, round, myKills, limit) {
    if (mode === 'ffa') {
      setText('score-ct', String(myKills));
      setText('score-t', String(limit));
      setText('round-label', 'Free-for-all · your kills / goal');
    } else {
      setText('score-ct', String(sc[0]));
      setText('score-t', String(sc[1]));
      setText('round-label', `Round ${round}`);
    }
  },
  crosshair(spreadPx, visible) {
    const gap = Math.round(Math.min(60, 4 + spreadPx));
    if (cache.gap !== gap) { cache.gap = gap; $('crosshair').style.setProperty('--gap', gap + 'px'); }
    const v = visible ? '' : 'none';
    if (cache.chv !== v) { cache.chv = v; $('crosshair').style.display = v; }
  },
  scope(on) {
    if (cache.scope === on) return;
    cache.scope = on;
    $('scope').classList.toggle('hidden', !on);
  },
  buyHint(text) { setText('buy-hint', text); },
  spectate(text) {
    setText('spectate', text);
    $('spectate').classList.toggle('hidden', !text);
  },
  netinfo(text) { setText('netinfo', text); },

  // ------------------------------------------------------------ events
  center(text, sub = '', ms = 2500) {
    $('center-msg').textContent = text;
    $('center-msg').classList.add('show');
    clearTimeout(centerTimer);
    centerTimer = setTimeout(() => $('center-msg').classList.remove('show'), ms);
    if (sub) this.sub(sub, ms);
  },
  sub(text, ms = 2000) {
    $('sub-msg').textContent = text;
    $('sub-msg').classList.add('show');
    clearTimeout(subTimer);
    subTimer = setTimeout(() => $('sub-msg').classList.remove('show'), ms);
  },
  hitmarker(headshot, kill) {
    const h = $('hitmarker');
    h.className = 'show' + (headshot || kill ? ' strong' : '');
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => { h.className = ''; }, kill ? 300 : 150);
  },
  flash() {
    const f = $('flash');
    f.classList.remove('on');
    void f.offsetWidth; // restart CSS animation
    f.classList.add('on');
  },
  /** angle: radians, 0 = in front, positive = to the left */
  damageDirection(angle) {
    const d = el('div', 'dmg-arrow');
    d.style.transform = `rotate(${-angle}rad)`;
    $('dmgdir').appendChild(d);
    setTimeout(() => d.remove(), 1000);
  },
  killfeed(k) {
    const row = el('div', 'kf-row');
    if (k.k && k.kid !== k.vid) row.appendChild(el('span', teamClass(k.kt), k.k));
    row.appendChild(el('span', 'kf-weapon', WEAPONS[k.w] ? WEAPONS[k.w].name : k.w));
    if (k.hs) {
      const hs = el('span', 'kf-hs');
      hs.title = 'Headshot';
      hs.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8" cy="7" r="1.6" fill="currentColor"/><path d="M8 0v3M8 11v5M0 7h3M13 7h3" stroke="currentColor" stroke-width="1.5"/></svg>';
      row.appendChild(hs);
    }
    row.appendChild(el('span', teamClass(k.vt), k.v));
    const feed = $('killfeed');
    feed.prepend(row);
    while (feed.children.length > 6) feed.lastChild.remove();
    setTimeout(() => row.remove(), 7000);
  },

  // ------------------------------------------------------------ chat
  addChat(m, logIds = ['chatlog', 'lobby-chatlog']) {
    for (const id of logIds) {
      const log = $(id);
      if (!log) continue;
      const row = el('div', 'chat-row' + (m.system ? ' system' : ''));
      if (!m.system) row.appendChild(el('span', 'chat-name ' + teamClass(m.team), m.name + ': '));
      row.appendChild(el('span', 'chat-text', m.text));
      log.appendChild(row);
      while (log.children.length > 60) log.firstChild.remove();
      log.scrollTop = log.scrollHeight;
      if (id === 'chatlog') { row.classList.add('fade'); }
    }
  },
  clearChat() { $('chatlog').textContent = ''; $('lobby-chatlog').textContent = ''; },

  // ------------------------------------------------------------ scoreboard
  scoreboard(show, snap, myId) {
    const sb = $('scoreboard');
    sb.classList.toggle('hidden', !show);
    if (!show || !snap) return;
    sb.textContent = '';
    const groups = snap.mode === 'ffa' ? [['FFA', 'Free-for-all']] : [['CT', TEAM_NAMES.CT + ' — ' + snap.sc[0]], ['T', TEAM_NAMES.T + ' — ' + snap.sc[1]]];
    for (const [team, title] of groups) {
      sb.appendChild(el('h3', teamClass(team), title));
      const table = el('table');
      const head = el('tr');
      for (const h of ['Name', 'Team', 'K', 'D', 'Money', 'Ping']) head.appendChild(el('th', null, h));
      table.appendChild(head);
      const list = snap.pl.filter(p => snap.mode === 'ffa' || p.tm === team).sort((a, b) => b.k - a.k || a.d - b.d);
      for (const p of list) {
        const tr = el('tr', (p.id === myId ? 'me ' : '') + (p.a ? '' : 'dead'));
        const teamLabel = p.tm === 'FFA' ? '—' : p.tm;
        for (const v of [p.n + (p.a ? '' : ' ☠'), teamLabel, p.k, p.d, '$' + p.m, p.pg + ' ms']) tr.appendChild(el('td', null, String(v)));
        table.appendChild(tr);
      }
      sb.appendChild(table);
    }
  },

  // ------------------------------------------------------------ buy menu
  buyMenu(show, money, onBuy, free = false) {
    const menu = $('buymenu');
    menu.classList.toggle('hidden', !show);
    if (!show) return;
    const list = $('buy-list');
    list.textContent = '';
    BUY_ITEMS.forEach((item, i) => {
      const name = item === 'armor' ? ARMOR.name + ' (50% dmg reduction)' : item === 'medkit' ? MEDKIT.name + ' (+' + MEDKIT.heal + ' HP, press H)' : WEAPONS[item].name;
      const price = item === 'armor' ? ARMOR.price : item === 'medkit' ? MEDKIT.price : WEAPONS[item].price;
      const b = el('button', 'buy-item' + (!free && money < price ? ' poor' : ''));
      b.appendChild(el('span', 'key', String(i + 1)));
      b.appendChild(el('span', 'nm', name));
      b.appendChild(el('span', 'pr', free ? 'FREE' : '$' + price));
      b.onclick = () => onBuy(item);
      list.appendChild(b);
    });
    $('buy-money').textContent = free ? 'Free weapons' : '$' + money;
  },

  // ------------------------------------------------------------ summary
  summary(m, myId) {
    const box = $('summary');
    box.classList.remove('hidden');
    const inner = $('summary-inner');
    inner.textContent = '';
    let title;
    if (m.mode === 'ffa') title = m.winner ? `${m.winner} wins the match!` : 'Match over';
    else title = `${TEAM_NAMES[m.winner]} win the match! (${m.sc[0]} – ${m.sc[1]})`;
    inner.appendChild(el('h2', m.mode === 'ffa' ? '' : teamClass(m.winner), title));
    const table = el('table');
    const head = el('tr');
    for (const h of ['#', 'Name', 'Team', 'Kills', 'Deaths']) head.appendChild(el('th', null, h));
    table.appendChild(head);
    m.stats.forEach((p, i) => {
      const tr = el('tr', p.id === myId ? 'me' : '');
      for (const v of [i + 1, p.name, p.team === 'FFA' ? '—' : p.team, p.kills, p.deaths]) tr.appendChild(el('td', null, String(v)));
      table.appendChild(tr);
    });
    inner.appendChild(table);
    inner.appendChild(el('p', 'muted', 'Returning to the lobby in a few seconds…'));
  },
  hideSummary() { $('summary').classList.add('hidden'); },
};
