import { cueIndex } from './frame.mjs'

export function mountEditor(root, { id, base, account, episodes, episodeId, reviewId, feedback, refresh, onError }) {
  const $ = (id) => root.getElementById(id);
  const listeners = new AbortController();
  let disposed = false, atTime, animation;
  const drafts = base + '/drafts';
  const video = $('video'),
    canvas = $('overlay'),
    ctx = canvas.getContext('2d');
  const text = $('text'),
    saveLabel = $('save'),
    cards = [];
  const api = drafts + '/' + encodeURIComponent(id);
  const defaults = { x: 496, y: 1651, size: 100, color: '#6cfaff' };
  const clamp = (n, a, b) => Math.max(a, Math.min(n, b));
  const pad = (n) => String(n).padStart(2, '0');
  const tc = (n) => {
    const ticks = Math.round(n * 10);
    return pad(Math.floor(ticks / 600)) + ':' + ((ticks % 600) / 10).toFixed(1).padStart(4, '0');
  };
  const previous = [],
    future = [];
  let doc,
    active = -1,
    selectedKey,
    drag,
    bounds,
    lastAction = '',
    queued,
    saving;
  let dirty = false,
    lastTime = 0,
    notifyTimer,
    changes = 0;
  const current = () => doc.cues[active];
  const sprites = new Map(),
    pending = new Map();

  async function request(url, method = 'GET', data) {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!r.ok) {
      const detail = await r.json().catch(() => ({}));
      throw Error(detail.error || '操作失败，请检查本地服务');
    }
    return r;
  }
  function notify(msg) {
    $('notice').textContent = msg;
    $('notice').hidden = false;
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => ($('notice').hidden = true), 4200);
  }
  function slider(el, val) {
    el.value = val;
    el.style.setProperty(
      '--fill',
      (100 * (Number(el.value) - Number(el.min))) / (Number(el.max) - Number(el.min) || 1) + '%',
    );
  }
  // An undo step replaces only the edited range. Split and merge swap one cue for two or vice versa.
  function snapshot(at, count, remove) {
    return { at, remove, active, style: { ...doc.style }, cues: structuredClone(doc.cues.slice(at, at + count)) };
  }
  function record(action = '', count = 1, remove = count) {
    const now = Date.now();
    if (!action || action !== lastAction || now - lastTime > 550) {
      previous.push(snapshot(active, count, remove));
      if (previous.length > 70) previous.shift();
    }
    lastAction = action;
    lastTime = now;
    future.length = 0;
  }
  function updated() {
    changes++;
    dirty = true;
    $('undo').disabled = !previous.length;
    $('redo').disabled = !future.length;
    saveLabel.textContent = '保存中…';
    clearTimeout(queued);
    queued = setTimeout(() => persist().catch((e) => notify(e.message)), 350);
    paint();
  }
  async function persist() {
    clearTimeout(queued);
    while (saving) await saving;
    if (!dirty) return;
    const version = changes;
    const payload = { style: doc.style, cues: doc.cues, rev: doc.rev };
    saving = (async () => {
      try {
        const r = await request(api, 'PUT', payload);
        doc.rev = (await r.json()).rev;
        if (version === changes) {
          dirty = false;
          saveLabel.textContent = '已保存到本机';
        }
      } catch (e) {
        saveLabel.textContent = '未保存';
        throw e;
      } finally {
        saving = null;
      }
    })();
    await saving;
    if (dirty) await persist();
  }
  function restore(from, to) {
    if (!from.length) return;
    const state = from.pop();
    const { at, remove, cues } = state;
    to.push(snapshot(at, remove, cues.length));
    doc.style = state.style;
    doc.cues.splice(at, remove, ...cues);
    if (remove !== cues.length) buildList();
    else if (remove) {
      atTime = cueIndex(doc.cues);
      row(at);
    }
    selectCue(state.active, true);
    showStyle();
    updated();
  }
  $('undo').onclick = () => restore(previous, future);
  $('redo').onclick = () => restore(future, previous);
  window.addEventListener(
    'beforeunload',
    (e) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = true;
      }
    },
    { signal: listeners.signal },
  );
  const project = $('owner'), back = $('back');
  $('editor-account').textContent = $('editor-account').title = account;
  $('destination').textContent = '保存到「' + account + '」';
  for (const e of episodes) project.append(new Option(e.title, e.id));
  project.value = episodes.some(e => e.id === episodeId) ? episodeId : '';
  function target(board = false, review = false) {
    const label = board ? '脚本与分镜' : review ? '审片室' : '视频增强与字幕';
    back.lastChild.textContent = label;
    back.setAttribute('aria-label', '返回' + label);
    back.href = board ? '#projects/' + project.value + '/board' : review ? '#review/' + reviewId :
      project.value ? '#captions/' + project.value : '#captions';
  }
  back.append(document.createTextNode(''));
  target(reviewId === 'board' && project.value, feedback.length);
  project.onchange = () => {
    history.replaceState(history.state, '', '#captions/' + (project.value || '_') + '/' + id);
    $('feedback').hidden = true;
    target();
  };
  back.onclick = async (e) => {
    e.preventDefault();
    try {
      await persist();
      location.assign(back.getAttribute('href'));
    } catch (err) {
      notify(err.message);
    }
  };

  function spriteKey(c) {
    return JSON.stringify([doc.style.color, c.text, c.keys.map((k) => [k.lo, k.hi])]);
  }
  function warm(c) {
    if (!c || !c.text.trim()) return;
    const key = spriteKey(c);
    if (pending.has(key) || sprites.has(key)) return;
    // Resize locally as the user drags. All sizes share one set of HUD frames.
    const payload = { cue: c, style: { ...doc.style, size: 100 } };
    const count = c.keys.length + 1;
    const task = request(drafts + '/sprite', 'POST', payload)
      .then(async (res) => {
        const bitmap = await createImageBitmap(await res.blob());
        if (disposed) {
          bitmap.close();
          return;
        }
        sprites.set(key, {
          bitmap,
          width: Number(res.headers.get('X-HUD-Width')),
          height: bitmap.height / count,
        });
        if (sprites.size > 36) {
          const old = sprites.keys().next().value;
          sprites.get(old).bitmap.close();
          sprites.delete(old);
        }
        if (current() && spriteKey(current()) === key) paint();
      })
      .catch((e) => notify(e.message))
      .finally(() => pending.delete(key));
    pending.set(key, task);
  }
  function paint() {
    if (!doc || active < 0) return;
    const c = current(),
      t = video.currentTime,
      style = doc.style;
    $('time').textContent = tc(t) + ' / ' + tc(doc.duration);
    slider($('seek'), t);
    if (!c.text.trim() || t < c.start - 0.001 || t >= c.end) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      bounds = null;
      return;
    }
    const part = sprites.get(spriteKey(c));
    if (!part) {
      if (bounds?.index !== active) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        bounds = null;
      }
      warm(c);
      return;
    }
    const { bitmap, width, height } = part;
    const unit = Math.min(canvas.width, canvas.height) / 1080;
    const s = Math.min(style.size / 100, 1056 / width) * unit;
    const w = Math.round(width * s),
      h = Math.round(height * s);
    const x = clamp(style.x - Math.floor(w / 2), 0, canvas.width - w),
      y = clamp(style.y - Math.floor(h / 2), 0, canvas.height - h);
    bounds = { x, y, w, h, index: active };
    let n = 0;
    for (const k of c.keys) if (k.start <= t + 0.001) n++;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, n * height, bitmap.width, height, x, y, w, h);
    const px = (sec) => x + s * (94 + (width - 188) * clamp((sec - c.start) / (c.end - c.start), 0, 1));
    const line = y + 136 * s;
    function rail(end, color) {
      ctx.beginPath();
      ctx.moveTo(px(c.start), line);
      ctx.lineTo(px(end), line);
      ctx.lineWidth = Math.max(1, Math.round(2 * unit));
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    rail(c.end, '#58688a');
    rail(t, style.color);
    for (const k of c.keys) {
      const lit = t >= k.start,
        r = (lit ? 6 : 4) * s,
        xx = px(k.start);
      ctx.fillStyle = lit ? '#affcff' : '#b4b6e6';
      ctx.beginPath();
      ctx.moveTo(xx - r, line);
      ctx.lineTo(xx, line - r);
      ctx.lineTo(xx + r, line);
      ctx.lineTo(xx, line + r);
      ctx.fill();
    }
  }

  function row(i, building = false) {
    const c = doc.cues[i],
      label = cards[i].lastChild;
    label.replaceChildren();
    const chars = Array.from(c.text);
    let prev = 0;
    for (const k of [...c.keys].sort((a, b) => a.lo - b.lo)) {
      const b = document.createElement('b');
      b.textContent = chars.slice(k.lo, k.hi).join('');
      label.append(chars.slice(prev, k.lo).join(''), b);
      prev = k.hi;
    }
    label.append(chars.slice(prev).join('') || (c.mode === 'intentional_none' ? '本段无字' : !c.text ? '空白字幕' : ''));
    if (!building && $('filter').value) filterLines();
  }
  function filterLines() {
    const query = $('filter').value.trim().toLowerCase();
    let total = 0;
    cards.forEach((card, i) => {
      const show = !query || doc.cues[i].text.toLowerCase().includes(query);
      if (card.hidden === show) card.hidden = !show;
      if (show) total++;
    });
    $('total').textContent = total + ' 句';
  }
  $('filter').oninput = filterLines;
  function buildList() {
    atTime = cueIndex(doc.cues);
    const lines = document.createDocumentFragment();
    cards.length = 0;
    doc.cues.forEach((c, i) => {
      const button = document.createElement('button'),
        time = document.createElement('span');
      button.className = 'line';
      time.textContent = pad(i + 1) + '   ·   ' + tc(c.start);
      button.append(time, document.createElement('div'));
      button.onclick = () => selectCue(i, true);
      lines.append(button);
      cards.push(button);
      row(i, true);
    });
    $('lines').replaceChildren(lines);
    filterLines();
  }
  function selectCue(i, seek = false) {
    i = clamp(i, 0, cards.length - 1);
    if (cards[active]) cards[active].setAttribute('aria-current', 'false');
    active = i;
    lastAction = '';
    selectedKey = null;
    const c = current();
    if (seek) {
      video.pause();
      video.currentTime = Math.min(c.start + 0.09, c.end - 0.001);
    }
    cards[i].setAttribute('aria-current', 'true');
    cards[i].scrollIntoView({ block: 'nearest' });
    $('timing').textContent = tc(c.start) + ' – ' + tc(c.end);
    $('seq').textContent = pad(i + 1);
    text.value = c.text;
    showKeys();
    paint();
    warm(c);
    warm(doc.cues[i + 1]);
    $('prev').disabled = i === 0;
    $('next').disabled = i === cards.length - 1;
    $('merge').disabled = i === cards.length - 1;
  }
  $('silent').onclick = () => {
    const c = current();
    if (c.text.trim()) return;
    record();
    if (c.mode === 'intentional_none') delete c.mode;
    else c.mode = 'intentional_none';
    refreshCue();
  };
  function refreshCue() {
    row(active);
    showKeys();
    updated();
  }
  function showKeys() {
    const c = current();
    $('silent').hidden = !!c.text.trim();
    $('silent').setAttribute('aria-pressed', String(c.mode === 'intentional_none'));
    $('silent').textContent = c.mode === 'intentional_none' ? '撤销本段无字' : '确认本段无字';
    $('length').textContent = c.text.length + ' / 24';
    $('chips').replaceChildren();
    $('mark').disabled = text.selectionStart === text.selectionEnd;
    if (!c.keys.length) $('chips').append('暂无高亮词');
    for (const k of c.keys) {
      const group = document.createElement('span'),
        word = document.createElement('button'),
        del = document.createElement('button');
      group.className = 'chip' + (k === selectedKey ? ' active' : '');
      word.textContent = k.word;
      word.title = '点亮于 ' + k.start.toFixed(2) + ' 秒';
      word.onclick = () => {
        video.pause();
        selectedKey = k;
        lastAction = '';
        video.currentTime = Math.min(c.end - 0.001, k.start + 0.01);
        showKeys();
        paint();
      };
      del.textContent = '×';
      del.title = '取消高亮「' + k.word + '」';
      del.setAttribute('aria-label', del.title);
      del.onclick = () => {
        record();
        c.keys = c.keys.filter((x) => x !== k);
        selectedKey = null;
        refreshCue();
      };
      group.append(word, del);
      $('chips').append(group);
    }
    $('keytime').hidden = !selectedKey;
    if (selectedKey) {
      $('word').textContent = selectedKey.word + ' · 点亮时间';
      const el = $('onset');
      el.min = c.start;
      el.max = c.end - 0.01;
      slider(el, selectedKey.start);
      $('at').value = selectedKey.start.toFixed(2) + ' s';
    }
  }
  $('onset').oninput = (e) => {
    record('onset' + selectedKey.lo);
    selectedKey.start = Number(e.target.value);
    current().keys.sort((a, b) => a.start - b.start);
    video.currentTime = selectedKey.start;
    showKeys();
    updated();
  };
  function onSelect() {
    $('mark').disabled = !text.value.slice(text.selectionStart, text.selectionEnd).trim();
  }
  text.onselect = onSelect;
  text.onkeyup = onSelect;
  text.onmouseup = onSelect;
  text.onfocus = () => video.pause();
  $('mark').onmousedown = (e) => e.preventDefault();
  $('mark').onclick = () => {
    const c = current(),
      picked = text.value.slice(text.selectionStart, text.selectionEnd);
    const word = picked.trim();
    if (!word) return;
    const lo = Array.from(
      text.value.slice(0, text.selectionStart) + picked.slice(0, picked.indexOf(word)),
    ).length;
    const hi = lo + Array.from(word).length;
    const kept = c.keys.filter((k) => k.hi <= lo || k.lo >= hi);
    if (kept.length >= 12) {
      notify('每句最多 12 个高亮');
      return;
    }
    record();
    const start = c.start + ((c.end - c.start) * lo) / Array.from(c.text).length;
    selectedKey = { word, lo, hi, start: Math.round(start * 1000) / 1000 };
    c.keys = [...kept, selectedKey].sort((a, b) => a.start - b.start);
    video.pause();
    video.currentTime = Math.min(c.end - 0.001, start + 0.06);
    text.setSelectionRange(text.selectionEnd, text.selectionEnd);
    refreshCue();
  };
  text.onpaste = (event) => {
    const pasted = event.clipboardData?.getData('text/plain');
    if (
      pasted &&
      (pasted.length + text.value.length - (text.selectionEnd - text.selectionStart) > text.maxLength ||
        /[\r\n]/.test(pasted))
    ) {
      event.preventDefault();
      notify(doc.manual ? '请每次粘贴一句，超过 24 字可在换句处先分句' : '请每次粘贴一句，最多 24 字');
    }
  };
  text.oninput = (e) => {
    if (e.isComposing) return;
    const c = current();
    if (video.currentTime < c.start || video.currentTime >= c.end) video.currentTime = c.start;
    const value = text.value.replace(/[\r\n]+/g, '');
    if (text.value !== value) text.value = value;
    if (value === c.text) return;
    record('text' + active);
    const before = Array.from(c.text),
      after = Array.from(value);
    let a = 0,
      b = 0;
    while (a < Math.min(before.length, after.length) && before[a] === after[a]) a++;
    while (
      b < Math.min(before.length, after.length) - a &&
      before[before.length - 1 - b] === after[after.length - 1 - b]
    )
      b++;
    const diff = after.length - before.length,
      stop = before.length - b;
    // Preserve highlights outside the edit and correct typos inside a highlighted word.
    c.keys = c.keys.filter((k) => {
      if (k.hi <= a) return true;
      if (k.lo >= stop) {
        k.lo += diff;
        k.hi += diff;
        return true;
      }
      if (k.lo <= a && k.hi >= stop) {
        k.hi += diff;
        k.word = after.slice(k.lo, k.hi).join('');
        return !!k.word.trim();
      }
      return false;
    });
    delete c.mode;
    c.text = value;
    selectedKey = null;
    refreshCue();
  };
  text.oncompositionend = () => text.oninput({ isComposing: false });
  $('revert').onclick = () => {
    record();
    doc.cues[active] = doc.manual
      ? { start: current().start, end: current().end, text: '', keys: [] }
      : structuredClone(doc.original[active]);
    atTime = cueIndex(doc.cues);
    row(active);
    selectCue(active, true);
    updated();
  };

  function rebuildAt(index) {
    $('filter').value = '';
    buildList();
    selectCue(index, true);
    updated();
    text.focus({ preventScroll: true });
  }
  $('split').onclick = () => {
    if (!doc.manual) return;
    video.pause();
    const cue = current(),
      at = Math.round(video.currentTime * 1000) / 1000;
    if (at - cue.start < 0.2 - 1e-8 || cue.end - at < 0.2 - 1e-8)
      return notify('请在本句中间分句，两侧至少各留 0.2 秒');
    if (doc.cues.length >= 2000) return notify('手动分句最多 2000 句');
    record('', 1, 2);
    const next = { start: at, end: cue.end, text: '', keys: [] };
    cue.end = at;
    for (const k of cue.keys) k.start = Math.min(k.start, at - 0.01);
    doc.cues.splice(active + 1, 0, next);
    rebuildAt(active + 1);
  };
  $('merge').onclick = () => {
    const cue = current(),
      next = doc.cues[active + 1];
    if (!doc.manual || !next) return;
    if (cue.text.length + next.text.length > text.maxLength || cue.keys.length + next.keys.length > 12)
      return notify('合并后会超出每句 24 字或 12 个高亮的限制，请先精简');
    record('', 2, 1);
    const offset = Array.from(cue.text).length;
    cue.keys.push(...next.keys.map((k) => ({ ...k, lo: k.lo + offset, hi: k.hi + offset })));
    delete cue.mode;
    cue.text += next.text;
    cue.end = next.end;
    doc.cues.splice(active + 1, 1);
    rebuildAt(active);
  };

  function showStyle() {
    const s = doc.style;
    (root.host || document.documentElement).style.setProperty('--tint', s.color);
    $('color').value = s.color;
    for (const k of ['x', 'y', 'size']) {
      slider($(k), s[k]);
      $('o' + k).value = s[k] + (k === 'size' ? '%' : '');
    }
    root
      .querySelectorAll('[data-color]')
      .forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.color === s.color)));
  }
  function adjust(data, action = '') {
    record(action, 0);
    Object.assign(doc.style, data);
    showStyle();
    updated();
  }
  for (const k of ['x', 'y', 'size']) $(k).oninput = (e) => adjust({ [k]: Number(e.target.value) }, k);
  root
    .querySelectorAll('[data-color]')
    .forEach((el) => (el.onclick = () => adjust({ color: el.dataset.color })));
  let nextColor;
  $('color').oninput = (e) => {
    const color = e.target.value;
    clearTimeout(nextColor);
    nextColor = setTimeout(() => adjust({ color }, 'color'), 55);
  };
  $('color').onchange = (e) => {
    clearTimeout(nextColor);
    if (doc.style.color !== e.target.value) adjust({ color: e.target.value }, 'color');
  };
  $('reset').onclick = () => adjust(defaults);
  function point(e) {
    const d = canvas.getBoundingClientRect();
    return {
      x: (canvas.width * (e.clientX - d.left)) / d.width,
      y: (canvas.height * (e.clientY - d.top)) / d.height,
    };
  }
  function over(p) {
    return (
      bounds && p.x >= bounds.x && p.x <= bounds.x + bounds.w && p.y >= bounds.y && p.y <= bounds.y + bounds.h
    );
  }
  canvas.onpointerdown = (e) => {
    const p = point(e);
    if (!over(p)) {
      toggle();
      return;
    }
    video.pause();
    canvas.setPointerCapture(e.pointerId);
    lastAction = '';
    drag = { dx: p.x - bounds.x - Math.floor(bounds.w / 2), dy: p.y - bounds.y - Math.floor(bounds.h / 2) };
  };
  canvas.onpointermove = (e) => {
    const p = point(e);
    canvas.style.cursor = drag ? 'grabbing' : over(p) ? 'grab' : 'pointer';
    if (!drag) return;
    adjust(
      {
        x: clamp(Math.round(p.x - drag.dx), 0, canvas.width),
        y: clamp(Math.round(p.y - drag.dy), 0, canvas.height),
      },
      'drag',
    );
  };
  canvas.onlostpointercapture = () => {
    drag = null;
  };
  function toggle() {
    if (video.paused) video.play().catch(() => notify('无法播放，请检查底片'));
    else video.pause();
  }
  $('play').onclick = toggle;
  $('prev').onclick = () => selectCue(active - 1, true);
  $('next').onclick = () => selectCue(active + 1, true);
  $('mute').onclick = () => {
    video.muted = !video.muted;
    $('mute').classList.toggle('muted', video.muted);
  };
  $('seek').oninput = (e) => {
    video.currentTime = Number(e.target.value);
    track();
  };
  function track() {
    if (!doc) return;
    const t = video.currentTime;
    const i = atTime(t);
    if (i >= 0 && i !== active) return selectCue(i);
    paint();
  }
  function playing() {
    if (disposed || video.paused) return;
    track();
    animation = requestAnimationFrame(playing);
  }
  video.onseeked = track;
  video.onplay = video.onpause = () => {
    cancelAnimationFrame(animation);
    $('play').querySelector('use').setAttribute('href', video.paused ? '#i-play' : '#i-pause');
    if (!video.paused) playing();
  };
  document.addEventListener(
    'keydown',
    (e) => {
      if (!doc || $('result').open || e.composedPath()[0]?.matches?.('input,textarea,select')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        toggle();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        $(e.shiftKey ? 'redo' : 'undo').click();
      }
    },
    { signal: listeners.signal },
  );
  $('result').oncancel = (e) => {
    if ($('close').hidden) e.preventDefault();
  };
  $('close').onclick = () => $('result').close();
  $('export').onclick = async () => {
    const empty = doc.cues.findIndex((c) => !c.text.trim() && c.mode !== 'intentional_none');
    if (empty >= 0) {
      selectCue(empty, true);
      notify('请补全这条空白字幕或确认本段无字');
      text.focus();
      return;
    }
    video.pause();
    $('export').disabled = true;
    $('bar').hidden = false;
    $('bar').value = 0;
    $('title').textContent = '正在合成 HUD 字幕';
    $('report').textContent = '复用本地底片，保留原声';
    $('links').replaceChildren();
    $('close').hidden = true;
    $('result').showModal();
    try {
      await persist();
      const { token } = await (
        await request(api + '/export', 'POST', { rev: doc.rev, episode: project.value })
      ).json();
      const url = drafts + '/export/' + token;
      while (true) {
        await new Promise((r) => setTimeout(r, 600));
        const st = await (await request(url)).json();
        if (st.status === 'error') throw Error(st.error);
        $('bar').value = st.percent;
        if (st.status !== 'done') continue;
        $('title').textContent = '导出完成';
        $('report').textContent = st.episode
          ? '成片已保存到制作项目，可以进入审片室。'
          : '已保存到工作台的「视频增强与字幕 → 导出记录」。';
        await refresh();
        const link = (label, href, download) => {
          const a = document.createElement('a');
          a.textContent = label;
          a.href = href;
          if (download) a.download = download;
          $('links').append(a);
        };
        if (st.episode) link('进入审片室', '#review/' + st.version);
        else link('查看导出记录', '#captions');
        for (const [ext, label] of [['mp4', '成片 MP4'], ['srt', '字幕 SRT'], ['csv', '关键词 CSV']])
          link(label, url + '/' + ext, st.name + '.' + ext);
        break;
      }
    } catch (e) {
      $('title').textContent = '导出未完成';
      $('report').textContent = e.message;
    } finally {
      $('bar').hidden = true;
      $('close').hidden = false;
      $('export').disabled = false;
    }
  };
  function showFeedback(notes) {
    if (!notes?.length) return;
    $('feedback').hidden = false;
    for (const note of notes) {
      const button = document.createElement('button');
      const timestamp = document.createElement('span');
      timestamp.textContent = tc(note.time);
      button.append(timestamp, note.text);
      button.onclick = () => {
        video.pause();
        video.currentTime = clamp(note.time, 0, Math.max(0, doc.duration - 0.001));
        track();
      };
      $('feedback-list').append(button);
    }
    $('feedback-list').firstElementChild.click();
  }
  async function init() {
    doc = await (await request(api)).json();
    if (disposed) return;
    canvas.width = doc.width;
    canvas.height = doc.height;
    defaults.x = Math.round((496 * doc.width) / 1080);
    defaults.y = Math.round((1651 * doc.height) / 1920);
    $('screen').style.aspectRatio = doc.width + '/' + doc.height;
    $('screen').style.width = 'min(100cqw, ' + (100 * doc.width) / doc.height + 'cqh)';
    $('x').max = doc.width;
    $('y').max = doc.height;
    $('resolution').textContent = doc.width + ' × ' + doc.height;
    $('filename').textContent = doc.name;
    if (!doc.cues.length) throw Error('没有识别到字幕');
    $('seek').max = doc.duration;
    video.src = api + '/video';
    video.onerror = () => notify('高清底片无法读取');
    buildList();
    showStyle();
    selectCue(0, true);
    $('manual').hidden = !doc.manual;
    if (doc.manual) {
      $('revert').textContent = '清空本句';
      text.placeholder = '填写本句字幕，最多 24 字';
    }
    showFeedback(feedback);
    text.disabled = false;
    saveLabel.textContent = '已保存到本机';
    $('export').disabled = false;
  }
  init().catch((e) => {
    saveLabel.textContent = '读取失败';
    notify(e.message);
  });

  return () => {
    disposed = true;
    cancelAnimationFrame(animation);
    listeners.abort();
    video.pause();
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    clearTimeout(queued);
    clearTimeout(nextColor);
    clearTimeout(notifyTimer);
    if (dirty) persist().catch(onError);
    for (const { bitmap } of sprites.values()) bitmap.close();
    sprites.clear();
  };
}
