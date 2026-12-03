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
      const [users, pipelinesData, deals, allDeals, contacts, companies, tasks, products, emails, emailAccount] = await Promise.all([
        API.getUsers(),
        API.getPipelines(),
        API.getDeals(this.activePipelineId, this.filterOwner),
        API.getDeals('master', 'all'),
        API.getContacts(),
        API.getCompanies(),
        API.getTasks(),
        API.getProducts().catch(() => []),
        API.getEmails({ limit: 150 }).catch(() => []),
        API.getEmailAccount().catch(() => ({ connected: false }))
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
      this.emails = emails || [];
      this.emailAccount = emailAccount || { connected: false };

      this.renderUser();
      this.renderNotifications();
      this.renderBoard();
      this.renderHome();
      this.renderContacts();
      this.renderCompanies();
      this.renderProducts();
      this.renderActivities();
      this.renderEmailsView();
      this.renderReports();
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
        emails: 'Inbox & Emails',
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
    if (module === 'emails') this.renderEmailsView();
    if (module === 'reports') this.renderReports();
  },

  getUser(id) {
    if (!id) return { name: 'To Confirm', isUnassigned: true };
    return this.users.find(u => u.id === id) || { name: 'To Confirm', isUnassigned: true };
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
    if (!owner || owner.isUnassigned || owner.name === 'To Confirm') {
      return `<span title="Owner: To Confirm" class="${sizeClass} rounded-full bg-slate-200 text-slate-600 font-bold inline-flex items-center justify-center shrink-0 shadow-2xs ring-2 ring-white select-none">?</span>`;
    }
    const name = owner.name || 'Sama';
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

    // 2. Dynamic Contribution Types with live counts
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
    const s = (sourceStr || '').toLowerCase();
    return s.includes('google sheet') || s.includes('samatracker');
  },

  getSourceBadgeHtml(sourceStr) {
    if (this.isFromTracker(sourceStr)) {
      return `<span class="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 whitespace-nowrap" title="${sourceStr}"><span class="w-1.5 h-1.5 rounded-full bg-teal-600"></span>Sheet Sync</span>`;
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

        return `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3 font-semibold text-slate-900 cursor-pointer hover:text-teal-600" onclick="App.openRecordDetail('${d.id}')">
              <div>${d.title}</div>
              <div class="text-[10px] text-slate-400 font-normal">${pipeLabel}</div>
            </td>
            <td class="py-2.5 px-3 text-slate-600">${comp.name} • ${this.formatContactName(ct)}</td>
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

  // Record Detail Slide-Over (Unified for Initiative, Partner Org, Contact)
  async openRecordDetail(dealId) {
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const deal = dealsPool.find(d => d.id === dealId);
    if (!deal) return;

    this.activeRecordType = 'deal';
    this.activeRecordId = dealId;

    const comp = this.getCompany(deal.company_id);
    const ct = this.getContact(deal.contact_id);

    document.getElementById('slideover-title').textContent = deal.title;
    document.getElementById('slideover-title-sub').textContent = `Initiative • ${comp.name}`;
    const dtLabel = deal.donation_type ? ` • ${deal.donation_type}` : '';
    const amtLabel = (deal.amount && deal.amount > 0) ? ` • ₹${Number(deal.amount).toLocaleString('en-IN')}` : '';
    document.getElementById('slideover-meta').textContent = `${comp.name} • ${this.formatContactName(ct)} (${ct.title || 'Lead'})${dtLabel}${amtLabel}`;
    document.getElementById('slideover-amount').textContent = deal.donation_type || (deal.tags && deal.tags[0]) || 'Outreach Lead';
    document.getElementById('slideover-closing').textContent = `Target: ${deal.closing_date || 'Ongoing'}`;

    const actionsEl = document.getElementById('slideover-actions');
    if (actionsEl) {
      actionsEl.innerHTML = `
        <button onclick="App.openComposeEmailModal({ dealId: '${deal.id}', companyId: '${deal.company_id || ''}', contactId: '${deal.contact_id || ''}', toEmail: '${ct.email || ''}' })" class="px-2.5 py-1 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg text-[11px] transition">+ Send Email</button>
        <button onclick="App.openAddDocumentModal({ dealId: '${deal.id}', companyId: '${deal.company_id || ''}', contactId: '${deal.contact_id || ''}' })" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-[11px] transition">+ Share Doc / Link</button>
        ${comp.id ? `<button onclick="App.openCompanyDetail('${comp.id}')" class="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold rounded-lg text-[11px] transition">View Org: ${comp.name}</button>` : ''}
        ${ct.id ? `<button onclick="App.openContactDetail('${ct.id}')" class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold rounded-lg text-[11px] transition">View Contact</button>` : ''}
      `;
    }

    // Chevrons
    const pStages = this.stages.filter(s => s.pipeline_id === deal.pipeline_id).sort((a,b) => a.stage_order - b.stage_order);
    const chevronsBar = document.getElementById('slideover-chevrons');
    chevronsBar.classList.remove('hidden');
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

  async openCompanyDetail(companyId) {
    const comp = this.companies.find(c => c.id === companyId);
    if (!comp) return;

    this.activeRecordType = 'company';
    this.activeRecordId = companyId;

    const owner = this.getUser(comp.owner_id);
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const lDeals = dealsPool.filter(d => d.company_id === comp.id);
    const lContacts = (this.contacts || []).filter(c => c.company_id === comp.id);

    document.getElementById('slideover-title').textContent = comp.name;
    document.getElementById('slideover-title-sub').textContent = 'Partner Organization Profile';
    document.getElementById('slideover-meta').textContent = `${comp.industry || 'Partner'} • ${comp.location || 'Location not set'} • ${lContacts.length} Contacts • ${lDeals.length} Initiatives`;
    document.getElementById('slideover-amount').textContent = `Lead: ${owner.name}`;
    document.getElementById('slideover-closing').textContent = comp.website ? comp.website.replace(/^https?:\/\//, '') : 'No website linked';

    const chevronsBar = document.getElementById('slideover-chevrons');
    if (chevronsBar) {
      chevronsBar.innerHTML = '';
      chevronsBar.classList.add('hidden');
    }

    const actionsEl = document.getElementById('slideover-actions');
    if (actionsEl) {
      const firstEmail = (lContacts.find(c => c.email) || {}).email || '';
      actionsEl.innerHTML = `
        <button onclick="App.openComposeEmailModal({ companyId: '${comp.id}', toEmail: '${firstEmail}' })" class="px-2.5 py-1 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg text-[11px] transition">+ Send Email</button>
        <button onclick="App.openAddDocumentModal({ companyId: '${comp.id}' })" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-[11px] transition">+ Share Doc / Link</button>
        <button onclick="App.openAddDealModal()" class="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold rounded-lg text-[11px] transition">+ Add Initiative</button>
        <button onclick="App.openAddContactModal()" class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold rounded-lg text-[11px] transition">+ Add Contact</button>
      `;
    }

    this.setRecordTab('timeline');
    document.getElementById('slideover-backdrop').classList.remove('hidden');
  },

  async openContactDetail(contactId) {
    const ct = this.contacts.find(c => c.id === contactId);
    if (!ct) return;

    this.activeRecordType = 'contact';
    this.activeRecordId = contactId;

    const comp = this.getCompany(ct.company_id);
    const owner = this.getUser(ct.owner_id);
    const fullName = this.formatContactName(ct);

    document.getElementById('slideover-title').textContent = fullName;
    document.getElementById('slideover-title-sub').textContent = `Stakeholder Contact • ${comp.name}`;
    document.getElementById('slideover-meta').textContent = `${comp.name}${ct.title ? ' • ' + ct.title : ''}${ct.email ? ' • ' + ct.email : ''}${ct.phone ? ' • ' + ct.phone : ''}`;
    document.getElementById('slideover-amount').textContent = ct.status || 'Active Lead';
    document.getElementById('slideover-closing').textContent = `Owner: ${owner.name}`;

    const chevronsBar = document.getElementById('slideover-chevrons');
    if (chevronsBar) {
      chevronsBar.innerHTML = '';
      chevronsBar.classList.add('hidden');
    }

    const actionsEl = document.getElementById('slideover-actions');
    if (actionsEl) {
      actionsEl.innerHTML = `
        <button onclick="App.openComposeEmailModal({ contactId: '${ct.id}', companyId: '${ct.company_id || ''}', toEmail: '${ct.email || ''}' })" class="px-2.5 py-1 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg text-[11px] transition">+ Send Email</button>
        <button onclick="App.openAddDocumentModal({ contactId: '${ct.id}', companyId: '${ct.company_id || ''}' })" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-[11px] transition">+ Share Doc / Link</button>
        <button onclick="App.openOutreachModal('${ct.id}')" class="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 font-semibold rounded-lg text-[11px] transition">+ Log Outreach</button>
        ${ct.company_id ? `<button onclick="App.openCompanyDetail('${ct.company_id}')" class="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold rounded-lg text-[11px] transition">View Org: ${comp.name}</button>` : ''}
      `;
    }

    this.setRecordTab('timeline');
    document.getElementById('slideover-backdrop').classList.remove('hidden');
  },

  closeRecordDetail() {
    document.getElementById('slideover-backdrop').classList.add('hidden');
    this.activeRecordId = null;
    this.activeRecordType = null;
  },

  async setDealStageFromChevron(dealId, targetStageId) {
    const st = this.stages.find(s => s.id === targetStageId);
    if (!st) return;

    if (st.stage_type === 'won') {
      const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
      const deal = dealsPool.find(d => d.id === dealId);
      this.pendingWonDealId = dealId;
      this.openWonModal(deal, st);
      return;
    }
    if (st.stage_type === 'lost') {
      const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
      const deal = dealsPool.find(d => d.id === dealId);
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
    ['timeline', 'emails', 'documents', 'outreach', 'audits'].forEach(t => {
      const btn = document.getElementById('btn-tab-' + t);
      if (btn) {
        btn.className = t === tab
          ? 'h-full border-b-2 border-teal-600 text-teal-700 font-bold whitespace-nowrap'
          : 'h-full border-b-2 border-transparent text-slate-500 whitespace-nowrap';
      }
    });

    const container = document.getElementById('slideover-tab-content');
    this._tabSeq = (this._tabSeq || 0) + 1;
    const tabSeq = this._tabSeq;
    if (container) {
      container.innerHTML = `<div class="py-10 text-center text-xs text-slate-400">Loading...</div>`;
    }
    const rType = this.activeRecordType || 'deal';
    const rId = this.activeRecordId;
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;

    const deal = rType === 'deal' ? dealsPool.find(d => d.id === rId) : null;
    const comp = rType === 'company' ? this.companies.find(c => c.id === rId) : (deal ? this.getCompany(deal.company_id) : null);
    const ct = rType === 'contact' ? this.contacts.find(c => c.id === rId) : (deal ? this.getContact(deal.contact_id) : null);

    const ctxParams = {};
    if (deal?.id) ctxParams.deal_id = deal.id;
    else if (comp?.id && rType === 'company') ctxParams.company_id = comp.id;
    else if (ct?.id && rType === 'contact') ctxParams.contact_id = ct.id;

    if (tab === 'timeline') {
      if (rType === 'company' && comp) {
        const lDeals = dealsPool.filter(d => d.company_id === comp.id);
        const lContacts = (this.contacts || []).filter(c => c.company_id === comp.id);
        const [touchResults, compNotes] = await Promise.all([
          Promise.all([
            ...lDeals.slice(0, 6).map(d => API.getTouchpoints(d.id, '').catch(() => [])),
            ...lContacts.slice(0, 6).map(c => API.getTouchpoints('', c.id).catch(() => []))
          ]),
          API.getNotes('company', comp.id).catch(() => [])
        ]);
        const tpMap = new Map();
        touchResults.flat().forEach(tp => tpMap.set(tp.id, tp));
        const touches = Array.from(tpMap.values()).sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')));

        container.innerHTML = `
          <div class="space-y-5">
            <div>
              <div class="flex items-center justify-between mb-2">
                <h4 class="font-bold text-slate-800">Linked Initiatives (${lDeals.length})</h4>
                <button onclick="App.openAddDealModal()" class="text-[11px] font-semibold text-teal-700 hover:underline">+ New Initiative</button>
              </div>
              <div class="space-y-2">
                ${lDeals.map(d => {
                  const st = this.getStage(d.stage_id);
                  const owner = this.getUser(d.owner_id);
                  return `
                    <div onclick="App.openRecordDetail('${d.id}')" class="p-3 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer transition flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="font-semibold text-slate-900 truncate">${d.title}</div>
                        <div class="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                          <span class="px-1.5 py-0.2 rounded text-white font-semibold" style="background-color:${st.color}">${st.name}</span>
                          <span>• ${d.donation_type || 'CSR Funds'}</span>
                        </div>
                      </div>
                      <div class="flex items-center space-x-2 shrink-0">
                        ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
                        <span class="text-teal-700 font-semibold text-[11px]">Open &rarr;</span>
                      </div>
                    </div>
                  `;
                }).join('') || `<div class="p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No initiatives linked to this organization yet.</div>`}
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-2">
                <h4 class="font-bold text-slate-800">Key Stakeholders (${lContacts.length})</h4>
                <button onclick="App.openAddContactModal()" class="text-[11px] font-semibold text-teal-700 hover:underline">+ Add Contact</button>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                ${lContacts.map(c => `
                  <div onclick="App.openContactDetail('${c.id}')" class="p-2.5 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer transition flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-semibold text-slate-800 truncate">${this.formatContactName(c)}</div>
                      <div class="text-[10px] text-slate-500 truncate">${c.title || c.email || c.phone || 'Stakeholder'}</div>
                    </div>
                    <span class="text-[10px] text-teal-700 font-semibold shrink-0">Open</span>
                  </div>
                `).join('') || `<div class="col-span-2 p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No contacts registered for this partner yet.</div>`}
              </div>
            </div>

            <div>
              <h4 class="font-bold text-slate-800 mb-2">Recent Touchpoint History (${touches.length})</h4>
              <div class="space-y-2">
                ${touches.slice(0, 12).map(tp => this.renderTouchpointCardHtml(tp)).join('') || `<div class="py-5 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No touches recorded yet.</div>`}
              </div>
            </div>

            ${this.renderCommentsSectionHtml('company', comp.id, compNotes)}
          </div>
        `;
        return;
      }

      if (rType === 'contact' && ct) {
        const lDeals = dealsPool.filter(d => d.contact_id === ct.id || (ct.company_id && d.company_id === ct.company_id));
        const [touches, ctNotes] = await Promise.all([
          API.getTouchpoints('', ct.id).catch(() => []),
          API.getNotes('contact', ct.id).catch(() => [])
        ]);
        if (tabSeq !== this._tabSeq) return;
        container.innerHTML = `
          <div class="space-y-5">
            <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-2 gap-3">
              <div><div class="text-[10px] text-slate-400 uppercase font-bold">Email</div><div class="font-semibold text-slate-800 mt-0.5">${ct.email || 'Not captured'}</div></div>
              <div><div class="text-[10px] text-slate-400 uppercase font-bold">Phone</div><div class="font-semibold text-slate-800 mt-0.5">${ct.phone || 'Not captured'}</div></div>
              <div><div class="text-[10px] text-slate-400 uppercase font-bold">Organization</div><div class="font-semibold text-teal-700 mt-0.5 cursor-pointer hover:underline" onclick="${ct.company_id ? `App.openCompanyDetail('${ct.company_id}')` : ''}">${comp ? comp.name : 'Direct Lead'}</div></div>
              <div><div class="text-[10px] text-slate-400 uppercase font-bold">Title</div><div class="font-semibold text-slate-800 mt-0.5">${ct.title || 'Stakeholder'}</div></div>
            </div>
            <div>
              <h4 class="font-bold text-slate-800 mb-2">Related Initiatives (${lDeals.length})</h4>
              <div class="space-y-2">
                ${lDeals.map(d => {
                  const st = this.getStage(d.stage_id);
                  return `
                    <div onclick="App.openRecordDetail('${d.id}')" class="p-3 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer flex items-center justify-between">
                      <div>
                        <div class="font-semibold text-slate-900">${d.title}</div>
                        <span class="text-[10px] px-1.5 py-0.2 rounded text-white font-semibold" style="background-color:${st.color}">${st.name}</span>
                      </div>
                      <span class="text-teal-700 font-semibold text-[11px]">Open &rarr;</span>
                    </div>
                  `;
                }).join('') || `<div class="p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No initiatives linked to this contact yet.</div>`}
              </div>
            </div>
            ${this.renderCommentsSectionHtml('contact', ct.id, ctNotes)}
            <div>
              <h4 class="font-bold text-slate-800 mb-2">Chronological Touchpoint History (${touches.length})</h4>
              <div class="space-y-2">
                ${touches.map(tp => this.renderTouchpointCardHtml(tp)).join('') || `<div class="py-5 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No touches logged yet.</div>`}
              </div>
            </div>
          </div>
        `;
        return;
      }

      const [touches, dealNotes] = await Promise.all([
        API.getTouchpoints(deal?.id, ct?.id),
        deal ? API.getNotes('deal', deal.id).catch(() => []) : Promise.resolve([])
      ]);
      if (tabSeq !== this._tabSeq) return;
      const dealStage = deal ? this.getStage(deal.stage_id) : null;
      const dealOwner = deal ? this.getUser(deal.owner_id) : null;
      const dealTasks = (this.tasks || []).filter(t => deal && t.related_id === deal.id);
      const priorityTag = (deal?.tags || []).find(t => /^P[012]$/i.test(t));

      container.innerHTML = `
        <div class="space-y-5">
          ${deal ? `
            <div class="p-4 bg-slate-50/90 border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pipeline Stage</div>
                <div class="mt-1">
                  <span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold" style="background-color: ${dealStage.color}20; color: ${dealStage.color};">${this._escapeHtml(dealStage.name)}</span>
                </div>
              </div>
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Lead Owner</div>
                <div class="mt-1 flex items-center space-x-1.5 font-semibold text-slate-800 text-xs">
                  ${this.getOwnerAvatarHtml(dealOwner, 'w-5 h-5 text-[9px]')}
                  <span>${this._escapeHtml(dealOwner.name)}</span>
                </div>
              </div>
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Target / Follow-up</div>
                <div class="mt-1 font-semibold text-slate-800 text-xs">${this._escapeHtml(deal.closing_date || 'Ongoing')}${priorityTag ? ` <span class="ml-1 text-[10px] font-bold px-1.5 py-0.2 rounded bg-rose-50 text-rose-700 border border-rose-200">${priorityTag}</span>` : ''}</div>
              </div>
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Contribution Focus</div>
                <div class="mt-1">${this.getDonationBadgeHtml(deal.donation_type)}</div>
              </div>
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Partner Organization</div>
                <div class="mt-1 font-semibold text-teal-700 text-xs truncate ${comp?.id ? 'cursor-pointer hover:underline' : ''}" onclick="${comp?.id ? `App.openCompanyDetail('${comp.id}')` : ''}">${this._escapeHtml(comp?.name || '—')}</div>
              </div>
              <div>
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Primary Contact</div>
                <div class="mt-1 font-semibold text-slate-800 text-xs truncate ${ct?.id ? 'cursor-pointer text-teal-700 hover:underline' : ''}" onclick="${ct?.id ? `App.openContactDetail('${ct.id}')` : ''}">${this._escapeHtml(ct?.id ? this.formatContactName(ct) : '—')}</div>
              </div>
            </div>
          ` : ''}

          ${dealTasks.length > 0 ? `
            <div>
              <div class="text-xs font-bold text-slate-800 mb-2">Next Steps &amp; Action Items (${dealTasks.length})</div>
              <div class="space-y-2">
                ${dealTasks.map(t => `
                  <div class="p-3 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-3">
                    <label class="flex items-start space-x-2.5 cursor-pointer min-w-0">
                      <input type="checkbox" ${t.status === 'Completed' ? 'checked' : ''} onchange="App.toggleTask('${t.id}').then(() => App.setRecordTab('timeline'))" class="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-0" />
                      <span class="text-xs font-medium ${t.status === 'Completed' ? 'line-through text-slate-400' : 'text-slate-800'}">${this._escapeHtml(t.subject)}</span>
                    </label>
                    <div class="flex items-center space-x-2 shrink-0">
                      <span class="text-[10px] font-semibold px-2 py-0.5 rounded ${t.priority === 'High' ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-slate-100 text-slate-600'}">${this._escapeHtml(t.priority)}</span>
                      <span class="text-[10px] text-slate-400">${this._escapeHtml(t.due_at || '')}</span>
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}

          ${deal ? this.renderCommentsSectionHtml('deal', deal.id, dealNotes) : ''}

          <div>
            <div class="text-xs font-bold text-slate-800 mb-2.5">Chronological Timeline (${touches.length})</div>
            <div class="space-y-3 pl-3 border-l-2 border-teal-200">
              ${touches.map(tp => this.renderTouchpointCardHtml(tp)).join('')}
              ${touches.length === 0 ? `<div class="py-6 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No timeline entries logged yet.</div>` : ''}
            </div>
          </div>
        </div>
      `;
    } else if (tab === 'emails') {
      const emails = await API.getEmails(ctxParams).catch(() => []);
      if (tabSeq !== this._tabSeq) return;
      const defaultTo = ct?.email || '';
      container.innerHTML = `
        <div class="space-y-4">
          <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-slate-900 text-xs">Email Conversations (${emails.length})</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Threaded inbound prospect replies &amp; outbound outreach emails</p>
            </div>
            <button onclick="App.openComposeEmailModal({ dealId: '${deal?.id || ''}', companyId: '${comp?.id || ''}', contactId: '${ct?.id || ''}', toEmail: '${defaultTo}' })" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg text-xs font-semibold hover:bg-teal-800 transition shrink-0">
              + Compose Email
            </button>
          </div>
          <div class="space-y-3">
            ${emails.map(em => this.renderEmailCardHtml(em)).join('')}
            ${emails.length === 0 ? `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No email conversations matched yet. Click "+ Compose Email" or connect Gmail Inbox under Emails.</div>` : ''}
          </div>
        </div>
      `;
    } else if (tab === 'documents') {
      const docs = await API.getDocuments(ctxParams).catch(() => []);
      if (tabSeq !== this._tabSeq) return;
      container.innerHTML = `
        <div class="space-y-4">
          <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-slate-900 text-xs">Shared Documents &amp; Links (${docs.length})</div>
              <p class="text-[11px] text-slate-500 mt-0.5">CSR Proposals, MoUs, Appreciation Letters, 80G/12A compliance &amp; Drive decks</p>
            </div>
            <button onclick="App.openAddDocumentModal({ dealId: '${deal?.id || ''}', companyId: '${comp?.id || ''}', contactId: '${ct?.id || ''}' })" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg text-xs font-semibold hover:bg-teal-800 transition shrink-0">
              + Share / Upload Doc
            </button>
          </div>
          ${this.renderDocumentsListHtml(docs)}
        </div>
      `;
    } else if (tab === 'outreach') {
      const targetTouchId = deal?.id || ct?.id || '';
      const touches = await API.getTouchpoints(deal?.id || '', ct?.id || '').catch(() => []);
      if (tabSeq !== this._tabSeq) return;
      container.innerHTML = `
        <div class="space-y-4">
          <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between">
            <div>
              <div class="font-bold text-slate-900 text-xs">Outreach Cadence &amp; Engagement</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Active communication sequence${comp ? ' (' + comp.name + ')' : ''}</p>
            </div>
            ${targetTouchId ? `
              <button onclick="App.openOutreachModal('${targetTouchId}')" class="px-3 py-1.5 bg-teal-800 text-white rounded-lg text-xs font-semibold hover:bg-teal-900 transition">
                + Log New Touchpoint
              </button>
            ` : ''}
          </div>
          <div class="space-y-2.5">
            <div class="text-xs font-bold text-slate-700">Logged Outreach Interactions (${touches.length})</div>
            ${touches.map(tp => this.renderTouchpointCardHtml(tp)).join('')}
            ${touches.length === 0 ? `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No outreach touches logged yet.</div>` : ''}
          </div>
        </div>
      `;
    } else if (tab === 'audits') {
      const entityId = deal?.id || comp?.id || ct?.id || '';
      const audits = await API.getAudits({ entity_id: entityId, limit: 60 }).catch(() => []);
      if (tabSeq !== this._tabSeq) return;
      container.innerHTML = `
        <div class="space-y-3">
          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between">
            <div>
              <div class="font-bold text-slate-900 text-xs">Audit Log &amp; Change History (${audits.length})</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Every stage move, document upload, email, and task logged with date &amp; time</p>
            </div>
          </div>
          <div class="space-y-2.5 pl-3 border-l-2 border-slate-200">
            ${audits.map(a => this.renderAuditCardHtml(a)).join('')}
            ${audits.length === 0 ? `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No audit events recorded for this record yet. Actions like moving stages, sending emails, or sharing docs appear here automatically.</div>` : ''}
          </div>
        </div>
      `;
    }
  },

  _formatDateTimeIST(ts) {
    if (!ts) return '—';
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return String(ts).slice(0, 16).replace('T', ' ');
      return d.toLocaleString('en-IN', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return String(ts).slice(0, 16).replace('T', ' ');
    }
  },

  _formatAuditDiffText(diff) {
    if (!diff || typeof diff !== 'object') return '';
    if (diff.from && diff.to) return `${diff.from} → ${diff.to}`;
    const parts = [];
    Object.entries(diff).forEach(([k, v]) => {
      if (v !== null && v !== undefined && v !== '') {
        const val = Array.isArray(v) ? v.join(', ') : String(v);
        parts.push(`${k}: ${val.slice(0, 80)}`);
      }
    });
    return parts.join(' • ');
  },

  renderAuditCardHtml(a) {
    const actor = { name: a.user_name || 'System' };
    const diffText = this._formatAuditDiffText(a.diff);
    return `
      <div class="relative p-3 bg-white rounded-xl border border-slate-200 space-y-1.5 hover:border-teal-300 transition">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center space-x-2">
            ${this.getOwnerAvatarHtml(actor, 'w-5 h-5 text-[9px]')}
            <span class="font-bold text-slate-800 text-xs">${this._escapeHtml(actor.name)}</span>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">${this._escapeHtml(a.action)}</span>
          </div>
          <span class="text-[11px] font-medium text-slate-400">${this._formatDateTimeIST(a.at)}</span>
        </div>
        ${diffText ? `<div class="text-[11px] text-slate-600 pl-7">${this._escapeHtml(diffText)}</div>` : ''}
      </div>
    `;
  },

  renderCommentsSectionHtml(relatedType, relatedId, notes = []) {
    return `
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <div class="text-xs font-bold text-slate-800">Team Conversation Notes &amp; Comments (${notes.length})</div>
        </div>
        <form onsubmit="event.preventDefault(); App.submitRecordComment('${relatedType}', '${relatedId}');" class="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
          <textarea id="record-comment-input" rows="2" required placeholder="Add a short conversation update, call note, or team comment..." class="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:border-teal-600 resize-none"></textarea>
          <div class="flex items-center justify-between">
            <span class="text-[10px] text-slate-400">Logged with your name &amp; timestamp</span>
            <button type="submit" id="btn-post-comment" class="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg text-xs transition shadow-2xs">Post Comment</button>
          </div>
        </form>
        <div class="space-y-2">
          ${notes.map(n => {
            const author = { name: n.user_name || 'Team Member' };
            return `
              <div class="p-3 bg-white border border-slate-200 rounded-xl space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center space-x-2">
                    ${this.getOwnerAvatarHtml(author, 'w-5 h-5 text-[9px]')}
                    <span class="font-bold text-slate-800 text-xs">${this._escapeHtml(author.name)}</span>
                  </div>
                  <div class="flex items-center space-x-2">
                    <span class="text-[10px] text-slate-400">${this._formatDateTimeIST(n.created_at)}</span>
                    <button type="button" onclick="App.deleteRecordComment('${n.id}')" title="Delete Comment" class="text-slate-300 hover:text-rose-600 transition text-xs font-bold">×</button>
                  </div>
                </div>
                <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line pl-7">${this._escapeHtml(n.body)}</p>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  },

  async submitRecordComment(relatedType, relatedId) {
    const input = document.getElementById('record-comment-input');
    const body = input?.value?.trim();
    if (!body) return;
    const btn = document.getElementById('btn-post-comment');
    if (btn) { btn.disabled = true; btn.textContent = 'Posting...'; }
    try {
      await API.createNote({ body, related_type: relatedType, related_id: relatedId });
      this.showToast('Comment posted');
      await this.setRecordTab('timeline');
    } catch (e) {
      this.showToast(`Failed to post comment: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Post Comment'; }
    }
  },

  async deleteRecordComment(noteId) {
    try {
      await API.deleteNote(noteId);
      this.showToast('Comment removed');
      await this.setRecordTab('timeline');
    } catch (e) {
      this.showToast(`Could not delete comment: ${e.message}`, null, true);
    }
  },

  renderTouchpointCardHtml(tp) {
    const rawNote = String(tp.note || tp.summary || '').trim();
    const formattedTs = this._formatDateTimeIST(tp.occurred_at || tp.timestamp);

    const sectionLabels = [
      'Status:', 'First contact:', 'Follow-ups:', 'Tracker:', 'WhatsApp group:', 'Note:'
    ];
    let bodyHtml = '';

    // Check if structured Meeting row ("Meeting (Held) — Sama: ... | Partner: ...\n...")
    const mtgMatch = rawNote.match(/^Meeting\s*\(([^)]+)\)\s*[—-]\s*Sama:\s*([^|]+)\|\s*Partner:\s*([^\n]+)\n?([\s\S]*)$/i);
    if (mtgMatch) {
      const [, , samaSide, partnerSide, agenda] = mtgMatch;
      bodyHtml = `
        <div class="mt-2.5 pt-2.5 border-t border-slate-100 grid grid-cols-[112px_1fr] gap-x-3 gap-y-2.5 items-start text-[11px]">
          <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5 whitespace-nowrap">Sama Side</span>
          <span class="text-slate-800 font-medium">${this._escapeHtml(samaSide.trim())}</span>
          <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5 whitespace-nowrap">Partner Side</span>
          <span class="text-slate-800 font-medium">${this._escapeHtml(partnerSide.trim())}</span>
          ${agenda && agenda.trim() ? `
            <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 pt-0.5 whitespace-nowrap">Summary</span>
            <span class="text-slate-700">${this._escapeHtml(agenda.trim())}</span>
          ` : ''}
        </div>
      `;
    } else if (sectionLabels.some(lbl => rawNote.includes(lbl))) {
      const normalized = rawNote
        .replace(/\s+(First contact:|Follow-ups:|Tracker:|WhatsApp group:|Note:)/g, '\n$1');
      const lines = normalized.split('\n').map(l => l.trim()).filter(Boolean);
      const rowItems = [];
      lines.forEach(line => {
        const m = line.match(/^(Status|First contact|Follow-ups|Tracker|WhatsApp group|Note):\s*(.+)$/i);
        if (m) {
          let label = m[1];
          const content = m[2].trim();
          let labelCls = 'bg-slate-100 text-slate-700';
          if (/status/i.test(label)) labelCls = 'bg-blue-50 text-blue-700 border border-blue-200';
          else if (/whatsapp/i.test(label)) { label = 'WhatsApp'; labelCls = 'bg-emerald-50 text-emerald-700 border border-emerald-200'; }
          else if (/tracker/i.test(label)) labelCls = 'bg-teal-50 text-teal-800 border border-teal-200';
          else if (/follow-ups/i.test(label)) labelCls = 'bg-amber-50 text-amber-800 border border-amber-200';

          let valueHtml = '';
          if (/follow-ups/i.test(label) && content.includes(';')) {
            valueHtml = `<div class="flex flex-wrap gap-1.5">${content.split(';').map(d => d.trim()).filter(Boolean).map(d => `<span class="px-2 py-0.5 rounded bg-amber-50/70 text-amber-900 border border-amber-200/80 text-[10px] font-semibold">${this._escapeHtml(d)}</span>`).join('')}</div>`;
          } else if (content.includes(' | ')) {
            const items = content.split(' | ').map(x => x.trim()).filter(Boolean);
            valueHtml = `<ul class="space-y-1.5">${items.map(item => {
              const dm = item.match(/^(\d{1,2}\s+\w+):\s*(.+)$/);
              if (dm) {
                return `<li class="flex items-start gap-2"><span class="text-[10px] font-bold text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">${this._escapeHtml(dm[1])}</span><span class="text-slate-700 leading-relaxed">${this._escapeHtml(dm[2])}</span></li>`;
              }
              return `<li class="text-slate-700 leading-relaxed">• ${this._escapeHtml(item)}</li>`;
            }).join('')}</ul>`;
          } else {
            valueHtml = `<span class="text-slate-700 leading-relaxed">${this._escapeHtml(content)}</span>`;
          }

          rowItems.push(`
            <div class="pt-0.5">
              <span class="inline-block w-full text-center text-[10px] font-bold px-2 py-0.5 rounded whitespace-nowrap ${labelCls}">${this._escapeHtml(label)}</span>
            </div>
            <div>${valueHtml}</div>
          `);
        } else {
          rowItems.push(`
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 pt-0.5">Update</div>
            <div class="text-slate-600 leading-relaxed">${this._escapeHtml(line)}</div>
          `);
        }
      });
      bodyHtml = `
        <div class="mt-2.5 pt-2.5 border-t border-slate-100 grid grid-cols-[112px_1fr] gap-x-3 gap-y-2.5 items-start text-[11px]">
          ${rowItems.join('')}
        </div>
      `;
    } else {
      bodyHtml = `<p class="text-slate-700 text-[11px] leading-relaxed mt-2 pt-2 border-t border-slate-100 whitespace-pre-line">${this._escapeHtml(rawNote)}</p>`;
    }

    const isSheetTimeline = rawNote.startsWith('Status:');
    const headerTitle = isSheetTimeline
      ? `Outreach Summary · ${this._escapeHtml(tp.channel || 'Outreach')}`
      : `${this._escapeHtml(tp.channel)} · ${this._escapeHtml(tp.direction)}`;

    return `
      <div class="p-4 bg-white rounded-xl border border-slate-200 hover:border-teal-300 transition shadow-2xs">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center space-x-2">
            <span class="w-2 h-2 rounded-full bg-teal-600 shrink-0"></span>
            <span class="font-bold text-teal-800 text-xs">${headerTitle}</span>
            <span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${this._escapeHtml(tp.outcome || 'Logged')}</span>
          </div>
          <span class="text-[10px] font-medium text-slate-400 shrink-0">${formattedTs}</span>
        </div>
        ${bodyHtml}
      </div>
    `;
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
        <tr onclick="App.openContactDetail('${c.id}')" class="hover:bg-slate-50 transition cursor-pointer">
          <td class="py-2.5 px-3" onclick="event.stopPropagation()">
            <input type="checkbox" />
          </td>
          <td class="py-2.5 px-3">
            <div class="font-semibold text-slate-800 flex items-center space-x-2.5">
              <span class="w-6 h-6 shrink-0 rounded-full bg-teal-100 text-teal-800 font-bold flex items-center justify-center text-[10px] uppercase select-none">${initials}</span>
              <span class="truncate hover:text-teal-700">${fullName}</span>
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
            <div class="text-[10px] text-slate-400 mt-0.5">${c.outreach_touches || 0} touches</div>
          </td>
          <td class="py-2.5 px-3 text-slate-600">
            <div class="flex items-center space-x-1.5">
              ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
              <span>${owner.name}</span>
            </div>
          </td>
          <td class="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap" onclick="event.stopPropagation()">
            <button onclick="App.openComposeEmailModal({ contactId: '${c.id}', companyId: '${c.company_id || ''}', toEmail: '${c.email || ''}' })" class="px-2 py-1 bg-slate-100 text-slate-700 font-semibold rounded hover:bg-slate-200 text-xs">Email</button>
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
      const lDeals = dealsPool.filter(d => d.company_id === co.id);
      const contactCount = Math.max(lContacts.length, co.contacts_count || 0);
      const dealCount = Math.max(lDeals.length, co.deals_count || 0);
      const owner = this.getUser(co.owner_id);

      let sectorBadge = co.industry || 'Corporate Partner';
      let sectorColor = 'bg-blue-50 text-blue-700 border-blue-200';
      if (sectorBadge.includes('NGO')) sectorColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
      else if (sectorBadge.includes('Foundation') || sectorBadge.includes('Philanthropic')) sectorColor = 'bg-purple-50 text-purple-700 border-purple-200';
      else if (sectorBadge.includes('Government')) sectorColor = 'bg-amber-50 text-amber-700 border-amber-200';

      return `
        <div onclick="App.openCompanyDetail('${co.id}')" class="p-5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:shadow-xs transition cursor-pointer flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="font-bold text-sm text-slate-900 truncate" title="${co.name}">${co.name}</h3>
                ${co.website ? `
                  <a href="${co.website.startsWith('http') ? co.website : 'https://' + co.website}" target="_blank" onclick="event.stopPropagation()" class="text-[11px] text-teal-700 hover:underline mt-0.5 inline-block truncate max-w-[200px]">
                    ${co.website.replace('https://', '').replace('http://', '').replace(/\/$/, '')} &nearr;
                  </a>
                ` : `<div class="text-[11px] text-slate-400 mt-0.5">${co.domain || 'Click to view details & docs'}</div>`}
              </div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${sectorColor} shrink-0">
                ${sectorBadge}
              </span>
            </div>
            ${co.location ? `<div class="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg> ${co.location}</div>` : ''}
          </div>

          <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <div class="flex items-center space-x-3 text-[11px] text-slate-500">
              <span><strong>${contactCount}</strong> Contacts</span>
              <span>•</span>
              <span><strong>${dealCount}</strong> Initiatives</span>
            </div>
            <div class="flex items-center space-x-1.5">
              ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
              <span class="text-[10px] text-slate-500" title="Account Lead: ${owner.name}">${owner.name}</span>
              ${!isMember ? `
                <button type="button" onclick="event.stopPropagation(); App.deleteCompany('${co.id}')" title="Delete Organization" class="text-slate-300 hover:text-rose-600 p-1 transition">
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
      const filteredReportDeals = data.deals || [];
      if (badge) badge.textContent = `${filteredReportDeals.length} Initiatives`;

      if (dealsTbody) {
        if (filteredReportDeals.length === 0) {
          dealsTbody.innerHTML = `<tr><td colspan="8" class="py-8 text-center text-slate-400">No initiatives found.</td></tr>`;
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
              <td class="py-2.5 px-3">${this.getDonationBadgeHtml(d.donation_type)}</td>
              <td class="py-2.5 px-3">
                <span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${d.pipeline_name}</span>
              </td>
              <td class="py-2.5 px-3">
                <span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold" style="background-color: ${d.stage_color}20; color: ${d.stage_color};">
                  ${d.stage_name}
                </span>
              </td>
              <td class="py-2.5 px-3 text-slate-600 font-medium">${d.owner_name || 'To Confirm'}</td>
              <td class="py-2.5 px-3 text-slate-500">${d.closing_date}</td>
            </tr>
          `).join('');
        }
      }

      // 8. Global Audit Log Table (Date & Time)
      const auditTbody = document.getElementById('bigin-audit-log-tbody');
      const auditBadge = document.getElementById('bigin-audit-count-badge');
      if (auditTbody) {
        const audits = await API.getAudits({ limit: 50 }).catch(() => []);
        if (auditBadge) auditBadge.textContent = `${audits.length} Events`;
        if (audits.length === 0) {
          auditTbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-slate-400">No audit events recorded yet. Actions like stage updates, emails, tasks, and documents appear here with exact date &amp; time.</td></tr>`;
        } else {
          auditTbody.innerHTML = audits.map(a => `
            <tr class="hover:bg-slate-50 transition">
              <td class="py-2.5 px-3 text-slate-500 whitespace-nowrap">${this._formatDateTimeIST(a.at)}</td>
              <td class="py-2.5 px-3 font-medium text-slate-800">${this._escapeHtml(a.user_name || 'System')}</td>
              <td class="py-2.5 px-3"><span class="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">${this._escapeHtml(a.action)}</span></td>
              <td class="py-2.5 px-3 text-slate-600 uppercase text-[10px] font-semibold">${this._escapeHtml(a.entity)}</td>
              <td class="py-2.5 px-3 text-slate-600">${this._escapeHtml(this._formatAuditDiffText(a.diff) || '—')}</td>
            </tr>
          `).join('');
        }
      }
    } catch (e) {
      console.error('Error rendering Zoho Bigin reports:', e);
    }
  },

  async loadTrackerFeedBadge() {
    return null;
  },

  async autoSyncTrackerIfNeeded() {
    return;
  },

  async syncFromTracker() {
    return;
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

  // ========================================================
  // DOCUMENTS SHARING & UPLOAD MODULE
  // ========================================================
  renderDocumentsListHtml(docs) {
    if (!docs || docs.length === 0) {
      return `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No documents or links shared yet.</div>`;
    }
    return `
      <div class="space-y-2.5">
        ${docs.map(doc => {
          const isUpload = doc.source_type === 'upload';
          const sizeLabel = doc.file_size ? `${Math.max(1, Math.round(doc.file_size / 1024))} KB` : '';
          const openUrl = isUpload ? API.getDocumentDownloadUrl(doc.id, true) : doc.file_url;
          const dlUrl = isUpload ? API.getDocumentDownloadUrl(doc.id, false) : doc.file_url;
          return `
            <div class="p-3 bg-white border border-slate-200 rounded-xl flex items-start justify-between gap-3 hover:border-teal-300 transition">
              <div class="min-w-0 space-y-1">
                <div class="flex items-center space-x-2 flex-wrap gap-y-1">
                  <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">${doc.doc_type || 'Document'}</span>
                  <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${isUpload ? 'Uploaded File' : 'Cloud Link'}${sizeLabel ? ' • ' + sizeLabel : ''}</span>
                </div>
                <div class="font-bold text-slate-900 text-xs truncate">${doc.title}</div>
                ${doc.description ? `<p class="text-[11px] text-slate-500">${doc.description}</p>` : ''}
                <div class="text-[10px] text-slate-400">
                  Shared by ${doc.owner_name || 'Team Member'} ${doc.file_name ? `• ${doc.file_name}` : ''}
                </div>
              </div>
              <div class="flex items-center space-x-1.5 shrink-0">
                ${openUrl ? `<a href="${openUrl}" target="_blank" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-[11px] transition">Open</a>` : ''}
                ${isUpload && dlUrl ? `<a href="${dlUrl}" download class="px-2.5 py-1 bg-teal-50 hover:bg-teal-100 text-teal-800 font-semibold rounded-lg text-[11px] transition">Download</a>` : ''}
                <button type="button" onclick="App.deleteDocumentRecord('${doc.id}')" title="Delete Document" class="p-1 text-slate-300 hover:text-rose-600 transition">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  },

  openAddDocumentModal(ctx = {}) {
    document.getElementById('doc-ctx-deal-id').value = ctx.dealId || '';
    document.getElementById('doc-ctx-company-id').value = ctx.companyId || '';
    document.getElementById('doc-ctx-contact-id').value = ctx.contactId || '';
    document.getElementById('doc-title-input').value = '';
    document.getElementById('doc-url-input').value = '';
    document.getElementById('doc-desc-input').value = '';
    const fileEl = document.getElementById('doc-file-input');
    if (fileEl) fileEl.value = '';
    this.setDocSourceMode('link');
    document.getElementById('modal-add-document')?.classList.remove('hidden');
  },

  closeAddDocumentModal() {
    document.getElementById('modal-add-document')?.classList.add('hidden');
  },

  setDocSourceMode(mode) {
    this.docSourceMode = mode;
    const isUpload = mode === 'upload';
    const linkBtn = document.getElementById('btn-doc-mode-link');
    const upBtn = document.getElementById('btn-doc-mode-upload');
    if (linkBtn && upBtn) {
      linkBtn.className = !isUpload ? 'h-7 px-3 rounded-md font-semibold bg-white text-teal-800 shadow-xs transition' : 'h-7 px-3 rounded-md font-medium text-slate-600 hover:text-slate-900 transition';
      upBtn.className = isUpload ? 'h-7 px-3 rounded-md font-semibold bg-white text-teal-800 shadow-xs transition' : 'h-7 px-3 rounded-md font-medium text-slate-600 hover:text-slate-900 transition';
    }
    document.getElementById('doc-link-group')?.classList.toggle('hidden', isUpload);
    document.getElementById('doc-upload-group')?.classList.toggle('hidden', !isUpload);
  },

  _readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read file'));
      reader.readAsDataURL(file);
    });
  },

  async submitAddDocument() {
    const title = document.getElementById('doc-title-input')?.value?.trim();
    const docType = document.getElementById('doc-type-select')?.value || 'Proposal / Deck';
    const description = document.getElementById('doc-desc-input')?.value?.trim() || null;
    const dealId = document.getElementById('doc-ctx-deal-id')?.value || null;
    const companyId = document.getElementById('doc-ctx-company-id')?.value || null;
    const contactId = document.getElementById('doc-ctx-contact-id')?.value || null;

    if (!title) return;
    const mode = this.docSourceMode || 'link';
    const payload = {
      title,
      doc_type: docType,
      source_type: mode,
      description,
      deal_id: dealId,
      company_id: companyId,
      contact_id: contactId
    };

    const btn = document.getElementById('btn-save-doc');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

    try {
      if (mode === 'upload') {
        const fileEl = document.getElementById('doc-file-input');
        const file = fileEl?.files?.[0];
        if (!file) {
          this.showToast('Please select a file to upload', null, true);
          return;
        }
        if (file.size > 5 * 1024 * 1024) {
          this.showToast('File size exceeds 5 MB limit', null, true);
          return;
        }
        const dataUri = await this._readFileAsBase64(file);
        payload.file_name = file.name;
        payload.mime_type = file.type || 'application/octet-stream';
        payload.file_size = file.size;
        payload.content_b64 = dataUri;
      } else {
        const url = document.getElementById('doc-url-input')?.value?.trim();
        if (!url) {
          this.showToast('Please enter a valid document URL', null, true);
          return;
        }
        payload.file_url = url;
      }

      await API.createDocument(payload);
      this.closeAddDocumentModal();
      this.showToast(`Document "${title}" saved`);
      if (this.activeRecordId) {
        await this.setRecordTab('documents');
      }
    } catch (e) {
      this.showToast(`Failed to save document: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Save Document'; }
    }
  },

  async deleteDocumentRecord(docId) {
    try {
      await API.deleteDocument(docId);
      this.showToast('Document removed');
      if (this.activeRecordId) {
        await this.setRecordTab('documents');
      }
    } catch (e) {
      this.showToast(`Could not delete document: ${e.message}`, null, true);
    }
  },

  // ========================================================
  // SAMA CRM EMAILS & INBOUND CONVERSATIONS MODULE
  // ========================================================
  _escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  isInternalTeamEmail(em) {
    const from = (em.from_email || '').toLowerCase();
    return em.direction === 'outbound' || from.endsWith('@thesama.in');
  },

  isAlertOrStudentNoise(em) {
    if (em.deal_id || em.company_id || em.contact_id) return false;
    const from = (em.from_email || '').toLowerCase();
    const subj = (em.subject || '').toLowerCase();
    const snip = (em.snippet || '').toLowerCase();
    if (
      from.includes('noreply') ||
      from.includes('no-reply') ||
      from.includes('accounts.google.com') ||
      from.includes('otter.ai') ||
      from.includes('read.ai') ||
      from.includes('notifications@') ||
      subj.includes('security alert') ||
      subj.includes('unable to record') ||
      subj.includes('spreadsheet shared with you') ||
      subj.includes('dashboard walk through') ||
      subj.includes('weekly kickoff') ||
      subj.includes('temporary password') ||
      subj.includes('password reset') ||
      subj.startsWith('invitation:') ||
      subj.includes('salary credit') ||
      snip.includes('reacted via gmail') ||
      snip.includes('invitation from google calendar')
    ) {
      return true;
    }
    if (
      subj.includes('student-requests') ||
      /student\s+(developer|enquiry|request|laptop|class|grade)/i.test(subj + ' ' + snip) ||
      /request for (?:refurbished |donated |educational )?laptop/i.test(subj) ||
      /laptop assistance for/i.test(subj)
    ) {
      return true;
    }
    return false;
  },

  _unwrapEmailBlock(blockText) {
    const lines = blockText.split('\n').map(l => l.trimEnd());
    const paragraphs = [];
    let current = [];

    const flush = () => {
      if (current.length > 0) {
        paragraphs.push(current.join(' ').replace(/\s{2,}/g, ' ').trim());
        current = [];
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) {
        flush();
        continue;
      }
      const isSalutationOrSignoff =
        current.length === 0 && (
          /^(hi|hello|dear|hey)\b.*,$/i.test(line) ||
          /^(warm\s+regards|warmly|regards|best\s+regards|best|thanks|thank\s+you|sincerely)[,!.]?$/i.test(line)
        );
      const isListItem = /^(\d+[.)]|[-*•])\s+/.test(line);
      const isShortSignLine = current.length === 0 && lines.slice(Math.max(0, i - 1), i).some(p => /regards|warmly|thanks|sincerely/i.test(p)) && line.length <= 45;

      if (isSalutationOrSignoff || isShortSignLine) {
        flush();
        paragraphs.push(line);
        continue;
      }
      if (isListItem) {
        flush();
        current.push(line);
        continue;
      }
      current.push(line);
    }
    flush();
    return paragraphs;
  },

  _formatProseHtml(text) {
    const paragraphs = this._unwrapEmailBlock(text);
    return paragraphs.map(p => {
      let safe = this._escapeHtml(p);
      // Linkify URLs
      safe = safe.replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" target="_blank" class="text-teal-700 hover:underline break-all">$1</a>'
      );
      // Highlight @Mentions subtly
      safe = safe.replace(
        /(^|\s)(@[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/g,
        '$1<span class="font-semibold text-teal-800 bg-teal-50 px-1 py-0.5 rounded">$2</span>'
      );
      const isBullet = /^(\d+[.)]|[-*•])\s+/.test(p);
      return `<p class="${isBullet ? 'pl-3 border-l-2 border-teal-200 my-1.5' : 'mb-2.5 last:mb-0'}">${safe}</p>`;
    }).join('');
  },

  parseFormattedEmailBody(rawText) {
    let clean = String(rawText || '').replace(/\r\n/g, '\n');
    // Remove Google Groups footer noise
    clean = clean.replace(/\n--\s*\nYou received this message because you are subscribed to the Google Groups[\s\S]*$/i, '').trim();

    // Split at Gmail/Outlook quote marker
    const quoteSplitRe = /\n(?=On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|\d{1,2}\s+\w+)[^\n]{8,180}(?:\n[^\n]{0,80})?wrote:\s*\n)/i;
    const fwdSplitRe = /\n(?=-{4,}\s*Forwarded message\s*-{4,})/i;
    const rawGtRe = /\n(?=>\s)/;

    let idx = -1;
    for (const re of [quoteSplitRe, fwdSplitRe, rawGtRe]) {
      const m = clean.match(re);
      if (m && (idx === -1 || m.index < idx)) {
        idx = m.index;
      }
    }

    let latestBody = idx >= 0 ? clean.slice(0, idx).trim() : clean;
    let quotedBody = idx >= 0 ? clean.slice(idx).trim() : '';

    // Strip leading quote arrows `> ` from quoted section for cleaner reading
    if (quotedBody) {
      quotedBody = quotedBody
        .split('\n')
        .map(line => line.replace(/^(>\s*)+/, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    const quotedCount = quotedBody ? Math.max(1, (quotedBody.match(/wrote:/gi) || []).length) : 0;
    return { latestBody, quotedBody, quotedCount };
  },

  _formatEmailTimestamp(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) return String(ts).slice(0, 16).replace('T', ' ');
      return d.toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return String(ts).slice(0, 16).replace('T', ' ');
    }
  },

  renderEmailCardHtml(em) {
    const isTeam = this.isInternalTeamEmail(em);
    const badgeClass = !isTeam
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : 'bg-teal-50 text-teal-800 border-teal-200';
    const dirLabel = !isTeam ? 'Prospect Reply' : (em.status === 'sent' ? 'Team Email' : 'Logged Outbound');
    const toText = Array.isArray(em.to_emails) ? em.to_emails.join(', ') : (em.to_emails || '');
    const senderDisplay = em.from_name || (em.from_email || '').split('@')[0] || 'Unknown';
    const senderAvatarHtml = this.getOwnerAvatarHtml({ name: senderDisplay }, 'w-8 h-8 text-[11px]');

    const parsed = this.parseFormattedEmailBody(em.body_text || em.snippet || '');
    const mainHtml = this._formatProseHtml(parsed.latestBody || em.snippet || '');
    const quotedHtml = parsed.quotedBody ? this._formatProseHtml(parsed.quotedBody) : '';
    const replyToTarget = !isTeam ? em.from_email : toText;

    return `
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden hover:border-teal-300 transition">
        <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/50">
          <div class="flex items-center space-x-3 min-w-0">
            ${senderAvatarHtml}
            <div class="min-w-0">
              <div class="flex items-center space-x-2 flex-wrap">
                <span class="font-bold text-slate-900 text-xs truncate">${this._escapeHtml(senderDisplay)}</span>
                <span class="text-[11px] text-slate-400 truncate">&lt;${this._escapeHtml(em.from_email)}&gt;</span>
              </div>
              <div class="text-[11px] text-slate-500 truncate mt-0.5">To: ${this._escapeHtml(toText)}</div>
            </div>
          </div>
          <div class="flex items-center space-x-2 shrink-0">
            ${em.has_attachments ? `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">Attachment</span>` : ''}
            <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${badgeClass}">${dirLabel}</span>
            <span class="text-[11px] text-slate-400">${this._formatEmailTimestamp(em.sent_at)}</span>
          </div>
        </div>

        <div class="px-5 py-4 text-[13px] text-slate-700 leading-relaxed">
          ${mainHtml}

          ${quotedHtml ? `
            <details class="mt-4 pt-3 border-t border-slate-100 group">
              <summary class="inline-flex items-center space-x-1.5 text-[11px] font-semibold text-slate-500 hover:text-teal-700 cursor-pointer select-none bg-slate-100 hover:bg-teal-50 px-2.5 py-1 rounded-lg transition">
                <span>•••</span>
                <span>Show previous thread messages (${parsed.quotedCount})</span>
              </summary>
              <div class="mt-3 pl-3.5 border-l-2 border-slate-200 text-xs text-slate-500 space-y-2 max-h-96 overflow-y-auto pr-2">
                ${quotedHtml}
              </div>
            </details>
          ` : ''}
        </div>

        <div class="px-5 py-2.5 bg-slate-50/40 border-t border-slate-100 flex items-center justify-between text-[11px]">
          <span class="text-slate-400 truncate max-w-md">${this._escapeHtml(em.subject || '(no subject)')}</span>
          <button onclick="App.openComposeEmailModal({ dealId: '${em.deal_id || ''}', companyId: '${em.company_id || ''}', contactId: '${em.contact_id || ''}', threadId: '${em.thread_id}', inReplyTo: '${em.message_id || ''}', toEmail: '${this._escapeHtml(replyToTarget)}', subject: '${String(em.subject || '').replace(/'/g, "\\'")}' })" class="px-3 py-1 bg-white border border-slate-200 hover:border-teal-500 text-teal-800 font-semibold rounded-lg transition">Reply in Thread</button>
        </div>
      </div>
    `;
  },

  setEmailFilter(filter) {
    this.emailFilter = filter;
    ['outreach', 'all', 'inbound', 'outbound', 'unmatched', 'alerts'].forEach(f => {
      const btn = document.getElementById('em-filter-' + f);
      if (btn) {
        btn.className = f === filter
          ? 'h-7 px-3 rounded-md font-semibold bg-white text-teal-800 shadow-xs transition'
          : 'h-7 px-3 rounded-md font-medium text-slate-600 hover:text-slate-900 transition';
      }
    });
    this.renderEmailsView();
  },

  renderEmailsView() {
    const listEl = document.getElementById('email-thread-list');
    const detailEl = document.getElementById('email-thread-detail');
    const connBadge = document.getElementById('email-connection-badge');
    const sidebarCount = document.getElementById('sidebar-email-count');

    const emails = this.emails || [];
    const outreachEmails = emails.filter(e => !this.isAlertOrStudentNoise(e));

    if (sidebarCount) {
      const countToShow = outreachEmails.length || emails.length;
      if (countToShow > 0) {
        sidebarCount.textContent = countToShow;
        sidebarCount.classList.remove('hidden');
      } else {
        sidebarCount.classList.add('hidden');
      }
    }

    if (connBadge) {
      if (this.emailAccount && this.emailAccount.email_address) {
        connBadge.textContent = `Connected: ${this.emailAccount.email_address}`;
        connBadge.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200';
      } else {
        connBadge.textContent = 'Mailbox Not Connected';
        connBadge.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200';
      }
    }

    if (!listEl || !detailEl) return;

    const filter = this.emailFilter || 'outreach';
    const q = (document.getElementById('email-search-input')?.value || '').trim().toLowerCase();

    let filtered = emails;
    if (filter === 'outreach') filtered = outreachEmails;
    else if (filter === 'inbound') filtered = outreachEmails.filter(e => !this.isInternalTeamEmail(e));
    else if (filter === 'outbound') filtered = emails.filter(e => this.isInternalTeamEmail(e));
    else if (filter === 'unmatched') filtered = outreachEmails.filter(e => !e.contact_id && !e.company_id);
    else if (filter === 'alerts') filtered = emails.filter(e => this.isAlertOrStudentNoise(e));

    if (q) {
      filtered = filtered.filter(e =>
        (e.subject || '').toLowerCase().includes(q) ||
        (e.from_email || '').toLowerCase().includes(q) ||
        (e.from_name || '').toLowerCase().includes(q) ||
        (e.company_name || '').toLowerCase().includes(q) ||
        (e.snippet || '').toLowerCase().includes(q)
      );
    }

    // Group into unified conversation threads
    const threadMap = new Map();
    filtered.forEach(em => {
      const tid = em.thread_id || em.id;
      if (!threadMap.has(tid)) threadMap.set(tid, []);
      threadMap.get(tid).push(em);
    });
    const threads = Array.from(threadMap.entries()).map(([tid, msgs]) => {
      msgs.sort((a, b) => String(a.sent_at || '').localeCompare(String(b.sent_at || '')));
      return { threadId: tid, messages: msgs, latest: msgs[msgs.length - 1] };
    }).sort((a, b) => String(b.latest.sent_at || '').localeCompare(String(a.latest.sent_at || '')));

    if (threads.length === 0) {
      listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">No conversations match this filter.<br/><span class="text-[11px]">Try switching tabs above or click Sync Inbox.</span></div>`;
      detailEl.innerHTML = `
        <div class="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-teal-50 text-teal-700 flex items-center justify-center border border-teal-100">
            <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
          </div>
          <h3 class="font-bold text-sm text-slate-900">No Emails in "${filter}" View</h3>
          <p class="text-xs text-slate-500">Connect Gmail App Password or switch to the <strong>All</strong> tab to view system notifications or student requests.</p>
        </div>
      `;
      return;
    }

    if (!this.selectedEmailThreadId || !threadMap.has(this.selectedEmailThreadId)) {
      this.selectedEmailThreadId = threads[0].threadId;
    }

    listEl.innerHTML = threads.map(th => {
      const em = th.latest;
      const isSelected = th.threadId === this.selectedEmailThreadId;
      const isTeam = this.isInternalTeamEmail(em);
      const ctxTag = em.company_name || em.contact_name?.trim() || (isTeam ? 'Team Outreach' : 'Unlinked Prospect');
      const isUnmatched = !em.company_id && !em.contact_id;
      const cleanSnip = (em.snippet || '').replace(/^\[image:[^\]]*\]\s*/i, '');
      const senderLabel = em.from_name || (em.from_email || '').split('@')[0];

      return `
        <div onclick="App.selectEmailThread('${th.threadId}')" class="p-3.5 cursor-pointer transition ${isSelected ? 'bg-teal-50/80 border-l-4 border-teal-600' : 'hover:bg-slate-50'}">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center space-x-2 min-w-0">
              <span class="w-2 h-2 rounded-full shrink-0 ${isTeam ? 'bg-blue-500' : 'bg-emerald-500'}"></span>
              <span class="font-bold text-xs text-slate-900 truncate">${this._escapeHtml(senderLabel)}</span>
            </div>
            <span class="text-[10px] text-slate-400 shrink-0">${this._formatEmailTimestamp(em.sent_at)}</span>
          </div>
          <div class="text-xs font-semibold text-slate-800 truncate mt-1">${this._escapeHtml(em.subject || '(no subject)')}</div>
          <div class="text-[11px] text-slate-500 truncate mt-0.5">${this._escapeHtml(cleanSnip)}</div>
          <div class="flex items-center justify-between mt-2">
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-md ${isUnmatched ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-teal-50 text-teal-800 border border-teal-200'}">${this._escapeHtml(ctxTag)}</span>
            <span class="text-[10px] text-slate-400">${th.messages.length} msg${th.messages.length > 1 ? 's' : ''}</span>
          </div>
        </div>
      `;
    }).join('');

    const activeThread = threads.find(t => t.threadId === this.selectedEmailThreadId) || threads[0];
    const head = activeThread.latest;
    const isTeamLatest = this.isInternalTeamEmail(head);
    const toList = Array.isArray(head.to_emails) ? head.to_emails : [];
    const replyToAddr = !isTeamLatest
      ? head.from_email
      : (toList.find(addr => !String(addr).toLowerCase().endsWith('@thesama.in')) || toList[0] || '');

    detailEl.innerHTML = `
      <div class="max-w-4xl space-y-4">
        <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <h3 class="font-bold text-base text-slate-900 leading-snug">${this._escapeHtml(head.subject || '(no subject)')}</h3>
              <div class="flex items-center flex-wrap gap-2 mt-2">
                ${head.company_id ? `<button onclick="App.openCompanyDetail('${head.company_id}')" class="px-2.5 py-0.5 bg-blue-50 text-blue-700 rounded-md text-[11px] font-semibold hover:underline">Org: ${this._escapeHtml(head.company_name || 'Open')}</button>` : ''}
                ${head.contact_id ? `<button onclick="App.openContactDetail('${head.contact_id}')" class="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 rounded-md text-[11px] font-semibold hover:underline">Contact: ${this._escapeHtml(head.contact_name || 'Open')}</button>` : ''}
                ${head.deal_id ? `<button onclick="App.openRecordDetail('${head.deal_id}')" class="px-2.5 py-0.5 bg-teal-50 text-teal-800 rounded-md text-[11px] font-semibold hover:underline">Initiative: ${this._escapeHtml(head.deal_title || 'Open')}</button>` : ''}
                ${!head.company_id && !head.deal_id ? `<span class="px-2.5 py-0.5 bg-amber-50 text-amber-800 rounded-md text-[11px] font-semibold border border-amber-200">Unlinked Conversation</span>` : ''}
              </div>
            </div>
            <div class="flex items-center space-x-2 shrink-0 flex-wrap gap-y-1">
              ${!head.contact_id ? `<button onclick="App.createContactFromEmail('${head.id}')" class="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold rounded-xl text-xs transition">+ Add Contact</button>` : ''}
              <button onclick="App.ignoreEmailSender('${this._escapeHtml(replyToAddr || head.from_email)}')" title="Ignore future emails from this sender" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition">Ignore Sender</button>
              <button onclick="App.deleteEmailThread('${head.id}')" title="Remove thread from CRM Inbox" class="px-2.5 py-2 bg-white hover:bg-rose-50 text-slate-400 hover:text-rose-600 border border-slate-200 font-semibold rounded-xl text-xs transition">Hide</button>
              <button onclick="App.openComposeEmailModal({ dealId: '${head.deal_id || ''}', companyId: '${head.company_id || ''}', contactId: '${head.contact_id || ''}', threadId: '${activeThread.threadId}', inReplyTo: '${head.message_id || ''}', toEmail: '${this._escapeHtml(replyToAddr)}', subject: '${String(head.subject || '').replace(/'/g, "\\'")}' })" class="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-xl text-xs shadow-2xs transition">Reply</button>
            </div>
          </div>

          <div class="pt-3 border-t border-slate-100 flex items-center justify-between gap-3 flex-wrap">
            <span class="text-[11px] font-semibold text-slate-500">Associate Thread with CRM Initiative:</span>
            <select onchange="App.quickLinkEmailDeal('${head.id}', this.value)" class="crm-select max-w-xs flex-1">
              <option value="">Select Initiative to Link...</option>
              ${(this.allDeals || this.deals).map(d => `<option value="${d.id}" ${d.id === head.deal_id ? 'selected' : ''}>${this._escapeHtml(d.title)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="space-y-3">
          ${activeThread.messages.map(m => this.renderEmailCardHtml(m)).join('')}
        </div>
      </div>
    `;
  },

  selectEmailThread(threadId) {
    this.selectedEmailThreadId = threadId;
    this.renderEmailsView();
  },

  async quickLinkEmailDeal(emailId, dealId) {
    if (!dealId) return;
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const deal = dealsPool.find(d => d.id === dealId);
    try {
      await API.linkEmail(emailId, {
        deal_id: dealId,
        company_id: deal?.company_id || null,
        contact_id: deal?.contact_id || null
      });
      this.emails = await API.getEmails({ limit: 150 });
      this.renderEmailsView();
      this.showToast('Conversation linked to Initiative');
    } catch (e) {
      this.showToast(`Could not link conversation: ${e.message}`, null, true);
    }
  },

  async createContactFromEmail(emailId) {
    try {
      const res = await API.createContactFromEmail(emailId, {});
      this.showToast(`Added ${res.contact?.first_name || 'Contact'} to CRM & linked thread`);
      await this.refreshData();
    } catch (e) {
      this.showToast(`Could not add contact: ${e.message}`, null, true);
    }
  },

  async ignoreEmailSender(senderEmail) {
    if (!senderEmail) return;
    try {
      await API.ignoreEmailRule({ pattern: senderEmail, rule_type: 'sender', delete_existing: true });
      this.emails = await API.getEmails({ limit: 150 });
      this.renderEmailsView();
      this.showToast(`Ignored ${senderEmail} — removed from CRM Inbox`);
    } catch (e) {
      this.showToast(`Could not ignore sender: ${e.message}`, null, true);
    }
  },

  async deleteEmailThread(emailId) {
    try {
      await API.deleteEmail(emailId, true);
      this.emails = await API.getEmails({ limit: 150 });
      this.renderEmailsView();
      this.showToast('Thread removed from CRM Inbox');
    } catch (e) {
      this.showToast(`Could not hide thread: ${e.message}`, null, true);
    }
  },

  openEmailConnectModal() {
    if (this.emailAccount && this.emailAccount.email_address) {
      document.getElementById('ec-email').value = this.emailAccount.email_address;
      document.getElementById('ec-display').value = this.emailAccount.display_name || '';
      document.getElementById('ec-imap-host').value = this.emailAccount.imap_host || 'imap.gmail.com';
      document.getElementById('ec-imap-port').value = this.emailAccount.imap_port || 993;
      document.getElementById('ec-smtp-port').value = this.emailAccount.smtp_port || 465;
    } else if (this.currentUser) {
      document.getElementById('ec-email').value = this.currentUser.email || '';
      document.getElementById('ec-display').value = this.currentUser.name || '';
    }
    const whEl = document.getElementById('ec-webhook-url');
    if (whEl) whEl.textContent = `POST ${window.location.origin}/api/emails/inbound-webhook`;
    document.getElementById('modal-email-connect')?.classList.remove('hidden');
  },

  closeEmailConnectModal() {
    document.getElementById('modal-email-connect')?.classList.add('hidden');
  },

  async submitEmailConnect() {
    const emailAddr = document.getElementById('ec-email')?.value?.trim();
    const displayName = document.getElementById('ec-display')?.value?.trim();
    const appPassword = document.getElementById('ec-password')?.value?.trim();
    const imapHost = document.getElementById('ec-imap-host')?.value?.trim() || 'imap.gmail.com';
    const imapPort = parseInt(document.getElementById('ec-imap-port')?.value || '993', 10);
    const smtpPort = parseInt(document.getElementById('ec-smtp-port')?.value || '465', 10);

    if (!emailAddr) return;
    const btn = document.getElementById('btn-save-email-connect');
    if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }

    try {
      await API.connectEmailAccount({
        email_address: emailAddr,
        display_name: displayName,
        imap_host: imapHost,
        imap_port: imapPort,
        smtp_host: 'smtp.gmail.com',
        smtp_port: smtpPort,
        app_password: appPassword || null
      });
      this.emailAccount = await API.getEmailAccount();
      this.closeEmailConnectModal();
      this.renderEmailsView();
      this.showToast(`Mailbox connected (${emailAddr})`);
    } catch (e) {
      this.showToast(`Connection error: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Save Mailbox Settings'; }
    }
  },

  async syncEmailsNow() {
    const btn = document.getElementById('btn-sync-emails');
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      const res = await API.syncEmails(25);
      this.emails = await API.getEmails({ limit: 150 });
      this.renderEmailsView();
      this.showToast(`Synced inbox: scanned ${res.scanned}, imported ${res.imported} new email(s)`);
    } catch (e) {
      this.showToast(e.message, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sync Inbox'; }
    }
  },

  async openComposeEmailModal(ctx = {}) {
    document.getElementById('em-ctx-deal-id').value = ctx.dealId || '';
    document.getElementById('em-ctx-company-id').value = ctx.companyId || '';
    document.getElementById('em-ctx-contact-id').value = ctx.contactId || '';
    document.getElementById('em-ctx-thread-id').value = ctx.threadId || '';
    document.getElementById('em-ctx-in-reply-to').value = ctx.inReplyTo || '';
    document.getElementById('em-to-input').value = ctx.toEmail || '';
    document.getElementById('em-cc-input').value = '';
    const subj = ctx.subject
      ? (ctx.subject.toLowerCase().startsWith('re:') ? ctx.subject : `Re: ${ctx.subject}`)
      : '';
    document.getElementById('em-subject-input').value = subj;
    document.getElementById('em-body-input').value = '';

    const fromEl = document.getElementById('em-from-preview');
    if (fromEl) {
      if (this.emailAccount && this.emailAccount.email_address) {
        const disp = this.emailAccount.display_name || this.currentUser?.name || 'Sama';
        fromEl.innerHTML = `<span class="text-slate-400">From:</span> <span class="font-semibold text-teal-800">${this._escapeHtml(disp)} &lt;${this._escapeHtml(this.emailAccount.email_address)}&gt;</span>`;
      } else {
        fromEl.innerHTML = `<span class="text-amber-700 font-semibold">Mailbox not connected — <button type="button" onclick="App.closeComposeEmailModal(); App.openEmailConnectModal();" class="underline">Connect Gmail</button></span>`;
      }
    }

    this._composeFiles = [];
    const fileInput = document.getElementById('em-file-input');
    if (fileInput) fileInput.value = '';
    this.renderComposeFilesChips();

    const docsListEl = document.getElementById('em-attach-docs-list');
    if (docsListEl) {
      docsListEl.innerHTML = '';
      try {
        const docs = await API.getDocuments({
          deal_id: ctx.dealId || '',
          company_id: ctx.companyId || ''
        });
        const cleanDocs = (docs || []).filter(d => !/^image\d{2,3}\.(png|jpe?g|gif)$/i.test(d.title || d.file_name || ''));
        if (cleanDocs.length > 0) {
          docsListEl.innerHTML = `<span class="text-[10px] font-semibold text-slate-400 self-center mr-1">CRM Docs:</span>` + cleanDocs.map(d => `
            <label class="inline-flex items-center space-x-1.5 px-2.5 py-1 bg-slate-50 hover:bg-teal-50 border border-slate-200 rounded-full cursor-pointer text-[11px] text-slate-700 transition">
              <input type="checkbox" name="em-doc-attach" value="${d.id}" class="rounded border-slate-300 text-teal-600 focus:ring-0" />
              <span class="truncate max-w-[180px] font-medium">${this._escapeHtml(d.title)}</span>
            </label>
          `).join('');
        }
      } catch {
        docsListEl.innerHTML = '';
      }
    }

    document.getElementById('modal-compose-email')?.classList.remove('hidden');
  },

  async onComposeFilePick(input) {
    const files = Array.from(input?.files || []);
    for (const f of files) {
      if (f.size > 5 * 1024 * 1024) {
        this.showToast(`"${f.name}" exceeds 5 MB limit`, null, true);
        continue;
      }
      try {
        const dataUri = await this._readFileAsBase64(f);
        this._composeFiles.push({
          file_name: f.name,
          mime_type: f.type || 'application/octet-stream',
          file_size: f.size,
          content_b64: dataUri
        });
      } catch {
        this.showToast(`Could not read "${f.name}"`, null, true);
      }
    }
    if (input) input.value = '';
    this.renderComposeFilesChips();
  },

  removeComposeFile(idx) {
    if (Array.isArray(this._composeFiles)) {
      this._composeFiles.splice(idx, 1);
      this.renderComposeFilesChips();
    }
  },

  renderComposeFilesChips() {
    const el = document.getElementById('em-selected-files');
    if (!el) return;
    const files = this._composeFiles || [];
    el.innerHTML = files.map((f, idx) => {
      const kb = Math.max(1, Math.round((f.file_size || 0) / 1024));
      return `
        <span class="inline-flex items-center space-x-1.5 px-2.5 py-1 bg-teal-50 text-teal-800 border border-teal-200 rounded-full text-[11px] font-medium">
          <span class="truncate max-w-[180px]">${this._escapeHtml(f.file_name)}</span>
          <span class="text-[10px] text-teal-600">(${kb} KB)</span>
          <button type="button" onclick="App.removeComposeFile(${idx})" class="text-teal-700 hover:text-rose-600 font-bold leading-none ml-0.5">×</button>
        </span>
      `;
    }).join('');
  },

  closeComposeEmailModal() {
    document.getElementById('modal-compose-email')?.classList.add('hidden');
  },

  async generateEmailAiDraft() {
    const contactId = document.getElementById('em-ctx-contact-id')?.value || null;
    let dealId = document.getElementById('em-ctx-deal-id')?.value || null;
    const companyId = document.getElementById('em-ctx-company-id')?.value || null;
    if (!dealId) {
      const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
      const matchedDeal = dealsPool.find(d => (contactId && d.contact_id === contactId) || (companyId && d.company_id === companyId));
      if (matchedDeal) dealId = matchedDeal.id;
    }
    const subjectHint = document.getElementById('em-subject-input')?.value?.trim() || null;
    const bodyHint = document.getElementById('em-body-input')?.value?.trim() || null;
    const customInstructions = [
      subjectHint ? `Subject/Topic: ${subjectHint}` : '',
      bodyHint ? `Draft notes to refine: ${bodyHint}` : ''
    ].filter(Boolean).join(' | ') || null;

    const btn = document.querySelector('button[onclick="App.generateEmailAiDraft()"]');
    const origText = btn ? btn.textContent : 'Draft with AI';
    if (btn) { btn.disabled = true; btn.textContent = 'Drafting with AI...'; }

    try {
      const res = await API.aiDraftOutreach(
        contactId,
        dealId,
        'Email',
        'Professional & Warm NGO Partnership',
        customInstructions,
        companyId
      );
      const curSubj = document.getElementById('em-subject-input')?.value?.trim() || '';
      if (res?.subject && (!curSubj || !curSubj.toLowerCase().startsWith('re:'))) {
        document.getElementById('em-subject-input').value = res.subject;
      }
      if (res?.body || res?.draft) {
        document.getElementById('em-body-input').value = res.body || res.draft;
      }
      this.showToast('Professional AI draft generated');
    } catch (e) {
      this.showToast(`AI Draft error: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = origText; }
    }
  },

  async submitComposeEmail() {
    const toRaw = document.getElementById('em-to-input')?.value || '';
    const ccRaw = document.getElementById('em-cc-input')?.value || '';
    const subject = document.getElementById('em-subject-input')?.value?.trim() || '(no subject)';
    const bodyText = document.getElementById('em-body-input')?.value?.trim() || '';
    const mode = 'smtp';

    const toEmails = toRaw.split(',').map(s => s.trim()).filter(Boolean);
    const ccEmails = ccRaw.split(',').map(s => s.trim()).filter(Boolean);
    const docIds = Array.from(document.querySelectorAll('input[name="em-doc-attach"]:checked')).map(el => el.value);

    const btn = document.getElementById('btn-send-email');
    if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }

    try {
      const res = await API.sendEmail({
        to_emails: toEmails,
        cc_emails: ccEmails,
        subject,
        body_text: bodyText,
        deal_id: document.getElementById('em-ctx-deal-id')?.value || null,
        company_id: document.getElementById('em-ctx-company-id')?.value || null,
        contact_id: document.getElementById('em-ctx-contact-id')?.value || null,
        thread_id: document.getElementById('em-ctx-thread-id')?.value || null,
        in_reply_to: document.getElementById('em-ctx-in-reply-to')?.value || null,
        attachment_doc_ids: docIds,
        inline_attachments: (this._composeFiles || []).map(f => ({
          file_name: f.file_name,
          mime_type: f.mime_type,
          content_b64: f.content_b64
        })),
        delivery_mode: mode
      });
      this.closeComposeEmailModal();
      this.emails = await API.getEmails({ limit: 150 });
      this.renderEmailsView();
      if (this.activeRecordId) {
        await this.setRecordTab('emails');
      }
      this.showToast(res.status === 'sent' ? 'Email sent via SMTP & logged to CRM' : 'Email logged to CRM thread');
    } catch (e) {
      this.showToast(`Email failed: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Send Email'; }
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
        matches.push({ type: 'Contact', title: name, sub: c.email || '', action: () => { App.closeCmdK(); App.openContactDetail(c.id); } });
      }
    });
    this.companies.forEach(co => {
      if (co.name.toLowerCase().includes(q)) {
        matches.push({ type: 'Partner Org', title: co.name, sub: co.industry || 'Organization', action: () => { App.closeCmdK(); App.openCompanyDetail(co.id); } });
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
        this.closeAddDocumentModal();
        this.closeComposeEmailModal();
        this.closeEmailConnectModal();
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
