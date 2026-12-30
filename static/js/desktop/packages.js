/* Package Updates: pending apt / dnf / yum updates, security updates flagged, one-click update with live output. */
DesktopAppsController.prototype.launchPackages = function (params = {}) {
  const { esc, api, toast, confirm, pollJob, cache } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/packages`;
  WindowManager.createWindow({
    appId: 'packages', multiInstance: false,
    title: `Package Updates - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>',
    width: 980, height: 700, minWidth: 440, minHeight: 380,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-stats" id="pkStats"></div>
      <div class="fx-card">
        <div class="fx-title"><span>Pending updates on ${esc(this.serverName)}</span><span class="fx-muted" id="pkMeta"></span></div>
        <div class="fx-bar" style="margin:.6rem 0 .8rem">
          <button class="btn btn-secondary" id="pkLoad">Load list</button>
          <button class="btn btn-secondary" id="pkRefresh">Check for updates</button>
          <button class="btn btn-primary" id="pkSec">Update security only</button>
          <button class="btn btn-secondary" id="pkSel">Update selected</button>
          <button class="btn btn-secondary" id="pkAll">Update all</button>
          <label class="fx-check" style="margin-left:auto"><input type="checkbox" id="pkOnlySec"> Security only</label>
        </div>
        <div class="fx-wrap" id="pkTable"><div class="fx-empty">Reading the package list…</div></div>
      </div>
      <div class="fx-card" id="pkRunCard" style="display:none">
        <div class="fx-title"><span id="pkRunTitle">Update</span><span class="fx-actions"><span class="fx-tag info" id="pkRunState">RUNNING</span><button class="btn btn-secondary" id="pkStop">Stop</button></span></div>
        <pre class="fx-pre" id="pkOut" style="max-height:340px"></pre>
      </div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      let data = null, job = null;
      const sel = new Set();

      const render = () => {
        const pk = data.packages || [];
        const secN = pk.filter(p => p.security).length;
        R('#pkStats').innerHTML = `
          <div class="fx-stat ${pk.length ? 'warn' : 'ok'}"><b>${pk.length}</b><span>updates available</span></div>
          <div class="fx-stat ${secN ? 'bad' : 'ok'}"><b>${secN}</b><span>security updates</span></div>
          <div class="fx-stat ${data.reboot_required ? 'warn' : 'ok'}"><b>${data.reboot_required ? 'Yes' : 'No'}</b><span>reboot required</span></div>
          <div class="fx-stat"><b style="font-size:1rem;padding:.2rem 0">${esc(data.manager.toUpperCase())}</b><span>package manager</span></div>`;
        R('#pkMeta').textContent = [data.list_updated ? 'Package list refreshed ' + new Date(data.list_updated * 1000).toLocaleString() : '', cache.stamp(cache.get(`packages:${self.serverId}`))].filter(Boolean).join(' · ');
        const only = R('#pkOnlySec').checked;
        const rows = pk.filter(p => !only || p.security);
        if (!rows.length) {
          R('#pkTable').innerHTML = `<div class="fx-empty">${pk.length ? 'No security updates.' : 'Everything is up to date. Use "Check for updates" to refresh the list from the repositories.'}</div>`;
        } else {
          R('#pkTable').innerHTML = `<table class="fx-table"><thead><tr><th style="width:34px"><input type="checkbox" id="pkAllChk"></th><th>Package</th><th>Installed</th><th>Available</th><th>Source</th><th></th></tr></thead><tbody>${rows.map(p => `
            <tr><td><input type="checkbox" data-n="${esc(p.name)}" ${sel.has(p.name) ? 'checked' : ''}></td>
            <td class="fx-mono">${esc(p.name)}</td><td class="fx-mono fx-muted">${esc(p.current)}</td><td class="fx-mono">${esc(p.new)}</td>
            <td class="fx-muted nw" title="${esc(p.source)}">${esc(p.source.split(',')[0])}</td><td>${p.security ? '<span class="fx-tag bad">SECURITY</span>' : ''}</td></tr>`).join('')}</tbody></table>`;
          R('#pkAllChk').onchange = (e) => { rows.forEach(p => e.target.checked ? sel.add(p.name) : sel.delete(p.name)); render(); };
          body.querySelectorAll('[data-n]').forEach(c => c.onchange = () => { c.checked ? sel.add(c.dataset.n) : sel.delete(c.dataset.n); });
        }
        const unsupported = data.manager === 'none';
        ['#pkSec', '#pkSel', '#pkAll', '#pkRefresh'].forEach(i => R(i).disabled = unsupported || !!job);
        if (unsupported) R('#pkTable').innerHTML = '<div class="fx-empty">Neither apt nor dnf/yum was found on this server.</div>';
      };

      const CK = `packages:${self.serverId}`;
      const load = async () => {
        R('#pkTable').innerHTML = '<div class="fx-empty">Reading the package list…</div>';
        const r = await api(base);
        if (!r.success) { R('#pkTable').innerHTML = `<div class="fx-empty">${esc(r.error || 'Could not read the package list.')}</div>`; return; }
        data = r; cache.set(CK, r); render();
        if (r.running_job && !job) follow(r.running_job, 'Update in progress');
      };

      const finish = (r, label) => {
        const ok = r.exit_code === 0;
        R('#pkRunState').textContent = r.cancelled ? 'STOPPED' : ok ? 'DONE' : 'FAILED';
        R('#pkRunState').className = 'fx-tag ' + (r.cancelled ? 'warn' : ok ? 'ok' : 'bad');
        R('#pkStop').style.display = 'none';
        job = null;
        toast(r.cancelled ? 'Stopped' : ok ? label + ' finished' : label + ' failed', r.cancelled ? 'info' : ok ? 'success' : 'error');
        sel.clear(); load();
      };
      const follow = (id, label) => {
        R('#pkRunCard').style.display = '';
        R('#pkRunTitle').textContent = label;
        R('#pkRunState').textContent = 'RUNNING'; R('#pkRunState').className = 'fx-tag info';
        R('#pkStop').style.display = ''; R('#pkStop').disabled = false;
        const out = R('#pkOut'); out.textContent = '';
        job = pollJob(base, id, {
          onOutput: (t) => { out.textContent += t; out.scrollTop = out.scrollHeight; },
          onDone: (r) => finish(r, label)
        });
        R('#pkStop').onclick = async () => { R('#pkStop').disabled = true; await job.cancel(); };
        ['#pkSec', '#pkSel', '#pkAll', '#pkRefresh'].forEach(i => R(i).disabled = true);
      };

      const start = async (action, names, label, warn) => {
        if (warn && !(await confirm({ title: label, message: warn, confirmText: 'Update', isDanger: false }))) return;
        const r = await api(`${base}/update`, 'POST', { action, names });
        if (!r.success) { toast(r.error || 'Could not start', 'error'); return; }
        follow(r.job_id, label);
      };
      R('#pkRefresh').onclick = () => start('refresh', [], 'Check for updates');
      R('#pkSec').onclick = () => start('security', [], 'Update security packages', `Install the pending security updates on ${self.serverName}? Services that use an updated library may need a restart.`);
      R('#pkAll').onclick = () => start('all', [], 'Update all packages', `Install every pending update on ${self.serverName}? Services may restart.`);
      R('#pkSel').onclick = () => {
        if (!sel.size) { toast('Select at least one package first.', 'warning'); return; }
        start('selected', [...sel], `Update ${sel.size} package(s)`, `Update ${sel.size} selected package(s) on ${self.serverName}?`);
      };
      R('#pkOnlySec').onchange = render;
      R('#pkLoad').onclick = load;
      const hit = cache.get(CK);
      if (hit) { data = hit.v; render(); }
      else R('#pkTable').innerHTML = '<div class="fx-empty">Nothing loaded yet. Press "Load list" to read the pending updates.</div>';
    }
  });
};
