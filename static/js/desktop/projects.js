/* ShellMan: Project Workspaces.
 * Save a working set once (a server plus a list of windows: File Manager, Code workspace, terminals, log tails, each with a
 * folder or file picked from the server) and open all of it with one click, tiled side by side.
 * Production, Staging and other workspaces use different colours so a window is never mistaken for the wrong environment.
 * Server side: routes/projects.py, models/project_workspace.py.
 */
(function () {
  'use strict';
  if (window.ProjectWorkspaces) return;

  const ENV = {
    production: { label: 'Production', color: '#ef4444' },
    staging: { label: 'Staging', color: '#f59e0b' },
    development: { label: 'Development', color: '#22c55e' },
    custom: { label: 'Custom', color: '#38bdf8' },
  };
  // window kinds a workspace can hold; `max` mirrors routes/projects.py
  const KINDS = {
    files: { label: 'File Manager', pick: 'folder', max: 1 },
    code: { label: 'Code workspace', pick: 'folder', max: 1 },
    terminal: { label: 'Terminal', pick: 'folder', max: 4 },
    logs: { label: 'Log file', pick: 'file', max: 4 },
  };
  const PLACES = ['~', '/home', '/etc', '/opt', '/tmp', '/'];
  const base = (p) => String(p || '').replace(/\/+$/, '').split('/').pop() || '/';
  const PENDING = 'shellman_launch_project';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'success'); };
  const jfetch = async (url, opt) => {
    const r = await fetch(url, opt);
    let j = {}; try { j = await r.json(); } catch (_) {}
    return j;
  };
  const sendJson = (url, method, body) => jfetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ── opening a workspace ────────────────────────────────────────────────────
  const opened = new Map();      // workspace id -> { files, term, logs } window ids

  const winOf = (id) => (id && window.WindowManager ? WindowManager.windows.get(id) : null);
  const reveal = (w) => { if (w.isMinimized) WindowManager.restoreWindow(w.id); WindowManager.focusWindow(w.id); };

  function setGeometry(w, x, y, width, height) {
    if (!w || !w.el) return;
    w.isMaximized = false; w.snapState = null; w.restoreRect = null;
    w.el.classList.remove('maximized', 'snapped', 'snapped-left', 'snapped-right');
    Object.assign(w.el.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px`, width: `${Math.round(width)}px`, height: `${Math.round(height)}px` });
    if (typeof w.onResize === 'function') setTimeout(() => w.onResize(Math.round(width), Math.round(height)), 60);
  }

  function tint(w, ws) {
    if (!w || !w.el) return;
    const el = w.el;
    el.classList.add('ws-tinted');
    el.style.setProperty('--ws-color', ws.color);
    el.dataset.wsId = String(ws.id);
    const left = el.querySelector('.window-title-left');
    if (left) {
      let chip = left.querySelector('.ws-chip');
      if (!chip) { chip = document.createElement('span'); chip.className = 'ws-chip'; left.appendChild(chip); }
      chip.textContent = `${ws.name} · ${(ENV[ws.env] || ENV.custom).label}`;
    }
  }

  // equal tiles; three windows get one tall tile on the left and two stacked on the right
  function tile(wins) {
    const box = WindowManager.container.getBoundingClientRect();
    const gap = 8, reserve = 78;                       // keep clear of the dock
    const W = box.width, H = Math.max(260, box.height - reserve);
    const n = wins.length;
    if (n === 3) {
      const half = (W - gap * 3) / 2, h2 = (H - gap * 3) / 2;
      setGeometry(wins[0], gap, gap, half, H - gap * 2);
      setGeometry(wins[1], gap * 2 + half, gap, half, h2);
      setGeometry(wins[2], gap * 2 + half, gap * 2 + h2, half, h2);
      return;
    }
    const cols = n <= 2 ? n : Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const cw = (W - gap * (cols + 1)) / cols, ch = (H - gap * (rows + 1)) / rows;
    wins.forEach((w, i) => setGeometry(w, gap + (i % cols) * (cw + gap), gap + Math.floor(i / cols) * (ch + gap), cw, ch));
  }

  function run(ws) {
    const apps = window.DesktopApps;
    const prev = opened.get(ws.id) || [];
    const items = ws.items || [];
    let termNo = 0;
    const wins = items.map((it, i) => {
      const live = winOf(prev[i]);
      if (live) {
        reveal(live);
        if (it.type === 'files' && typeof live.openDirectory === 'function') live.openDirectory(it.path);
        return live;
      }
      if (it.type === 'files') return apps.launch('files', { path: it.path });
      if (it.type === 'code') return apps.launch('code', { root: it.path, isDir: true, path: it.path });
      if (it.type === 'logs') return apps.launch('terminal', { separateWindow: true, title: `Logs: ${base(it.path)}`, command: `tail -n 60 -F '${it.path}'` });
      termNo += 1;
      return apps.launch('terminal', { separateWindow: true, path: it.path, title: termNo === 1 ? ws.name : `${ws.name} ${termNo}` });
    });
    opened.set(ws.id, wins.map((w) => w && w.id));
    setTimeout(() => {
      const ok = wins.filter(Boolean);
      tile(ok);
      ok.forEach((w) => tint(w, ws));
      const t = wins.find((w, i) => w && items[i].type === 'terminal') || ok[ok.length - 1];
      if (t) WindowManager.focusWindow(t.id);
    }, 250);
  }

  async function launchById(id) {
    const r = await jfetch('/api/project-workspaces');
    const ws = (r.workspaces || []).find((w) => w.id === id);
    if (!ws) { toast('That workspace no longer exists.', 'warning'); return; }
    open(ws);
  }

  function open(ws) {
    const apps = window.DesktopApps;
    if (ws.server_id !== apps.serverId) {
      // The desktop works on one server at a time: switch to the workspace's server, then open it.
      try { sessionStorage.setItem(PENDING, String(ws.id)); } catch (_) {}
      location.href = `/?server_id=${ws.server_id}`;
      return;
    }
    run(ws);
  }

  // finish a launch that needed a server switch
  try {
    const pending = sessionStorage.getItem(PENDING);
    if (pending) {
      sessionStorage.removeItem(PENDING);
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        if (window.DesktopApps && DesktopApps.serverId && window.WindowManager && WindowManager.container) {
          clearInterval(t); launchById(parseInt(pending, 10));
        } else if (tries > 50) clearInterval(t);
      }, 200);
    }
  } catch (_) {}

  // ── the manager window ─────────────────────────────────────────────────────
  DesktopAppsController.prototype.launchProjects = function () {
    const self = this;
    const id = 'proj_' + Date.now();
    return WindowManager.createWindow({
      appId: 'projects',
      title: 'Project Workspaces',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="8" height="18" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>',
      width: 820, height: 560, minWidth: 360, minHeight: 320,
      contentHtml: `<div id="${id}" style="height:100%; display:flex; flex-direction:column; background:var(--bg-canvas); color:var(--text-primary); min-height:0;"></div>`,
      onInit: (bodyEl) => {
        const root = bodyEl.querySelector(`#${id}`);
        let workspaces = [], servers = [];
        const serverName = (sid) => (servers.find((s) => s.id === sid) || {}).name || `Server ${sid}`;

        const load = async () => {
          const [w, s] = await Promise.all([jfetch('/api/project-workspaces'), jfetch('/api/servers/list')]);
          workspaces = w.workspaces || []; servers = s.servers || [];
          showList();
        };

        function showList() {
          root.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap; padding:.7rem 1rem; border-bottom:1px solid var(--sm-line-strong); background:var(--bg-system); flex:0 0 auto;">
              <div>
                <div style="font-weight:700; font-size:.88rem;">Project Workspaces</div>
                <div style="font-size:.72rem; color:var(--text-muted);">One click opens the folder, a terminal and the logs side by side.</div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" data-act="new">New workspace</button>
            </div>
            <div style="flex:1 1 auto; min-height:0; overflow:auto; padding:1rem;">
              ${workspaces.length ? `<div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:.8rem;">${workspaces.map(card).join('')}</div>`
                : `<div style="text-align:center; padding:3rem 1rem; color:var(--text-muted); font-size:.82rem;">No workspaces yet.<br>Save one for each site or app you work on: pick its folder, a terminal and the log files, and open them all with one click.</div>`}
            </div>`;
        }

        function card(ws) {
          const env = ENV[ws.env] || ENV.custom;
          return `<div data-id="${ws.id}" style="border:1px solid var(--sm-line-strong); border-left:4px solid ${esc(ws.color)}; border-radius:8px; padding:.75rem .85rem; background:var(--bg-surface, var(--bg-system)); display:flex; flex-direction:column; gap:.45rem; min-width:0;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem;">
              <span style="font-weight:700; font-size:.86rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(ws.name)}</span>
              <span style="font-size:.62rem; font-weight:700; letter-spacing:.04em; text-transform:uppercase; padding:2px 7px; border-radius:999px; color:${esc(ws.color)}; border:1px solid ${esc(ws.color)}; white-space:nowrap;">${esc(env.label)}</span>
            </div>
            <div style="font-size:.72rem; color:var(--text-muted);">${esc(serverName(ws.server_id))}</div>
            <div style="font-family:var(--font-mono); font-size:.7rem; color:var(--text-secondary); line-height:1.55; overflow-wrap:anywhere;">
              ${(ws.items || []).map((it) => `${esc(KINDS[it.type].label)}: ${esc(it.path)}`).join('<br>')}
            </div>
            <div style="display:flex; gap:.4rem; flex-wrap:wrap; margin-top:.2rem;">
              <button type="button" class="btn btn-primary btn-sm" data-act="launch">Launch</button>
              <button type="button" class="btn btn-secondary btn-sm" data-act="edit">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm" data-act="delete" style="color:var(--c-bad);">Delete</button>
            </div>
          </div>`;
        }

        function showForm(ws) {
          const isEdit = !!ws;
          const cur = ws || { name: '', server_id: self.serverId || (servers[0] && servers[0].id), env: 'production', color: ENV.production.color,
            items: [{ type: 'files', path: '' }, { type: 'terminal', path: '' }] };
          let items = cur.items.map((it) => ({ type: it.type, path: it.path }));
          let colorTouched = isEdit && cur.color !== (ENV[cur.env] || ENV.custom).color;
          const lbl = 'font-size:.72rem; color:var(--text-muted); margin-bottom:.25rem; display:block;';
          root.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; padding:.7rem 1rem; border-bottom:1px solid var(--sm-line-strong); background:var(--bg-system); flex:0 0 auto;">
              <span style="font-weight:700; font-size:.88rem;">${isEdit ? 'Edit workspace' : 'New workspace'}</span>
              <button type="button" class="btn btn-ghost btn-sm" data-act="back">Back</button>
            </div>
            <div style="flex:1 1 auto; min-height:0; overflow:auto; padding:1rem;">
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:.8rem; max-width:760px;">
                <div><label style="${lbl}">Name</label><input class="form-control" id="pwName" maxlength="60" value="${esc(cur.name)}" placeholder="Website" style="width:100%;"></div>
                <div><label style="${lbl}">Server</label>
                  <select class="form-control" id="pwServer" style="width:100%;">${servers.map((sv) => `<option value="${sv.id}" ${sv.id === cur.server_id ? 'selected' : ''}>${esc(sv.name)}</option>`).join('')}</select></div>
                <div><label style="${lbl}">Environment</label>
                  <select class="form-control" id="pwEnv" style="width:100%;">${Object.keys(ENV).map((k) => `<option value="${k}" ${k === cur.env ? 'selected' : ''}>${ENV[k].label}</option>`).join('')}</select></div>
                <div><label style="${lbl}">Window colour</label>
                  <input type="color" id="pwColor" value="${esc(cur.color)}" style="width:64px; height:32px; padding:0; border:1px solid var(--sm-line-strong); border-radius:6px; background:transparent; cursor:pointer;"></div>
              </div>
              <div style="margin-top:1rem; max-width:760px;">
                <label style="${lbl}">Windows to open (pick each folder or file from the server)</label>
                <div id="pwItems" style="display:flex; flex-direction:column; gap:.5rem;"></div>
                <div id="pwAdd" style="display:flex; gap:.4rem; flex-wrap:wrap; margin-top:.6rem;"></div>
              </div>
              <div id="pwErr" style="display:none; color:var(--c-bad); font-size:.75rem; margin-top:.7rem;"></div>
              <div style="display:flex; gap:.5rem; margin-top:1rem;">
                <button type="button" class="btn btn-primary btn-sm" data-act="save">${isEdit ? 'Save changes' : 'Save workspace'}</button>
                <button type="button" class="btn btn-ghost btn-sm" data-act="back">Cancel</button>
              </div>
            </div>`;
          const q = (sel) => root.querySelector(sel);
          const count = (k) => items.filter((it) => it.type === k).length;

          const drawItems = () => {
            q('#pwItems').innerHTML = items.map((it, i) => `
              <div data-i="${i}" style="display:flex; align-items:center; gap:.4rem; flex-wrap:wrap;">
                <span style="flex:0 0 112px; font-size:.74rem; font-weight:600;">${esc(KINDS[it.type].label)}</span>
                <input class="form-control" data-path value="${esc(it.path)}" placeholder="${KINDS[it.type].pick === 'file' ? 'Pick a log file' : 'Pick a folder'}" style="flex:1 1 180px; min-width:0; font-family:var(--font-mono); font-size:.76rem;">
                <button type="button" class="btn btn-secondary btn-xs" data-browse>Browse</button>
                <button type="button" class="btn btn-ghost btn-xs" data-remove style="color:var(--c-bad);" title="Remove this window">Remove</button>
              </div>`).join('') || '<div style="font-size:.74rem; color:var(--text-muted);">No windows yet. Add one below.</div>';
            q('#pwAdd').innerHTML = Object.keys(KINDS).map((k) => `<button type="button" class="btn btn-ghost btn-xs" data-add="${k}" ${count(k) >= KINDS[k].max ? 'disabled' : ''}>+ ${esc(KINDS[k].label)}</button>`).join('');
          };
          const sync = () => q('#pwItems').querySelectorAll('[data-i]').forEach((row) => { items[+row.dataset.i].path = row.querySelector('[data-path]').value.trim(); });
          drawItems();

          q('#pwEnv').onchange = () => { if (!colorTouched) q('#pwColor').value = ENV[q('#pwEnv').value].color; };
          q('#pwColor').oninput = () => { colorTouched = true; };
          q('#pwAdd').onclick = (ev) => {
            const b = ev.target.closest('[data-add]'); if (!b) return;
            sync(); items.push({ type: b.dataset.add, path: '' }); drawItems();
          };
          q('#pwItems').onclick = (ev) => {
            const row = ev.target.closest('[data-i]'); if (!row) return;
            const it = items[+row.dataset.i];
            if (ev.target.closest('[data-remove]')) { sync(); items.splice(+row.dataset.i, 1); drawItems(); return; }
            if (ev.target.closest('[data-browse]')) {
              const input = row.querySelector('[data-path]');
              self.showDirectoryPicker({
                serverId: parseInt(q('#pwServer').value, 10),
                initialPath: input.value.trim() || '~',
                selectFiles: KINDS[it.type].pick === 'file',
                title: KINDS[it.type].pick === 'file' ? 'Pick the log file' : `Pick the folder for ${KINDS[it.type].label}`,
                places: PLACES,
                onSelect: (path) => { input.value = path; it.path = path; },
              });
            }
          };
          // a path picked for one server means nothing on another: clear them when the server changes
          q('#pwServer').onchange = () => { sync(); items.forEach((it) => { it.path = ''; }); drawItems(); };

          root.querySelector('[data-act=save]').onclick = async (ev) => {
            sync();
            const body = { name: q('#pwName').value, server_id: parseInt(q('#pwServer').value, 10), env: q('#pwEnv').value, color: q('#pwColor').value, items };
            const showErr = (m) => { const e = q('#pwErr'); e.textContent = m; e.style.display = 'block'; };
            if (items.some((it) => !it.path)) return showErr('Pick a folder or file for every window, or remove the empty ones.');
            ev.target.disabled = true;
            const r = isEdit ? await sendJson(`/api/project-workspaces/${ws.id}`, 'PUT', body) : await sendJson('/api/project-workspaces', 'POST', body);
            ev.target.disabled = false;
            if (!r.success) return showErr(r.error || 'Could not save.');
            toast(isEdit ? 'Workspace updated' : 'Workspace saved');
            load();
          };
        }

        root.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          const cardEl = btn.closest('[data-id]');
          const ws = cardEl ? workspaces.find((w) => w.id === parseInt(cardEl.dataset.id, 10)) : null;
          if (act === 'new') showForm(null);
          else if (act === 'back') showList();
          else if (act === 'edit' && ws) showForm(ws);
          else if (act === 'launch' && ws) open(ws);
          else if (act === 'delete' && ws) {
            const ok = await DesktopModal.confirm({ title: 'Delete workspace', message: `Delete the workspace "${ws.name}"? Your files and servers are not touched.`, confirmText: 'Delete', confirmClass: 'btn-danger' });
            if (!ok) return;
            await jfetch(`/api/project-workspaces/${ws.id}`, { method: 'DELETE' });
            toast('Workspace deleted', 'info');
            load();
          }
        });

        load();
      },
    });
  };

  window.ProjectWorkspaces = { open, launchById };
})();
