/* ShellMan: Team Access on the desktop.
 * Member accounts (role "member") see every app. The ones their rules do not allow on the current server get a lock icon,
 * and opening one shows "Request access". Administrators get a badge on Team Access when requests wait.
 * The real checks happen on the server (services/access.py): this file only draws the locks and sends the request.
 */
(function () {
  'use strict';
  if (window.DesktopAccess) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); };
  const LOCK = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  // other names the app launcher accepts for the same app
  const ALIAS = { player: 'media', workspaces: 'projects', apache2: 'apache', httpd: 'apache', rsync: 'sync', history: 'fleet', diagnostics: 'ssh_diag',
    containers: 'docker', db: 'database', email: 'mail', ufw: 'firewall', servers: 'teamaccess' };
  const norm = (id) => ALIAS[id] || id;
  const title = (id) => { const a = (window.SHELLMAN_APPS || []).find((x) => x.id === id); return a ? a.title : id; };
  const cfg = () => window.DesktopConfig || {};
  const call = async (url, method, body) => {
    const opt = { method: method || 'GET', headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(url, opt); let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok && !j.error) j.error = `HTTP ${r.status}`; return j;
  };

  const info = window.DesktopAccessInfo || null;       // null for administrators and viewers
  const isMember = !!info;
  const isAdmin = cfg().userRole === 'admin';
  let allowed = new Set(info ? info.allowed : []);
  let adminOnly = new Set(info ? info.admin_only : []);
  let pending = new Set(info ? info.pending : []);
  let pendingCount = 0;

  const isLocked = (id) => isMember && !allowed.has(norm(id));

  // ── drawing the locks ───────────────────────────────────────────────────────
  const TILES = '.dock-item[data-app], .desktop-icon[data-app]';
  function decorate() {
    document.querySelectorAll(TILES).forEach((el) => {
      const id = norm(el.dataset.app);
      const tile = el.querySelector('.dock-tile, .desktop-icon-tile');
      if (!tile) return;
      const locked = isLocked(id);
      el.classList.toggle('sm-locked', locked);
      let b = tile.querySelector(':scope > .sm-lock');
      if (locked && !b) { b = document.createElement('span'); b.className = 'sm-lock'; b.setAttribute('aria-hidden', 'true'); b.innerHTML = LOCK; tile.appendChild(b); }
      else if (!locked && b) b.remove();
      if (el.dataset.tooltip) {
        const base = el.dataset.tooltip.replace(/ \(locked\)$/, '');
        el.dataset.tooltip = locked ? base + ' (locked)' : base;
      }
      if (isAdmin && id === 'teamaccess') {
        let n = tile.querySelector(':scope > .sm-count');
        if (pendingCount > 0) { if (!n) { n = document.createElement('span'); n.className = 'sm-count'; tile.appendChild(n); } n.textContent = pendingCount > 9 ? '9+' : String(pendingCount); }
        else if (n) n.remove();
      }
    });
  }
  let decTimer = null;
  const soon = () => { clearTimeout(decTimer); decTimer = setTimeout(decorate, 30); };
  function watch() {
    const targets = [document.getElementById('desktopIcons'), document.getElementById('desktopDock'), document.getElementById('dockWrapper')].filter(Boolean);
    const mo = new MutationObserver((muts) => {
      // our own badges are not a reason to run again
      if (muts.every((m) => [...m.addedNodes, ...m.removedNodes].every((n) => n.nodeType === 1 && /sm-lock|sm-count/.test(n.className || '')))) return;
      soon();
    });
    targets.forEach((t) => mo.observe(t, { childList: true, subtree: true }));
    soon();
  }

  // ── the "Request access" dialog ─────────────────────────────────────────────
  function dialog(html) {
    const bg = document.createElement('div');
    bg.style.cssText = 'position:fixed; inset:0; z-index:100000; background:rgba(0,0,0,.55); display:flex; align-items:center; justify-content:center; padding:1rem;';
    bg.innerHTML = `<div role="dialog" aria-modal="true" style="background:var(--bg-system); color:var(--text-primary); border:1px solid var(--sm-line-strong); border-radius:12px; width:min(440px, 100%); padding:1.1rem 1.2rem; box-shadow:0 20px 60px rgba(0,0,0,.5);">${html}</div>`;
    document.body.appendChild(bg);
    const close = () => bg.remove();
    bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
    bg.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    return { el: bg, close };
  }

  function showLocked(appId) {
    const id = norm(appId);
    const app = title(id);
    const server = cfg().serverName || 'this server';
    if (adminOnly.has(id) || !(window.SHELLMAN_APPS || []).some((a) => a.id === id)) {
      const d = dialog(`<div style="font-weight:700; font-size:.95rem; margin-bottom:.5rem;">${esc(app)} is locked</div>
        <div style="font-size:.8rem; color:var(--text-secondary); line-height:1.55;">Only administrators can open this app. It works on the whole ShellMan installation, not on one server.</div>
        <div style="text-align:right; margin-top:1rem;"><button type="button" class="btn btn-primary btn-sm" data-ok>OK</button></div>`);
      d.el.querySelector('[data-ok]').onclick = d.close;
      return;
    }
    const waiting = pending.has(id);
    const d = dialog(`<div style="font-weight:700; font-size:.95rem; margin-bottom:.5rem;">${esc(app)} is locked</div>
      <div style="font-size:.8rem; color:var(--text-secondary); line-height:1.55;">Your account cannot open <b>${esc(app)}</b> on <b>${esc(server)}</b>. ${waiting ? 'Your request is waiting for an administrator.' : 'Ask an administrator for access.'}</div>
      ${waiting ? '' : `<label style="display:block; font-size:.72rem; color:var(--text-muted); margin:.9rem 0 .25rem;">Why do you need it? (optional)</label>
        <textarea class="form-control" data-note rows="3" maxlength="300" placeholder="For example: checking the deploy error" style="width:100%; resize:vertical;"></textarea>`}
      <div data-err style="display:none; color:var(--c-bad); font-size:.75rem; margin-top:.5rem;"></div>
      <div style="display:flex; justify-content:flex-end; gap:.5rem; margin-top:1rem;">
        <button type="button" class="btn btn-ghost btn-sm" data-cancel>${waiting ? 'Close' : 'Cancel'}</button>
        ${waiting ? '' : '<button type="button" class="btn btn-primary btn-sm" data-send>Request access</button>'}
      </div>`);
    d.el.querySelector('[data-cancel]').onclick = d.close;
    const send = d.el.querySelector('[data-send]');
    if (!send) return;
    d.el.querySelector('[data-note]').focus();
    send.onclick = async () => {
      send.disabled = true;
      const r = await call('/api/access/requests', 'POST', { server_id: cfg().serverId, app_id: id, note: d.el.querySelector('[data-note]').value });
      if (!r.success) { const e = d.el.querySelector('[data-err]'); e.textContent = r.error || 'Could not send the request.'; e.style.display = 'block'; send.disabled = false; return; }
      pending.add(id);
      toast(`Request sent: ${app} on ${server}`, 'success');
      d.close();
    };
  }

  // every way of opening an app goes through launch(): dock, desktop icons, start menu, workspaces
  if (isMember && window.DesktopAppsController) {
    const orig = DesktopAppsController.prototype.launch;
    DesktopAppsController.prototype.launch = function (appId, params) {
      if (isLocked(appId)) { showLocked(appId); return null; }
      return orig.call(this, appId, params);
    };
  }

  // ── keeping up with the administrator's answers ─────────────────────────────
  async function refreshMine() {
    if (!isMember || !cfg().serverId) return;
    const r = await call('/api/access/me?server_id=' + cfg().serverId);
    if (!r.success) return;
    const next = new Set(r.allowed || []);
    const gained = [...next].filter((a) => !allowed.has(a));
    const lost = [...allowed].filter((a) => !next.has(a));
    allowed = next; pending = new Set(r.pending || []);
    if (gained.length) toast('Access granted: ' + gained.map(title).join(', '), 'success');
    if (lost.length) toast('Access removed: ' + lost.map(title).join(', '), 'warning');
    if (gained.length || lost.length) soon();
  }

  async function refreshPending() {
    const r = await call('/api/access/pending-count');
    if (!r.success) return;
    if (r.pending > pendingCount) toast(`${r.pending} access request${r.pending > 1 ? 's' : ''} waiting in Team Access`, 'info');
    pendingCount = r.pending; soon();
  }

  window.DesktopAccess = { isLocked, setPending: (n) => { pendingCount = n; soon(); } };
  window.DesktopAccessAdmin = { setPending: (n) => { pendingCount = n; soon(); } };

  function boot() {
    watch();
    if (isMember) {
      setInterval(refreshMine, 30000);
      if (!cfg().serverId) {
        const n = document.createElement('div');
        n.style.cssText = 'position:fixed; left:50%; top:42%; transform:translate(-50%,-50%); z-index:50; max-width:min(440px, 90vw); text-align:center; padding:1.2rem 1.4rem; border:1px solid var(--sm-line-strong); border-radius:12px; background:var(--bg-system); color:var(--text-primary); font-size:.85rem; line-height:1.55;';
        n.innerHTML = '<b>No servers are assigned to your account yet.</b><br><span style="color:var(--text-muted); font-size:.78rem;">Ask an administrator to give you access. This page updates by itself once they do.</span>';
        document.body.appendChild(n);
        setInterval(async () => { const r = await call('/api/servers/list'); if (r.success && r.servers.length) location.reload(); }, 20000);
      }
    }
    if (isAdmin) { refreshPending(); setInterval(refreshPending, 60000); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
