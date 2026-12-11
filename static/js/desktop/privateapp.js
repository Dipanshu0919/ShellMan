/* Open Private App: an SSH tunnel to localhost:PORT on the server. Nothing is opened to the internet on the server.
 * The "Close" buttons live in a small pill beside the dock, so a tunnel can be closed without opening this app. */
(function () {
  'use strict';
  if (window.ShellmanTunnels) return;
  const { esc, api, copy, toast } = window.SMUI;
  const role = () => (window.DesktopConfig && window.DesktopConfig.userRole) || 'admin';
  let tunnels = [], ttl = [1, 4, 12, 24], pill = null, timer = null;
  const subs = new Set();

  const left = (t) => {
    const s = Math.max(0, Math.round(t.expires - Date.now() / 1000));
    return s >= 3600 ? Math.floor(s / 3600) + ' h ' + Math.floor((s % 3600) / 60) + ' min' : Math.max(1, Math.floor(s / 60)) + ' min';
  };
  const size = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const name = (t) => t.label || ('localhost:' + t.remote_port);

  async function refresh() {
    if (role() === 'viewer') return;
    const r = await api('/api/tunnels');
    if (!r.success) return;
    tunnels = r.tunnels || []; ttl = r.ttl || ttl;
    paint(); subs.forEach(fn => { try { fn(); } catch (_) {} });
    schedule();
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, tunnels.length ? 10000 : 60000); }

  async function close(id) {
    const r = await api(`/api/tunnels/${id}/close`, 'POST');
    if (!r.success) toast(r.error || 'Could not close the tunnel', 'error'); else toast('Tunnel closed', 'info');
    refresh();
  }
  function open(t) { window.open(t.url, '_blank', 'noopener'); }

  // ── the pill beside the dock ───────────────────────────────────────────────
  function place() {
    if (!pill) return;
    const dock = document.getElementById('desktopDock'), wrap = document.getElementById('dockWrapper');
    const w = pill.offsetWidth, h = pill.offsetHeight || 36;
    const r = dock ? dock.getBoundingClientRect() : null;
    let x, y;
    if (!r || !r.width || (wrap && wrap.classList.contains('dock-hidden'))) { x = 12; y = window.innerHeight - h - 14; }
    else if (r.left >= w + 70) { x = r.left - w - 12; y = r.top + (r.height - h) / 2; }       // left of the dock (the bell sits at the far left)
    else { x = 12; y = r.top - h - 8; }
    pill.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
  }
  function paint() {
    if (!tunnels.length) { if (pill) { pill.remove(); pill = null; } return; }
    if (!pill) {
      pill = document.createElement('div'); pill.className = 'pa-pill'; pill.setAttribute('role', 'group'); pill.setAttribute('aria-label', 'Open tunnels');
      document.body.appendChild(pill);
      pill.addEventListener('click', (e) => {
        const c = e.target.closest('[data-close]'); if (c) { close(c.dataset.close); return; }
        const o = e.target.closest('[data-open]'); if (o) { const t = tunnels.find(x => x.id === o.dataset.open); if (t) open(t); return; }
        if (e.target.closest('[data-manage]')) DesktopApps.launch('privateapp');
      });
      window.addEventListener('resize', place);
      setInterval(place, 2000);
    }
    const show = tunnels.slice(0, 3);
    pill.innerHTML = '<button type="button" class="pa-ico" data-manage title="Private apps: open the manager"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 12h6m4 0h6"/><circle cx="12" cy="12" r="2"/></svg></button>' +
      show.map(t => `<span class="pa-chip" title="${esc(t.server)} · localhost:${t.remote_port} → ${esc(t.url)} · ${esc(left(t))} left"><button type="button" class="pa-open" data-open="${esc(t.id)}">${esc(name(t))}</button><button type="button" class="pa-x" data-close="${esc(t.id)}" aria-label="Close tunnel ${esc(name(t))}">&times;</button></span>`).join('') +
      (tunnels.length > 3 ? `<button type="button" class="pa-more" data-manage>+${tunnels.length - 3}</button>` : '');
    place();
  }

  const css = document.createElement('style');
  css.textContent = '.pa-pill{position:fixed;left:0;top:0;width:fit-content;max-width:calc(100vw - 24px);z-index:8991;display:flex;align-items:center;gap:6px;padding:4px 6px 4px 4px;border-radius:999px;background:rgba(var(--inset-rgb,15,23,42),.8);border:1px solid rgba(var(--wash,255,255,255),.14);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px)}' +
    '.pa-ico{width:26px;height:26px;border-radius:50%;border:0;background:var(--sm-accent,#38bdf8);color:#04121f;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}' +
    '.pa-chip{display:inline-flex;align-items:center;border-radius:999px;background:rgba(var(--wash,255,255,255),.08);overflow:hidden}' +
    '.pa-open{border:0;background:transparent;color:var(--text-primary);font:600 .72rem var(--font-main,inherit);padding:5px 4px 5px 10px;cursor:pointer;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.pa-open:hover{text-decoration:underline}' +
    '.pa-x{border:0;background:transparent;color:var(--text-muted);font-size:1rem;line-height:1;width:26px;height:26px;cursor:pointer;padding:0}' +
    '.pa-x:hover{color:var(--c-bad);background:rgba(var(--wash,255,255,255),.1)}' +
    '.pa-more{border:0;background:transparent;color:var(--text-muted);font:600 .72rem var(--font-mono,monospace);cursor:pointer}';
  document.head.appendChild(css);

  window.ShellmanTunnels = { refresh, close, open, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }, list: () => tunnels, ttl: () => ttl };
  window.addEventListener('load', () => setTimeout(refresh, 1200));

  // ── the app window ─────────────────────────────────────────────────────────
  DesktopAppsController.prototype.launchPrivateApp = function (params = {}) {
    const self = this;
    let off = null;
    const win = WindowManager.createWindow({
      onClose: () => { if (off) off(); },
      appId: 'privateapp', multiInstance: false, title: `Open Private App - ${this.serverName}`,
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
      width: 900, height: 640, minWidth: 420, minHeight: 360,
      contentHtml: `<div class="fx-app"><div class="fx-root">
        <div class="fx-card">
          <div class="fx-title">Open a private app on ${esc(this.serverName)}</div>
          <div class="fx-desc">An app on the server that only listens on <b>localhost</b> (a dev server on port 3000, an admin panel, a database UI). ShellMan opens an SSH tunnel to it. You do not open any public port on the server.</div>
          <div class="fx-row" style="margin-top:1.1rem">
            <div class="fx-field"><label for="paPort">Port on the server</label><input class="form-control" id="paPort" inputmode="numeric" maxlength="5" placeholder="3000" style="width:140px"></div>
            <div class="fx-field"><label for="paLabel">Name (optional)</label><input class="form-control" id="paLabel" maxlength="60" placeholder="Dev app" style="width:190px"></div>
            <div class="fx-field"><label for="paHours">Close automatically after</label><select class="form-control" id="paHours" style="width:140px"></select></div>
            <button class="btn btn-primary" id="paGo">Open tunnel</button>
          </div>
          <div class="fx-desc" id="paMsg" style="margin-top:.8rem;min-height:1.2em"></div>
        </div>
        <div class="fx-card" id="paFound" hidden>
          <div class="fx-title">Found on this server <span class="fx-muted" style="font-weight:400;font-size:.76rem">listening on localhost only</span></div>
          <div class="fx-wrap"><table class="fx-table"><tbody id="paFoundRows"></tbody></table></div>
        </div>
        <div class="fx-card"><div class="fx-title">Open tunnels</div><div id="paList"></div></div>
      </div></div>`,
      onInit: (body, winObj) => {
        const R = (s) => body.querySelector(s);
        const sel = R('#paHours');
        const paintHours = () => { sel.innerHTML = ttl.map(h => `<option value="${h}" ${h === 4 ? 'selected' : ''}>${h} hour${h > 1 ? 's' : ''}</option>`).join(''); };
        paintHours();
        R('#paPort').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
        if (params.port) R('#paPort').value = String(params.port);

        const paintList = () => {
          const box = R('#paList'); if (!box) return;
          const mine = tunnels;
          if (!mine.length) { box.innerHTML = '<div class="fx-empty">No tunnel is open.</div>'; return; }
          box.innerHTML = `<div class="fx-wrap"><table class="fx-table"><thead><tr><th>App</th><th>Server</th><th>Address on this computer</th><th>Traffic</th><th>Closes in</th><th></th></tr></thead><tbody>${mine.map(t => `
            <tr><td><b>${esc(name(t))}</b>${t.label ? `<div class="fx-muted" style="font-size:.74rem">localhost:${t.remote_port}</div>` : ''}${t.error ? `<div class="fx-bad" style="font-size:.74rem">${esc(t.error)}</div>` : ''}</td>
            <td>${esc(t.server)}${window.SMUI.isAdmin() && t.user ? `<div class="fx-muted" style="font-size:.74rem">${esc(t.user)}</div>` : ''}</td>
            <td class="nw fx-mono">127.0.0.1:${t.local_port}</td><td class="nw">${esc(size(t.bytes_in + t.bytes_out))}${t.connections ? ` · ${t.connections} open` : ''}</td><td class="nw">${esc(left(t))}</td>
            <td><div class="fx-actions" style="justify-content:flex-end"><button class="btn btn-primary" data-open="${esc(t.id)}">Open App</button><button class="btn btn-secondary" data-copy="${esc(t.id)}">Copy URL</button><button class="btn btn-secondary" data-close="${esc(t.id)}" style="color:var(--c-bad)">Close</button></div></td></tr>`).join('')}</tbody></table></div>
            ${mine.some(t => t.reachable === false) ? '<div class="fx-desc" style="margin-top:.8rem">ShellMan is not running on this computer. The address above is on the machine that runs ShellMan, so this browser cannot reach it. Use Open private app from ShellMan on your own computer.</div>' : ''}`;
          box.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { const t = tunnels.find(x => x.id === b.dataset.open); if (t) open(t); });
          box.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => { const t = tunnels.find(x => x.id === b.dataset.copy); if (t) copy(t.url); });
          box.querySelectorAll('[data-close]').forEach(b => b.onclick = () => close(b.dataset.close));
        };
        off = window.ShellmanTunnels.subscribe(paintList);
        paintList();

        const go = async () => {
          const port = R('#paPort').value.trim(), m = R('#paMsg');
          if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) { m.textContent = 'Enter the port the app listens on, from 1 to 65535.'; m.className = 'fx-desc fx-bad'; return; }
          m.className = 'fx-desc'; m.textContent = 'Opening the tunnel…';
          R('#paGo').disabled = true;
          const r = await api(`/api/servers/${self.serverId}/tunnels`, 'POST', { port: Number(port), label: R('#paLabel').value.trim(), hours: Number(sel.value) });
          R('#paGo').disabled = false;
          if (!r.success) { m.className = 'fx-desc fx-bad'; m.textContent = r.error || 'Could not open the tunnel'; return; }
          m.className = 'fx-desc fx-ok'; m.textContent = `Open. ${r.tunnel.url} now reaches localhost:${port} on ${self.serverName}.`;
          await refresh();
          if (r.tunnel.reachable) open(r.tunnel);
        };
        R('#paGo').onclick = go;
        R('#paPort').onkeydown = (e) => { if (e.key === 'Enter') go(); };

        // localhost-only listeners of this server, when the account may read ports
        api(`/api/servers/${self.serverId}/ports`).then(r => {
          if (!r.success) return;
          const rows = (r.listeners || []).filter(l => l.loopback && l.proto === 'tcp');
          if (!rows.length) return;
          R('#paFound').hidden = false;
          R('#paFoundRows').innerHTML = rows.map(l => `<tr><td class="nw"><b>${l.port}</b></td><td>${esc(l.process || '—')}</td><td style="text-align:right"><button class="btn btn-secondary" data-use="${l.port}" style="height:32px;min-height:32px;padding:0 .9rem;font-size:.76rem">Use this port</button></td></tr>`).join('');
          R('#paFoundRows').querySelectorAll('[data-use]').forEach(b => b.onclick = () => { R('#paPort').value = b.dataset.use; R('#paPort').focus(); });
        });
        refresh();
      }
    });
    return win;
  };
})();
