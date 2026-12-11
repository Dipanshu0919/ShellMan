/**
 * ShellMan OS: System Settings, 2FA & Server Node Management (settings.js)
 */

DesktopAppsController.prototype.launchSettings = function (params = {}) {
    const existing = WindowManager.getWindowByAppId('settings');
    if (existing) {
      if (existing.isMinimized) WindowManager.restoreWindow(existing.id);
      WindowManager.focusWindow(existing.id);
      if (params.tab && existing._switchTab) {
        existing._switchTab(params.tab);
      }
      return existing;
    }

    const setWinId = 'settings_' + Date.now();
    let currentTab = params.tab || 'servers';
    let serversList = window.DesktopServersList ? [...window.DesktopServersList] : [];

    const fetch = RequestScope.next(); // requests of this window are cancelled when it closes
    return WindowManager.createWindow({
      appId: 'settings',
      multiInstance: false,
      title: 'System Settings',
      icon: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3.5" fill="rgba(56,189,248,0.2)" stroke="#38bdf8" stroke-width="1.8"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      width: 920,
      height: 600,
      minWidth: 720,
      minHeight: 460,
      contentHtml: `
        <div class="settings-app-container" id="settingsContainer_${setWinId}">
          <!-- Left Navigation Sidebar -->
          <nav class="settings-sidebar">
            <div class="settings-sidebar-header">System Settings</div>
            <div class="settings-nav-item active" data-tab="servers" id="tabNav_servers_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>
              <span>Server Nodes</span>
            </div>
            <div class="settings-nav-item" data-tab="admin" id="tabNav_admin_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
              <span>Admin & Security</span>
            </div>
            <div class="settings-nav-item" data-tab="appearance" id="tabNav_appearance_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><path d="M12 2a14.5 14.5 0 0 0 0 20 10 10 0 0 0 0-20"></path></svg>
              <span>Appearance</span>
            </div>
            <div class="settings-nav-item" data-tab="alerts" id="tabNav_alerts_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
              <span>Health Alerts</span>
            </div>
            <div class="settings-nav-item" data-tab="backup" id="tabNav_backup_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Backup & Export</span>
            </div>
            <div class="settings-nav-item" data-tab="audit" id="tabNav_audit_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>
              <span>Audit Log</span>
            </div>
            <div class="settings-nav-item" data-tab="termlog" id="tabNav_termlog_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>
              <span>Terminal Recordings</span>
            </div>
            <div class="settings-nav-item" data-tab="pwa" id="tabNav_pwa_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Desktop App (PWA)</span>
            </div>
            <div class="settings-nav-item" data-tab="about" id="tabNav_about_${setWinId}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
              <span>About ShellMan</span>
            </div>
          </nav>

          <!-- Right Content Pane -->
          <div class="settings-content-pane" id="tabContent_${setWinId}">
            <!-- Content will be rendered dynamically -->
          </div>
        </div>
      `,
      onInit: (bodyEl, winObj) => {
        const container = bodyEl.querySelector(`#settingsContainer_${setWinId}`);
        const contentPane = bodyEl.querySelector(`#tabContent_${setWinId}`);

        // Helper to load servers from API
        const loadServers = async () => {
          try {
            const resp = await fetch('/api/servers/list');
            const res = await resp.json();
            if (res.success && res.servers) {
              serversList = res.servers;
              window.DesktopServersList = res.servers;
            }
          } catch (_) {}
        };

        // Render Server Nodes Tab
        const renderServersTab = async () => {
          contentPane.innerHTML = `
            <div>
              <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.4rem;">
                <div>
                  <h3 class="settings-section-title">Server Nodes Management</h3>
                  <p class="settings-section-desc">Manage SSH credentials, ports, authentication keys, and remote VPS endpoints.</p>
                </div>
                <button class="btn btn-primary btn-sm" id="addNewServerBtn_${setWinId}" style="display:flex; align-items:center; gap:0.4rem;">
                  <svg style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                  Add Server Node
                </button>
              </div>

              <div id="serversListContainer_${setWinId}">
                <div style="text-align:center; padding:3rem; color:var(--text-muted);">
                  <span class="spinner-border spinner-border-sm" style="margin-right:8px;"></span>Loading servers...
                </div>
              </div>
            </div>
          `;

          await loadServers();

          const listContainer = contentPane.querySelector(`#serversListContainer_${setWinId}`);
          if (!serversList || serversList.length === 0) {
            listContainer.innerHTML = `
              <div class="settings-card" style="text-align:center; padding:3rem 1.5rem;">
                <svg style="width:48px;height:48px;color:var(--sm-text-4);margin-bottom:0.75rem;" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>
                <div style="font-size:0.95rem; font-weight:600; color:var(--text-secondary); margin-bottom:0.3rem;">No Servers Configured</div>
                <p style="font-size:0.78rem; color:var(--text-muted); margin-bottom:1rem;">Add your first remote Linux VPS or dedicated server to begin managing it agentlessly.</p>
                <button class="btn btn-primary btn-sm" id="emptyAddServerBtn_${setWinId}">+ Add Your First Server</button>
              </div>
            `;
            const emptyBtn = listContainer.querySelector(`#emptyAddServerBtn_${setWinId}`);
            if (emptyBtn) emptyBtn.onclick = () => openServerModal();
          } else {
            listContainer.innerHTML = serversList.map(s => {
              const isCurrent = this.serverId && s.id === this.serverId;
              return `
                <div class="settings-server-row" data-server-id="${s.id}">
                  <div class="settings-server-info">
                    <span class="status-dot ${s.is_online ? 'connected' : 'disconnected'}" title="${s.is_online ? 'Online' : 'Offline'}"></span>
                    <div>
                      <div style="display:flex; align-items:center; gap:0.5rem;">
                        <span style="font-weight:600; font-size:0.85rem; color:var(--text-primary);">${escapeHtml(s.name)}</span>
                        ${isCurrent ? '<span style="font:700 0.68rem/1 var(--font-mono, ui-monospace, monospace); color:var(--sm-accent); letter-spacing:.04em;">[ACTIVE]</span>' : ''}
                      </div>
                      <div style="font-family:var(--font-mono); font-size:0.72rem; color:var(--text-muted); margin-top:2px;">
                        ${s.kind === 'tailscale' ? '<span style="color:var(--sm-accent);font-weight:700;letter-spacing:.04em;">TAILSCALE</span><span style="margin:0 4px;">&bull;</span>' : ''}${s.kind === 'codespace'
                          ? `<span>GitHub Codespace: ${escapeHtml(s.codespace_name || '')}</span>`
                          : `<span>${escapeHtml(s.username)}@${escapeHtml(s.host)}:${s.port}</span>
                        <span style="margin:0 4px;">&bull;</span>
                        <span style="color:var(--text-muted);">${s.auth_type === 'key' ? 'SSH Key' : 'Password'}</span>`}
                      </div>
                    </div>
                  </div>
                  <div class="settings-server-actions">
                    ${!isCurrent ? `
                      <a href="/?server_id=${s.id}" class="btn btn-ghost btn-xs" title="Switch to this node">
                        Switch
                      </a>
                    ` : ''}
                    ${s.kind === 'codespace' ? `<button class="btn btn-primary btn-xs cs-panel-btn" data-id="${s.id}" title="Start, stop and time budget">Time &amp; Power</button>` : ''}
                    <button class="btn btn-secondary btn-xs test-server-btn" data-id="${s.id}" title="Test SSH Connection">
                      Test SSH
                    </button>
                    <button class="btn btn-secondary btn-xs edit-server-btn" data-id="${s.id}" title="Edit Server Details">
                      Edit
                    </button>
                    <button class="btn btn-danger btn-xs del-server-btn" data-id="${s.id}" data-name="${escapeHtml(s.name)}" title="Delete Server">
                      Delete
                    </button>
                  </div>
                </div>
              `;
            }).join('');
          }

          // Wire Add Server button
          const addBtn = contentPane.querySelector(`#addNewServerBtn_${setWinId}`);
          if (addBtn) addBtn.onclick = () => openServerModal();

          // Wire row action buttons
          contentPane.querySelectorAll('.cs-panel-btn').forEach(btn => {
            btn.onclick = () => { if (window.ShellmanCodespace) window.ShellmanCodespace.openPanel(parseInt(btn.dataset.id)); };
          });
          contentPane.querySelectorAll('.edit-server-btn').forEach(btn => {
            btn.onclick = () => {
              const id = parseInt(btn.dataset.id);
              const srv = serversList.find(s => s.id === id);
              if (srv) openServerModal(srv);
            };
          });

          contentPane.querySelectorAll('.test-server-btn').forEach(btn => {
            btn.onclick = async () => {
              const id = parseInt(btn.dataset.id);
              btn.disabled = true;
              btn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:10px;height:10px;"></span>`;
              try {
                const resp = await fetch(`/api/servers/${id}/test`, { method: 'POST' });
                const res = await resp.json();
                if (res.success) {
                  if (window.showToast) window.showToast(`SSH Connection to node successful!`, 'success');
                  else DesktopModal.alert({ title: 'SSH Connection', message: 'SSH Connection Successful!', type: 'success' });
                } else {
                  if (window.showToast) window.showToast(`SSH Connection failed: ${res.message || 'Unknown error'}`, 'danger');
                  else DesktopModal.alert({ title: 'Connection Failed', message: res.message || 'Unknown error', type: 'danger' });
                }
              } catch (e) {
                DesktopModal.alert({ title: 'Test Error', message: String(e), type: 'danger' });
              } finally {
                btn.disabled = false;
                btn.textContent = 'Test SSH';
                renderServersTab();
              }
            };
          });

          contentPane.querySelectorAll('.del-server-btn').forEach(btn => {
            btn.onclick = async () => {
              const id = parseInt(btn.dataset.id);
              const name = btn.dataset.name;
              const ok = await DesktopModal.confirm({
                title: 'Delete Server Node',
                message: `Are you sure you want to delete server node "${name}"? This action cannot be undone.`,
                confirmText: 'Delete Server',
                isDanger: true
              });
              if (ok) {
                try {
                  const resp = await fetch(`/api/servers/${id}/delete`, { method: 'POST' });
                  const res = await resp.json();
                  if (res.success) {
                    if (window.showToast) window.showToast(`Server "${name}" deleted.`, 'info');
                    if (this.serverId === id) {
                      window.location.href = '/';
                    } else {
                      renderServersTab();
                    }
                  } else {
                    DesktopModal.alert({ title: 'Delete Failed', message: res.error || 'Server error', type: 'danger' });
                  }
                } catch (e) {
                  DesktopModal.alert({ title: 'Delete Error', message: String(e), type: 'danger' });
                }
              }
            };
          });
        };

        // Server Add / Edit Modal Drawer
        const openServerModal = (serverToEdit = null) => {
          const isEdit = !!serverToEdit;
          const modalBackdrop = document.createElement('div');
          modalBackdrop.className = 'file-modal-backdrop';
          modalBackdrop.innerHTML = `
            <div class="file-modal-box" style="width:560px; max-width:92vw; max-height:calc(100% - 24px); display:flex; flex-direction:column; overflow:hidden;">
              <div class="file-modal-header" style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-weight:700; font-size:0.88rem; color:var(--text-primary);">
                  ${isEdit ? `Edit Server Details: ${escapeHtml(serverToEdit.name)}` : 'Add New Server Node'}
                </span>
                <button class="win-btn win-close" id="srvMClose_${setWinId}">×</button>
              </div>
              <div class="file-modal-body" style="padding:1.1rem; display:flex; flex-direction:column; gap:0.85rem; font-size:0.78rem; flex:1 1 auto; min-height:0; overflow-y:auto;">
                ${isEdit ? '' : `
                <div>
                  <label style="display:block; font-weight:600; margin-bottom:0.35rem; color:var(--text-secondary);">Server Type</label>
                  <div style="display:flex; gap:1.25rem; align-items:center;">
                    <label style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;"><input type="radio" name="mKind_${setWinId}" value="ssh" checked><span>SSH server (VPS)</span></label>
                    <label style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;"><input type="radio" name="mKind_${setWinId}" value="codespace"><span>GitHub Codespace</span></label>
                    <label style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;"><input type="radio" name="mKind_${setWinId}" value="tailscale"><span>Tailscale</span></label>
                  </div>
                </div>`}
                <div style="display:flex; gap:0.75rem;">
                  <div style="flex:2;">
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">Server Friendly Name *</label>
                    <input type="text" class="form-control" id="mSrvName_${setWinId}" value="${isEdit ? escapeHtml(serverToEdit.name) : ''}" placeholder="e.g. Production Web App" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;">
                  </div>
                  <div style="flex:1;" data-sshonly>
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">SSH Port *</label>
                    <input type="number" class="form-control" id="mSrvPort_${setWinId}" value="${isEdit ? serverToEdit.port : '22'}" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;">
                  </div>
                </div>

                <div id="mTsBox_${setWinId}" style="display:none;">
                  <div style="color:var(--text-muted); font-size:0.74rem; line-height:1.5;">Reach a machine on your tailnet (home server, Pi, laptop) with no open ports. ShellMan's own host must run Tailscale. Fill the usual fields below, or pick a device.</div>
                  <button type="button" class="btn btn-secondary btn-xs" id="mTsFind_${setWinId}" style="margin-top:0.4rem;">Pick from tailnet</button>
                  <div id="mTsList_${setWinId}" style="margin-top:0.4rem; display:flex; flex-direction:column; gap:0.25rem;"></div>
                </div>
                <div style="display:flex; gap:0.75rem;" data-sshonly>
                  <div style="flex:2;">
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">Host / IP Address *</label>
                    <input type="text" class="form-control" id="mSrvHost_${setWinId}" value="${isEdit ? escapeHtml(serverToEdit.host) : ''}" placeholder="e.g. 20.198.72.44 or vps.example.com" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;">
                  </div>
                  <div style="flex:1;">
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">Username *</label>
                    <input type="text" class="form-control" id="mSrvUser_${setWinId}" value="${isEdit ? escapeHtml(serverToEdit.username) : 'root'}" placeholder="root" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;">
                  </div>
                </div>

                <div data-sshonly>
                  <label style="display:block; font-weight:600; margin-bottom:0.35rem; color:var(--text-secondary);">Authentication Method</label>
                  <div style="display:flex; gap:1.25rem; align-items:center;">
                    <label style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;">
                      <input type="radio" name="mAuthType_${setWinId}" value="password" ${(!isEdit || serverToEdit.auth_type === 'password') ? 'checked' : ''}>
                      <span>Password Authentication</span>
                    </label>
                    <label style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;">
                      <input type="radio" name="mAuthType_${setWinId}" value="key" ${(isEdit && serverToEdit.auth_type === 'key') ? 'checked' : ''}>
                      <span>SSH Private Key</span>
                    </label>
                  </div>
                </div>

                <!-- Password Auth Fields -->
                <div id="mPasswordBox_${setWinId}" data-sshonly style="display:${(!isEdit || serverToEdit.auth_type === 'password') ? 'block' : 'none'};">
                  <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">
                    ${isEdit ? 'Password (leave blank to keep current)' : 'Password *'}
                  </label>
                  <div style="display:flex; position:relative;">
                    <input type="password" class="form-control" id="mSrvPassword_${setWinId}" placeholder="${isEdit ? '••••••••' : 'Enter SSH user password'}" style="width:100%; font-size:0.8rem; padding:0.4rem 2rem 0.4rem 0.6rem;" autocomplete="current-password">
                    <button type="button" class="btn btn-ghost btn-xs" id="mTogglePass_${setWinId}" style="position:absolute; right:4px; top:50%; transform:translateY(-50%); padding:2px 6px; display:flex; align-items:center;">
                      <svg style="width:14px;height:14px;color:var(--text-muted);" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                    </button>
                  </div>
                </div>

                <!-- SSH Key Auth Fields -->
                <div id="mKeyBox_${setWinId}" data-sshonly style="display:${(isEdit && serverToEdit.auth_type === 'key') ? 'block' : 'none'};">
                  <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">
                    ${isEdit ? 'SSH Private Key (leave blank to keep current)' : 'SSH Private Key *'}
                  </label>
                  <textarea class="form-control" id="mSrvKey_${setWinId}" rows="4" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----..." style="width:100%; font-family:var(--font-mono); font-size:0.72rem; padding:0.4rem 0.6rem;"></textarea>
                  
                  <label style="display:block; font-weight:600; margin-top:0.5rem; margin-bottom:0.25rem; color:var(--text-secondary);">
                    Key Passphrase (optional)
                  </label>
                  <input type="password" class="form-control" id="mSrvPassphrase_${setWinId}" placeholder="Enter passphrase if key is encrypted" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;" autocomplete="current-password">

                  <div style="margin-top:0.6rem; padding:0.55rem 0.6rem; border:1px solid var(--border-color); border-radius:6px;">
                    <div style="font-weight:600; color:var(--text-secondary); margin-bottom:0.3rem;">Host only accepts a public key? (e.g. cPanel/StackCP "SSH Access")</div>
                    <div style="display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center;">
                      <select class="form-control" id="mKeyType_${setWinId}" style="width:auto; font-size:0.76rem; padding:0.25rem 0.4rem;">
                        <option value="ed25519">Ed25519</option><option value="rsa">RSA 4096</option>
                      </select>
                      <button type="button" class="btn btn-ghost btn-xs" id="mKeyGen_${setWinId}">Generate key pair</button>
                      <button type="button" class="btn btn-ghost btn-xs" id="mKeyShow_${setWinId}">Show public key</button>
                    </div>
                    <div id="mPubBox_${setWinId}" style="display:none; margin-top:0.45rem;">
                      <textarea class="form-control" id="mPubKey_${setWinId}" rows="3" readonly style="width:100%; font-family:var(--font-mono); font-size:0.7rem; padding:0.35rem 0.5rem;"></textarea>
                      <div style="display:flex; gap:0.5rem; align-items:center; margin-top:0.3rem;">
                        <button type="button" class="btn btn-ghost btn-xs" id="mPubCopy_${setWinId}">Copy public key</button>
                        <span style="font-size:0.72rem; color:var(--text-muted);">Paste it in the host panel under SSH Access &gt; Public Key, add it, then Save here and Test.</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div id="mCsBox_${setWinId}" style="display:${(isEdit && serverToEdit.kind === 'codespace') ? 'block' : 'none'};">
                  <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">GitHub token *</label>
                  <div style="display:flex; gap:0.4rem;">
                    <select class="form-control" id="mCsSaved_${setWinId}" style="flex:1; font-size:0.8rem; padding:0.4rem 0.6rem;"></select>
                    <button type="button" class="btn btn-ghost btn-xs" id="mCsTokDel_${setWinId}" style="display:none; color:var(--c-bad);" title="Forget this saved token">Remove</button>
                  </div>
                  <div id="mCsNewTok_${setWinId}" style="display:none; margin-top:0.4rem;">
                    <input type="password" class="form-control" id="mCsToken_${setWinId}" placeholder="ghp_… or github_pat_… (needs Codespaces access)" autocomplete="off" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;">
                    <div style="display:flex; gap:0.4rem; margin-top:0.4rem; align-items:center;">
                      <input type="text" class="form-control" id="mCsTokLabel_${setWinId}" maxlength="80" list="mCsTokNames_${setWinId}" placeholder="Name it, e.g. personal account (blank = GitHub username)" style="flex:1; font-size:0.8rem; padding:0.4rem 0.6rem;">
                      <label style="display:flex; align-items:center; gap:0.3rem; font-size:0.74rem; white-space:nowrap; cursor:pointer;"><input type="checkbox" id="mCsTokSave_${setWinId}" checked> Save for next time</label>
                    </div>
                    <datalist id="mCsTokNames_${setWinId}"></datalist>
                  </div>
                  <div style="font-size:0.7rem; color:var(--text-muted); margin:0.3rem 0 0.6rem;">Classic token: scope <b>codespace</b>. Fine-grained token: <b>Codespaces</b> read and write. Saved tokens are stored encrypted and only used to start, stop and connect.</div>
                  <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">Codespace *</label>
                  <div style="display:flex; gap:0.4rem;">
                    <input type="text" class="form-control" id="mCsName_${setWinId}" value="${(isEdit && serverToEdit.codespace_name) ? escapeHtml(serverToEdit.codespace_name) : ''}" placeholder="e.g. fluffy-space-garbanzo-abc123" style="flex:1; font-size:0.8rem; padding:0.4rem 0.6rem;">
                    <button type="button" class="btn btn-secondary btn-sm" id="mCsFind_${setWinId}">Find my Codespaces</button>
                  </div>
                  <div id="mCsList_${setWinId}" style="margin-top:0.4rem; display:flex; flex-direction:column; gap:0.25rem;"></div>
                  ${isEdit ? '' : `
                  <button type="button" class="btn btn-ghost btn-xs" id="mCsNewToggle_${setWinId}" style="margin-top:0.5rem;">+ Create a new Codespace</button>
                  <div id="mCsNew_${setWinId}" style="display:none; margin-top:0.5rem; padding:0.6rem; border:1px solid rgba(var(--wash),0.1); border-radius:8px;">
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; color:var(--text-secondary);">Repository</label>
                    <div style="display:flex; gap:0.4rem;">
                      <div class="sm-combo" id="mCsCombo_${setWinId}">
                        <input type="text" class="form-control" id="mCsRepo_${setWinId}" placeholder="owner/repo (type to filter)" autocomplete="off" style="font-size:0.8rem; padding:0.4rem 0.6rem;">
                        <div class="sm-combo-list" id="mCsRepoList_${setWinId}"></div>
                      </div>
                      <button type="button" class="btn btn-secondary btn-sm" id="mCsRepoFind_${setWinId}">My repos</button>
                    </div>
                    <div style="display:flex; gap:0.4rem; margin-top:0.5rem; align-items:flex-end;">
                      <div style="flex:1;"><label style="display:block; font-size:0.72rem; color:var(--text-muted);">Branch (optional)</label>
                        <input type="text" class="form-control" id="mCsRef_${setWinId}" placeholder="default branch" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;"></div>
                      <div style="width:110px;"><label style="display:block; font-size:0.72rem; color:var(--text-muted);">Idle stop (min)</label>
                        <input type="number" class="form-control" id="mCsIdle_${setWinId}" value="30" min="5" max="240" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;"></div>
                    </div>
                    <div style="display:flex; gap:0.4rem; margin-top:0.5rem;">
                      <select class="form-control" id="mCsMachine_${setWinId}" style="flex:1; font-size:0.8rem; padding:0.4rem 0.6rem;"><option value="">Machine size: load first</option></select>
                      <button type="button" class="btn btn-secondary btn-sm" id="mCsMachLoad_${setWinId}">Load sizes</button>
                    </div>
                    <div style="font-size:0.7rem; color:var(--c-warn); margin-top:0.5rem;">Creating starts the machine and its billing right away. A bigger machine uses more core-hours per hour.</div>
                    <div style="display:flex; align-items:center; gap:0.6rem; margin-top:0.5rem;">
                      <button type="button" class="btn btn-primary btn-sm" id="mCsCreate_${setWinId}">Create Codespace</button>
                      <span id="mCsNewMsg_${setWinId}" style="font-size:0.74rem;"></span>
                    </div>
                  </div>`}
                  <div style="font-size:0.7rem; color:var(--text-muted); margin-top:0.5rem;">The Codespace needs an SSH server (the default GitHub image has one). The ShellMan host needs the <code>gh</code> CLI. A stopped Codespace is never started by ShellMan unless you press Start.</div>
                </div>

                <div id="mTestStatus_${setWinId}" style="display:none; padding:0.45rem 0.75rem; border-radius:4px; font-size:0.75rem;"></div>
              </div>
              <div class="file-modal-footer" style="display:flex; justify-content:space-between; align-items:center; padding:0.75rem 1.1rem; border-top:1px solid rgba(var(--wash),0.08); flex:0 0 auto;">
                <div style="display:flex; gap:0.4rem;">
                  <button type="button" class="btn btn-secondary btn-sm" id="mTestBtn_${setWinId}">
                    Test Connection
                  </button>
                  ${isEdit ? `<button type="button" class="btn btn-ghost btn-sm" id="mForgetKeyBtn_${setWinId}" title="Forget the pinned SSH host key. Use this after the server was reinstalled. The next connection pins the new key.">Reset host key</button>` : ''}
                </div>
                <div style="display:flex; gap:0.4rem;">
                  <button type="button" class="btn btn-ghost btn-sm" id="mCancelBtn_${setWinId}">Cancel</button>
                  <button type="button" class="btn btn-primary btn-sm" id="mSaveBtn_${setWinId}">
                    ${isEdit ? 'Save Changes' : 'Create Server'}
                  </button>
                </div>
              </div>
            </div>
          `;
          container.appendChild(modalBackdrop);

          const closeModal = () => {
            if (modalBackdrop.parentNode) modalBackdrop.parentNode.removeChild(modalBackdrop);
          };

          modalBackdrop.querySelector(`#srvMClose_${setWinId}`).onclick = closeModal;
          modalBackdrop.querySelector(`#mCancelBtn_${setWinId}`).onclick = closeModal;

          // Toggle auth type radio
          const passBox = modalBackdrop.querySelector(`#mPasswordBox_${setWinId}`);
          const keyBox = modalBackdrop.querySelector(`#mKeyBox_${setWinId}`);
          modalBackdrop.querySelectorAll(`input[name="mAuthType_${setWinId}"]`).forEach(r => {
            r.onchange = () => {
              const isKey = r.value === 'key';
              passBox.style.display = isKey ? 'none' : 'block';
              keyBox.style.display = isKey ? 'block' : 'none';
            };
          });

          // Server type: SSH server or GitHub Codespace
          const csBox = modalBackdrop.querySelector(`#mCsBox_${setWinId}`);
          const sshOnly = modalBackdrop.querySelectorAll('[data-sshonly]');
          let kind = isEdit ? (serverToEdit.kind || 'ssh') : 'ssh';
          const tsBox = modalBackdrop.querySelector(`#mTsBox_${setWinId}`);
          sshOnly.forEach(el => { el.dataset.d = el.style.display || ''; });
          const applyKind = () => {
            const cs = kind === 'codespace';
            csBox.style.display = cs ? 'block' : 'none';
            tsBox.style.display = kind === 'tailscale' ? 'block' : 'none';
            sshOnly.forEach(el => { el.style.display = cs ? 'none' : el.dataset.d; });
            if (!cs) {   // re-apply password/key box visibility for the selected auth method
              const checked = modalBackdrop.querySelector(`input[name="mAuthType_${setWinId}"]:checked`);
              if (checked) checked.onchange();
            }
            const t = modalBackdrop.querySelector(`#mTestBtn_${setWinId}`);
            if (t) t.style.display = cs ? 'none' : '';
          };
          modalBackdrop.querySelectorAll(`input[name="mKind_${setWinId}"]`).forEach(r => {
            r.onchange = () => { kind = r.value; applyKind(); };
          });
          applyKind();
          const tsFind = modalBackdrop.querySelector(`#mTsFind_${setWinId}`);
          if (tsFind) tsFind.onclick = async () => {
            const list = modalBackdrop.querySelector(`#mTsList_${setWinId}`);
            const note = (t, bad) => { list.innerHTML = `<span style="color:var(--${bad ? 'c-bad' : 'text-muted'});font-size:0.74rem;">${escapeHtml(t)}</span>`; };
            note('Asking Tailscale…');
            let res;
            try { res = await (await fetch('/api/tailscale/devices')).json(); } catch (e) { return note('Request failed', true); }
            if (res.error && !res.devices.length) return note(res.error, true);
            if (!res.devices.length) return note('No other devices on this tailnet.');
            list.innerHTML = res.devices.map((d, i) => `<button type="button" class="btn btn-ghost btn-xs" data-i="${i}" style="justify-content:space-between;display:flex;gap:1rem;text-align:left;">
              <span>${escapeHtml(d.name)} <span style="color:var(--text-muted)">${escapeHtml(d.os)}</span></span>
              <span style="font-family:var(--font-mono);color:var(--text-muted)">${escapeHtml(d.ip)} ${d.online ? '' : '(offline)'}</span></button>`).join('');
            list.querySelectorAll('button').forEach(b => b.onclick = () => {
              const d = res.devices[+b.dataset.i];
              modalBackdrop.querySelector(`#mSrvHost_${setWinId}`).value = d.dns || d.ip;
              const nm = modalBackdrop.querySelector(`#mSrvName_${setWinId}`);
              if (!nm.value.trim()) nm.value = d.name;
            });
          };
          // Saved GitHub tokens: pick one by name, or type a new token and name it
          const tokSel = modalBackdrop.querySelector(`#mCsSaved_${setWinId}`);
          const tokNew = modalBackdrop.querySelector(`#mCsNewTok_${setWinId}`);
          const tokDel = modalBackdrop.querySelector(`#mCsTokDel_${setWinId}`);
          let savedToks = [];
          const paintToks = (selectId) => {
            const opts = [];
            if (isEdit) opts.push('<option value="keep">Keep the current token</option>');
            savedToks.forEach(t => opts.push(`<option value="${t.id}">${escapeHtml(t.label)}${t.login && t.login !== t.label ? ' · @' + escapeHtml(t.login) : ''} (${escapeHtml(t.hint)})</option>`));
            opts.push('<option value="new">+ Use a new token…</option>');
            tokSel.innerHTML = opts.join('');
            tokSel.value = selectId != null ? String(selectId) : (isEdit ? 'keep' : (savedToks.length ? String(savedToks[0].id) : 'new'));
            modalBackdrop.querySelector(`#mCsTokNames_${setWinId}`).innerHTML = savedToks.map(t => `<option value="${escapeHtml(t.label)}">`).join('');
            applyTok();
          };
          const applyTok = () => {
            tokNew.style.display = tokSel.value === 'new' ? 'block' : 'none';
            tokDel.style.display = /^\d+$/.test(tokSel.value) ? '' : 'none';
          };
          tokSel.onchange = applyTok;
          // what to send as "gh_token": a typed token, "saved:<id>", or '' (keep the current one when editing)
          const csTok = () => tokSel.value === 'new' ? modalBackdrop.querySelector(`#mCsToken_${setWinId}`).value.trim()
            : /^\d+$/.test(tokSel.value) ? 'saved:' + tokSel.value : '';
          tokDel.onclick = async () => {
            const t = savedToks.find(x => String(x.id) === tokSel.value);
            if (!t || !confirm(`Forget the saved token "${t.label}"? Servers already created with it keep working.`)) return;
            await fetch('/api/github-tokens/' + t.id, { method: 'DELETE' });
            savedToks = savedToks.filter(x => x.id !== t.id);
            paintToks();
          };
          paintToks();
          fetch('/api/github-tokens').then(r => r.json()).then(j => { if (j.success) { savedToks = j.tokens; paintToks(tokSel.value && tokSel.value !== 'new' && tokSel.value !== 'keep' ? undefined : (isEdit ? 'keep' : undefined)); } }).catch(() => {});
          const csFind = modalBackdrop.querySelector(`#mCsFind_${setWinId}`);
          if (csFind) csFind.onclick = async () => {
            const list = modalBackdrop.querySelector(`#mCsList_${setWinId}`);
            list.innerHTML = '<span style="color:var(--text-muted);font-size:0.74rem;">Asking GitHub…</span>';
            const tokenVal = csTok();
            const res = await (window.ShellmanCodespace ? window.ShellmanCodespace.discover(tokenVal) : { success: false, error: 'Codespace UI not loaded' });
            if (!res.success) { list.innerHTML = `<span style="color:var(--c-bad);font-size:0.74rem;">${escapeHtml(res.error || 'Failed')}</span>`; return; }
            if (!res.codespaces.length) { list.innerHTML = '<span style="color:var(--text-muted);font-size:0.74rem;">No Codespaces found for this token.</span>'; return; }
            list.innerHTML = res.codespaces.map(c => `<button type="button" class="btn btn-ghost btn-xs" data-cs="${escapeHtml(c.name)}" style="text-align:left;justify-content:flex-start;"><b>${escapeHtml(c.display_name)}</b> &nbsp;<span style="color:var(--text-muted)">${escapeHtml(c.repository)} · ${c.cpus} cores · ${escapeHtml(c.state)}</span></button>`).join('');
            list.querySelectorAll('[data-cs]').forEach(b => b.onclick = () => {
              modalBackdrop.querySelector(`#mCsName_${setWinId}`).value = b.dataset.cs;
              const nm = modalBackdrop.querySelector(`#mSrvName_${setWinId}`);
              if (!nm.value.trim()) nm.value = 'Codespace ' + b.querySelector('b').textContent;
            });
          };

          // Create a brand new Codespace from a repository
          const csNewToggle = modalBackdrop.querySelector(`#mCsNewToggle_${setWinId}`);
          if (csNewToggle) {
            const q = id => modalBackdrop.querySelector(`#${id}_${setWinId}`);
            const say = (text, color) => { const m = q('mCsNewMsg'); m.textContent = text; m.style.color = color || 'var(--sm-accent)'; };
            const token = () => csTok();
            csNewToggle.onclick = () => { const box = q('mCsNew'); box.style.display = box.style.display === 'none' ? 'block' : 'none'; };
            // Repo picker: our own dropdown, filtered as you type
            let repoItems = [], activeIdx = -1;
            const combo = q('mCsCombo'), repoInp = q('mCsRepo'), repoList = q('mCsRepoList');
            const paintRepos = () => {
              const f = repoInp.value.trim().toLowerCase();
              const shown = repoItems.filter(r => !f || r.full_name.toLowerCase().includes(f)).slice(0, 40);
              activeIdx = shown.length ? 0 : -1;
              repoList.innerHTML = shown.length
                ? shown.map((r, i) => `<button type="button" class="sm-combo-item${i === 0 ? ' active' : ''}" data-repo="${escapeHtml(r.full_name)}"><span>${escapeHtml(r.full_name)}</span><em>${r.private ? 'private' : 'public'}</em></button>`).join('')
                : `<div class="sm-combo-empty">${repoItems.length ? 'No match. You can still type owner/repo.' : 'Press "My repos" to load your repositories.'}</div>`;
            };
            const pick = name => { repoInp.value = name; combo.classList.remove('open'); };
            repoList.addEventListener('mousedown', e => { const b = e.target.closest('[data-repo]'); if (b) { e.preventDefault(); pick(b.dataset.repo); } });
            const openRepos = () => { paintRepos(); combo.classList.add('open'); requestAnimationFrame(() => repoList.scrollIntoView({ block: 'nearest' })); };
            repoInp.addEventListener('focus', openRepos);
            repoInp.addEventListener('input', openRepos);
            repoInp.addEventListener('blur', () => setTimeout(() => combo.classList.remove('open'), 120));
            repoInp.addEventListener('keydown', e => {
              const items = [...repoList.querySelectorAll('[data-repo]')];
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault(); if (!items.length) return;
                activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items.forEach((el, i) => el.classList.toggle('active', i === activeIdx));
                items[activeIdx].scrollIntoView({ block: 'nearest' });
              } else if (e.key === 'Enter' && combo.classList.contains('open') && items[activeIdx]) {
                e.preventDefault(); pick(items[activeIdx].dataset.repo);
              } else if (e.key === 'Escape') { combo.classList.remove('open'); }
            });
            const loadRepos = async () => {
              say('Asking GitHub…');
              const res = await window.ShellmanCodespace.repos(token(), '');
              if (!res.success) return say(res.error || 'Failed', '#f87171');
              repoItems = res.repos;
              say(repoItems.length ? `${repoItems.length} repositories loaded.` : 'No repos found for this token.');
              repoInp.focus(); openRepos();
            };
            q('mCsRepoFind').onclick = loadRepos;
            q('mCsMachLoad').onclick = async () => {
              say('Loading sizes…');
              const res = await window.ShellmanCodespace.machines(token(), q('mCsRepo').value.trim(), q('mCsRef').value.trim());
              if (!res.success) return say(res.error || 'Failed', '#f87171');
              if (!res.machines.length) return say('No machine sizes available for this repo.', '#f87171');
              q('mCsMachine').innerHTML = res.machines.map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.display_name)}: ${m.cpus} cores, ${m.memory_gb} GB RAM, ${m.storage_gb} GB disk</option>`).join('');
              say('Pick a size, then Create.');
            };
            q('mCsCreate').onclick = async () => {
              const machine = q('mCsMachine').value;
              if (!machine) return say('Load and pick a machine size first.', '#f87171');
              const btn = q('mCsCreate'); btn.disabled = true; say('Creating…');
              const res = await window.ShellmanCodespace.create({
                gh_token: token(), repo: q('mCsRepo').value.trim(), machine, ref: q('mCsRef').value.trim(),
                idle_timeout_minutes: parseInt(q('mCsIdle').value) || 30
              });
              btn.disabled = false;
              if (!res.success) return say(res.error || 'Failed', '#f87171');
              q('mCsName').value = res.codespace.name;
              const nm = q('mSrvName'); if (!nm.value.trim()) nm.value = 'Codespace ' + res.codespace.display_name;
              say(`Created ${res.codespace.name} (${res.codespace.state}). It may take a few minutes to start; press Create Server to save it.`, '#34d399');
            };
          }

          // SSH key pair helpers (hosts that only accept a public key)
          {
            const q = id => modalBackdrop.querySelector(`#${id}_${setWinId}`);
            const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); };
            const pubBox = q('mPubBox'), pubTa = q('mPubKey');
            const post = async (url, body) => {
              const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
              return r.json().catch(() => ({ success: false, message: 'Request failed' }));
            };
            const showPub = pub => { pubTa.value = pub; pubBox.style.display = 'block'; };
            q('mKeyGen').onclick = async () => {
              const cur = q('mSrvKey').value.trim() || (isEdit && serverToEdit.has_key);
              if (cur && !confirm('This replaces the private key for this server. Generate a new one?')) return;
              const res = await post('/api/ssh-keys/generate', { type: q('mKeyType').value });
              if (!res.success) return toast(res.message || 'Could not generate key', 'danger');
              q('mSrvKey').value = res.private_key;
              q('mSrvPassphrase').value = '';
              showPub(res.public_key);
              toast('Key pair made. Copy the public key to the host panel.', 'success');
            };
            q('mKeyShow').onclick = async () => {
              const res = await post('/api/ssh-keys/public', { private_key: q('mSrvKey').value, passphrase: q('mSrvPassphrase').value, server_id: isEdit ? serverToEdit.id : null });
              if (!res.success) return toast(res.message || 'Could not read key', 'danger');
              showPub(res.public_key);
            };
            q('mPubCopy').onclick = async () => {
              try { await navigator.clipboard.writeText(pubTa.value); }
              catch (e) { pubTa.select(); document.execCommand('copy'); }
              toast('Public key copied', 'success');
            };
          }

          // Toggle password visibility
          const passInp = modalBackdrop.querySelector(`#mSrvPassword_${setWinId}`);
          const togBtn = modalBackdrop.querySelector(`#mTogglePass_${setWinId}`);
          togBtn.onclick = () => {
            passInp.type = passInp.type === 'password' ? 'text' : 'password';
          };

          const statusBox = modalBackdrop.querySelector(`#mTestStatus_${setWinId}`);

          // Test Connection button
          const testBtn = modalBackdrop.querySelector(`#mTestBtn_${setWinId}`);
          testBtn.onclick = async () => {
            testBtn.disabled = true;
            testBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Testing...`;
            statusBox.style.display = 'block';
            statusBox.style.background = 'rgba(56,189,248,0.1)';
            statusBox.style.color = 'var(--c-teal)';
            statusBox.textContent = 'Connecting to remote SSH daemon...';

            const payload = {
              name: modalBackdrop.querySelector(`#mSrvName_${setWinId}`).value.trim(),
              host: modalBackdrop.querySelector(`#mSrvHost_${setWinId}`).value.trim(),
              port: parseInt(modalBackdrop.querySelector(`#mSrvPort_${setWinId}`).value) || 22,
              username: modalBackdrop.querySelector(`#mSrvUser_${setWinId}`).value.trim(),
              auth_type: modalBackdrop.querySelector(`input[name="mAuthType_${setWinId}"]:checked`).value,
              password: passInp.value,
              private_key: modalBackdrop.querySelector(`#mSrvKey_${setWinId}`).value,
              passphrase: modalBackdrop.querySelector(`#mSrvPassphrase_${setWinId}`).value,
              kind
            };

            try {
              let resp, res;
              if (isEdit && !payload.password && !payload.private_key) {
                resp = await fetch(`/api/servers/${serverToEdit.id}/test`, { method: 'POST' });
              } else {
                resp = await fetch('/api/servers/test-config', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload)
                });
              }
              res = await resp.json();
              if (res.success) {
                statusBox.style.background = 'rgba(16,185,129,0.12)';
                statusBox.style.color = 'var(--c-ok)';
                statusBox.textContent = '✓ SSH Authentication Successful! Server is reachable.';
              } else {
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = `✗ Connection Failed: ${res.message || 'Authentication error'}`;
              }
            } catch (e) {
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = `Error: ${e}`;
            } finally {
              testBtn.disabled = false;
              testBtn.textContent = 'Test Connection';
            }
          };

          // Reset (forget) the pinned SSH host key, e.g. after the server was reinstalled
          const forgetBtn = modalBackdrop.querySelector(`#mForgetKeyBtn_${setWinId}`);
          if (forgetBtn) {
            forgetBtn.onclick = async () => {
              const ok = await DesktopModal.confirm({
                title: 'Reset SSH Host Key',
                message: `Forget the pinned host key for ${serverToEdit.host}:${serverToEdit.port}? The next connection will pin whatever key the server presents. Only do this if you reinstalled the server or know the key changed.`,
                confirmText: 'Reset Key',
                confirmClass: 'btn-danger'
              });
              if (!ok) return;
              forgetBtn.disabled = true;
              statusBox.style.display = 'block';
              try {
                const resp = await fetch(`/api/servers/${serverToEdit.id}/forget-host-key`, { method: 'POST' });
                const res = await resp.json();
                if (res.success) {
                  statusBox.style.background = 'rgba(16,185,129,0.12)';
                  statusBox.style.color = 'var(--c-ok)';
                  statusBox.textContent = res.removed ? 'Pinned host key removed. The next connection pins the new key.' : 'No pinned host key was stored for this server.';
                } else {
                  statusBox.style.background = 'rgba(239,68,68,0.12)';
                  statusBox.style.color = 'var(--c-bad)';
                  statusBox.textContent = res.error || 'Could not reset the host key.';
                }
              } catch (e) {
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = `Error: ${e}`;
              } finally { forgetBtn.disabled = false; }
            };
          }

          // Save button
          const saveBtn = modalBackdrop.querySelector(`#mSaveBtn_${setWinId}`);
          saveBtn.onclick = async () => {
            const name = modalBackdrop.querySelector(`#mSrvName_${setWinId}`).value.trim();
            const host = modalBackdrop.querySelector(`#mSrvHost_${setWinId}`).value.trim();
            const port = parseInt(modalBackdrop.querySelector(`#mSrvPort_${setWinId}`).value) || 22;
            const username = modalBackdrop.querySelector(`#mSrvUser_${setWinId}`).value.trim();
            const auth_type = modalBackdrop.querySelector(`input[name="mAuthType_${setWinId}"]:checked`).value;
            const password = passInp.value;
            const private_key = modalBackdrop.querySelector(`#mSrvKey_${setWinId}`).value;
            const passphrase = modalBackdrop.querySelector(`#mSrvPassphrase_${setWinId}`).value;

            const isCs = kind === 'codespace';
            if (isCs ? !name : (!name || !host || !username)) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = isCs ? 'A friendly name is required.' : 'Name, Host, and Username are required.';
              return;
            }

            saveBtn.disabled = true;
            saveBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Saving...`;

            let csTokToSend = isCs ? csTok() : '';
            try {
              // a new token the user wants to keep: save it under its name first
              if (isCs && tokSel.value === 'new' && csTokToSend && modalBackdrop.querySelector(`#mCsTokSave_${setWinId}`).checked) {
                const tr = await (await fetch('/api/github-tokens', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ gh_token: csTokToSend, label: modalBackdrop.querySelector(`#mCsTokLabel_${setWinId}`).value.trim() })
                })).json();
                if (!tr.success) throw new Error(tr.error || 'Could not save the token.');
                csTokToSend = 'saved:' + tr.token.id;
              }
              const endpoint = isEdit ? `/api/servers/${serverToEdit.id}/edit` : '/api/servers/add';
              const resp = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(isCs
                  ? { name, kind: 'codespace', codespace_name: modalBackdrop.querySelector(`#mCsName_${setWinId}`).value.trim(), gh_token: csTokToSend }
                  : { name, host, port, username, auth_type, password, private_key, passphrase, kind })
              });
              const res = await resp.json();
              if (res.success) {
                if (window.showToast) window.showToast(`Server "${name}" ${isEdit ? 'updated' : 'created'} successfully!`, 'success');
                closeModal();
                renderServersTab();
              } else {
                statusBox.style.display = 'block';
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = res.error || 'Failed to save server.';
                saveBtn.disabled = false;
                saveBtn.textContent = isEdit ? 'Save Changes' : 'Create Server';
              }
            } catch (e) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = 'Save error: ' + (e && e.message ? e.message : e);
              saveBtn.disabled = false;
              saveBtn.textContent = isEdit ? 'Save Changes' : 'Create Server';
            }
          };
        };

        // Render Admin & Security Tab
        const renderAdminTab = async () => {
          contentPane.innerHTML = `
            <div>
              <h3 class="settings-section-title">${['viewer', 'member'].includes(window.DesktopConfig && window.DesktopConfig.userRole) ? 'My Account' : 'Admin & Account Security'}</h3>
              <p class="settings-section-desc">${['viewer', 'member'].includes(window.DesktopConfig && window.DesktopConfig.userRole) ? 'Your own password, two-factor sign-in and signed-in devices. Nobody else\'s account is changed here.' : 'Manage ShellMan master control credentials and access keys.'}</p>

              <!-- Profile Details Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="display:flex; align-items:center; gap:1rem;">
                  <div style="width:48px; height:48px; border-radius:50%; background:linear-gradient(135deg, color-mix(in srgb, var(--sm-accent) 78%, #000), var(--sm-accent)); display:flex; align-items:center; justify-content:center; color:#ffffff; font-weight:700; font-size:1.2rem; flex-shrink:0;">
                    A
                  </div>
                  <div style="min-width:0; flex:1;">
                    <div style="display:flex; align-items:center; gap:0.5rem;">
                      <span style="font-weight:700; font-size:0.95rem; color:var(--text-primary);" id="adminUsername_${setWinId}">admin</span>
                      <span style="font-size:0.68rem; background:rgba(16,185,129,0.15); color:var(--c-ok); border:1px solid rgba(16,185,129,0.3); padding:0.1rem 0.4rem; border-radius:4px; font-weight:600;">SUPER ADMINISTRATOR</span>
                    </div>
                    <div style="font-size:0.75rem; color:var(--text-muted); margin-top:3px;">
                      Full privileges &bull; Interactive SSH, SFTP, and terminal execution
                    </div>
                  </div>
                </div>
              </div>

              <!-- Change Password Card -->
              <div class="settings-card">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.25rem;">Change Administrator Password</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem;">Update master credentials for this ShellMan management instance.</p>

                <div style="display:flex; flex-direction:column; gap:0.75rem; max-width:440px;">
                  <div>
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; font-size:0.75rem; color:var(--text-secondary);">Current Password *</label>
                    <input type="password" class="form-control" id="admCurPass_${setWinId}" placeholder="Enter current password" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;" autocomplete="current-password">
                  </div>

                  <div>
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; font-size:0.75rem; color:var(--text-secondary);">New Password (min 6 characters) *</label>
                    <input type="password" class="form-control" id="admNewPass_${setWinId}" placeholder="Enter new strong password" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;" autocomplete="new-password">
                  </div>

                  <div>
                    <label style="display:block; font-weight:600; margin-bottom:0.25rem; font-size:0.75rem; color:var(--text-secondary);">Confirm New Password *</label>
                    <input type="password" class="form-control" id="admConfPass_${setWinId}" placeholder="Confirm new password" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem;" autocomplete="new-password">
                  </div>

                  <div id="admPassStatus_${setWinId}" style="display:none; padding:0.45rem 0.75rem; border-radius:4px; font-size:0.75rem;"></div>

                  <div style="margin-top:0.35rem;">
                    <button class="btn btn-primary btn-sm" id="admSubmitPass_${setWinId}">
                      Update Master Password
                    </button>
                  </div>
                </div>
              </div>

              <!-- Two-Factor Authentication Card -->
              <div class="settings-card" style="margin-top:1.25rem;">
                <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.35rem;">
                  <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); display:flex; align-items:center; gap:0.45rem;">
                    <svg style="width:15px;height:15px;color:var(--sm-accent);" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                    Two-Factor Authentication (TOTP)
                  </div>
                  <span id="totpBadge_${setWinId}" style="font-size:0.68rem; font-weight:700; padding:0.12rem 0.5rem; border-radius:4px; background:rgba(148,163,184,0.15); color:var(--text-muted);">
                    CHECKING...
                  </span>
                </div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem; line-height:1.4;">
                  Enforce a 6-digit verification code from Google Authenticator, Authy, or 1Password when logging in to safeguard access to your servers.
                </p>

                <div id="totpSection_${setWinId}">
                  <!-- Dynamic 2FA content -->
                </div>
              </div>

              <!-- Session Termination -->
              <div class="settings-card" style="margin-top:1.25rem; display:flex; align-items:center; justify-content:space-between;">
                <div>
                  <div style="font-weight:600; font-size:0.82rem; color:var(--text-primary);">Active Session</div>
                  <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px;">Logged in via web session. End session and require authentication on next visit.</div>
                </div>
                <a href="/logout" class="btn btn-danger btn-sm" style="display:inline-flex; align-items:center; gap:0.4rem;">
                  <svg style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
                  Log Out
                </a>
              </div>
            </div>
          `;

          // Fetch profile info
          try {
            const resp = await fetch('/api/settings/profile');
            const res = await resp.json();
            if (res.success && res.user && res.user.username) {
              const uEl = contentPane.querySelector(`#adminUsername_${setWinId}`);
              if (uEl) uEl.textContent = res.user.username;
            }
          } catch (_) {}

          // 2FA State Manager
          const totpBadge = contentPane.querySelector(`#totpBadge_${setWinId}`);
          const totpSection = contentPane.querySelector(`#totpSection_${setWinId}`);

          const load2FAState = async () => {
            try {
              const resp = await fetch('/api/settings/2fa/status');
              const res = await resp.json();
              const isEnabled = res.success && res.enabled;
              if (isEnabled) {
                totpBadge.style.background = 'rgba(16,185,129,0.15)';
                totpBadge.style.color = 'var(--c-ok)';
                totpBadge.style.border = '1px solid rgba(16,185,129,0.3)';
                totpBadge.textContent = 'ACTIVE (PROTECTED)';

                totpSection.innerHTML = `
                  <div style="display:flex; flex-direction:column; gap:0.75rem;">
                    <div style="font-size:0.78rem; color:var(--text-secondary); display:flex; align-items:center; gap:0.4rem;">
                      <svg style="width:14px;height:14px;color:var(--c-ok);" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>
                      Two-factor authentication is currently active on your administrator account.
                    </div>
                    <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center;">
                      <button class="btn btn-secondary btn-sm" id="btnToggleBackupCodes_${setWinId}" style="display:inline-flex; align-items:center; gap:0.4rem; color:var(--sm-accent); border-color:color-mix(in srgb, var(--sm-accent) 30%, transparent);">
                        <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                        View Backup Recovery Codes
                      </button>
                      <button class="btn btn-secondary btn-sm" id="btnShowDisable2FA_${setWinId}" style="color:var(--c-bad); border-color:rgba(239,68,68,0.3);">
                        Disable Two-Factor Authentication
                      </button>
                    </div>

                    <!-- Backup Codes Container -->
                    <div id="backupCodesBox_${setWinId}" style="display:none; margin-top:0.25rem; padding:0.85rem; background:color-mix(in srgb, var(--sm-accent) 6%, transparent); border:1px solid color-mix(in srgb, var(--sm-accent) 25%, transparent); border-radius:6px;">
                      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem; flex-wrap:wrap; gap:0.5rem;">
                        <div>
                          <div style="font-size:0.78rem; font-weight:700; color:var(--sm-accent);">Your Emergency Backup Recovery Codes</div>
                          <div style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Each code can be entered once if you lose access to your authenticator app.</div>
                        </div>
                        <div style="display:flex; gap:0.4rem;">
                          <button class="btn btn-secondary btn-xs" id="btnCopyActiveCodes_${setWinId}" style="font-size:0.7rem; padding:0.2rem 0.5rem;">Copy All Codes</button>
                          <button class="btn btn-secondary btn-xs" id="btnRegenCodes_${setWinId}" style="font-size:0.7rem; padding:0.2rem 0.5rem; color:var(--c-warn); border-color:rgba(245,158,11,0.3);">Regenerate Fresh Codes</button>
                        </div>
                      </div>
                      <div id="backupCodesGrid_${setWinId}" style="display:grid; grid-template-columns:repeat(4, 1fr); gap:0.45rem; margin-top:0.6rem;">
                        <span style="font-size:0.75rem; color:var(--text-muted);">Loading codes...</span>
                      </div>
                    </div>

                    <div id="disable2FAForm_${setWinId}" style="display:none; margin-top:0.5rem; max-width:380px; padding:0.75rem; background:rgba(239,68,68,0.06); border:1px solid rgba(239,68,68,0.2); border-radius:6px;">
                      <label style="display:block; font-size:0.75rem; font-weight:600; color:var(--text-secondary); margin-bottom:0.3rem;">Confirm Master Password to Disable</label>
                      <input type="password" id="disable2FAPass_${setWinId}" class="form-control" placeholder="Current master password" style="width:100%; font-size:0.8rem; padding:0.4rem 0.6rem; margin-bottom:0.5rem;" autocomplete="current-password">
                      <div id="disable2FAStatus_${setWinId}" style="display:none; font-size:0.72rem; margin-bottom:0.4rem;"></div>
                      <div style="display:flex; gap:0.5rem;">
                        <button class="btn btn-danger btn-xs" id="btnConfirmDisable2FA_${setWinId}">Confirm & Disable</button>
                        <button class="btn btn-secondary btn-xs" id="btnCancelDisable2FA_${setWinId}">Cancel</button>
                      </div>
                    </div>
                  </div>
                `;

                // Backup codes logic
                let activeCodesList = [];
                const codesBox = totpSection.querySelector(`#backupCodesBox_${setWinId}`);
                const codesGrid = totpSection.querySelector(`#backupCodesGrid_${setWinId}`);
                const btnToggleCodes = totpSection.querySelector(`#btnToggleBackupCodes_${setWinId}`);
                const btnCopyActive = totpSection.querySelector(`#btnCopyActiveCodes_${setWinId}`);
                const btnRegen = totpSection.querySelector(`#btnRegenCodes_${setWinId}`);

                const renderCodes = (codes) => {
                  activeCodesList = codes || [];
                  if (!activeCodesList.length) {
                    codesGrid.innerHTML = '<span style="font-size:0.75rem; color:var(--c-bad); grid-column:1/-1;">No backup codes remaining. Click "Regenerate Fresh Codes" to generate 8 new recovery codes.</span>';
                    return;
                  }
                  codesGrid.innerHTML = activeCodesList.map(c => `
                    <code style="background:rgba(var(--shade),0.35); padding:0.35rem 0.5rem; border-radius:4px; font-size:0.8rem; text-align:center; color:var(--sm-accent); font-family:var(--font-mono); border:1px solid color-mix(in srgb, var(--sm-accent) 20%, transparent); user-select:all; display:block;">${c}</code>
                  `).join('');
                };

                const fetchBackupCodes = async () => {
                  try {
                    codesGrid.innerHTML = '<span style="font-size:0.72rem; color:var(--text-muted); grid-column:1/-1;">Retrieving active backup recovery codes...</span>';
                    const cResp = await fetch('/api/settings/2fa/backup-codes');
                    const cRes = await cResp.json();
                    if (cRes.success && Array.isArray(cRes.backup_codes)) {
                      renderCodes(cRes.backup_codes);
                    } else {
                      codesGrid.innerHTML = `<span style="font-size:0.72rem; color:var(--c-bad); grid-column:1/-1;">${cRes.error || 'Failed to load backup codes.'}</span>`;
                    }
                  } catch (e) {
                    codesGrid.innerHTML = `<span style="font-size:0.72rem; color:var(--c-bad); grid-column:1/-1;">Network error loading codes: ${e}</span>`;
                  }
                };

                btnToggleCodes.onclick = async () => {
                  const isVisible = codesBox.style.display !== 'none';
                  if (isVisible) {
                    codesBox.style.display = 'none';
                    btnToggleCodes.innerHTML = `<svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> View Backup Recovery Codes`;
                  } else {
                    codesBox.style.display = 'block';
                    btnToggleCodes.innerHTML = `<svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> Hide Backup Recovery Codes`;
                    await fetchBackupCodes();
                  }
                };

                btnCopyActive.onclick = () => {
                  if (!activeCodesList.length) return;
                  navigator.clipboard.writeText(activeCodesList.join('\n'));
                  if (window.showToast) window.showToast('Copied all backup recovery codes to clipboard.', 'success');
                };

                btnRegen.onclick = async () => {
                  const ok = await DesktopModal.confirm({
                    title: 'Regenerate Backup Codes',
                    message: 'Are you sure you want to invalidate old backup codes and generate a fresh set of 8 recovery codes?',
                    confirmText: 'Regenerate Codes',
                    isDanger: true
                  });
                  if (!ok) return;
                  btnRegen.disabled = true;
                  btnRegen.textContent = 'Regenerating...';
                  try {
                    const rResp = await fetch('/api/settings/2fa/regenerate-backup-codes', { method: 'POST' });
                    const rRes = await rResp.json();
                    if (rRes.success && Array.isArray(rRes.backup_codes)) {
                      renderCodes(rRes.backup_codes);
                      if (window.showToast) window.showToast('Fresh backup recovery codes generated!', 'success');
                    } else {
                      DesktopModal.alert({ title: 'Regeneration Failed', message: rRes.error || 'Failed to regenerate codes.', type: 'danger' });
                    }
                  } catch (err) {
                    DesktopModal.alert({ title: 'Network Error', message: String(err), type: 'danger' });
                  } finally {
                    btnRegen.disabled = false;
                    btnRegen.textContent = 'Regenerate Fresh Codes';
                  }
                };

                totpSection.querySelector(`#btnShowDisable2FA_${setWinId}`).onclick = () => {
                  totpSection.querySelector(`#disable2FAForm_${setWinId}`).style.display = 'block';
                };
                totpSection.querySelector(`#btnCancelDisable2FA_${setWinId}`).onclick = () => {
                  totpSection.querySelector(`#disable2FAForm_${setWinId}`).style.display = 'none';
                };
                totpSection.querySelector(`#btnConfirmDisable2FA_${setWinId}`).onclick = async () => {
                  const pw = totpSection.querySelector(`#disable2FAPass_${setWinId}`).value;
                  const stat = totpSection.querySelector(`#disable2FAStatus_${setWinId}`);
                  if (!pw) {
                    stat.style.display = 'block';
                    stat.style.color = 'var(--c-bad)';
                    stat.textContent = 'Password is required.';
                    return;
                  }
                  try {
                    const dResp = await fetch('/api/settings/2fa/disable', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ password: pw })
                    });
                    const dRes = await dResp.json();
                    if (dRes.success) {
                      if (window.showToast) window.showToast('2FA has been disabled.', 'info');
                      load2FAState();
                    } else {
                      stat.style.display = 'block';
                      stat.style.color = 'var(--c-bad)';
                      stat.textContent = dRes.error || 'Failed to disable 2FA.';
                    }
                  } catch (e) {
                    stat.style.display = 'block';
                    stat.style.color = 'var(--c-bad)';
                    stat.textContent = 'Network error: ' + e;
                  }
                };
              } else {
                totpBadge.style.background = 'rgba(239,68,68,0.12)';
                totpBadge.style.color = 'var(--c-bad)';
                totpBadge.style.border = '1px solid rgba(239,68,68,0.25)';
                totpBadge.textContent = 'DISABLED';

                totpSection.innerHTML = `
                  <div>
                    <button class="btn btn-primary btn-sm" id="btnStart2FASetup_${setWinId}" style="display:inline-flex; align-items:center; gap:0.4rem;">
                      <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                      Enable Two-Factor Authentication
                    </button>
                    <div id="totpWizard_${setWinId}" style="display:none; margin-top:1rem; padding:1rem; background:rgba(var(--wash),0.03); border:1px solid var(--border-color); border-radius:8px;"></div>
                  </div>
                `;

                const startBtn = totpSection.querySelector(`#btnStart2FASetup_${setWinId}`);
                const wizardDiv = totpSection.querySelector(`#totpWizard_${setWinId}`);

                startBtn.onclick = async () => {
                  startBtn.disabled = true;
                  startBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Generating keys...`;
                  try {
                    const sResp = await fetch('/api/settings/2fa/setup', { method: 'POST' });
                    const sRes = await sResp.json();
                    if (sRes.success) {
                      startBtn.style.display = 'none';
                      wizardDiv.style.display = 'block';
                      wizardDiv.innerHTML = `
                        <div style="display:flex; flex-direction:column; gap:1.25rem;">
                          <div style="display:flex; gap:1.5rem; align-items:flex-start; flex-wrap:wrap;">
                            <!-- QR Code SVG container -->
                            <div style="background:#ffffff; padding:0.6rem; border-radius:8px; width:160px; height:160px; display:flex; align-items:center; justify-content:center; box-shadow:0 4px 12px rgba(0,0,0,0.3); flex-shrink:0;">
                              <div style="width:100%; height:100%; display:flex; align-items:center; justify-content:center;">
                                ${sRes.qr_svg}
                              </div>
                            </div>
                            <div style="flex:1; min-width:240px;">
                              <div style="font-size:0.85rem; font-weight:700; color:var(--text-primary); margin-bottom:0.25rem;">1. Scan Barcode</div>
                              <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:0.75rem; line-height:1.4;">
                                Open Google Authenticator, Authy, or 1Password and scan this QR code.
                              </p>
                              <div style="font-size:0.72rem; color:var(--text-muted); margin-bottom:0.25rem;">Manual Entry Secret Key:</div>
                              <div style="display:flex; align-items:center; gap:0.4rem; background:rgba(var(--shade),0.3); border:1px solid var(--border-color); border-radius:6px; padding:0.35rem 0.6rem;">
                                <code style="font-size:0.8rem; font-family:var(--font-mono); color:var(--sm-accent); flex:1; letter-spacing:0.05em;">${sRes.secret}</code>
                                <button class="btn btn-secondary btn-xs" id="btnCopySecret_${setWinId}" style="padding:0.2rem 0.5rem; font-size:0.7rem;">Copy</button>
                              </div>
                            </div>
                          </div>

                          <!-- One-time backup recovery codes -->
                          <div style="background:color-mix(in srgb, var(--sm-accent) 8%, transparent); border:1px solid color-mix(in srgb, var(--sm-accent) 25%, transparent); border-radius:6px; padding:0.75rem;">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
                              <span style="font-size:0.78rem; font-weight:700; color:var(--sm-accent);">2. Emergency Backup Recovery Codes</span>
                              <button class="btn btn-secondary btn-xs" id="btnCopyCodes_${setWinId}" style="font-size:0.7rem; padding:0.15rem 0.5rem;">Copy All Codes</button>
                            </div>
                            <p style="font-size:0.72rem; color:var(--text-muted); margin-bottom:0.6rem;">
                              Store these backup codes safely. If you lose access to your device, each code can be used once to log in.
                            </p>
                            <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:0.4rem;">
                              ${sRes.backup_codes.map(c => `<code style="background:rgba(var(--shade),0.3); padding:0.2rem 0.4rem; border-radius:4px; font-size:0.75rem; text-align:center; color:var(--text-secondary); font-family:var(--font-mono);">${c}</code>`).join('')}
                            </div>
                          </div>

                          <!-- Step 3: Verification -->
                          <div style="display:flex; flex-direction:column; gap:0.4rem; max-width:340px;">
                            <label style="font-size:0.78rem; font-weight:700; color:var(--text-primary);">3. Verify Authenticator Code</label>
                            <div style="display:flex; gap:0.5rem;">
                              <input type="text" id="inpVerifyCode_${setWinId}" maxlength="6" class="form-control" placeholder="123456"
                                     autocomplete="one-time-code"
                                     style="width:130px; font-size:1.1rem; letter-spacing:0.2em; text-align:center; font-family:var(--font-mono); font-weight:700;">
                              <button class="btn btn-primary btn-sm" id="btnConfirm2FA_${setWinId}">Verify & Enable</button>
                              <button class="btn btn-secondary btn-sm" id="btnCancel2FA_${setWinId}">Cancel</button>
                            </div>
                            <div id="verify2FAStatus_${setWinId}" style="display:none; font-size:0.72rem; margin-top:0.2rem;"></div>
                          </div>
                        </div>
                      `;

                      wizardDiv.querySelector(`#btnCopySecret_${setWinId}`).onclick = () => {
                        navigator.clipboard.writeText(sRes.secret);
                        if (window.showToast) window.showToast('Secret key copied', 'info');
                      };

                      wizardDiv.querySelector(`#btnCopyCodes_${setWinId}`).onclick = () => {
                        navigator.clipboard.writeText(sRes.backup_codes.join('\n'));
                        if (window.showToast) window.showToast('All recovery codes copied', 'info');
                      };

                      wizardDiv.querySelector(`#btnCancel2FA_${setWinId}`).onclick = () => {
                        load2FAState();
                      };

                      const codeInp = wizardDiv.querySelector(`#inpVerifyCode_${setWinId}`);
                      const confirmBtn = wizardDiv.querySelector(`#btnConfirm2FA_${setWinId}`);
                      const statDiv = wizardDiv.querySelector(`#verify2FAStatus_${setWinId}`);

                      confirmBtn.onclick = async () => {
                        const code = codeInp.value.trim();
                        if (code.length < 6) {
                          statDiv.style.display = 'block';
                          statDiv.style.color = 'var(--c-bad)';
                          statDiv.textContent = 'Enter the 6-digit code from your authenticator.';
                          return;
                        }
                        confirmBtn.disabled = true;
                        confirmBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Verifying...`;
                        try {
                          const vResp = await fetch('/api/settings/2fa/verify-enable', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ code })
                          });
                          const vRes = await vResp.json();
                          if (vRes.success) {
                            if (window.showToast) window.showToast('Two-Factor Authentication is now ENABLED!', 'success');
                            load2FAState();
                          } else {
                            statDiv.style.display = 'block';
                            statDiv.style.color = 'var(--c-bad)';
                            statDiv.textContent = vRes.error || 'Verification failed.';
                            confirmBtn.disabled = false;
                            confirmBtn.textContent = 'Verify & Enable';
                          }
                        } catch (err) {
                          statDiv.style.display = 'block';
                          statDiv.style.color = 'var(--c-bad)';
                          statDiv.textContent = 'Network error: ' + err;
                          confirmBtn.disabled = false;
                          confirmBtn.textContent = 'Verify & Enable';
                        }
                      };
                    } else {
                      DesktopModal.alert({ title: '2FA Setup Failed', message: sRes.error || 'Unknown error initializing 2FA setup.', type: 'danger' });
                      startBtn.disabled = false;
                      startBtn.textContent = 'Enable Two-Factor Authentication';
                    }
                  } catch (e) {
                    DesktopModal.alert({ title: 'Network Error', message: 'Network error initializing 2FA: ' + e, type: 'danger' });
                    startBtn.disabled = false;
                    startBtn.textContent = 'Enable Two-Factor Authentication';
                  }
                };
              }
            } catch (_) {}
          };

          load2FAState();

          // Password change handler
          const submitBtn = contentPane.querySelector(`#admSubmitPass_${setWinId}`);
          const curInp = contentPane.querySelector(`#admCurPass_${setWinId}`);
          const newInp = contentPane.querySelector(`#admNewPass_${setWinId}`);
          const confInp = contentPane.querySelector(`#admConfPass_${setWinId}`);
          const statusBox = contentPane.querySelector(`#admPassStatus_${setWinId}`);

          submitBtn.onclick = async () => {
            const current_password = curInp.value;
            const new_password = newInp.value;
            const confirm_password = confInp.value;

            if (!current_password) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = 'Current password is required.';
              return;
            }
            if (!new_password) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = 'New password is required.';
              return;
            }
            if (new_password !== confirm_password) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = 'New passwords do not match.';
              return;
            }

            submitBtn.disabled = true;
            submitBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Updating...`;

            try {
              const resp = await fetch('/api/settings/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ current_password, new_password, confirm_password })
              });
              const res = await resp.json();
              if (res.success) {
                statusBox.style.display = 'block';
                statusBox.style.background = 'rgba(16,185,129,0.12)';
                statusBox.style.color = 'var(--c-ok)';
                statusBox.textContent = '✓ Password updated successfully!';
                curInp.value = '';
                newInp.value = '';
                confInp.value = '';
                if (window.showToast) window.showToast('Password updated successfully', 'success');
              } else {
                statusBox.style.display = 'block';
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = res.error || 'Failed to update password.';
              }
            } catch (e) {
              statusBox.style.display = 'block';
              statusBox.style.background = 'rgba(239,68,68,0.12)';
              statusBox.style.color = 'var(--c-bad)';
              statusBox.textContent = 'Network error: ' + e;
            } finally {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Update Master Password';
            }
          };
        };

        // Render Appearance Tab
        const renderAppearanceTab = () => {
          const currentFontPx = parseInt(localStorage.getItem('shellman_font_size') || '16', 10);
          const currentFontPct = Math.round((currentFontPx / 16) * 100);
          const currentTermTheme = localStorage.getItem('shellman_terminal_theme') || 'shellman';
          const currentAccent = localStorage.getItem('shellman_accent') || 'cyan';
          const look = window.ShellmanLook ? window.ShellmanLook.get() : { fonts: {}, custom: {}, widgetsScale: 100, iconLabel: 100, radius: 100 };
          const lookAreas = window.ShellmanLook ? window.ShellmanLook.AREAS : {};

          const accents = [
            { id: 'cyan', name: 'Cyan', color: '#38bdf8' },
            { id: 'violet', name: 'Violet', color: '#a78bfa' },
            { id: 'emerald', name: 'Emerald', color: '#34d399' },
            { id: 'rose', name: 'Rose', color: '#fb7185' },
            { id: 'amber', name: 'Amber', color: '#fbbf24' }
          ];

          contentPane.innerHTML = `
            <div>
              <h3 class="settings-section-title">Desktop Appearance & Display</h3>
              <p class="settings-section-desc">Personalize system typography, font scale, wallpaper, and visual theme.</p>

              <!-- Light / Dark theme -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;">
                  <div>
                    <div style="font-weight:700; font-size:0.88rem; color:var(--text-primary); margin-bottom:0.25rem;">Theme</div>
                    <div style="font-size:0.75rem; color:var(--text-muted);">Dark, light, or follow this device. Saved in this browser. You can also use the sun and moon switch on the desktop.</div>
                  </div>
                  <span data-theme-toggle style="display:inline-flex;"></span>
                </div>
                <div style="display:flex; gap:0.6rem; margin-top:0.85rem; flex-wrap:wrap;" id="themeModeRow_${setWinId}">
                  ${[['dark','Dark'],['light','Light'],['system','Match device']].map(([k,l]) => `
                    <button type="button" class="btn btn-secondary btn-sm theme-mode-btn" data-mode="${k}" style="border-radius:999px; padding:6px 14px; ${(window.ShellmanTheme && ShellmanTheme.mode() === k) ? 'border-color:var(--sm-accent); color:var(--sm-accent);' : ''}">${l}</button>`).join('')}
                </div>
              </div>

              <!-- 0. Accent Color Picker Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.88rem; color:var(--text-primary); margin-bottom:0.25rem;">System Accent Color</div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-bottom:0.85rem;">
                  Choose the primary accent color. The entire UI (active windows, sliding dock indicator, telemetry rings, gauges, buttons) follows seamlessly.
                </div>
                <div style="display:flex; align-items:center; gap:0.65rem; flex-wrap:wrap;">
                  ${accents.map(acc => `
                    <button type="button" class="accent-color-btn" data-accent="${acc.id}" style="
                      display:inline-flex; align-items:center; gap:8px; padding:6px 14px; border-radius:999px;
                      background: ${currentAccent === acc.id ? 'var(--sm-surface, rgba(255,255,255,0.08))' : 'rgba(var(--wash),0.04)'};
                      border: 1.5px solid ${currentAccent === acc.id ? acc.color : 'rgba(var(--wash),0.12)'};
                      box-shadow: ${currentAccent === acc.id ? `0 0 12px ${acc.color}50` : 'none'};
                      color: var(--text-primary); font-size:0.78rem; font-weight:600; cursor:pointer; transition:all 0.2s ease;
                    ">
                      <span style="width:11px; height:11px; border-radius:50%; background:${acc.color}; box-shadow:0 0 8px ${acc.color};"></span>
                      <span>${acc.name}</span>
                    </button>
                  `).join('')}
                </div>
              </div>

              <!-- 1. System Font Size & UI Scale Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.75rem; flex-wrap:wrap; gap:0.5rem;">
                  <div>
                    <div style="font-weight:700; font-size:0.88rem; color:var(--text-primary);">System Font Size & Typography Scale</div>
                    <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                      Applies globally across all windows, Task Manager, File Manager, Nginx editor, headers, and menus.
                    </div>
                  </div>
                  <span id="fontScaleBadge_${setWinId}" style="font-family:var(--font-mono); font-size:0.75rem; font-weight:700; padding:3px 10px; border-radius:12px; background:color-mix(in srgb, var(--sm-accent) 15%, transparent); color:var(--sm-accent); border:1px solid color-mix(in srgb, var(--sm-accent) 30%, transparent);">
                    ${currentFontPx}px (${currentFontPct}%${currentFontPx === 16 ? ' Default' : ''})
                  </span>
                </div>

                <!-- Quick Presets -->
                <div style="display:flex; align-items:center; gap:0.4rem; margin-bottom:1rem; flex-wrap:wrap;">
                  <span style="font-size:0.72rem; color:var(--text-muted); font-weight:600; margin-right:4px;">Presets:</span>
                  <button class="btn ${currentFontPx === 13 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="13">Small (13px)</button>
                  <button class="btn ${currentFontPx === 14 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="14">Compact (14px)</button>
                  <button class="btn ${currentFontPx === 16 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="16">Default (16px)</button>
                  <button class="btn ${currentFontPx === 18 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="18">Medium (18px)</button>
                  <button class="btn ${currentFontPx === 20 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="20">Large (20px)</button>
                  <button class="btn ${currentFontPx === 22 ? 'btn-primary' : 'btn-secondary'} btn-xs font-preset-btn" data-size="22">Extra Large (22px)</button>
                </div>

                <!-- Range Slider -->
                <div style="display:flex; align-items:center; gap:0.75rem; margin-bottom:1.25rem;">
                  <span style="font-size:0.72rem; color:var(--text-muted); font-family:var(--font-mono);">12px</span>
                  <input type="range" class="form-range" id="fontSizeSlider_${setWinId}" min="12" max="24" step="1" value="${currentFontPx}" style="flex:1; accent-color:var(--sm-accent); cursor:pointer;">
                  <span style="font-size:0.72rem; color:var(--text-muted); font-family:var(--font-mono);">24px</span>
                  <button class="btn btn-ghost btn-xs" id="resetFontBtn_${setWinId}" title="Reset to standard 16px font size">Reset</button>
                </div>

                <!-- Live Preview Box -->
                <div style="background:rgba(var(--panel-rgb),0.6); border:1px solid rgba(var(--wash),0.08); border-radius:6px; padding:0.85rem 1rem;">
                  <div style="font-size:0.68rem; text-transform:uppercase; letter-spacing:0.04em; color:var(--text-muted); font-weight:700; margin-bottom:0.4rem;">Live Preview</div>
                  <div id="fontPreviewBox_${setWinId}" style="display:flex; flex-direction:column; gap:0.4rem;">
                    <div style="font-size:0.95rem; font-weight:700; color:var(--text-primary);">Task Manager & App Window Header</div>
                    <div style="font-size:0.78rem; color:var(--text-secondary); line-height:1.45;">Process PID 1814781 (gunicorn) is active and running with 0% CPU and 9.6% RAM.</div>
                    <div style="display:flex; gap:0.5rem; align-items:center; margin-top:2px;">
                      <span style="display:inline-flex; align-items:center; gap:5px; padding:2px 8px; border-radius:12px; background:rgba(52,211,153,0.14); color:var(--c-ok); font-size:0.72rem; font-weight:600;">
                        <span style="width:6px; height:6px; border-radius:50%; background:#34d399;"></span>Active
                      </span>
                      <span style="font-family:var(--font-mono); font-size:0.72rem; color:var(--sm-accent);">/var/www/site/app.py</span>
                      <button class="btn btn-secondary btn-xs" style="pointer-events:none; padding:2px 8px;">Sample Button</button>
                    </div>
                  </div>
                </div>
              </div>

              <!-- 1b. Fonts & Look Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;" id="lookCard_${setWinId}">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap; margin-bottom:.25rem;">
                  <div style="font-weight:700; font-size:0.88rem; color:var(--text-primary);">Fonts & Look</div>
                  <button class="btn btn-ghost btn-xs" id="lookReset_${setWinId}">Reset all to default</button>
                </div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-bottom:0.85rem;">
                  Pick a different font for each part of the desktop. Changes apply instantly and are saved in this browser. Fonts that are not installed on your computer are fetched from Google Fonts the first time you choose them.
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(250px,1fr)); gap:.85rem;">
                  ${Object.entries(lookAreas).map(([area, info]) => `
                    <div>
                      <label style="display:block; font-size:.74rem; font-weight:700; color:var(--text-secondary); margin-bottom:.25rem;">${info.label}</label>
                      <select class="form-control look-font" data-area="${area}" style="width:100%; font-size:.78rem; padding:.4rem .55rem;">
                        ${info.list.map(f => `<option value="${f.id}" ${(look.fonts[area] || 'default') === f.id ? 'selected' : ''}>${f.name}</option>`).join('')}
                        <option value="custom" ${look.fonts[area] === 'custom' ? 'selected' : ''}>Other font (type its name)…</option>
                      </select>
                      <input class="form-control look-custom" data-area="${area}" placeholder="e.g. Comic Sans MS" value="${(look.custom[area] || '').replace(/"/g, '&quot;')}" style="width:100%; margin-top:.3rem; font-size:.78rem; padding:.35rem .55rem; display:${look.fonts[area] === 'custom' ? 'block' : 'none'};">
                      <div style="font-size:.68rem; color:var(--text-muted); margin-top:.2rem; line-height:1.35;">${info.hint}</div>
                    </div>`).join('')}
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(250px,1fr)); gap:.85rem; margin-top:1.1rem;">
                  ${[['widgetsScale', 'Desktop widgets size', 70, 130, 5], ['iconLabel', 'Desktop icon label size', 70, 160, 5], ['radius', 'Corner roundness', 0, 200, 10]].map(([k, label, lo, hi, step]) => `
                    <div>
                      <label style="display:flex; justify-content:space-between; font-size:.74rem; font-weight:700; color:var(--text-secondary); margin-bottom:.25rem;"><span>${label}</span><span class="look-val" data-k="${k}" style="font-family:var(--font-mono); color:var(--sm-accent);">${look[k]}%</span></label>
                      <input type="range" class="look-range" data-k="${k}" min="${lo}" max="${hi}" step="${step}" value="${look[k]}" style="width:100%; accent-color:var(--sm-accent); cursor:pointer;">
                    </div>`).join('')}
                </div>
                <div style="margin-top:1rem; background:rgba(var(--panel-rgb),0.6); border:1px solid rgba(var(--wash),0.08); border-radius:6px; padding:.75rem 1rem;">
                  <div style="font-size:1rem; font-weight:700; font-family:var(--sm-font-display);">Heading preview: 18:42 Tuesday</div>
                  <div style="font-size:.8rem; margin:.25rem 0;">The quick brown fox jumps over the lazy dog. 0123456789</div>
                  <div style="font-family:var(--font-mono); font-size:.78rem; color:var(--sm-accent);">$ sudo systemctl restart nginx &nbsp; /home/user/app.py</div>
                </div>
              </div>

              <!-- 2. Terminal Color Theme Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.88rem; color:var(--text-primary); margin-bottom:0.25rem;">Terminal Color Theme</div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-bottom:0.85rem;">
                  Choose the color theme for all SSH terminal instances and the integrated code terminal.
                </div>
                <div style="display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap;">
                  <select class="form-control" id="settingsTermTheme_${setWinId}" data-terminal-theme-select style="max-width:320px; font-size:0.8rem; padding:0.4rem 0.6rem;">
                    ${Object.values(SHELLMAN_TERMINAL_THEMES).map(t => `<option value="${t.id}" ${currentTermTheme === t.id ? 'selected' : ''}>${t.name}</option>`).join('')}
                  </select>
                </div>
              </div>

              <!-- 2. Wallpaper (one per theme, chosen from presets) -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.75rem;">Wallpaper</div>
                <div id="wallCurrent_${setWinId}" style="display:grid; grid-template-columns:1fr 1fr; gap:0.85rem; margin-bottom:1.1rem;"></div>

                <div style="display:flex; align-items:baseline; justify-content:space-between; margin-bottom:0.5rem;">
                  <div style="font-size:0.72rem; font-weight:600; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.06em;">Presets</div>
                  <div id="wallCount_${setWinId}" style="font-size:0.72rem; color:var(--text-muted);"></div>
                </div>
                <div id="wallPresets_${setWinId}" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:0.75rem; margin-bottom:1.1rem;"></div>

                <div style="font-size:0.72rem; font-weight:600; color:var(--text-muted); margin-bottom:0.5rem; text-transform:uppercase; letter-spacing:0.06em;">Add a preset: upload from device</div>
                <div id="wallDrop_${setWinId}" style="border:1.5px dashed var(--sm-line-strong,rgba(var(--wash),0.22)); border-radius:8px; padding:0.9rem 1rem; display:flex; align-items:center; gap:0.85rem; flex-wrap:wrap; margin-bottom:1rem;">
                  <button type="button" class="btn btn-secondary btn-sm" id="wallUploadBtn_${setWinId}">Choose file</button>
                  <input type="file" id="wallFile_${setWinId}" accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp,video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.m4v,.mov,.webm,.ogv,.gif" style="display:none;">
                  <div style="flex:1; min-width:200px;">
                    <div id="wallUpMsg_${setWinId}" style="font-size:0.76rem; color:var(--text-secondary);">or drop an image or video here</div>
                    <div style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">JPG, PNG, WebP, AVIF, BMP, GIF (up to 40 MB) &middot; MP4, WebM, MOV, OGV (up to 300 MB). GIFs and videos play as a live wallpaper (muted, paused when the tab is hidden).</div>
                    <div id="wallUpBar_${setWinId}" style="display:none; height:4px; border-radius:2px; background:var(--sm-line,rgba(var(--wash),0.12)); margin-top:6px; overflow:hidden;"><div style="height:100%; width:0; background:var(--sm-accent);"></div></div>
                  </div>
                </div>

                <div style="font-size:0.72rem; font-weight:600; color:var(--text-muted); margin-bottom:0.5rem; text-transform:uppercase; letter-spacing:0.06em;">Add a preset: image or video URL</div>
                <div style="display:flex; gap:0.5rem;">
                  <input type="text" class="form-control" id="customWallUrl_${setWinId}" placeholder="https://.../image.jpg  or  .../clip.mp4" style="flex:1; font-size:0.8rem; padding:0.4rem 0.6rem;">
                  <button class="btn btn-primary btn-sm" id="applyWallBtn_${setWinId}">Add</button>
                </div>
              </div>

              ${window.ShellmanFX ? window.ShellmanFX.settingsCard() : ''}
            </div>
          `;
          if (window.ShellmanFX) window.ShellmanFX.bindSettings(contentPane);

          const paintThemeBtns = () => contentPane.querySelectorAll('.theme-mode-btn').forEach(b => {
            const on = window.ShellmanTheme && ShellmanTheme.mode() === b.dataset.mode;
            b.style.borderColor = on ? 'var(--sm-accent)' : ''; b.style.color = on ? 'var(--sm-accent)' : '';
          });
          contentPane.querySelectorAll('.theme-mode-btn').forEach(b => {
            b.onclick = () => { if (window.ShellmanTheme) { ShellmanTheme.set(b.dataset.mode, b); setTimeout(paintThemeBtns, 50); } };
          });
          if (window.ShellmanTheme) ShellmanTheme.mount();
          contentPane.querySelectorAll('.accent-color-btn').forEach(btn => {
            btn.onclick = () => {
              const accId = btn.dataset.accent;
              if (window.applyAccentColor) {
                window.applyAccentColor(accId);
              } else {
                localStorage.setItem('shellman_accent', accId);
                document.documentElement.setAttribute('data-accent', accId);
              }
              renderAppearanceTab();
              if (window.showToast) window.showToast(`Accent color updated to ${accId.toUpperCase()}`, 'success');
            };
          });

          // Font scaling logic
          const applyFontSize = (size) => {
            const s = parseInt(size, 10) || 16;
            document.documentElement.style.fontSize = `${s}px`;
            document.documentElement.style.setProperty('--app-font-size', `${s}px`);
            document.documentElement.style.setProperty('--app-font-scale', (s / 16).toString());
            localStorage.setItem('shellman_font_size', s.toString());

            const badge = contentPane.querySelector(`#fontScaleBadge_${setWinId}`);
            if (badge) {
              const pct = Math.round((s / 16) * 100);
              badge.textContent = `${s}px (${pct}%${s === 16 ? ' Default' : ''})`;
            }

            const slider = contentPane.querySelector(`#fontSizeSlider_${setWinId}`);
            if (slider && parseInt(slider.value, 10) !== s) {
              slider.value = s;
            }

            contentPane.querySelectorAll('.font-preset-btn').forEach(btn => {
              const bSize = parseInt(btn.dataset.size, 10);
              btn.className = (bSize === s)
                ? 'btn btn-primary btn-xs font-preset-btn'
                : 'btn btn-secondary btn-xs font-preset-btn';
            });

            // Dynamically scale any open terminals
            if (window._shellmanTerminals) {
              window._shellmanTerminals.forEach(t => {
                try {
                  t.options.fontSize = Math.max(10, Math.round(14 * (s / 16)));
                  if (t._fitAddon) t._fitAddon.fit();
                } catch (_) {}
              });
            }
          };

          const slider = contentPane.querySelector(`#fontSizeSlider_${setWinId}`);
          if (slider) {
            slider.oninput = (e) => applyFontSize(e.target.value);
          }

          contentPane.querySelectorAll('.font-preset-btn').forEach(btn => {
            btn.onclick = () => applyFontSize(btn.dataset.size);
          });

          const resetFontBtn = contentPane.querySelector(`#resetFontBtn_${setWinId}`);
          if (resetFontBtn) {
            resetFontBtn.onclick = () => applyFontSize(16);
          }

          // Fonts & Look handlers
          const lookCard = contentPane.querySelector(`#lookCard_${setWinId}`);
          if (lookCard && window.ShellmanLook) {
            lookCard.querySelectorAll('.look-font').forEach(sel => {
              sel.onchange = () => {
                const area = sel.dataset.area;
                const custom = lookCard.querySelector(`.look-custom[data-area="${area}"]`);
                custom.style.display = sel.value === 'custom' ? 'block' : 'none';
                window.ShellmanLook.set({ fonts: { [area]: sel.value === 'default' ? '' : sel.value } });
                if (sel.value === 'custom') custom.focus();
              };
            });
            lookCard.querySelectorAll('.look-custom').forEach(inp => {
              inp.oninput = () => window.ShellmanLook.set({ custom: { [inp.dataset.area]: inp.value } });
            });
            lookCard.querySelectorAll('.look-range').forEach(r => {
              r.oninput = () => {
                lookCard.querySelector(`.look-val[data-k="${r.dataset.k}"]`).textContent = r.value + '%';
                window.ShellmanLook.set({ [r.dataset.k]: r.value });
              };
            });
            lookCard.querySelector(`#lookReset_${setWinId}`).onclick = () => {
              window.ShellmanLook.reset();
              renderAppearanceTab();
              if (window.showToast) window.showToast('Fonts and look reset to default', 'success');
            };
          }

          const settingsTermTheme = contentPane.querySelector(`#settingsTermTheme_${setWinId}`);
          if (settingsTermTheme) {
            settingsTermTheme.onchange = (e) => {
              applyShellmanTerminalTheme(e.target.value);
              const themeName = (SHELLMAN_TERMINAL_THEMES[e.target.value] || {}).name || e.target.value;
              if (window.showToast) window.showToast(`Terminal theme set to ${themeName}`, 'success');
            };
          }

          const SW = window.ShellmanWallpaper;
          const esc = (u) => String(u).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
          const cssUrl = (u) => esc(String(u).replace(/'/g, '%27'));
          const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); };
          const thumb = (u, h) => (SW && SW.isVideo(u))
            ? `<video src="${esc(u)}#t=0.1" muted preload="metadata" playsinline style="display:block; width:100%; height:${h}px; object-fit:cover; pointer-events:none;"></video>`
            : `<div style="height:${h}px; background:url('${cssUrl(u)}') center/cover;"></div>`;
          const curBox = contentPane.querySelector(`#wallCurrent_${setWinId}`);
          const presetBox = contentPane.querySelector(`#wallPresets_${setWinId}`);
          const countEl = contentPane.querySelector(`#wallCount_${setWinId}`);
          const isDefault = (u) => /wallpaper-8k\.jpg$/.test(u);
          const BORDER = 'var(--sm-line-strong,rgba(var(--wash),0.16))';

          const paintWalls = () => {
            if (!SW) return;
            const cur = SW.current();
            if (curBox) {
              curBox.innerHTML = ['dark', 'light'].map(m => `
                <div style="border:1px solid ${BORDER}; border-radius:8px; overflow:hidden;">
                  ${thumb(cur[m], 76)}
                  <div style="padding:0.35rem 0.6rem; font-size:0.74rem; color:var(--text-secondary); display:flex; justify-content:space-between;">
                    <span>${m === 'dark' ? 'Dark mode' : 'Light mode'}</span>
                    <span style="color:var(--text-muted);">${isDefault(cur[m]) ? 'Default' : (SW.isAnimated(cur[m]) ? 'Live' : 'Custom')}</span>
                  </div>
                </div>`).join('');
            }
            if (!presetBox) return;
            const list = SW.presets();
            if (countEl) countEl.textContent = list.length + ' / ' + SW.MAX_PRESETS + ' saved';
            const btn = (u, tgt, label, on) => `<button type="button" class="wall-set" data-url="${esc(u)}" data-target="${tgt}" style="flex:1; padding:0.28rem 0; font-size:0.72rem; border:0; ${tgt === 'dark' ? '' : 'border-left:1px solid ' + BORDER + ';'} cursor:pointer; background:${on ? 'var(--sm-accent-soft, rgba(56,189,248,0.15))' : 'none'}; color:${on ? 'var(--sm-accent)' : 'var(--text-secondary)'}; font-weight:${on ? '600' : '400'};">${label}</button>`;
            const card = (u, builtin) => {
              const d = cur.dark === u, l = cur.light === u;
              const tag = d && l ? 'Dark + Light' : (d ? 'Dark' : (l ? 'Light' : ''));
              return `
              <div style="border:1px solid ${d || l ? 'var(--sm-accent)' : BORDER}; border-radius:8px; overflow:hidden;">
                <div style="position:relative;">
                  ${thumb(u, 84)}
                  ${builtin ? '<span style="position:absolute; left:4px; bottom:4px; font-size:0.64rem; background:rgba(0,0,0,0.65); color:#fff; padding:1px 6px; border-radius:3px;">Default Studio</span>' : ''}
                  ${SW.isAnimated(u) ? '<span style="position:absolute; left:4px; top:4px; font-size:0.62rem; background:rgba(0,0,0,0.65); color:#fff; padding:1px 6px; border-radius:3px;">Live</span>' : ''}
                  ${tag ? `<span style="position:absolute; right:4px; bottom:4px; font-size:0.62rem; background:var(--sm-accent); color:#fff; padding:1px 6px; border-radius:3px;">${tag}</span>` : ''}
                  ${builtin ? '' : `<button type="button" class="wall-del" data-url="${esc(u)}" title="Delete preset" style="position:absolute; top:4px; right:4px; width:20px; height:20px; border:0; border-radius:50%; background:rgba(0,0,0,0.65); color:#fff; font-size:13px; line-height:1; cursor:pointer;">&times;</button>`}
                </div>
                <div style="display:flex; border-top:1px solid ${BORDER};">
                  ${btn(u, 'dark', 'Dark', d && !l)}${btn(u, 'light', 'Light', l && !d)}${btn(u, 'both', 'Both', d && l)}
                </div>
              </div>`;
            };
            presetBox.innerHTML = card(SW.DEFAULT_URL, true) + list.map(u => card(u, false)).join('');
            presetBox.querySelectorAll('.wall-set').forEach(b => {
              b.onclick = () => {
                SW.assign(b.dataset.url, b.dataset.target);
                paintWalls();
                toast((SW.isVideo(b.dataset.url) ? 'Live wallpaper' : 'Wallpaper') + ' set for ' + (b.dataset.target === 'both' ? 'dark and light mode' : b.dataset.target + ' mode'));
              };
            });
            presetBox.querySelectorAll('.wall-del').forEach(d => {
              d.onclick = () => {
                const u = d.dataset.url;
                SW.removePreset(u);
                const m = /^\/wallpapers\/([a-f0-9]{20}\.[a-z0-9]+)$/.exec(u);
                if (m) fetch('/api/wallpapers/' + m[1], { method: 'DELETE' }).catch(() => {});   // uploaded file: delete it too
                paintWalls();
              };
            });
          };

          // add to presets (does not change what is in use)
          const addPreset = (url) => {
            const why = SW.addPreset(url);
            if (why) { toast(why, 'warning'); return false; }
            paintWalls();
            toast('Added to presets. Choose Dark, Light or Both.');
            return true;
          };

          // ---- upload from device ----
          const upBtn = contentPane.querySelector(`#wallUploadBtn_${setWinId}`);
          const upFile = contentPane.querySelector(`#wallFile_${setWinId}`);
          const upMsg = contentPane.querySelector(`#wallUpMsg_${setWinId}`);
          const upBar = contentPane.querySelector(`#wallUpBar_${setWinId}`);
          const upDrop = contentPane.querySelector(`#wallDrop_${setWinId}`);
          const IMG_X = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp'], VID_X = ['mp4', 'm4v', 'mov', 'webm', 'ogv'];
          const upSay = (t, bad) => { if (upMsg) { upMsg.textContent = t; upMsg.style.color = bad ? 'var(--c-bad,#dc2626)' : 'var(--text-secondary)'; } };
          const uploadFile = (file) => {
            if (!file) return;
            if (SW.presets().length >= SW.MAX_PRESETS) { upSay('Preset limit reached (' + SW.MAX_PRESETS + '). Delete one first.', true); return; }
            const ext = (file.name.split('.').pop() || '').toLowerCase();
            const isVid = VID_X.includes(ext);
            if (!isVid && !IMG_X.includes(ext)) { upSay('Unsupported type. Use an image (JPG, PNG, WebP, GIF, AVIF) or a video (MP4, WebM, MOV, OGV).', true); return; }
            if (file.size > (isVid ? 300 : 40) * 1048576) { upSay('Too large. Limit is ' + (isVid ? '300' : '40') + ' MB.', true); return; }
            const fd = new FormData(); fd.append('file', file);
            const x = new XMLHttpRequest();
            x.open('POST', '/api/wallpapers/upload');
            if (upBar) { upBar.style.display = 'block'; upBar.firstElementChild.style.width = '0'; }
            upSay('Uploading ' + file.name + ' ...');
            x.upload.onprogress = (ev) => { if (ev.lengthComputable && upBar) upBar.firstElementChild.style.width = Math.round(ev.loaded / ev.total * 100) + '%'; };
            x.onerror = () => { upSay('Upload failed (network).', true); if (upBar) upBar.style.display = 'none'; };
            x.onload = () => {
              if (upBar) upBar.style.display = 'none';
              let j = {}; try { j = JSON.parse(x.responseText); } catch (_) {}
              if (x.status === 200 && j.success && j.item) {
                upSay('Uploaded ' + file.name);
                addPreset(j.item.url);
              } else {
                upSay(j.error || j.message || ('Upload failed (' + x.status + ').'), true);
              }
            };
            x.send(fd);
          };
          if (upBtn && upFile) {
            upBtn.onclick = () => upFile.click();
            upFile.onchange = () => { uploadFile(upFile.files[0]); upFile.value = ''; };
          }
          if (upDrop) {
            ['dragenter', 'dragover'].forEach(n => upDrop.addEventListener(n, (e) => { e.preventDefault(); upDrop.style.borderColor = 'var(--sm-accent)'; }));
            ['dragleave', 'drop'].forEach(n => upDrop.addEventListener(n, (e) => { e.preventDefault(); upDrop.style.borderColor = ''; }));
            upDrop.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) uploadFile(f); });
          }

          // files already on the server (cleared browser storage, another browser) come back as presets while there is room
          fetch('/api/wallpapers').then(r => r.ok ? r.json() : null).then(j => {
            if (j && j.success) { (j.items || []).forEach(it => SW.addPreset(it.url)); }
            paintWalls();
          }).catch(() => {});

          paintWalls();
          // keep the "in use" tags right if the theme is switched while Settings is open
          window.addEventListener('shellman-theme', paintWalls);

          const applyBtn = contentPane.querySelector(`#applyWallBtn_${setWinId}`);
          const inp = contentPane.querySelector(`#customWallUrl_${setWinId}`);
          if (applyBtn && inp) {
            applyBtn.onclick = () => {
              const u = inp.value.trim();
              if (u && addPreset(u)) inp.value = '';
            };
          }
        };

        // Render Server Health & Alerts Tab
        const renderAlertsTab = () => {
          const toastEnabled = localStorage.getItem('shellman_toast_alerts') !== 'false';
          const pushEnabled = localStorage.getItem('shellman_push_alerts') !== 'false';
          const currentCpuThresh = localStorage.getItem('shellman_alert_cpu_threshold') || '90';
          const currentRamThresh = localStorage.getItem('shellman_alert_ram_threshold') || '90';
          const currentDuration = localStorage.getItem('shellman_alert_duration_mins') || '5';
          const hasNotif = 'Notification' in window;
          const perm = hasNotif ? Notification.permission : 'unsupported';

          let permBadge = '';
          if (!hasNotif) {
            permBadge = '<span style="font-size:0.68rem; background:rgba(148,163,184,0.15); color:var(--text-muted); padding:0.1rem 0.4rem; border-radius:4px; font-weight:600;">UNSUPPORTED</span>';
          } else if (perm === 'granted') {
            permBadge = '<span style="font-size:0.68rem; background:rgba(16,185,129,0.15); color:var(--c-ok); padding:0.1rem 0.4rem; border-radius:4px; font-weight:600;">ALLOWED</span>';
          } else if (perm === 'denied') {
            permBadge = '<span style="font-size:0.68rem; background:rgba(239,68,68,0.15); color:var(--c-bad); padding:0.1rem 0.4rem; border-radius:4px; font-weight:600;">BLOCKED</span>';
          } else {
            permBadge = '<span style="font-size:0.68rem; background:rgba(245,158,11,0.15); color:var(--c-warn); padding:0.1rem 0.4rem; border-radius:4px; font-weight:600;">PROMPT REQUIRED</span>';
          }

          contentPane.innerHTML = `
            <div>
              <h3 class="settings-section-title">Server Health & Notifications</h3>
              <p class="settings-section-desc">Configure automated alerts for offline nodes and customize resource threshold triggers for CPU and RAM.</p>

              <!-- Server-side alerts: rules, channels (Telegram / Slack / Discord / webhook / e-mail) and incident history -->
              <div id="serverAlertsMount_${setWinId}" style="margin-bottom:1.25rem;"></div>

              <!-- Channels Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.25rem;">Alert Notification Channels</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem;">Choose how ShellMan notifies you when a monitored server requires attention.</p>

                <div style="display:flex; flex-direction:column; gap:0.9rem;">
                  <!-- In-App Toasts -->
                  <div style="display:flex; align-items:center; justify-content:space-between; padding:0.65rem 0.85rem; background:rgba(var(--wash),0.03); border-radius:6px; border:1px solid var(--border-color);">
                    <div>
                      <div style="font-size:0.82rem; font-weight:600; color:var(--text-primary);">In-App Desktop Toast Banners</div>
                      <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px;">Real-time glassmorphism alerts rendered directly inside the ShellMan desktop workspace.</div>
                    </div>
                    <label style="position:relative; display:inline-block; width:38px; height:20px; margin:0; cursor:pointer;">
                      <input type="checkbox" id="chkToastAlerts_${setWinId}" ${toastEnabled ? 'checked' : ''} style="opacity:0; width:0; height:0;">
                      <span id="sliderToast_${setWinId}" style="position:absolute; top:0; left:0; right:0; bottom:0; background-color:${toastEnabled ? '#0284c7' : '#334155'}; border-radius:20px; transition:.2s;"></span>
                    </label>
                  </div>

                  <!-- OS / Browser Notifications -->
                  <div style="display:flex; align-items:center; justify-content:space-between; padding:0.65rem 0.85rem; background:rgba(var(--wash),0.03); border-radius:6px; border:1px solid var(--border-color);">
                    <div>
                      <div style="display:flex; align-items:center; gap:0.5rem;">
                        <span style="font-size:0.82rem; font-weight:600; color:var(--text-primary);">Browser & OS Push Notifications</span>
                        ${permBadge}
                      </div>
                      <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px;">Native desktop push alerts via Web Notifications API / PWA when ShellMan is minimized or in background.</div>
                    </div>
                    <div style="display:flex; align-items:center; gap:0.6rem;">
                      ${hasNotif && perm !== 'granted' ? `<button class="btn btn-secondary btn-xs" id="btnRequestPerm_${setWinId}" style="font-size:0.72rem; padding:0.2rem 0.5rem;">Request Permission</button>` : ''}
                      <label style="position:relative; display:inline-block; width:38px; height:20px; margin:0; cursor:pointer;">
                        <input type="checkbox" id="chkPushAlerts_${setWinId}" ${pushEnabled ? 'checked' : ''} style="opacity:0; width:0; height:0;">
                        <span id="sliderPush_${setWinId}" style="position:absolute; top:0; left:0; right:0; bottom:0; background-color:${pushEnabled ? '#0284c7' : '#334155'}; border-radius:20px; transition:.2s;"></span>
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Configurable Resource Thresholds Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.25rem;">Resource Alert Thresholds</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem;">Set custom numbers for resource thresholds and sustained duration before ShellMan dispatches warnings.</p>

                <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.85rem; margin-bottom:1rem;">
                  <!-- CPU Threshold -->
                  <div style="background:rgba(var(--wash),0.02); border:1px solid var(--border-color); border-radius:6px; padding:0.75rem;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:var(--text-secondary); margin-bottom:0.4rem;">
                      CPU Alert Limit
                    </label>
                    <div style="display:flex; align-items:center; gap:0.4rem; margin-bottom:0.5rem;">
                      <input type="number" id="inpCpuThresh_${setWinId}" min="1" max="100" class="form-control" value="${currentCpuThresh}" style="width:75px; text-align:center; font-weight:700; font-size:0.88rem; padding:0.35rem 0.4rem;">
                      <span style="font-size:0.82rem; font-weight:600; color:var(--text-muted);">%</span>
                    </div>
                    <div style="display:flex; gap:0.25rem; flex-wrap:wrap;">
                      ${['60','70','80','85','90','95'].map(v => `<button type="button" class="btn btn-secondary btn-xs btn-preset-cpu" data-val="${v}" style="font-size:0.68rem; padding:0.15rem 0.4rem; ${currentCpuThresh === v ? 'border-color:var(--sm-accent); color:var(--sm-accent);' : ''}">${v}%</button>`).join('')}
                    </div>
                  </div>

                  <!-- RAM Threshold -->
                  <div style="background:rgba(var(--wash),0.02); border:1px solid var(--border-color); border-radius:6px; padding:0.75rem;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:var(--text-secondary); margin-bottom:0.4rem;">
                      RAM Alert Limit
                    </label>
                    <div style="display:flex; align-items:center; gap:0.4rem; margin-bottom:0.5rem;">
                      <input type="number" id="inpRamThresh_${setWinId}" min="1" max="100" class="form-control" value="${currentRamThresh}" style="width:75px; text-align:center; font-weight:700; font-size:0.88rem; padding:0.35rem 0.4rem;">
                      <span style="font-size:0.82rem; font-weight:600; color:var(--text-muted);">%</span>
                    </div>
                    <div style="display:flex; gap:0.25rem; flex-wrap:wrap;">
                      ${['60','70','80','85','90','95'].map(v => `<button type="button" class="btn btn-secondary btn-xs btn-preset-ram" data-val="${v}" style="font-size:0.68rem; padding:0.15rem 0.4rem; ${currentRamThresh === v ? 'border-color:var(--sm-accent); color:var(--sm-accent);' : ''}">${v}%</button>`).join('')}
                    </div>
                  </div>

                  <!-- Duration Filter -->
                  <div style="background:rgba(var(--wash),0.02); border:1px solid var(--border-color); border-radius:6px; padding:0.75rem;">
                    <label style="display:block; font-size:0.75rem; font-weight:700; color:var(--text-secondary); margin-bottom:0.4rem;">
                      Sustained Duration
                    </label>
                    <div style="display:flex; align-items:center; gap:0.4rem; margin-bottom:0.5rem;">
                      <input type="number" id="inpDuration_${setWinId}" min="1" max="60" class="form-control" value="${currentDuration}" style="width:75px; text-align:center; font-weight:700; font-size:0.88rem; padding:0.35rem 0.4rem;">
                      <span style="font-size:0.82rem; font-weight:600; color:var(--text-muted);">mins</span>
                    </div>
                    <div style="display:flex; gap:0.25rem; flex-wrap:wrap;">
                      ${['1','2','3','5','10'].map(v => `<button type="button" class="btn btn-secondary btn-xs btn-preset-dur" data-val="${v}" style="font-size:0.68rem; padding:0.15rem 0.4rem; ${currentDuration === v ? 'border-color:var(--sm-accent); color:var(--sm-accent);' : ''}">${v}m</button>`).join('')}
                    </div>
                  </div>
                </div>

                <div style="padding:0.6rem 0.8rem; background:rgba(239,68,68,0.06); border:1px solid rgba(239,68,68,0.2); border-radius:6px; display:flex; align-items:center; gap:0.5rem;">
                  <svg style="width:16px;height:16px;color:var(--c-bad);flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
                  <div style="font-size:0.72rem; color:var(--text-secondary); line-height:1.4;">
                    <strong>Node Outage Detection:</strong> Always active. Alerts automatically after 3 failed consecutive polls (~15s) and sends recovery notifications when connectivity returns.
                  </div>
                </div>
              </div>

              <!-- Test Alert Card -->
              <div class="settings-card" style="display:flex; align-items:center; justify-content:space-between;">
                <div>
                  <div style="font-weight:600; font-size:0.82rem; color:var(--text-primary);">Test Notification Dispatcher</div>
                  <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px;">Trigger a mock health alert to verify both in-app toast and OS push notifications.</div>
                </div>
                <button class="btn btn-secondary btn-sm" id="btnTestAlert_${setWinId}" style="display:inline-flex; align-items:center; gap:0.4rem;">
                  <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                  Dispatch Test Alert
                </button>
              </div>
            </div>
          `;

          if (window.ShellmanAlertsUI) ShellmanAlertsUI.mount(contentPane.querySelector('#serverAlertsMount_' + setWinId));

          // Handlers
          const chkToast = contentPane.querySelector(`#chkToastAlerts_${setWinId}`);
          const sliderToast = contentPane.querySelector(`#sliderToast_${setWinId}`);
          if (chkToast) {
            chkToast.onchange = (e) => {
              localStorage.setItem('shellman_toast_alerts', e.target.checked ? 'true' : 'false');
              if (sliderToast) sliderToast.style.backgroundColor = e.target.checked ? '#0284c7' : '#334155';
            };
          }

          const chkPush = contentPane.querySelector(`#chkPushAlerts_${setWinId}`);
          const sliderPush = contentPane.querySelector(`#sliderPush_${setWinId}`);
          if (chkPush) {
            chkPush.onchange = (e) => {
              localStorage.setItem('shellman_push_alerts', e.target.checked ? 'true' : 'false');
              if (sliderPush) sliderPush.style.backgroundColor = e.target.checked ? '#0284c7' : '#334155';
            };
          }

          // Custom numeric inputs & presets
          const inpCpu = contentPane.querySelector(`#inpCpuThresh_${setWinId}`);
          const cpuPresets = contentPane.querySelectorAll('.btn-preset-cpu');
          const saveCpu = (val) => {
            const num = Math.min(100, Math.max(1, parseInt(val, 10) || 90));
            inpCpu.value = num;
            localStorage.setItem('shellman_alert_cpu_threshold', String(num));
            cpuPresets.forEach(b => {
              const active = b.getAttribute('data-val') === String(num);
              b.style.borderColor = active ? '#38bdf8' : '';
              b.style.color = active ? 'var(--c-teal)' : '';
            });
            if (window.showToast) window.showToast(`CPU alert threshold set to ${num}%`, 'info');
          };
          if (inpCpu) {
            inpCpu.onchange = (e) => saveCpu(e.target.value);
            cpuPresets.forEach(b => {
              b.onclick = () => saveCpu(b.getAttribute('data-val'));
            });
          }

          const inpRam = contentPane.querySelector(`#inpRamThresh_${setWinId}`);
          const ramPresets = contentPane.querySelectorAll('.btn-preset-ram');
          const saveRam = (val) => {
            const num = Math.min(100, Math.max(1, parseInt(val, 10) || 90));
            inpRam.value = num;
            localStorage.setItem('shellman_alert_ram_threshold', String(num));
            ramPresets.forEach(b => {
              const active = b.getAttribute('data-val') === String(num);
              b.style.borderColor = active ? '#38bdf8' : '';
              b.style.color = active ? 'var(--c-teal)' : '';
            });
            if (window.showToast) window.showToast(`RAM alert threshold set to ${num}%`, 'info');
          };
          if (inpRam) {
            inpRam.onchange = (e) => saveRam(e.target.value);
            ramPresets.forEach(b => {
              b.onclick = () => saveRam(b.getAttribute('data-val'));
            });
          }

          const inpDur = contentPane.querySelector(`#inpDuration_${setWinId}`);
          const durPresets = contentPane.querySelectorAll('.btn-preset-dur');
          const saveDur = (val) => {
            const num = Math.min(60, Math.max(1, parseInt(val, 10) || 5));
            inpDur.value = num;
            localStorage.setItem('shellman_alert_duration_mins', String(num));
            durPresets.forEach(b => {
              const active = b.getAttribute('data-val') === String(num);
              b.style.borderColor = active ? '#38bdf8' : '';
              b.style.color = active ? 'var(--c-teal)' : '';
            });
            if (window.showToast) window.showToast(`Sustained alert duration set to ${num} minutes`, 'info');
          };
          if (inpDur) {
            inpDur.onchange = (e) => saveDur(e.target.value);
            durPresets.forEach(b => {
              b.onclick = () => saveDur(b.getAttribute('data-val'));
            });
          }

          const reqBtn = contentPane.querySelector(`#btnRequestPerm_${setWinId}`);
          if (reqBtn && hasNotif) {
            reqBtn.onclick = async () => {
              await Notification.requestPermission();
              renderAlertsTab();
            };
          }

          const testBtn = contentPane.querySelector(`#btnTestAlert_${setWinId}`);
          if (testBtn) {
            testBtn.onclick = () => {
              const cVal = inpCpu ? inpCpu.value : '90';
              const rVal = inpRam ? inpRam.value : '90';
              if (window.ServerHealthAlerts) {
                window.ServerHealthAlerts.triggerAlert('Test Server Alert', `Host "production-server" CPU utilization sustained at ${cVal}% and RAM at ${rVal}%.`, 'danger');
              } else if (window.showToast) {
                window.showToast(`Test Health Alert: Host "production-server" CPU sustained at ${cVal}%`, 'danger');
              }
            };
          }
        };

        // Render Backup & Export Tab
        const renderBackupTab = () => {
          contentPane.innerHTML = `
            <div>
              <h3 class="settings-section-title">Configuration Backup & Migration</h3>
              <p class="settings-section-desc">Export or import custom automation actions, server nodes, and visual UI preferences in a unified JSON document.</p>

              <!-- Export Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.25rem;">Export ShellMan Archive</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem; line-height:1.4;">
                  Packages all registered server hosts, custom action scripts, and desktop appearance preferences into a portable JSON document.<br>
                  <span style="color:var(--c-warn); font-weight:600;">Security Notice:</span> Master passwords and SSH private keys are sanitized from the export. You can safely transfer this file across machines.
                </p>
                <div>
                  <button class="btn btn-primary btn-sm" id="btnExportConfig_${setWinId}" style="display:inline-flex; align-items:center; gap:0.4rem;">
                    <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                    Export Settings Archive (.json)
                  </button>
                </div>
              </div>

              <!-- Import Card -->
              <div class="settings-card">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.25rem;">Import Configuration Archive</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:1rem; line-height:1.4;">
                  Restore server nodes, custom actions, and desktop preferences from a previously exported <code style="color:var(--sm-accent);">shellman_backup_*.json</code> file. Existing nodes and actions will be merged seamlessly.
                </p>

                <div style="display:flex; flex-direction:column; gap:0.75rem; max-width:440px;">
                  <div>
                    <input type="file" id="inpImportConfig_${setWinId}" accept=".json,application/json" class="form-control" style="font-size:0.8rem; padding:0.4rem;">
                  </div>

                  <div id="importStatusBox_${setWinId}" style="display:none; padding:0.45rem 0.75rem; border-radius:4px; font-size:0.75rem;"></div>

                  <div>
                    <button class="btn btn-secondary btn-sm" id="btnImportConfig_${setWinId}" style="display:inline-flex; align-items:center; gap:0.4rem;">
                      <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                      Import and Restore Settings
                    </button>
                  </div>
                </div>
              </div>
            </div>
          `;

          // Export handler
          const expBtn = contentPane.querySelector(`#btnExportConfig_${setWinId}`);
          if (expBtn) {
            expBtn.onclick = async () => {
              expBtn.disabled = true;
              expBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Exporting...`;
              try {
                const prefs = {
                  shellman_theme: localStorage.getItem('shellman_theme') || 'dark',
                  shellman_wallpaper: localStorage.getItem('shellman_wallpaper') || '',
                  shellman_wall_dark: localStorage.getItem('shellman_wall_dark') || '',
                  shellman_wall_light: localStorage.getItem('shellman_wall_light') || '',
                  shellman_wall_presets: localStorage.getItem('shellman_wall_presets') || '',
                  shellman_font_size: localStorage.getItem('shellman_font_size') || '16',
                  shellman_font_family: localStorage.getItem('shellman_font_family') || '',
                  shellman_look: localStorage.getItem('shellman_look') || '',
                  shellman_toast_alerts: localStorage.getItem('shellman_toast_alerts') || 'true',
                  shellman_push_alerts: localStorage.getItem('shellman_push_alerts') || 'true',
                  shellman_ip_revealed: localStorage.getItem('shellman_ip_revealed') || 'false'
                };
                const resp = await fetch('/api/settings/export', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ preferences: prefs })
                });
                const res = await resp.json();
                if (res.success && res.data) {
                  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = res.filename || 'shellman_backup.json';
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                  if (window.showToast) window.showToast('Configuration archive exported successfully!', 'success');
                } else {
                  DesktopModal.alert({ title: 'Export Failed', message: res.error || 'Failed to export configuration archive.', type: 'danger' });
                }
              } catch (e) {
                DesktopModal.alert({ title: 'Export Error', message: String(e), type: 'danger' });
              } finally {
                expBtn.disabled = false;
                expBtn.innerHTML = `
                  <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                  Export Settings Archive (.json)
                `;
              }
            };
          }

          // Import handler
          const impBtn = contentPane.querySelector(`#btnImportConfig_${setWinId}`);
          const fileInp = contentPane.querySelector(`#inpImportConfig_${setWinId}`);
          const statusBox = contentPane.querySelector(`#importStatusBox_${setWinId}`);

          if (impBtn && fileInp) {
            impBtn.onclick = async () => {
              const file = fileInp.files && fileInp.files[0];
              if (!file) {
                statusBox.style.display = 'block';
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = 'Please choose a .json backup file first.';
                return;
              }

              impBtn.disabled = true;
              impBtn.innerHTML = `<span class="spinner-border spinner-border-sm" style="width:12px;height:12px;"></span> Restoring...`;
              statusBox.style.display = 'none';

              try {
                const text = await file.text();
                const jsonPayload = JSON.parse(text);

                const resp = await fetch('/api/settings/import', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(jsonPayload)
                });
                const res = await resp.json();
                if (res.success) {
                  statusBox.style.display = 'block';
                  statusBox.style.background = 'rgba(16,185,129,0.12)';
                  statusBox.style.color = 'var(--c-ok)';
                  statusBox.textContent = '✓ ' + (res.message || 'Configuration restored successfully!');

                  // Restore UI preferences
                  if (res.preferences && typeof res.preferences === 'object') {
                    for (const [k, v] of Object.entries(res.preferences)) {
                      if (v !== undefined && v !== null) {
                        localStorage.setItem(k, v);
                      }
                    }
                    if (window.ShellmanLook) window.ShellmanLook.reload();
                    if (window.ShellmanWallpaper) window.ShellmanWallpaper.apply();
                  }

                  if (window.showToast) window.showToast('Settings restored successfully!', 'success');
                  loadServers();
                } else {
                  statusBox.style.display = 'block';
                  statusBox.style.background = 'rgba(239,68,68,0.12)';
                  statusBox.style.color = 'var(--c-bad)';
                  statusBox.textContent = res.error || 'Failed to restore configuration.';
                }
              } catch (e) {
                statusBox.style.display = 'block';
                statusBox.style.background = 'rgba(239,68,68,0.12)';
                statusBox.style.color = 'var(--c-bad)';
                statusBox.textContent = 'Invalid file or parsing error: ' + e;
              } finally {
                impBtn.disabled = false;
                impBtn.innerHTML = `
                  <svg style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                  Import and Restore Settings
                `;
              }
            };
          }
        };

        // Render About Tab
        const renderAboutTab = () => {
          contentPane.innerHTML = `
            <div>
              <div class="settings-card" style="text-align:center; padding:2.5rem 1.5rem; margin-bottom:1.25rem;">
                <div style="width:72px; height:72px; margin:0 auto 1rem; filter: drop-shadow(0 10px 24px color-mix(in srgb, var(--sm-accent) 45%, transparent));">
                  <img src="/static/images/logo.png" alt="ShellMan Logo" style="width:100%; height:100%; object-fit:contain;">
                </div>
                <h2 style="font-size:1.4rem; font-weight:800; color:var(--text-primary); margin-bottom:0.25rem; letter-spacing:0.04em;">SHELLMAN OS</h2>
                <div style="font-size:0.75rem; font-family:var(--font-mono); color:var(--sm-accent); margin-bottom:0.75rem;">Version 1.0.0 Production Release</div>
                <p style="font-size:0.8rem; color:var(--text-secondary); max-width:480px; margin:0 auto; line-height:1.5;">
                  Modern, agentless, high-performance Linux remote infrastructure desktop environment.
                </p>
              </div>

              <div class="settings-card">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.75rem;">Architecture Specs</div>
                <div style="display:flex; flex-direction:column; gap:0.5rem; font-size:0.78rem;">
                  <div style="display:flex; justify-content:space-between; padding-bottom:0.35rem; border-bottom:1px solid rgba(var(--wash),0.06);">
                    <span style="color:var(--text-muted);">Managed VPS Overhead</span>
                    <span style="font-weight:600; color:var(--c-ok2);">0 MB Permanent RAM (Agentless)</span>
                  </div>
                  <div style="display:flex; justify-content:space-between; padding-bottom:0.35rem; border-bottom:1px solid rgba(var(--wash),0.06);">
                    <span style="color:var(--text-muted);">Terminal Emulation</span>
                    <span style="font-family:var(--font-mono); color:var(--text-secondary);">xterm.js + WebSocket PTY</span>
                  </div>
                  <div style="display:flex; justify-content:space-between; padding-bottom:0.35rem; border-bottom:1px solid rgba(var(--wash),0.06);">
                    <span style="color:var(--text-muted);">File Transport</span>
                    <span style="font-family:var(--font-mono); color:var(--text-secondary);">SFTP over SSH-2.0</span>
                  </div>
                  <div style="display:flex; justify-content:space-between;">
                    <span style="color:var(--text-muted);">Monaco IDE</span>
                    <span style="font-family:var(--font-mono); color:var(--text-secondary);">VS Code Engine (v0.34.0)</span>
                  </div>
                </div>
              </div>
            </div>
          `;
        };

        // Render Desktop App (PWA) Tab
        const renderPwaTab = () => {
          const isStandalone = window.PwaManager ? window.PwaManager.isStandalone : false;
          contentPane.innerHTML = `
            <div>
              <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.4rem;">
                <div>
                  <h3 class="settings-section-title">Desktop Application (PWA)</h3>
                  <p class="settings-section-desc">Download and install ShellMan as a standalone desktop app with native windowing and offline shell.</p>
                </div>
                <div>
                  <span class="pwa-badge ${isStandalone ? 'online' : 'ready'}">
                    ${isStandalone ? '● STANDALONE APP' : '● READY TO INSTALL'}
                  </span>
                </div>
              </div>

              <!-- Main Install Card -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:1rem;">
                  <div style="display:flex; align-items:center; gap:1rem;">
                    <div style="width:48px; height:48px; border-radius:12px; background:linear-gradient(135deg, color-mix(in srgb, var(--sm-accent) 78%, #000), #6366f1); display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                        <polyline points="7 10 12 15 17 10"></polyline>
                        <line x1="12" y1="15" x2="12" y2="3"></line>
                      </svg>
                    </div>
                    <div>
                      <div style="font-weight:700; font-size:0.95rem; color:var(--text-primary);">ShellMan Desktop PWA</div>
                      <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                        ${isStandalone ? 'Currently running inside dedicated native application window.' : 'Install to desktop or dock for single-click launch without browser tabs.'}
                      </div>
                    </div>
                  </div>
                  <div>
                    <button class="btn btn-primary" id="pwaTabInstallBtn_${setWinId}" style="display:inline-flex; align-items:center; gap:0.5rem; font-weight:600;">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                      <span>${isStandalone ? 'Installed (Run Standalone)' : 'Install ShellMan to Desktop'}</span>
                    </button>
                  </div>
                </div>
              </div>

              <!-- PWA Benefits Grid -->
              <div class="settings-card" style="margin-bottom:1.25rem;">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.75rem;">Native Desktop Features</div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.75rem;">
                  <div class="pwa-feature-item">
                    <div class="pwa-feature-icon">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line></svg>
                    </div>
                    <div>
                      <div style="font-weight:600; color:var(--text-primary); font-size:0.8rem;">Dedicated Window</div>
                      <div style="font-size:0.72rem; color:var(--text-muted);">Runs in a clean, chromeless native window without browser address bars.</div>
                    </div>
                  </div>
                  <div class="pwa-feature-item">
                    <div class="pwa-feature-icon">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"></path></svg>
                    </div>
                    <div>
                      <div style="font-weight:600; color:var(--text-primary); font-size:0.8rem;">Instant Launch & Caching</div>
                      <div style="font-size:0.72rem; color:var(--text-muted);">Pre-cached assets and service worker boot the desktop instantaneously.</div>
                    </div>
                  </div>
                  <div class="pwa-feature-item">
                    <div class="pwa-feature-icon">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h8M6 16h12"></path></svg>
                    </div>
                    <div>
                      <div style="font-weight:600; color:var(--text-primary); font-size:0.8rem;">Global OS Shortcuts</div>
                      <div style="font-size:0.72rem; color:var(--text-muted);">Use Ctrl+K, Alt+Tab, and Ctrl+W without browser hotkey interference.</div>
                    </div>
                  </div>
                  <div class="pwa-feature-item">
                    <div class="pwa-feature-icon">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg>
                    </div>
                    <div>
                      <div style="font-weight:600; color:var(--text-primary); font-size:0.8rem;">App Launcher Shortcuts</div>
                      <div style="font-size:0.72rem; color:var(--text-muted);">Direct dock shortcuts to SSH Terminal, SFTP Files, and Code IDE.</div>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Manual Installation Guide Card -->
              <div class="settings-card">
                <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-bottom:0.35rem;">Installation Instructions by Browser</div>
                <p style="font-size:0.75rem; color:var(--text-muted); margin-bottom:0.75rem;">If the automatic install button is not supported by your browser, follow these steps:</p>
                <div style="display:flex; flex-direction:column; gap:0.5rem; font-size:0.75rem; color:var(--text-secondary);">
                  <div>&bull; <strong>Chrome / Brave / Edge:</strong> Click the install icon in the URL bar (top right) or browser Menu &rarr; "Install ShellMan...".</div>
                  <div>&bull; <strong>Safari (macOS Sonoma+):</strong> Click "File" menu &rarr; "Add to Dock...".</div>
                  <div>&bull; <strong>iPhone / iPad Safari:</strong> Tap Share button &rarr; "Add to Home Screen".</div>
                  <div>&bull; <strong>Android Chrome:</strong> Tap three dots &rarr; "Install app" or "Add to Home screen".</div>
                </div>
              </div>
            </div>
          `;

          const installBtn = contentPane.querySelector(`#pwaTabInstallBtn_${setWinId}`);
          if (installBtn) {
            installBtn.onclick = () => {
              if (window.PwaManager) {
                window.PwaManager.promptInstall();
              }
            };
          }
        };

        const renderTab = (tab) => {
          currentTab = tab;
          bodyEl.querySelectorAll('.settings-nav-item').forEach(el => {
            el.classList.toggle('active', el.dataset.tab === tab);
          });
          if (tab === 'servers') renderServersTab();
          else if (tab === 'admin') {
            Promise.resolve(renderAdminTab()).then(() => {
              if (currentTab !== 'admin') return;
              if (window.ShellmanSecurityUI) ShellmanSecurityUI.appendSessionCard(contentPane);
              if (window.ShellmanUsersUI) ShellmanUsersUI.append(contentPane);
            });
          }
          else if (tab === 'appearance') renderAppearanceTab();
          else if (tab === 'alerts') renderAlertsTab();
          else if (tab === 'backup') {
            renderBackupTab();
            if (window.ShellmanSecurityUI) ShellmanSecurityUI.appendEncryptedBackup(contentPane.firstElementChild || contentPane);
          }
          else if (tab === 'audit') {
            contentPane.innerHTML = '<div><h3 class="settings-section-title">Audit Log</h3><div id="auditMount_' + setWinId + '"></div></div>';
            if (window.ShellmanAuditUI) ShellmanAuditUI.mount(contentPane.querySelector('#auditMount_' + setWinId));
          }
          else if (tab === 'termlog') {
            contentPane.innerHTML = '<div><h3 class="settings-section-title">Terminal Recordings</h3><div id="tlMount_' + setWinId + '"></div></div>';
            if (window.ShellmanTermLogUI) ShellmanTermLogUI.mount(contentPane.querySelector('#tlMount_' + setWinId));
          }
          else if (tab === 'about') renderAboutTab();
          else if (tab === 'pwa') renderPwaTab();
        };

        // Tab click listeners
        bodyEl.querySelectorAll('.settings-nav-item').forEach(item => {
          item.onclick = () => renderTab(item.dataset.tab);
        });

        winObj._switchTab = (tab) => renderTab(tab);

        // Initial tab render
        // A read-only account only gets its own sign-in, appearance and the About page.
        if (window.DesktopConfig && ['viewer', 'member'].includes(window.DesktopConfig.userRole)) {
          const lbl = bodyEl.querySelector('.settings-nav-item[data-tab="admin"] span');
          if (lbl) lbl.textContent = 'My Account';
          ['servers', 'alerts', 'backup', 'audit', 'termlog'].forEach(t => {
            const n = bodyEl.querySelector(`.settings-nav-item[data-tab="${t}"]`);
            if (n) n.style.display = 'none';
          });
          if (['servers', 'alerts', 'backup', 'audit', 'termlog'].includes(currentTab)) currentTab = 'admin';
        }
        renderTab(currentTab);
      }
    });
};


DesktopAppsController.prototype.launchServers = function (params = {}) {
    return this.launchSettings({ tab: 'servers' });
};