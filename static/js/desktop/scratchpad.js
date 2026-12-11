/* Terminal Scratchpad: commands saved with a note, shared with teammates. A shared command is pasted into the
 * reader's own terminal WITHOUT pressing Enter, so they read it before they run it. */
DesktopAppsController.prototype.launchScratchpad = function (params = {}) {
  const { esc, api, copy, ago, confirm, toast } = window.SMUI;
  const admin = window.SMUI.isAdmin();
  const self = this;
  return WindowManager.createWindow({
    appId: 'scratchpad', multiInstance: false, title: 'Terminal Scratchpad',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8l3 2.5L8 13M13 14h3"/></svg>',
    width: 900, height: 660, minWidth: 420, minHeight: 360,
    contentHtml: '<div class="fx-app"><div class="fx-root" id="spRoot"><div class="fx-card fx-empty">Loading…</div></div></div>',
    onInit: (body) => {
      const root = body.querySelector('#spRoot');
      let data = { mine: [], shared: [], people: [], teams: [] };
      let tab = 'mine', q = '', editing = null, prefilled = false;

      const shareTag = (n) => n.share === 'all' ? '<span class="fx-tag info">EVERYONE</span>' : n.share === 'custom' ? `<span class="fx-tag info">SHARED · ${(n.with || []).length}</span>` : '<span class="fx-tag">ONLY ME</span>';

      const paste = async (n) => {
        const lines = n.command.split('\n').length;
        if (lines > 1) {
          const ok = await confirm({ title: 'This command has ' + lines + ' lines', message: 'It is pasted into the terminal, not run. Some shells run every line as soon as it is pasted, so read it first. Paste it?', confirmText: 'Paste', isDanger: false });
          if (!ok) return;
        }
        DesktopApps.launch('terminal', { paste: n.command });
        toast('Pasted into the terminal. Read it, then press Enter to run.', 'info');
      };

      const card = (n) => `
        <div class="fx-card" data-id="${n.id}">
          <div class="fx-title"><span>${esc(n.title)}</span><span>${tab === 'shared' ? `<span class="fx-muted" style="font-weight:400;font-size:.76rem;margin-right:.6rem">from ${esc(n.owner)} · ${esc(ago(n.updated))}</span>` : shareTag(n)}</span></div>
          ${n.note ? `<div class="fx-desc" style="white-space:pre-wrap;margin-bottom:.8rem">${esc(n.note)}</div>` : ''}
          <pre class="fx-pre">${esc(n.command)}</pre>
          <div class="fx-actions" style="margin-top:.9rem">
            <button class="btn btn-primary" data-paste="${n.id}">Paste into terminal</button>
            <button class="btn btn-secondary" data-copy="${n.id}">Copy</button>
            ${n.mine ? `<button class="btn btn-secondary" data-edit="${n.id}">Edit</button><button class="btn btn-secondary" data-del="${n.id}" style="color:var(--c-bad)">Delete</button>`
              : `<button class="btn btn-secondary" data-save="${n.id}">Save a copy</button>${admin ? `<button class="btn btn-secondary" data-del="${n.id}" style="color:var(--c-bad)">Delete</button>` : ''}`}
          </div></div>`;

      const paint = () => {
        const all = (tab === 'mine' ? data.mine : data.shared);
        const f = q.trim().toLowerCase();
        const list = f ? all.filter(n => (n.title + ' ' + n.command + ' ' + n.note + ' ' + n.owner).toLowerCase().includes(f)) : all;
        root.innerHTML = `
          <div class="fx-card"><div class="fx-title"><span>Terminal Scratchpad</span><button class="btn btn-primary" id="spNew" style="height:36px;padding:0 1.1rem;font-size:.8rem">New command</button></div>
            <div class="fx-desc">Save commands you use, with a note, and share them with teammates. A teammate presses <b>Paste into terminal</b>: the command appears at their prompt and is <b>not</b> run until they read it and press Enter.</div>
            <div class="fx-bar" style="margin:1rem 0 0">
              <span class="fx-seg"><button data-tab="mine" class="${tab === 'mine' ? 'on' : ''}">My commands (${data.mine.length})</button><button data-tab="shared" class="${tab === 'shared' ? 'on' : ''}">Shared with me (${data.shared.length})</button></span>
              <input class="form-control fx-grow" id="spQ" placeholder="Search title, command or note…" value="${esc(q)}">
            </div></div>
          <div id="spForm"></div>
          ${list.length ? list.map(card).join('') : `<div class="fx-card fx-empty">${f ? 'Nothing matches.' : tab === 'mine' ? 'No saved command yet. Press "New command".' : 'Nobody has shared a command with you yet.'}</div>`}`;
        const R = (s) => root.querySelector(s);
        R('#spNew').onclick = () => { tab = 'mine'; editing = {}; paint(); };
        root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; editing = null; paint(); });
        const qi = R('#spQ'); qi.oninput = (e) => { q = e.target.value; const pos = e.target.selectionStart; paint(); const n = root.querySelector('#spQ'); n.focus(); n.setSelectionRange(pos, pos); };
        const find = (id) => data.mine.concat(data.shared).find(x => x.id === Number(id));
        root.querySelectorAll('[data-paste]').forEach(b => b.onclick = () => paste(find(b.dataset.paste)));
        root.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copy(find(b.dataset.copy).command));
        root.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = find(b.dataset.edit); paint(); });
        root.querySelectorAll('[data-save]').forEach(b => b.onclick = async () => {
          const d = await api(`/api/scratchpad/${b.dataset.save}/copy`, 'POST');
          if (d.success) { toast('Saved to My commands', 'success'); tab = 'mine'; load(); } else toast(d.error || 'Could not save', 'error');
        });
        root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
          const n = find(b.dataset.del);
          if (!(await confirm({ title: 'Delete command', message: `Delete "${n.title}"?${n.mine && n.share !== 'private' ? ' People it is shared with lose it too.' : ''}`, confirmText: 'Delete', isDanger: true }))) return;
          const d = await api('/api/scratchpad/' + n.id, 'DELETE');
          if (d.success) load(); else toast(d.error || 'Could not delete', 'error');
        });
        if (editing) form();
      };

      const form = () => {
        const box = root.querySelector('#spForm'); if (!box) return;
        const e = editing, isNew = !e.id;
        const has = (t, id) => (e.with || []).some(s => s.type === t && s.id === id);
        box.innerHTML = `<div class="fx-card"><div class="fx-title">${isNew ? 'New command' : 'Edit command'}</div>
          <div class="fx-field" style="margin-top:.6rem"><label for="spTitle">Title</label><input class="form-control" id="spTitle" maxlength="120" placeholder="Renew the staging certificate" value="${esc(e.title || '')}"></div>
          <div class="fx-field" style="margin-top:1rem"><label for="spCmd">Command</label><textarea class="form-control fx-mono" id="spCmd" rows="5" spellcheck="false" placeholder="sudo certbot renew --dry-run">${esc(e.command || '')}</textarea></div>
          <div class="fx-field" style="margin-top:1rem"><label for="spNote">Note (what it does, when to use it, what to check first)</label><textarea class="form-control" id="spNote" rows="3" maxlength="2000">${esc(e.note || '')}</textarea></div>
          <div class="fx-field" style="margin-top:1rem;max-width:320px"><label for="spShare">Who can see it</label><select class="form-control" id="spShare">
            <option value="private" ${(e.share || 'private') === 'private' ? 'selected' : ''}>Only me</option><option value="custom" ${e.share === 'custom' ? 'selected' : ''}>Chosen people and teams</option><option value="all" ${e.share === 'all' ? 'selected' : ''}>Everyone on this ShellMan</option></select></div>
          <div class="fx-field" id="spWhoBox" style="margin-top:1rem" ${e.share === 'custom' ? '' : 'hidden'}><label>Share with</label>
            <div class="fx-chips" id="spWho">${data.people.map(p => `<label class="fx-check"><input type="checkbox" data-t="user" data-id="${p.id}" ${has('user', p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('')}
              ${data.teams.map(t => `<label class="fx-check"><input type="checkbox" data-t="team" data-id="${t.id}" ${has('team', t.id) ? 'checked' : ''}> ${esc(t.name)} <span class="fx-muted">(team)</span></label>`).join('')}
              ${!data.people.length && !data.teams.length ? '<span class="fx-muted">No other accounts or teams yet.</span>' : ''}</div></div>
          <div class="fx-desc" style="margin-top:1rem">Do not save passwords or keys here. People you share with can read the whole command.</div>
          <div class="fx-desc fx-bad" id="spErr" style="min-height:1.2em;margin-top:.4rem"></div>
          <div class="fx-actions"><button class="btn btn-primary" id="spSave">Save</button><button class="btn btn-secondary" id="spCancel">Cancel</button></div></div>`;
        const R = (s) => box.querySelector(s);
        R('#spShare').onchange = (ev) => { R('#spWhoBox').hidden = ev.target.value !== 'custom'; };
        R('#spCancel').onclick = () => { editing = null; paint(); };
        R('#spSave').onclick = async () => {
          const payload = { title: R('#spTitle').value, command: R('#spCmd').value, note: R('#spNote').value, share: R('#spShare').value,
            with: [...box.querySelectorAll('#spWho input:checked')].map(i => ({ type: i.dataset.t, id: Number(i.dataset.id) })) };
          const d = isNew ? await api('/api/scratchpad', 'POST', payload) : await api('/api/scratchpad/' + e.id, 'PUT', payload);
          if (!d.success) { R('#spErr').textContent = d.error || 'Could not save'; return; }
          toast('Saved', 'success'); editing = null; load();
        };
        R('#spTitle').focus();
      };

      const load = async () => {
        const d = await api('/api/scratchpad');
        if (!d.success) { root.innerHTML = `<div class="fx-card fx-empty fx-bad">${esc(d.error || 'The scratchpad could not be loaded')}</div>`; return; }
        data = d; paint();
        if (params.command && !prefilled) { prefilled = true; editing = { command: params.command, title: params.title || '' }; paint(); }
      };
      load();
    }
  });
};
