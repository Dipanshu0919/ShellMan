/* Runbooks: buttons like "Restart staging app". The administrator defines them and says which accounts and teams may press
 * them. Pressing one runs the stored command on its server, without giving anyone a terminal. */
DesktopAppsController.prototype.launchRunbooks = function (params = {}) {
  const { esc, api, ago, when, confirm, toast } = window.SMUI;
  const admin = window.SMUI.isAdmin();
  return WindowManager.createWindow({
    appId: 'runbooks', multiInstance: false, title: 'Runbooks',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h11l3 3v13H5z"/><path d="M9 11l2 2 4-4M9 16h6"/></svg>',
    width: 920, height: 660, minWidth: 420, minHeight: 360,
    contentHtml: '<div class="fx-app"><div class="fx-root" id="rbRoot"><div class="fx-card fx-empty">Loading…</div></div></div>',
    onInit: (body) => {
      const root = body.querySelector('#rbRoot');
      let data = { runbooks: [], servers: [], users: [], teams: [], can_manage: admin };
      let editing = null;            // null | {} (new) | runbook
      let result = null;             // last run shown below the cards
      let hist = null;               // {id, runs}

      const lastLine = (r) => r.last ? `<span class="fx-tag ${r.last.ok ? 'ok' : 'bad'}">${r.last.ok ? 'OK' : 'FAILED'}</span> <span class="fx-muted">${esc(ago(r.last.at))}${admin && r.last.user ? ' by ' + esc(r.last.user) : ''}</span>` : '<span class="fx-muted">Never run</span>';

      const paint = () => {
        const items = data.runbooks;
        const who = (r) => {
          if (!admin) return '';
          const names = (r.grants || []).map(g => g.type === 'team' ? ((data.teams.find(t => t.id === g.id) || {}).name || '?') + ' (team)' : (data.users.find(u => u.id === g.id) || {}).name || '?');
          return `<div class="fx-desc" style="margin-top:.5rem">Can run: ${names.length ? esc(names.join(', ')) : 'nobody yet (administrators always can)'}</div>`;
        };
        root.innerHTML = `
          ${admin ? `<div class="fx-card"><div class="fx-title"><span>Runbooks</span><button class="btn btn-primary" id="rbNew" style="height:36px;padding:0 1.1rem;font-size:.8rem">New runbook</button></div>
            <div class="fx-desc">A runbook is one named command on one server. People you allow can press its button without having Terminal access. The command runs with the server's SSH login and cannot be changed by them.</div></div>`
            : `<div class="fx-card"><div class="fx-title">Runbooks</div><div class="fx-desc">Approved actions you may run. Each one runs a fixed command on its server. You do not need Terminal access.</div></div>`}
          <div id="rbForm"></div>
          ${items.length ? `<div class="fx-grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">${items.map(r => `
            <div class="fx-card" data-rb="${r.id}">
              <div class="fx-title"><span>${esc(r.name)}</span><span class="fx-tag ${r.enabled ? 'info' : 'warn'}">${r.enabled ? esc(r.server) : 'OFF · ' + esc(r.server)}</span></div>
              ${r.description ? `<div class="fx-desc">${esc(r.description)}</div>` : ''}
              ${admin ? `<pre class="fx-pre" style="margin-top:.8rem;max-height:110px">${esc(r.command)}</pre>` : ''}
              <div style="margin-top:.9rem;font-size:.78rem">${lastLine(r)}</div>${who(r)}
              <div class="fx-actions" style="margin-top:1rem"><button class="btn btn-primary" data-run="${r.id}" ${r.running ? 'disabled' : ''}>${r.running ? 'Running…' : 'Run'}</button>
                <button class="btn btn-secondary" data-hist="${r.id}">History</button>
                ${admin ? `<button class="btn btn-secondary" data-edit="${r.id}">Edit</button><button class="btn btn-secondary" data-del="${r.id}" style="color:var(--c-bad)">Delete</button>` : ''}</div>
            </div>`).join('')}</div>`
          : `<div class="fx-card fx-empty">${admin ? 'No runbook yet. Press "New runbook" to add the first one, for example "Restart staging app".' : 'No runbook is available for your account yet. Ask an administrator to give you one.'}</div>`}
          <div id="rbResult"></div>`;
        const R = (s) => root.querySelector(s);
        if (admin) R('#rbNew').onclick = () => { editing = {}; form(); };
        root.querySelectorAll('[data-run]').forEach(b => b.onclick = () => runIt(Number(b.dataset.run)));
        root.querySelectorAll('[data-hist]').forEach(b => b.onclick = () => history(Number(b.dataset.hist)));
        root.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = data.runbooks.find(x => x.id === Number(b.dataset.edit)); form(); });
        root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
          const r = data.runbooks.find(x => x.id === Number(b.dataset.del));
          if (!(await confirm({ title: 'Delete runbook', message: `Delete "${r.name}"? Its run history stays in the audit log.`, confirmText: 'Delete', isDanger: true }))) return;
          const d = await api('/api/runbooks/' + r.id, 'DELETE');
          if (d.success) { toast('Runbook deleted'); load(); } else toast(d.error || 'Could not delete', 'error');
        });
        showResult(); if (editing) form();
      };

      const showResult = () => {
        const box = root.querySelector('#rbResult'); if (!box) return;
        if (hist) {
          box.innerHTML = `<div class="fx-card"><div class="fx-title"><span>History: ${esc(hist.name)}</span><button class="btn btn-secondary" id="rbHistX" style="height:32px;padding:0 .9rem;font-size:.76rem">Close</button></div>
            ${hist.runs.length ? `<div class="fx-wrap"><table class="fx-table"><thead><tr><th>When</th><th>Who</th><th>Result</th><th>Time</th></tr></thead><tbody>${hist.runs.map(x => `
              <tr class="fx-click" data-run-id="${x.id}"><td class="nw">${esc(when(x.at))}</td><td>${esc(x.user)}</td><td><span class="fx-tag ${x.ok ? 'ok' : 'bad'}">${x.ok ? 'OK' : 'EXIT ' + x.exit}</span></td><td class="nw">${(x.ms / 1000).toFixed(1)} s</td></tr>`).join('')}</tbody></table></div>
              <div id="rbHistOut"></div>` : '<div class="fx-empty">Not run yet.</div>'}</div>`;
          box.querySelector('#rbHistX').onclick = () => { hist = null; showResult(); };
          box.querySelectorAll('[data-run-id]').forEach(tr => tr.onclick = () => {
            const x = hist.runs.find(y => y.id === Number(tr.dataset.runId));
            box.querySelector('#rbHistOut').innerHTML = `<pre class="fx-pre" style="margin-top:1rem">${esc(x.output || '(no output)')}</pre>`;
          });
          return;
        }
        if (!result) { box.innerHTML = ''; return; }
        box.innerHTML = `<div class="fx-card"><div class="fx-title"><span>${esc(result.name)}</span><span class="fx-tag ${result.ok ? 'ok' : 'bad'}">${result.pending ? 'RUNNING' : result.ok ? 'DONE' : 'FAILED' + (result.exit != null ? ' · EXIT ' + result.exit : '')}</span></div>
          <div class="fx-desc">${result.pending ? 'Running on ' + esc(result.server) + '…' : esc(result.server) + ' · ' + (result.ms / 1000).toFixed(1) + ' s'}</div>
          ${result.pending ? '' : `<pre class="fx-pre" style="margin-top:.9rem">${esc(result.output || result.error || '(no output)')}</pre>`}</div>`;
        if (!result.pending) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };

      const runIt = async (id) => {
        const r = data.runbooks.find(x => x.id === id); if (!r) return;
        if (r.confirm) {
          const ok = await confirm({ title: `Run "${r.name}"?`, message: `This runs on ${r.server}.${r.description ? ' ' + r.description : ''}`, confirmText: 'Run', isDanger: false });
          if (!ok) return;
        }
        hist = null; result = { name: r.name, server: r.server, pending: true }; r.running = true; paint();
        const d = await api(`/api/runbooks/${id}/run`, 'POST');
        r.running = false;
        result = d.success ? { name: r.name, server: r.server, ok: d.ok, exit: d.exit, ms: d.ms, output: d.output } : { name: r.name, server: r.server, ok: false, ms: 0, error: d.error || 'Could not run' };
        await load(true);
      };

      const history = async (id) => {
        const r = data.runbooks.find(x => x.id === id);
        const d = await api(`/api/runbooks/${id}/runs`);
        if (!d.success) { toast(d.error || 'Could not load the history', 'error'); return; }
        result = null; hist = { name: r.name, runs: d.runs }; showResult();
        root.querySelector('#rbResult').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };

      const form = () => {
        const box = root.querySelector('#rbForm'); if (!box || !editing) return;
        const e = editing, isNew = !e.id;
        const has = (t, id) => (e.grants || []).some(g => g.type === t && g.id === id);
        box.innerHTML = `<div class="fx-card"><div class="fx-title">${isNew ? 'New runbook' : 'Edit runbook'}</div>
          <div class="fx-grid" style="margin-top:.8rem">
            <div class="fx-field"><label for="rbName">Button name</label><input class="form-control" id="rbName" maxlength="80" placeholder="Restart staging app" value="${esc(e.name || '')}"></div>
            <div class="fx-field"><label for="rbServer">Server</label><select class="form-control" id="rbServer">${data.servers.map(s => `<option value="${s.id}" ${s.id === (e.server_id || (data.servers[0] || {}).id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
          </div>
          <div class="fx-field" style="margin-top:1rem"><label for="rbDesc">What it does (shown to the people who may run it)</label><input class="form-control" id="rbDesc" maxlength="500" placeholder="Restarts the staging API and waits for it to answer" value="${esc(e.description || '')}"></div>
          <div class="fx-field" style="margin-top:1rem"><label for="rbCmd">Command (runs on the server, not shown to the people who run it)</label><textarea class="form-control fx-mono" id="rbCmd" rows="5" spellcheck="false" placeholder="sudo systemctl restart staging-api">${esc(e.command || '')}</textarea></div>
          <div class="fx-row" style="margin-top:1rem">
            <div class="fx-field"><label for="rbTime">Stop after (seconds)</label><input class="form-control" id="rbTime" type="number" min="5" max="600" value="${e.timeout || 60}" style="width:140px"></div>
            <label class="fx-check"><input type="checkbox" id="rbConfirm" ${e.confirm === false ? '' : 'checked'}> Ask "Run it?" first</label>
            <label class="fx-check"><input type="checkbox" id="rbOn" ${e.enabled === false ? '' : 'checked'}> Enabled</label>
          </div>
          <div class="fx-field" style="margin-top:1.1rem"><label>Who may run it</label>
            <div class="fx-chips" id="rbWho">${data.users.map(u => `<label class="fx-check"><input type="checkbox" data-t="user" data-id="${u.id}" ${has('user', u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('')}
              ${data.teams.map(t => `<label class="fx-check"><input type="checkbox" data-t="team" data-id="${t.id}" ${has('team', t.id) ? 'checked' : ''}> ${esc(t.name)} <span class="fx-muted">(team)</span></label>`).join('')}
              ${!data.users.length && !data.teams.length ? '<span class="fx-muted">No member accounts or teams yet. Add them in Team Access.</span>' : ''}</div></div>
          <div class="fx-desc fx-bad" id="rbErr" style="margin-top:.8rem;min-height:1.2em"></div>
          <div class="fx-actions" style="margin-top:.4rem"><button class="btn btn-primary" id="rbSave">Save</button><button class="btn btn-secondary" id="rbCancel">Cancel</button></div></div>`;
        const R = (s) => box.querySelector(s);
        R('#rbCancel').onclick = () => { editing = null; box.innerHTML = ''; };
        R('#rbSave').onclick = async () => {
          const grants = [...box.querySelectorAll('#rbWho input:checked')].map(i => ({ type: i.dataset.t, id: Number(i.dataset.id) }));
          const payload = { name: R('#rbName').value, server_id: Number(R('#rbServer').value), description: R('#rbDesc').value, command: R('#rbCmd').value,
            timeout: Number(R('#rbTime').value), confirm: R('#rbConfirm').checked, enabled: R('#rbOn').checked, grants };
          const d = isNew ? await api('/api/runbooks', 'POST', payload) : await api('/api/runbooks/' + e.id, 'PUT', payload);
          if (!d.success) { R('#rbErr').textContent = d.error || 'Could not save'; return; }
          toast('Runbook saved', 'success'); editing = null; load();
        };
        box.scrollIntoView({ block: 'nearest' });
      };

      const load = async (keep) => {
        const d = await api('/api/runbooks');
        if (!d.success) { root.innerHTML = `<div class="fx-card fx-empty fx-bad">${esc(d.error || 'Could not load runbooks')}</div>`; return; }
        data = d; if (!keep) { result = null; hist = null; } paint();
      };
      load();
    }
  });
};
