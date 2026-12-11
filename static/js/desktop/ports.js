/* Port → App: who holds a port? Process, Docker container or systemd service, with shortcuts to its logs and service.
 * Two views: the selected VPS (over SSH) and this computer (the one that runs ShellMan, administrators only). */
DesktopAppsController.prototype.launchPorts = function (params = {}) {
  const { esc, api, copy, toast } = window.SMUI;
  const self = this;
  const admin = window.SMUI.isAdmin();
  const win = WindowManager.createWindow({
    appId: 'ports', multiInstance: false,
    title: `Port → App - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"><circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="18" cy="18" r="2.4"/><path d="M8.4 12h4.6c1.6 0 2.4-.9 2.4-2.2V8M13 12h2.4c1.6 0 2.4.9 2.4 2.2V16"/></svg>',
    width: 920, height: 640, minWidth: 420, minHeight: 360,
    contentHtml: `<div class="fx-app"><div class="fx-root">
      <div class="fx-card">
        <div class="fx-title"><span>Who holds this port?</span>
          <span class="fx-seg" id="pView">${admin ? '<button data-v="local">This computer</button>' : ''}<button data-v="vps" class="on">${esc(this.serverName)}</button></span></div>
        <div class="fx-desc" id="pDesc"></div>
        <div class="fx-bar" style="margin:1rem 0 0">
          <input class="form-control fx-grow" id="pPort" inputmode="numeric" placeholder="Port number, for example 8080" maxlength="5" style="max-width:260px">
          <button class="btn btn-primary" id="pGo">Search</button>
          <button class="btn btn-secondary" id="pAll">List all listening ports</button>
        </div>
      </div>
      <div id="pOut"></div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      let view = 'vps';
      const url = (port) => view === 'local' ? `/api/ports/local${port ? '?port=' + port : ''}` : `/api/servers/${self.serverId}/ports${port ? '?port=' + port : ''}`;
      const setDesc = () => {
        R('#pDesc').textContent = view === 'local'
          ? 'The computer that runs ShellMan. You see its listening ports, and the commands to copy for logs and service status.'
          : `Server ${self.serverName}, read over SSH. Without root some processes stay hidden. Open logs and Open service jump to the right app.`;
      };
      body.querySelectorAll('#pView button').forEach(b => b.onclick = () => {
        view = b.dataset.v;
        body.querySelectorAll('#pView button').forEach(x => x.classList.toggle('on', x === b));
        setDesc(); R('#pOut').innerHTML = '';
        const p = R('#pPort').value.trim(); if (p) search(p); else list();
      });
      setDesc();

      const KIND = { shellman: ['ShellMan', 'info'], container: ['Docker container', 'info'], service: ['systemd service', 'ok'], process: ['Process', ''], unknown: ['Unknown', 'warn'] };
      const loading = (t) => { R('#pOut').innerHTML = `<div class="fx-card fx-empty">${esc(t)}</div>`; };

      const card = (l) => {
        const [kl, kc] = KIND[l.kind] || KIND.unknown;
        const c = l.container;
        const rows = [['Address', `${l.address}:${l.port} (${l.proto})${l.loopback ? ', this server only' : ''}`], ['Process', l.process ? `${l.process}${l.pid ? ' (pid ' + l.pid + ')' : ''}` : 'hidden (needs root)'],
          ['User', l.user], ['Command', l.args], ['Folder', l.cwd], ['Service', l.unit], ['Container', c ? `${c.name} · ${c.image} · ${c.status}` : '']].filter(r => r[1]);
        const btns = [];
        if (view === 'vps') {
          if (l.unit) { btns.push(`<button class="btn btn-primary" data-a="logs">Open logs</button>`, `<button class="btn btn-secondary" data-a="service">Open service</button>`); }
          if (c) { btns.push(`<button class="btn btn-primary" data-a="dlogs">Open logs</button>`, `<button class="btn btn-secondary" data-a="docker">Open Docker</button>`); }
          if (!l.unit && !c && l.pid) btns.push(`<button class="btn btn-secondary" data-a="procs">Open Task Manager</button>`);
          if (l.loopback) btns.push(`<button class="btn btn-secondary" data-a="tunnel">Open private app</button>`);
        }
        (l.commands || []).slice(0, 2).forEach((cmd, i) => btns.push(`<button class="btn btn-secondary" data-copy="${i}">Copy: ${esc(cmd.length > 34 ? cmd.slice(0, 34) + '…' : cmd)}</button>`));
        const wrap = document.createElement('div');
        wrap.className = 'fx-card';
        wrap.innerHTML = `<div class="fx-title"><span>Port ${l.port}</span><span class="fx-tag ${kc}">${esc(kl)}</span></div>
          <dl class="fx-kv">${rows.map(r => `<dt>${esc(r[0])}</dt><dd class="${r[0] === 'Command' || r[0] === 'Folder' ? 'fx-mono' : ''}">${esc(r[1])}</dd>`).join('')}</dl>
          <div class="fx-actions">${btns.join('')}</div>`;
        const on = (a, fn) => { const b = wrap.querySelector(`[data-a="${a}"]`); if (b) b.onclick = fn; };
        on('logs', () => DesktopApps.launch('logs', { service: l.unit.replace(/\.service$/, '') }));
        on('service', () => DesktopApps.launch('services', { filter: l.unit.replace(/\.service$/, '') }));
        on('docker', () => DesktopApps.launch('docker'));
        on('procs', () => DesktopApps.launch('processes'));
        on('tunnel', () => DesktopApps.launch('privateapp', { port: l.port }));
        on('dlogs', async () => {
          const r = await api(`/api/servers/${self.serverId}/docker/logs/${encodeURIComponent(c.id)}?tail=300`);
          if (window.DesktopModal && DesktopModal.showOutput) DesktopModal.showOutput({ title: `Container logs: ${c.name}`, output: r.logs || r.error || '(empty)', isSuccess: !!r.success });
        });
        wrap.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copy(l.commands[Number(b.dataset.copy)]));
        return wrap;
      };

      const search = async (port) => {
        if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) { R('#pOut').innerHTML = '<div class="fx-card fx-empty">A port is a number from 1 to 65535.</div>'; return; }
        loading(`Looking for port ${port}…`);
        const r = await api(url(port));
        const out = R('#pOut'); out.innerHTML = '';
        if (!r.success) { out.innerHTML = `<div class="fx-card fx-empty fx-bad">${esc(r.error || 'Could not read the ports')}</div>`; return; }
        if (!r.listeners.length) { out.innerHTML = `<div class="fx-card fx-empty">Nothing is listening on port ${esc(port)}${view === 'vps' ? ' on ' + esc(self.serverName) : ' on this computer'}.</div>`; return; }
        r.listeners.forEach(l => out.appendChild(card(l)));
        if (r.hidden) { const n = document.createElement('div'); n.className = 'fx-desc'; n.textContent = 'Some processes are hidden because the account is not root. Add passwordless sudo for ss to see all of them.'; out.appendChild(n); }
      };

      const list = async () => {
        loading('Reading listening ports…');
        const r = await api(url(''));
        const out = R('#pOut');
        if (!r.success) { out.innerHTML = `<div class="fx-card fx-empty fx-bad">${esc(r.error || 'Could not read the ports')}</div>`; return; }
        out.innerHTML = `<div class="fx-card"><div class="fx-title">Listening ports <span class="fx-muted" style="font-weight:400;font-size:.76rem">${r.listeners.length}</span></div>
          <div class="fx-wrap"><table class="fx-table"><thead><tr><th>Port</th><th>Proto</th><th>Address</th><th>Process</th><th></th></tr></thead><tbody>${r.listeners.map(l => `
            <tr class="fx-click" data-port="${l.port}"><td class="nw"><b>${l.port}</b></td><td>${esc(l.proto)}</td><td class="nw">${esc(l.address)}</td>
            <td>${esc(l.process || '—')}</td><td>${l.kind === 'container' ? '<span class="fx-tag info">DOCKER</span>' : ''}${l.loopback ? '<span class="fx-tag">LOCAL ONLY</span>' : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
        out.querySelectorAll('tr[data-port]').forEach(tr => tr.onclick = () => { R('#pPort').value = tr.dataset.port; search(tr.dataset.port); });
      };

      R('#pGo').onclick = () => search(R('#pPort').value.trim());
      R('#pAll').onclick = list;
      R('#pPort').onkeydown = (e) => { if (e.key === 'Enter') R('#pGo').click(); };
      R('#pPort').oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
      if (params.port) { R('#pPort').value = String(params.port); search(String(params.port)); } else list();
      R('#pPort').focus();
    }
  });
  return win;
};
