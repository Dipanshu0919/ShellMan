/* ShellMan: Team Access (administrators only).
 * Several people share one ShellMan. Members get their own login (role "Member"); here the admin decides,
 * per member or per team, which server they see and which apps they may open on it. Everything else stays locked
 * on their desktop with a "Request access" button; requests land in the Requests tab.
 * Server side: routes/access.py, services/access.py (rules are enforced there, not in this file).
 */
(function () {
  'use strict';
  if (window.TeamAccessUI) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'success'); };
  const call = async (url, method, body) => {
    const opt = { method: method || 'GET', headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(url, opt);
    let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok && !j.error) j.error = `HTTP ${r.status}`;
    return j;
  };
  const label = (id) => { const a = (window.SHELLMAN_APPS || []).find((x) => x.id === id); return a ? (a.shortTitle || a.title) : id; };
  const DURATIONS = [['', 'Permanent'], ['1', '1 hour'], ['8', '8 hours'], ['24', '1 day'], ['168', '7 days'], ['720', '30 days']];
  // the examples from the brief, as one-click starting points
  const PRESETS = [
    ['Developer', ['terminal', 'files', 'code', 'git']],
    ['Support', ['logs', 'overview']],
    ['DevOps', ['services', 'git', 'docker', 'logs', 'overview']],
  ];
  const when = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const left = (iso) => {
    const s = (new Date(iso).getTime() - Date.now()) / 1000;
    if (s <= 0) return 'expired';
    return s < 3600 ? Math.ceil(s / 60) + ' min left' : s < 172800 ? Math.round(s / 3600) + ' h left' : Math.round(s / 86400) + ' days left';
  };
  const CARD = 'border:1px solid var(--sm-line-strong); border-radius:8px; background:var(--bg-surface, var(--bg-system));';
  const MUTED = 'font-size:.72rem; color:var(--text-muted);';
  const chip = (t) => `<span style="font-size:.66rem; font-weight:600; padding:2px 8px; border-radius:999px; border:1px solid var(--sm-line-strong); color:var(--text-secondary); white-space:nowrap;">${esc(t)}</span>`;

  DesktopAppsController.prototype.launchTeamAccess = function () {
    const id = 'ta_' + Date.now();
    return WindowManager.createWindow({
      appId: 'teamaccess',
      title: 'Team Access',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.5a3 3 0 0 1 0 5.5M17.5 14.3c2 .7 3.5 2.6 3.5 5.7"/></svg>',
      width: 940, height: 600, minWidth: 360, minHeight: 360,
      contentHtml: `<div id="${id}" style="height:100%; display:flex; flex-direction:column; background:var(--bg-canvas); color:var(--text-primary); min-height:0;"></div>`,
      onInit: (bodyEl) => {
        const root = bodyEl.querySelector(`#${id}`);
        let tab = 'rules', data = null, reqs = [], view = null;
        const U = (i) => (data.users.find((u) => u.id === i) || {}).username || '(deleted)';
        const S = (i) => (data.servers.find((s) => s.id === i) || {}).name || `Server ${i}`;
        const T = (i) => (data.teams.find((t) => t.id === i) || {}).name || '(deleted)';
        const members = () => data.users.filter((u) => u.role === 'member');

        async function load() {
          const [o, r] = await Promise.all([call('/api/access/overview'), call('/api/access/requests')]);
          if (!o.success) { root.innerHTML = `<div style="padding:2rem; color:var(--c-bad); font-size:.82rem;">${esc(o.error || 'Could not load')}</div>`; return; }
          data = o; reqs = r.requests || [];
          if (window.DesktopAccessAdmin) window.DesktopAccessAdmin.setPending(o.pending);
          view = null; draw();
        }

        function shell(inner) {
          const pend = data.pending;
          const tabs = [['rules', 'Access rules'], ['teams', 'Teams'], ['requests', 'Requests' + (pend ? ` (${pend})` : '')], ['people', 'Members']];
          root.innerHTML = `
            <div style="display:flex; align-items:center; gap:.4rem; flex-wrap:wrap; padding:.6rem .9rem; border-bottom:1px solid var(--sm-line-strong); background:var(--bg-system); flex:0 0 auto;">
              ${tabs.map(([k, t]) => `<button type="button" class="btn ${tab === k ? 'btn-primary' : 'btn-ghost'} btn-sm" data-tab="${k}">${esc(t)}</button>`).join('')}
            </div>
            <div style="flex:1 1 auto; min-height:0; overflow:auto; padding:1rem;">${inner}</div>`;
          root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; view = null; draw(); }; });
        }

        function draw() {
          if (view) return view();
          if (tab === 'rules') return drawRules();
          if (tab === 'teams') return drawTeams();
          if (tab === 'requests') return drawRequests();
          return drawPeople();
        }

        // what a member also gets through their teams (edited on the team, shown here so nothing looks hidden)
        function inherited(uid) {
          const tids = data.teams.filter((t) => t.members.includes(uid)).map((t) => t.id);
          const gs = data.grants.filter((g) => g.subject_type === 'team' && tids.includes(g.subject_id));
          return gs.map((g) => `<div style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; padding:.5rem 0; border-top:1px solid var(--sm-line-strong); margin-top:.5rem; opacity:.85;">
            <span style="flex:0 0 130px; font-weight:600; font-size:.78rem;">${esc(S(g.server_id))}</span>
            <span style="flex:1 1 240px; display:flex; gap:.3rem; flex-wrap:wrap;">${g.apps.includes('*') ? chip('Every app') : g.apps.map((a) => chip(label(a))).join('')}</span>
            <span style="${MUTED}">from team ${esc(T(g.subject_id))}</span></div>`).join('');
        }

        // ── access rules ──────────────────────────────────────────────────────
        function drawRules() {
          const subjects = [];
          members().forEach((u) => subjects.push({ type: 'user', id: u.id, name: u.username }));
          data.teams.forEach((t) => subjects.push({ type: 'team', id: t.id, name: t.name }));
          const rows = subjects.map((s) => {
            const gs = data.grants.filter((g) => g.subject_type === s.type && g.subject_id === s.id);
            return `<div style="${CARD} padding:.7rem .85rem; margin-bottom:.7rem;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap;">
                <div style="font-weight:700; font-size:.84rem;">${esc(s.name)} ${chip(s.type === 'team' ? 'Team' : 'Member')}</div>
                <button type="button" class="btn btn-secondary btn-xs" data-add="${s.type}:${s.id}">Add server</button>
              </div>
              ${s.type === 'user' ? inherited(s.id) : ''}
              ${(gs.length || (s.type === 'user' && inherited(s.id))) ? gs.map((g) => `
                <div data-gid="${g.id}" style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; padding:.5rem 0; border-top:1px solid var(--sm-line-strong); margin-top:.5rem;">
                  <span style="flex:0 0 130px; font-weight:600; font-size:.78rem;">${esc(S(g.server_id))}</span>
                  <span style="flex:1 1 240px; display:flex; gap:.3rem; flex-wrap:wrap;">${g.apps.includes('*') ? chip('Every app') : g.apps.map((a) => chip(label(a))).join('')}</span>
                  ${g.expires_at ? `<span style="${MUTED}">${esc(left(g.expires_at))}</span>` : ''}
                  <button type="button" class="btn btn-ghost btn-xs" data-edit="${g.id}">Edit</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-del="${g.id}" style="color:var(--c-bad);">Remove</button>
                </div>`).join('') : `<div style="${MUTED} margin-top:.4rem;">No servers of its own yet. This ${s.type === 'team' ? 'team' : 'member'} sees nothing.</div>`}
            </div>`;
          }).join('');
          shell(`
            <div style="${MUTED} margin-bottom:.8rem; line-height:1.5;">Each rule gives one member or team a set of apps on one server. The same person can have different rules on Staging and on Production. Everything not listed stays locked, and they can ask for it with <b>Request access</b>.</div>
            ${subjects.length ? rows : `<div style="text-align:center; padding:2.5rem 1rem; ${MUTED}">No members yet. Add one in the <b>Members</b> tab, then give them access here.</div>`}`);
          root.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => { const [t, i] = b.dataset.add.split(':'); ruleForm(null, t, Number(i)); }; });
          root.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => ruleForm(data.grants.find((g) => g.id === Number(b.dataset.edit))); });
          root.querySelectorAll('[data-del]').forEach((b) => {
            b.onclick = async () => {
              const ok = await DesktopModal.confirm({ title: 'Remove rule', message: 'Remove this rule? They lose these apps on that server right away.', confirmText: 'Remove', isDanger: true });
              if (!ok) return;
              await call(`/api/access/grants/${b.dataset.del}`, 'DELETE'); toast('Rule removed', 'info'); load();
            };
          });
        }

        function ruleForm(grant, stype, sid) {
          view = () => {
            const cur = grant || { subject_type: stype, subject_id: sid, server_id: (data.servers[0] || {}).id, apps: [], expires_at: null };
            const picked = new Set(cur.apps.includes('*') ? data.grantable : cur.apps);
            const subjName = cur.subject_type === 'team' ? 'team ' + T(cur.subject_id) : U(cur.subject_id);
            // servers this subject already has a rule for cannot be added twice
            const taken = new Set(data.grants.filter((g) => g.subject_type === cur.subject_type && g.subject_id === cur.subject_id && (!grant || g.id !== grant.id)).map((g) => g.server_id));
            const free = data.servers.filter((s) => !taken.has(s.id));
            shell(`
              <div style="max-width:720px;">
                <div style="font-weight:700; font-size:.9rem; margin-bottom:.8rem;">${grant ? 'Edit rule' : 'New rule'} for ${esc(subjName)}</div>
                ${free.length ? `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:.8rem;">
                  <div><label style="${MUTED} display:block; margin-bottom:.25rem;">Server</label>
                    <select class="form-control" id="taSrv" style="width:100%;" ${grant ? 'disabled' : ''}>${free.map((s) => `<option value="${s.id}" ${s.id === cur.server_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
                  <div><label style="${MUTED} display:block; margin-bottom:.25rem;">Access lasts</label>
                    <select class="form-control" id="taDur" style="width:100%;">${DURATIONS.map(([v, t]) => `<option value="${v}" ${(!cur.expires_at && v === '') ? 'selected' : ''}>${t}</option>`).join('')}</select>
                    ${grant && cur.expires_at ? `<div style="${MUTED} margin-top:.25rem;">Now: ${esc(left(cur.expires_at))}. Pick a length to restart it.</div>` : ''}</div>
                </div>
                <div style="margin-top:1rem;">
                  <div style="display:flex; align-items:center; gap:.4rem; flex-wrap:wrap; margin-bottom:.5rem;">
                    <span style="${MUTED}">Start from</span>
                    ${PRESETS.map(([n]) => `<button type="button" class="btn btn-ghost btn-xs" data-preset="${esc(n)}">${esc(n)}</button>`).join('')}
                    <button type="button" class="btn btn-ghost btn-xs" data-preset="__all">Every app</button>
                    <button type="button" class="btn btn-ghost btn-xs" data-preset="__none">Clear</button>
                  </div>
                  <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(190px, 1fr)); gap:.35rem .8rem;">
                    ${data.grantable.map((a) => `<label style="display:flex; align-items:center; gap:.45rem; font-size:.78rem; cursor:pointer;"><input type="checkbox" data-app="${a}" ${picked.has(a) ? 'checked' : ''}>${esc(label(a))}</label>`).join('')}
                  </div>
                </div>
                <div id="taErr" style="display:none; color:var(--c-bad); font-size:.75rem; margin-top:.7rem;"></div>
                <div style="display:flex; gap:.5rem; margin-top:1rem;">
                  <button type="button" class="btn btn-primary btn-sm" id="taSave">${grant ? 'Save rule' : 'Add rule'}</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="taBack">Cancel</button>
                </div>` : `<div style="${MUTED}">${esc(subjName)} already has a rule for every server. Edit one of them instead.</div>
                <div style="margin-top:1rem;"><button type="button" class="btn btn-ghost btn-sm" id="taBack">Back</button></div>`}
              </div>`);
            const q = (s) => root.querySelector(s);
            q('#taBack').onclick = () => { view = null; draw(); };
            root.querySelectorAll('[data-preset]').forEach((b) => {
              b.onclick = () => {
                const k = b.dataset.preset;
                const set = k === '__all' ? data.grantable : k === '__none' ? [] : (PRESETS.find((p) => p[0] === k) || [0, []])[1];
                root.querySelectorAll('[data-app]').forEach((c) => { c.checked = set.includes(c.dataset.app); });
              };
            });
            const save = q('#taSave');
            if (!save) return;
            save.onclick = async () => {
              const apps = [...root.querySelectorAll('[data-app]')].filter((c) => c.checked).map((c) => c.dataset.app);
              const body = { subject_type: cur.subject_type, subject_id: cur.subject_id, server_id: Number(q('#taSrv').value), apps: apps.length === data.grantable.length ? ['*'] : apps };
              if (!grant || q('#taDur').value !== '' || grant.expires_at) body.expires_hours = q('#taDur').value || null;
              if (grant && grant.expires_at && q('#taDur').value === '') body.expires_hours = null;
              save.disabled = true;
              const r = grant ? await call(`/api/access/grants/${grant.id}`, 'PUT', body) : await call('/api/access/grants', 'POST', body);
              save.disabled = false;
              if (!r.success) { const e = q('#taErr'); e.textContent = r.error || 'Could not save'; e.style.display = 'block'; return; }
              toast('Rule saved'); load();
            };
          };
          draw();
        }

        // ── teams ─────────────────────────────────────────────────────────────
        function drawTeams() {
          shell(`
            <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; margin-bottom:.8rem;">
              <div style="${MUTED} line-height:1.5;">A team gets one rule and everyone in it follows it. Put members in a team such as Developers or Support, then give the team its servers in <b>Access rules</b>.</div>
              <button type="button" class="btn btn-primary btn-sm" id="taNewTeam">New team</button>
            </div>
            ${data.teams.length ? data.teams.map((t) => `
              <div style="${CARD} padding:.7rem .85rem; margin-bottom:.6rem; display:flex; align-items:center; gap:.6rem; flex-wrap:wrap;">
                <span style="flex:0 0 150px; font-weight:700; font-size:.84rem;">${esc(t.name)}</span>
                <span style="flex:1 1 200px; display:flex; gap:.3rem; flex-wrap:wrap;">${t.members.length ? t.members.map((m) => chip(U(m))).join('') : `<span style="${MUTED}">No members</span>`}</span>
                <button type="button" class="btn btn-ghost btn-xs" data-tedit="${t.id}">Edit</button>
                <button type="button" class="btn btn-ghost btn-xs" data-tdel="${t.id}" style="color:var(--c-bad);">Delete</button>
              </div>`).join('') : `<div style="text-align:center; padding:2.5rem 1rem; ${MUTED}">No teams yet.</div>`}`);
          root.querySelector('#taNewTeam').onclick = () => teamForm(null);
          root.querySelectorAll('[data-tedit]').forEach((b) => { b.onclick = () => teamForm(data.teams.find((t) => t.id === Number(b.dataset.tedit))); });
          root.querySelectorAll('[data-tdel]').forEach((b) => {
            b.onclick = async () => {
              const ok = await DesktopModal.confirm({ title: 'Delete team', message: 'Delete this team and its rules? Its members lose the access it gave them.', confirmText: 'Delete', isDanger: true });
              if (!ok) return;
              await call(`/api/access/teams/${b.dataset.tdel}`, 'DELETE'); toast('Team deleted', 'info'); load();
            };
          });
        }

        function teamForm(team) {
          view = () => {
            const mem = new Set(team ? team.members : []);
            shell(`
              <div style="max-width:560px;">
                <div style="font-weight:700; font-size:.9rem; margin-bottom:.8rem;">${team ? 'Edit team' : 'New team'}</div>
                <label style="${MUTED} display:block; margin-bottom:.25rem;">Name</label>
                <input class="form-control" id="tmName" maxlength="60" value="${esc(team ? team.name : '')}" placeholder="Developers" style="width:100%;">
                <label style="${MUTED} display:block; margin:.9rem 0 .35rem;">Members in this team</label>
                ${members().length ? `<div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:.35rem .8rem;">
                  ${members().map((u) => `<label style="display:flex; align-items:center; gap:.45rem; font-size:.78rem; cursor:pointer;"><input type="checkbox" data-m="${u.id}" ${mem.has(u.id) ? 'checked' : ''}>${esc(u.username)}</label>`).join('')}</div>`
                : `<div style="${MUTED}">No member accounts yet. Add them in the Members tab.</div>`}
                <div id="tmErr" style="display:none; color:var(--c-bad); font-size:.75rem; margin-top:.7rem;"></div>
                <div style="display:flex; gap:.5rem; margin-top:1rem;">
                  <button type="button" class="btn btn-primary btn-sm" id="tmSave">${team ? 'Save team' : 'Create team'}</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="tmBack">Cancel</button>
                </div>
              </div>`);
            root.querySelector('#tmBack').onclick = () => { view = null; draw(); };
            root.querySelector('#tmSave').onclick = async () => {
              const body = { name: root.querySelector('#tmName').value, members: [...root.querySelectorAll('[data-m]')].filter((c) => c.checked).map((c) => Number(c.dataset.m)) };
              const r = team ? await call(`/api/access/teams/${team.id}`, 'PUT', body) : await call('/api/access/teams', 'POST', body);
              if (!r.success) { const e = root.querySelector('#tmErr'); e.textContent = r.error || 'Could not save'; e.style.display = 'block'; return; }
              toast('Team saved'); load();
            };
          };
          draw();
        }

        // ── requests ──────────────────────────────────────────────────────────
        function drawRequests() {
          const pending = reqs.filter((r) => r.status === 'pending');
          const done = reqs.filter((r) => r.status !== 'pending').slice(0, 15);
          shell(`
            <div style="${MUTED} margin-bottom:.8rem;">A member who clicks a locked app and presses Request access shows up here. Approving adds the app to that member's own rule for that server.</div>
            ${pending.length ? pending.map((r) => `
              <div data-rid="${r.id}" style="${CARD} padding:.7rem .85rem; margin-bottom:.6rem;">
                <div style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap;">
                  <b style="font-size:.84rem;">${esc(r.username)}</b><span style="${MUTED}">wants</span>${chip(label(r.app_id))}<span style="${MUTED}">on</span>${chip(r.server)}
                  <span style="${MUTED} margin-left:auto;">${esc(when(r.created_at))}</span>
                </div>
                ${r.note ? `<div style="font-size:.76rem; margin-top:.4rem; color:var(--text-secondary); overflow-wrap:anywhere;">"${esc(r.note)}"</div>` : ''}
                <div style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; margin-top:.6rem;">
                  <select class="form-control" data-dur style="width:auto; font-size:.76rem; padding:.28rem .5rem;">${DURATIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
                  <button type="button" class="btn btn-primary btn-xs" data-act="approve">Approve</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-act="deny" style="color:var(--c-bad);">Deny</button>
                </div>
              </div>`).join('') : `<div style="text-align:center; padding:2rem 1rem; ${MUTED}">No requests waiting.</div>`}
            ${done.length ? `<div style="font-weight:700; font-size:.78rem; margin:1.1rem 0 .5rem;">Answered</div>` + done.map((r) => `
              <div style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; padding:.35rem 0; border-top:1px solid var(--sm-line-strong); font-size:.76rem;">
                <b>${esc(r.username)}</b> ${chip(label(r.app_id))} ${chip(r.server)}
                <span style="color:${r.status === 'approved' ? 'var(--c-ok)' : 'var(--c-bad)'}; font-weight:600;">${esc(r.status)}</span>
                <span style="${MUTED}">by ${esc(r.decided_by)} · ${esc(when(r.decided_at))}</span>
              </div>`).join('') : ''}`);
          root.querySelectorAll('[data-rid]').forEach((card) => {
            card.querySelectorAll('[data-act]').forEach((b) => {
              b.onclick = async () => {
                const body = { action: b.dataset.act, expires_hours: card.querySelector('[data-dur]').value || null };
                b.disabled = true;
                const r = await call(`/api/access/requests/${card.dataset.rid}/decide`, 'POST', body);
                if (!r.success) { toast(r.error || 'Could not answer', 'error'); b.disabled = false; return; }
                toast(b.dataset.act === 'approve' ? 'Access granted' : 'Request denied', 'info'); load();
              };
            });
          });
        }

        // ── members ─────────────────────────────────────────────────────────
        function drawPeople() {
          const rows = data.users;
          shell(`
            <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; margin-bottom:.8rem;">
              <div style="${MUTED} line-height:1.5;">Give each member their own login. An <b>Member</b> account starts with no access: you decide the servers and apps in <b>Access rules</b>. Administrators and viewers are managed in Settings.</div>
              <button type="button" class="btn btn-primary btn-sm" id="taNewEmp">Add member</button>
            </div>
            <div id="taEmpForm"></div>
            ${rows.map((u) => `
              <div style="${CARD} padding:.6rem .85rem; margin-bottom:.5rem; display:flex; align-items:center; gap:.6rem; flex-wrap:wrap;">
                <span style="flex:0 0 160px; font-weight:700; font-size:.82rem; overflow-wrap:anywhere;">${esc(u.username)}</span>
                ${chip(u.role === 'member' ? 'Member' : u.role === 'admin' ? 'Administrator' : 'Viewer')}
                <span style="${MUTED}">${u.role === 'member' ? esc(summary(u.id)) : ''}</span>
                ${u.role === 'member' ? `<span style="margin-left:auto; display:flex; gap:.4rem;">
                  <button type="button" class="btn btn-ghost btn-xs" data-pw="${u.id}">Reset password</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-rm="${u.id}" style="color:var(--c-bad);">Delete</button></span>` : ''}
              </div>`).join('')}`);
          root.querySelector('#taNewEmp').onclick = () => {
            const box = root.querySelector('#taEmpForm');
            if (box.innerHTML) { box.innerHTML = ''; return; }
            box.innerHTML = `<div style="${CARD} padding:.8rem .9rem; margin-bottom:.8rem; display:flex; gap:.6rem; flex-wrap:wrap; align-items:flex-end;">
              <div style="flex:1 1 180px;"><label style="${MUTED} display:block; margin-bottom:.25rem;">Username</label><input class="form-control" id="emName" autocomplete="off" placeholder="rahul" style="width:100%;"></div>
              <div style="flex:1 1 180px;"><label style="${MUTED} display:block; margin-bottom:.25rem;">Password</label><input class="form-control" id="emPass" type="password" autocomplete="new-password" style="width:100%;"></div>
              <button type="button" class="btn btn-primary btn-sm" id="emSave">Create</button></div>
              <div id="emErr" style="display:none; color:var(--c-bad); font-size:.75rem; margin:-.4rem 0 .8rem;"></div>`;
            box.querySelector('#emSave').onclick = async () => {
              const r = await call('/api/users', 'POST', { username: box.querySelector('#emName').value.trim(), password: box.querySelector('#emPass').value, role: 'member' });
              if (!r.success) { const e = box.querySelector('#emErr'); e.textContent = r.error || 'Could not create'; e.style.display = 'block'; return; }
              toast('Member added'); load();
            };
          };
          root.querySelectorAll('[data-pw]').forEach((b) => {
            b.onclick = () => {
              const row = b.closest('div[style*="border:1px"]');
              const open = row.nextElementSibling && row.nextElementSibling.classList.contains('ta-pw');
              if (open) { row.nextElementSibling.remove(); return; }
              const box = document.createElement('div');
              box.className = 'ta-pw';
              box.style.cssText = 'display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; margin:-.2rem 0 .6rem;';
              box.innerHTML = `<input class="form-control" type="password" autocomplete="new-password" placeholder="New password for ${esc(U(Number(b.dataset.pw)))}" style="flex:1 1 220px;">
                <button type="button" class="btn btn-primary btn-xs">Save password</button>`;
              row.after(box);
              const inp = box.querySelector('input'); inp.focus();
              box.querySelector('button').onclick = async () => {
                const r = await call(`/api/users/${b.dataset.pw}`, 'PUT', { password: inp.value });
                toast(r.success ? 'Password changed. They are signed out.' : (r.error || 'Could not change'), r.success ? 'success' : 'error');
                if (r.success) box.remove();
              };
            };
          });
          root.querySelectorAll('[data-rm]').forEach((b) => {
            b.onclick = async () => {
              const ok = await DesktopModal.confirm({ title: 'Delete member', message: `Delete ${U(Number(b.dataset.rm))}? Their rules and requests are removed too. This cannot be undone.`, confirmText: 'Delete', isDanger: true });
              if (!ok) return;
              const r = await call(`/api/users/${b.dataset.rm}`, 'DELETE');
              toast(r.success ? 'Member deleted' : (r.error || 'Could not delete'), r.success ? 'info' : 'error'); load();
            };
          });
        }
        function summary(uid) {
          const teams = data.teams.filter((t) => t.members.includes(uid)).map((t) => t.name);
          const own = data.grants.filter((g) => g.subject_type === 'user' && g.subject_id === uid).map((g) => S(g.server_id));
          const viaTeam = data.grants.filter((g) => g.subject_type === 'team' && teams.includes(T(g.subject_id))).map((g) => S(g.server_id));
          const servers = [...new Set(own.concat(viaTeam))];
          return (teams.length ? 'Team: ' + teams.join(', ') + ' · ' : '') + (servers.length ? 'Servers: ' + servers.join(', ') : 'No servers yet');
        }

        load();
      },
    });
  };
  window.TeamAccessUI = true;
})();
