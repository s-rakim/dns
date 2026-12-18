/* mydns dashboard. Plain JavaScript, no build step, no outside requests. */
'use strict';

(() => {
  // ------------------------------------------------------------------ DOM helpers

  const SVGNS = 'http://www.w3.org/2000/svg';

  function add(el, kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid instanceof Node ? kid : String(kid));
    }
    return el;
  }

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'style') Object.assign(el.style, value);
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else if (key === 'value' || key === 'checked' || key === 'selected' || key === 'disabled' || key === 'hidden') el[key] = value;
      else el.setAttribute(key, value === true ? '' : String(value));
    }
    return add(el, kids);
  }

  function s(tag, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'style') Object.assign(el.style, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, String(value));
    }
    return add(el, kids);
  }

  function clear(el) {
    while (el.firstChild) el.firstChild.remove();
    return el;
  }

  const $ = (sel, root = document) => root.querySelector(sel);

  // ------------------------------------------------------------------ icons

  const ICONS = {
    funnel: ['M4 5h16l-6 7.5V18l-4 2v-7.5z'],
    plug: ['M9 7V3', 'M15 7V3', 'M7 7h10v4a5 5 0 0 1-10 0z', 'M12 16v5'],
    shield: ['M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6z'],
    eyeoff: ['M3 3l18 18', 'M10.6 6.1A9.7 9.7 0 0 1 12 6c5 0 8.5 4 9.5 6a12.8 12.8 0 0 1-2.6 3.5',
      'M6.6 6.6C4.7 7.9 3.3 9.8 2.5 12c1 2 4.5 6 9.5 6 1.7 0 3.2-.4 4.5-1.1', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'],
    family: [{ c: [9, 8, 3] }, { c: [17, 10, 2.2] }, 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M15.5 14.6c2.6-.4 5.5 1.4 5.5 4.4'],
    ban: [{ c: [12, 12, 9] }, 'M5.6 5.6l12.8 12.8'],
    checkcircle: [{ c: [12, 12, 9] }, 'M8 12.5l2.7 2.7L16 10'],
    chart: ['M3 20h18', 'M7 16v-5', 'M12 16V6', 'M17 16v-8'],
    list: ['M9 6h12', 'M9 12h12', 'M9 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
    sliders: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', { c: [15, 7, 2] }, { c: [9, 17, 2] }],
    devices: [{ r: [3, 5, 13, 9, 1.5] }, 'M7 18h5', 'M9.5 14v4', { r: [18, 9, 3.5, 10, 1] }],
    server: [{ r: [3, 4, 18, 7, 2] }, { r: [3, 13, 18, 7, 2] }, 'M7 7.5h.01', 'M7 16.5h.01'],
    plus: ['M12 5v14', 'M5 12h14'],
    x: ['M6 6l12 12', 'M18 6L6 18'],
    chevron: ['M6 9l6 6 6-6'],
    updown: ['M8 9l4-4 4 4', 'M8 15l4 4 4-4'],
    search: [{ c: [11, 11, 7] }, 'M20 20l-3.5-3.5'],
    external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
    copy: [{ r: [9, 9, 11, 11, 2] }, 'M5 15V5a1 1 0 0 1 1-1h9'],
    refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
    download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
    upload: ['M12 20V9', 'M7 14l5-5 5 5', 'M5 4h14'],
    trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
    sun: [{ c: [12, 12, 4] }, 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2',
      'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'],
    moon: ['M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z'],
    menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
    info: [{ c: [12, 12, 9] }, 'M12 11v5', 'M12 8h.01'],
    alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
    globe: [{ c: [12, 12, 9] }, 'M3 12h18', 'M12 3c3 3.5 3 14.5 0 18', 'M12 3c-3 3.5-3 14.5 0 18'],
    clock: [{ c: [12, 12, 9] }, 'M12 7v5l3 2'],
    play: ['M8 5v14l11-7z'],
    pause: ['M9 5v14', 'M15 5v14'],
    tag: ['M3 12V4h8l9 9-8 8z', 'M7.5 7.5h.01'],
    user: [{ c: [12, 8, 4] }, 'M4 21c0-4 3.6-7 8-7s8 3 8 7'],
    lock: [{ r: [5, 11, 14, 10, 2] }, 'M8 11V8a4 4 0 0 1 8 0v3'],
    edit: ['M4 20h4L19 9l-4-4L4 16z'],
    star: ['M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z'],
    layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5'],
    check: ['M5 12.5l4.5 4.5L19 7'],
    arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
    swap: ['M7 7h13', 'M16 3l4 4-4 4', 'M17 17H4', 'M8 13l-4 4 4 4'],
  };

  function icon(name, cls = '') {
    const el = s('svg', { class: 'icon ' + cls, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    for (const part of ICONS[name] || []) {
      if (typeof part === 'string') el.append(s('path', { d: part }));
      else if (part.c) el.append(s('circle', { cx: part.c[0], cy: part.c[1], r: part.c[2] }));
      else if (part.r) el.append(s('rect', { x: part.r[0], y: part.r[1], width: part.r[2], height: part.r[3], rx: part.r[4] }));
    }
    return el;
  }

  // ------------------------------------------------------------------ formatting

  const numberFmt = new Intl.NumberFormat();
  const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const timeSecFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const dayTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric' });
  const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const num = (n) => (n >= 10000 ? compactFmt.format(n) : numberFmt.format(n || 0));
  const pct = (part, whole) => {
    if (!whole) return '0%';
    const v = (100 * part) / whole;
    return (v > 0 && v < 10 ? v.toFixed(1) : Math.round(v)) + '%';
  };

  function ago(ts) {
    if (!ts) return 'never';
    const sec = Math.max(0, Date.now() / 1000 - ts);
    if (sec < 45) return 'just now';
    if (sec < 3600) return Math.max(1, Math.round(sec / 60)) + ' min ago';
    if (sec < 86400) return Math.round(sec / 3600) + ' h ago';
    const days = Math.round(sec / 86400);
    if (days === 1) return 'yesterday';
    if (days < 14) return days + ' days ago';
    return dayFmt.format(new Date(ts * 1000));
  }

  function hhmmLabel(hhmm) {
    if (hhmm === '00:00' || hhmm === '24:00') return 'Midnight';
    const [hh, mm] = hhmm.split(':').map(Number);
    return timeFmt.format(new Date(2000, 0, 1, hh, mm));
  }

  const plural = (n, one, many) => `${numberFmt.format(n)} ${n === 1 ? one : many || one + 's'}`;

  // ------------------------------------------------------------------ state

  const S = {
    boot: null,
    state: null,
    devices: [],
    status: null,
    lists: {},
    you: null,
    catalog: null,
    services: [],
    svc: {},
    listById: {},
    route: { page: 'setup', profile: '' },
    applying: false,
    probe: null,
    navOpen: false,
  };

  const PAGES = {
    setup: { label: 'Setup', icon: 'plug' },
    security: { label: 'Security', icon: 'shield' },
    privacy: { label: 'Privacy', icon: 'eyeoff' },
    parental: { label: 'Parental control', icon: 'family' },
    denylist: { label: 'Denylist', icon: 'ban' },
    allowlist: { label: 'Allowlist', icon: 'checkcircle' },
    analytics: { label: 'Analytics', icon: 'chart' },
    logs: { label: 'Logs', icon: 'list' },
    settings: { label: 'Settings', icon: 'sliders' },
  };
  const GLOBAL_PAGES = {
    devices: { label: 'Devices', icon: 'devices' },
    server: { label: 'Server', icon: 'server' },
  };

  const SERVICE_GROUPS = {
    ai: 'AI', cdn: 'CDN', dating: 'Dating', gambling: 'Gambling', gaming: 'Gaming', hosting: 'Hosting',
    messenger: 'Messaging', privacy: 'Privacy', shopping: 'Shopping', social_network: 'Social',
    software: 'Software', streaming: 'Streaming',
  };
  const LIST_GROUPS = {
    ads: 'Ads & trackers', privacy: 'Privacy', security: 'Security', regional: 'Regional',
    parental: 'Parental', allow: 'Allowlists', custom: 'Added by you',
  };
  const TRANSPORTS = {
    tailnet: 'Tailscale (WireGuard)', doh: 'DNS-over-HTTPS', dot: 'DNS-over-TLS', doq: 'DNS-over-QUIC',
    dnscrypt: 'DNSCrypt', plain: 'Unencrypted',
  };
  const TLD_SUGGESTIONS = ['zip', 'mov', 'top', 'xyz', 'click', 'link', 'icu', 'cyou', 'sbs', 'cfd', 'rest', 'bond',
    'quest', 'buzz', 'monster', 'tk', 'ml', 'ga', 'cf', 'gq', 'work', 'support'];

  const profile = () => S.state.profiles[S.route.profile];
  // the Cloudflare Workers build (serverless/) serves this same dashboard
  const serverless = () => Boolean(S.boot && S.boot.server && S.boot.server.mode === 'serverless');
  const defaultId = () => S.state.settings.default_profile;
  const profileName = (pid) => (S.state.profiles[pid] || {}).name || 'Unknown profile';

  function indexCatalog() {
    S.listById = Object.fromEntries(S.catalog.lists.map((l) => [l.id, l]));
    S.svc = Object.fromEntries(S.services.map((x) => [x.id, x]));
  }

  // ------------------------------------------------------------------ API

  async function api(method, path, body) {
    const opts = { method, headers: { 'X-Mydns': '1' }, credentials: 'same-origin' };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch('/api' + path, opts);
    } catch (err) {
      throw new Error("Can't reach mydns. Is the server running?");
    }
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (res.status === 401 && path !== '/login') {
      showLogin();
      throw new Error('Log in first.');
    }
    if (!res.ok) {
      const error = new Error((data && data.error) || `Request failed (${res.status})`);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  async function mutate(fn) {
    try {
      const result = await fn();
      markChanged();
      return result;
    } catch (err) {
      toast(err.message, 'bad');
      return null;
    }
  }

  function setProfile(p) {
    if (p && p.id) S.state.profiles[p.id] = p;
  }

  async function patchProfile(pid, body) {
    const r = await mutate(() => api('PATCH', `/profiles/${pid}`, body));
    if (r) setProfile(r.profile);
    return r;
  }

  async function addItems(pid, section, payload) {
    const r = await mutate(() => api('POST', `/profiles/${pid}/${section}`, payload));
    if (r) setProfile(r.profile);
    return r;
  }

  async function patchItem(pid, section, id, body) {
    const r = await mutate(() => api('PATCH', `/profiles/${pid}/${section}/${encodeURIComponent(id)}`, body));
    if (r) setProfile(r.profile);
    return r;
  }

  async function removeItem(pid, section, id) {
    const r = await mutate(() => api('DELETE', `/profiles/${pid}/${section}/${encodeURIComponent(id)}`));
    if (r) setProfile(r.profile);
    return r;
  }

  async function reloadState() {
    const r = await api('GET', '/state');
    S.state = r.state;
    S.lists = r.lists;
  }

  async function reloadDevices() {
    const r = await api('GET', '/devices');
    S.devices = r.devices;
    S.you = r.you;
  }

  // the "Applying…" indicator: poll until the engine has caught up
  let pollTimer = 0;
  function markChanged() {
    S.applying = true;
    renderStatusLine();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(pollApplied, 500);
  }

  async function pollApplied() {
    try {
      const st = await api('GET', '/status');
      S.status = st;
      if (st.applied_revision >= st.revision && !st.applying) {
        S.applying = false;
        renderStatusLine();
        await reloadDevices().catch(() => {});
        if (['devices', 'setup'].includes(S.route.page)) rerender();
        return;
      }
    } catch (err) {
      // try again below
    }
    pollTimer = setTimeout(pollApplied, serverless() ? 4000 : 900);
  }

  // ------------------------------------------------------------------ small components

  function toast(message, kind = 'ok') {
    let box = $('.toasts');
    if (!box) {
      box = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
      document.body.append(box);
    }
    const el = h('div', { class: 'toast ' + kind }, icon(kind === 'bad' ? 'alert' : 'check'), h('div', null, message));
    box.append(el);
    setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 3200);
  }

  function btn(label, opts = {}) {
    const cls = ['btn', opts.kind || '', opts.small ? 'sm' : ''].join(' ').trim();
    return h('button', {
      type: opts.type || 'button', class: cls, onclick: opts.onClick, disabled: opts.disabled,
      title: opts.title, id: opts.id, 'aria-label': opts.aria,
    }, opts.icon ? icon(opts.icon, 'sm') : null, label);
  }

  function iconBtn(name, label, onClick, extra = '') {
    return h('button', { type: 'button', class: 'icon-btn ' + extra, 'aria-label': label, title: label, onclick: onClick },
      icon(name, 'sm'));
  }

  function linkBtn(label, href, opts = {}) {
    return h('a', {
      class: ['btn', opts.kind || '', opts.small ? 'sm' : ''].join(' ').trim(), href,
      target: opts.external ? '_blank' : null, rel: opts.external ? 'noopener noreferrer' : null,
      download: opts.download || null,
    }, opts.icon ? icon(opts.icon, 'sm') : null, label, opts.external ? icon('external', 'sm') : null);
  }

  function switchEl({ id, on, label, onChange, disabled }) {
    const el = h('button', {
      type: 'button', class: 'switch', role: 'switch', id, 'aria-checked': on ? 'true' : 'false',
      'aria-label': label, disabled,
    });
    el.addEventListener('click', async () => {
      const next = el.getAttribute('aria-checked') !== 'true';
      el.setAttribute('aria-checked', String(next));
      el.disabled = true;
      const ok = await onChange(next);
      el.disabled = false;
      if (ok === null || ok === false) el.setAttribute('aria-checked', String(!next));
    });
    return el;
  }

  function toggleRow({ id, title, desc, meta, on, onChange, badge, disabled }) {
    return h('div', { class: 'row' },
      h('div', { class: 'row-main' },
        h('div', { class: 'title' }, title, badge || null),
        desc ? h('div', { class: 'desc' }, desc) : null,
        meta ? h('div', { class: 'meta' }, meta) : null),
      switchEl({ id, on, label: title, disabled, onChange }));
  }

  function card({ title, desc, actions, body, foot, flush, id, cls }) {
    return h('section', { class: 'card ' + (cls || ''), id },
      title ? h('div', { class: 'card-head' },
        h('div', null, h('h2', null, title), desc ? h('p', null, desc) : null),
        actions ? h('div', { class: 'inline' }, actions) : null) : null,
      body !== undefined ? h('div', { class: 'card-body' + (flush ? ' flush' : '') }, body) : null,
      foot ? h('div', { class: 'card-foot' }, foot) : null);
  }

  function head(title, desc, actions) {
    return h('div', { class: 'page-head' },
      h('div', null, h('h1', null, title), desc ? h('p', null, desc) : null),
      actions ? h('div', { class: 'inline' }, actions) : null);
  }

  function field(label, control, hint) {
    return h('label', { class: 'field' }, h('span', null, label), control, hint ? h('small', null, hint) : null);
  }

  function selectEl(options, value, onChange, attrs = {}) {
    const el = h('select', Object.assign({ class: 'select' }, attrs),
      options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label)));
    if (onChange) el.addEventListener('change', () => onChange(el.value));
    return el;
  }

  function note(kind, ...kids) {
    return h('div', { class: 'note ' + (kind || '') },
      icon(kind === 'bad' || kind === 'warn' ? 'alert' : kind === 'ok' ? 'checkcircle' : 'info', 'sm'), h('div', null, kids));
  }

  function badge(text, kind = '') {
    return h('span', { class: 'badge ' + kind }, text);
  }

  function empty(title, text) {
    return h('div', { class: 'empty' }, h('strong', null, title), text);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const area = h('textarea', { class: 'sr-only' });
    area.value = text;
    document.body.append(area);
    area.select();
    try {
      document.execCommand('copy');
    } finally {
      area.remove();
    }
    return Promise.resolve();
  }

  function copyBox(text) {
    return h('span', { class: 'copy' }, h('code', null, text),
      iconBtn('copy', 'Copy ' + text, () => copyText(text).then(() => toast('Copied ' + text))));
  }

  function svcIcon(id) {
    const svc = S.svc[id];
    const el = h('span', { class: 'svc-icon', 'aria-hidden': 'true' });
    if (svc && svc.icon) {
      const url = `url("data:image/svg+xml;base64,${svc.icon}")`;
      el.style.webkitMaskImage = url;
      el.style.maskImage = url;
    }
    return el;
  }

  // dialogs ------------------------------------------------------------

  function openDialog({ title, desc, tools, body, foot, onClose, padded = true, wide = false }) {
    const dlg = h('dialog', { class: 'modal', 'aria-label': title });
    if (wide) dlg.style.width = 'min(760px, calc(100vw - 24px))';
    const close = () => dlg.close();
    add(dlg, [
      h('div', { class: 'modal-head' },
        h('div', null, h('h2', null, title), desc ? h('p', null, desc) : null),
        iconBtn('x', 'Close', close)),
      tools ? h('div', { class: 'modal-tools' }, tools) : null,
      h('div', { class: 'modal-body' + (padded ? ' padded' : '') }, body),
      foot ? h('div', { class: 'modal-foot' }, foot) : null]);
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) close();
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (onClose) onClose();
    });
    document.body.append(dlg);
    dlg.showModal();
    return { dlg, close };
  }

  function confirmBox(title, text, okLabel = 'OK', danger = false) {
    return new Promise((resolve) => {
      let answer = false;
      const { close } = openDialog({
        title,
        body: h('p', { class: 'muted' }, text),
        foot: [
          btn('Cancel', { kind: 'ghost', onClick: () => close() }),
          btn(okLabel, { kind: danger ? 'danger' : 'primary', onClick: () => { answer = true; close(); } }),
        ],
        onClose: () => resolve(answer),
      });
    });
  }

  // generic picker: search + group filter + add/remove per row
  function picker({ title, desc, items, groups, isOn, onAdd, onRemove, describe, placeholder }) {
    let query = '';
    let group = '';
    const listBox = h('div');
    const search = h('input', { class: 'input', type: 'search', placeholder: placeholder || 'Search', 'aria-label': 'Search' });
    const chips = groups && groups.length > 1 ? h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter' }) : null;

    function drawChips() {
      if (!chips) return;
      clear(chips);
      for (const g of [{ id: '', label: 'All' }, ...groups]) {
        chips.append(h('button', {
          type: 'button', 'aria-pressed': String(group === g.id),
          onclick: () => { group = g.id; drawChips(); draw(); },
        }, g.label));
      }
    }

    function draw() {
      clear(listBox);
      const q = query.trim().toLowerCase();
      const shown = items.filter((it) => (!group || it.group === group)
        && (!q || [it.name, it.id, it.desc || '', it.source || ''].join(' ').toLowerCase().includes(q)));
      if (!shown.length) {
        listBox.append(empty('Nothing matches', 'Try a different search.'));
        return;
      }
      const rows = h('div', { class: 'rows' });
      for (const it of shown.slice(0, 400)) {
        const d = describe(it);
        const on = isOn(it);
        const action = btn(on ? 'Remove' : 'Add', { kind: on ? 'ghost' : 'primary', small: true, icon: on ? null : 'plus' });
        action.addEventListener('click', async () => {
          action.disabled = true;
          const result = isOn(it) ? await onRemove(it) : await onAdd(it);
          action.disabled = false;
          if (result) draw();
        });
        rows.append(h('div', { class: 'row' },
          d.icon || null,
          h('div', { class: 'row-main' },
            h('div', { class: 'title' }, d.title, d.badge || null),
            d.desc ? h('div', { class: 'desc' }, d.desc) : null,
            d.meta ? h('div', { class: 'meta' }, d.meta) : null),
          action));
      }
      listBox.append(rows);
    }

    search.addEventListener('input', () => { query = search.value; draw(); });
    drawChips();
    draw();
    openDialog({
      title, desc, padded: false, wide: true,
      tools: [h('div', { class: 'search' }, icon('search', 'sm'), search), chips],
      body: listBox,
      foot: [btn('Done', { kind: 'primary', onClick: (e) => e.target.closest('dialog').close() })],
      onClose: () => rerender(),
    });
    search.focus();
  }

  // ------------------------------------------------------------------ shell

  function rerender() {
    const active = document.activeElement && document.activeElement.id;
    const scroll = window.scrollY;
    renderPage();
    window.scrollTo(0, scroll);
    if (active) {
      const again = document.getElementById(active);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function parseRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    const saved = localStorage.getItem('mydns-profile');
    const fallback = S.state.profiles[saved] ? saved : defaultId();
    if (parts[0] === 'p' && S.state.profiles[parts[1]]) {
      return { profile: parts[1], page: PAGES[parts[2]] ? parts[2] : 'setup', query: parts.slice(3) };
    }
    if (GLOBAL_PAGES[parts[0]]) return { profile: fallback, page: parts[0], global: true };
    return { profile: fallback, page: 'setup' };
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  function render() {
    S.route = parseRoute();
    localStorage.setItem('mydns-profile', S.route.profile);
    const root = $('#root');
    if (!$('.app', root)) {
      clear(root).append(
        h('div', { class: 'app' },
          h('aside', { class: 'sidebar', id: 'sidebar' }),
          h('div', { class: 'main' },
            h('header', { class: 'topbar' },
              iconBtn('menu', 'Open menu', () => setNav(true)),
              h('strong', { id: 'topbar-title' }, 'mydns')),
            h('main', { class: 'content', id: 'content' }))));
    }
    setNav(false);
    renderSidebar();
    renderPage();
    window.scrollTo(0, 0);
  }

  function setNav(open) {
    S.navOpen = open;
    const app = $('.app');
    if (!app) return;
    app.classList.toggle('nav-open', open);
    const old = $('.scrim');
    if (old) old.remove();
    if (open) app.append(h('div', { class: 'scrim', onclick: () => setNav(false) }));
  }

  function renderSidebar() {
    const side = clear($('#sidebar'));
    const p = profile();
    const pid = S.route.profile;
    const devicesIn = S.devices.filter((d) => d.profile === pid).length;
    const menu = h('div', { class: 'menu', hidden: true, role: 'menu' });
    const toggleMenu = (show) => {
      menu.hidden = !show;
      switcherBtn.setAttribute('aria-expanded', String(show));
    };
    const switcherBtn = h('button', {
      type: 'button', class: 'switcher-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: (e) => { e.stopPropagation(); toggleMenu(menu.hidden); },
    },
    h('span', { class: 'avatar' }, (p.name || '?').slice(0, 1).toUpperCase()),
    h('span', { class: 'switcher-text' },
      h('strong', null, p.name),
      h('span', null, pid === defaultId() ? `Default · ${plural(devicesIn, 'device')}` : plural(devicesIn, 'device'))),
    icon('updown', 'sm'));

    const names = Object.values(S.state.profiles).sort((a, b) => (a.id !== defaultId()) - (b.id !== defaultId())
      || a.name.localeCompare(b.name));
    for (const item of names) {
      const page = S.route.global ? 'setup' : S.route.page;
      menu.append(h('button', {
        type: 'button', class: 'menu-item', role: 'menuitem',
        onclick: () => { toggleMenu(false); go(`#/p/${item.id}/${page}`); },
      },
      h('span', { class: 'avatar' }, item.name.slice(0, 1).toUpperCase()),
      h('span', null, item.name),
      item.id === pid ? h('span', { class: 'check' }, icon('check', 'sm')) : null));
    }
    menu.append(h('div', { class: 'menu-sep' }),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: () => { toggleMenu(false); newProfileDialog(); } },
        icon('plus', 'sm'), 'New profile'));
    document.addEventListener('click', () => toggleMenu(false), { once: true });

    const nav = h('nav', { class: 'nav', 'aria-label': 'Profile' });
    for (const [key, page] of Object.entries(PAGES)) {
      nav.append(h('a', { href: `#/p/${pid}/${key}`, 'aria-current': !S.route.global && S.route.page === key ? 'page' : null },
        icon(page.icon), page.label,
        key === 'denylist' || key === 'allowlist' ? h('span', { class: 'count' }, p[key].length || '') : null));
    }
    const nav2 = h('nav', { class: 'nav', 'aria-label': 'Server' }, h('div', { class: 'nav-label' }, 'Server'));
    for (const [key, page] of Object.entries(GLOBAL_PAGES)) {
      nav2.append(h('a', { href: `#/${key}`, 'aria-current': S.route.page === key ? 'page' : null },
        icon(page.icon), page.label,
        key === 'devices' ? h('span', { class: 'count' }, S.devices.length || '') : null));
    }

    const theme = localStorage.getItem('mydns-theme') || '';
    const themeBtn = h('button', {
      type: 'button', class: 'btn ghost sm', onclick: () => cycleTheme(),
    }, icon(theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'sun', 'sm'),
    theme === 'dark' ? 'Dark' : theme === 'light' ? 'Light' : 'Auto theme');

    side.append(
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('funnel')), 'mydns',
        h('small', null, 'v' + (S.boot.version || ''))),
      h('div', { class: 'switcher' }, switcherBtn, menu),
      nav, nav2,
      h('div', { class: 'side-foot' }, h('div', { id: 'status-line' }), h('div', { class: 'inline' }, themeBtn)));
    renderStatusLine();
    const title = $('#topbar-title');
    if (title) title.textContent = S.route.global ? GLOBAL_PAGES[S.route.page].label : `${p.name} · ${PAGES[S.route.page].label}`;
  }

  function cycleTheme() {
    const order = ['', 'dark', 'light'];
    const now = localStorage.getItem('mydns-theme') || '';
    const next = order[(order.indexOf(now) + 1) % order.length];
    if (next) localStorage.setItem('mydns-theme', next);
    else localStorage.removeItem('mydns-theme');
    applyTheme();
    renderSidebar();
    if (S.route.page === 'analytics') rerender();
  }

  function isDarkTheme() {
    const theme = document.documentElement.dataset.theme;
    if (theme) return theme === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function applyTheme() {
    const theme = localStorage.getItem('mydns-theme');
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }

  function renderStatusLine() {
    const box = $('#status-line');
    if (!box || !S.status) return;
    clear(box);
    const st = S.status;
    let dot = 'ok';
    let text = 'Filtering on';
    if (!st.engine.ok) {
      dot = 'bad';
      text = 'Engine not reachable';
    } else if (S.applying || st.applying) {
      dot = 'busy';
      text = serverless() && st.pending_lists ? `Downloading ${st.pending_lists === 1 ? 'a list' : `${st.pending_lists} lists`}…` : 'Applying changes…';
    } else if (st.last_error) {
      dot = 'warn';
      text = 'Last sync had a problem';
    } else if (!st.tailnet.connected && !serverless()) {
      dot = 'warn';
      text = 'Filtering on, Tailscale offline';
    }
    box.append(h('div', { class: 'status-line', title: st.last_error || st.engine.error || '' },
      h('span', { class: 'dot ' + dot }), text));
  }

  function renderPage() {
    const content = clear($('#content'));
    const page = S.route.page;
    content.classList.toggle('wide', page === 'analytics' || page === 'logs' || page === 'devices');
    const p = profile();
    const fn = {
      setup: pageSetup, security: pageSecurity, privacy: pagePrivacy, parental: pageParental,
      denylist: (x) => pageDomains(x, 'denylist'), allowlist: (x) => pageDomains(x, 'allowlist'),
      analytics: pageAnalytics, logs: pageLogs, settings: pageSettings, devices: pageDevices, server: pageServer,
    }[page];
    add(content, [fn(p)]);
  }

  // ------------------------------------------------------------------ profile dialogs

  function newProfileDialog() {
    const name = h('input', { class: 'input', id: 'new-profile-name', placeholder: 'Kids, Work, Guest…', maxlength: 60 });
    const from = selectEl([{ value: '', label: 'Start from the recommended setup' },
      { value: 'blank', label: 'Start empty (nothing blocked)' },
      ...Object.values(S.state.profiles).map((p) => ({ value: p.id, label: `Copy “${p.name}”` }))], '');
    const create = async () => {
      const body = { name: name.value.trim() || 'New profile' };
      if (from.value === 'blank') body.starter = false;
      else if (from.value) body.from = from.value;
      const r = await mutate(() => api('POST', '/profiles', body));
      if (!r) return;
      setProfile(r.profile);
      dlg.close();
      toast(`Created ${r.profile.name}. Assign devices to it on the Setup or Devices page.`);
      go(`#/p/${r.id}/setup`);
    };
    const { dlg } = openDialog({
      title: 'New profile',
      desc: 'A profile is a set of filtering rules. Each device on your tailnet uses one profile.',
      body: h('div', { class: 'stack' }, field('Name', name), field('Start from', from)),
      foot: [btn('Cancel', { kind: 'ghost', onClick: () => dlg.close() }), btn('Create profile', { kind: 'primary', onClick: create })],
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
    name.focus();
  }

  // ------------------------------------------------------------------ Setup

  function runProbe(force) {
    if (!force && S.probe && Date.now() - S.probe.at < 30000) return;
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');
    S.probe = { at: Date.now(), state: 'checking', nonce };
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = `http://${nonce}.${S.boot.server.check_domain}/x.png`;
    let tries = 0;
    const check = async () => {
      tries += 1;
      try {
        const r = await api('GET', `/setup/check?nonce=${nonce}`);
        if (r.seen) {
          S.probe = Object.assign(S.probe, { state: 'seen', result: r });
        } else if (tries < 4) {
          setTimeout(check, 1200);
          return;
        } else {
          S.probe = Object.assign(S.probe, { state: 'unseen', result: r });
        }
      } catch (err) {
        S.probe = Object.assign(S.probe, { state: 'error', error: err.message });
      }
      const box = $('#probe-card');
      if (box && S.route.page === 'setup') box.replaceWith(probeCard());
    };
    setTimeout(check, 1300);
  }

  function probeCard() {
    const pr = S.probe || { state: 'checking' };
    const pid = S.route.profile;
    let cls = '';
    let iconName = 'clock';
    let title = 'Checking this device…';
    let text = 'Looking for a test lookup from this browser in the mydns logs.';
    if (pr.state === 'seen') {
      const r = pr.result;
      cls = 'ok';
      iconName = 'checkcircle';
      const who = r.device_name || r.client;
      title = r.profile === pid ? 'This device is using mydns with this profile'
        : `This device is using mydns with the “${profileName(r.profile)}” profile`;
      text = `Seen as ${who}${r.transport === 'tailnet' ? ', over your tailnet' : r.transport === 'doh' ? ', over DNS-over-HTTPS' : ''}.`;
    } else if (pr.state === 'unseen') {
      cls = 'bad';
      iconName = 'alert';
      title = "This device isn't using mydns yet";
      text = pr.result && pr.result.logging === false
        ? "Logging is off for every profile, so mydns can't see the test lookup. Turn logs on in Settings to use this check."
        : 'Follow the steps below. If you just changed your DNS settings, wait a minute, or turn Tailscale off and on again. '
          + 'A browser with its own "secure DNS" setting turned on also skips mydns.';
    } else if (pr.state === 'error') {
      cls = 'bad';
      iconName = 'alert';
      title = "Couldn't run the check";
      text = pr.error;
    }
    return h('section', { class: 'card', id: 'probe-card' },
      h('div', { class: 'hero-status ' + cls },
        h('div', { class: 'big-icon' }, icon(iconName)),
        h('div', { class: 'row-main' }, h('h2', null, title), h('div', { class: 'desc' }, text)),
        btn('Check again', { kind: 'ghost', small: true, icon: 'refresh', onClick: () => { runProbe(true); rerender(); } })));
  }

  function pageSetup(p) {
    runProbe(false);
    if (serverless()) return pageSetupServerless(p);
    const ts = S.status.tailnet || {};
    const v4 = (ts.ips || []).find((ip) => !ip.includes(':'));
    const isDefault = p.id === defaultId();

    const connect = card({
      title: 'Connect your tailnet',
      desc: 'Do this once. After that every device on your tailnet sends its DNS lookups to mydns.',
      body: h('div', { class: 'stack' },
        ts.connected ? null : note('warn', "mydns isn't on your tailnet yet. ",
          ts.error || 'Check the tailscale container logs and the auth key in your .env file.'),
        h('ol', { class: 'steps' },
          h('li', null, h('div', null,
            h('span', null, 'Open the DNS page of the Tailscale admin console.'),
            h('div', null, linkBtn('Open DNS settings', 'https://login.tailscale.com/admin/dns', { external: true, small: true })))),
          h('li', null, h('div', null,
            h('span', null, 'Under ', h('b', null, 'Nameservers'), ', choose ', h('b', null, 'Add nameserver'), ' → ',
              h('b', null, 'Custom'), ' and enter the address of mydns:'),
            h('div', { class: 'inline' }, v4 ? copyBox(v4) : h('span', { class: 'muted' }, 'waiting for Tailscale…')))),
          h('li', null, h('div', null,
            h('span', null, 'Turn on ', h('b', null, 'Override DNS servers'),
              ' so devices use mydns instead of whatever their local network hands out.'))),
          h('li', null, h('div', null,
            h('span', null, "Remove any other global nameserver. Tailscale asks all of them at once, so a second one would let blocked names through.")))),
        note('', 'Using exit nodes? Open the nameserver\'s menu in the admin console and turn on ',
          h('b', null, 'Use with exit node'), ', or devices on an exit node will skip mydns.'),
        ts.dns_name ? h('p', { class: 'muted' }, 'This dashboard is also at ', h('span', { class: 'mono' }, `http://${ts.dns_name}:8080`),
          ' from any device on your tailnet.') : null),
    });

    const members = S.devices.filter((d) => d.profile === p.id);
    const users = [...new Set(S.devices.map((d) => d.user).filter(Boolean))].sort();
    const who = card({
      title: 'Devices using this profile',
      desc: isDefault ? 'This is the default profile: every device you haven\'t put in another profile uses it.'
        : 'Pick devices by hand on the Devices page, or let tags and owners decide below.',
      actions: [linkBtn('Manage devices', '#/devices', { small: true, icon: 'devices' })],
      flush: true,
      body: h('div', null,
        members.length ? h('div', { class: 'rows' }, members.map((d) => deviceRow(d))) : empty('No devices yet',
          isDefault ? 'Devices show up here once mydns can see your tailnet.' : 'Add a tag or owner rule below, or pick devices on the Devices page.'),
        h('div', { class: 'card-body' }, assignRules(p, users))),
    });

    const up = S.catalog.providers.find((x) => x.id === p.upstream.provider);
    const variant = up ? up.variants.find((v) => v.id === p.upstream.variant) : null;
    const upstream = card({
      title: 'Where answers come from',
      desc: 'mydns filters first, then asks this DNS provider for everything it lets through.',
      actions: [linkBtn('Change', `#/p/${p.id}/settings`, { small: true })],
      body: h('div', { class: 'inline' }, h('span', { class: 'item-icon' }, icon('globe', 'sm')),
        h('div', null, h('div', null, h('b', null, up ? up.name : 'Your own servers'), variant ? ` · ${variant.label}` : ''),
          h('div', { class: 'muted mono' }, upstreamPreview(p.upstream).join(', ') || 'Not set'))),
    });

    return [
      head('Setup', 'Send your tailnet\'s DNS through mydns, then choose which devices use this profile.'),
      probeCard(),
      connect,
      who,
      upstream,
      testCard(p),
    ];
  }

  // ---- Setup, Workers build: the relay for the tailnet, DoH links for single devices

  function dohUrl(p, device) {
    const base = `${S.boot.server.origin}${S.boot.server.doh_path}/${p.endpoint}`;
    const name = (device || '').trim().replace(/[^A-Za-z0-9 ._'-]/g, '').replace(/ /g, '--').slice(0, 40);
    return name ? `${base}/${encodeURIComponent(name)}` : base;
  }

  function appleProfile(p, device) {
    const url = dohUrl(p, device);
    const host = new URL(url).hostname;
    const uuid = () => crypto.randomUUID().toUpperCase();
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const label = esc(`mydns · ${p.name}${device ? ` · ${device}` : ''}`);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>${esc(url)}</string>
      </dict>
      <key>PayloadDisplayName</key><string>${label}</string>
      <key>PayloadIdentifier</key><string>mydns.${esc(host)}.${p.id}.dns</string>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDisplayName</key><string>${label}</string>
  <key>PayloadIdentifier</key><string>mydns.${esc(host)}.${p.id}</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuid()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
    const a = h('a', { href: URL.createObjectURL(new Blob([xml], { type: 'application/x-apple-aspen-config' })), download: `mydns-${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}${device ? '-' + device.toLowerCase().replace(/[^a-z0-9]+/g, '-') : ''}.mobileconfig` });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function relayCard() {
    const relay = S.status.relay || {};
    const v4 = (relay.ips || []).find((ip) => !ip.includes(':'));
    const origin = S.boot.server.origin;
    return card({
      title: 'Your whole tailnet, through the relay',
      desc: 'Tailscale only takes IP addresses as nameservers, and a Worker only speaks HTTPS. A small relay on any always-on machine in your tailnet bridges the two. It keeps no settings; everything still lives here.',
      body: h('div', { class: 'stack' },
        relay.connected
          ? note('ok', 'The relay ', h('b', null, relay.name || 'on your tailnet'), ' checked in ', ago(relay.seen), v4 ? [' from ', h('span', { class: 'mono' }, v4)] : null, '.')
          : note('warn', relay.seen ? `The relay last checked in ${ago(relay.seen)}. ` : 'No relay has checked in yet. ', 'Set one up with the first step.'),
        h('ol', { class: 'steps' },
          h('li', null, h('div', null,
            h('span', null, 'On a machine that stays on and is already on your tailnet (a Pi, a NAS, a small VM), run the relay. With Docker:'),
            h('div', null, copyBox(`MYDNS_URL=${origin} MYDNS_RELAY_KEY=… docker compose -f relay/docker-compose.yml up -d`)),
            h('span', { class: 'faint' }, 'Use the relay key you set with ', h('span', { class: 'mono' }, 'wrangler secret put MYDNS_RELAY_KEY'), '. Without Docker, ', h('span', { class: 'mono' }, 'relay/mydns-relay.py'), ' runs on any Python 3.9+. The serverless README has both.'))),
          h('li', null, h('div', null,
            h('span', null, 'In the Tailscale admin console, under ', h('b', null, 'DNS'), ' → ', h('b', null, 'Nameservers'), ', choose ', h('b', null, 'Add nameserver'), ' → ', h('b', null, 'Custom'), ' and enter the relay\'s address:'),
            h('div', { class: 'inline' }, v4 ? copyBox(v4) : h('span', { class: 'muted' }, 'shown here once the relay checks in'),
              linkBtn('Open DNS settings', 'https://login.tailscale.com/admin/dns', { external: true, small: true })))),
          h('li', null, h('div', null, h('span', null, 'Turn on ', h('b', null, 'Override DNS servers'), ', and remove any other global nameserver. Tailscale asks all of them at once, so a second one would let blocked names through.')))),
        note('', 'Devices are told apart by their tailnet address, so profiles picked by hand, by tag or by owner work exactly like the Docker version. Using exit nodes? Turn on ',
          h('b', null, 'Use with exit node'), ' on the nameserver.')),
    });
  }

  function dohCard(p) {
    const device = h('input', { class: 'input', id: `doh-device-${p.id}`, placeholder: 'Optional: a name for the device, like Maya iPad', maxlength: 40, autocomplete: 'off' });
    const out = h('div', { class: 'inline' });
    const draw = () => clear(out).append(copyBox(dohUrl(p, device.value)));
    device.addEventListener('input', draw);
    draw();
    const rotate = async () => {
      if (!(await confirmBox('Make a new link?', 'Devices set up with the old link stop getting answers until you give them the new one.', 'Make a new link', true))) return;
      const r = await mutate(() => api('POST', `/profiles/${p.id}/endpoint`));
      if (r) { setProfile(r.profile); rerender(); toast('New link ready. Update your devices.'); }
    };
    return card({
      title: 'One device, straight to the Worker',
      desc: 'For a device that isn\'t on Tailscale, or when you don\'t want to run a relay. This link is the profile: anyone with it uses this profile, so treat it like a password.',
      body: h('div', { class: 'stack' },
        field('DNS-over-HTTPS link', h('div', { class: 'stack' }, device, out), 'With a device name, the device gets its own row in logs, analytics and on the Devices page.'),
        h('div', { class: 'inline' }, btn('iPhone, iPad or Mac profile', { icon: 'download', small: true, onClick: () => appleProfile(p, device.value.trim()) }),
          btn('New link', { kind: 'ghost', small: true, onClick: rotate })),
        h('ul', { class: 'plain-list' },
          h('li', null, h('b', null, 'iPhone, iPad, Mac: '), 'open the downloaded profile, then install it under Settings → General → VPN & Device Management (on a Mac, System Settings → Privacy & Security → Profiles).'),
          h('li', null, h('b', null, 'Chrome, Edge, Brave: '), 'Settings → Privacy and security → Use secure DNS → Custom, and paste the link. Firefox: Settings → Privacy & Security → DNS over HTTPS → Max Protection → Custom.'),
          h('li', null, h('b', null, 'Android: '), 'its Private DNS setting needs DNS-over-TLS, which a Worker can\'t offer. Use the relay over Tailscale, or the secure DNS setting in Chrome for the browser only.'),
          h('li', null, h('b', null, 'Windows and Linux: '), 'the relay is the simple way. Browsers can use the link on their own.')),
        note('', 'A device that runs Tailscale with ', h('b', null, 'Override DNS servers'), ' on sends its lookups wherever Tailscale says, so pick one path per device: the relay, or this link.')),
    });
  }

  function pageSetupServerless(p) {
    const isDefault = p.id === defaultId();
    const members = S.devices.filter((d) => d.profile === p.id);
    const users = [...new Set(S.devices.map((d) => d.user).filter(Boolean))].sort();
    const who = card({
      title: 'Devices using this profile',
      desc: isDefault ? 'This is the default profile: every tailnet device you haven\'t put in another profile uses it.'
        : 'Pick devices by hand on the Devices page, let tags and owners decide below, or give a device this profile\'s link.',
      actions: [linkBtn('Manage devices', '#/devices', { small: true, icon: 'devices' })],
      flush: true,
      body: h('div', null,
        members.length ? h('div', { class: 'rows' }, members.map((d) => deviceRow(d))) : empty('No devices yet',
          'Devices show up here after their first lookup through the relay, or through a link with a device name.'),
        h('div', { class: 'card-body' }, assignRules(p, users))),
    });
    return [
      head('Setup', 'Send DNS through mydns on Cloudflare, then choose which devices use this profile.'),
      probeCard(),
      relayCard(),
      dohCard(p),
      who,
      testCard(p),
    ];
  }

  function upstreamPreview(up) {
    if (up.provider === 'custom') return up.custom || [];
    const prov = S.catalog.providers.find((x) => x.id === up.provider);
    if (!prov) return [];
    const variant = prov.variants.find((v) => v.id === up.variant) || prov.variants[0];
    return variant.upstreams.map((u) => u.replace(/\{(\w+)\}/g, (_, k) => (up.params && up.params[k]) || `{${k}}`));
  }

  function assignedLabel(d) {
    if (d.assigned_by === 'device') return badge('picked by hand', 'accent');
    if (d.assigned_by === 'tag') return badge('by tag');
    if (d.assigned_by === 'user') return badge('by owner');
    if (d.assigned_by === 'link') return badge('by link');
    return badge('default');
  }

  function deviceRow(d) {
    return h('div', { class: 'row' },
      h('span', { class: 'item-icon' }, icon(d.source === 'manual' ? 'globe' : 'devices', 'sm')),
      h('div', { class: 'row-main' },
        h('div', { class: 'title' }, d.label, d.self ? badge(serverless() ? 'the relay' : 'this server') : null, assignedLabel(d)),
        h('div', { class: 'meta' }, [d.os, d.user, (d.tags || []).join(' '), (d.ips || [])[0]].filter(Boolean).map((x) => h('span', null, x)))),
      h('span', { class: 'status-line' }, h('span', { class: 'dot ' + (d.online ? 'ok' : '') }), d.online ? 'online' : ago(Date.parse(d.last_seen) / 1000)));
  }

  function assignRules(p, users) {
    const tagInput = h('input', { class: 'input', id: `tag-in-${p.id}`, placeholder: 'tag:kids', 'aria-label': 'Tailscale tag' });
    const knownTags = [...new Set(S.devices.flatMap((d) => d.tags || []))].filter((t) => !p.assign.tags.includes(t));
    const addTag = async (value) => {
      let tag = (value || tagInput.value).trim();
      if (!tag) return;
      if (!tag.startsWith('tag:')) tag = 'tag:' + tag;
      if (!/^tag:[A-Za-z0-9_-]{1,60}$/.test(tag)) {
        toast('Tags look like tag:kids (letters, numbers, - and _).', 'bad');
        return;
      }
      const r = await patchProfile(p.id, { assign: { tags: [...p.assign.tags, tag] } });
      if (r) rerender();
    };
    tagInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTag(); });
    const userSelect = selectEl([{ value: '', label: 'Add an owner…' },
      ...users.filter((u) => !p.assign.users.includes(u)).map((u) => ({ value: u, label: u }))], '', async (u) => {
      if (!u) return;
      const r = await patchProfile(p.id, { assign: { users: [...p.assign.users, u] } });
      if (r) rerender();
    }, { 'aria-label': 'Device owner', id: `user-in-${p.id}` });
    const removeFrom = (key, value) => async () => {
      const r = await patchProfile(p.id, { assign: { [key]: p.assign[key].filter((x) => x !== value) } });
      if (r) rerender();
    };
    return h('div', { class: 'stack' },
      h('h3', null, 'Rules'),
      h('div', { class: 'muted' }, 'Devices with one of these Tailscale tags, or owned by one of these people, use this profile. '
        + 'A device picked by hand on the Devices page always wins.'),
      h('div', { class: 'chips' },
        p.assign.tags.map((t) => h('span', { class: 'chip' }, icon('tag', 'sm'), t, h('button', { type: 'button', 'aria-label': `Remove ${t}`, onclick: removeFrom('tags', t) }, icon('x', 'sm')))),
        p.assign.users.map((u) => h('span', { class: 'chip' }, icon('user', 'sm'), u, h('button', { type: 'button', 'aria-label': `Remove ${u}`, onclick: removeFrom('users', u) }, icon('x', 'sm')))),
        !p.assign.tags.length && !p.assign.users.length ? h('span', { class: 'faint' }, 'No rules yet.') : null),
      h('div', { class: 'form-row' }, tagInput, btn('Add tag', { onClick: () => addTag() }), userSelect),
      knownTags.length ? h('div', { class: 'chips' }, h('span', { class: 'faint' }, 'Tags on your tailnet:'),
        knownTags.map((t) => h('button', { type: 'button', class: 'chip suggest', onclick: () => addTag(t) }, t))) : null);
  }

  function testCard(p) {
    const input = h('input', { class: 'input grow', id: 'test-domain', placeholder: 'example.com', 'aria-label': 'Domain to test', autocomplete: 'off' });
    const out = h('div');
    const run = async () => {
      const domain = input.value.trim();
      if (!domain) return;
      clear(out).append(h('p', { class: 'muted' }, 'Checking…'));
      try {
        const r = await api('GET', `/check?profile=${p.id}&domain=${encodeURIComponent(domain)}`);
        clear(out);
        if (!r.known) out.append(note('warn', r.message));
        else if (r.status === 'blocked') out.append(note('bad', h('b', null, r.domain), ' is blocked for this profile', r.reason ? ` by ${r.reason}.` : '.'));
        else if (r.status === 'allowed') out.append(note('ok', h('b', null, r.domain), ' is explicitly allowed', r.reason ? ` by ${r.reason}.` : '.'));
        else out.append(note('ok', h('b', null, r.domain), r.reason ? ` is answered by a ${r.reason.toLowerCase()} rule.` : ' resolves normally for this profile.'));
      } catch (err) {
        clear(out).append(note('bad', err.message));
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
    return card({
      title: 'Test a domain',
      desc: 'See what this profile does with a name, without touching any device.',
      body: h('div', { class: 'stack' }, h('div', { class: 'form-row' }, input, btn('Test', { kind: 'primary', icon: 'search', onClick: run })), out),
    });
  }

  // ------------------------------------------------------------------ Security

  function listMeta(lid) {
    const info = S.lists[lid] || {};
    const st = (S.status.lists || {})[lid] || {};
    const item = S.listById[lid] || {};
    const bits = [];
    if (item.source) bits.push(h('span', null, item.source));
    const rules = st.rules || info.rules;
    if (rules) bits.push(h('span', null, plural(rules, 'rule')));
    const updated = st.updated || info.updated;
    if (updated) bits.push(h('span', null, 'updated ' + ago(updated)));
    else if (!st.error && !info.error) bits.push(h('span', null, 'downloading soon'));
    const error = st.error || info.error;
    if (error) bits.push(h('span', { class: 'list-problem', title: error }, icon('alert', 'sm'), error.length > 180 ? error.slice(0, 177) + '…' : error));
    return bits;
  }

  function pageSecurity(p) {
    const features = S.catalog.security.map((f) => toggleRow({
      id: `sw-sec-${f.id}`,
      title: f.name,
      desc: f.description,
      meta: f.lists ? f.lists.map((lid) => h('span', null, (S.listById[lid] || {}).name || lid)) : null,
      on: !!p.security[f.id],
      onChange: async (on) => {
        const r = await patchProfile(p.id, { security: { [f.id]: on } });
        return r ? true : null;
      },
    }));

    const tldInput = h('input', { class: 'input', id: 'tld-input', placeholder: 'zip', 'aria-label': 'Top-level domain' });
    const addTld = async (value) => {
      const tld = (value || tldInput.value).trim().replace(/^\.+/, '');
      if (!tld) return;
      const r = await addItems(p.id, 'security.tlds', { id: tld });
      if (r) rerender();
    };
    tldInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTld(); });
    const tlds = p.security.tlds || [];
    const tldCard = card({
      title: 'Block top-level domains',
      desc: 'Block every site under an ending like .zip or .xyz. Handy for endings that are mostly used for scams.',
      body: h('div', { class: 'stack' },
        h('div', { class: 'chips' }, tlds.length ? tlds.map((t) => h('span', { class: 'chip mono' }, '.' + t,
          h('button', { type: 'button', 'aria-label': `Unblock .${t}`, onclick: async () => { if (await removeItem(p.id, 'security.tlds', t)) rerender(); } }, icon('x', 'sm'))))
          : h('span', { class: 'faint' }, 'No endings blocked.')),
        h('div', { class: 'form-row' }, tldInput, btn('Block', { onClick: () => addTld() })),
        h('div', { class: 'chips' }, h('span', { class: 'faint' }, 'Often abused:'),
          TLD_SUGGESTIONS.filter((t) => !tlds.includes(t)).slice(0, 14)
            .map((t) => h('button', { type: 'button', class: 'chip suggest mono', onclick: () => addTld(t) }, '.' + t)))),
    });

    const extra = p.security.lists || [];
    const extraCard = card({
      title: 'More threat lists',
      desc: 'Add any other security list from the catalog on top of the switches above.',
      actions: [btn('Add list', { small: true, icon: 'plus', onClick: () => listPicker(p, 'security.lists', ['security']) })],
      flush: true,
      body: extra.length ? h('div', { class: 'rows' }, extra.map((lid) => listRow(p, 'security.lists', lid)))
        : empty('No extra lists', 'The switches above already cover the main threat feeds.'),
    });

    return [
      head('Security', 'Stop malware, phishing and other nasty stuff before a device even connects.'),
      card({ title: 'Threat protection', flush: true, body: h('div', { class: 'rows' }, features) }),
      tldCard,
      extraCard,
    ];
  }

  function listRow(p, section, lid) {
    const item = S.listById[lid] || { name: lid, description: 'This list is no longer in the catalog.' };
    return h('div', { class: 'row' },
      h('span', { class: 'item-icon' }, icon(item.kind === 'allow' ? 'checkcircle' : 'layers', 'sm')),
      h('div', { class: 'row-main' },
        h('div', { class: 'title' }, item.name, item.kind === 'allow' ? badge('allowlist', 'ok') : null,
          item.format === 'browser' ? badge('browser list') : null),
        item.description ? h('div', { class: 'desc' }, item.description) : null,
        h('div', { class: 'meta' }, listMeta(lid))),
      item.homepage ? h('a', { class: 'icon-btn', href: item.homepage, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${item.name} homepage`, title: 'Homepage' }, icon('external', 'sm')) : null,
      iconBtn('trash', `Remove ${item.name}`, async () => { if (await removeItem(p.id, section, lid)) rerender(); }, 'danger'));
  }

  function listPicker(p, section, onlyGroups) {
    const top = section.split('.')[0];
    const key = section.split('.')[1];
    const current = () => S.state.profiles[p.id][top][key] || [];
    const items = S.catalog.lists
      .filter((l) => (onlyGroups ? onlyGroups.includes(l.group) : l.group !== 'native'))
      .map((l) => ({ ...l, desc: l.description }))
      .sort((a, b) => (b.id in S.lists) - (a.id in S.lists) || a.name.localeCompare(b.name));
    const groups = [...new Set(items.map((l) => l.group))].map((g) => ({ id: g, label: LIST_GROUPS[g] || g }));
    picker({
      title: onlyGroups ? 'Add a threat list' : 'Add a blocklist',
      desc: 'Lists are downloaded by mydns and refreshed automatically. Browser lists like uBlock Origin and EasyList only keep the rules that work for DNS.',
      items, groups,
      placeholder: 'Search lists',
      isOn: (it) => current().includes(it.id),
      onAdd: (it) => addItems(p.id, section, { id: it.id }),
      onRemove: (it) => removeItem(p.id, section, it.id),
      describe: (it) => ({
        title: it.name,
        badge: it.kind === 'allow' ? badge('allowlist', 'ok') : it.format === 'browser' ? badge('browser list') : null,
        desc: it.description,
        meta: listMeta(it.id),
      }),
    });
  }

  // ------------------------------------------------------------------ Privacy

  function pagePrivacy(p) {
    const lists = p.privacy.blocklists;
    const listsCard = card({
      title: 'Blocklists',
      desc: 'Ads and trackers, blocked by name. Mix and match lists from uBlock Origin, AdGuard, EasyList, HaGeZi, OISD and more.',
      actions: [btn('Add by URL', { small: true, kind: 'ghost', icon: 'globe', onClick: () => customListDialog(p) }),
        btn('Add a list', { small: true, kind: 'primary', icon: 'plus', onClick: () => listPicker(p, 'privacy.blocklists') })],
      flush: true,
      body: lists.length ? h('div', { class: 'rows' }, lists.map((lid) => listRow(p, 'privacy.blocklists', lid)))
        : empty('No blocklists', 'Add one to start blocking ads and trackers.'),
    });

    const natives = p.privacy.natives;
    const nativeCard = card({
      title: 'Native tracking protection',
      desc: 'Block the tracking that devices and operating systems do on their own, below any app.',
      actions: [btn('Add', { small: true, icon: 'plus', onClick: () => nativePicker(p) })],
      flush: true,
      body: natives.length ? h('div', { class: 'rows' }, natives.map((nid) => {
        const n = S.catalog.natives.find((x) => x.id === nid) || { name: nid, devices: '' };
        return h('div', { class: 'row' },
          h('span', { class: 'item-icon' }, icon('devices', 'sm')),
          h('div', { class: 'row-main' }, h('div', { class: 'title' }, n.name), h('div', { class: 'desc' }, n.devices),
            h('div', { class: 'meta' }, listMeta(n.list))),
          iconBtn('trash', `Remove ${n.name}`, async () => { if (await removeItem(p.id, 'privacy.natives', nid)) rerender(); }, 'danger'));
      })) : empty('Nothing added', 'Pick the brands of the devices you own.'),
    });

    const toggles = card({
      flush: true,
      body: h('div', { class: 'rows' },
        toggleRow({
          id: 'sw-disguised', title: 'Block disguised third-party trackers', on: p.privacy.disguisedTrackers,
          desc: 'Catches trackers that hide behind a site\'s own subdomain using CNAME records.',
          onChange: async (on) => ((await patchProfile(p.id, { privacy: { disguisedTrackers: on } })) ? true : null),
        }),
        toggleRow({
          id: 'sw-affiliate', title: 'Allow affiliate and tracking links', on: p.privacy.allowAffiliate,
          desc: 'Keeps links from deal sites, newsletters and search ads working, even though they pass through trackers.',
          onChange: async (on) => ((await patchProfile(p.id, { privacy: { allowAffiliate: on } })) ? true : null),
        })),
    });

    return [head('Privacy', 'Block ads and the trackers that follow you from site to site.'), listsCard, nativeCard, toggles];
  }

  function nativePicker(p) {
    picker({
      title: 'Native tracking protection',
      desc: 'Each one blocks the tracking domains a brand\'s own devices and software use.',
      items: S.catalog.natives.map((n) => ({ ...n, desc: n.devices })),
      isOn: (it) => S.state.profiles[p.id].privacy.natives.includes(it.id),
      onAdd: (it) => addItems(p.id, 'privacy.natives', { id: it.id }),
      onRemove: (it) => removeItem(p.id, 'privacy.natives', it.id),
      describe: (it) => ({ title: it.name, desc: it.devices, icon: h('span', { class: 'item-icon' }, icon('devices', 'sm')) }),
    });
  }

  function customListDialog(p) {
    const url = h('input', { class: 'input', type: 'url', placeholder: 'https://example.com/list.txt', id: 'custom-url' });
    const name = h('input', { class: 'input', placeholder: 'My list', maxlength: 80 });
    const format = selectEl([{ value: 'dns', label: 'DNS list (hosts file, domains, or adblock DNS rules)' },
      { value: 'browser', label: 'Browser list (uBlock Origin / AdBlock style)' }], 'dns');
    const kind = selectEl([{ value: 'block', label: 'Blocks what it lists' }, { value: 'allow', label: 'Allows what it lists' }], 'block');
    const save = async () => {
      const r = await mutate(() => api('POST', '/lists', { url: url.value.trim(), name: name.value.trim(), format: format.value, kind: kind.value, profile: p.id }));
      if (!r) return;
      S.state = r.state;
      S.catalog.lists.push(r.list);
      indexCatalog();
      dlg.close();
      toast(`Added ${r.list.name}. mydns is downloading it now.`);
      rerender();
    };
    const { dlg } = openDialog({
      title: 'Add a list by URL',
      desc: 'Any public list works: hosts files, plain domain lists, AdGuard DNS lists or uBlock Origin lists.',
      body: h('div', { class: 'stack' }, field('Address', url), field('Name', name), field('Format', format), field('What it does', kind)),
      foot: [btn('Cancel', { kind: 'ghost', onClick: () => dlg.close() }), btn('Add list', { kind: 'primary', onClick: save })],
    });
    url.focus();
  }

  // ------------------------------------------------------------------ Parental control

  function recreationSummary(rec) {
    const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    const on = days.filter((d) => rec.times[d]);
    if (!on.length) return 'Not set up';
    return on.map((d) => `${d.slice(0, 3)[0].toUpperCase()}${d.slice(1, 3)} ${hhmmLabel(rec.times[d].start)}–${hhmmLabel(rec.times[d].end)}`).join(' · ');
  }

  function pageParental(p) {
    const pc = p.parentalControl;
    const hasRec = Object.keys(pc.recreation.times).length > 0;
    const recBox = (section, entry, allowed = true) => (allowed ? h('label', { class: 'check-label', title: hasRec ? '' : 'Set up recreation time first' },
      h('input', {
        type: 'checkbox', checked: entry.recreation, disabled: !hasRec,
        onchange: async (e) => {
          const r = await patchItem(p.id, section, entry.id, { recreation: e.target.checked });
          if (!r) e.target.checked = !e.target.checked;
        },
      }), 'Recreation time') : null);

    const services = pc.services.map((entry) => {
      const svc = S.svc[entry.id] || { name: entry.id, group: '' };
      return h('div', { class: 'row' + (entry.active ? '' : ' off') },
        h('span', { class: 'item-icon' }, svcIcon(entry.id)),
        h('div', { class: 'row-main' }, h('div', { class: 'title' }, svc.name),
          h('div', { class: 'meta' }, SERVICE_GROUPS[svc.group] || svc.group || '')),
        recBox('parentalControl.services', entry),
        switchEl({
          id: `sw-svc-${entry.id}`, on: entry.active, label: `Block ${svc.name}`,
          onChange: async (on) => ((await patchItem(p.id, 'parentalControl.services', entry.id, { active: on })) ? true : null),
        }),
        iconBtn('trash', `Remove ${svc.name}`, async () => { if (await removeItem(p.id, 'parentalControl.services', entry.id)) rerender(); }, 'danger'));
    });

    const categories = pc.categories.map((entry) => {
      const cat = S.catalog.categories.find((c) => c.id === entry.id) || { name: entry.id, description: '' };
      return h('div', { class: 'row' + (entry.active ? '' : ' off') },
        h('div', { class: 'row-main' }, h('div', { class: 'title' }, cat.name), h('div', { class: 'desc' }, cat.description)),
        recBox('parentalControl.categories', entry, cat.recreation),
        switchEl({
          id: `sw-cat-${entry.id}`, on: entry.active, label: `Block ${cat.name}`,
          onChange: async (on) => ((await patchItem(p.id, 'parentalControl.categories', entry.id, { active: on })) ? true : null),
        }),
        iconBtn('trash', `Remove ${cat.name}`, async () => { if (await removeItem(p.id, 'parentalControl.categories', entry.id)) rerender(); }, 'danger'));
    });

    return [
      head('Parental control', 'Block apps, sites and whole categories, and let some of them back in at set times.'),
      card({
        title: 'Websites, apps and games',
        desc: 'Blocks everything a service needs to work, including its apps.',
        actions: [btn('Add', { small: true, kind: 'primary', icon: 'plus', onClick: () => servicePicker(p) })],
        flush: true,
        body: services.length ? h('div', { class: 'rows' }, services) : empty('Nothing blocked', 'Add TikTok, Fortnite, YouTube or any of the other services.'),
      }),
      card({
        title: 'Categories',
        desc: 'Block whole kinds of content at once.',
        actions: [btn('Add', { small: true, kind: 'primary', icon: 'plus', onClick: () => categoryPicker(p) })],
        flush: true,
        body: categories.length ? h('div', { class: 'rows' }, categories) : empty('No categories', 'Porn, gambling, social media and more.'),
      }),
      card({
        title: 'Recreation time',
        desc: 'Times when the services and categories marked "Recreation time" are let through.',
        actions: [btn(hasRec ? 'Edit' : 'Set up', { small: true, icon: 'clock', onClick: () => recreationDialog(p) })],
        body: h('div', { class: 'stack' }, h('div', null, recreationSummary(pc.recreation)),
          hasRec ? h('div', { class: 'faint' }, `Time zone: ${pc.recreation.timezone}`) : null),
      }),
      card({
        flush: true,
        body: h('div', { class: 'rows' },
          toggleRow({
            id: 'sw-safesearch', title: 'SafeSearch', on: pc.safeSearch,
            desc: 'Filters explicit results on Google, Bing, DuckDuckGo, Ecosia, Yandex and Pixabay.',
            onChange: async (on) => ((await patchProfile(p.id, { parentalControl: { safeSearch: on } })) ? true : null),
          }),
          toggleRow({
            id: 'sw-youtube', title: 'YouTube Restricted Mode', on: pc.youtubeRestrictedMode,
            desc: 'Hides mature videos and comments on YouTube. It can\'t be turned off from the app while this is on.',
            onChange: async (on) => ((await patchProfile(p.id, { parentalControl: { youtubeRestrictedMode: on } })) ? true : null),
          }),
          toggleRow({
            id: 'sw-bypass', title: 'Block bypass methods', on: pc.blockBypass,
            desc: 'Blocks VPNs, proxies, other DNS-over-HTTPS resolvers and iCloud Private Relay, which could be used to get around these rules.',
            onChange: async (on) => ((await patchProfile(p.id, { parentalControl: { blockBypass: on } })) ? true : null),
          })),
      }),
    ];
  }

  function servicePicker(p) {
    const groups = Object.entries(SERVICE_GROUPS).map(([id, label]) => ({ id, label }))
      .filter((g) => S.services.some((x) => x.group === g.id));
    picker({
      title: 'Websites, apps and games',
      items: S.services.map((x) => ({ ...x, desc: SERVICE_GROUPS[x.group] || '' })),
      groups,
      placeholder: 'Search 140+ services',
      isOn: (it) => S.state.profiles[p.id].parentalControl.services.some((e) => e.id === it.id),
      onAdd: (it) => addItems(p.id, 'parentalControl.services', { id: it.id }),
      onRemove: (it) => removeItem(p.id, 'parentalControl.services', it.id),
      describe: (it) => ({ title: it.name, meta: SERVICE_GROUPS[it.group] || '', icon: h('span', { class: 'item-icon' }, svcIcon(it.id)) }),
    });
  }

  function categoryPicker(p) {
    picker({
      title: 'Categories',
      items: S.catalog.categories.map((c) => ({ ...c, desc: c.description })),
      isOn: (it) => S.state.profiles[p.id].parentalControl.categories.some((e) => e.id === it.id),
      onAdd: (it) => addItems(p.id, 'parentalControl.categories', { id: it.id }),
      onRemove: (it) => removeItem(p.id, 'parentalControl.categories', it.id),
      describe: (it) => ({ title: it.name, desc: it.description, badge: it.recreation ? null : badge('no recreation time') }),
    });
  }

  function recreationDialog(p) {
    const days = [['monday', 'Monday'], ['tuesday', 'Tuesday'], ['wednesday', 'Wednesday'], ['thursday', 'Thursday'],
      ['friday', 'Friday'], ['saturday', 'Saturday'], ['sunday', 'Sunday']];
    const rec = p.parentalControl.recreation;
    const slots = [];
    for (let m = 0; m < 24 * 60; m += 30) slots.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    const startOpts = slots.map((t) => ({ value: t, label: hhmmLabel(t) }));
    const endOpts = [...slots.slice(1), '00:00'].map((t) => ({ value: t, label: hhmmLabel(t) }));
    const rows = days.map(([key, label]) => {
      const cur = rec.times[key];
      const weekend = key === 'saturday' || key === 'sunday';
      const start = selectEl(startOpts, cur ? cur.start : weekend ? '09:00' : '18:00', null, { 'aria-label': `${label} start` });
      const end = selectEl(endOpts, cur ? cur.end : weekend ? '21:00' : '20:30', null, { 'aria-label': `${label} end` });
      const on = h('input', { type: 'checkbox', checked: !!cur });
      const sync = () => { start.disabled = !on.checked; end.disabled = !on.checked; };
      on.addEventListener('change', sync);
      sync();
      return { key, on, start, end, el: h('div', { class: 'day' }, h('label', { class: 'check-label' }, on, label), start, h('span', { class: 'faint' }, 'to'), end) };
    });
    let zones = [];
    try {
      zones = Intl.supportedValuesOf('timeZone');
    } catch (err) {
      zones = [];
    }
    const tz = zones.length
      ? selectEl(zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') })), rec.timezone, null)
      : h('input', { class: 'input', value: rec.timezone });
    const save = async () => {
      const times = {};
      for (const r of rows) {
        if (!r.on.checked) continue;
        if (r.end.value !== '00:00' && r.end.value <= r.start.value) {
          toast(`On ${r.key}, the end time has to be after the start time.`, 'bad');
          return;
        }
        times[r.key] = { start: r.start.value, end: r.end.value };
      }
      const res = await patchProfile(p.id, { parentalControl: { recreation: { timezone: tz.value, times } } });
      if (res) {
        dlg.close();
        rerender();
      }
    };
    const { dlg } = openDialog({
      title: 'Recreation time',
      desc: 'During these hours, anything marked "Recreation time" is let through.',
      body: h('div', { class: 'stack' }, h('div', { class: 'days' }, rows.map((r) => r.el)), field('Time zone', tz)),
      foot: [btn('Cancel', { kind: 'ghost', onClick: () => dlg.close() }), btn('Save', { kind: 'primary', onClick: save })],
    });
  }

  // ------------------------------------------------------------------ Denylist / Allowlist

  const domainFilters = {};

  function pageDomains(p, which) {
    const deny = which === 'denylist';
    const entries = p[which];
    const input = h('input', {
      class: 'input grow', id: `${which}-input`, autocomplete: 'off', spellcheck: 'false',
      placeholder: 'Add a domain… (paste several at once if you like)', 'aria-label': 'Domain',
    });
    const addNow = async () => {
      const ids = input.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!ids.length) return;
      const r = await addItems(p.id, which, { ids });
      if (r) {
        input.value = '';
        toast(r.added.length === 1 ? `${deny ? 'Blocked' : 'Allowed'} ${r.added[0]}` : `${deny ? 'Blocked' : 'Allowed'} ${r.added.length} domains`);
        rerender();
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') addNow(); });

    const filterVal = domainFilters[which] || '';
    const listBox = h('div', { class: 'rows' });
    const drawList = (q) => {
      clear(listBox);
      const shown = entries.filter((e) => !q || e.id.includes(q.toLowerCase()));
      if (!entries.length) {
        listBox.append(empty(deny ? 'Nothing blocked yet' : 'Nothing allowed yet',
          deny ? 'Blocking a domain also blocks its subdomains.' : 'Allowing a domain also allows its subdomains, and beats every list and rule.'));
        return;
      }
      for (const e of shown.slice(0, 500)) {
        listBox.append(h('div', { class: 'row' + (e.active ? '' : ' off') },
          h('span', { class: 'item-icon' }, icon(deny ? 'ban' : 'checkcircle', 'sm')),
          h('div', { class: 'row-main' }, h('div', { class: 'title mono' }, e.id),
            h('div', { class: 'meta' }, `and everything under ${e.id}`)),
          switchEl({
            id: `sw-${which}-${e.id}`, on: e.active, label: `${deny ? 'Block' : 'Allow'} ${e.id}`,
            onChange: async (on) => ((await patchItem(p.id, which, e.id, { active: on })) ? true : null),
          }),
          iconBtn('trash', `Remove ${e.id}`, async () => { if (await removeItem(p.id, which, e.id)) rerender(); }, 'danger')));
      }
      if (shown.length > 500) listBox.append(empty(`${shown.length - 500} more`, 'Use the filter to find the rest.'));
    };
    drawList(filterVal);
    const filter = entries.length > 12 ? h('div', { class: 'search' }, icon('search', 'sm'),
      h('input', {
        class: 'input', type: 'search', placeholder: 'Filter', value: filterVal, 'aria-label': 'Filter domains',
        oninput: (e) => { domainFilters[which] = e.target.value; drawList(e.target.value); },
      })) : null;

    return [
      head(deny ? 'Denylist' : 'Allowlist',
        deny ? 'Block any domain you like. This always wins over blocklists, but loses to the allowlist.'
          : 'Let a domain through no matter what any list, category or rule says.'),
      card({
        body: h('div', { class: 'form-row' }, input, btn(deny ? 'Block' : 'Allow', { kind: 'primary', icon: 'plus', onClick: addNow })),
      }),
      card({
        title: `${numberFmt.format(entries.length)} of 5,000`,
        actions: filter ? [filter] : null,
        flush: true,
        body: listBox,
      }),
    ];
  }

  // ------------------------------------------------------------------ Analytics

  const AN = { range: '24h', device: '', view: 'chart', data: null, more: {} };
  const RANGE_LABELS = { '30m': '30 min', '6h': '6 hours', '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '3 months' };

  function pageAnalytics(p) {
    const body = h('div', { class: 'stack', id: 'an-body' }, AN.data && AN.data.profile === p.id ? analyticsBody(p, AN.data) : h('p', { class: 'muted' }, 'Loading…'));
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' },
      Object.entries(RANGE_LABELS).map(([key, label]) => h('button', {
        type: 'button', 'aria-pressed': String(AN.range === key),
        onclick: () => { AN.range = key; rerender(); },
      }, label)));
    const devs = S.devices.filter((d) => d.profile === p.id);
    const devSel = selectEl([{ value: '', label: 'All devices' }, ...devs.map((d) => ({ value: d.key, label: d.label }))],
      AN.device, (v) => { AN.device = v; rerender(); }, { 'aria-label': 'Device', id: 'an-device' });
    const load = async () => {
      const box = $('#an-body');
      if (box) box.classList.add('dim');
      try {
        const data = await api('GET', `/analytics?profile=${p.id}&range=${AN.range}&device=${encodeURIComponent(AN.device)}`);
        data.profile = p.id;
        data.key = `${p.id}|${AN.range}|${AN.device}`;
        AN.data = data;
        const target = $('#an-body');
        if (target && S.route.page === 'analytics' && S.route.profile === p.id) {
          add(clear(target), [analyticsBody(p, data)]);
          target.classList.remove('dim');
        }
      } catch (err) {
        const target = $('#an-body');
        if (target) clear(target).append(note('bad', err.message));
      }
    };
    setTimeout(load, 0);
    return [
      head('Analytics', 'What your devices looked up, and what mydns stopped.'),
      h('div', { class: 'toolbar' }, seg, devSel, h('span', { class: 'spacer' }),
        btn('Refresh', { kind: 'ghost', small: true, icon: 'refresh', onClick: load })),
      body,
    ];
  }

  function analyticsBody(p, d) {
    const out = [];
    if (d.logging === false) out.push(note('warn', 'Logs are off for this profile, so mydns isn\'t counting anything. Turn them on in ',
      h('a', { href: `#/p/${p.id}/settings` }, 'Settings'), '.'));
    const t = d.totals;
    const activeDevices = d.devices.filter((x) => x.count > 0).length;
    out.push(h('div', { class: 'kpis' },
      kpi('Queries', num(t.queries), RANGE_LABELS[d.range] ? `last ${RANGE_LABELS[d.range]}` : ''),
      kpi('Blocked', num(t.blocked), 'queries stopped'),
      kpi('Blocked share', pct(t.blocked, t.queries), 'of all queries'),
      kpi('Devices', numberFmt.format(activeDevices), activeDevices === 1 ? 'sent queries' : 'sent queries')));
    out.push(chartCard(d));
    const goLogs = (search, status) => () => {
      LG.search = search;
      LG.status = status || '';
      go(`#/p/${p.id}/logs`);
    };
    out.push(h('div', { class: 'grid-2' },
      barPanel('Resolved domains', 'Looked up and answered.', d.resolved, 'var(--series-1)', (r) => goLogs(r.name, ''), 'resolved'),
      barPanel('Blocked domains', 'Stopped before they could load.', d.blocked, 'var(--series-2)', (r) => goLogs(r.name, 'blocked'), 'blocked',
        (r) => r.reason),
      barPanel('Blocked by', 'Which list or rule stopped them.', d.reasons, 'var(--series-2)', null, 'reasons'),
      barPanel('Devices', 'Who sent the most queries.', d.devices.map((x) => ({ ...x })), 'var(--series-1)',
        (r) => () => { AN.device = r.key; rerender(); }, 'devices', (r) => (r.blocked ? `${num(r.blocked)} blocked` : '')),
      barPanel('Root domains', 'Subdomains folded into their site.', d.roots, 'var(--series-1)', (r) => goLogs(r.name, ''), 'roots'),
      bigTechPanel(d),
      encryptionPanel(d),
      dnssecPanel(d),
      barPanel('Answered by', 'Where answers came from. The cache answers instantly.', d.upstreams, 'var(--series-1)', null, 'upstreams'),
      barPanel('Query types', 'A is IPv4, AAAA is IPv6, HTTPS carries connection hints.', d.types, 'var(--series-1)', null, 'types'),
      barPanel('Client addresses', 'The tailnet address each query came from.', d.ips, 'var(--series-1)', null, 'ips', (r) => r.device || ''),
      d.allowed.length ? barPanel('Let through by an allowlist', 'Names an allowlist rescued from a blocklist.', d.allowed, 'var(--series-3)', null, 'allowed', (r) => r.reason) : null));
    return out;
  }

  function kpi(label, value, sub) {
    return h('div', { class: 'card kpi' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value),
      sub ? h('div', { class: 'sub' }, sub) : null);
  }

  function barPanel(title, desc, rows, color, onClick, key, extra) {
    rows = rows || [];
    const limit = AN.more[key] ? 50 : 8;
    const max = Math.max(1, ...rows.map((r) => r.count));
    const list = h('div', { class: 'bars' });
    for (const r of rows.slice(0, limit)) {
      const fill = h('div', { class: 'fill' });
      fill.style.width = `${Math.max(1, (100 * r.count) / max)}%`;
      fill.style.background = color;
      const sub = extra ? extra(r) : '';
      const label = key === 'upstreams' && r.name === 'cache' ? 'Cache' : key === 'upstreams' && r.name === 'local' ? 'mydns itself (rewrites)' : r.name;
      const row = h('div', { class: 'bar-row' + (onClick ? ' clickable' : ''), title: label, tabindex: onClick ? 0 : null, role: onClick ? 'link' : null },
        h('div', { class: 'name' }, label, sub ? h('small', null, sub) : null),
        h('div', { class: 'val' }, numberFmt.format(r.count)),
        h('div', { class: 'track' }, fill));
      if (onClick) {
        const fn = onClick(r);
        row.addEventListener('click', fn);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') fn(); });
      }
      list.append(row);
    }
    const moreBtn = rows.length > 8 ? btn(AN.more[key] ? 'Show less' : `Show all ${Math.min(rows.length, 50)}`, {
      kind: 'ghost', small: true, onClick: () => { AN.more[key] = !AN.more[key]; rerender(); },
    }) : null;
    return card({
      title, desc, flush: true,
      body: rows.length ? list : empty('Nothing yet', 'Nothing to show for this range.'),
      foot: moreBtn ? [moreBtn] : null,
    });
  }

  function chartCard(d) {
    const series = d.series || [];
    const legend = h('div', { class: 'legend' },
      h('span', null, h('span', { class: 'swatch', style: { background: 'var(--series-1)' } }), 'Allowed'),
      h('span', null, h('span', { class: 'swatch', style: { background: 'var(--series-2)' } }), 'Blocked'));
    const viewSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      ['chart', 'table'].map((v) => h('button', { type: 'button', 'aria-pressed': String(AN.view === v), onclick: () => { AN.view = v; rerender(); } },
        v === 'chart' ? 'Chart' : 'Table')));
    const bodyEl = AN.view === 'table' ? seriesTable(d) : queriesChart(d);
    return card({ title: 'Queries over time', actions: [legend, viewSeg], body: bodyEl });
  }

  function bucketLabel(t, bucket, long) {
    const date = new Date(t * 1000);
    if (bucket >= 86400) return dayFmt.format(date);
    if (bucket >= 21600) return dayTimeFmt.format(date);
    return long ? `${dayFmt.format(date)}, ${timeFmt.format(date)}` : timeFmt.format(date);
  }

  function seriesTable(d) {
    const rows = d.series.filter((b) => b.queries).slice().reverse();
    if (!rows.length) return empty('No queries', 'Nothing was looked up in this range.');
    return h('div', { class: 'table-scroll' }, h('table', { class: 'data' },
      h('thead', null, h('tr', null, h('th', null, 'From'), h('th', { class: 'num' }, 'Queries'), h('th', { class: 'num' }, 'Blocked'), h('th', { class: 'num' }, 'Blocked share'))),
      h('tbody', null, rows.map((b) => h('tr', null,
        h('td', null, bucketLabel(b.t, d.bucket, true)),
        h('td', { class: 'num' }, numberFmt.format(b.queries)),
        h('td', { class: 'num' }, numberFmt.format(b.blocked)),
        h('td', { class: 'num' }, pct(b.blocked, b.queries)))))));
  }

  function niceMax(v) {
    if (v <= 4) return 4;
    const exp = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) {
      if (m * exp >= v) return m * exp;
    }
    return 10 * exp;
  }

  function queriesChart(d) {
    const series = d.series || [];
    const wrap = h('div', { class: 'chart-wrap' });
    if (!series.some((b) => b.queries)) {
      wrap.append(empty('No queries in this range', 'Once devices use mydns, their lookups show up here.'));
      return wrap;
    }
    const W = 900;
    const H = 240;
    const padL = 44;
    const padR = 8;
    const padT = 10;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const max = niceMax(Math.max(...series.map((b) => b.queries)));
    const band = plotW / series.length;
    const barW = Math.max(2, Math.min(24, band * 0.62));
    const y = (v) => padT + plotH - (v / max) * plotH;
    const svgEl = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img',
      'aria-label': `Queries over time: ${numberFmt.format(d.totals.queries)} queries, ${numberFmt.format(d.totals.blocked)} blocked. Use the Table view for exact numbers.` });
    const hoverBand = s('rect', { class: 'col-hover', x: 0, y: padT, width: band, height: plotH, opacity: 0 });
    svgEl.append(hoverBand);
    for (let i = 0; i <= 4; i += 1) {
      const v = (max / 4) * i;
      const yy = y(v);
      svgEl.append(s('line', { class: i === 0 ? 'base' : 'grid', x1: padL, x2: W - padR, y1: yy, y2: yy }));
      svgEl.append(s('text', { x: padL - 8, y: yy + 4, 'text-anchor': 'end' }, v >= 10000 ? compactFmt.format(v) : numberFmt.format(v)));
    }
    const radius = 4;
    const topRounded = (x, top, w, hgt) => {
      const r = Math.min(radius, w / 2, hgt);
      return `M${x},${top + hgt}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${top + hgt}Z`;
    };
    series.forEach((b, i) => {
      const x = padL + i * band + (band - barW) / 2;
      const allowed = b.queries - b.blocked;
      const base = y(0);
      if (allowed > 0) {
        const top = y(allowed);
        const hgt = base - top;
        const shape = b.blocked > 0 ? s('rect', { x, y: top, width: barW, height: Math.max(0.5, hgt) })
          : s('path', { d: topRounded(x, top, barW, hgt) });
        shape.style.fill = 'var(--series-1)';
        svgEl.append(shape);
      }
      if (b.blocked > 0) {
        const bottom = allowed > 0 ? y(allowed) - 2 : base;
        const top = Math.min(bottom - 1, y(b.queries) - (allowed > 0 ? 2 : 0));
        const shape = s('path', { d: topRounded(x, top, barW, Math.max(1, bottom - top)) });
        shape.style.fill = 'var(--series-2)';
        svgEl.append(shape);
      }
    });
    const ticks = Math.min(8, series.length);
    const step = Math.ceil(series.length / ticks);
    series.forEach((b, i) => {
      if (i % step !== 0) return;
      svgEl.append(s('text', { x: padL + i * band + band / 2, y: H - 8, 'text-anchor': 'middle' }, bucketLabel(b.t, d.bucket)));
    });
    const tip = h('div', { class: 'tip', hidden: true });
    let active = -1;
    const show = (i) => {
      active = Math.max(0, Math.min(series.length - 1, i));
      const b = series[active];
      hoverBand.setAttribute('x', padL + active * band);
      hoverBand.setAttribute('opacity', 1);
      clear(tip).append(h('div', { class: 'when' }, bucketLabel(b.t, d.bucket, true)),
        h('div', { class: 'line' }, h('span', { class: 'key', style: { background: 'var(--series-1)' } }), h('b', null, numberFmt.format(b.queries - b.blocked)), 'allowed'),
        h('div', { class: 'line' }, h('span', { class: 'key', style: { background: 'var(--series-2)' } }), h('b', null, numberFmt.format(b.blocked)), 'blocked'));
      tip.hidden = false;
      const rect = svgEl.getBoundingClientRect();
      const px = ((padL + active * band + band / 2) / W) * rect.width;
      const left = Math.min(Math.max(0, px + 12), rect.width - 170);
      tip.style.left = `${left}px`;
      tip.style.top = '8px';
    };
    const hide = () => {
      tip.hidden = true;
      hoverBand.setAttribute('opacity', 0);
    };
    svgEl.addEventListener('pointermove', (e) => {
      const rect = svgEl.getBoundingClientRect();
      const xx = ((e.clientX - rect.left) / rect.width) * W;
      show(Math.floor((xx - padL) / band));
    });
    svgEl.addEventListener('pointerleave', hide);
    wrap.tabIndex = 0;
    wrap.setAttribute('aria-label', 'Queries chart. Use the left and right arrow keys to read each bar.');
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { show(active + 1); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { show(active < 0 ? series.length - 1 : active - 1); e.preventDefault(); }
      if (e.key === 'Escape') hide();
    });
    wrap.addEventListener('blur', hide);
    wrap.append(svgEl, tip);
    return wrap;
  }

  const COMPANY_COLORS = { google: 'var(--series-1)', amazon: 'var(--series-2)', meta: 'var(--series-3)', apple: 'var(--series-4)', microsoft: 'var(--series-5)', other: 'var(--series-other)' };
  const DARK_TEXT = new Set(['apple', 'other']);

  function bigTechPanel(d) {
    const rows = (d.companies || []).slice().sort((a, b) => (a.id === 'other') - (b.id === 'other'));
    const total = rows.reduce((acc, r) => acc + r.count, 0);
    const big = rows.filter((r) => r.id !== 'other').reduce((acc, r) => acc + r.count, 0);
    if (!total) return card({ title: 'Big Tech share', body: empty('Nothing yet', 'No queries in this range.') });
    const order = ['google', 'amazon', 'meta', 'apple', 'microsoft', 'other'];
    rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const shown = rows.filter((r) => r.count);
    const bar = h('div', { class: 'segbar', role: 'img', 'aria-label': shown.map((r) => `${r.name} ${pct(r.count, total)}`).join(', ') });
    const legend = h('div', { class: 'legend' });
    const parts = shown.map((r) => {
      const label = h('span', null, pct(r.count, total));
      const part = h('div', { class: DARK_TEXT.has(r.id) && !isDarkTheme() ? 'dark-text' : '', title: `${r.name}: ${numberFmt.format(r.count)} (${pct(r.count, total)})` }, label);
      part.style.flex = `${r.count} 1 0`;
      part.style.background = COMPANY_COLORS[r.id] || 'var(--series-other)';
      const extra = h('span', { class: 'faint' });
      legend.append(h('span', null, h('span', { class: 'swatch', style: { background: COMPANY_COLORS[r.id] || 'var(--series-other)' } }), r.name, extra));
      bar.append(part);
      return { r, part, label, extra };
    });
    // print a share inside its block only when it fits; otherwise it moves next to the name in the legend
    const fit = () => {
      for (const x of parts) {
        x.label.hidden = false;
        const fits = x.label.offsetWidth + 12 <= x.part.clientWidth;
        x.label.hidden = !fits;
        x.extra.textContent = fits ? '' : ` ${pct(x.r.count, total)}`;
      }
    };
    if (window.ResizeObserver) new ResizeObserver(fit).observe(bar);
    requestAnimationFrame(fit);
    return card({
      title: 'Big Tech share',
      desc: 'How many lookups went to Google, Amazon, Meta, Apple and Microsoft.',
      body: h('div', { class: 'stack' }, h('div', null, h('span', { class: 'big-number' }, pct(big, total)), h('span', { class: 'muted' }, ' of all queries')), bar, legend),
    });
  }

  function encryptionPanel(d) {
    const rows = d.transport || [];
    const total = rows.reduce((acc, r) => acc + r.count, 0);
    const encrypted = rows.filter((r) => r.name !== 'plain').reduce((acc, r) => acc + r.count, 0);
    const meter = h('div', { class: 'meter' }, h('div', { style: { width: total ? `${(100 * encrypted) / total}%` : '0%' } }));
    return card({
      title: 'Encrypted DNS',
      desc: 'Lookups that traveled encrypted. Everything over your tailnet is wrapped in WireGuard.',
      body: total ? h('div', { class: 'stack' }, h('div', null, h('span', { class: 'big-number' }, pct(encrypted, total)), h('span', { class: 'muted' }, ' encrypted')), meter,
        h('div', { class: 'panel-list' }, rows.map((r) => h('div', null, h('span', null, TRANSPORTS[r.name] || r.name), h('b', null, numberFmt.format(r.count))))))
        : empty('Nothing yet', 'No queries in this range.'),
    });
  }

  function dnssecPanel(d) {
    const yes = d.dnssec.yes || 0;
    const total = yes + (d.dnssec.no || 0);
    const meter = h('div', { class: 'meter' }, h('div', { style: { width: total ? `${(100 * yes) / total}%` : '0%' } }));
    return card({
      title: 'DNSSEC',
      desc: 'Answers that came back signed and checked, so they can\'t have been tampered with on the way.',
      body: total ? h('div', { class: 'stack' }, h('div', null, h('span', { class: 'big-number' }, pct(yes, total)), h('span', { class: 'muted' }, ' validated')), meter,
        h('div', { class: 'muted' }, `${numberFmt.format(yes)} of ${numberFmt.format(total)} answers. Most sites still don't sign their DNS, so a low number is normal.`))
        : empty('Nothing yet', 'No answers in this range.'),
    });
  }

  // ------------------------------------------------------------------ Logs

  const LG = { search: '', status: '', device: '', raw: false, live: true, items: [], cursor: null, profile: '', open: new Set(), timer: 0 };

  function pageLogs(p) {
    if (LG.profile !== p.id) {
      LG.items = [];
      LG.cursor = null;
      LG.device = '';
      LG.profile = p.id;
    }
    clearInterval(LG.timer);
    const listBox = h('div', { class: 'log-list', id: 'log-list' });
    const footer = h('div', { id: 'log-foot' });
    const query = () => {
      const params = new URLSearchParams({ profile: p.id, limit: '100' });
      if (LG.search) params.set('search', LG.search);
      if (LG.status) params.set('status', LG.status);
      if (LG.device) params.set('device', LG.device);
      if (LG.raw) params.set('raw', '1');
      return params;
    };
    const load = async (more) => {
      const params = query();
      if (more && LG.cursor) params.set('cursor', LG.cursor);
      listBox.classList.add('dim');
      try {
        const r = await api('GET', `/logs?${params}`);
        LG.items = more ? LG.items.concat(r.items) : r.items;
        LG.cursor = r.cursor;
        LG.logging = r.logging;
        drawLogs(p, listBox, footer, load);
      } catch (err) {
        clear(listBox).append(note('bad', err.message));
      }
      listBox.classList.remove('dim');
    };
    const poll = async () => {
      if (!LG.live || S.route.page !== 'logs') return;
      try {
        const r = await api('GET', `/logs?${query()}`);
        const newest = LG.items.length ? LG.items[0].ts : 0;
        const fresh = r.items.filter((x) => x.ts > newest);
        if (fresh.length) {
          LG.items = fresh.concat(LG.items).slice(0, 2000);
          drawLogs(p, listBox, footer, load);
        }
      } catch (err) {
        // keep polling quietly
      }
    };
    if (LG.live) LG.timer = setInterval(poll, 4000);

    const search = h('input', { class: 'input', type: 'search', id: 'log-search', placeholder: 'Search a domain', value: LG.search, 'aria-label': 'Search logs' });
    let debounce = 0;
    search.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => { LG.search = search.value.trim(); load(false); }, 350);
    });
    const statusSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Status' },
      [['', 'All'], ['blocked', 'Blocked'], ['allowed', 'Allowed']].map(([v, label]) => h('button', {
        type: 'button', 'aria-pressed': String(LG.status === v), onclick: () => { LG.status = v; rerender(); },
      }, label)));
    const devs = S.devices.filter((d) => d.profile === p.id);
    const devSel = selectEl([{ value: '', label: 'All devices' }, ...devs.map((d) => ({ value: d.key, label: d.label }))], LG.device,
      (v) => { LG.device = v; load(false); }, { 'aria-label': 'Device' });
    const raw = h('label', { class: 'check-label' }, h('input', { type: 'checkbox', checked: LG.raw, onchange: (e) => { LG.raw = e.target.checked; load(false); } }), 'Raw DNS logs');
    const liveBtn = h('button', {
      type: 'button', class: 'btn sm live-btn', 'aria-pressed': String(LG.live),
      title: LG.live ? 'New lookups show up on their own. Click to pause.' : 'Paused. Click to show new lookups as they happen.',
      onclick: () => { LG.live = !LG.live; rerender(); },
    }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), 'Live');
    const dl = new URLSearchParams(query());
    dl.delete('limit');
    setTimeout(() => load(false), 0);
    return [
      head('Logs', 'Every lookup from devices in this profile, newest first.'),
      h('div', { class: 'toolbar' },
        h('div', { class: 'search' }, icon('search', 'sm'), search), statusSeg, devSel, raw, liveBtn,
        linkBtn('Download', `/api/logs/download?${dl}`, { small: true, kind: 'ghost', icon: 'download' })),
      card({ flush: true, body: h('div', null, listBox, footer) }),
    ];
  }

  function splitDomain(domain, root) {
    if (!root || root === domain || !domain.endsWith(root)) return [h('span', { class: 'root' }, domain)];
    return [h('span', { class: 'sub' }, domain.slice(0, domain.length - root.length)), h('span', { class: 'root' }, root)];
  }

  function drawLogs(p, listBox, footer, load) {
    clear(listBox);
    clear(footer);
    if (LG.logging === false) listBox.append(note('warn', 'Logs are off for this profile. Turn them on in Settings to see new lookups here.'));
    if (!LG.items.length) {
      listBox.append(empty('No lookups found', LG.search || LG.status ? 'Try a different search or filter.' : 'Lookups show up here a few seconds after they happen.'));
      return;
    }
    for (const it of LG.items) {
      const key = `${it.ts}|${it.client}|${it.domain}|${it.type}`;
      const stateIcon = it.status === 'blocked' ? 'ban' : it.status === 'allowed' ? 'checkcircle' : 'check';
      const row = h('div', { class: 'log-row', tabindex: 0, role: 'button', 'aria-expanded': String(LG.open.has(key)) },
        h('span', { class: 'time', title: fullFmt.format(new Date(it.ts * 1000)) }, timeSecFmt.format(new Date(it.ts * 1000))),
        h('span', { class: 'state-icon ' + it.status, title: it.status }, icon(stateIcon)),
        h('span', { class: 'domain' }, splitDomain(it.domain, it.root),
          LG.raw ? h('span', { class: 'types' }, it.type) : (it.types ? h('span', { class: 'types' }, it.types.join(' ')) : null)),
        h('span', { class: 'who' }, it.device_name),
        h('span', { class: 'why' }, it.reason || (it.cached ? 'from cache' : '')));
      const toggle = () => {
        if (LG.open.has(key)) LG.open.delete(key);
        else LG.open.add(key);
        drawLogs(p, listBox, footer, load);
      };
      row.addEventListener('click', toggle);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      listBox.append(row);
      if (LG.open.has(key)) listBox.append(logDetail(p, it));
    }
    if (LG.cursor) footer.append(h('div', { class: 'card-foot' }, btn('Load older', { kind: 'ghost', icon: 'chevron', onClick: () => load(true) })));
  }

  function logDetail(p, it) {
    const answers = (it.answer || []).map((a) => `${a.type} ${a.value}`).join(', ');
    const quick = async (which, domain) => {
      const r = await addItems(p.id, which, { id: domain });
      if (r) toast(`${which === 'denylist' ? 'Blocked' : 'Allowed'} ${domain} for ${p.name}`);
    };
    const roots = it.root && it.root !== it.domain ? [it.domain, it.root] : [it.domain];
    return h('div', { class: 'log-detail' },
      h('dl', { class: 'kv' },
        h('dt', null, 'When'), h('dd', null, fullFmt.format(new Date(it.ts * 1000))),
        h('dt', null, 'Device'), h('dd', null, `${it.device_name} (${it.client})`),
        h('dt', null, 'Result'), h('dd', null, it.status === 'blocked' ? `Blocked${it.reason ? ` by ${it.reason}` : ''}` : it.status === 'allowed' ? `Allowed by ${it.reason || 'a rule'}` : it.reason || 'Resolved'),
        h('dt', null, 'Type'), h('dd', null, (it.types || [it.type]).join(', ')),
        h('dt', null, 'Answer'), h('dd', { class: 'mono' }, answers || it.rcode || '—'),
        h('dt', null, 'Upstream'), h('dd', { class: 'mono' }, it.cached ? 'cache' : it.upstream || '—'),
        h('dt', null, 'Time taken'), h('dd', null, `${it.elapsed} ms`),
        h('dt', null, 'Transport'), h('dd', null, TRANSPORTS[it.transport] || it.transport),
        h('dt', null, 'DNSSEC'), h('dd', null, it.dnssec ? 'Validated' : 'Not signed'),
        it.rules && it.rules.length ? [h('dt', null, 'Rule'), h('dd', { class: 'mono' }, it.rules.join('\n'))] : null),
      h('div', { class: 'inline' },
        roots.map((dom) => it.status === 'blocked'
          ? btn(`Allow ${dom}`, { small: true, icon: 'checkcircle', onClick: () => quick('allowlist', dom) })
          : btn(`Block ${dom}`, { small: true, icon: 'ban', onClick: () => quick('denylist', dom) }))));
  }

  // ------------------------------------------------------------------ Settings

  function pageSettings(p) {
    const name = h('input', { class: 'input grow', id: 'profile-name', value: p.name, maxlength: 60, 'aria-label': 'Profile name' });
    const saveName = async () => {
      if (name.value.trim() === p.name) return;
      const r = await patchProfile(p.id, { name: name.value.trim() });
      if (r) { renderSidebar(); toast('Renamed'); }
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveName(); });

    const st = S.state.settings;
    const isDefault = p.id === defaultId();
    const retention = [[3600, '1 hour'], [21600, '6 hours'], [86400, '1 day'], [604800, '1 week'], [2592000, '1 month'],
      [7776000, '3 months'], [15552000, '6 months'], [31536000, '1 year']].filter(([value]) => !serverless() || value <= 7776000).map(([value, label]) => ({ value, label }));

    return [
      head('Settings', `Settings for the ${p.name} profile.`),
      card({
        title: 'Name',
        body: h('div', { class: 'form-row' }, name, btn('Save', { onClick: saveName })),
      }),
      upstreamCard(p),
      card({
        title: 'Logs',
        flush: true,
        body: h('div', { class: 'rows' },
          toggleRow({
            id: 'sw-logs', title: 'Keep logs for this profile', on: p.settings.logs,
            desc: 'Logs feed the Logs and Analytics pages. Turning them off stops both for these devices.',
            onChange: async (on) => ((await patchProfile(p.id, { settings: { logs: on } })) ? true : null),
          }),
          toggleRow({
            id: 'sw-log-ip', title: 'Log client addresses', on: !st.logs.drop_ip, badge: badge('all profiles'),
            desc: 'Needed to tell devices apart in logs. With this off, the engine stores shortened addresses instead.',
            onChange: async (on) => saveSettings({ logs: { drop_ip: !on } }),
          }),
          h('div', { class: 'row' }, h('div', { class: 'row-main' }, h('div', { class: 'title' }, 'Keep logs for', badge('all profiles')),
            h('div', { class: 'desc' }, 'Older entries are deleted automatically. Logs are stored on this server only.')),
          selectEl(retention, st.logs.retention, (v) => saveSettings({ logs: { retention: Number(v) } }), { 'aria-label': 'Log retention', id: 'log-retention' }))),
        foot: [
          linkBtn('Download logs', `/api/logs/download?profile=${p.id}`, { icon: 'download', small: true }),
          btn('Clear all logs', {
            kind: 'danger', small: true, icon: 'trash',
            onClick: async () => {
              if (!(await confirmBox('Clear all logs?', 'This deletes the query log for every profile, because all profiles share one log. Analytics keep their counts.', 'Clear logs', true))) return;
              if (await mutate(() => api('POST', '/logs/clear'))) toast('Logs cleared');
            },
          }),
        ],
      }),
      rewritesCard(p),
      card({
        title: 'Profile',
        body: h('div', { class: 'inline' },
          btn('Duplicate profile', {
            icon: 'copy', onClick: async () => {
              const r = await mutate(() => api('POST', '/profiles', { from: p.id }));
              if (r) { setProfile(r.profile); go(`#/p/${r.id}/settings`); toast(`Created ${r.profile.name}`); }
            },
          }),
          isDefault ? badge('This is the default profile', 'accent') : btn('Make default', {
            icon: 'star', onClick: async () => { if (await saveSettings({ default_profile: p.id })) render(); },
          }),
          h('span', { class: 'spacer' }),
          btn('Delete profile', {
            kind: 'danger', icon: 'trash', disabled: Object.keys(S.state.profiles).length < 2,
            onClick: async () => {
              const what = isDefault ? 'Another profile becomes the default and its devices move there.' : 'Its devices move to the default profile.';
              if (!(await confirmBox(`Delete ${p.name}?`, `${what} This can't be undone.`, 'Delete', true))) return;
              const r = await mutate(() => api('DELETE', `/profiles/${p.id}`));
              if (r) {
                delete S.state.profiles[p.id];
                S.state.settings.default_profile = r.default_profile;
                go(`#/p/${r.default_profile}/setup`);
              }
            },
          })),
      }),
    ];
  }

  async function saveSettings(body) {
    const r = await mutate(() => api('PATCH', '/settings', body));
    if (r) S.state.settings = r.settings;
    return r ? true : null;
  }

  function upstreamCard(p) {
    const draft = JSON.parse(JSON.stringify(p.upstream));
    const box = h('div', { class: 'stack' });
    const results = h('div');
    const draw = () => {
      clear(box);
      const providerSel = selectEl([...S.catalog.providers.map((x) => ({ value: x.id, label: x.name })), { value: 'custom', label: 'Your own servers' }],
        draft.provider, (v) => {
          draft.provider = v;
          const prov = S.catalog.providers.find((x) => x.id === v);
          draft.variant = prov ? prov.variants[0].id : '';
          draw();
        }, { id: 'up-provider' });
      box.append(field('Provider', providerSel));
      const prov = S.catalog.providers.find((x) => x.id === draft.provider);
      if (prov) {
        box.append(field('Flavor', selectEl(prov.variants.map((v) => ({ value: v.id, label: v.label })), draft.variant,
          (v) => { draft.variant = v; draw(); }, { id: 'up-variant' }),
        prov.site ? h('span', null, 'More about it at ', h('a', { href: prov.site, target: '_blank', rel: 'noopener noreferrer' }, prov.site.replace(/^https?:\/\//, ''))) : null));
        const variant = prov.variants.find((v) => v.id === draft.variant) || prov.variants[0];
        const needed = (variant.upstreams.join(' ').match(/\{(\w+)\}/g) || []).map((x) => x.slice(1, -1));
        for (const param of prov.params || []) {
          if (!needed.includes(param.id)) continue;
          const input = h('input', { class: 'input', value: (draft.params || {})[param.id] || '', id: `up-param-${param.id}`, autocomplete: 'off' });
          input.addEventListener('input', () => { draft.params = Object.assign({}, draft.params, { [param.id]: input.value.trim() }); });
          box.append(field(param.label, input));
        }
      } else {
        const area = h('textarea', { class: 'textarea mono', id: 'up-custom', placeholder: 'https://dns.example/dns-query\ntls://dns.example\n9.9.9.9' });
        area.value = (draft.custom || []).join('\n');
        area.addEventListener('input', () => { draft.custom = area.value.split(/\n+/).map((x) => x.trim()).filter(Boolean); });
        box.append(field('Servers, one per line', area, serverless()
          ? 'https://, tls:// and plain IPs (asked over TCP) work. quic:// and sdns:// can\'t be reached from a Worker and are skipped.'
          : 'Plain IPs, tls://, https://, quic:// and sdns:// all work.'));
      }
      if (prov) box.append(h('div', { class: 'faint' }, 'Sends lookups to ', h('span', { class: 'mono' }, upstreamPreview(draft).join(', '))));
    };
    draw();
    const test = async () => {
      clear(results).append(h('p', { class: 'muted' }, 'Testing…'));
      try {
        const r = await api('POST', '/upstream/test', { upstream: draft });
        clear(results).append(...r.results.map((x) => (x.result === 'OK' ? note('ok', h('span', { class: 'mono' }, x.address), ' answered fine.')
          : note('bad', h('span', { class: 'mono' }, x.address), ` didn't work: ${x.result}`))));
      } catch (err) {
        clear(results).append(note('bad', err.message));
      }
    };
    const save = async () => {
      const r = await patchProfile(p.id, { upstream: draft });
      if (r) { toast('Saved. New lookups use it right away.'); rerender(); }
    };
    return card({
      title: 'Upstream DNS provider',
      desc: 'mydns does the filtering, then asks this provider for the answers. Pick one that filters too (like AdGuard DNS or Quad9) for a second layer.',
      body: h('div', { class: 'stack' }, box, results),
      foot: [btn('Test', { icon: 'search', onClick: test }), btn('Save', { kind: 'primary', onClick: save })],
    });
  }

  function rewritesCard(p) {
    const nameIn = h('input', { class: 'input', id: 'rw-name', placeholder: 'nas.home or *.lab.home', autocomplete: 'off' });
    const valueIn = h('input', { class: 'input', id: 'rw-value', placeholder: '100.64.0.10 or other.host', autocomplete: 'off' });
    const addRw = async () => {
      const name = nameIn.value.trim();
      const content = valueIn.value.trim();
      if (!name || !content) return;
      const before = p.rewrites.length;
      const r = await patchProfile(p.id, { rewrites: [...p.rewrites, { name, content }] });
      if (r) {
        if (r.profile.rewrites.length === before) toast('That rewrite didn\'t look right. Use a domain and an IP address or host name.', 'bad');
        rerender();
      }
    };
    valueIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') addRw(); });
    return card({
      title: 'Rewrites',
      desc: 'Answer a name with an address of your choosing. Subdomains get the same answer.',
      flush: true,
      body: h('div', null,
        p.rewrites.length ? h('div', { class: 'rows' }, p.rewrites.map((rw, i) => h('div', { class: 'row' },
          h('div', { class: 'row-main' }, h('div', { class: 'title' }, h('span', { class: 'mono' }, rw.name), icon('arrow', 'sm'), h('span', { class: 'mono' }, rw.content), badge(rw.type))),
          iconBtn('trash', `Remove rewrite for ${rw.name}`, async () => {
            const r = await patchProfile(p.id, { rewrites: p.rewrites.filter((_, j) => j !== i) });
            if (r) rerender();
          }, 'danger')))) : null,
        h('div', { class: 'card-body' }, h('div', { class: 'form-row' }, field('Domain', nameIn), field('Answer', valueIn), btn('Add rewrite', { icon: 'plus', onClick: addRw })))),
    });
  }

  // ------------------------------------------------------------------ Devices

  function pageDevices() {
    const profiles = Object.values(S.state.profiles);
    const opts = (d) => [{ value: '', label: `Automatic (${profileName(d.assigned_by === 'device' ? defaultId() : d.profile)})` },
      ...profiles.map((x) => ({ value: x.id, label: x.name }))];
    const rows = S.devices.map((d) => {
      const sel = selectEl(opts(d), d.assigned_by === 'device' ? d.profile : '', async (v) => {
        const r = await mutate(() => api('PATCH', `/devices/${encodeURIComponent(d.key)}`, { profile: v }));
        if (r) { await reloadState(); toast(`${d.label} now uses ${profileName(v || d.profile)}`); }
      }, { 'aria-label': `Profile for ${d.label}` });
      const act = d.activity || {};
      return h('tr', null,
        h('td', null, h('div', { class: 'inline' },
          h('span', { class: 'dot ' + (d.online ? 'ok' : '') , title: d.online ? 'online' : 'offline' }),
          h('div', null,
            h('div', { class: 'inline' }, h('b', null, d.label), d.self ? badge(serverless() ? 'the relay' : 'this server') : null, d.source === 'manual' ? badge('by IP') : null,
              d.source === 'doh' ? badge('DoH link') : null,
              iconBtn('edit', `Rename ${d.label}`, () => renameDevice(d))),
            h('div', { class: 'faint' }, [d.nickname ? d.name : null, d.os, d.user].filter(Boolean).join(' · ')),
            (d.tags || []).length ? h('div', { class: 'chips' }, d.tags.map((t) => badge(t))) : null))),
        h('td', { class: 'mono' }, (d.ips || []).map((ip) => h('div', null, ip))),
        h('td', null, d.online ? 'Online' : `Seen ${ago(Date.parse(d.last_seen) / 1000)}`),
        h('td', { class: 'num' }, act.queries ? numberFmt.format(act.queries) : '—',
          act.blocked ? h('div', { class: 'faint' }, `${numberFmt.format(act.blocked)} blocked`) : null),
        h('td', null, sel, h('div', { class: 'faint' }, d.assigned_by === 'tag' ? 'picked by tag' : d.assigned_by === 'user' ? 'picked by owner' : d.assigned_by === 'device' ? 'picked by hand' : d.assigned_by === 'link' ? 'picked by its link' : 'default profile')),
        h('td', null, d.source === 'manual' || d.source === 'doh' ? iconBtn('trash', `Forget ${d.label}`, async () => {
          if (!(await confirmBox(`Forget ${d.label}?`, 'mydns stops treating this address as a known device.', 'Forget', true))) return;
          if (await mutate(() => api('DELETE', `/devices/${encodeURIComponent(d.key)}`))) { await reloadState(); await reloadDevices(); rerender(); }
        }, 'danger') : null));
    });

    const tailnet = S.status.tailnet || {};
    const offline = serverless()
      ? 'No relay has checked in lately, so only devices that used a DoH link with a device name, and devices added by IP, are listed.'
      : 'mydns can\'t see your tailnet right now, so only devices added by IP are listed.';
    return [
      head('Devices', serverless() ? 'Your tailnet (through the relay), devices on a DoH link, and the profile each one uses.' : 'Everything on your tailnet, and the profile each device uses.'),
      tailnet.connected ? null : note('warn', offline),
      card({
        flush: true,
        body: S.devices.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'data' },
          h('thead', null, h('tr', null, h('th', null, 'Device'), h('th', null, 'Address'), h('th', null, 'Status'), h('th', { class: 'num' }, 'Queries (24 h)'), h('th', null, 'Profile'), h('th', null, ''))),
          h('tbody', null, rows))) : empty('No devices yet', serverless() ? 'Run the relay, or give a device a DoH link with its name, and it shows up here.' : 'Once mydns is on your tailnet, devices show up here by themselves.'),
      }),
      card({
        title: 'How devices get a profile',
        body: h('ol', { class: 'steps' },
          h('li', null, h('div', null, h('b', null, 'Picked by hand'), h('span', { class: 'muted' }, 'Choose a profile in the table above. This always wins.'))),
          serverless() ? h('li', null, h('div', null, h('b', null, 'By DoH link'), h('span', { class: 'muted' }, 'A device on a profile\'s link uses that profile.'))) : null,
          h('li', null, h('div', null, h('b', null, 'By Tailscale tag'), h('span', { class: 'muted' }, 'For example every device tagged tag:kids. Set this on a profile\'s Setup page.'))),
          h('li', null, h('div', null, h('b', null, 'By owner'), h('span', { class: 'muted' }, 'Every device a person logs into Tailscale with.'))),
          h('li', null, h('div', null, h('b', null, 'The default profile'), h('span', { class: 'muted' }, `Everything else uses ${profileName(defaultId())}.`)))),
      }),
      manualDeviceCard(),
    ];
  }

  function renameDevice(d) {
    const input = h('input', { class: 'input', value: d.nickname || '', placeholder: d.name, maxlength: 60 });
    const save = async () => {
      const r = await mutate(() => api('PATCH', `/devices/${encodeURIComponent(d.key)}`, { nickname: input.value.trim() }));
      if (r) { dlg.close(); d.nickname = input.value.trim(); d.label = d.nickname || d.name; rerender(); }
    };
    const { dlg } = openDialog({
      title: `Rename ${d.name}`,
      desc: 'Only changes the name mydns shows. Leave it empty to use the Tailscale name.',
      body: field('Name', input),
      foot: [btn('Cancel', { kind: 'ghost', onClick: () => dlg.close() }), btn('Save', { kind: 'primary', onClick: save })],
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    input.focus();
  }

  function manualDeviceCard() {
    const name = h('input', { class: 'input', placeholder: 'Living room TV', id: 'man-name' });
    const ips = h('input', { class: 'input', placeholder: '192.168.1.40', id: 'man-ips' });
    const prof = selectEl([{ value: '', label: 'Default profile' }, ...Object.values(S.state.profiles).map((x) => ({ value: x.id, label: x.name }))], '');
    const save = async () => {
      const r = await mutate(() => api('POST', '/devices', { name: name.value.trim(), ips: ips.value.split(/[\s,]+/).filter(Boolean), profile: prof.value }));
      if (r) { await reloadState(); await reloadDevices(); rerender(); }
    };
    return card({
      title: 'Devices that aren\'t on Tailscale',
      desc: serverless() ? 'If the relay also answers your home network (see serverless/README.md), add those devices by IP so they get a name and a profile.'
        : 'If mydns also answers your home network (see the README), add those devices by IP so they get a name and a profile.',
      body: h('div', { class: 'form-row' }, field('Name', name), field('IP addresses', ips), field('Profile', prof), btn('Add device', { icon: 'plus', onClick: save })),
    });
  }

  // ------------------------------------------------------------------ Server

  function pageServer() {
    const st = S.state.settings;
    const status = S.status;
    const ts = status.tailnet || {};
    const profiles = Object.values(S.state.profiles);
    const lists = Object.entries(status.lists || {}).sort((a, b) => ((S.listById[a[0]] || {}).name || a[0]).localeCompare((S.listById[b[0]] || {}).name || b[0]));
    const row = (title, desc, control, extra) => h('div', { class: 'row' }, h('div', { class: 'row-main' }, h('div', { class: 'title' }, title, extra || null), desc ? h('div', { class: 'desc' }, desc) : null), control);
    const importInput = h('input', { type: 'file', accept: 'application/json', class: 'sr-only', id: 'import-file' });
    importInput.addEventListener('change', async () => {
      const file = importInput.files[0];
      if (!file) return;
      let body;
      try {
        body = JSON.parse(await file.text());
      } catch (err) {
        toast('That file isn\'t valid JSON.', 'bad');
        return;
      }
      if (!(await confirmBox('Replace everything?', 'Importing replaces all profiles, devices and settings with the ones in the file.', 'Import', true))) return;
      const r = await mutate(() => api('POST', '/import', body));
      if (r) { S.state = r.state; toast('Imported'); go(`#/p/${defaultId()}/setup`); }
    });

    const naGroups = {};
    for (const item of S.catalog.not_available) (naGroups[item.area] = naGroups[item.area] || []).push(item);

    return [
      head('Server', 'Settings that apply to every profile.', [btn('Sync now', { icon: 'refresh', onClick: async () => { await mutate(() => api('POST', '/sync')); } })]),
      card({
        title: 'Status',
        body: serverless() ? serverlessStatus(status) : h('dl', { class: 'kv' },
          h('dt', null, 'Filtering engine'), h('dd', null, status.engine.ok ? `Running (AdGuard Home ${status.engine.version})` : `Not reachable: ${status.engine.error}`),
          h('dt', null, 'Tailscale'), h('dd', null, ts.connected ? `${ts.name} on ${ts.tailnet || 'your tailnet'} · ${(ts.ips || []).join(', ')}` : `Not connected. ${ts.error || ''}`.trim()),
          h('dt', null, 'Last sync'), h('dd', null, status.last_apply ? ago(status.last_apply) : 'not yet'),
          h('dt', null, 'Lists updated'), h('dd', null, status.last_list_update ? ago(status.last_list_update) : 'not yet'),
          status.last_error ? [h('dt', null, 'Last problem'), h('dd', null, status.last_error)] : null),
      }),
      card({
        title: 'Resolver',
        flush: true,
        body: h('div', { class: 'rows' },
          row('Default profile', 'Used by every device that no rule or choice puts somewhere else.',
            selectEl(profiles.map((x) => ({ value: x.id, label: x.name })), st.default_profile, async (v) => { if (await saveSettings({ default_profile: v })) render(); }, { 'aria-label': 'Default profile' })),
          row('Upstream mode', 'How mydns uses a profile with several upstream servers.',
            selectEl([{ value: 'load_balance', label: 'Spread the load' }, { value: 'parallel', label: 'Ask all, take the first answer' }, { value: 'fastest_addr', label: 'Fastest address' }],
              st.upstream_mode, (v) => saveSettings({ upstream_mode: v }), { 'aria-label': 'Upstream mode' })),
          row('Blocked names get', 'What a device hears back for a blocked name.',
            selectEl([{ value: 'default', label: '0.0.0.0 (recommended)' }, { value: 'nxdomain', label: '“Doesn’t exist” (NXDOMAIN)' }, { value: 'refused', label: '“Refused”' }, { value: 'null_ip', label: 'Empty address' }],
              st.block_mode, (v) => saveSettings({ block_mode: v }), { 'aria-label': 'Blocking mode' })),
          toggleRow({ id: 'sw-dnssec', title: 'DNSSEC', desc: 'Ask for signed answers and check them.', on: st.dnssec, onChange: (on) => saveSettings({ dnssec: on }) }),
          toggleRow({ id: 'sw-cache', title: 'Cache', desc: 'Remember answers so repeat lookups are instant.', on: st.cache.enabled, onChange: (on) => saveSettings({ cache: { enabled: on } }) }),
          toggleRow({ id: 'sw-optimistic', title: 'Serve stale while refreshing', desc: 'Answer from cache right away even when an entry just expired, and refresh it in the background.', on: st.cache.optimistic, onChange: (on) => saveSettings({ cache: { optimistic: on } }) }),
          toggleRow({ id: 'sw-boost', title: 'Cache Boost', desc: 'Keep every answer for at least 5 minutes, even when a site asks for less. Fewer lookups, slightly slower failovers.', on: st.cache.boost, onChange: (on) => saveSettings({ cache: { boost: on } }) }),
          serverless() ? null : row('Bootstrap servers', 'Plain DNS servers used only to find the upstream providers themselves.', (() => {
            const input = h('input', { class: 'input wide', value: st.bootstrap.join(', '), 'aria-label': 'Bootstrap servers', id: 'bootstrap' });
            input.addEventListener('change', () => saveSettings({ bootstrap: input.value.split(/[\s,]+/).filter(Boolean) }));
            return input;
          })())),
      }),
      card({
        title: 'Lists',
        desc: 'mydns downloads lists itself and turns them into DNS rules. Browser lists keep only rules that block whole domains.',
        actions: [selectEl([6, 12, 24, 48, 168].map((hrs) => ({ value: hrs, label: hrs === 168 ? 'Update weekly' : `Update every ${hrs} h` })), st.list_refresh_hours,
          (v) => saveSettings({ list_refresh_hours: Number(v) }), { 'aria-label': 'List update interval' }),
        btn('Update now', { icon: 'refresh', small: true, onClick: async () => { if (await mutate(() => api('POST', '/lists/refresh', {}))) toast('Downloading fresh copies of every list in use.'); } })],
        flush: true,
        body: lists.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'data' },
          h('thead', null, h('tr', null, h('th', null, 'List'), h('th', null, 'Used by'), h('th', { class: 'num' }, 'Rules'), h('th', null, 'Updated'), h('th', null, ''))),
          h('tbody', null, lists.map(([lid, info]) => h('tr', null,
            h('td', null, (S.listById[lid] || {}).name || lid, info.error ? h('div', { class: 'list-problem', title: info.error }, icon('alert', 'sm'), info.error.length > 180 ? info.error.slice(0, 177) + '…' : info.error) : null),
            h('td', { class: 'nowrap' }, info.profiles.map((pid) => profileName(pid)).join(', ')),
            h('td', { class: 'num' }, numberFmt.format(info.rules || 0)),
            h('td', { class: 'nowrap' }, info.updated ? ago(info.updated) : '—'),
            h('td', null, lid.startsWith('custom-') ? iconBtn('trash', 'Delete this list', async () => {
              if (!(await confirmBox('Delete this list?', 'It\'s removed from every profile that uses it.', 'Delete', true))) return;
              const r = await mutate(() => api('DELETE', `/lists/${lid}`));
              if (r) { S.state = r.state; rerender(); }
            }, 'danger') : null)))))) : empty('No lists in use', 'Add blocklists on a profile\'s Privacy page.'),
      }),
      card({
        title: 'History and backups',
        flush: true,
        body: h('div', { class: 'rows' },
          row('Keep analytics for', 'How long the engine keeps its own statistics.',
            selectEl([[86400, '1 day'], [604800, '1 week'], [2592000, '1 month'], [7776000, '3 months']].map(([value, label]) => ({ value, label })),
              st.stats_retention, (v) => saveSettings({ stats_retention: Number(v) }), { 'aria-label': 'Analytics retention' })),
          row('Back up your setup', 'Profiles, devices, lists and settings in one JSON file.',
            h('div', { class: 'inline' }, linkBtn('Export', '/api/export', { icon: 'download', small: true }),
              h('label', { class: 'btn sm', for: 'import-file' }, icon('upload', 'sm'), 'Import'), importInput)),
          row('Reset analytics', 'Start counting from zero. Logs stay.',
            btn('Reset', {
              kind: 'danger', small: true, onClick: async () => {
                if (!(await confirmBox('Reset analytics?', 'All counts and charts start again from zero.', 'Reset', true))) return;
                if (await mutate(() => api('POST', '/analytics/clear'))) toast('Analytics reset');
              },
            }))),
      }),
      card({
        title: 'Not in mydns',
        desc: 'A few NextDNS features need things a home server doesn\'t have. Here\'s what\'s missing and why.',
        flush: true,
        body: h('div', { class: 'rows' }, Object.entries(naGroups).flatMap(([area, items]) => items.map((it) => h('div', { class: 'row' },
          h('div', { class: 'row-main' }, h('div', { class: 'title' }, it.name, badge(area)), h('div', { class: 'desc' }, it.why)))))),
      }),
    ];
  }

  function serverlessStatus(status) {
    const relay = status.relay || {};
    return h('dl', { class: 'kv' },
      h('dt', null, 'Runs on'), h('dd', null, `Cloudflare Workers · ${S.boot.server.origin.replace(/^https?:\/\//, '')}`),
      h('dt', null, 'Tailnet relay'), h('dd', null, relay.connected
        ? `${relay.name || 'relay'} on ${relay.tailnet || 'your tailnet'} · ${(relay.ips || []).join(', ')} · checked in ${ago(relay.seen)}`
        : (relay.seen ? `Last checked in ${ago(relay.seen)}` : 'None yet (only needed for whole-tailnet filtering)')),
      h('dt', null, 'Last maintenance'), h('dd', null, status.last_apply ? ago(status.last_apply) : 'not yet (runs every 10 minutes)'),
      h('dt', null, 'Lists updated'), h('dd', null, status.last_list_update ? ago(status.last_list_update) : (status.pending_lists ? `${status.pending_lists} still downloading` : 'not yet')),
      status.last_error ? [h('dt', null, 'Last problem'), h('dd', null, status.last_error)] : null);
  }

  // ------------------------------------------------------------------ login (only when a password is set)

  function showLogin() {
    const root = clear($('#root'));
    const pw = h('input', { class: 'input', type: 'password', id: 'pw', autocomplete: 'current-password', 'aria-label': 'Password' });
    const msg = h('div');
    const submit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/login', { password: pw.value });
        start();
      } catch (err) {
        clear(msg).append(note('bad', err.message));
      }
    };
    root.append(h('div', { class: 'center' }, h('form', { class: 'card login', onsubmit: submit },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('funnel')), 'mydns'),
      h('p', { class: 'muted' }, 'Enter the dashboard password.'),
      field('Password', pw), msg, h('button', { class: 'btn primary', type: 'submit' }, 'Log in'))));
    pw.focus();
  }

  // ------------------------------------------------------------------ start

  async function start() {
    applyTheme();
    try {
      const me = await api('GET', '/me');
      if (!me.authenticated) {
        showLogin();
        return;
      }
      const boot = await api('GET', '/bootstrap');
      S.boot = boot;
      S.state = boot.state;
      S.devices = boot.devices;
      S.status = boot.status;
      S.lists = boot.lists;
      S.you = boot.you;
      S.catalog = boot.catalog;
      S.services = boot.services;
      indexCatalog();
      if (!location.hash && boot.you && boot.you.profile && S.state.profiles[boot.you.profile]) {
        localStorage.setItem('mydns-profile', boot.you.profile);
      }
      render();
      if (S.status.applied_revision < S.status.revision || S.status.applying) markChanged();
    } catch (err) {
      clear($('#root')).append(h('div', { class: 'center' }, h('div', { class: 'card login' },
        h('h2', null, 'mydns isn\'t answering'), h('p', { class: 'muted' }, err.message),
        btn('Try again', { kind: 'primary', onClick: () => start() }))));
    }
  }

  window.addEventListener('hashchange', () => { if (S.state) render(); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (S.state && S.route.page === 'analytics' && !document.documentElement.dataset.theme) rerender();
  });
  setInterval(async () => {
    if (!S.state || document.hidden) return;
    try {
      S.status = await api('GET', '/status');
      renderStatusLine();
    } catch (err) {
      // the status line keeps its last state
    }
  }, 20000);
  start();
})();
