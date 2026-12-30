/* Security view: failed and successful SSH logins and a few SSH settings. */
DesktopAppsController.prototype.launchSecurity = function (params = {}) {
  const { esc, api, cache } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/security`;
  WindowManager.createWindow({
    appId: 'security', multiInstance: false,
    title: `Security - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/><path d="M12 8v5M12 16h.01"/></svg>',
    width: 1000, height: 720, minWidth: 440, minHeight: 380,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-bar" style="margin:0">
        <span class="fx-muted">Login attempts in the last</span>
        <select class="form-control fx-sel" id="sHours" style="width:auto"><option value="1">hour</option><option value="6">6 hours</option><option value="24" selected>24 hours</option><option value="72">3 days</option><option value="168">7 days</option></select>
        <button class="btn btn-secondary" id="sReload">Reload</button>
      </div>
      <div id="sBody"><div class="fx-card fx-empty">Reading logs…</div></div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      const table = (head, rows) => `<div class="fx-wrap"><table class="fx-table"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
      const render = (d) => {
        const a = d.auth;
        let h = `<div class="fx-stats">
          <div class="fx-stat ${a.failed_total > 100 ? 'bad' : a.failed_total ? 'warn' : 'ok'}"><b>${d.auth_readable ? a.failed_total : '?'}</b><span>failed logins</span></div>
          <div class="fx-stat"><b>${d.auth_readable ? a.unique_ips : '?'}</b><span>different addresses</span></div>
          <div class="fx-stat ${a.recent_ok.length ? 'ok' : ''}"><b>${d.auth_readable ? a.recent_ok.length : '?'}</b><span>recent successful logins</span></div></div>`;
        if (d.hints.length) h += `<div class="fx-card"><div class="fx-title">Things to look at</div>${d.hints.map(x => `<div class="fx-check" style="cursor:default"><span class="fx-tag ${x.level === 'bad' ? 'bad' : 'warn'}">${x.level === 'bad' ? 'FIX' : 'CHECK'}</span> ${esc(x.text)}</div>`).join('')}</div>`;
        if (!d.auth_readable) h += '<div class="fx-card fx-empty">The login log could not be read. It needs the SSH user to be in the "adm" group (or systemd-journal), or passwordless sudo.</div>';
        else {
          h += `<div class="fx-grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
            <div class="fx-card"><div class="fx-title">Most active addresses</div>${a.top_ips.length ? table(['Address', 'Attempts'], a.top_ips.map(x => `<tr><td class="fx-mono">${esc(x.ip)}</td><td>${x.count}</td></tr>`)) : '<div class="fx-empty">No failed logins. </div>'}</div>
            <div class="fx-card"><div class="fx-title">User names tried</div>${a.top_users.length ? table(['User', 'Attempts'], a.top_users.map(x => `<tr><td class="fx-mono">${esc(x.user)}</td><td>${x.count}</td></tr>`)) : '<div class="fx-empty">None.</div>'}</div></div>`;
          h += `<div class="fx-card"><div class="fx-title">Recent successful logins</div>${a.recent_ok.length ? table(['Time', 'User', 'Method', 'From'], a.recent_ok.map(x => `<tr><td class="nw fx-muted">${esc(x.time)}</td><td class="fx-mono">${esc(x.user)}</td><td>${esc(x.method)}</td><td class="fx-mono">${esc(x.ip)}</td></tr>`)) : '<div class="fx-empty">No successful logins in this period.</div>'}</div>`;
          h += `<div class="fx-card"><div class="fx-title">Latest failed attempts</div>${a.recent_failed.length ? table(['Time', 'User', 'From'], a.recent_failed.map(x => `<tr><td class="nw fx-muted">${esc(x.time)}</td><td class="fx-mono">${esc(x.user)}</td><td class="fx-mono">${esc(x.ip)}</td></tr>`)) : '<div class="fx-empty">None.</div>'}</div>`;
        }
        const sc = d.ssh_config || {};
        if (Object.keys(sc).length) h += `<div class="fx-card"><div class="fx-title">SSH settings</div><dl class="fx-kv">${Object.keys(sc).map(k => `<dt>${esc(k)}</dt><dd class="fx-mono">${esc(sc[k])}</dd>`).join('')}</dl></div>`;
        R('#sBody').innerHTML = h;
      };
      const load = async () => {
        R('#sBody').innerHTML = '<div class="fx-card fx-empty">Reading logs…</div>';
        const r = await api(`${base}?hours=${R('#sHours').value}`);
        if (!r.success) { R('#sBody').innerHTML = `<div class="fx-card fx-empty">${esc(r.error || 'Could not read the security data.')}</div>`; return; }
        cache.set(`security:${self.serverId}:${R('#sHours').value}`, r); render(r);
        R('#sBody').insertAdjacentHTML('afterbegin', `<div class="fx-muted">${esc(cache.stamp(cache.get(`security:${self.serverId}:${R('#sHours').value}`)))}</div>`);
      };
      const show = () => {
        const hit = cache.get(`security:${self.serverId}:${R('#sHours').value}`);
        if (!hit) { R('#sBody').innerHTML = '<div class="fx-card fx-empty">Nothing loaded for this period. Press "Reload" to read the login logs.</div>'; return; }
        render(hit.v); R('#sBody').insertAdjacentHTML('afterbegin', `<div class="fx-muted">${esc(cache.stamp(hit))}</div>`);
      };
      R('#sReload').onclick = load; R('#sHours').onchange = show;
      show();
    }
  });
};
