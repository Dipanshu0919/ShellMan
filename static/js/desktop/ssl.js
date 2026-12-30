/* SSL Manager: expiry of the domains you track. Certbot certificates and renewal stay in the Nginx app. */
DesktopAppsController.prototype.launchSsl = function (params = {}) {
  const { esc, api, toast } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/ssl`;
  WindowManager.createWindow({
    appId: 'ssl', multiInstance: false,
    title: `SSL Manager - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    width: 960, height: 700, minWidth: 440, minHeight: 380,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-card">
        <div class="fx-title"><span>Tracked domains</span><span class="fx-muted">Checked live from the computer that runs ShellMan</span></div>
        <div class="fx-bar" style="margin:.6rem 0 .9rem">
          <input class="form-control fx-grow" id="sHost" placeholder="example.com or example.com:8443" style="max-width:340px">
          <button class="btn btn-primary" id="sAdd">Track domain</button>
          <button class="btn btn-secondary" id="sReload">Check again</button>
        </div>
        <div class="fx-wrap" id="sHosts"><div class="fx-empty">Checking…</div></div>
      </div>
    </div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      const tag = (days) => days == null ? '' : days < 0 ? '<span class="fx-tag bad">EXPIRED</span>' : days <= 7 ? '<span class="fx-tag bad">≤ 7 DAYS</span>' : days <= 30 ? '<span class="fx-tag warn">≤ 30 DAYS</span>' : '<span class="fx-tag ok">OK</span>';
      const daysTxt = (d) => d == null ? '' : d < 0 ? `expired ${-d} d ago` : `${d} days`;

      const loadHosts = async () => {
        R('#sHosts').innerHTML = '<div class="fx-empty">Checking…</div>';
        const r = await api(base);
        if (!r.success) { R('#sHosts').innerHTML = `<div class="fx-empty">${esc(r.error || 'Could not check')}</div>`; return; }
        if (!r.hosts.length) { R('#sHosts').innerHTML = '<div class="fx-empty">No domains yet. Add a domain to see when its certificate expires. Alert rules can warn you before it does.</div>'; return; }
        R('#sHosts').innerHTML = `<table class="fx-table"><thead><tr><th>Domain</th><th>Expires</th><th>Left</th><th>Issuer</th><th>Status</th><th></th></tr></thead><tbody>${r.hosts.map(h => h.ok ? `
          <tr><td class="fx-mono">${esc(h.host)}${h.port !== 443 ? ':' + h.port : ''}</td><td class="nw">${esc(new Date(h.expires).toLocaleDateString())}</td><td class="nw">${esc(daysTxt(h.days))}</td>
          <td class="fx-muted">${esc(h.issuer)}</td><td>${tag(h.days)} ${h.trusted === false ? `<span class="fx-tag warn" title="${esc(h.verify_error || '')}">NOT TRUSTED</span>` : ''}</td>
          <td><button class="btn btn-secondary" data-del="${h.id}" style="height:28px;padding:0 .7rem">Remove</button></td></tr>` : `
          <tr><td class="fx-mono">${esc(h.host)}${h.port !== 443 ? ':' + h.port : ''}</td><td colspan="4" class="fx-bad">${esc(h.error || 'Could not connect')}</td>
          <td><button class="btn btn-secondary" data-del="${h.id}" style="height:28px;padding:0 .7rem">Remove</button></td></tr>`).join('')}</tbody></table>`;
        body.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
          const x = await api(`${base}/hosts/${b.dataset.del}`, 'DELETE');
          if (!x.success) toast(x.error || 'Failed', 'error'); loadHosts();
        });
      };

      R('#sAdd').onclick = async () => {
        const v = R('#sHost').value.trim(); if (!v) return;
        const r = await api(`${base}/hosts`, 'POST', { host: v });
        if (!r.success) { toast(r.error || 'Failed', 'error'); return; }
        R('#sHost').value = ''; loadHosts();
      };
      R('#sHost').onkeydown = (e) => { if (e.key === 'Enter') R('#sAdd').click(); };
      R('#sReload').onclick = loadHosts;
      loadHosts();
    }
  });
};
