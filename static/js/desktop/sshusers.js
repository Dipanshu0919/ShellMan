/* Users & SSH Keys: login accounts on the server, their authorized_keys, disable / enable, new user. Administrators only. */
DesktopAppsController.prototype.launchSshUsers = function (params = {}) {
  const { esc, api, toast, confirm, ago, cache } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/sshusers`;
  WindowManager.createWindow({
    appId: 'sshusers', multiInstance: false,
    title: `Users & SSH Keys - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="3.2"/><path d="M2.5 20c0-3 2.5-5.5 5.5-5.5M12 14l8-8m-3 3 2 2m-5 1 2 2"/></svg>',
    width: 980, height: 700, minWidth: 440, minHeight: 380,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-card">
        <div class="fx-title"><span>Accounts on ${esc(this.serverName)}</span><span class="fx-actions"><button class="btn btn-secondary" id="uReload">Reload</button><button class="btn btn-primary" id="uNew">New user</button></span></div>
        <div class="fx-desc" id="uInfo"></div>
      </div>
      <div id="uList"></div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      let data = null;
      const KEYHELP = 'Paste one public key on a single line, for example: ssh-ed25519 AAAA… name@computer';

      const promptKey = async (title, message) => DesktopModal.prompt({ title, message, placeholder: 'ssh-ed25519 AAAA… name@computer' });

      const render = () => {
        const list = data.users;
        R('#uInfo').innerHTML = `ShellMan connects as <b>${esc(data.ssh_user)}</b>. ${data.root ? 'It has root rights here, so every account can be changed.' : 'It does <b>not</b> have root or passwordless sudo, so only its own keys can be changed and other accounts may show no keys.'}
          Only accounts that can log in are listed.`;
        if (!list.length) { R('#uList').innerHTML = '<div class="fx-card fx-empty">No login accounts found.</div>'; return; }
        R('#uList').innerHTML = list.map(u => `
          <div class="fx-card" data-u="${esc(u.name)}">
            <div class="fx-title"><span class="fx-mono">${esc(u.name)}</span>
              <span class="fx-actions">
                ${u.sudo ? '<span class="fx-tag warn">ADMIN</span>' : ''}${u.disabled ? '<span class="fx-tag bad">DISABLED</span>' : ''}${!u.can_login ? '<span class="fx-tag">NO SHELL</span>' : ''}${u.name === data.ssh_user ? '<span class="fx-tag info">SHELLMAN</span>' : ''}
                <button class="btn btn-secondary" data-act="addkey">Add key</button>
                ${u.name !== data.ssh_user && u.name !== 'root' ? `<button class="btn btn-secondary" data-act="${u.disabled ? 'enable' : 'disable'}">${u.disabled ? 'Enable' : 'Disable'}</button>` : ''}
              </span></div>
            <div class="fx-desc">${esc(u.home)} · ${esc(u.shell)}${u.groups.length ? ' · groups: ' + esc(u.groups.join(', ')) : ''}${u.last_login ? '<br>Last login: ' + esc(u.last_login.replace(/\s+/g, ' ')) : ''}</div>
            ${u.keys.length ? `<div class="fx-wrap" style="margin-top:.8rem"><table class="fx-table"><thead><tr><th>Type</th><th>Fingerprint</th><th>Comment</th><th></th></tr></thead><tbody>${u.keys.map(k => `
              <tr><td class="fx-muted nw">${esc(k.type)}</td><td class="fx-mono">${esc(k.fingerprint)}</td><td>${esc(k.comment)}${k.options ? ' <span class="fx-tag" title="' + esc(k.options) + '">OPTIONS</span>' : ''}</td>
              <td class="nw"><button class="btn btn-secondary" data-rm="${esc(k.fingerprint)}" style="height:28px;padding:0 .7rem">Remove</button></td></tr>`).join('')}</tbody></table></div>`
              : '<div class="fx-desc" style="margin-top:.7rem">No authorized keys' + (data.root || u.name === data.ssh_user ? '.' : ' (or not readable without root).') + '</div>'}
          </div>`).join('');
        body.querySelectorAll('[data-u]').forEach(card => {
          const name = card.dataset.u;
          card.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(name, b.dataset.act));
          card.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => removeKey(name, b.dataset.rm));
        });
      };

      const load = async () => {
        const r = await api(base);
        if (!r.success) { R('#uList').innerHTML = `<div class="fx-card fx-empty">${esc(r.error || 'Could not read the accounts.')}</div>`; return; }
        data = r; cache.set(`sshusers:${self.serverId}`, r); render();
      };
      const act = async (user, a) => {
        if (a === 'addkey') {
          const key = await promptKey('Add SSH key', `Add a public key to ${user}. ${KEYHELP}`);
          if (!key) return;
          const r = await api(`${base}/keys`, 'POST', { user, key });
          toast(r.success ? 'Key added' : (r.error || 'Failed'), r.success ? 'success' : 'error');
        } else {
          const dis = a === 'disable';
          if (!(await confirm({ title: dis ? 'Disable account' : 'Enable account', isDanger: dis, confirmText: dis ? 'Disable' : 'Enable',
            message: dis ? `Disable ${user}? Its password is locked and the account expires, so password and key logins both stop. Files and keys are kept.` : `Enable ${user} again?` }))) return;
          const r = await api(`${base}/state`, 'POST', { user, action: a });
          toast(r.success ? (dis ? 'Account disabled' : 'Account enabled') : (r.error || 'Failed'), r.success ? 'success' : 'error');
        }
        load();
      };
      const removeKey = async (user, fingerprint) => {
        if (!(await confirm({ title: 'Remove SSH key', isDanger: true, confirmText: 'Remove',
          message: `Remove this key from ${user}?\n${fingerprint}\n\nWhoever uses it can no longer log in as ${user}. If it is the key ShellMan uses to connect, ShellMan loses access.` }))) return;
        const r = await api(`${base}/keys/remove`, 'POST', { user, fingerprint });
        toast(r.success ? 'Key removed' : (r.error || 'Failed'), r.success ? 'success' : 'error');
        load();
      };
      R('#uReload').onclick = load;
      R('#uNew').onclick = async () => {
        const user = await DesktopModal.prompt({ title: 'New user', message: 'User name (lowercase letters, digits, "_" and "-"). The account gets a home folder and a bash shell, but no password.', placeholder: 'deploy2' });
        if (!user) return;
        const key = await promptKey('Public key (optional)', `Add a public key so ${user} can log in. Leave empty to add one later. ${KEYHELP}`);
        const sudo = await confirm({ title: 'Administrator rights', message: `Add ${user} to the sudo group (administrator)?`, confirmText: 'Yes, add to sudo', cancelText: 'No' });
        const r = await api(`${base}/create`, 'POST', { user: user.trim(), key: (key || '').trim(), sudo: !!sudo });
        toast(r.success ? (r.warning || 'User created') : (r.error || 'Failed'), r.success && !r.warning ? 'success' : (r.success ? 'warning' : 'error'));
        load();
      };
      const hit = cache.get(`sshusers:${self.serverId}`);
      if (hit) { data = hit.v; render(); R('#uInfo').innerHTML += ` <span class="fx-muted">${esc(cache.stamp(hit))}. Press Reload for fresh data.</span>`; }
      else R('#uList').innerHTML = '<div class="fx-card fx-empty">Nothing loaded yet. Press "Reload" to read the accounts.</div>';
    }
  });
};
