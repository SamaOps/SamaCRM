// Main Application Logic for Sama CRM (Zoho Bigin Architecture)
const App = {
  users: [],
  currentUser: null,
  activeScope: 'all', // 'my' or 'all'
  pipelines: [],
  stages: [],
  deals: [],
  contacts: [],
  companies: [],
  tasks: [],
  products: [],
  currentModule: 'pipelines',
  activePipelineId: 'corporate',
  viewMode: 'board',
  filterOwner: 'all',
  filterSourceOrigin: 'all',
  filterDonationType: 'all',
  sortDealsBy: 'date_asc',
  filterOverdue: false,
  trackerFeed: null,
  isSyncingTracker: false,
  _autoPollStarted: false,
  activeRecordId: null,
  activeRecordTab: 'timeline',
  draggedDealId: null,
  pendingWonDealId: null,
  pendingLostDealId: null,

  async init() {
    // 1. Check local session storage for authenticated user
    const stored = localStorage.getItem('sama_crm_session');
    if (stored) {
      try {
        const session = JSON.parse(stored);
        if (session && session.user && session.user.id) {
          this.currentUser = session.user;
          // Members default to 'my' deals, Admins default to 'all'
          this.activeScope = (this.currentUser.role === 'Member') ? 'my' : 'all';
        }
      } catch (e) {
        localStorage.removeItem('sama_crm_session');
        this.currentUser = null;
      }
    }

    this.setupKeyboard();

    // 2. Enforce Authentication Gate
    if (this.currentUser) {
      this.showApp();
      await this.refreshData();
      this.autoSyncTrackerIfNeeded();
      if (!this._autoPollStarted) {
        this._autoPollStarted = true;
        setInterval(() => this.autoSyncTrackerIfNeeded(), 120000);
      }
    } else {
      this.showLoginGate();
    }
  },

  showLoginGate() {
    document.getElementById('auth-gate-screen')?.classList.remove('hidden');
    document.getElementById('app-container')?.classList.add('hidden');
    document.getElementById('mobile-bottom-nav')?.classList.add('hidden');
    this.initGoogleAuth();
  },

  showApp() {
    document.getElementById('auth-gate-screen')?.classList.add('hidden');
    document.getElementById('app-container')?.classList.remove('hidden');
    document.getElementById('mobile-bottom-nav')?.classList.remove('hidden');
    this.renderUser();
    this.updateScopePills();
  },

  async submitEmailLogin() {
    const input = document.getElementById('login-email-input');
    const email = input ? input.value.trim() : '';
    if (!email) {
      this.showToast('Please enter your work email', null, true);
      return;
    }
    await this.loginAs(email);
  },

  async loginAs(email) {
    const btn = document.getElementById('btn-login-submit');
    if (btn) btn.disabled = true;
    try {
      const res = await API.loginDirect(email);
      if (res && res.user) {
        this.currentUser = res.user;
        localStorage.setItem('sama_crm_session', JSON.stringify({
          user: res.user,
          token: res.token
        }));
        this.activeScope = (this.currentUser.role === 'Member') ? 'my' : 'all';
        this.showApp();
        await this.refreshData();
        this.showToast(`Signed in as ${res.user.name}`);
      }
    } catch (e) {
      console.error('Direct login error:', e);
      this.showToast(`User not found: Please enter an authorized work email or use Google Sign-In`, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  logout() {
    localStorage.removeItem('sama_crm_session');
    this.currentUser = null;
    this.activeScope = 'all';
    this.toggleUserMenu(false);
    this.showLoginGate();
    this.showToast('You have been logged out.');
  },

  async refreshData() {
    if (!this.currentUser) return;
    try {
      const [users, pipelinesData, deals, allDeals, contacts, companies, tasks, products] = await Promise.all([
        API.getUsers(),
        API.getPipelines(),
        API.getDeals(this.activePipelineId, this.filterOwner),
        API.getDeals('master', 'all'),
        API.getContacts(),
        API.getCompanies(),
        API.getTasks(),
        API.getProducts().catch(() => [])
      ]);

      this.users = users;
      this.pipelines = pipelinesData.pipelines;
      this.stages = pipelinesData.all_stages;
      this.deals = deals;
      this.allDeals = allDeals;
      this.contacts = contacts;
      this.companies = companies;
      this.tasks = tasks;
      this.products = products || [];

      this.renderUser();
      this.renderNotifications();
      this.renderBoard();
      this.renderHome();
      this.renderContacts();
      this.renderCompanies();
      this.renderProducts();
      this.renderActivities();
      this.renderReports();
      this.loadTrackerFeedBadge();
    } catch (e) {
      console.error('Failed to load CRM data from backend:', e);
      this.showToast('Could not connect to backend server. Make sure run.py is active.', null, true);
    }
  },

  async initGoogleAuth() {
    const fallbackBtn = document.getElementById('google-fallback-btn');
    const btnContainer = document.getElementById('google-btn-container');

    try {
      const cfg = await API.getAuthConfig();
      if (cfg && cfg.client_id && window.google && window.google.accounts) {
        google.accounts.id.initialize({
          client_id: cfg.client_id,
          callback: (res) => this.handleGoogleCredentialResponse(res)
        });
        if (btnContainer) {
          btnContainer.innerHTML = '';
          btnContainer.classList.remove('hidden');
          btnContainer.classList.add('flex');
          const cardWidth = btnContainer.parentElement?.clientWidth || 320;
          google.accounts.id.renderButton(btnContainer, {
            theme: 'outline',
            size: 'large',
            width: cardWidth,
            text: 'continue_with',
            shape: 'rectangular',
            logo_alignment: 'left'
          });
          fallbackBtn?.classList.add('hidden');
          return;
        }
      }
    } catch (e) {
      console.warn('Google Auth init check:', e);
    }

    // Fallback: Clean full-width centered button
    if (btnContainer) {
      btnContainer.classList.add('hidden');
      btnContainer.classList.remove('flex');
    }
    if (fallbackBtn) {
      fallbackBtn.classList.remove('hidden');
    }
  },

  async handleGoogleCredentialResponse(response) {
    if (!response || !response.credential) return;
    try {
      const res = await API.loginGoogle(response.credential);
      if (res && res.user) {
        this.currentUser = res.user;
        localStorage.setItem('sama_crm_session', JSON.stringify({
          user: res.user,
          token: res.token
        }));
        this.activeScope = (this.currentUser.role === 'Member') ? 'my' : 'all';
        this.showApp();
        await this.refreshData();
        this.showToast(`Logged in via Google as ${res.user.name} (${res.user.role})`);
      }
    } catch (e) {
      console.error('Google login error:', e);
      this.showToast(`Google login failed: ${e.message}`, null, true);
    }
  },

  triggerGoogleLogin() {
    if (window.google && window.google.accounts) {
      google.accounts.id.prompt();
    } else {
      this.showToast('Google Sign-In is initializing. Please try again in a moment.', null, true);
    }
  },

  navigate(module) {
    this.currentModule = module;
    const breadcrumb = document.getElementById('module-breadcrumb');
    if (breadcrumb) {
      const labels = {
        home: 'Home Dashboard',
        pipelines: 'Pipelines',
        contacts: 'Contacts',
        companies: 'Partner Organizations',
        products: 'Programs & Offerings',
        activities: 'Activities',
        reports: 'Reports'
      };
      breadcrumb.textContent = labels[module] || module;
    }

    document.querySelectorAll('.module-view').forEach(el => el.classList.add('hidden'));
    const target = document.getElementById('view-' + module);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-btn').forEach(btn => {
      if (btn.dataset.module === module) {
        btn.className = 'nav-btn w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-semibold bg-[#ecfdf5] text-[#047857] transition shadow-xs';
      } else {
        btn.className = 'nav-btn w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition';
      }
    });

    if (module === 'home') this.renderHome();
    if (module === 'pipelines') this.renderBoard();
    if (module === 'contacts') this.renderContacts();
    if (module === 'companies') this.renderCompanies();
    if (module === 'products') this.renderProducts();
    if (module === 'activities') this.renderActivities();
    if (module === 'reports') this.renderReports();
  },

  getUser(id) {
    return this.users.find(u => u.id === id) || { name: 'Sama Rep', avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces' };
  },
  getCompany(id) {
    return this.companies.find(c => c.id === id) || { name: 'Direct Lead', website: '' };
  },
  getContact(id) {
    return this.contacts.find(c => c.id === id) || { first_name: 'Lead', last_name: '', email: '', phone: '' };
  },
  getStage(id) {
    return this.stages.find(s => s.id === id) || { name: 'Stage', color: '#94a3b8', probability: 0, stage_type: 'open' };
  },

  getInitials(name) {
    if (!name) return 'U';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name[0].toUpperCase();
  },

  getOwnerAvatarHtml(owner, sizeClass = 'w-6 h-6 text-[10px]') {
    const name = (owner && owner.name) ? owner.name : 'Sama';
    const letter = this.getInitials(name);
    const palettes = [
      'bg-teal-600 text-white',
      'bg-indigo-600 text-white',
      'bg-blue-600 text-white',
      'bg-emerald-600 text-white',
      'bg-purple-600 text-white',
      'bg-amber-600 text-white',
      'bg-rose-600 text-white',
      'bg-cyan-700 text-white',
    ];
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = (hash * 31 + name.charCodeAt(i)) % palettes.length;
    }
    const colorCls = palettes[Math.abs(hash) % palettes.length];
    return `<span title="Owner: ${name}" class="${sizeClass} rounded-full ${colorCls} font-bold inline-flex items-center justify-center shrink-0 shadow-2xs ring-2 ring-white select-none">${letter}</span>`;
  },

  getContactInitials(c) {
    if (!c) return '??';
    const first = (c.first_name || '').trim();
    const last = (c.last_name || '').trim();
    if (first && last) return (first[0] + last[0]).toUpperCase();
    if (first.length >= 2) return first.slice(0, 2).toUpperCase();
    if (first.length === 1) return first.toUpperCase();
    if (last.length >= 2) return last.slice(0, 2).toUpperCase();
    if (last.length === 1) return last.toUpperCase();
    return '??';
  },

  formatContactName(c) {
    if (!c) return 'Lead';
    const first = (c.first_name || '').trim();
    const last = (c.last_name || '').trim();
    if (first && last) return `${first} ${last}`;
    return first || last || 'Lead';
  },

  renderUser() {
    if (!this.currentUser) return;
    const isMember = this.currentUser.role === 'Member';
    const initials = this.getInitials(this.currentUser.name);

    // Topbar User Avatar & Name
    const topAvatar = document.getElementById('current-user-avatar');
    if (topAvatar) {
      topAvatar.src = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="50" fill="%23${isMember ? '7e22ce' : '0f766e'}"/><text x="50" y="58" font-family="system-ui, sans-serif" font-size="38" font-weight="bold" fill="white" text-anchor="middle" dominant-baseline="middle">${initials}</text></svg>`;
    }
    const topName = document.getElementById('current-user-name');
    if (topName) topName.textContent = this.currentUser.name;

    // Dropdown User Header
    const menuAvatar = document.getElementById('menu-avatar-container');
    if (menuAvatar) {
      menuAvatar.textContent = initials;
      menuAvatar.className = `w-9 h-9 rounded-full ${isMember ? 'bg-purple-700' : 'bg-teal-700'} text-white font-bold flex items-center justify-center text-xs shrink-0 shadow-xs`;
    }
    const fullNameEl = document.getElementById('current-user-fullname');
    if (fullNameEl) fullNameEl.textContent = this.currentUser.name;
    const emailEl = document.getElementById('current-user-email');
    if (emailEl) emailEl.textContent = this.currentUser.email;

    const roleBadge = document.getElementById('current-user-role-badge');
    if (roleBadge) {
      if (isMember) {
        roleBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200/70';
        roleBadge.textContent = 'Member';
      } else {
        roleBadge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-teal-700 border border-teal-200/70';
        roleBadge.textContent = 'Admin';
      }
    }

    // Owner filter dropdown in Pipeline header (updated dynamically with counts)
    this.updateDynamicFilterOptions();
  },

  updateDynamicFilterOptions() {
    if (!this.currentUser) return;
    const isMember = this.currentUser.role === 'Member';
    const pool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const pipePool = (this.activePipelineId === 'master')
      ? pool
      : pool.filter(d => d.pipeline_id === this.activePipelineId);
    let scopePool = (this.activeScope === 'my' || isMember)
      ? pipePool.filter(d => d.owner_id === this.currentUser.id)
      : pipePool;

    // 1. Dynamic Owners with live counts (hidden for Member since they only see their own workspace)
    const scopeBox = document.getElementById('scope-toggle-container');
    const memberPill = document.getElementById('member-workspace-pill');
    const ownerSelect = document.getElementById('filter-owner');
    const contactsOwnerSelect = document.getElementById('contacts-owner-filter');

    if (isMember) {
      this.activeScope = 'my';
      this.filterOwner = this.currentUser.id;
      if (scopeBox) scopeBox.classList.add('hidden');
      if (memberPill) {
        memberPill.classList.remove('hidden');
        memberPill.classList.add('inline-flex');
      }
      if (ownerSelect) ownerSelect.classList.add('hidden');
      if (contactsOwnerSelect) contactsOwnerSelect.classList.add('hidden');
    } else {
      if (scopeBox) scopeBox.classList.remove('hidden');
      if (memberPill) {
        memberPill.classList.add('hidden');
        memberPill.classList.remove('inline-flex');
      }
      if (ownerSelect) {
        ownerSelect.classList.remove('hidden');
        const prev = this.filterOwner || 'all';
        const ownerCounts = {};
        pipePool.forEach(d => {
          if (d.owner_id) ownerCounts[d.owner_id] = (ownerCounts[d.owner_id] || 0) + 1;
        });
        ownerSelect.innerHTML = `<option value="all">All Owners (${pipePool.length})</option>` +
          this.users.map(u => `<option value="${u.id}">${u.name} (${ownerCounts[u.id] || 0})</option>`).join('');
        if ([...ownerSelect.options].some(o => o.value === prev)) {
          ownerSelect.value = prev;
        }
      }
      if (this.filterOwner && this.filterOwner !== 'all') {
        scopePool = scopePool.filter(d => d.owner_id === this.filterOwner);
      }
      if (contactsOwnerSelect) {
        contactsOwnerSelect.classList.remove('hidden');
        const prevCtOwner = contactsOwnerSelect.value || 'all';
        const ctCounts = {};
        (this.contacts || []).forEach(c => {
          if (c.owner_id) ctCounts[c.owner_id] = (ctCounts[c.owner_id] || 0) + 1;
        });
        contactsOwnerSelect.innerHTML = `<option value="all">All Owners (${(this.contacts || []).length})</option>` +
          this.users.map(u => `<option value="${u.id}">${u.name} (${ctCounts[u.id] || 0})</option>`).join('');
        if ([...contactsOwnerSelect.options].some(o => o.value === prevCtOwner)) {
          contactsOwnerSelect.value = prevCtOwner;
        }
      }
    }

    // 2. Dynamic Source Origin with live counts
    const originSelect = document.getElementById('filter-source-origin');
    if (originSelect) {
      const prev = this.filterSourceOrigin || 'all';
      const trackerCnt = scopePool.filter(d => this.isFromTracker(d.source)).length;
      const manualCnt = scopePool.length - trackerCnt;
      originSelect.innerHTML = `
        <option value="all">All Sources (${scopePool.length})</option>
        <option value="tracker">SamaTracker (${trackerCnt})</option>
        <option value="manual">Manual (${manualCnt})</option>
      `;
      originSelect.value = prev;
    }

    // 3. Dynamic Contribution Types with live counts
    const dtSelect = document.getElementById('filter-donation-type');
    if (dtSelect) {
      const prev = this.filterDonationType || 'all';
      const dtCounts = {};
      scopePool.forEach(d => {
        const dt = d.donation_type || 'CSR Funds';
        dtCounts[dt] = (dtCounts[dt] || 0) + 1;
      });
      const canonical = [
        { val: 'CSR Funds', label: 'CSR Funds' },
        { val: 'Laptops & Hardware Devices', label: 'Laptops' },
        { val: 'Both (CSR Funds + Laptops)', label: 'Funds + Tech' },
        { val: 'Employee Volunteering / Mentorship', label: 'Volunteering' },
        { val: 'Pro Bono / In-Kind Support', label: 'In-Kind' }
      ];
      dtSelect.innerHTML = `<option value="all">All Types (${scopePool.length})</option>` +
        canonical.map(c => `<option value="${c.val}">${c.label} (${dtCounts[c.val] || 0})</option>`).join('');
      if ([...dtSelect.options].some(o => o.value === prev)) {
        dtSelect.value = prev;
      }
    }

    // 4. Reset button visibility
    const resetBtn = document.getElementById('btn-reset-filters');
    if (resetBtn) {
      const hasActive = (this.filterOwner !== 'all') || (this.filterSourceOrigin !== 'all') || (this.filterDonationType !== 'all') || this.filterOverdue;
      resetBtn.classList.toggle('hidden', !hasActive);
    }
  },

  async resetPipelineFilters() {
    this.filterOwner = 'all';
    this.filterSourceOrigin = 'all';
    this.filterDonationType = 'all';
    this.filterOverdue = false;
    this.sortDealsBy = 'date_asc';

    const ownerSel = document.getElementById('filter-owner');
    const orgSel = document.getElementById('filter-source-origin');
    const dtSel = document.getElementById('filter-donation-type');
    const sortSel = document.getElementById('sort-deals');
    if (ownerSel) ownerSel.value = 'all';
    if (orgSel) orgSel.value = 'all';
    if (dtSel) dtSel.value = 'all';
    if (sortSel) sortSel.value = 'date_asc';

    const btn = document.getElementById('filter-overdue-btn');
    const dot = document.getElementById('overdue-dot');
    if (btn) btn.className = 'h-8 px-2.5 rounded-lg text-xs font-medium border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition';
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-slate-300';

    this.deals = await API.getDeals(this.activePipelineId, 'all');
    this.renderBoard();
  },

  toggleUserMenu(force) {
    const m = document.getElementById('user-menu');
    if (force !== undefined) m?.classList.toggle('hidden', !force);
    else m?.classList.toggle('hidden');
  },
  toggleNotifications(force) {
    const m = document.getElementById('notifications-menu');
    if (force !== undefined) m?.classList.toggle('hidden', !force);
    else m?.classList.toggle('hidden');
  },
  toggleQuickCreate(force) {
    const m = document.getElementById('quick-create-menu');
    if (force !== undefined) m?.classList.toggle('hidden', !force);
    else m?.classList.toggle('hidden');
  },

  renderNotifications() {
    const today = new Date().toISOString().slice(0, 10);
    const overdue = this.tasks.filter(t => t.due_at < today && t.status !== 'Completed');
    const badge = document.getElementById('notif-badge');
    if (badge) badge.classList.toggle('hidden', overdue.length === 0);

    const list = document.getElementById('notifications-list');
    if (!list) return;

    if (overdue.length === 0) {
      list.innerHTML = `<div class="py-4 text-center text-slate-400">All tasks up to date!</div>`;
      return;
    }
    list.innerHTML = overdue.map(t => `
      <div class="p-2 bg-red-50 border border-red-200 rounded-lg text-slate-700">
        <div class="flex items-center justify-between text-[10px] font-bold text-red-700">
          <span>Overdue Follow-up</span>
          <span>${t.due_at}</span>
        </div>
        <div class="font-semibold text-xs mt-0.5">${t.subject}</div>
        <div class="mt-1 flex items-center justify-between text-[10px]">
          <span class="text-slate-400">Owner: ${this.getUser(t.owner_id).name}</span>
          <button onclick="App.toggleTask('${t.id}')" class="text-teal-700 font-bold hover:underline">Mark Done</button>
        </div>
      </div>
    `).join('');
  },

  async toggleTask(taskId) {
    try {
      await API.toggleTask(taskId);
      await this.refreshData();
      this.showToast('Task updated!');
    } catch (e) {
      this.showToast(`Error: ${e.message}`, null, true);
    }
  },

  // Pipeline Board
  async setPipeline(pipelineId) {
    this.activePipelineId = pipelineId;
    ['corporate', 'ngo', 'grants', 'master'].forEach(p => {
      const el = document.getElementById(`pipe-pill-${p}`);
      const countEl = document.getElementById(`pipe-count-${p}`);
      if (!el) return;
      if (p === pipelineId) {
        let colorClass = 'text-blue-700 font-bold';
        let badgeClass = 'bg-blue-100 text-blue-800';
        if (p === 'ngo') {
          colorClass = 'text-emerald-700 font-bold';
          badgeClass = 'bg-emerald-100 text-emerald-800';
        }
        if (p === 'grants') {
          colorClass = 'text-purple-700 font-bold';
          badgeClass = 'bg-purple-100 text-purple-800';
        }
        if (p === 'master') {
          colorClass = 'text-teal-800 font-bold';
          badgeClass = 'bg-teal-100 text-teal-800';
        }
        el.className = `pipe-pill h-7 px-2.5 rounded-lg text-xs bg-white shadow-xs ${colorClass} transition flex items-center space-x-1.5 whitespace-nowrap`;
        if (countEl) countEl.className = `ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold ${badgeClass}`;
      } else {
        el.className = 'pipe-pill h-7 px-2.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 transition flex items-center space-x-1.5 whitespace-nowrap';
        if (countEl) countEl.className = 'ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700';
      }
    });

    this.deals = await API.getDeals(pipelineId, this.filterOwner);
    this.renderBoard();
  },

  updatePipelineCounts() {
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const pool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const scoped = (this.activeScope === 'my' || isMember)
      ? pool.filter(d => d.owner_id === this.currentUser.id)
      : pool;

    const cCorp = scoped.filter(d => d.pipeline_id === 'corporate').length;
    const cNgo = scoped.filter(d => d.pipeline_id === 'ngo').length;
    const cGrants = scoped.filter(d => d.pipeline_id === 'grants').length;
    const cMaster = scoped.length;

    const elCorp = document.getElementById('pipe-count-corporate');
    const elNgo = document.getElementById('pipe-count-ngo');
    const elGrants = document.getElementById('pipe-count-grants');
    const elMaster = document.getElementById('pipe-count-master');

    if (elCorp) elCorp.textContent = cCorp;
    if (elNgo) elNgo.textContent = cNgo;
    if (elGrants) elGrants.textContent = cGrants;
    if (elMaster) elMaster.textContent = cMaster;
  },

  setViewMode(mode) {
    this.viewMode = mode;
    document.getElementById('board-container')?.classList.toggle('hidden', mode !== 'board');
    document.getElementById('list-container')?.classList.toggle('hidden', mode !== 'list');
    const bBtn = document.getElementById('view-mode-board');
    const lBtn = document.getElementById('view-mode-list');
    if (bBtn) {
      bBtn.className = mode === 'board' 
        ? 'h-7 px-2.5 rounded-md text-xs font-bold whitespace-nowrap bg-white shadow-xs text-teal-700 transition' 
        : 'h-7 px-2.5 rounded-md text-xs font-medium whitespace-nowrap text-slate-500 hover:text-slate-700 transition';
    }
    if (lBtn) {
      lBtn.className = mode === 'list' 
        ? 'h-7 px-2.5 rounded-md text-xs font-bold whitespace-nowrap bg-white shadow-xs text-teal-700 transition' 
        : 'h-7 px-2.5 rounded-md text-xs font-medium whitespace-nowrap text-slate-500 hover:text-slate-700 transition';
    }
    this.renderBoard();
  },

  async filterDeals() {
    this.filterOwner = document.getElementById('filter-owner')?.value || 'all';
    this.filterSourceOrigin = document.getElementById('filter-source-origin')?.value || 'all';
    this.filterDonationType = document.getElementById('filter-donation-type')?.value || 'all';
    this.sortDealsBy = document.getElementById('sort-deals')?.value || this.sortDealsBy || 'date_asc';
    this.deals = await API.getDeals(this.activePipelineId, this.filterOwner);
    this.renderBoard();
  },

  isFromTracker(sourceStr) {
    return (sourceStr || '').toLowerCase().includes('samatracker');
  },

  getSourceBadgeHtml(sourceStr) {
    if (this.isFromTracker(sourceStr)) {
      return `<span class="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 whitespace-nowrap" title="${sourceStr}"><span class="w-1.5 h-1.5 rounded-full bg-teal-600"></span>SamaTracker</span>`;
    }
    return `<span class="text-[9px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200/70 whitespace-nowrap">Manual CRM</span>`;
  },

  toggleListSort(col) {
    this.sortDealsBy = col;
    const sel = document.getElementById('sort-deals');
    if (sel) sel.value = col;
    this.renderBoard();
  },

  toggleOverdueFilter() {
    this.filterOverdue = !this.filterOverdue;
    const btn = document.getElementById('filter-overdue-btn');
    const dot = document.getElementById('overdue-dot');
    if (this.filterOverdue) {
      btn.className = 'h-8 px-2.5 rounded-lg text-xs font-semibold border border-red-300 bg-red-50 text-red-700 flex items-center space-x-1.5 whitespace-nowrap transition';
      dot.className = 'w-2 h-2 rounded-full bg-red-500';
    } else {
      btn.className = 'h-8 px-2.5 rounded-lg text-xs font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center space-x-1.5 whitespace-nowrap transition';
      dot.className = 'w-2 h-2 rounded-full bg-slate-300';
    }
    this.renderBoard();
  },

  // Scoping: My Initiatives vs All Team (Role-Enforced)
  setScopeFilter(scope) {
    if (this.currentUser && this.currentUser.role === 'Member') {
      scope = 'my';
    }
    this.activeScope = scope;
    this.updateScopePills();
    this.renderUser();
    this.renderBoard();
    this.renderHome();
    this.renderContacts();
    this.renderCompanies();
    this.renderActivities();
    this.renderReports();
    const label = scope === 'my' ? 'My Workspace (Personal View)' : 'All Team Data';
    this.showToast(`Viewing: ${label}`);
  },

  updateScopePills() {
    const myBtn = document.getElementById('scope-pill-my');
    const allBtn = document.getElementById('scope-pill-all');
    if (this.activeScope === 'my') {
      if (myBtn) myBtn.className = 'h-7 px-3 rounded-md text-xs font-bold whitespace-nowrap bg-white shadow-xs text-teal-800 transition';
      if (allBtn) allBtn.className = 'h-7 px-3 rounded-md text-xs font-medium whitespace-nowrap text-slate-600 hover:text-slate-800 transition';
    } else {
      if (myBtn) myBtn.className = 'h-7 px-3 rounded-md text-xs font-medium whitespace-nowrap text-slate-600 hover:text-slate-800 transition';
      if (allBtn) allBtn.className = 'h-7 px-3 rounded-md text-xs font-bold whitespace-nowrap bg-white shadow-xs text-teal-800 transition';
    }
  },

  getDonationBadgeHtml(donationType) {
    const dt = donationType || 'CSR Funds';
    if (dt.includes('Laptop') || dt.includes('Hardware')) {
      return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 whitespace-nowrap">Laptops</span>`;
    } else if (dt.includes('Both')) {
      return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 whitespace-nowrap">Funds + Tech</span>`;
    } else if (dt.includes('Volunteering')) {
      return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 whitespace-nowrap">Volunteering</span>`;
    } else if (dt.includes('In-Kind')) {
      return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">In-Kind</span>`;
    }
    return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">CSR Funds</span>`;
  },

  getFilteredDeals() {
    const today = new Date().toISOString().slice(0, 10);
    const filtered = this.deals.filter(d => {
      if (this.filterOverdue && d.closing_date >= today) return false;
      if (this.activeScope === 'my' && this.currentUser && d.owner_id !== this.currentUser.id) return false;
      if (this.filterSourceOrigin === 'tracker' && !this.isFromTracker(d.source)) return false;
      if (this.filterSourceOrigin === 'manual' && this.isFromTracker(d.source)) return false;
      if (this.filterDonationType && this.filterDonationType !== 'all') {
        const dt = d.donation_type || 'CSR Funds';
        if (dt !== this.filterDonationType) return false;
      }
      return true;
    });

    const sortKey = this.sortDealsBy || 'date_asc';
    return filtered.slice().sort((a, b) => {
      if (sortKey === 'donation_type') {
        const dtA = (a.donation_type || 'CSR Funds').toLowerCase();
        const dtB = (b.donation_type || 'CSR Funds').toLowerCase();
        return dtA.localeCompare(dtB) || (a.title || '').localeCompare(b.title || '');
      }
      if (sortKey === 'company_asc') {
        const cA = (this.getCompany(a.company_id).name || '').toLowerCase();
        const cB = (this.getCompany(b.company_id).name || '').toLowerCase();
        return cA.localeCompare(cB);
      }
      if (sortKey === 'stage_order') {
        const sA = this.getStage(a.stage_id).stage_order || 0;
        const sB = this.getStage(b.stage_id).stage_order || 0;
        return sA - sB;
      }
      return (a.closing_date || '').localeCompare(b.closing_date || '');
    });
  },

  renderBoard() {
    this.updatePipelineCounts();
    this.updateDynamicFilterOptions();
    const filtered = this.getFilteredDeals();
    const countEl = document.getElementById('pipeline-deals-count');
    if (countEl) countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'Initiative' : 'Initiatives'}`;
    
    let pipelineName = 'Corporate Outreach';
    if (this.activePipelineId === 'ngo') pipelineName = 'NGO Implementation Partners';
    else if (this.activePipelineId === 'grants') pipelineName = 'Grants / Fellowship Tracker';
    else if (this.activePipelineId === 'master') pipelineName = 'Master View (All Pipelines)';

    const sumEl = document.getElementById('pipeline-deals-sum');
    if (sumEl) sumEl.textContent = pipelineName;
    document.getElementById('badge-deals').textContent = this.deals.length;

    let stages = [];
    const isMaster = this.activePipelineId === 'master';
    const isMember = this.currentUser && this.currentUser.role === 'Member';

    if (isMaster) {
      stages = [
        { id: 'master_1', name: '1. Identified / Prospect', color: '#64748b', stage_type: 'open', match_orders: [1] },
        { id: 'master_2', name: '2. Initial Outreach / Pitch', color: '#0ea5e9', stage_type: 'open', match_orders: [2] },
        { id: 'master_3', name: '3. Alignment & Synergy Calls', color: '#8b5cf6', stage_type: 'open', match_orders: [3] },
        { id: 'master_4', name: '4. Proposal / MoU / Due Diligence', color: '#f59e0b', stage_type: 'open', match_orders: [4] },
        { id: 'master_5', name: '5. First Donation / Onboarded', color: '#10b981', stage_type: 'won', match_orders: [5] },
        { id: 'master_6', name: '6. Multiple / Recurring Contributions', color: '#059669', stage_type: 'won', match_orders: [6] },
        { id: 'master_7', name: '7. Outreach Paused / Inactive', color: '#ef4444', stage_type: 'lost', match_orders: [7] },
      ];
    } else {
      stages = this.stages.filter(s => s.pipeline_id === this.activePipelineId).sort((a,b) => a.stage_order - b.stage_order);
    }

    const container = document.getElementById('board-container');
    if (!container) return;

    const stagesHtml = stages.map(stage => {
      const colDeals = isMaster
        ? filtered.filter(d => {
            const st = this.getStage(d.stage_id);
            return stage.match_orders.includes(st.stage_order);
          })
        : filtered.filter(d => d.stage_id === stage.id);

      return `
        <div class="kanban-col flex flex-col rounded-xl bg-slate-200/55 border border-slate-200/90" ondragover="App.onDragOver(event, '${stage.id}')" ondrop="App.onDrop(event, '${stage.id}')">
          <div class="px-3 py-2.5 bg-white rounded-t-xl border-b border-slate-200 flex items-center justify-between gap-2 sticky top-0 z-10 shadow-2xs">
            <div class="flex items-center space-x-2 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color: ${stage.color}"></span>
              <span class="font-semibold text-xs text-slate-800 leading-tight line-clamp-2" title="${stage.name}">${stage.name}</span>
              <span class="text-[10px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.5 rounded-full shrink-0">${colDeals.length}</span>
            </div>
            <div class="flex items-center space-x-0.5 shrink-0">
              <button onclick="App.openAddDealModal('${stage.id}')" title="Add initiative to ${stage.name}" class="w-6 h-6 flex items-center justify-center hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded transition font-bold text-sm">+</button>
              ${(!isMaster && !isMember) ? `
                <div class="relative inline-block text-left">
                  <button type="button" onclick="App.toggleStageMenu(event, '${stage.id}')" title="Stage Settings" class="w-6 h-6 flex items-center justify-center hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded transition text-xs font-bold leading-none">⋮</button>
                  <div id="stage-menu-${stage.id}" class="stage-menu-dropdown hidden absolute right-0 mt-1 w-36 bg-white border border-slate-200 rounded-xl shadow-lg z-30 py-1 text-xs">
                    <button type="button" onclick="App.openEditStageModal('${stage.id}')" class="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 font-medium">Edit Stage</button>
                    ${colDeals.length === 0 ? `
                      <button type="button" onclick="App.deleteStage('${stage.id}')" class="w-full text-left px-3 py-1.5 hover:bg-red-50 text-red-600 font-medium">Delete Stage</button>
                    ` : ''}
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="p-2.5 flex-1 overflow-y-auto space-y-2.5 min-h-[140px]">
            ${colDeals.map(d => {
              const company = this.getCompany(d.company_id);
              const contact = this.getContact(d.contact_id);
              const owner = this.getUser(d.owner_id);
              const todayStr = new Date().toISOString().slice(0, 10);
              const isOverdue = d.closing_date < todayStr && stage.stage_type === 'open';

              let pipeBadge = '';
              if (isMaster) {
                if (d.pipeline_id === 'corporate') {
                  pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">Corporate</span>`;
                } else if (d.pipeline_id === 'ngo') {
                  pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">NGO</span>`;
                } else if (d.pipeline_id === 'grants') {
                  pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">Grants</span>`;
                }
              }

              const donationBadge = this.getDonationBadgeHtml(d.donation_type);
              const sourceTag = this.isFromTracker(d.source)
                ? `<span class="inline-flex items-center gap-1 text-[10px] font-medium text-teal-700" title="${d.source}"><span class="w-1.5 h-1.5 rounded-full bg-teal-500"></span>SamaTracker</span>`
                : `<span class="text-[10px] text-slate-400 font-medium">Manual</span>`;

              const amountFormatted = (d.amount && d.amount > 0) ? `<span class="text-[10px] font-extrabold text-teal-800">₹${Number(d.amount).toLocaleString('en-IN')}</span>` : '';

              return `
                <div
                  id="card-${d.id}"
                  draggable="true"
                  ondragstart="App.onDragStart('${d.id}')"
                  onclick="App.openRecordDetail('${d.id}')"
                  class="deal-card bg-white p-3.5 rounded-xl border border-slate-200/90 cursor-grab active:cursor-grabbing hover:border-teal-400 transition"
                >
                  <div class="mb-2 flex items-center justify-between gap-1.5">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      ${pipeBadge}
                      ${donationBadge}
                    </div>
                    ${sourceTag}
                  </div>
                  <div class="font-semibold text-[12.5px] text-slate-900 leading-snug line-clamp-2">${d.title}</div>
                  <div class="text-[11px] text-slate-500 mt-1 flex items-center space-x-1 truncate">
                    <span class="font-medium text-slate-700">${company.name}</span>
                    <span class="text-slate-300">•</span>
                    <span class="truncate">${this.formatContactName(contact)}</span>
                  </div>
                  <div class="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                    <div class="flex items-center space-x-1.5 truncate max-w-[165px]">
                      <span class="text-[10px] font-medium bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md truncate">${(d.tags && d.tags[0]) ? d.tags[0] : 'Outreach Focus'}</span>
                      ${amountFormatted}
                    </div>
                    <div class="flex items-center space-x-2 shrink-0">
                      <span class="text-[10px] font-medium ${isOverdue ? 'text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded font-bold' : 'text-slate-400'}">${d.closing_date ? d.closing_date.slice(5) : 'Ongoing'}</span>
                      ${this.getOwnerAvatarHtml(owner)}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
            ${colDeals.length === 0 ? `<div class="h-24 border-2 border-dashed border-slate-200 rounded-xl flex items-center justify-center text-[11px] text-slate-400">Empty stage</div>` : ''}
          </div>
        </div>
      `;
    });

    const addStageHtml = (!isMaster && !isMember) ? `
      <div class="min-w-[220px] max-w-[240px] flex flex-col pt-1 shrink-0">
        <button type="button" onclick="App.openAddStageModal()" class="w-full h-11 border-2 border-dashed border-slate-300 hover:border-teal-500 rounded-xl flex items-center justify-center space-x-2 text-slate-500 hover:text-teal-700 hover:bg-teal-50/50 transition font-semibold text-xs shadow-2xs">
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 5v14M5 12h14"/></svg>
          <span>Add Stage / Column</span>
        </button>
      </div>
    ` : '';

    container.innerHTML = stagesHtml.join('') + addStageHtml;

    // List Table
    const tbody = document.getElementById('list-deals-tbody');
    if (tbody) {
      tbody.innerHTML = filtered.map(d => {
        const st = this.getStage(d.stage_id);
        const comp = this.getCompany(d.company_id);
        const ct = this.getContact(d.contact_id);
        const owner = this.getUser(d.owner_id);

        let pipeLabel = d.pipeline_id === 'corporate' ? 'Corporate' : (d.pipeline_id === 'ngo' ? 'NGO Partner' : 'Grants');
        const donationBadge = this.getDonationBadgeHtml(d.donation_type);
        const originBadge = this.getSourceBadgeHtml(d.source);

        return `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3 font-semibold text-slate-900 cursor-pointer hover:text-teal-600" onclick="App.openRecordDetail('${d.id}')">
              <div>${d.title}</div>
              <div class="text-[10px] text-slate-400 font-normal">${pipeLabel}</div>
            </td>
            <td class="py-2.5 px-3 text-slate-600">${comp.name} • ${this.formatContactName(ct)}</td>
            <td class="py-2.5 px-3">${originBadge}</td>
            <td class="py-2.5 px-3">${donationBadge}</td>
            <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded text-[10px] font-semibold text-white" style="background-color: ${st.color}">${st.name}</span></td>
            <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-teal-700 border border-teal-200/60">${(d.tags && d.tags[0]) ? d.tags[0] : 'Outreach'}</span></td>
            <td class="py-2.5 px-3 text-slate-500">${d.closing_date}</td>
            <td class="py-2.5 px-3 text-slate-700">
              <div class="flex items-center space-x-1.5">
                ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
                <span>${owner.name}</span>
              </div>
            </td>
            <td class="py-2.5 px-3 text-right">
              <button onclick="App.openRecordDetail('${d.id}')" class="text-teal-600 hover:text-teal-800 font-semibold">Open</button>
            </td>
          </tr>
        `;
      }).join('');
    }
  },

  onDragStart(dealId) {
    this.draggedDealId = dealId;
  },
  onDragOver(e, stageId) {
    e.preventDefault();
  },
  async onDrop(e, targetStageId) {
    e.preventDefault();
    if (!this.draggedDealId) return;

    const deal = this.deals.find(d => d.id === this.draggedDealId);
    if (!deal) return;

    let finalStageId = targetStageId;
    if (targetStageId.startsWith('master_')) {
      const orderMap = {
        'master_1': 1,
        'master_2': 2,
        'master_3': 3,
        'master_4': 4,
        'master_5': 5,
        'master_6': 6,
        'master_7': 7,
      };
      const desiredOrder = orderMap[targetStageId] || 1;
      const matchedStage = this.stages.find(s => s.pipeline_id === deal.pipeline_id && s.stage_order === desiredOrder);
      if (matchedStage) {
        finalStageId = matchedStage.id;
      }
    }

    if (deal.stage_id === finalStageId) {
      this.draggedDealId = null;
      return;
    }

    const targetStage = this.stages.find(s => s.id === finalStageId);
    if (!targetStage) return;

    if (targetStage.stage_type === 'won') {
      this.pendingWonDealId = deal.id;
      this.openWonModal(deal, targetStage);
      this.draggedDealId = null;
      return;
    }
    if (targetStage.stage_type === 'lost') {
      this.pendingLostDealId = deal.id;
      this.openLostModal(deal);
      this.draggedDealId = null;
      return;
    }

    try {
      await API.updateDeal(deal.id, { stage_id: finalStageId, probability: targetStage.probability });
      await this.refreshData();
      this.showToast(`Moved "${deal.title}" to ${targetStage.name}`);
    } catch (err) {
      this.showToast(`Failed to move: ${err.message}`, null, true);
    }
    this.draggedDealId = null;
  },

  openWonModal(deal, targetStage = null) {
    const titleEl = document.getElementById('won-deal-title');
    if (titleEl) titleEl.textContent = deal.title;
    const dateInput = document.getElementById('won-date-input');
    if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
    const milestoneSelect = document.getElementById('won-milestone-select');
    if (milestoneSelect) {
      milestoneSelect.value = (targetStage && targetStage.stage_order >= 6) ? 'recurring' : 'first';
    }
    document.getElementById('modal-won')?.classList.remove('hidden');
  },
  closeWonModal() {
    document.getElementById('modal-won')?.classList.add('hidden');
  },
  async confirmWonDeal() {
    const deal = this.deals.find(d => d.id === this.pendingWonDealId);
    if (deal) {
      const milestone = document.getElementById('won-milestone-select')?.value || 'first';
      const closingDate = document.getElementById('won-date-input')?.value || new Date().toISOString().slice(0, 10);
      
      // Select appropriate won stage
      const wonStages = this.stages.filter(s => s.pipeline_id === deal.pipeline_id && s.stage_type === 'won');
      let targetStage = null;
      if (milestone === 'recurring' && wonStages.length >= 2) {
        targetStage = wonStages[1];
      } else {
        targetStage = wonStages[0] || { id: 'corp_s5', name: 'First Donation / Grant Received', probability: 100 };
      }

      await API.updateDeal(deal.id, { stage_id: targetStage.id, closing_date: closingDate, probability: 100 });
      this.closeWonModal();
      await this.refreshData();
      this.showToast(`Partner onboarded: "${deal.title}" (${targetStage.name})`);
    }
  },

  openLostModal(deal) {
    const titleEl = document.getElementById('lost-deal-title');
    if (titleEl) titleEl.textContent = deal.title;
    const noteEl = document.getElementById('lost-note-input');
    if (noteEl) noteEl.value = '';
    document.getElementById('modal-lost')?.classList.remove('hidden');
  },
  closeLostModal() {
    document.getElementById('modal-lost')?.classList.add('hidden');
  },
  async confirmLostDeal() {
    const deal = this.deals.find(d => d.id === this.pendingLostDealId);
    if (deal) {
      const reason = document.getElementById('lost-reason-select')?.value || 'CSR Grant / Budget Not Aligned';
      const note = document.getElementById('lost-note-input')?.value || '';
      
      const lostStage = this.stages.find(s => s.pipeline_id === deal.pipeline_id && s.stage_type === 'lost') 
        || { id: 'corp_s7', name: 'Outreach Paused / Not Aligned' };

      await API.updateDeal(deal.id, { stage_id: lostStage.id, lost_reason: reason, lost_note: note, probability: 0 });
      this.closeLostModal();
      await this.refreshData();
      this.showToast(`Outreach paused for "${deal.title}" (${reason})`);
    }
  },

  // Record Detail Slide-Over
  async openRecordDetail(dealId) {
    this.activeRecordId = dealId;
    const deal = this.deals.find(d => d.id === dealId);
    if (!deal) return;

    const comp = this.getCompany(deal.company_id);
    const ct = this.getContact(deal.contact_id);

    document.getElementById('slideover-title').textContent = deal.title;
    document.getElementById('slideover-title-sub').textContent = comp.name;
    const dtLabel = deal.donation_type ? ` • ${deal.donation_type}` : '';
    const amtLabel = (deal.amount && deal.amount > 0) ? ` • ₹${Number(deal.amount).toLocaleString('en-IN')}` : '';
    document.getElementById('slideover-meta').textContent = `${comp.name} • ${this.formatContactName(ct)} (${ct.title || 'Lead'})${dtLabel}${amtLabel}`;
    document.getElementById('slideover-amount').textContent = deal.donation_type || (deal.tags && deal.tags[0]) || 'Outreach Lead';
    document.getElementById('slideover-closing').textContent = `Target: ${deal.closing_date}`;

    // Chevrons
    const pStages = this.stages.filter(s => s.pipeline_id === deal.pipeline_id).sort((a,b) => a.stage_order - b.stage_order);
    const chevronsBar = document.getElementById('slideover-chevrons');
    const currIdx = pStages.findIndex(s => s.id === deal.stage_id);

    chevronsBar.innerHTML = pStages.map((st, idx) => {
      const isCurr = st.id === deal.stage_id;
      const isPast = idx < currIdx;
      const bg = isCurr ? 'bg-teal-600 text-white font-bold' : isPast ? 'bg-teal-100 text-teal-800' : 'bg-slate-100 text-slate-500 hover:bg-slate-200';
      return `
        <button onclick="App.setDealStageFromChevron('${deal.id}', '${st.id}')" class="chevron-step py-1 text-[10px] font-semibold transition shrink-0 ${bg}">
          <span>${st.name}</span>
        </button>
      `;
    }).join('');

    this.setRecordTab('timeline');
    document.getElementById('slideover-backdrop').classList.remove('hidden');
  },

  closeRecordDetail() {
    document.getElementById('slideover-backdrop').classList.add('hidden');
    this.activeRecordId = null;
  },

  async setDealStageFromChevron(dealId, targetStageId) {
    const st = this.stages.find(s => s.id === targetStageId);
    if (!st) return;

    if (st.stage_type === 'won') {
      const deal = this.deals.find(d => d.id === dealId);
      this.pendingWonDealId = dealId;
      this.openWonModal(deal, st);
      return;
    }
    if (st.stage_type === 'lost') {
      const deal = this.deals.find(d => d.id === dealId);
      this.pendingLostDealId = dealId;
      this.openLostModal(deal);
      return;
    }

    await API.updateDeal(dealId, { stage_id: targetStageId, probability: st.probability });
    await this.refreshData();
    this.openRecordDetail(dealId);
    this.showToast(`Stage updated to ${st.name}`);
  },

  async setRecordTab(tab) {
    this.activeRecordTab = tab;
    ['timeline', 'notes', 'activities', 'outreach', 'ai_intelligence'].forEach(t => {
      const btn = document.getElementById('btn-tab-' + t);
      if (btn) {
        btn.className = t === tab ? 'h-full border-b-2 border-teal-600 text-teal-700 font-bold' : 'h-full border-b-2 border-transparent text-slate-500';
      }
    });

    const deal = this.deals.find(d => d.id === this.activeRecordId);
    const ct = deal ? this.getContact(deal.contact_id) : this.contacts[0];
    const comp = deal ? this.getCompany(deal.company_id) : this.companies[0];
    const container = document.getElementById('slideover-tab-content');

    if (tab === 'timeline') {
      const touches = await API.getTouchpoints(deal?.id, ct?.id);
      container.innerHTML = `
        <div class="space-y-3">
          <div class="font-bold text-slate-800 mb-2">Chronological Touchpoint History</div>
          ${touches.map(tp => `
            <div class="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
              <div class="flex items-center justify-between gap-2">
                <span class="font-bold text-teal-700">${tp.channel} (${tp.direction})</span>
                <div class="flex items-center space-x-1.5">
                  ${tp.tracker_slot_id ? `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">From SamaTracker</span>` : ''}
                  <span class="text-[10px] bg-slate-200 px-1.5 py-0.2 rounded font-semibold">${tp.outcome}</span>
                </div>
              </div>
              <p class="text-slate-600 text-[11px]">${tp.note}</p>
              <div class="text-[10px] text-slate-400">${tp.occurred_at}</div>
            </div>
          `).join('')}
          ${touches.length === 0 ? `<div class="py-6 text-center text-slate-400">No touches logged yet.</div>` : ''}
        </div>
      `;
    } else if (tab === 'outreach') {
      const touches = await API.getTouchpoints(deal?.id, ct?.id);
      container.innerHTML = `
        <div class="space-y-4">
          <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between">
            <div>
              <div class="font-bold text-slate-900 text-xs">Outreach Cadence & Engagement</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Active communication sequence with ${this.formatContactName(ct)} (${comp.name})</p>
            </div>
            <button onclick="App.openOutreachModal('${deal.id}')" class="px-3 py-1.5 bg-teal-800 text-white rounded-lg text-xs font-semibold hover:bg-teal-900 transition">
              + Log New Touchpoint
            </button>
          </div>
          <div class="space-y-2.5">
            <div class="text-xs font-bold text-slate-700">Logged Outreach Interactions (${touches.length})</div>
            ${touches.map(tp => `
              <div class="p-3 bg-white rounded-xl border border-slate-200 space-y-1 hover:border-teal-300 transition">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold text-teal-800 text-xs">${tp.channel} · ${tp.direction}</span>
                  <div class="flex items-center space-x-1.5">
                    ${tp.tracker_slot_id ? `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">From SamaTracker</span>` : ''}
                    <span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${tp.outcome}</span>
                  </div>
                </div>
                <p class="text-slate-600 text-xs pt-1">${tp.note}</p>
                <div class="text-[10px] text-slate-400 pt-1 border-t border-slate-100 mt-2">${tp.occurred_at}</div>
              </div>
            `).join('')}
            ${touches.length === 0 ? `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No outreach touches logged for this initiative yet.</div>` : ''}
          </div>
        </div>
      `;
    }
  },

  // Home Dashboard (Outreach Focused Zoho Bigin Standard)
  renderHome() {
    if (!this.currentUser) return;
    const isMember = this.currentUser.role === 'Member';
    const today = new Date().toISOString().slice(0, 10);

    const greetingEl = document.getElementById('home-greeting');
    if (greetingEl) {
      greetingEl.textContent = `Welcome back, ${this.currentUser.name}`;
    }

    // Scoped deals for home metrics
    const dealsToCount = (this.activeScope === 'my' || isMember)
      ? this.deals.filter(d => d.owner_id === this.currentUser.id)
      : this.deals;

    const openDeals = dealsToCount.filter(d => this.getStage(d.stage_id).stage_type === 'open');
    const meetingsDeals = dealsToCount.filter(d => {
      const st = this.getStage(d.stage_id);
      return (st.name || '').toLowerCase().includes('meeting') || (st.name || '').toLowerCase().includes('proposal') || (st.name || '').toLowerCase().includes('synergy') || (st.name || '').toLowerCase().includes('alignment');
    });

    // Scoped tasks
    const relevantTasks = (this.activeScope === 'my' || isMember)
      ? this.tasks.filter(t => t.owner_id === this.currentUser.id || !t.owner_id)
      : this.tasks;

    const todayTasks = relevantTasks.filter(t => t.due_at === today && t.status !== 'Completed');
    const overdueTasks = relevantTasks.filter(t => t.due_at < today && t.status !== 'Completed');

    const prospectsEl = document.getElementById('home-stat-prospects');
    if (prospectsEl) prospectsEl.textContent = openDeals.length;
    const meetingsEl = document.getElementById('home-stat-meetings');
    if (meetingsEl) meetingsEl.textContent = meetingsDeals.length;
    const tasksEl = document.getElementById('home-stat-tasks');
    if (tasksEl) tasksEl.textContent = todayTasks.length;
    const overdueEl = document.getElementById('home-stat-overdue');
    if (overdueEl) overdueEl.textContent = overdueTasks.length;

    const countPill = document.getElementById('home-tasks-count-pill');
    if (countPill) countPill.textContent = `${todayTasks.length} Tasks`;

    const tasksList = document.getElementById('home-today-tasks');
    if (tasksList) {
      tasksList.innerHTML = todayTasks.map(t => `
        <div class="py-2.5 flex items-center justify-between">
          <div class="flex items-center space-x-2.5">
            <input type="checkbox" onchange="App.toggleTask('${t.id}')" class="rounded border-slate-300 text-teal-600 focus:ring-0" />
            <span class="font-medium text-slate-800">${t.subject}</span>
          </div>
          <span class="text-[10px] ${t.priority === 'High' ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-slate-100 text-slate-600'} font-bold px-1.5 py-0.5 rounded">${t.priority}</span>
        </div>
      `).join('') || `<div class="py-6 text-center text-slate-400">All follow-ups for today completed.</div>`;
    }

    const funnelEl = document.getElementById('home-stage-funnel');
    if (funnelEl) {
      const currentPipe = (this.activePipelineId && this.activePipelineId !== 'master') ? this.activePipelineId : 'corporate';
      const activeStages = this.stages.filter(s => s.pipeline_id === currentPipe && s.stage_type === 'open');
      funnelEl.innerHTML = activeStages.map(st => {
        const stageDeals = openDeals.filter(d => d.stage_id === st.id);
        const pct = openDeals.length > 0 ? Math.round((stageDeals.length / openDeals.length) * 100) : 0;
        return `
          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="font-semibold text-slate-700 flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full" style="background-color: ${st.color}"></span>
                ${st.name}
              </span>
              <span class="font-bold text-slate-800">${stageDeals.length} ${stageDeals.length === 1 ? 'lead' : 'leads'}</span>
            </div>
            <div class="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
              <div class="h-full rounded-full" style="width: ${Math.max(pct, stageDeals.length > 0 ? 15 : 0)}%; background-color: ${st.color}"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  },

  // Contacts (Clean table + Dynamic Owner/Scope Filtering)
  renderContacts() {
    const tbody = document.getElementById('contacts-tbody');
    if (!tbody) return;
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const searchQ = (document.getElementById('contacts-search-input')?.value || '').trim().toLowerCase();
    const ownerFilterVal = document.getElementById('contacts-owner-filter')?.value || 'all';

    let list = this.contacts || [];
    if (isMember) {
      list = list.filter(c => c.owner_id === this.currentUser.id || (this.allDeals || this.deals).some(d => d.contact_id === c.id && d.owner_id === this.currentUser.id));
    } else if (ownerFilterVal !== 'all') {
      list = list.filter(c => c.owner_id === ownerFilterVal);
    } else if (this.activeScope === 'my' && this.currentUser) {
      list = list.filter(c => c.owner_id === this.currentUser.id);
    }

    if (searchQ) {
      list = list.filter(c => {
        const compName = (this.getCompany(c.company_id).name || '').toLowerCase();
        const fullName = this.formatContactName(c).toLowerCase();
        return fullName.includes(searchQ) || compName.includes(searchQ) || (c.email || '').toLowerCase().includes(searchQ) || (c.phone || '').toLowerCase().includes(searchQ);
      });
    }

    const badge = document.getElementById('badge-contacts');
    if (badge) badge.textContent = list.length;
    const countPill = document.getElementById('contacts-count-pill');
    if (countPill) countPill.textContent = `${list.length} ${list.length === 1 ? 'Contact' : 'Contacts'}`;

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="py-12 text-center text-slate-400 text-xs">No contacts found for your view.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.map(c => {
      const comp = this.getCompany(c.company_id);
      const owner = this.getUser(c.owner_id);
      const initials = this.getContactInitials(c);
      const fullName = this.formatContactName(c);

      return `
        <tr class="hover:bg-slate-50 transition">
          <td class="py-2.5 px-3">
            <input type="checkbox" />
          </td>
          <td class="py-2.5 px-3">
            <div class="font-semibold text-slate-800 flex items-center space-x-2.5">
              <span class="w-6 h-6 shrink-0 rounded-full bg-teal-100 text-teal-800 font-bold flex items-center justify-center text-[10px] uppercase select-none">${initials}</span>
              <span class="truncate">${fullName}</span>
            </div>
          </td>
          <td class="py-2.5 px-3">
            <div class="font-medium text-slate-700">${comp.name}</div>
            <div class="text-[10px] text-slate-400">${c.title || ''}</div>
          </td>
          <td class="py-2.5 px-3 text-slate-600">
            <div>${c.email || ''}</div>
            <div class="text-[10px] text-slate-400">${c.phone || ''}</div>
          </td>
          <td class="py-2.5 px-3">
            <span class="text-[10px] font-semibold bg-slate-100 px-2 py-0.5 rounded">${c.status || 'New Lead'}</span>
            <div class="text-[10px] text-slate-400 mt-0.5">${c.outreach_touches || 0} touches${c.source ? ` • ${c.source}` : ''}</div>
          </td>
          <td class="py-2.5 px-3 text-slate-600">
            <div class="flex items-center space-x-1.5">
              ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
              <span>${owner.name}</span>
            </div>
          </td>
          <td class="py-2.5 px-3 text-right">
            <button onclick="App.openOutreachModal('${c.id}')" class="px-2 py-1 bg-teal-50 text-teal-700 font-semibold rounded hover:bg-teal-100 text-xs">Log Outreach</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  // Companies / Partner Organizations (Dynamically scoped by Role / View)
  renderCompanies() {
    const grid = document.getElementById('companies-grid');
    if (!grid) return;
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;

    let visibleCompanies = this.companies || [];
    if (isMember && this.currentUser) {
      visibleCompanies = visibleCompanies.filter(co =>
        co.owner_id === this.currentUser.id ||
        dealsPool.some(d => d.company_id === co.id && d.owner_id === this.currentUser.id) ||
        this.contacts.some(c => c.company_id === co.id && c.owner_id === this.currentUser.id)
      );
    } else if (this.activeScope === 'my' && this.currentUser) {
      visibleCompanies = visibleCompanies.filter(co =>
        co.owner_id === this.currentUser.id ||
        dealsPool.some(d => d.company_id === co.id && d.owner_id === this.currentUser.id)
      );
    }

    document.getElementById('badge-companies').textContent = visibleCompanies.length;

    if (visibleCompanies.length === 0) {
      grid.innerHTML = `
        <div class="col-span-3 text-center py-16 text-slate-400 bg-white rounded-2xl border border-slate-200">
          No partner organizations added yet. Click "+ Add Partner Org" to register one.
        </div>
      `;
      return;
    }

    grid.innerHTML = visibleCompanies.map(co => {
      const lContacts = this.contacts.filter(c => c.company_id === co.id);
      const lDeals = this.deals.filter(d => d.company_id === co.id);
      const owner = this.getUser(co.owner_id);

      let sectorBadge = co.industry || 'Corporate Partner';
      let sectorColor = 'bg-blue-50 text-blue-700 border-blue-200';
      if (sectorBadge.includes('NGO')) sectorColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
      else if (sectorBadge.includes('Foundation') || sectorBadge.includes('Philanthropic')) sectorColor = 'bg-purple-50 text-purple-700 border-purple-200';
      else if (sectorBadge.includes('Government')) sectorColor = 'bg-amber-50 text-amber-700 border-amber-200';

      return `
        <div class="p-5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:shadow-xs transition flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="font-bold text-sm text-slate-900 truncate" title="${co.name}">${co.name}</h3>
                ${co.website ? `
                  <a href="${co.website.startsWith('http') ? co.website : 'https://' + co.website}" target="_blank" class="text-[11px] text-teal-700 hover:underline mt-0.5 inline-block truncate max-w-[200px]">
                    ${co.website.replace('https://', '').replace('http://', '').replace(/\/$/, '')} ↗
                  </a>
                ` : `<div class="text-[11px] text-slate-400 mt-0.5">No website registered</div>`}
              </div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${sectorColor} shrink-0">
                ${sectorBadge}
              </span>
            </div>
            ${co.location ? `<div class="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg> ${co.location}</div>` : ''}
          </div>

          <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <div class="flex items-center space-x-3 text-[11px] text-slate-500">
              <span><strong>${lContacts.length}</strong> Contacts</span>
              <span>•</span>
              <span><strong>${lDeals.length}</strong> Initiatives</span>
            </div>
            <div class="flex items-center space-x-1.5">
              <span class="text-[10px] text-slate-400" title="Account Lead: ${owner.name}">${owner.name}</span>
              ${!isMember ? `
                <button type="button" onclick="App.deleteCompany('${co.id}')" title="Delete Organization" class="text-slate-300 hover:text-rose-600 p-1 transition">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>
              ` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  },

  renderProducts() {
    const grid = document.getElementById('products-grid');
    if (!grid) return;
    const badgeCount = document.getElementById('badge-programs-count');
    if (badgeCount) badgeCount.textContent = `${this.products ? this.products.length : 0} Active Impact Programs`;

    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const addBtn = document.getElementById('btn-add-program');
    if (addBtn) addBtn.style.display = isMember ? 'none' : 'inline-flex';

    if (!this.products || this.products.length === 0) {
      grid.innerHTML = `
        <div class="col-span-3 text-center py-12 text-slate-400 text-xs">
          No impact programs added yet. Click "+ Add Program" to create one.
        </div>
      `;
      return;
    }

    const defaultTracks = ['Corporate CSR Track', 'Fellowship Cohort Track', 'Grassroots Implementation Track', 'Strategic Alliance Track'];
    grid.innerHTML = this.products.map((p, idx) => {
      let trackBadge = defaultTracks[idx % defaultTracks.length];
      let cleanDesc = p.description || 'Core social impact outreach track designed for institutional alignment.';
      if (cleanDesc.startsWith('[') && cleanDesc.includes(']')) {
        trackBadge = cleanDesc.split(']')[0].replace('[', '').trim();
        cleanDesc = cleanDesc.split(']')[1].trim();
      }

      return `
        <div class="p-5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:shadow-xs transition flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2">
              <div class="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-700 shrink-0">
                <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/>
                  <path d="M6 6h10"/>
                  <path d="M6 10h10"/>
                </svg>
              </div>
              <span class="text-[10px] font-bold text-teal-800 bg-teal-50/80 px-2.5 py-1 rounded-full border border-teal-200/60 truncate">
                ${trackBadge}
              </span>
            </div>
            <h3 class="font-bold text-sm text-slate-900 mt-3.5 leading-snug">${p.name}</h3>
            <p class="text-xs text-slate-500 mt-2 leading-relaxed">${cleanDesc}</p>
          </div>
          <div class="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <span class="text-[11px] font-semibold text-slate-400">Track ID: ${p.id.toUpperCase()}</span>
            <div class="flex items-center space-x-2">
              ${!isMember ? `
                <button onclick="App.deleteProgram('${p.id}')" title="Delete Program" class="text-slate-400 hover:text-red-600 transition p-1">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>
              ` : ''}
              <button onclick="App.quickCreate('deal')" class="text-teal-700 hover:text-teal-900 font-semibold flex items-center space-x-1 transition">
                <span>+ Attach to Initiative</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  },

  // Activities & Tasks
  activitiesFilter: 'all',

  setActivitiesFilter(filter) {
    this.activitiesFilter = filter;
    ['all', 'pending', 'completed'].forEach(f => {
      const btn = document.getElementById(`act-filter-${f}`);
      if (!btn) return;
      if (f === filter) {
        btn.className = 'h-7 px-3 rounded-md font-semibold bg-white text-teal-800 shadow-xs transition';
      } else {
        btn.className = 'h-7 px-3 rounded-md font-medium text-slate-600 hover:text-slate-900 transition';
      }
    });
    this.renderActivities();
  },

  renderActivities() {
    const container = document.getElementById('activities-content');
    if (!container) return;

    const today = new Date().toISOString().slice(0, 10);
    const isMember = this.currentUser && this.currentUser.role === 'Member';

    let list = this.tasks || [];
    if ((isMember || this.activeScope === 'my') && this.currentUser) {
      list = list.filter(t => t.owner_id === this.currentUser.id);
    } else if (!isMember && this.filterOwner && this.filterOwner !== 'all') {
      list = list.filter(t => t.owner_id === this.filterOwner);
    }

    if (this.activitiesFilter === 'pending') {
      list = list.filter(t => t.status !== 'Completed');
    } else if (this.activitiesFilter === 'completed') {
      list = list.filter(t => t.status === 'Completed');
    }

    if (list.length === 0) {
      container.innerHTML = `
        <div class="py-16 text-center text-slate-400 bg-white rounded-2xl border border-slate-200">
          <svg class="w-10 h-10 mx-auto text-slate-300 mb-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
          <div class="font-semibold text-xs text-slate-600">No ${this.activitiesFilter} tasks found</div>
          <p class="text-[11px] text-slate-400 mt-0.5">Click "+ Add Task" to schedule follow-ups with partners.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="space-y-2.5">
        ${list.map(t => {
          const owner = this.getUser(t.owner_id);
          const isDone = t.status === 'Completed';
          const isOverdue = !isDone && t.due_at < today;
          
          let relatedLabel = '';
          if (t.related_id) {
            const deal = this.deals.find(d => d.id === t.related_id);
            if (deal) relatedLabel = `• Initiative: ${deal.title}`;
            else {
              const comp = this.companies.find(c => c.id === t.related_id);
              if (comp) relatedLabel = `• Partner: ${comp.name}`;
            }
          }

          let prioClass = 'bg-slate-100 text-slate-600 border-slate-200';
          if (t.priority === 'High') prioClass = 'bg-rose-50 text-rose-700 border-rose-200 font-bold';
          else if (t.priority === 'Medium') prioClass = 'bg-amber-50 text-amber-700 border-amber-200 font-semibold';

          return `
            <div class="p-3.5 bg-white border border-slate-200 rounded-xl hover:border-teal-300 hover:shadow-xs transition flex items-center justify-between gap-3 ${isDone ? 'opacity-60 bg-slate-50' : ''}">
              <div class="flex items-start space-x-3 min-w-0">
                <input type="checkbox" onchange="App.toggleTask('${t.id}')" ${isDone ? 'checked' : ''} class="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-0 cursor-pointer" />
                <div class="min-w-0">
                  <div class="font-semibold text-xs text-slate-900 leading-snug ${isDone ? 'line-through text-slate-400' : ''}">${t.subject}</div>
                  <div class="text-[11px] text-slate-500 mt-1 flex items-center space-x-2 truncate">
                    <span class="px-1.5 py-0.2 rounded border text-[10px] ${prioClass}">${t.priority}</span>
                    <span class="${isOverdue ? 'text-rose-600 font-bold bg-rose-50 px-1.5 py-0.2 rounded' : 'text-slate-400'}">Due: ${t.due_at}</span>
                    <span class="text-slate-500 truncate font-medium">${relatedLabel}</span>
                  </div>
                </div>
              </div>
              <div class="flex items-center space-x-3 shrink-0">
                <div class="flex items-center space-x-1.5" title="Assigned to ${owner.name}">
                  <span class="text-[11px] text-slate-500 hidden sm:inline">${owner.name}</span>
                  <span class="w-6 h-6 rounded-full bg-teal-100 text-teal-800 text-[10px] font-bold flex items-center justify-center">${this.getInitials(owner.name)}</span>
                </div>
                ${!isMember ? `
                  <button type="button" onclick="App.deleteTask('${t.id}')" title="Delete Task" class="text-slate-300 hover:text-rose-600 p-1 transition">
                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                  </button>
                ` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  },

  // Bigin Reports State & Selector
  biginReportPipeline: 'corporate',

  async setBiginPipeline(pipeId) {
    this.biginReportPipeline = pipeId;
    ['corporate', 'ngo', 'grants'].forEach(p => {
      const btn = document.getElementById(`bigin-pipe-${p}`);
      if (!btn) return;
      if (p === pipeId) {
        btn.className = 'px-3 py-1 rounded-md font-semibold text-teal-800 bg-teal-50 transition';
      } else {
        btn.className = 'px-3 py-1 rounded-md font-medium text-slate-600 hover:text-slate-900 transition';
      }
    });
    await this.renderReports();
  },

  // Reports (Zoho Bigin CRM Reports & Overview - Role-Scoped)
  async renderReports() {
    try {
      const isMember = this.currentUser && this.currentUser.role === 'Member';
      const scopedOwner = isMember
        ? this.currentUser.id
        : (this.activeScope === 'my' && this.currentUser ? this.currentUser.id : (this.filterOwner || 'all'));
      const memberFilterEl = document.getElementById('tracker-feed-member-filter');
      if (memberFilterEl) memberFilterEl.classList.toggle('hidden', isMember);

      const data = await API.getBiginReports(this.biginReportPipeline, scopedOwner);

      // 1. Core KPIs
      const totEl = document.getElementById('bigin-kpi-total');
      if (totEl) totEl.textContent = data.kpis.total_initiatives;
      const actSub = document.getElementById('bigin-kpi-active-sub');
      if (actSub) actSub.textContent = `${data.kpis.active_initiatives} Active`;

      const wonEl = document.getElementById('bigin-kpi-won');
      if (wonEl) wonEl.textContent = data.kpis.secured_partnerships;
      const wonStepsEl = document.getElementById('bigin-kpi-won-steps');
      if (wonStepsEl) {
        wonStepsEl.textContent = `${data.kpis.first_donation_partners || 0} First Donation • ${data.kpis.recurring_donation_partners || 0} Recurring`;
      }
      const sucSub = document.getElementById('bigin-kpi-success-sub');
      if (sucSub) sucSub.textContent = `${data.kpis.partnership_success_rate}%`;

      const ctEl = document.getElementById('bigin-kpi-contacts');
      if (ctEl) ctEl.textContent = data.kpis.total_contacts;
      const orgSub = document.getElementById('bigin-kpi-orgs-sub');
      if (orgSub) orgSub.textContent = `${data.kpis.total_organizations} Orgs`;

      const tchEl = document.getElementById('bigin-kpi-touches');
      if (tchEl) tchEl.textContent = data.kpis.total_touchpoints;
      const tskSub = document.getElementById('bigin-kpi-tasks-sub');
      if (tskSub) tskSub.textContent = `${data.kpis.pending_tasks} Pending`;

      // 2. Funnel Label
      const funnelLabel = document.getElementById('bigin-funnel-pipe-label');
      if (funnelLabel) {
        if (this.biginReportPipeline === 'corporate') funnelLabel.textContent = 'Corporate Outreach';
        else if (this.biginReportPipeline === 'ngo') funnelLabel.textContent = 'NGO Partners';
        else if (this.biginReportPipeline === 'grants') funnelLabel.textContent = 'Grants & Fellowship';
      }

      // 3. Stage Funnel Bars
      const stagesContainer = document.getElementById('bigin-stages-funnel');
      if (stagesContainer) {
        const totalInPipe = data.stages.reduce((acc, s) => acc + s.count, 0) || 1;
        stagesContainer.innerHTML = data.stages.map(s => {
          const pct = Math.round((s.count / totalInPipe) * 100);
          return `
            <div class="space-y-1.5">
              <div class="flex items-center justify-between text-xs">
                <span class="font-semibold text-slate-800 flex items-center space-x-2">
                  <span class="w-2.5 h-2.5 rounded-full" style="background-color: ${s.color};"></span>
                  <span>${s.name}</span>
                </span>
                <span class="font-bold text-slate-900">${s.count} (${s.probability}%)</span>
              </div>
              <div class="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                <div class="h-2.5 rounded-full transition-all duration-500" style="width: ${Math.max(pct, s.count > 0 ? 12 : 0)}%; background-color: ${s.color};"></div>
              </div>
            </div>
          `;
        }).join('');
      }

      // 4. Team Leaderboard & Accountability Table
      const teamTbody = document.getElementById('bigin-team-tbody');
      if (teamTbody) {
        teamTbody.innerHTML = data.team_breakdown.map(u => `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3">
              <div class="font-bold text-slate-900">${u.name}</div>
            </td>
            <td class="py-2.5 px-3 text-slate-500 font-medium">${u.role}</td>
            <td class="py-2.5 px-3 font-semibold text-slate-800">${u.initiatives}</td>
            <td class="py-2.5 px-3 font-bold text-emerald-700">${u.secured}</td>
            <td class="py-2.5 px-3 text-slate-600 font-medium">${u.tasks}</td>
            <td class="py-2.5 px-3 font-bold text-slate-800">${u.win_rate}%</td>
          </tr>
        `).join('');
      }

      // 5. Channel Distribution
      const chContainer = document.getElementById('bigin-channels-container');
      if (chContainer) {
        const totalTouches = data.channels.reduce((acc, c) => acc + c.count, 0) || 1;
        if (data.channels.length === 0) {
          chContainer.innerHTML = `<div class="py-6 text-center text-slate-400">No communication touchpoints logged yet.</div>`;
        } else {
          chContainer.innerHTML = data.channels.map(c => {
            const pct = Math.round((c.count / totalTouches) * 100);
            return `
              <div class="space-y-1">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-medium text-slate-700">${c.channel}</span>
                  <span class="font-bold text-slate-900">${c.count} (${pct}%)</span>
                </div>
                <div class="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div class="h-2 rounded-full bg-teal-700 transition-all" style="width: ${Math.max(pct, 5)}%;"></div>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      // 5b. Contribution / Donation Types Distribution
      const dtContainer = document.getElementById('bigin-donation-types-container');
      if (dtContainer) {
        const dTypes = data.donation_types || [];
        const totalDt = dTypes.reduce((acc, d) => acc + d.count, 0) || 1;
        if (dTypes.length === 0) {
          dtContainer.innerHTML = `<div class="py-6 text-center text-slate-400">No initiatives categorized yet.</div>`;
        } else {
          dtContainer.innerHTML = dTypes.map(d => {
            const pct = Math.round((d.count / totalDt) * 100);
            return `
              <div class="space-y-1">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-medium text-slate-700">${d.donation_type || 'CSR Funds'}</span>
                  <span class="font-bold text-slate-900">${d.count} (${pct}%)</span>
                </div>
                <div class="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div class="h-2 rounded-full bg-indigo-600 transition-all" style="width: ${Math.max(pct, 5)}%;"></div>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      // 6. Lead Sources Distribution
      const srcContainer = document.getElementById('bigin-sources-container');
      if (srcContainer) {
        const totalSources = data.sources.reduce((acc, s) => acc + s.count, 0) || 1;
        if (data.sources.length === 0) {
          srcContainer.innerHTML = `<div class="py-6 text-center text-slate-400">No contact sources identified.</div>`;
        } else {
          srcContainer.innerHTML = data.sources.map(s => {
            const pct = Math.round((s.count / totalSources) * 100);
            return `
              <div class="space-y-1">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-medium text-slate-700">${s.source || 'Direct Outreach'}</span>
                  <span class="font-bold text-slate-900">${s.count} (${pct}%)</span>
                </div>
                <div class="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div class="h-2 rounded-full bg-blue-600 transition-all" style="width: ${Math.max(pct, 5)}%;"></div>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      // 7. Comprehensive Detailed Records Table
      const dealsTbody = document.getElementById('bigin-deals-report-tbody');
      const badge = document.getElementById('bigin-total-deals-badge');
      const originFilter = document.getElementById('report-origin-filter')?.value || 'all';
      const filteredReportDeals = (data.deals || []).filter(d => {
        if (originFilter === 'tracker') return this.isFromTracker(d.source);
        if (originFilter === 'manual') return !this.isFromTracker(d.source);
        return true;
      });
      if (badge) badge.textContent = `${filteredReportDeals.length} Initiatives`;

      if (dealsTbody) {
        if (filteredReportDeals.length === 0) {
          dealsTbody.innerHTML = `<tr><td colspan="9" class="py-8 text-center text-slate-400">No initiatives found for this filter.</td></tr>`;
        } else {
          dealsTbody.innerHTML = filteredReportDeals.map(d => `
            <tr class="hover:bg-slate-50 transition">
              <td class="py-2.5 px-3 font-semibold text-slate-900">
                <a href="javascript:void(0)" onclick="App.openRecordDetail('${d.id}')" class="hover:text-teal-700 hover:underline">
                  ${d.title}
                </a>
              </td>
              <td class="py-2.5 px-3 text-slate-700 font-medium">${d.company_name || '—'}</td>
              <td class="py-2.5 px-3 text-slate-600">${d.first_name ? `${d.first_name} ${d.last_name || ''}` : '—'}</td>
              <td class="py-2.5 px-3">${this.getSourceBadgeHtml(d.source)}</td>
              <td class="py-2.5 px-3">${this.getDonationBadgeHtml(d.donation_type)}</td>
              <td class="py-2.5 px-3">
                <span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${d.pipeline_name}</span>
              </td>
              <td class="py-2.5 px-3">
                <span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold" style="background-color: ${d.stage_color}20; color: ${d.stage_color};">
                  ${d.stage_name}
                </span>
              </td>
              <td class="py-2.5 px-3 text-slate-600 font-medium">${d.owner_name}</td>
              <td class="py-2.5 px-3 text-slate-500">${d.closing_date}</td>
            </tr>
          `).join('');
        }
      }

      this.renderTrackerFeedSection();
    } catch (e) {
      console.error('Error rendering Zoho Bigin reports:', e);
    }
  },

  async loadTrackerFeedBadge() {
    try {
      const feed = await API.getTrackerFeed();
      this.trackerFeed = feed;
      const memberFilter = document.getElementById('tracker-feed-member-filter');
      if (memberFilter && memberFilter.options.length <= 1 && Array.isArray(feed.feed)) {
        const names = Array.from(new Set(feed.feed.map(i => i.employee_name).filter(Boolean))).sort();
        names.forEach(n => {
          const opt = document.createElement('option');
          opt.value = n;
          opt.textContent = n;
          memberFilter.appendChild(opt);
        });
      }
      if (this.currentModule === 'reports') {
        this.renderTrackerFeedSection();
      }
      return feed;
    } catch (e) {
      return null;
    }
  },

  async autoSyncTrackerIfNeeded() {
    if (this.isSyncingTracker) return;
    const feed = await this.loadTrackerFeedBadge();
    if (feed && feed.pending_sync_count > 0) {
      await this.syncFromTracker(false);
    }
  },

  async syncFromTracker(showFeedback = false) {
    if (this.isSyncingTracker) return;
    this.isSyncingTracker = true;
    try {
      let totalSyncedConvs = 0;
      let totalProcessed = 0;
      for (let i = 0; i < 6; i++) {
        const res = await API.syncFromTracker(10);
        totalSyncedConvs += (res.conversations_synced || 0);
        totalProcessed += (res.processed_slots || 0);
        if (!res.remaining_slots || res.remaining_slots === 0 || res.processed_slots === 0) {
          break;
        }
      }
      if (totalProcessed > 0) {
        await this.refreshData();
      }
      if (showFeedback && totalProcessed > 0) {
        this.showToast(`Updated ${totalSyncedConvs} partner conversations from SamaTracker`);
      }
    } catch (e) {
      console.warn('Background SamaTracker check:', e.message);
    } finally {
      this.isSyncingTracker = false;
    }
  },

  async renderTrackerFeedSection() {
    const summaryGrid = document.getElementById('tracker-feed-summary-grid');
    const feedList = document.getElementById('tracker-feed-list');
    if (!summaryGrid || !feedList) return;

    const feed = this.trackerFeed || await this.loadTrackerFeedBadge();
    if (!feed) {
      feedList.innerHTML = `<div class="py-6 text-center text-slate-400 text-xs">SamaTracker feed currently unavailable.</div>`;
      return;
    }

    const selectedMember = document.getElementById('tracker-feed-member-filter')?.value || 'all';
    const selectedChannel = document.getElementById('tracker-feed-channel-filter')?.value || 'all';

    const filteredItems = (feed.feed || []).filter(item => {
      if (selectedMember !== 'all' && item.employee_name !== selectedMember) return false;
      if (selectedChannel !== 'all' && item.channel !== selectedChannel) return false;
      return true;
    });

    const t = feed.totals || {};
    summaryGrid.innerHTML = `
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Prospects Contacted</div>
        <div class="text-lg font-extrabold text-slate-900 mt-0.5">${t.prospects_contacted || 0}</div>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Messages / Calls</div>
        <div class="text-lg font-extrabold text-slate-900 mt-0.5">${t.messages_sent || 0}</div>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Replies Received</div>
        <div class="text-lg font-extrabold text-blue-700 mt-0.5">${t.replies_received || 0}</div>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Positive Replies</div>
        <div class="text-lg font-extrabold text-emerald-700 mt-0.5">${t.positive_replies || 0}</div>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Meetings Booked</div>
        <div class="text-lg font-extrabold text-teal-800 mt-0.5">${t.meetings_booked || 0}</div>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl border border-slate-200">
        <div class="text-[10px] font-semibold text-slate-500 uppercase">Follow-ups Logged</div>
        <div class="text-lg font-extrabold text-slate-900 mt-0.5">${t.follow_ups_done || 0}</div>
      </div>
    `;

    const items = filteredItems.slice(0, 30);
    if (items.length === 0) {
      feedList.innerHTML = `<div class="py-8 text-center text-slate-400 text-xs">No SamaTracker outreach entries match the current filter.</div>`;
      return;
    }

    feedList.innerHTML = items.map(item => `
      <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-white transition text-xs space-y-1.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center space-x-2">
            <span class="font-bold text-slate-900">${item.employee_name}</span>
            <span class="px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-semibold">${item.channel}</span>
            ${item.campaign ? `<span class="text-[10px] text-slate-500 font-medium">${item.campaign}</span>` : ''}
          </div>
          <div class="flex items-center space-x-2">
            <span class="text-[10px] text-slate-400">${item.work_date} (${item.time_range})</span>
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-semibold">
              <span class="w-1.5 h-1.5 rounded-full bg-teal-600"></span>
              From SamaTracker${item.extracted_count > 0 ? ` · ${item.extracted_count} ${item.extracted_count === 1 ? 'Partner' : 'Partners'}` : ''}
            </span>
          </div>
        </div>
        <p class="text-[11px] text-slate-600 whitespace-pre-line line-clamp-3">${item.task_description || ''}</p>
        ${item.messages_sent > 0 || item.replies_received > 0 ? `
          <div class="text-[10px] text-slate-500 flex items-center space-x-3 pt-1">
            <span>Sent: <strong>${item.messages_sent}</strong></span>
            <span>Replies: <strong>${item.replies_received}</strong></span>
            <span>Positive: <strong class="text-emerald-700">${item.positive_replies}</strong></span>
            <span>Meetings: <strong class="text-teal-700">${item.meetings_booked}</strong></span>
          </div>
        ` : ''}
      </div>
    `).join('');
  },

  // Outreach Modal
  openOutreachModal(contactOrDealId) {
    document.getElementById('modal-outreach').classList.remove('hidden');
  },
  closeOutreachModal() {
    document.getElementById('modal-outreach').classList.add('hidden');
  },
  setOutreachChannel(ch) {
    this.outreachSelectedChannel = ch;
    document.querySelectorAll('.channel-btn').forEach(btn => {
      if (btn.dataset.ch === ch) {
        btn.className = 'channel-btn py-2 rounded-lg border font-semibold text-center bg-teal-600 text-white';
      } else {
        btn.className = 'channel-btn py-2 rounded-lg border font-semibold text-center hover:bg-slate-50';
      }
    });
  },
  async saveOutreach() {
    const channel = this.outreachSelectedChannel || 'Email';
    const outcome = document.getElementById('outreach-outcome').value;
    const note = document.getElementById('outreach-note').value || `Outreach via ${channel}`;
    const autoCadence = document.getElementById('outreach-autocadence').checked;

    await API.logTouchpoint({
      channel,
      direction: document.getElementById('outreach-direction').value,
      outcome,
      note,
      user_id: this.currentUser.id,
      contact_id: this.contacts[0]?.id,
      auto_followup: autoCadence
    });

    this.closeOutreachModal();
    await this.refreshData();
    this.showToast(`Outreach logged via ${channel}!`);
  },

  // Quick Creates
  quickCreate(type) {
    this.toggleQuickCreate(false);
    if (type === 'deal') {
      this.openAddDealModal();
    } else if (type === 'contact') {
      this.openAddContactModal();
    }
  },

  // Modals: Add Deal
  isNewOrgMode: false,
  isNewContactMode: false,
  toggleNewOrgInput() {
    this.isNewOrgMode = !this.isNewOrgMode;
    const selBox = document.getElementById('org-select-container');
    const custBox = document.getElementById('org-custom-container');
    const btn = document.getElementById('toggle-new-org-btn');
    if (this.isNewOrgMode) {
      selBox?.classList.add('hidden');
      custBox?.classList.remove('hidden');
      if (btn) btn.textContent = '← Select Existing';
      document.getElementById('add-deal-company-custom')?.focus();
      // If adding a new org, also enable new contact input if not already enabled
      if (!this.isNewContactMode) {
        this.toggleNewContactInput();
      }
    } else {
      selBox?.classList.remove('hidden');
      custBox?.classList.add('hidden');
      if (btn) btn.textContent = '+ New Org';
    }
  },

  toggleNewContactInput() {
    this.isNewContactMode = !this.isNewContactMode;
    const selBox = document.getElementById('ct-select-container');
    const custBox = document.getElementById('ct-custom-container');
    const btn = document.getElementById('toggle-new-ct-btn');
    if (this.isNewContactMode) {
      selBox?.classList.add('hidden');
      custBox?.classList.remove('hidden');
      if (btn) btn.innerHTML = '<span>← Select Existing</span>';
      document.getElementById('add-deal-contact-custom')?.focus();
    } else {
      selBox?.classList.remove('hidden');
      custBox?.classList.add('hidden');
      if (btn) btn.innerHTML = '<span>+ New Contact</span>';
    }
  },

  onOrgSelected(companyId) {
    const ctSelect = document.getElementById('add-deal-contact');
    if (!ctSelect) return;
    if (!companyId) {
      ctSelect.innerHTML = `<option value="">-- None / Select Contact --</option>` + 
        this.contacts.map(c => `<option value="${c.id}">${this.formatContactName(c)} (${this.getCompany(c.company_id).name})</option>`).join('');
      return;
    }

    const orgContacts = this.contacts.filter(c => c.company_id === companyId);
    if (orgContacts.length > 0) {
      ctSelect.innerHTML = orgContacts.map(c => `<option value="${c.id}">${this.formatContactName(c)} (${c.title || 'Lead'})</option>`).join('') +
        `<option value="">-- Or Select Another Contact --</option>` +
        this.contacts.filter(c => c.company_id !== companyId).map(c => `<option value="${c.id}">${this.formatContactName(c)} (${this.getCompany(c.company_id).name})</option>`).join('');
    } else {
      ctSelect.innerHTML = `<option value="">-- No existing contacts for this org --</option>` +
        this.contacts.map(c => `<option value="${c.id}">${this.formatContactName(c)} (${this.getCompany(c.company_id).name})</option>`).join('');
    }
  },

  openAddDealModal(preselectedStageId) {
    const modal = document.getElementById('modal-add-deal');
    if (!modal) return;

    // Reset inputs
    this.isNewOrgMode = false;
    this.isNewContactMode = false;
    document.getElementById('org-select-container')?.classList.remove('hidden');
    document.getElementById('org-custom-container')?.classList.add('hidden');
    const toggleBtn = document.getElementById('toggle-new-org-btn');
    if (toggleBtn) toggleBtn.textContent = '+ New Org';

    document.getElementById('ct-select-container')?.classList.remove('hidden');
    document.getElementById('ct-custom-container')?.classList.add('hidden');
    const toggleCtBtn = document.getElementById('toggle-new-ct-btn');
    if (toggleCtBtn) toggleCtBtn.textContent = '+ New Contact';

    const customInput = document.getElementById('add-deal-company-custom');
    if (customInput) customInput.value = '';

    const customCtInput = document.getElementById('add-deal-contact-custom');
    if (customCtInput) customCtInput.value = '';

    document.getElementById('add-deal-title').value = '';
    document.getElementById('add-deal-closing').value = '2026-12-15';
    const dtEl = document.getElementById('add-deal-donation-type');
    if (dtEl) dtEl.value = 'CSR Funds';
    const amtEl = document.getElementById('add-deal-amount');
    if (amtEl) amtEl.value = '';
    const notesEl = document.getElementById('add-deal-conversation-notes');
    if (notesEl) notesEl.value = '';

    // Populate Company dropdown
    const compSelect = document.getElementById('add-deal-company');
    if (compSelect) {
      compSelect.innerHTML = `<option value="">-- None / Select Account --</option>` + 
        this.companies.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    }

    // Populate Contact dropdown
    const ctSelect = document.getElementById('add-deal-contact');
    if (ctSelect) {
      ctSelect.innerHTML = `<option value="">-- None / Select Contact --</option>` + 
        this.contacts.map(c => `<option value="${c.id}">${this.formatContactName(c)} (${this.getCompany(c.company_id).name})</option>`).join('');
    }

    // Populate Owner dropdown based on role
    const ownerSelect = document.getElementById('add-deal-owner');
    if (ownerSelect) {
      if (this.currentUser && this.currentUser.role === 'Member') {
        ownerSelect.innerHTML = `<option value="${this.currentUser.id}" selected>${this.currentUser.name} (Assigned to you)</option>`;
        ownerSelect.disabled = true;
      } else {
        ownerSelect.disabled = false;
        ownerSelect.innerHTML = this.users.map(u => 
          `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u_admin') ? 'selected' : ''}>${u.name} (${u.role})</option>`
        ).join('');
      }
    }

    // Pipeline & Stage
    let currentPipe = this.activePipelineId;
    if (!currentPipe || currentPipe === 'master') currentPipe = 'corporate';
    const pipeInput = document.getElementById('add-deal-pipeline');
    if (pipeInput) pipeInput.value = currentPipe;
    this.updateAddDealStages(currentPipe, preselectedStageId);

    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('add-deal-title')?.focus(), 50);
  },

  closeAddDealModal() {
    document.getElementById('modal-add-deal')?.classList.add('hidden');
  },

  updateAddDealStages(pipelineId, preselectedStageId) {
    const stageSelect = document.getElementById('add-deal-stage');
    if (!stageSelect) return;
    const stages = this.stages.filter(s => s.pipeline_id === pipelineId && s.stage_type !== 'lost');
    stageSelect.innerHTML = stages.map(s => `
      <option value="${s.id}" ${s.id === preselectedStageId ? 'selected' : ''}>${s.name} (${s.probability}%)</option>
    `).join('');
  },

  async submitAddDeal() {
    const title = document.getElementById('add-deal-title').value.trim();
    if (!title) {
      this.showToast('Please enter an initiative title', null, true);
      return;
    }

    let companyId = null;
    if (this.isNewOrgMode) {
      const customName = document.getElementById('add-deal-company-custom')?.value.trim();
      if (!customName) {
        this.showToast('Please enter the partner organization name', null, true);
        return;
      }
      companyId = customName;
    } else {
      companyId = document.getElementById('add-deal-company')?.value || null;
    }

    let contactId = null;
    if (this.isNewContactMode) {
      const customContactName = document.getElementById('add-deal-contact-custom')?.value.trim();
      if (customContactName) {
        contactId = customContactName;
      }
    } else {
      contactId = document.getElementById('add-deal-contact')?.value || null;
    }

    const pipelineId = document.getElementById('add-deal-pipeline')?.value || 'corporate';
    const stageId = document.getElementById('add-deal-stage')?.value;
    const programArea = document.getElementById('add-deal-program-area')?.value || 'General Outreach';
    const closingDate = document.getElementById('add-deal-closing')?.value || '2026-12-15';
    const ownerId = (this.currentUser && this.currentUser.role === 'Member') 
      ? this.currentUser.id 
      : (document.getElementById('add-deal-owner')?.value || this.currentUser?.id || 'u_admin');
    const source = document.getElementById('add-deal-source')?.value || 'Outreach';

    const donationType = document.getElementById('add-deal-donation-type')?.value || 'CSR Funds';
    const amountVal = parseFloat(document.getElementById('add-deal-amount')?.value) || 0;
    const conversationNotes = document.getElementById('add-deal-conversation-notes')?.value?.trim() || null;

    const stageObj = this.getStage(stageId);

    try {
      await API.createDeal({
        title,
        company_id: companyId,
        contact_id: contactId,
        pipeline_id: pipelineId,
        stage_id: stageId,
        amount: amountVal,
        currency: '₹',
        donation_type: donationType,
        conversation_notes: conversationNotes,
        probability: stageObj.probability || 10,
        closing_date: closingDate,
        owner_id: ownerId,
        source,
        tags: [programArea]
      });
      this.closeAddDealModal();
      await this.refreshData();
      this.showToast(`Created initiative "${title}"`);
    } catch (e) {
      this.showToast(`Failed to create initiative: ${e.message}`, null, true);
    }
  },

  // Modals: Add Contact
  openAddContactModal() {
    const modal = document.getElementById('modal-add-contact');
    if (!modal) return;

    // Reset inputs
    document.getElementById('add-contact-first').value = '';
    document.getElementById('add-contact-last').value = '';
    document.getElementById('add-contact-title').value = '';
    document.getElementById('add-contact-company-name').value = '';
    document.getElementById('add-contact-email').value = '';
    document.getElementById('add-contact-phone').value = '';
    document.getElementById('add-contact-linkedin').value = '';

    const parseBox = document.getElementById('ai-contact-parse-box');
    if (parseBox) parseBox.classList.add('hidden');
    const caret = document.getElementById('ai-parse-caret');
    if (caret) caret.textContent = '▼';
    const rawInput = document.getElementById('ai-contact-raw-input');
    if (rawInput) rawInput.value = '';

    // Populate Owner dropdown based on role
    const ownerSelect = document.getElementById('add-contact-owner');
    if (ownerSelect) {
      if (this.currentUser && this.currentUser.role === 'Member') {
        ownerSelect.innerHTML = `<option value="${this.currentUser.id}" selected>${this.currentUser.name} (Assigned to you)</option>`;
        ownerSelect.disabled = true;
      } else {
        ownerSelect.disabled = false;
        ownerSelect.innerHTML = this.users.map(u => 
          `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u_admin') ? 'selected' : ''}>${u.name} (${u.role})</option>`
        ).join('');
      }
    }

    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('add-contact-first')?.focus(), 50);
  },

  closeAddContactModal() {
    document.getElementById('modal-add-contact')?.classList.add('hidden');
  },

  async submitAddContact() {
    const firstName = document.getElementById('add-contact-first').value.trim();
    const lastName = document.getElementById('add-contact-last').value.trim();
    const email = document.getElementById('add-contact-email').value.trim();
    if (!firstName || !lastName || !email) {
      this.showToast('First Name, Last Name, and Email are required', null, true);
      return;
    }
    const title = document.getElementById('add-contact-title').value.trim();
    const companyName = document.getElementById('add-contact-company-name').value.trim();
    const phone = document.getElementById('add-contact-phone').value.trim();
    const linkedin = document.getElementById('add-contact-linkedin').value.trim();
    const source = document.getElementById('add-contact-source').value;
    const ownerId = document.getElementById('add-contact-owner').value;

    try {
      await API.createContact({
        first_name: firstName,
        last_name: lastName,
        email,
        phone,
        linkedin,
        title,
        company_id: companyName || null,
        source,
        owner_id: ownerId,
        status: 'New Lead',
        tags: ['Outreach-Prospect']
      });
      this.closeAddContactModal();
      await this.refreshData();
      this.showToast(`Added contact "${firstName} ${lastName}"`);
    } catch (e) {
      this.showToast(`Failed to add contact: ${e.message}`, null, true);
    }
  },

  // AI Contact Auto-Fill
  toggleAiContactParseBox() {
    const box = document.getElementById('ai-contact-parse-box');
    const caret = document.getElementById('ai-parse-caret');
    if (!box) return;
    const isHidden = box.classList.contains('hidden');
    box.classList.toggle('hidden', !isHidden);
    if (caret) caret.textContent = isHidden ? '▲' : '▼';
    if (isHidden) {
      setTimeout(() => document.getElementById('ai-contact-raw-input')?.focus(), 50);
    }
  },

  async runAiParseContact() {
    const input = document.getElementById('ai-contact-raw-input');
    const rawText = input ? input.value.trim() : '';
    if (!rawText) {
      this.showToast('Please paste contact text or email signature first', null, true);
      return;
    }

    const btn = document.getElementById('btn-run-ai-parse');
    const originalText = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="animate-spin mr-1">↻</span> Extracting...`;
    }

    try {
      const data = await API.aiParseContact(rawText);
      if (data) {
        if (data.first_name) document.getElementById('add-contact-first').value = data.first_name;
        if (data.last_name !== undefined) document.getElementById('add-contact-last').value = data.last_name;
        if (data.title) document.getElementById('add-contact-title').value = data.title;
        if (data.company_name) document.getElementById('add-contact-company-name').value = data.company_name;
        if (data.email) document.getElementById('add-contact-email').value = data.email;
        if (data.phone) document.getElementById('add-contact-phone').value = data.phone;
        if (data.linkedin) document.getElementById('add-contact-linkedin').value = data.linkedin;
        this.showToast(`✨ AI extracted details for ${data.first_name || 'Contact'}!`);
      }
    } catch (e) {
      this.showToast(`AI auto-fill error: ${e.message}`, null, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    }
  },

  // Stage Management (Admin)
  toggleStageMenu(event, stageId) {
    if (event) event.stopPropagation();
    document.querySelectorAll('.stage-menu-dropdown').forEach(el => {
      if (el.id !== `stage-menu-${stageId}`) el.classList.add('hidden');
    });
    const m = document.getElementById(`stage-menu-${stageId}`);
    if (m) m.classList.toggle('hidden');
  },

  openAddStageModal(preselectedPipelineId) {
    const modal = document.getElementById('modal-stage');
    if (!modal) return;
    document.getElementById('modal-stage-title').textContent = 'Add New Pipeline Stage';
    document.getElementById('modal-stage-subtitle').textContent = 'Define a new step or column in the outreach pipeline';
    document.getElementById('stage-modal-id').value = '';
    document.getElementById('stage-modal-name').value = '';
    document.getElementById('stage-modal-pipeline').value = preselectedPipelineId || (this.activePipelineId === 'master' ? 'corporate' : this.activePipelineId);
    document.getElementById('stage-modal-pipeline').disabled = false;
    document.getElementById('stage-modal-color').value = '#0ea5e9';
    document.getElementById('stage-modal-color-preview').textContent = '#0ea5e9';
    document.getElementById('stage-modal-probability').value = 50;
    document.getElementById('stage-modal-type').value = 'open';
    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('stage-modal-name')?.focus(), 50);
  },

  openEditStageModal(stageId) {
    const stage = this.stages.find(s => s.id === stageId);
    if (!stage) return;
    const modal = document.getElementById('modal-stage');
    if (!modal) return;
    document.getElementById('modal-stage-title').textContent = 'Edit Pipeline Stage';
    document.getElementById('modal-stage-subtitle').textContent = `Update settings for ${stage.name}`;
    document.getElementById('stage-modal-id').value = stage.id;
    document.getElementById('stage-modal-name').value = stage.name;
    document.getElementById('stage-modal-pipeline').value = stage.pipeline_id;
    document.getElementById('stage-modal-pipeline').disabled = true;
    document.getElementById('stage-modal-color').value = stage.color || '#0ea5e9';
    document.getElementById('stage-modal-color-preview').textContent = stage.color || '#0ea5e9';
    document.getElementById('stage-modal-probability').value = stage.probability || 0;
    document.getElementById('stage-modal-type').value = stage.stage_type || 'open';
    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('stage-modal-name')?.focus(), 50);
  },

  closeStageModal() {
    document.getElementById('modal-stage')?.classList.add('hidden');
  },

  async submitStageModal() {
    const stageId = document.getElementById('stage-modal-id').value;
    const name = document.getElementById('stage-modal-name').value.trim();
    if (!name) {
      this.showToast('Please provide a stage name', null, true);
      return;
    }
    const color = document.getElementById('stage-modal-color').value;
    const probability = parseInt(document.getElementById('stage-modal-probability').value, 10) || 0;
    const stageType = document.getElementById('stage-modal-type').value;
    const pipelineId = document.getElementById('stage-modal-pipeline').value;

    const btn = document.getElementById('btn-save-stage');
    if (btn) btn.disabled = true;

    try {
      if (stageId) {
        await API.updateStage(stageId, {
          name,
          color,
          probability,
          stage_type: stageType
        });
        this.showToast(`Updated stage "${name}"`);
      } else {
        await API.createStage({
          pipeline_id: pipelineId,
          name,
          color,
          probability,
          stage_type: stageType
        });
        this.showToast(`Added stage "${name}"!`);
      }

      this.closeStageModal();
      await this.refreshData();
    } catch (e) {
      this.showToast(`Stage operation failed: ${e.message}`, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async deleteStage(stageId) {
    const stage = this.stages.find(s => s.id === stageId);
    if (!stage) return;
    if (!confirm(`Are you sure you want to delete the stage "${stage.name}"?`)) return;

    try {
      await API.deleteStage(stageId);
      this.showToast(`Deleted stage "${stage.name}"`);
      await this.refreshData();
    } catch (e) {
      this.showToast(`Could not delete stage: ${e.message}`, null, true);
    }
  },

  // Program Management (Admin)
  openAddProgramModal() {
    const modal = document.getElementById('modal-program');
    if (!modal) return;
    document.getElementById('add-program-name').value = '';
    document.getElementById('add-program-desc').value = '';
    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('add-program-name')?.focus(), 50);
  },

  closeProgramModal() {
    document.getElementById('modal-program')?.classList.add('hidden');
  },

  async submitProgramModal() {
    const name = document.getElementById('add-program-name').value.trim();
    if (!name) {
      this.showToast('Please enter a program name', null, true);
      return;
    }
    const track = document.getElementById('add-program-track').value;
    const desc = document.getElementById('add-program-desc').value.trim();

    const btn = document.getElementById('btn-save-program');
    if (btn) btn.disabled = true;

    try {
      await API.createProduct({
        name,
        track,
        description: desc
      });
      this.closeProgramModal();
      await this.refreshData();
      this.showToast(`Added program "${name}"!`);
    } catch (e) {
      this.showToast(`Failed to add program: ${e.message}`, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async deleteProgram(id) {
    if (!confirm('Are you sure you want to delete this program track?')) return;
    try {
      await API.deleteProduct(id);
      this.showToast('Program deleted');
      await this.refreshData();
    } catch (e) {
      this.showToast(`Error deleting program: ${e.message}`, null, true);
    }
  },

  // Task / Activities Management
  openAddTaskModal(preselectedDealId) {
    const modal = document.getElementById('modal-add-task');
    if (!modal) return;
    document.getElementById('add-task-subject').value = '';
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    document.getElementById('add-task-due').value = tomorrow.toISOString().slice(0, 10);
    document.getElementById('add-task-priority').value = 'Medium';

    const dealSelect = document.getElementById('add-task-deal');
    if (dealSelect) {
      dealSelect.innerHTML = `<option value="">-- None / General Follow-up --</option>` +
        this.deals.map(d => `<option value="${d.id}" ${d.id === preselectedDealId ? 'selected' : ''}>${d.title} (${this.getCompany(d.company_id).name})</option>`).join('');
    }

    const ownerSelect = document.getElementById('add-task-owner');
    if (ownerSelect) {
      if (this.currentUser && this.currentUser.role === 'Member') {
        ownerSelect.innerHTML = `<option value="${this.currentUser.id}" selected>${this.currentUser.name} (Assigned to you)</option>`;
        ownerSelect.disabled = true;
      } else {
        ownerSelect.disabled = false;
        ownerSelect.innerHTML = this.users.map(u => `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u_admin') ? 'selected' : ''}>${u.name} (${u.role})</option>`).join('');
      }
    }

    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('add-task-subject')?.focus(), 50);
  },

  closeAddTaskModal() {
    document.getElementById('modal-add-task')?.classList.add('hidden');
  },

  async submitAddTask() {
    const subject = document.getElementById('add-task-subject').value.trim();
    const dueAt = document.getElementById('add-task-due').value;
    if (!subject || !dueAt) {
      this.showToast('Please provide subject and due date', null, true);
      return;
    }
    const priority = document.getElementById('add-task-priority').value;
    const dealId = document.getElementById('add-task-deal').value || null;
    const ownerId = document.getElementById('add-task-owner').value;

    const btn = document.getElementById('btn-save-task');
    if (btn) btn.disabled = true;

    try {
      await API.createTask({
        subject,
        due_at: dueAt,
        priority,
        status: 'Pending',
        owner_id: ownerId,
        related_type: 'deal',
        related_id: dealId || ''
      });
      this.closeAddTaskModal();
      await this.refreshData();
      this.showToast(`Scheduled task "${subject}"`);
    } catch (e) {
      this.showToast(`Error creating task: ${e.message}`, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async deleteTask(taskId) {
    if (!confirm('Are you sure you want to delete this task?')) return;
    try {
      await API.deleteTask(taskId);
      this.showToast('Task deleted');
      await this.refreshData();
    } catch (e) {
      this.showToast(`Could not delete task: ${e.message}`, null, true);
    }
  },

  // Company / Partner Management
  openAddCompanyModal() {
    const modal = document.getElementById('modal-add-company');
    if (!modal) return;
    document.getElementById('add-company-name').value = '';
    document.getElementById('add-company-location').value = '';
    document.getElementById('add-company-website').value = '';
    document.getElementById('add-company-industry').value = 'Corporate CSR';

    const ownerSelect = document.getElementById('add-company-owner');
    if (ownerSelect) {
      if (this.currentUser && this.currentUser.role === 'Member') {
        ownerSelect.innerHTML = `<option value="${this.currentUser.id}" selected>${this.currentUser.name} (Assigned to you)</option>`;
        ownerSelect.disabled = true;
      } else {
        ownerSelect.disabled = false;
        ownerSelect.innerHTML = this.users.map(u => `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u_admin') ? 'selected' : ''}>${u.name} (${u.role})</option>`).join('');
      }
    }

    modal.classList.remove('hidden');
    setTimeout(() => document.getElementById('add-company-name')?.focus(), 50);
  },

  closeAddCompanyModal() {
    document.getElementById('modal-add-company')?.classList.add('hidden');
  },

  async submitAddCompany() {
    const name = document.getElementById('add-company-name').value.trim();
    if (!name) {
      this.showToast('Please enter organization name', null, true);
      return;
    }
    const industry = document.getElementById('add-company-industry').value;
    const location = document.getElementById('add-company-location').value.trim();
    const website = document.getElementById('add-company-website').value.trim();
    const ownerId = document.getElementById('add-company-owner').value;

    const btn = document.getElementById('btn-save-company');
    if (btn) btn.disabled = true;

    try {
      await API.createCompany({
        name,
        industry,
        location,
        website,
        owner_id: ownerId,
        tags: [industry]
      });
      this.closeAddCompanyModal();
      await this.refreshData();
      this.showToast(`Added partner organization "${name}"`);
    } catch (e) {
      this.showToast(`Error adding organization: ${e.message}`, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async deleteCompany(companyId) {
    const comp = this.companies.find(c => c.id === companyId);
    if (!comp) return;
    if (!confirm(`Are you sure you want to delete "${comp.name}"?`)) return;

    try {
      await API.deleteCompany(companyId);
      this.showToast(`Deleted organization "${comp.name}"`);
      await this.refreshData();
    } catch (e) {
      this.showToast(`Could not delete organization: ${e.message}`, null, true);
    }
  },

  openTrackerSyncModal(dealId = null) {
    const modal = document.getElementById('modal-tracker-sync');
    if (!modal) return;
    const dealSelect = document.getElementById('tracker-ingest-deal');
    if (dealSelect) {
      dealSelect.innerHTML = `<option value="">+ Auto-Create New Initiative</option>` +
        this.deals.map(d => `<option value="${d.id}" ${dealId === d.id ? 'selected' : ''}>${d.title}</option>`).join('');
    }
    const txt = document.getElementById('tracker-ingest-text');
    if (txt) txt.value = '';
    modal.classList.remove('hidden');
    if (txt) txt.focus();
  },

  closeTrackerSyncModal() {
    const modal = document.getElementById('modal-tracker-sync');
    if (modal) modal.classList.add('hidden');
  },

  async submitTrackerIngest() {
    const textEl = document.getElementById('tracker-ingest-text');
    const sourceEl = document.getElementById('tracker-ingest-source');
    const dealEl = document.getElementById('tracker-ingest-deal');
    const btn = document.getElementById('btn-submit-tracker-ingest');

    const text = textEl ? textEl.value.trim() : '';
    if (!text) {
      this.showToast('Please enter or paste conversation text', null, true);
      return;
    }

    const originalBtn = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `Parsing with AI...`;
    }

    try {
      const res = await fetch('/api/integrations/ai-conversation-ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raw_text: text,
          source: sourceEl ? sourceEl.value : 'Tracker Slot',
          deal_id: dealEl ? dealEl.value || null : null,
          owner_email: this.currentUser ? this.currentUser.email : null
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to ingest tracker context');
      }

      const data = await res.json();
      this.closeTrackerSyncModal();
      this.showToast(data.message || 'Successfully fed conversation into CRM!');

      // Reload state
      await this.init();
      if (data.deal_id) {
        this.navigate('pipelines');
      }
    } catch (e) {
      this.showToast(`Tracker feed error: ${e.message}`, null, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalBtn;
      }
    }
  },

  openCmdK() {
    document.getElementById('modal-cmdk').classList.remove('hidden');
    document.getElementById('cmdk-input').focus();
  },
  closeCmdK() {
    document.getElementById('modal-cmdk').classList.add('hidden');
  },
  onCmdKInput(val) {
    const q = val.toLowerCase().trim();
    const resultsEl = document.getElementById('cmdk-results');
    if (!q) {
      resultsEl.innerHTML = `<div class="py-6 text-center text-slate-400">Search across initiatives, contacts, partner organizations...</div>`;
      return;
    }
    const matches = [];
    this.deals.forEach(d => {
      if (d.title.toLowerCase().includes(q)) {
        matches.push({ type: 'Initiative', title: d.title, sub: (d.tags && d.tags[0]) || 'Outreach', action: () => { App.closeCmdK(); App.openRecordDetail(d.id); } });
      }
    });
    this.contacts.forEach(c => {
      const name = this.formatContactName(c);
      if (name.toLowerCase().includes(q) || (c.email && c.email.toLowerCase().includes(q))) {
        matches.push({ type: 'Contact', title: name, sub: c.email || '', action: () => { App.closeCmdK(); App.navigate('contacts'); } });
      }
    });

    resultsEl.innerHTML = matches.map((m, idx) => `
      <button onclick="App.runCmdAction(${idx})" class="w-full text-left p-2.5 hover:bg-teal-50 rounded-xl flex items-center justify-between transition">
        <div>
          <div class="font-semibold text-slate-800">${m.title}</div>
          <div class="text-[11px] text-slate-400">${m.sub}</div>
        </div>
        <span class="text-[10px] font-bold uppercase bg-slate-100 px-2 py-0.5 rounded text-slate-500">${m.type}</span>
      </button>
    `).join('');
    this._cmdMatches = matches;
  },
  runCmdAction(idx) {
    if (this._cmdMatches && this._cmdMatches[idx]) {
      this._cmdMatches[idx].action();
    }
  },

  setupKeyboard() {
    document.addEventListener('click', () => {
      document.querySelectorAll('.stage-menu-dropdown').forEach(el => el.classList.add('hidden'));
    });

    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.openCmdK();
      } else if (e.key === 'Escape') {
        this.closeCmdK();
        this.closeRecordDetail();
        this.closeAddDealModal();
        this.closeAddContactModal();
        this.closeAddTaskModal();
        this.closeAddCompanyModal();
        this.closeStageModal();
        this.closeProgramModal();
        this.closeWonModal();
        this.closeLostModal();
        this.closeOutreachModal();
        this.toggleUserMenu(false);
        this.toggleNotifications(false);
        this.toggleQuickCreate(false);
        document.querySelectorAll('.stage-menu-dropdown').forEach(el => el.classList.add('hidden'));
      }
    });
  },

  showToast(msg, undoFn, isError = false) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `${isError ? 'bg-red-800' : 'bg-slate-900'} text-white px-4 py-2.5 rounded-xl shadow-xl flex items-center space-x-3 text-xs border border-slate-700`;
    el.innerHTML = `<span>${msg}</span>`;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }
};

document.addEventListener('DOMContentLoaded', () => App.init());
