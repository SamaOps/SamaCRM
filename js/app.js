// Main application logic for the Sama CRM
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
  activePipelineId: null,
  viewMode: 'board',
  filterOwner: 'all',
  filterSourceOrigin: 'all',
  filterDonationType: 'all',
  filterTemperature: 'all',
  filterPriority: 'all',
  filterLeadership: false,
  meta: null,
  homeOverview: null,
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
    // 1. Restore a signed session (older sessions without a token must sign in again)
    const session = API.getSession();
    if (session && session.user && session.user.id && session.token) {
      this.currentUser = session.user;
      this.activeScope = (this.currentUser.role === 'Member') ? 'my' : 'all';
    } else {
      localStorage.removeItem('sama_crm_session');
      this.currentUser = null;
    }

    this.setupKeyboard();

    // 2. Enforce Authentication Gate
    if (this.currentUser) {
      this.showApp();
      // Draw the last known data at once (kept on this device), then refresh it in the background
      const cached = this.readCache();
      if (cached) {
        try { this.applyBootstrap(cached, { fromCache: true }); } catch (e) { console.warn('Cached data skipped:', e); }
      }
      this.navigate(this.savedModule());
      await this.refreshData({ initial: true });
    } else {
      this.showLoginGate();
    }
  },

  handleSessionExpired() {
    if (!this.currentUser) return;
    this.currentUser = null;
    this.clearCache();
    this.showLoginGate();
    this.showLoginStatus('Your session has expired. Please sign in again.', 'info');
  },

  showLoginGate() {
    document.documentElement.classList.remove('signed-in', 'data-loading', 'data-syncing');
    document.getElementById('auth-gate-screen')?.classList.remove('hidden', 'signing-in');
    document.getElementById('app-container')?.classList.add('hidden');
    document.getElementById('mobile-bottom-nav')?.classList.add('hidden');
    this.initGoogleAuth();
  },

  showApp() {
    document.documentElement.classList.add('signed-in');
    document.getElementById('auth-gate-screen')?.classList.add('hidden');
    document.getElementById('auth-gate-screen')?.classList.remove('signing-in');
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
      if (res && res.user && res.token) await this.completeSignIn(res);
    } catch (e) {
      console.error('Direct login error:', e);
      this.showLoginStatus(e.message || 'Sign-in failed', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  logout() {
    localStorage.removeItem('sama_crm_session');
    this.clearCache();
    this.currentUser = null;
    this.activeScope = 'all';
    this.toggleUserMenu(false);
    try { if (window.google && google.accounts) google.accounts.id.disableAutoSelect(); } catch (e) {}
    this.showLoginGate();
    this.showToast('You have been logged out.');
  },

  // One request (/api/bootstrap) brings everything the screens need; only the visible screen is drawn.
  async refreshData(opts = {}) {
    if (!this.currentUser) return;
    const root = document.documentElement;
    root.classList.add(this._hasData ? 'data-syncing' : 'data-loading');
    try {
      const data = await API.getBootstrap(!this.meta);
      if (!this.currentUser) return;
      if (this.meta && !data.meta) data.meta = this.meta;
      this.applyBootstrap(data);
      this.writeCache(data);
    } catch (e) {
      if (!this.currentUser) return; // session expired: the sign-in screen is already showing
      console.error('Failed to load CRM data from backend:', e);
      this.showToast(e.message || 'Could not load CRM data.', null, true);
    } finally {
      root.classList.remove('data-loading', 'data-syncing');
    }
  },

  applyBootstrap(data, opts = {}) {
    const pipelinesData = data.pipelines || { pipelines: [], all_stages: [] };
    this.users = data.users || [];
    this.pipelines = pipelinesData.pipelines || [];
    this.stages = pipelinesData.all_stages || [];
    this.allDeals = data.deals || [];
    this.contacts = data.contacts || [];
    this.companies = data.companies || [];
    this.tasks = data.tasks || [];
    this.products = data.products || [];
    this.emails = data.emails || [];
    this.emailAccount = data.email_account || { connected: false };
    this.meta = data.meta || this.meta || this.defaultMeta();
    this.homeOverview = data.home || null;
    this.ensureActivePipeline();
    this.deals = this.dealsFor(this.activePipelineId, this.filterOwner);
    this._hasData = true;

    this.renderPipelinePills();
    this.populatePipelineSelects();
    this.renderUser();
    this.renderNotifications();
    this.renderCurrentModule();
  },

  // Pipeline / owner filtering happens in the browser: every record the user may see is already loaded.
  dealsFor(pipelineId, ownerId) {
    const all = this.allDeals || [];
    return all.filter(d => (!pipelineId || pipelineId === 'master' || d.pipeline_id === pipelineId)
      && (!ownerId || ownerId === 'all' || d.owner_id === ownerId));
  },

  // Only the screen on display is drawn; the others are drawn when opened (see navigate).
  renderCurrentModule() {
    const m = this.currentModule;
    if (m === 'home') this.renderHome();
    else if (m === 'pipelines') this.renderBoard();
    else if (m === 'contacts') this.renderContacts();
    else if (m === 'companies') this.renderCompanies();
    else if (m === 'products') this.renderProducts();
    else if (m === 'activities') this.renderActivities();
    else if (m === 'emails') this.renderEmailsView();
    else if (m === 'reports') this.renderReports();
    else if (m === 'settings') this.renderSettings();
    if (m !== 'pipelines') { try { this.updatePipelineCounts(); } catch (e) {} }
    this.updateSidebarBadges();
  },

  // Sidebar counts for screens that have not been opened yet (each screen refines its own count when drawn)
  updateSidebarBadges() {
    const me = this.currentUser && this.currentUser.id;
    const mine = this.activeScope === 'my' || (this.currentUser && this.currentUser.role === 'Member');
    const set = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = n; };
    const deals = this.allDeals || [];
    set('badge-deals', deals.length);
    if (this.currentModule !== 'contacts') set('badge-contacts', mine ? this.contacts.filter(c => c.owner_id === me).length : this.contacts.length);
    if (this.currentModule !== 'companies') {
      const n = mine
        ? this.companies.filter(co => co.owner_id === me || deals.some(d => d.company_id === co.id && d.owner_id === me)).length
        : this.companies.length;
      set('badge-companies', n);
    }
  },

  savedModule() {
    const allowed = ['home', 'pipelines', 'contacts', 'companies', 'products', 'activities', 'emails', 'reports', 'sheets'];
    try {
      const m = localStorage.getItem('sama_crm_module');
      if (allowed.includes(m)) return m;
    } catch (e) {}
    return this.currentModule || 'pipelines';
  },

  // ---- Last-known data kept on this device (cleared on sign-out) ----------
  _cacheKey: 'sama_crm_cache_v1',
  readCache(any = false) {
    try {
      const raw = localStorage.getItem(this._cacheKey);
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (any) return c;
      if (!this.currentUser || c.__uid !== this.currentUser.id) return null;
      if (Date.now() - (c.__at || 0) > 7 * 24 * 3600 * 1000) return null;
      return c;
    } catch (e) { return null; }
  },
  writeCache(data) {
    if (!this.currentUser) return;
    const uid = this.currentUser.id;
    const save = () => {
      try {
        localStorage.setItem(this._cacheKey, JSON.stringify({ ...data, __uid: uid, __at: Date.now() }));
      } catch (e) {
        try { localStorage.removeItem(this._cacheKey); } catch (_) {}
      }
    };
    (window.requestIdleCallback || ((f) => setTimeout(f, 200)))(save);
  },
  clearCache() {
    try { localStorage.removeItem(this._cacheKey); } catch (e) {}
    this._hasData = false;
  },

  defaultMeta() {
    // Used only if the server cannot be reached; every real list comes from the database.
    return { contribution_types: [], fund_types: [], units: {}, programmes: [], decline_reasons: [], park_reasons: [],
             temperatures: [], priorities: [], org_categories: [], tracks: [], channels: [], master_groups: [],
             colors: {}, short_labels: {}, settings: {} };
  },

  // ---- Sign-in -----------------------------------------------------------
  // The Google button is drawn as soon as BOTH Google's script and our client id are ready.
  // The client id is remembered on this device, so on repeat visits only Google's script is awaited.
  async initGoogleAuth() {
    this._gsiRendered = false;
    this.setGoogleButtonState('loading');
    let cfg = null;
    try {
      cfg = JSON.parse(localStorage.getItem('sama_crm_auth_cfg') || 'null');
    } catch (e) { cfg = null; }
    if (cfg) { this.authConfig = cfg; this.onGsiLoad(); }
    try {
      const fresh = await API.getAuthConfig();
      this.authConfig = fresh;
      try { localStorage.setItem('sama_crm_auth_cfg', JSON.stringify({ client_id: fresh.client_id, enabled: fresh.enabled, domains: fresh.allowed_domains })); } catch (e) {}
    } catch (e) {
      console.warn('Auth config unavailable:', e);
      if (!this.authConfig) { this.setGoogleButtonState('error', 'Could not reach the CRM server. Check your connection and try again.'); return; }
    }
    const c = this.authConfig || {};
    // Password-less email login only exists in local development (ALLOW_DEV_LOGIN=1)
    document.getElementById('dev-login-section')?.classList.toggle('hidden', !c.dev_login);
    c.domains = c.domains || c.allowed_domains;
    if (c.domains && c.domains.length) {
      const el = document.getElementById('login-domain');
      if (el) el.textContent = c.domains.map(d => '@' + d).join(', ');
    }
    if (!c.client_id) {
      this.setGoogleButtonState(c.dev_login ? 'hidden' : 'error', 'Google sign-in is not configured on the server (GOOGLE_CLIENT_ID).');
      return;
    }
    this.onGsiLoad();
    // Google's script normally arrives in well under a second; after 8 s assume it was blocked.
    clearTimeout(this._gsiTimer);
    this._gsiTimer = setTimeout(() => {
      if (!this._gsiRendered && !this.currentUser) this.onGsiError();
    }, 8000);
  },

  // Called by the <script onload> of Google's SDK, and again once our config is known.
  onGsiLoad() {
    const c = this.authConfig;
    if (this._gsiRendered || this.currentUser || !c || !c.client_id) return;
    if (!(window.google && google.accounts && google.accounts.id)) return;
    const box = document.getElementById('google-btn-container');
    if (!box) return;
    try {
      google.accounts.id.initialize({
        client_id: c.client_id,
        callback: (res) => this.handleGoogleCredentialResponse(res),
        hd: (c.domains && c.domains.length === 1) ? c.domains[0] : undefined,
        auto_select: true,            // returning users who chose an account before go straight in
        cancel_on_tap_outside: true,
        itp_support: true,
        use_fedcm_for_prompt: true,
        context: 'signin'
      });
      box.innerHTML = '';
      const width = Math.min(400, Math.max(200, box.parentElement?.clientWidth || 320));
      google.accounts.id.renderButton(box, {
        theme: 'outline', size: 'large', width, text: 'continue_with', shape: 'rectangular', logo_alignment: 'left'
      });
      this._gsiRendered = true;
      clearTimeout(this._gsiTimer);
      this.setGoogleButtonState('ready');
      // One Tap: offers the signed-in Google account in the corner (no click needed for returning users)
      google.accounts.id.prompt();
    } catch (e) {
      console.warn('Google sign-in setup failed:', e);
      this.onGsiError();
    }
  },

  onGsiError() {
    if (this._gsiRendered || this.currentUser) return;
    this.setGoogleButtonState('error', "Google sign-in didn't load. A browser extension or network filter may be blocking accounts.google.com.");
  },

  retryGoogleSignIn() {
    this.setGoogleButtonState('loading');
    if (window.google && google.accounts && google.accounts.id) { this.initGoogleAuth(); return; }
    const old = document.querySelector('script[src^="https://accounts.google.com/gsi/client"]');
    if (old) old.remove();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client?r=' + Date.now();
    s.async = true;
    s.onload = () => { window.__gsiLoaded = true; this.onGsiLoad(); };
    s.onerror = () => this.onGsiError();
    document.head.appendChild(s);
    this.initGoogleAuth();
  },

  setGoogleButtonState(state, message) {
    const skel = document.getElementById('google-btn-skeleton');
    const box = document.getElementById('google-btn-container');
    const retry = document.getElementById('google-fallback-btn');
    skel?.classList.toggle('hidden', state !== 'loading');
    if (box) { box.classList.toggle('hidden', state !== 'ready'); box.classList.toggle('flex', state === 'ready'); }
    retry?.classList.toggle('hidden', state !== 'error');
    if (state === 'error') this.showLoginStatus(message, 'error');
    else if (state === 'ready' || state === 'loading') this.showLoginStatus(null);
  },

  showLoginStatus(message, kind = 'info') {
    const el = document.getElementById('login-status');
    if (!el) return;
    if (!message) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    const styles = {
      error: 'bg-rose-50 text-rose-800 border border-rose-200',
      info: 'bg-slate-50 text-slate-700 border border-slate-200',
      busy: 'bg-teal-50 text-teal-800 border border-teal-200'
    };
    el.className = `mt-3 text-[11px] rounded-xl px-3 py-2 text-left flex items-start space-x-2 ${styles[kind] || styles.info}`;
    el.innerHTML = `${kind === 'busy' ? '<span class="login-spinner mt-0.5 shrink-0"></span>' : ''}<span></span>`;
    el.lastElementChild.textContent = message;
  },

  async completeSignIn(res) {
    this.currentUser = res.user;
    localStorage.setItem('sama_crm_session', JSON.stringify({ user: res.user, token: res.token }));
    // A different person signing in on this device must never see the previous person's cached data
    const cached = this.readCache(true);
    if (cached && cached.__uid !== res.user.id) this.clearCache();
    this.activeScope = (this.currentUser.role === 'Member') ? 'my' : 'all';
    this.showLoginStatus(null);
    this.showApp();
    this.navigate(this.savedModule());
    await this.refreshData({ initial: true });
    this.showToast(`Signed in as ${res.user.name}`);
  },

  async handleGoogleCredentialResponse(response) {
    if (!response || !response.credential) return;
    const gate = document.getElementById('auth-gate-screen');
    gate?.classList.add('signing-in');
    this.showLoginStatus('Signing you in…', 'busy');
    try {
      const res = await API.loginGoogle(response.credential);
      if (res && res.user) await this.completeSignIn(res);
    } catch (e) {
      console.error('Google login error:', e);
      this.showLoginStatus(e.message || 'Google sign-in failed. Please try again.', 'error');
    } finally {
      gate?.classList.remove('signing-in');
    }
  },

  triggerGoogleLogin() {
    if (window.google && window.google.accounts) google.accounts.id.prompt();
    else this.retryGoogleSignIn();
  },

  navigate(module) {
    this.currentModule = module;
    try { localStorage.setItem('sama_crm_module', module); } catch (e) {}
    const breadcrumb = document.getElementById('module-breadcrumb');
    if (breadcrumb) {
      const labels = {
        home: 'Home Dashboard',
        pipelines: 'Pipelines',
        contacts: 'Contacts',
        companies: 'Organisations',
        products: 'Programmes',
        sheets: 'Sheet view',
        settings: 'Settings',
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
    if (module === 'sheets') this.loadSheetLayout();
    if (module === 'settings') this.renderSettings();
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

    document.getElementById('user-menu-admin')?.classList.toggle('hidden', isMember);
    document.getElementById('nav-settings')?.classList.toggle('hidden', isMember);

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

    // 2. Contribution type filter: answers "laptops, CSR funds, or both?" with live counts
    const dtSelect = document.getElementById('filter-donation-type');
    if (dtSelect) {
      const prev = this.filterDonationType || 'all';
      const buckets = this.contributionFilterBuckets();
      dtSelect.innerHTML = `<option value="all">All contribution types (${scopePool.length})</option>` +
        buckets.map(b => `<option value="${b.val}">${b.label} (${scopePool.filter(d => this.matchesContributionFilter(d, b.val)).length})</option>`).join('');
      if ([...dtSelect.options].some(o => o.value === prev)) dtSelect.value = prev;
    }

    // Priority filter (values from Settings → Lists)
    const pSelect = document.getElementById('filter-priority');
    if (pSelect) {
      const prev = this.filterPriority || 'all';
      pSelect.innerHTML = `<option value="all">Any priority</option>` +
        ((this.meta && this.meta.priorities) || []).map(p => `<option value="${p}">${p} (${scopePool.filter(d => d.priority === p).length})</option>`).join('');
      if ([...pSelect.options].some(o => o.value === prev)) pSelect.value = prev;
    }

    // 3. Temperature filter
    const tSelect = document.getElementById('filter-temperature');
    if (tSelect) {
      const prev = this.filterTemperature || 'all';
      const temps = (this.meta && this.meta.temperatures) || [];
      tSelect.innerHTML = `<option value="all">Any temperature</option>` +
        temps.map(t => `<option value="${t}">${t} (${scopePool.filter(d => d.temperature === t).length})</option>`).join('');
      if ([...tSelect.options].some(o => o.value === prev)) tSelect.value = prev;
    }

    // 4. Reset button visibility
    const resetBtn = document.getElementById('btn-reset-filters');
    if (resetBtn) {
      const hasActive = (this.filterOwner !== 'all') || (this.filterSourceOrigin !== 'all') || (this.filterDonationType !== 'all')
        || (this.filterTemperature !== 'all') || (this.filterPriority !== 'all') || this.filterOverdue || this.filterLeadership;
      resetBtn.classList.toggle('hidden', !hasActive);
    }
  },

  async resetPipelineFilters() {
    this.filterOwner = 'all';
    this.filterSourceOrigin = 'all';
    this.filterDonationType = 'all';
    this.filterTemperature = 'all';
    this.filterPriority = 'all';
    this.filterOverdue = false;
    this.filterLeadership = false;
    this.sortDealsBy = 'date_asc';
    ['filter-owner', 'filter-source-origin', 'filter-donation-type', 'filter-temperature', 'filter-priority'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = 'all';
    });
    const sortSel = document.getElementById('sort-deals');
    if (sortSel) sortSel.value = 'date_asc';
    this.paintToggle('filter-overdue-btn', 'overdue-dot', false, 'red');
    this.paintToggle('filter-leadership-btn', 'leadership-dot', false, 'amber');
    this.deals = this.dealsFor(this.activePipelineId, 'all');
    this.renderBoard();
  },

  paintToggle(btnId, dotId, on, color) {
    const btn = document.getElementById(btnId);
    const dot = document.getElementById(dotId);
    if (btn) btn.className = on
      ? `h-8 px-2.5 rounded-lg text-xs font-semibold border border-${color}-300 bg-${color}-50 text-${color}-800 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition`
      : 'h-8 px-2.5 rounded-lg text-xs font-medium border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 flex items-center space-x-1.5 whitespace-nowrap shrink-0 transition';
    if (dot) dot.className = on ? `w-2 h-2 rounded-full bg-${color}-500` : 'w-2 h-2 rounded-full bg-slate-300';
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
    this.renderPipelinePills();
    this.deals = this.dealsFor(pipelineId, this.filterOwner);
    this.renderBoard();
  },

  pipelineName(id) {
    return (this.pipelines.find(p => p.id === id) || {}).name || id || '';
  },

  pipelineColor(id) {
    return (this.pipelines.find(p => p.id === id) || {}).color || '#0f766e';
  },

  // Make sure the active pipeline exists (pipelines are created/deleted in Settings)
  ensureActivePipeline() {
    const ids = this.pipelines.map(p => p.id);
    const fallback = (this.meta && this.meta.settings && this.meta.settings.default_pipeline_id) || ids[0] || 'master';
    if (!this.activePipelineId || (this.activePipelineId !== 'master' && !ids.includes(this.activePipelineId))) {
      this.activePipelineId = ids.includes(fallback) ? fallback : (ids[0] || 'master');
    }
  },

  renderPipelinePills() {
    const box = document.getElementById('pipeline-pills');
    if (!box) return;
    const items = [...this.pipelines.map(p => ({ id: p.id, name: p.name, color: p.color || '#0f766e' })), { id: 'master', name: 'All pipelines', color: '#64748b' }];
    box.innerHTML = items.map(p => {
      const on = p.id === this.activePipelineId;
      return `<button type="button" onclick="App.setPipeline('${p.id}')" id="pipe-pill-${p.id}" class="pipe-pill h-7 px-2.5 rounded-lg text-xs transition flex items-center space-x-1.5 whitespace-nowrap ${on ? 'bg-white shadow-xs font-bold' : 'font-medium text-slate-600 hover:text-slate-900'}" ${on ? `style="color:${p.color}"` : ''}>
        <span class="w-2 h-2 rounded-full shrink-0" style="background:${p.color}"></span>
        <span>${this._escapeHtml(p.name)}</span>
        <span id="pipe-count-${p.id}" class="ml-1 px-1.5 rounded-full text-[10px] font-bold ${on ? '' : 'bg-slate-200 text-slate-700'}" ${on ? `style="background:${p.color}22;color:${p.color}"` : ''}>0</span>
      </button>`;
    }).join('');
    this.updatePipelineCounts();
  },

  updatePipelineCounts() {
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const pool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const scoped = (this.activeScope === 'my' || isMember) ? pool.filter(d => d.owner_id === this.currentUser.id) : pool;
    this.pipelines.forEach(p => {
      const el = document.getElementById(`pipe-count-${p.id}`);
      if (el) el.textContent = scoped.filter(d => d.pipeline_id === p.id).length;
    });
    const m = document.getElementById('pipe-count-master');
    if (m) m.textContent = scoped.length;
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
    this.filterTemperature = document.getElementById('filter-temperature')?.value || 'all';
    this.filterPriority = document.getElementById('filter-priority')?.value || 'all';
    this.sortDealsBy = document.getElementById('sort-deals')?.value || this.sortDealsBy || 'date_asc';
    this.deals = this.dealsFor(this.activePipelineId, this.filterOwner);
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
    this.paintToggle('filter-overdue-btn', 'overdue-dot', this.filterOverdue, 'red');
    this.renderBoard();
  },

  toggleLeadershipFilter() {
    this.filterLeadership = !this.filterLeadership;
    this.paintToggle('filter-leadership-btn', 'leadership-dot', this.filterLeadership, 'amber');
    this.renderBoard();
  },

  // Scoping: My Partnerships vs All Team (Role-Enforced)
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

  // ---- Contribution types (a record can have several: e.g. laptops + CSR funds) ----
  dealTypes(deal) {
    if (!deal) return [];
    let t = deal.contribution_types;
    if (typeof t === 'string') { try { t = JSON.parse(t); } catch (_) { t = []; } }
    return Array.isArray(t) ? t : [];
  },

  isFundType(t) {
    return ((this.meta && this.meta.fund_types) || []).includes(t);
  },

  contributionFilterBuckets() {
    const types = (this.meta && this.meta.contribution_types) || [];
    const deviceTypes = types.filter(t => ((this.meta && this.meta.units) || {})[t] === 'devices');
    const combos = deviceTypes.length ? [
      { val: 'laptops_only', label: `${deviceTypes[0]} only` },
      { val: 'funds_only', label: 'Funds only' },
      { val: 'laptops_funds', label: `${(this.meta.short_labels || {})[deviceTypes[0]] || deviceTypes[0]} + Funds` },
    ] : [];
    return [...combos, ...types.map(t => ({ val: t, label: `Any ${t}` })), { val: 'none', label: 'Not set' }];
  },

  matchesContributionFilter(deal, val) {
    if (!val || val === 'all') return true;
    const types = this.dealTypes(deal);
    const units = (this.meta && this.meta.units) || {};
    const devices = types.some(t => units[t] === 'devices');
    const funds = types.some(t => this.isFundType(t));
    switch (val) {
      case 'laptops_only': return devices && !funds;
      case 'funds_only': return funds && !devices;
      case 'laptops_funds': return devices && funds;
      case 'none': return types.length === 0;
      default: return types.includes(val);
    }
  },

  lookupColor(kind, value, fallback = '#64748b') {
    return ((this.meta && this.meta.colors) || {})[`${kind}:${value}`] || fallback;
  },

  colorChip(label, color, title = '', strong = false) {
    const c = color || '#64748b';
    const style = strong ? `background:${c};color:#fff;border-color:${c}` : `background:${c}14;color:${c};border-color:${c}55`;
    return `<span title="${this._escapeHtml(title || label)}" class="text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap" style="${style}">${this._escapeHtml(label)}</span>`;
  },

  contributionChip(t) {
    const short = ((this.meta && this.meta.short_labels) || {})[t] || t;
    return this.colorChip(short, this.lookupColor('contribution_type', t), t);
  },

  getDonationBadgeHtml(dealOrLabel) {
    const deal = (dealOrLabel && typeof dealOrLabel === 'object') ? dealOrLabel : { donation_type: dealOrLabel || '' };
    const types = this.dealTypes(deal);
    if (!types.length) return `<span class="text-[9px] font-medium px-1.5 py-0.5 rounded bg-slate-50 text-slate-400 border border-slate-200 whitespace-nowrap">Not specified yet</span>`;
    return types.map(t => this.contributionChip(t)).join(' ');
  },

  temperatureChip(t) {
    if (!t) return '';
    return this.colorChip(t, this.lookupColor('temperature', t));
  },

  priorityChip(p) {
    if (!p) return '';
    return this.colorChip(p, this.lookupColor('priority', p, '#334155'), `Priority ${p}`, true);
  },

  daysSince(isoDate) {
    if (!isoDate) return null;
    const d = new Date(String(isoDate).slice(0, 10) + 'T00:00:00');
    if (isNaN(d)) return null;
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  },

  nextDue(d) {
    // Closed / not-now / contributing records have no follow-up due date
    if (this.dealStageType(d) !== 'open') return d.next_step_due || '';
    return d.next_step_due || d.closing_date || '';
  },

  dealStageType(d) {
    return d.stage_type || this.getStage(d.stage_id).stage_type || 'open';
  },

  getFilteredDeals() {
    const today = new Date().toISOString().slice(0, 10);
    const filtered = this.deals.filter(d => {
      if (this.filterOverdue && !(this.dealStageType(d) === 'open' && this.nextDue(d) && this.nextDue(d) < today)) return false;
      if (this.filterLeadership && !d.needs_leadership) return false;
      if (this.activeScope === 'my' && this.currentUser && d.owner_id !== this.currentUser.id) return false;
      if (this.filterSourceOrigin === 'tracker' && !this.isFromTracker(d.source)) return false;
      if (this.filterSourceOrigin === 'manual' && this.isFromTracker(d.source)) return false;
      if (!this.matchesContributionFilter(d, this.filterDonationType)) return false;
      if (this.filterTemperature !== 'all' && d.temperature !== this.filterTemperature) return false;
      if (this.filterPriority !== 'all' && d.priority !== this.filterPriority) return false;
      return true;
    });

    const sortKey = this.sortDealsBy || 'date_asc';
    const prioRank = p => ({ P0: 0, P1: 1, P2: 2 }[p] ?? 3);
    const name = d => (this.getCompany(d.company_id).name || d.title || '').toLowerCase();
    return filtered.slice().sort((a, b) => {
      if (sortKey === 'priority') return prioRank(a.priority) - prioRank(b.priority) || name(a).localeCompare(name(b));
      if (sortKey === 'last_activity') return String(a.last_activity_at || '0').localeCompare(String(b.last_activity_at || '0'));
      if (sortKey === 'donation_type') return this.dealTypes(a).join().localeCompare(this.dealTypes(b).join()) || name(a).localeCompare(name(b));
      if (sortKey === 'company_asc') return name(a).localeCompare(name(b));
      if (sortKey === 'stage_order') return (this.getStage(a.stage_id).stage_order || 0) - (this.getStage(b.stage_id).stage_order || 0);
      // default: next step due, undated last; P0 first on ties
      return (this.nextDue(a) || '9999').localeCompare(this.nextDue(b) || '9999') || prioRank(a.priority) - prioRank(b.priority);
    });
  },

  renderDealCardHtml(d, stage, isMaster) {
    const company = this.getCompany(d.company_id);
    const contact = this.getContact(d.contact_id);
    const owner = this.getUser(d.owner_id);
    const today = new Date().toISOString().slice(0, 10);
    const stype = this.dealStageType(d);
    const due = this.nextDue(d);
    const isOverdue = stype === 'open' && due && due < today;
    const days = this.daysSince(d.last_activity_at);
    const daysCls = (days === null || stype !== 'open') ? 'text-slate-400' : (days > 21 ? 'text-rose-600 font-bold' : (days > 10 ? 'text-amber-700 font-semibold' : 'text-slate-500'));
    const pipeBadge = isMaster ? `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border" style="color:${this.pipelineColor(d.pipeline_id)};border-color:${this.pipelineColor(d.pipeline_id)}55;background:${this.pipelineColor(d.pipeline_id)}12">${this._escapeHtml(this.pipelineName(d.pipeline_id))}</span>` : '';
    const orgName = d.company_name || (company.id ? company.name : '');
    const showTitle = d.title && d.title !== orgName;
    const received = [];
    if (Number(d.devices_received) > 0) received.push(`${Number(d.devices_received).toLocaleString('en-IN')} devices`);
    if (Number(d.amount_received) > 0) received.push(`₹${Number(d.amount_received).toLocaleString('en-IN')}`);
    if (Number(d.volunteer_hours_received) > 0) received.push(`${Number(d.volunteer_hours_received)} vol. hrs`);
    const contribLine = Number(d.contribution_count) > 0
      ? `<div class="mt-1.5 text-[10px] font-semibold text-emerald-700">${d.contribution_count} contribution${d.contribution_count > 1 ? 's' : ''}${received.length ? ' · ' + received.join(' · ') : ''}</div>` : '';

    return `
      <div id="card-${d.id}" draggable="true" ondragstart="App.onDragStart('${d.id}')" onclick="App.openRecordDetail('${d.id}')"
           class="deal-card bg-white p-3 rounded-xl border ${d.needs_leadership ? 'border-amber-300' : 'border-slate-200/90'} cursor-grab active:cursor-grabbing hover:border-teal-400 transition">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-semibold text-[12.5px] text-slate-900 leading-snug truncate">${this._escapeHtml(orgName || d.title)}</div>
            ${showTitle ? `<div class="text-[10.5px] text-slate-500 truncate">${this._escapeHtml(d.title)}</div>` : ''}
          </div>
          <div class="flex items-center gap-1 shrink-0">${this.priorityChip(d.priority)}${d.needs_leadership ? '<span title="Needs leadership input" class="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">Leadership</span>' : ''}</div>
        </div>
        <div class="mt-1.5 flex flex-wrap items-center gap-1">${pipeBadge}${this.temperatureChip(stype === 'open' ? d.temperature : '')}${this.getDonationBadgeHtml(d)}</div>
        ${d.next_step ? `<div class="mt-2 text-[11px] text-slate-700 leading-snug line-clamp-2"><span class="text-slate-400">Next:</span> ${this._escapeHtml(d.next_step)}</div>` : ''}
        ${contribLine}
        <div class="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[10px]">
          <span class="truncate text-slate-500" title="Main contact">${contact && contact.id ? this._escapeHtml(this.formatContactName(contact)) : '<span class="text-slate-300">No contact</span>'}</span>
          <div class="flex items-center gap-2 shrink-0">
            ${days !== null ? `<span class="${daysCls}" title="Days since last contact">${days}d</span>` : ''}
            ${due && stype === 'open' ? `<span class="${isOverdue ? 'text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded font-bold' : 'text-slate-500'}" title="Next step due">${due.slice(5)}</span>` : ''}
            ${this.getOwnerAvatarHtml(owner)}
          </div>
        </div>
      </div>`;
  },

  renderBoard() {
    this.updatePipelineCounts();
    this.updateDynamicFilterOptions();
    const filtered = this.getFilteredDeals();
    const countEl = document.getElementById('pipeline-deals-count');
    if (countEl) countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'record' : 'records'}`;
    const badge = document.getElementById('badge-deals');
    if (badge) badge.textContent = (this.allDeals || this.deals).length;

    const isMaster = this.activePipelineId === 'master';
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const groups = (this.meta && this.meta.master_groups) || this.defaultMeta().master_groups;
    const stages = isMaster
      ? groups.map(g => ({ id: `master_${g.group}`, name: g.name, color: g.color, master_group: g.group, stage_type: g.group === 7 ? 'lost' : (g.group >= 5 ? 'won' : 'open') }))
      : this.stages.filter(s => s.pipeline_id === this.activePipelineId).sort((a, b) => a.stage_order - b.stage_order);

    const container = document.getElementById('board-container');
    if (!container) return;

    const stagesHtml = stages.map(stage => {
      const colDeals = isMaster
        ? filtered.filter(d => (d.master_group || this.getStage(d.stage_id).master_group) === stage.master_group)
        : filtered.filter(d => d.stage_id === stage.id);
      const typeHint = { won: 'Partner / contribution', lost: 'Closed', parked: 'Not now' }[stage.stage_type] || '';
      return `
        <div class="kanban-col flex flex-col rounded-xl bg-slate-200/55 border border-slate-200/90" ondragover="App.onDragOver(event, '${stage.id}')" ondrop="App.onDrop(event, '${stage.id}')">
          <div class="px-3 py-2.5 bg-white rounded-t-xl border-b border-slate-200 flex items-center justify-between gap-2 sticky top-0 z-10 shadow-2xs">
            <div class="flex items-center space-x-2 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color: ${stage.color}"></span>
              <div class="min-w-0">
                <div class="font-semibold text-xs text-slate-800 leading-tight line-clamp-2" title="${this._escapeHtml(stage.name)}">${this._escapeHtml(stage.name)}</div>
                ${typeHint ? `<div class="text-[9px] uppercase tracking-wider text-slate-400 font-bold">${typeHint}</div>` : ''}
              </div>
              <span class="text-[10px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.5 rounded-full shrink-0">${colDeals.length}</span>
            </div>
            <div class="flex items-center space-x-0.5 shrink-0">
              ${!isMaster ? `<button onclick="App.openAddDealModal('${stage.id}')" title="Add to ${this._escapeHtml(stage.name)}" class="w-6 h-6 flex items-center justify-center hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded transition font-bold text-sm">+</button>` : ''}
              ${(!isMaster && !isMember) ? `
                <div class="relative inline-block text-left">
                  <button type="button" onclick="App.toggleStageMenu(event, '${stage.id}')" title="Stage settings" class="w-6 h-6 flex items-center justify-center hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded transition text-xs font-bold leading-none">⋮</button>
                  <div id="stage-menu-${stage.id}" class="stage-menu-dropdown hidden absolute right-0 mt-1 w-36 bg-white border border-slate-200 rounded-xl shadow-lg z-30 py-1 text-xs">
                    <button type="button" onclick="App.openEditStageModal('${stage.id}')" class="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 font-medium">Edit stage</button>
                    ${colDeals.length === 0 ? `<button type="button" onclick="App.deleteStage('${stage.id}')" class="w-full text-left px-3 py-1.5 hover:bg-red-50 text-red-600 font-medium">Delete stage</button>` : ''}
                  </div>
                </div>` : ''}
            </div>
          </div>
          <div class="p-2 flex-1 overflow-y-auto space-y-2 min-h-[140px]">
            ${colDeals.map(d => this.renderDealCardHtml(d, stage, isMaster)).join('')}
            ${colDeals.length === 0 ? `<div class="h-20 border-2 border-dashed border-slate-200 rounded-xl flex items-center justify-center text-[11px] text-slate-400">Drop here</div>` : ''}
          </div>
        </div>`;
    });

    const addStageHtml = (!isMaster && !isMember) ? `
      <div class="min-w-[200px] max-w-[220px] flex flex-col pt-1 shrink-0">
        <button type="button" onclick="App.openAddStageModal()" class="w-full h-11 border-2 border-dashed border-slate-300 hover:border-teal-500 rounded-xl flex items-center justify-center space-x-2 text-slate-500 hover:text-teal-700 hover:bg-teal-50/50 transition font-semibold text-xs shadow-2xs">
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 5v14M5 12h14"/></svg>
          <span>Add stage</span>
        </button>
      </div>` : '';
    container.innerHTML = stagesHtml.join('') + addStageHtml;

    // List view
    const tbody = document.getElementById('list-deals-tbody');
    if (tbody) {
      const today = new Date().toISOString().slice(0, 10);
      tbody.innerHTML = filtered.map(d => {
        const st = this.getStage(d.stage_id);
        const comp = this.getCompany(d.company_id);
        const ct = this.getContact(d.contact_id);
        const owner = this.getUser(d.owner_id);
        const days = this.daysSince(d.last_activity_at);
        const due = this.nextDue(d);
        const overdue = this.dealStageType(d) === 'open' && due && due < today;
        const pipeLabel = this.pipelineName(d.pipeline_id);
        return `
          <tr class="hover:bg-slate-50 transition cursor-pointer" onclick="App.openRecordDetail('${d.id}')">
            <td class="py-2 px-3">
              <div class="font-semibold text-slate-900">${this._escapeHtml(d.company_name || d.title)}</div>
              <div class="text-[10px] text-slate-400">${pipeLabel}${d.title && d.title !== d.company_name ? ' · ' + this._escapeHtml(d.title) : ''}</div>
            </td>
            <td class="py-2 px-3 text-slate-600">${ct && ct.id ? this._escapeHtml(this.formatContactName(ct)) : '—'}</td>
            <td class="py-2 px-3"><div class="flex flex-wrap gap-1">${this.getDonationBadgeHtml(d)}</div></td>
            <td class="py-2 px-3"><span class="px-2 py-0.5 rounded text-[10px] font-semibold text-white whitespace-nowrap" style="background-color: ${st.color}">${this._escapeHtml(st.name)}</span> ${this.temperatureChip(this.dealStageType(d) === 'open' ? d.temperature : '')}</td>
            <td class="py-2 px-3">${this.priorityChip(d.priority) || '—'}</td>
            <td class="py-2 px-3 max-w-[260px]"><div class="truncate text-slate-700" title="${this._escapeHtml(d.next_step || '')}">${this._escapeHtml(d.next_step || '—')}</div><div class="text-[10px] ${overdue ? 'text-rose-600 font-bold' : 'text-slate-400'}">${due && this.dealStageType(d) === 'open' ? 'Due ' + due : ''}</div></td>
            <td class="py-2 px-3 ${days !== null && days > 21 && this.dealStageType(d) === 'open' ? 'text-rose-600 font-semibold' : 'text-slate-500'}">${days !== null ? days + ' days ago' : '—'}</td>
            <td class="py-2 px-3 text-slate-700"><div class="flex items-center space-x-1.5">${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}<span>${this._escapeHtml(owner.name)}</span></div></td>
          </tr>`;
      }).join('') || `<tr><td colspan="8" class="py-10 text-center text-slate-400">No records match these filters.</td></tr>`;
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
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = this.deals.find(d => d.id === this.draggedDealId) || pool.find(d => d.id === this.draggedDealId);
    this.draggedDealId = null;
    if (!deal) return;

    let finalStageId = targetStageId;
    if (targetStageId.startsWith('master_')) {
      // Master view: drop into the first stage of the record's own pipeline in that group
      const group = parseInt(targetStageId.split('_')[1], 10);
      const matched = this.stages.filter(s => s.pipeline_id === deal.pipeline_id && s.master_group === group)
        .sort((a, b) => a.stage_order - b.stage_order)[0];
      if (!matched) {
        this.showToast('That column has no stage in this pipeline', null, true);
        return;
      }
      finalStageId = matched.id;
    }
    if (deal.stage_id === finalStageId) return;
    await this.moveDealToStage(deal, finalStageId);
  },

  // One place that decides what moving to a stage means
  async moveDealToStage(deal, stageId) {
    const st = this.stages.find(s => s.id === stageId);
    if (!st) return;
    if (st.milestone === 'first_contribution' || st.milestone === 'repeat_contribution') {
      // Contribution stages are reached by recording what was received
      this.openContributionModal(deal.id, st);
      return;
    }
    if (st.stage_type === 'won') {
      this.pendingWonDealId = deal.id;
      this.openWonModal(deal, st);
      return;
    }
    if (st.stage_type === 'lost' || st.stage_type === 'parked') {
      this.pendingLostDealId = deal.id;
      this.openLostModal(deal, st);
      return;
    }
    try {
      await API.updateDeal(deal.id, { stage_id: stageId });
      await this.refreshData();
      this.showToast(`Moved ${deal.company_name || deal.title} to ${st.name}`);
      if (this.activeRecordId === deal.id) this.openRecordDetail(deal.id);
    } catch (err) {
      this.showToast(`Could not move: ${err.message}`, null, true);
    }
  },

  openWonModal(deal, targetStage = null) {
    this.pendingWonStageId = targetStage ? targetStage.id : null;
    const titleEl = document.getElementById('won-deal-title');
    if (titleEl) titleEl.textContent = deal.company_name || deal.title;
    const heading = document.getElementById('won-modal-heading');
    if (heading) heading.textContent = targetStage ? targetStage.name : 'Partner onboarded';
    const tgt = document.getElementById('won-target-stage');
    if (tgt) tgt.textContent = targetStage ? targetStage.name : 'the onboarded stage';
    const dateInput = document.getElementById('won-date-input');
    if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
    document.getElementById('modal-won')?.classList.remove('hidden');
  },
  closeWonModal() {
    document.getElementById('modal-won')?.classList.add('hidden');
  },
  async confirmWonDeal() {
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = pool.find(d => d.id === this.pendingWonDealId);
    const st = this.stages.find(s => s.id === this.pendingWonStageId);
    if (!deal || !st) return this.closeWonModal();
    const when = document.getElementById('won-date-input')?.value || new Date().toISOString().slice(0, 10);
    try {
      await API.updateDeal(deal.id, { stage_id: st.id, closing_date: when });
      this.closeWonModal();
      await this.refreshData();
      this.showToast(`${deal.company_name || deal.title}: ${st.name}`);
      if (this.activeRecordId === deal.id) this.openRecordDetail(deal.id);
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  openLostModal(deal, targetStage = null) {
    const st = targetStage || this.stages.find(s => s.pipeline_id === deal.pipeline_id && s.stage_type === 'lost');
    this.pendingLostStageId = st ? st.id : null;
    const titleEl = document.getElementById('lost-deal-title');
    if (titleEl) titleEl.textContent = deal.company_name || deal.title;
    const heading = document.getElementById('lost-modal-heading');
    if (heading) heading.textContent = st && st.stage_type === 'parked' ? `${st.name}` : `Close as: ${st ? st.name : 'Declined'}`;
    const sel = document.getElementById('lost-reason-select');
    if (sel) {
      const reasons = (this.meta && this.meta.decline_reasons) || ['Other'];
      const extra = st && st.stage_type === 'parked' ? ((this.meta && this.meta.park_reasons) || []) : [];
      sel.innerHTML = [...extra, ...reasons].map(r => `<option>${this._escapeHtml(r)}</option>`).join('');
    }
    const noteEl = document.getElementById('lost-note-input');
    if (noteEl) noteEl.value = '';
    document.getElementById('modal-lost')?.classList.remove('hidden');
  },
  closeLostModal() {
    document.getElementById('modal-lost')?.classList.add('hidden');
  },
  async confirmLostDeal() {
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = pool.find(d => d.id === this.pendingLostDealId);
    const st = this.stages.find(s => s.id === this.pendingLostStageId);
    if (!deal || !st) return this.closeLostModal();
    const reason = document.getElementById('lost-reason-select')?.value || 'Other';
    const note = document.getElementById('lost-note-input')?.value || '';
    try {
      await API.updateDeal(deal.id, { stage_id: st.id, lost_reason: reason, lost_note: note });
      this.closeLostModal();
      await this.refreshData();
      this.showToast(`${deal.company_name || deal.title}: ${st.name} (${reason})`);
      if (this.activeRecordId === deal.id) this.openRecordDetail(deal.id);
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  // ---------------- Contributions ----------------
  openContributionModal(dealId, targetStage = null) {
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = pool.find(d => d.id === dealId);
    if (!deal) return;
    this.pendingContributionDealId = dealId;
    const meta = this.meta || this.defaultMeta();
    document.getElementById('contribution-deal-title').textContent = deal.company_name || deal.title;
    const count = Number(deal.contribution_count || 0);
    const hint = count === 0
      ? 'This is their first contribution: the record moves to "First contribution received".'
      : `They have ${count} contribution${count > 1 ? 's' : ''} recorded: saving this one marks them as a repeat partner.`;
    document.getElementById('contribution-milestone-hint').textContent = hint;
    const typeSel = document.getElementById('contribution-type');
    const preferred = this.dealTypes(deal)[0] || (meta.contribution_types || [])[0];
    typeSel.innerHTML = meta.contribution_types.map(t => `<option ${t === preferred ? 'selected' : ''}>${this._escapeHtml(t)}</option>`).join('');
    const progSel = document.getElementById('contribution-programme');
    progSel.innerHTML = '<option value="">—</option>' + (meta.programmes || []).map(p => `<option>${this._escapeHtml(p)}</option>`).join('');
    ['contribution-quantity', 'contribution-amount', 'contribution-hours', 'contribution-location', 'contribution-description', 'contribution-receipt'].forEach(id => {
      const el = document.getElementById(id); if (el) el.value = '';
    });
    document.getElementById('contribution-ack').checked = false;
    document.getElementById('contribution-date').value = new Date().toISOString().slice(0, 10);
    this.onContributionTypeChange();
    document.getElementById('modal-contribution')?.classList.remove('hidden');
  },

  onContributionTypeChange() {
    const t = document.getElementById('contribution-type')?.value || '';
    const unit = ((this.meta || this.defaultMeta()).units || {})[t];
    // INR -> amount; hours -> hours; any other unit (devices, items, kits...) -> a count; no unit -> count + amount
    const qtyLabel = document.querySelector('#contribution-qty-wrap label');
    if (qtyLabel) qtyLabel.textContent = unit && unit !== 'INR' && unit !== 'hours' ? `Number of ${unit}` : 'Quantity';
    document.getElementById('contribution-qty-wrap')?.classList.toggle('hidden', unit === 'INR' || unit === 'hours');
    document.getElementById('contribution-amount-wrap')?.classList.toggle('hidden', !!unit && unit !== 'INR');
    document.getElementById('contribution-hours-wrap')?.classList.toggle('hidden', unit !== 'hours');
  },

  closeContributionModal() {
    document.getElementById('modal-contribution')?.classList.add('hidden');
  },

  async submitContribution() {
    const num = id => { const v = document.getElementById(id)?.value; return v === '' || v == null ? null : Number(v); };
    const payload = {
      deal_id: this.pendingContributionDealId,
      contribution_type: document.getElementById('contribution-type').value,
      received_on: document.getElementById('contribution-date').value,
      quantity: num('contribution-quantity'),
      amount: num('contribution-amount'),
      volunteer_hours: num('contribution-hours'),
      programme: document.getElementById('contribution-programme').value || null,
      location: document.getElementById('contribution-location').value.trim() || null,
      description: document.getElementById('contribution-description').value.trim() || null,
      acknowledgement_sent: document.getElementById('contribution-ack').checked,
      receipt_ref: document.getElementById('contribution-receipt').value.trim() || null,
    };
    if (!payload.received_on) return this.showToast('Please add the date it was received', null, true);
    if (payload.quantity === null && payload.amount === null && payload.volunteer_hours === null && !payload.description) {
      return this.showToast('Add a count, amount, hours or a short description', null, true);
    }
    const btn = document.getElementById('btn-submit-contribution');
    if (btn) btn.disabled = true;
    try {
      const res = await API.createContribution(payload);
      this.closeContributionModal();
      await this.refreshData();
      const moved = res && res.stage_change ? ` Moved to "${res.stage_change.to}".` : '';
      this.showToast(`Contribution recorded.${moved}`);
      if (this.activeRecordId === payload.deal_id) {
        this.openRecordDetail(payload.deal_id);
        this.setRecordTab('contributions');
      }
    } catch (e) {
      this.showToast(e.message, null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async toggleContributionAck(id, value) {
    try {
      await API.updateContribution(id, { acknowledgement_sent: value });
      this.setRecordTab('contributions');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  async deleteContribution(id) {
    if (!confirm('Delete this contribution? The stage will not move back automatically.')) return;
    try {
      await API.deleteContribution(id);
      await this.refreshData();
      this.setRecordTab('contributions');
      this.showToast('Contribution deleted');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  // Record Detail Slide-Over (Unified for Partnership, Partner Org, Contact)
  async openRecordDetail(dealId) {
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const deal = dealsPool.find(d => d.id === dealId);
    if (!deal) return;

    this.activeRecordType = 'deal';
    this.activeRecordId = dealId;
    document.getElementById('btn-tab-contributions')?.classList.remove('hidden');

    const comp = this.getCompany(deal.company_id);
    const ct = this.getContact(deal.contact_id);
    const st = this.getStage(deal.stage_id);
    const pipeName = (this.pipelines.find(p => p.id === deal.pipeline_id) || {}).name || '';

    document.getElementById('slideover-title').textContent = deal.company_name || deal.title;
    document.getElementById('slideover-title-sub').textContent = pipeName;
    const metaBits = [];
    if (deal.title && deal.title !== deal.company_name) metaBits.push(deal.title);
    if (ct && ct.id) metaBits.push(`${this.formatContactName(ct)}${ct.title ? ' (' + ct.title + ')' : ''}`);
    if (deal.location) metaBits.push(deal.location);
    document.getElementById('slideover-meta').textContent = metaBits.join(' • ') || '—';
    document.getElementById('slideover-amount').textContent = st.name;
    const days = this.daysSince(deal.last_activity_at);
    document.getElementById('slideover-closing').textContent = days !== null ? `Last contact ${days} day${days === 1 ? '' : 's'} ago` : 'No contact logged yet';

    const actionsEl = document.getElementById('slideover-actions');
    if (actionsEl) {
      actionsEl.innerHTML = this.recordActionsHtml([
        { label: '+ Log activity', primary: true, title: 'Log a call, meeting, email or update', onclick: `App.openOutreachModal('${deal.id}')` },
        { label: 'Send email', onclick: `App.openComposeEmailModal({ dealId: '${deal.id}', companyId: '${deal.company_id || ''}', contactId: '${deal.contact_id || ''}', toEmail: '${this._escapeHtml(ct.email || '')}' })` },
        { label: 'Record contribution', title: 'Laptops, funds or volunteer hours received', onclick: `App.openContributionModal('${deal.id}')` },
      ], [
        { label: 'Add a file or link', onclick: `App.openAddDocumentModal({ dealId: '${deal.id}', companyId: '${deal.company_id || ''}', contactId: '${deal.contact_id || ''}' })` },
        comp.id ? { label: 'Open organisation', onclick: `App.openCompanyDetail('${comp.id}')` } : null,
      ]);
    }

    // Stage chevrons (contribution stages open the contribution form)
    const pStages = this.stages.filter(s => s.pipeline_id === deal.pipeline_id).sort((a, b) => a.stage_order - b.stage_order);
    const chevronsBar = document.getElementById('slideover-chevrons');
    chevronsBar.classList.remove('hidden');
    const currIdx = pStages.findIndex(s => s.id === deal.stage_id);
    chevronsBar.innerHTML = pStages.map((s, idx) => {
      const isCurr = s.id === deal.stage_id;
      const isPast = idx < currIdx && s.stage_type === 'open';
      const closed = s.stage_type === 'lost' || s.stage_type === 'parked';
      const bg = isCurr ? (closed ? 'bg-slate-600 text-white font-bold' : 'bg-teal-600 text-white font-bold')
        : isPast ? 'bg-teal-100 text-teal-800' : (closed ? 'bg-slate-50 text-slate-400 hover:bg-slate-200' : 'bg-slate-100 text-slate-500 hover:bg-slate-200');
      return `<button onclick="App.setDealStageFromChevron('${deal.id}', '${s.id}')" class="chevron-step py-1 text-[10px] font-semibold transition shrink-0 ${bg}"><span>${this._escapeHtml(s.name)}</span></button>`;
    }).join('');

    this.setRecordTab(this.activeRecordTab === 'contributions' ? 'contributions' : 'timeline');
    document.getElementById('slideover-backdrop').classList.remove('hidden');
  },

  // Header buttons: one main action, a couple of quiet ones, the rest under "More"
  recordActionsHtml(buttons, more = []) {
    const btn = b => `<button onclick="${b.onclick}" ${b.title ? `title="${this._escapeHtml(b.title)}"` : ''} class="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${b.primary ? 'bg-teal-700 hover:bg-teal-800 text-white' : 'bg-white border border-slate-200 hover:border-teal-400 text-slate-700'}">${b.label}</button>`;
    const extra = more.filter(Boolean);
    return buttons.filter(Boolean).map(btn).join('') + (extra.length ? `
      <details class="relative">
        <summary class="list-none cursor-pointer px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 hover:border-teal-400 text-slate-700">More &#9662;</summary>
        <div class="absolute z-20 mt-1 w-48 bg-white border border-slate-200 rounded-xl shadow-lg p-1">
          ${extra.map(b => `<button onclick="this.closest('details').open = false; ${b.onclick}" class="w-full text-left px-3 py-2 rounded-lg text-[11px] font-medium text-slate-700 hover:bg-slate-50">${b.label}</button>`).join('')}
        </div>
      </details>` : '');
  },

  async updateDealField(dealId, field, value) {
    try {
      const payload = {};
      payload[field] = value;
      await API.updateDeal(dealId, payload);
      await this.refreshData();
      if (this.activeRecordId === dealId) this.openRecordDetail(dealId);
      this.showToast('Saved');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  async toggleDealContributionType(dealId, type) {
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = pool.find(d => d.id === dealId);
    if (!deal) return;
    const types = this.dealTypes(deal).slice();
    const i = types.indexOf(type);
    if (i >= 0) types.splice(i, 1); else types.push(type);
    await this.updateDealField(dealId, 'contribution_types', types);
  },

  async saveDealNextStep(dealId) {
    const step = document.getElementById('rec-next-step')?.value.trim() || null;
    const due = document.getElementById('rec-next-due')?.value || null;
    const status = document.getElementById('rec-current-status')?.value.trim() || null;
    try {
      await API.updateDeal(dealId, { next_step: step, next_step_due: due, current_status: status });
      const prevDeal = ((this.allDeals && this.allDeals.length) ? this.allDeals : this.deals).find(d => d.id === dealId);
      if (step && due && (!prevDeal || prevDeal.next_step !== step || prevDeal.next_step_due !== due)) {
        const deal = prevDeal;
        await API.createTask({ subject: `${deal ? (deal.company_name || deal.title) + ': ' : ''}${step}`.slice(0, 220), due_at: due, priority: 'Medium', related_type: 'deal', related_id: dealId, owner_id: deal ? deal.owner_id : null }).catch(() => null);
      }
      await this.refreshData();
      this.openRecordDetail(dealId);
      this.showToast('Next step saved');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  async saveLeadershipAsk(dealId, on) {
    const ask = document.getElementById('rec-leadership-ask')?.value.trim() || null;
    try {
      await API.updateDeal(dealId, { needs_leadership: on, leadership_ask: on ? ask : null });
      await this.refreshData();
      this.openRecordDetail(dealId);
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  renderDealOverviewHtml(deal) {
    const meta = this.meta || this.defaultMeta();
    const st = this.getStage(deal.stage_id);
    const owner = this.getUser(deal.owner_id);
    const comp = this.getCompany(deal.company_id);
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const types = this.dealTypes(deal);
    const esc = v => this._escapeHtml(v || '');
    const label = t => `<div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${t}</div>`;
    let programmes = deal.programmes;
    if (typeof programmes === 'string') { try { programmes = JSON.parse(programmes); } catch (_) { programmes = []; } }
    const received = [];
    if (Number(deal.devices_received) > 0) received.push(`${Number(deal.devices_received).toLocaleString('en-IN')} devices`);
    if (Number(deal.amount_received) > 0) received.push(`₹${Number(deal.amount_received).toLocaleString('en-IN')}`);
    if (Number(deal.volunteer_hours_received) > 0) received.push(`${Number(deal.volunteer_hours_received)} volunteer hours`);

    const hint = t => `<p class="text-[10px] text-slate-400 mt-0.5">${t}</p>`;
    const today = new Date().toISOString().slice(0, 10);
    const isOpen = st.stage_type === 'open';
    const overdue = isOpen && deal.next_step && deal.next_step_due && deal.next_step_due < today;
    const dueToday = isOpen && deal.next_step && deal.next_step_due === today;

    return `
      <div class="p-4 rounded-xl border ${overdue ? 'bg-rose-50/60 border-rose-200' : isOpen ? 'bg-teal-50/50 border-teal-200' : 'bg-slate-50 border-slate-200'} space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-xs font-bold text-slate-900">${isOpen ? 'Next step' : 'Outcome'}</div>
            ${hint(isOpen ? 'What happens next, and by when. With a due date it appears on Home when due.' : `This partnership is ${esc(st.name.toLowerCase())}. To restart it, move it to an open stage using the steps above.`)}
          </div>
          ${overdue ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-600 text-white shrink-0">Overdue</span>` : dueToday ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-500 text-white shrink-0">Due today</span>` : ''}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 ${isOpen ? '' : 'hidden'}">
          <input id="rec-next-step" class="sm:col-span-3 border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white" placeholder="e.g. Aritro: send the proposal deck" value="${esc(deal.next_step)}" />
          <input id="rec-next-due" type="date" title="Due date" class="border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white" value="${esc(deal.next_step_due || '')}" />
        </div>
        <div>
          <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">${isOpen ? 'Where things stand' : 'What happened'}</div>
          <textarea id="rec-current-status" rows="2" class="w-full border border-slate-200 rounded-lg p-2 text-xs bg-white" placeholder="One or two lines the whole team can read, e.g. Proposal shared, waiting for their CSR committee">${esc(deal.current_status)}</textarea>
        </div>
        ${deal.upcoming_meeting ? `<div class="text-[11px] text-indigo-700 font-semibold">Upcoming meeting: ${esc(deal.upcoming_meeting)}</div>` : ''}
        ${deal.lost_reason && !isOpen && deal.lost_reason.trim() !== String(deal.current_status || '').trim() ? `<div class="text-[11px] text-rose-700"><span class="font-semibold">Reason closed:</span> ${esc(deal.lost_reason)}</div>` : ''}
        <div class="flex justify-end"><button onclick="App.saveDealNextStep('${deal.id}')" class="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-[11px] font-semibold">Save</button></div>
      </div>

      <div class="p-4 bg-white border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3">
        <div title="Where this partnership is in the pipeline. Change it with the steps above.">${label('Stage')}<div class="mt-1"><span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold" style="background-color:${st.color}20;color:${st.color}">${esc(st.name)}</span></div></div>
        <div title="How warm the conversation is right now: Hot (moving fast), Warm (replying), Cold (slow), Gone quiet (no reply for a while)">${label('Temperature')}
          <select class="mt-1 crm-select w-full" ${!isOpen ? 'disabled' : ''} onchange="App.updateDealField('${deal.id}', 'temperature', this.value || null)">
            <option value="">—</option>${(meta.temperatures || []).map(t => `<option ${deal.temperature === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select></div>
        <div title="How important this partner is: P0 = top priority">${label('Priority')}
          <select class="mt-1 crm-select w-full" onchange="App.updateDealField('${deal.id}', 'priority', this.value || null)">
            <option value="">—</option>${(meta.priorities || []).map(p => `<option ${deal.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select></div>
        <div title="The person responsible for this partnership">${label('Owner')}
          ${isMember ? `<div class="mt-1 flex items-center gap-1.5 font-semibold text-slate-800">${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}<span>${esc(owner.name)}</span></div>` :
            `<select class="mt-1 crm-select w-full" onchange="App.updateDealField('${deal.id}', 'owner_id', this.value || null)">
              <option value="">To confirm</option>${this.users.map(u => `<option value="${u.id}" ${deal.owner_id === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
            </select>`}</div>
        <div>${label('First contact')}<div class="mt-1 font-semibold text-slate-800">${this._formatDateShort(deal.first_contact_at)}</div></div>
        <div>${label('Last contact')}<div class="mt-1 font-semibold text-slate-800">${this._formatDateShort(deal.last_activity_at)}</div></div>
        <div>${label('Organisation')}<div class="mt-1 font-semibold text-teal-700 truncate ${comp.id ? 'cursor-pointer hover:underline' : ''}" onclick="${comp.id ? `App.openCompanyDetail('${comp.id}')` : ''}">${esc(deal.company_name || '—')}</div></div>
        <div>${label('Type')}<div class="mt-1 font-semibold text-slate-800">${esc(deal.category || deal.company_category || '—')}</div></div>
      </div>

      <div class="p-4 bg-white border border-slate-200 rounded-xl space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div>
            <div class="text-xs font-bold text-slate-800">What they contribute</div>
            ${hint('What we are discussing with them. Record what actually arrives with "Record contribution".')}
          </div>
          <div class="text-[11px] font-semibold text-right ${Number(deal.contribution_count) > 0 ? 'text-emerald-700' : 'text-slate-400'}">${Number(deal.contribution_count) > 0 ? `${deal.contribution_count} received${received.length ? ': ' + received.join(' · ') : ''}` : 'Nothing received yet'}</div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          ${types.length ? types.map(t => `<span class="px-2 py-1 rounded-lg text-[11px] font-semibold bg-teal-700 text-white">${esc(t)}</span>`).join('') : `<span class="text-[11px] text-slate-400">Not set yet</span>`}
        </div>
        <details>
          <summary class="cursor-pointer text-[11px] font-semibold text-teal-700 hover:underline list-none">Change</summary>
          <div class="flex flex-wrap gap-1.5 mt-2">
            ${meta.contribution_types.map(t => {
              const on = types.includes(t);
              return `<button type="button" onclick="App.toggleDealContributionType('${deal.id}', '${t.replace(/'/g, "\\'")}')" class="px-2 py-1 rounded-lg border text-[11px] font-semibold transition ${on ? 'bg-teal-700 text-white border-teal-700' : 'bg-white text-slate-500 border-slate-200 hover:border-teal-400'}">${esc(t)}</button>`;
            }).join('')}
          </div>
        </details>
        ${deal.discussing ? `<div class="text-[11px] text-slate-500"><span class="font-semibold text-slate-600">Discussing:</span> ${esc(deal.discussing)}</div>` : ''}
        ${programmes && programmes.length ? `<div class="text-[11px] text-slate-500"><span class="font-semibold text-slate-600">Programmes:</span> ${programmes.map(esc).join(', ')}</div>` : ''}
      </div>

      <details class="p-4 rounded-xl border ${deal.needs_leadership ? 'bg-amber-50 border-amber-300' : 'bg-white border-slate-200'}" ${deal.needs_leadership ? 'open' : ''}>
        <summary class="cursor-pointer list-none flex items-center justify-between">
          <span class="text-xs font-bold ${deal.needs_leadership ? 'text-amber-900' : 'text-slate-800'}">Needs leadership input${deal.needs_leadership ? '' : ' <span class="font-normal text-slate-400">(optional)</span>'}</span>
          <span class="text-[11px] font-semibold ${deal.needs_leadership ? 'text-amber-800' : 'text-teal-700'}">${deal.needs_leadership ? 'Flagged' : 'Ask for input'}</span>
        </summary>
        <div class="mt-2 space-y-2">
          ${hint('Use this when a decision or introduction from leadership would move things forward. Flagged partnerships get a "Leadership" tag on the pipeline and can be filtered there.')}
          <textarea id="rec-leadership-ask" rows="3" class="w-full border border-slate-200 rounded-lg p-2 text-xs bg-white" placeholder="What decision or input is needed, and why?">${esc(deal.leadership_ask)}</textarea>
          <div class="flex items-center justify-between">
            <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600"><input type="checkbox" ${deal.needs_leadership ? 'checked' : ''} onchange="App.saveLeadershipAsk('${deal.id}', this.checked)" class="rounded border-slate-300 text-amber-600" /> Flag for leadership</label>
            ${deal.needs_leadership ? `<button onclick="App.saveLeadershipAsk('${deal.id}', true)" class="px-3 py-1 border border-amber-300 text-amber-900 rounded-lg text-[11px] font-semibold hover:bg-amber-100">Update ask</button>` : ''}
          </div>
        </div>
      </details>

      ${this.renderDealSheetFieldsHtml(deal)}`;
  },

  renderDealSheetFieldsHtml(deal) {
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    let collab = deal.collaborators;
    if (typeof collab === 'string') { try { collab = JSON.parse(collab); } catch (_) { collab = []; } }
    const meta = this.meta || this.defaultMeta();
    const row = (label, html) => html ? `<div class="grid grid-cols-[130px_1fr] gap-2 py-1"><div class="text-slate-400">${label}</div><div class="text-slate-800 whitespace-pre-line">${html}</div></div>` : '';
    const sel = (field, list, val) => `<select onchange="App.updateDealFieldRaw('${deal.id}', '${field}', this.value || null)" class="border border-slate-200 rounded px-1.5 py-0.5 bg-white"><option value="">—</option>${list.map(x => `<option ${val === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}${val && !list.includes(val) ? `<option selected>${esc(val)}</option>` : ''}</select>`;
    return `
      <details class="p-4 bg-white border border-slate-200 rounded-xl text-[11px]">
        <summary class="cursor-pointer list-none flex items-center justify-between"><span class="text-xs font-bold text-slate-800">More details</span><span class="text-[11px] font-semibold text-teal-700">Show</span></summary>
        <p class="text-[10px] text-slate-400 mt-0.5 mb-1">Channel, track, and what the outreach sheet says about this partner.</p>
        ${row('Track', sel('track', meta.tracks || [], deal.track))}
        ${row('Channel', sel('outreach_channel', meta.channels || [], deal.outreach_channel))}
        ${row('Source', esc(deal.lead_source))}
        ${row('Stage in sheet', esc(deal.sheet_stage))}
        ${row('Meetings & calls held', esc(deal.meetings_summary))}
        ${row('Also working on it', (collab || []).map(id => esc(this.getUser(id).name)).join(', '))}
        ${row('Owner in sheet', deal.owner_id ? '' : esc(deal.owner_label))}
        ${row('Contacts as written', esc(deal.contacts_raw))}
        ${deal.external_ref ? `<div class="mt-2"><button onclick="App.loadDealSheetRows('${deal.id}')" class="text-teal-700 font-semibold hover:underline">Show the original sheet rows</button><div id="sheet-rows-${deal.id}" class="mt-2 space-y-2"></div></div>` : ''}
      </details>`;
  },

  async updateDealFieldRaw(dealId, field, value) {
    try {
      await API.updateDeal(dealId, { [field]: value });
      await this.refreshData();
      this.showToast('Saved');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  // ---- editable organisation / contact cards ----
  renderCompanyEditHtml(comp) {
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const cats = (this.meta && this.meta.org_categories) || [];
    const isMember = this.currentUser.role === 'Member';
    const f = (label, key, val, type = 'text') => `<label class="flex flex-col gap-1"><span class="text-[10px] text-slate-400 uppercase font-bold">${label}</span>
      <input type="${type}" value="${esc(val)}" onchange="App.updateCompanyField('${comp.id}', '${key}', this.value)" class="border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white" /></label>`;
    return `
      <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
        ${f('Name', 'name', comp.name)}
        <label class="flex flex-col gap-1"><span class="text-[10px] text-slate-400 uppercase font-bold">Type</span>
          <select onchange="App.updateCompanyField('${comp.id}', 'category', this.value)" class="border border-slate-200 rounded-lg px-2 py-1.5 bg-white"><option value="">—</option>${cats.map(c => `<option ${comp.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        ${f('Website', 'website', comp.website, 'url')}
        ${f('Location', 'location', comp.location)}
        ${f('Industry', 'industry', comp.industry)}
        ${f('Also known as (; separated)', 'also_known_as', comp.also_known_as)}
        ${isMember ? '' : `<label class="flex flex-col gap-1"><span class="text-[10px] text-slate-400 uppercase font-bold">Owner</span>
          <select onchange="App.updateCompanyField('${comp.id}', 'owner_id', this.value || null)" class="border border-slate-200 rounded-lg px-2 py-1.5 bg-white"><option value="">—</option>${this.users.map(u => `<option value="${u.id}" ${comp.owner_id === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`}
      </div>`;
  },

  async updateCompanyField(id, field, value) {
    try {
      await API.updateCompany(id, { [field]: value });
      this.companies = await API.getCompanies();
      if (field === 'name') {
        document.getElementById('slideover-title').textContent = value;
        await this.refreshData();
      }
      this.showToast('Saved');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  renderContactEditHtml(ct, comp) {
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const f = (label, key, type = 'text', span = '') => `<label class="flex flex-col gap-1 ${span}"><span class="text-[10px] text-slate-400 uppercase font-bold">${label}</span>
      <input type="${type}" value="${esc(ct[key])}" onchange="App.updateContactField('${ct.id}', '${key}', this.value)" class="border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white" /></label>`;
    return `
      <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-2 gap-3 text-xs">
        ${f('First name', 'first_name')}${f('Last name', 'last_name')}
        ${f('Designation', 'title')}
        <label class="flex flex-col gap-1"><span class="text-[10px] text-slate-400 uppercase font-bold">Organisation</span>
          <select onchange="App.updateContactField('${ct.id}', 'company_id', this.value || null)" class="border border-slate-200 rounded-lg px-2 py-1.5 bg-white"><option value="">—</option>${this.companies.map(c => `<option value="${c.id}" ${ct.company_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        ${f('Email', 'email', 'email')}${f('Phone', 'phone', 'tel')}
        ${f('LinkedIn', 'linkedin', 'url')}${f('Location', 'location')}
        ${f('Notes', 'notes', 'text', 'col-span-2')}
      </div>`;
  },

  async updateContactField(id, field, value) {
    try {
      await API.updateContact(id, { [field]: value });
      this.contacts = await API.getContacts();
      this.showToast('Saved');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  async loadDealSheetRows(dealId) {
    const box = document.getElementById(`sheet-rows-${dealId}`);
    if (!box) return;
    box.innerHTML = '<div class="text-[11px] text-slate-400">Loading…</div>';
    try {
      const rows = await API.getDealSheetRows(dealId);
      box.innerHTML = rows.map(r => `
        <div class="border border-slate-200 rounded-lg overflow-hidden">
          <div class="px-2.5 py-1.5 bg-slate-100 text-[10px] font-bold text-slate-600">${r.workbook === 'tracker' ? 'Outreach tracker' : 'Consolidated view'} › ${this._escapeHtml(r.tab)}${r.row_number ? ` › row ${r.row_number}` : ''}</div>
          <table class="w-full text-[11px]"><tbody class="divide-y divide-slate-100">
            ${Object.entries(r.data || {}).map(([k, v]) => `<tr><td class="px-2.5 py-1 text-slate-500 align-top w-40">${this._escapeHtml(k)}</td><td class="px-2.5 py-1 text-slate-800 whitespace-pre-line">${this._escapeHtml(String(v))}</td></tr>`).join('')}
          </tbody></table>
        </div>`).join('') || '<div class="text-[11px] text-slate-400">This record was created in the CRM, not imported.</div>';
    } catch (e) {
      box.innerHTML = `<div class="text-[11px] text-rose-600">${this._escapeHtml(e.message)}</div>`;
    }
  },

  async openCompanyDetail(companyId) {
    const comp = this.companies.find(c => c.id === companyId);
    if (!comp) return;

    this.activeRecordType = 'company';
    this.activeRecordId = companyId;
    this.activeRecordTab = 'timeline';
    document.getElementById('btn-tab-contributions')?.classList.remove('hidden');

    const owner = this.getUser(comp.owner_id);
    const dealsPool = (this.allDeals && this.allDeals.length > 0) ? this.allDeals : this.deals;
    const lDeals = dealsPool.filter(d => d.company_id === comp.id);
    const lContacts = (this.contacts || []).filter(c => c.company_id === comp.id);

    document.getElementById('slideover-title').textContent = comp.name;
    document.getElementById('slideover-title-sub').textContent = 'Organisation';
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    document.getElementById('slideover-meta').textContent = [comp.category || comp.industry, comp.location, plural(lContacts.length, 'contact'), plural(lDeals.length, 'partnership')].filter(Boolean).join(' • ');
    document.getElementById('slideover-amount').textContent = `Owner: ${owner.name}`;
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
${this.recordActionsHtml([
        lDeals[0] ? { label: '+ Log activity', primary: true, title: 'Log a call, meeting, email or update', onclick: `App.openOutreachModal('${lDeals[0].id}')` } : null,
        { label: 'Send email', primary: !lDeals[0], onclick: `App.openComposeEmailModal({ companyId: '${comp.id}', toEmail: '${firstEmail}' })` },
        { label: 'Add contact', onclick: 'App.openAddContactModal()' },
      ], [
        { label: 'Add a file or link', onclick: `App.openAddDocumentModal({ companyId: '${comp.id}' })` },
        { label: 'Start a new partnership', onclick: 'App.openAddDealModal()' },
      ])}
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
    this.activeRecordTab = 'timeline';
    document.getElementById('btn-tab-contributions')?.classList.remove('hidden');  // files live here too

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
${this.recordActionsHtml([
        { label: '+ Log activity', primary: true, title: 'Log a call, meeting, email or update', onclick: `App.openOutreachModal('${ct.id}')` },
        { label: 'Send email', onclick: `App.openComposeEmailModal({ contactId: '${ct.id}', companyId: '${ct.company_id || ''}', toEmail: '${ct.email || ''}' })` },
      ], [
        { label: 'Add a file or link', onclick: `App.openAddDocumentModal({ contactId: '${ct.id}', companyId: '${ct.company_id || ''}' })` },
        ct.company_id ? { label: 'Open organisation', onclick: `App.openCompanyDetail('${ct.company_id}')` } : null,
      ])}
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
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const deal = pool.find(d => d.id === dealId);
    if (!deal || deal.stage_id === targetStageId) return;
    await this.moveDealToStage(deal, targetStageId);
  },

  async setRecordTab(tab) {
    if (tab === 'documents') tab = 'contributions';  // files sit with contributions now
    this.activeRecordTab = tab;
    ['timeline', 'outreach', 'emails', 'contributions', 'audits'].forEach(t => {
      const btn = document.getElementById('btn-tab-' + t);
      if (btn) {
        const extra = t === 'audits' ? ' ml-auto' : '';
        btn.className = t === tab
          ? 'h-full border-b-2 border-teal-600 text-teal-700 font-bold whitespace-nowrap' + extra
          : 'h-full border-b-2 border-transparent text-slate-500 whitespace-nowrap' + extra;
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
        const touches = await API.getTouchpoints('', '', comp.id).catch(() => []);

        container.innerHTML = `
          <div class="space-y-5">
            ${this.renderCompanyEditHtml(comp)}
            <div>
              <div class="flex items-center justify-between mb-2">
                <h4 class="font-bold text-slate-800">Partnerships (${lDeals.length})</h4>
                <button onclick="App.openAddDealModal()" class="text-[11px] font-semibold text-teal-700 hover:underline">+ New Partnership</button>
              </div>
              <div class="space-y-2">
                ${lDeals.map(d => {
                  const st = this.getStage(d.stage_id);
                  const owner = this.getUser(d.owner_id);
                  return `
                    <div onclick="App.openRecordDetail('${d.id}')" class="p-3 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer transition flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="font-semibold text-slate-900 truncate">${this._escapeHtml(this.pipelineName(d.pipeline_id))}</div>
                        <div class="text-[10px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span class="px-1.5 py-0.2 rounded text-white font-semibold" style="background-color:${st.color}">${this._escapeHtml(st.name)}</span>
                          ${this.getDonationBadgeHtml(d)}
                        </div>
                      </div>
                      <div class="flex items-center space-x-2 shrink-0">
                        ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
                        <span class="text-teal-700 font-semibold text-[11px]">Open &rarr;</span>
                      </div>
                    </div>
                  `;
                }).join('') || `<div class="p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No partnerships linked to this organization yet.</div>`}
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-2">
                <h4 class="font-bold text-slate-800">Contacts (${lContacts.length})</h4>
                <button onclick="App.openAddContactModal()" class="text-[11px] font-semibold text-teal-700 hover:underline">+ Add Contact</button>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                ${lContacts.map(c => `
                  <div onclick="App.openContactDetail('${c.id}')" class="p-2.5 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer transition flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-semibold text-slate-800 truncate">${this.formatContactName(c)}</div>
                      <div class="text-[10px] text-slate-500 truncate">${this._escapeHtml(c.title || c.email || c.phone || 'No details yet')}</div>
                    </div>
                    <span class="text-[10px] text-teal-700 font-semibold shrink-0">Open</span>
                  </div>
                `).join('') || `<div class="col-span-2 p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No contacts registered for this partner yet.</div>`}
              </div>
            </div>

            <div>
              ${this.recentActivityHtml(touches, 3)}
            </div>
          </div>
        `;
        return;
      }

      if (rType === 'contact' && ct) {
        const lDeals = dealsPool.filter(d => d.contact_id === ct.id || (ct.company_id && d.company_id === ct.company_id));
        const touches = await API.getTouchpoints('', ct.id).catch(() => []);
        if (tabSeq !== this._tabSeq) return;
        container.innerHTML = `
          <div class="space-y-5">
            ${this.renderContactEditHtml(ct, comp)}
            <div>
              <h4 class="font-bold text-slate-800 mb-2">Related Partnerships (${lDeals.length})</h4>
              <div class="space-y-2">
                ${lDeals.map(d => {
                  const st = this.getStage(d.stage_id);
                  return `
                    <div onclick="App.openRecordDetail('${d.id}')" class="p-3 bg-white border border-slate-200 rounded-xl hover:border-teal-400 cursor-pointer flex items-center justify-between">
                      <div>
                        <div class="font-semibold text-slate-900">${this._escapeHtml(d.company_name || d.title)} <span class="text-[10px] text-slate-400 font-normal">${this._escapeHtml(this.pipelineName(d.pipeline_id))}</span></div>
                        <span class="text-[10px] px-1.5 py-0.2 rounded text-white font-semibold" style="background-color:${st.color}">${this._escapeHtml(st.name)}</span>
                      </div>
                      <span class="text-teal-700 font-semibold text-[11px]">Open &rarr;</span>
                    </div>
                  `;
                }).join('') || `<div class="p-4 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">No partnerships linked to this contact yet.</div>`}
              </div>
            </div>
            ${this.recentActivityHtml(touches, 3)}
          </div>
        `;
        return;
      }

      const touches = await API.getTouchpoints(deal?.id || '', deal ? '' : (ct?.id || '')).catch(() => []);
      if (tabSeq !== this._tabSeq) return;
      const dealStage = deal ? this.getStage(deal.stage_id) : null;
      const dealOwner = deal ? this.getUser(deal.owner_id) : null;
      const dealTasks = (this.tasks || []).filter(t => deal && t.related_id === deal.id);
      const priorityTag = (deal?.tags || []).find(t => /^P[012]$/i.test(t));

      container.innerHTML = `
        <div class="space-y-4">
          ${deal ? this.renderDealOverviewHtml(deal) : ''}

          ${dealTasks.length > 0 ? `
            <div>
              <div class="text-xs font-bold text-slate-800 mb-2">Open tasks (${dealTasks.length})</div>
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

          ${this.recentActivityHtml(touches, 3)}
        </div>
      `;
    } else if (tab === 'contributions') {
      const params = deal ? { deal_id: deal.id } : (comp ? { company_id: comp.id } : {});
      const [rows, docs] = await Promise.all([
        (deal || comp) ? API.getContributions(params).catch(() => []) : Promise.resolve([]),
        API.getDocuments(ctxParams).catch(() => [])
      ]);
      if (tabSeq !== this._tabSeq) return;
      const units = (this.meta || this.defaultMeta()).units || {};
      const fmt = r => {
        const bits = [];
        if (r.quantity) bits.push(`${Number(r.quantity).toLocaleString('en-IN')} ${units[r.contribution_type] === 'devices' ? 'devices' : 'units'}`);
        if (r.amount) bits.push(`₹${Number(r.amount).toLocaleString('en-IN')}`);
        if (r.volunteer_hours) bits.push(`${Number(r.volunteer_hours)} hours`);
        return bits.join(' · ') || '—';
      };
      const showContrib = !!(deal || comp);
      container.innerHTML = `
        <div class="space-y-3">
          ${showContrib ? `
          <div class="p-4 bg-emerald-50/60 border border-emerald-200 rounded-xl flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-emerald-900 text-xs">Contributions received (${rows.length})</div>
              <p class="text-[11px] text-emerald-800/80 mt-0.5">The first contribution marks them as "First contribution received"; a second makes them a repeat partner.</p>
            </div>
            ${deal ? `<button onclick="App.openContributionModal('${deal.id}')" class="px-3 py-1.5 bg-emerald-700 text-white rounded-lg text-xs font-semibold hover:bg-emerald-800 shrink-0">+ Record contribution</button>` : ''}
          </div>
          ${rows.length ? `
          <div class="overflow-x-auto border border-slate-200 rounded-xl">
            <table class="w-full text-xs">
              <thead class="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500"><tr>
                <th class="text-left py-2 px-3">Received</th><th class="text-left px-3">Type</th><th class="text-left px-3">Amount / count</th><th class="text-left px-3">Details</th><th class="text-left px-3">Acknowledged</th><th></th>
              </tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${rows.map(r => `
                  <tr>
                    <td class="py-2 px-3 whitespace-nowrap font-semibold text-slate-800">${this._escapeHtml(r.received_on)}</td>
                    <td class="px-3">${this.contributionChip(r.contribution_type)}</td>
                    <td class="px-3 font-semibold text-slate-800 whitespace-nowrap">${fmt(r)}</td>
                    <td class="px-3 text-slate-600">${this._escapeHtml([r.description, r.programme, r.location].filter(Boolean).join(' · '))}${r.source === 'Sheet import' ? ' <span class="text-[9px] text-slate-400">(from sheet)</span>' : ''}</td>
                    <td class="px-3"><label class="inline-flex items-center gap-1 text-[11px]"><input type="checkbox" ${r.acknowledgement_sent ? 'checked' : ''} onchange="App.toggleContributionAck('${r.id}', this.checked)" class="rounded border-slate-300 text-emerald-600" />${r.receipt_ref ? this._escapeHtml(r.receipt_ref) : ''}</label></td>
                    <td class="px-2 text-right"><button onclick="App.deleteContribution('${r.id}')" class="text-[10px] text-rose-600 hover:underline">Delete</button></td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">Nothing recorded yet. When laptops, funds or volunteer hours come in, record them here.</div>`}
          ` : ''}

          <div class="pt-2 flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-slate-900 text-xs">Files &amp; links (${docs.length})</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Proposals, MoUs, appreciation letters, 80G receipts and decks.</p>
            </div>
            <button onclick="App.openAddDocumentModal({ dealId: '${deal?.id || ''}', companyId: '${comp?.id || ''}', contactId: '${ct?.id || ''}' })" class="px-3 py-1.5 bg-white border border-slate-200 hover:border-teal-400 text-slate-700 rounded-lg text-xs font-semibold transition shrink-0">+ Add file or link</button>
          </div>
          ${this.renderDocumentsListHtml(docs)}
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
      // An organisation shows everything on its records and contacts; a record or contact only its own
      const lDeal = deal || (comp ? dealsPool.find(d => d.company_id === comp.id) : null);
      const targetTouchId = lDeal?.id || ct?.id || '';
      const noteTarget = deal ? ['deal', deal.id] : (rType === 'company' && comp ? ['company', comp.id] : (ct ? ['contact', ct.id] : null));
      const [touches, notes] = await Promise.all([
        (rType === 'company' && comp
          ? API.getTouchpoints('', '', comp.id)
          : API.getTouchpoints(deal?.id || '', deal ? '' : (ct?.id || ''))).catch(() => []),
        noteTarget ? API.getNotes(noteTarget[0], noteTarget[1]).catch(() => []) : Promise.resolve([])
      ]);
      if (tabSeq !== this._tabSeq) return;
      const kinds = this._activityKinds(touches);
      container.innerHTML = `
        <div class="space-y-4">
          <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-slate-900 text-xs">Activity log</div>
              <p class="text-[11px] text-slate-500 mt-0.5">Every call, meeting, email and update${comp ? ' with ' + this._escapeHtml(comp.name) : ''}, newest first.</p>
            </div>
            ${targetTouchId ? `
              <button onclick="App.openOutreachModal('${targetTouchId}')" class="px-3 py-1.5 bg-teal-800 text-white rounded-lg text-xs font-semibold hover:bg-teal-900 transition shrink-0">
                + Log activity
              </button>
            ` : ''}
          </div>
          ${noteTarget ? this.renderCommentsSectionHtml(noteTarget[0], noteTarget[1], notes) : ''}
          <div class="space-y-2.5" id="activity-log-list">
            ${kinds.length > 1 ? `
              <div class="flex flex-wrap gap-1.5">
                <button type="button" data-kind="" onclick="App.filterActivity(this)" class="activity-chip px-2.5 py-1 rounded-full text-[11px] font-semibold bg-teal-700 text-white">All ${touches.length}</button>
                ${kinds.map(k => `<button type="button" data-kind="${k.key}" onclick="App.filterActivity(this)" class="activity-chip px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200">${k.label} ${k.count}</button>`).join('')}
              </div>` : ''}
            ${touches.map(tp => `<div data-activity-kind="${this._activityKind(tp)}">${this.renderTouchpointCardHtml(tp)}</div>`).join('')}
            ${touches.length === 0 ? `<div class="py-8 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">No activity logged yet.</div>` : ''}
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

  // "2026-11-10" -> "10 Nov 2026"
  _formatDateShort(d) {
    if (!d) return '—';
    const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return this._escapeHtml(String(d));
    return `${Number(m[3])} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m[2]) - 1]} ${m[1]}`;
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
          <div>
            <div class="text-xs font-bold text-slate-800">Team comments (${notes.length})</div>
            <p class="text-[10px] text-slate-400 mt-0.5">Internal notes for the team. Partners never see these.</p>
          </div>
        </div>
        <form onsubmit="event.preventDefault(); App.submitRecordComment('${relatedType}', '${relatedId}');" class="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
          <textarea id="record-comment-input" rows="2" required placeholder="Add a short conversation update, call note, or team comment..." class="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:border-teal-600 resize-none"></textarea>
          <div class="flex items-center justify-between">
            <span class="text-[10px] text-slate-400">Logged with your name &amp; timestamp</span>
            <button type="submit" id="btn-post-comment" class="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg text-xs transition shadow-2xs">Post</button>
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
      await this.setRecordTab(this.activeRecordTab || 'timeline');
    } catch (e) {
      this.showToast(`Failed to post comment: ${e.message}`, null, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Post'; }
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
    const view = this._activityView(tp);
    const rawNote = view.note;
    const formattedTs = tp.date_unknown ? 'Date not recorded' : this._formatDateTimeIST(tp.occurred_at || tp.timestamp);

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
    } else if (view.subject || rawNote) {
      bodyHtml = `<div class="mt-2 pt-2 border-t border-slate-100 text-[11px] leading-relaxed">
          ${view.subject ? `<div class="font-semibold text-slate-800">${this._escapeHtml(view.subject)}</div>` : ''}
          ${rawNote ? `<p class="text-slate-${view.subject ? '500 line-clamp-2' : '700 whitespace-pre-line'}">${this._escapeHtml(rawNote)}</p>` : ''}
        </div>`;
    }

    const headerTitle = this._escapeHtml(rawNote.startsWith('Status:') ? 'Outreach summary' : view.title);
    const meta = [view.source, view.by ? `by ${view.by}` : ''].filter(Boolean).join(' · ');

    return `
      <div class="p-4 bg-white rounded-xl border border-slate-200 hover:border-teal-300 transition shadow-2xs">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center space-x-2">
            <span class="w-2 h-2 rounded-full bg-teal-600 shrink-0"></span>
            <span class="font-bold text-teal-800 text-xs">${headerTitle}</span>
            ${view.badge ? `<span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${this._escapeHtml(view.badge)}</span>` : ''}
          </div>
          <span class="text-[10px] font-medium text-slate-400 shrink-0">${formattedTs}</span>
        </div>
        ${meta ? `<div class="mt-0.5 pl-4 text-[10px] text-slate-400">${this._escapeHtml(meta)}</div>` : ''}
        ${bodyHtml}
      </div>
    `;
  },


  // The latest few activities on an Overview, with a way into the full Activity tab
  recentActivityHtml(touches, n = 3) {
    return `
      <div>
        <div class="flex items-center justify-between mb-2">
          <div class="text-xs font-bold text-slate-800">Latest activity</div>
          ${touches.length > n ? `<button onclick="App.setRecordTab('outreach')" class="text-[11px] font-semibold text-teal-700 hover:underline">See all ${touches.length} &rarr;</button>` : ''}
        </div>
        <div class="space-y-2">
          ${touches.slice(0, n).map(tp => this.renderTouchpointCardHtml(tp)).join('') || `<div class="py-5 text-center text-[11px] text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">Nothing logged yet. Use "+ Log activity" after each call, meeting or email.</div>`}
        </div>
      </div>`;
  },

  // How an activity reads on a card. Works from the stored fields only, so new channels, sources and
  // outcomes added later still show sensibly: a known channel gets a plain title, anything else its own name.
  _activityView(tp) {
    const channel = String(tp.channel || '').trim();
    const outcome = String(tp.outcome || '').trim();
    const inbound = /^(inbound|received)$/i.test(String(tp.direction || ''));
    let note = String(tp.note || tp.summary || '').trim();
    let subject = '';
    const sourceRaw = String(tp.source || '').trim();
    let by = (sourceRaw.split('·')[1] || '').trim();

    // "[Aritro] ..." at the start of a sheet note is the author
    const author = note.match(/^\[([^\]\n]{2,40})\]\s*/);
    if (author) { by = by || author[1].trim(); note = note.slice(author[0].length); }
    // Sheet bookkeeping such as "Earlier (from Awaiting tab):" means nothing outside the sheet
    note = note.replace(/^Earlier\s*\(from [^)]*\btab\)\s*:\s*/i, 'Earlier: ').replace(/\s*\(from [^)]*\btab\)/gi, '');
    const tracker = outcome.match(/^Tracker\s*\(([^)]*)\)$/i);
    if (tracker) by = by || tracker[1].trim();

    const titles = { 'tracker update': 'Status update', 'team update': 'Team chat update', 'note': 'Note', 'outreach': 'Outreach' };
    let title = titles[channel.toLowerCase()] || channel || 'Activity';
    if (/^email$/i.test(channel)) {
      // Emails are stored as "Sent Email: <subject> — <snippet>"
      const em = note.match(/^(Sent|Inbound) Email:\s*([\s\S]*?)\s+—\s+([\s\S]*)$/);
      if (em) {
        subject = em[2].trim();
        note = em[3].split(/\s_{5,}|\sOn \w{3}, .{5,60}? wrote:|\sFrom: [^<\n]{1,80}<[^>\s]+@/)[0].trim();
      }
      title = /follow-?up/i.test(outcome) ? 'Follow-up email' : ((inbound || (em && em[1] === 'Inbound')) ? 'Email received' : 'Email sent');
    }
    if (/^first contact$/i.test(outcome)) title = 'First outreach';

    const key = x => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
    const repeats = new Set(['', 'logged', 'sent', 'replied', 'trackerupdate', 'note', 'teamchatupdate', 'firstcontact', 'followupsent', key(channel), key(title)]);
    const badge = tracker || repeats.has(key(outcome)) ? '' : outcome;

    let source = sourceRaw.split('·')[0].trim();
    if (/^tracker$/i.test(source)) source = 'Outreach tracker';
    if (/^manual$/i.test(source)) source = '';
    if (!source && !subject && tp.user_id && !by) by = (this.getUser(tp.user_id) || {}).name || '';
    if (/^(?:sheet|crm)$/i.test(by)) by = '';

    // Drop a body that only repeats the title or badge ("Follow-up sent", "First outreach to the organisation")
    const plain = key(note.replace(/\.$/, ''));
    if (!plain || plain === key(outcome) || plain === key(title) || plain === 'firstoutreachtotheorganisation') note = '';
    return { title, badge, source, by, note, subject };
  },

  _activityKind(tp) {
    const ch = String(tp.channel || '').toLowerCase();
    if (ch === 'email') return 'email';
    if (['meeting', 'call', 'video call', 'phone'].includes(ch)) return 'meeting';
    if (['tracker update', 'team update', 'note'].includes(ch)) return 'update';
    return 'outreach';
  },

  _activityKinds(touches) {
    const labels = { meeting: 'Calls & meetings', email: 'Emails', outreach: 'Outreach', update: 'Updates & notes' };
    const counts = {};
    touches.forEach(tp => { const k = this._activityKind(tp); counts[k] = (counts[k] || 0) + 1; });
    return Object.keys(labels).filter(k => counts[k]).map(k => ({ key: k, label: labels[k], count: counts[k] }));
  },

  filterActivity(btn) {
    const kind = btn.dataset.kind || '';
    const list = document.getElementById('activity-log-list');
    if (!list) return;
    list.querySelectorAll('.activity-chip').forEach(b => {
      const on = b === btn;
      b.classList.toggle('bg-teal-700', on); b.classList.toggle('text-white', on);
      b.classList.toggle('bg-slate-100', !on); b.classList.toggle('text-slate-700', !on);
    });
    list.querySelectorAll('[data-activity-kind]').forEach(el => el.classList.toggle('hidden', !!kind && el.dataset.activityKind !== kind));
  },

  // Home dashboard
  renderHome() {
    if (!this.currentUser) return;
    const isMember = this.currentUser.role === 'Member';
    const today = new Date().toISOString().slice(0, 10);
    const esc = v => this._escapeHtml(v || '');
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const ov = this.homeOverview || {};
    const pool = (this.allDeals && this.allDeals.length) ? this.allDeals : this.deals;
    const mine = (this.activeScope === 'my' || isMember) ? pool.filter(d => d.owner_id === this.currentUser.id) : pool;

    const hour = new Date().getHours();
    set('home-greeting', `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, ${this.currentUser.name.split(' ')[0]}`);

    // KPIs
    const open = mine.filter(d => this.dealStageType(d) === 'open');
    const temps = (this.meta && this.meta.temperatures) || [];
    const tempCounts = temps.slice(0, 2).map(t => `${open.filter(d => d.temperature === t).length} ${t.toLowerCase()}`).join(' · ');
    const partners = mine.filter(d => [5, 6].includes(d.master_group));
    const repeat = mine.filter(d => d.master_group === 6).length;
    set('home-stat-prospects', open.length);
    set('home-stat-prospects-sub', tempCounts || '\u00a0');
    set('home-stat-partners', partners.length);
    set('home-stat-partners-sub', `${partners.length - repeat} first · ${repeat} repeat`);
    const impact = ov.impact || {};
    set('home-stat-devices', Number(impact.devices || 0).toLocaleString('en-IN'));
    set('home-stat-devices-sub', `${impact.contributions || 0} contributions · ${impact.pending_acknowledgements || 0} awaiting thank-you`);

    const relevantTasks = (this.activeScope === 'my' || isMember)
      ? this.tasks.filter(t => t.owner_id === this.currentUser.id)
      : this.tasks;
    const pending = relevantTasks.filter(t => t.status !== 'Completed');
    const todayTasks = pending.filter(t => t.due_at === today);
    const overdueTasks = pending.filter(t => t.due_at < today);
    set('home-stat-tasks', todayTasks.length);
    set('home-stat-overdue', overdueTasks.length);
    set('home-tasks-count-pill', `${todayTasks.length + overdueTasks.length}`);

    const tasksList = document.getElementById('home-today-tasks');
    if (tasksList) {
      const rows = [...overdueTasks.sort((a, b) => a.due_at.localeCompare(b.due_at)), ...todayTasks];
      tasksList.innerHTML = rows.slice(0, 40).map(t => `
        <div class="py-2 flex items-start justify-between gap-2">
          <label class="flex items-start gap-2 min-w-0 cursor-pointer">
            <input type="checkbox" onchange="App.toggleTask('${t.id}')" class="mt-0.5 rounded border-slate-300 text-teal-600 focus:ring-0" />
            <span class="text-slate-800 leading-snug ${t.related_id ? 'hover:underline' : ''}" ${t.related_id ? `onclick="event.preventDefault(); App.openRecordDetail('${t.related_id}')"` : ''}>${esc(t.subject)}</span>
          </label>
          <span class="text-[10px] shrink-0 ${t.due_at < today ? 'text-rose-600 font-bold' : 'text-slate-400'}">${t.due_at < today ? 'Overdue ' + esc(t.due_at.slice(5)) : 'Today'}</span>
        </div>`).join('') || `<div class="py-6 text-center text-slate-400">Nothing due. Nice work.</div>`;
    }

    // Pipeline at a glance (all three pipelines, grouped)
    const funnelEl = document.getElementById('home-stage-funnel');
    if (funnelEl) {
      const groups = (this.meta && this.meta.master_groups) || this.defaultMeta().master_groups;
      const total = mine.length || 1;
      funnelEl.innerHTML = groups.map(g => {
        const n = mine.filter(d => d.master_group === g.group).length;
        return `
          <div class="space-y-1 cursor-pointer" onclick="App.navigate('pipelines'); App.setPipeline('master')">
            <div class="flex justify-between"><span class="font-medium text-slate-700 flex items-center gap-1.5"><span class="w-2 h-2 rounded-full" style="background:${g.color}"></span>${esc(g.name)}</span><span class="font-bold text-slate-800">${n}</span></div>
            <div class="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden"><div class="h-full rounded-full" style="width:${n ? Math.max(4, Math.round(n / total * 100)) : 0}%;background:${g.color}"></div></div>
          </div>`;
      }).join('');
    }
    const tempEl = document.getElementById('home-temperature');
    if (tempEl) {
      tempEl.innerHTML = ((this.meta && this.meta.temperatures) || []).map(t => `${this.temperatureChip(t)}<span class="text-slate-600 font-semibold mr-2">${open.filter(d => d.temperature === t).length}</span>`).join('');
    }

    // Upcoming meetings & deadlines (meetings from the timeline + dated next steps)
    const meetEl = document.getElementById('home-meetings');
    if (meetEl) {
      const items = [];
      (ov.upcoming_meetings || []).forEach(m => items.push({ date: String(m.occurred_at).slice(0, 10), company: m.company_name, text: (m.note || '').split('\n').slice(1).join(' ') || m.outcome, who: m.sama_side, deal: m.deal_id, kind: m.outcome }));
      open.filter(d => d.upcoming_meeting && !items.some(i => i.deal === d.id)).forEach(d => items.push({ date: d.next_step_due || '', company: d.company_name, text: d.upcoming_meeting, who: this.getUser(d.owner_id).name, deal: d.id, kind: 'Upcoming' }));
      for (let i = items.length - 1; i >= 0; i--) if (items[i].date && items[i].date < today) items.splice(i, 1);
      items.sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
      meetEl.innerHTML = items.slice(0, 12).map(i => `
        <div class="py-2 cursor-pointer hover:bg-slate-50 -mx-1 px-1 rounded" onclick="App.openRecordDetail('${i.deal}')">
          <div class="flex items-center justify-between gap-2"><span class="font-semibold text-slate-900 truncate">${esc(i.company)}</span><span class="text-[10px] font-bold text-indigo-700 shrink-0">${esc(i.date ? new Date(i.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : '')}</span></div>
          <div class="text-[11px] text-slate-600 leading-snug">${esc(i.text)}</div>
          ${i.who ? `<div class="text-[10px] text-slate-400 mt-0.5">Sama: ${esc(i.who)}</div>` : ''}
        </div>`).join('') || `<div class="py-6 text-center text-slate-400">No meetings scheduled.</div>`;
    }

    // Leadership asks
    const leadEl = document.getElementById('home-leadership');
    const asks = ov.leadership_asks || [];
    set('home-leadership-count', asks.length);
    if (leadEl) {
      leadEl.innerHTML = asks.map(a => `
        <div class="p-2.5 rounded-lg border border-amber-200 bg-amber-50/40 cursor-pointer hover:bg-amber-50" onclick="App.openRecordDetail('${a.id}')">
          <div class="flex items-center justify-between gap-2"><span class="font-semibold text-slate-900">${esc(a.company_name || a.title)}</span><span class="text-[10px] text-slate-500">${esc(this.getUser(a.owner_id).name)}</span></div>
          <div class="text-[11px] text-amber-900 mt-0.5 whitespace-pre-line leading-snug">${esc(a.leadership_ask || 'Input needed')}</div>
        </div>`).join('') || `<div class="py-6 text-center text-slate-400">No open asks for leadership.</div>`;
    }

    // Gone quiet
    const quietEl = document.getElementById('home-quiet');
    const quiet = ov.gone_quiet || [];
    set('home-quiet-count', quiet.length);
    if (quietEl) {
      quietEl.innerHTML = quiet.map(q => {
        const days = this.daysSince(q.last_activity_at);
        return `
          <div class="py-2 flex items-start justify-between gap-2 cursor-pointer hover:bg-slate-50 -mx-1 px-1 rounded" onclick="App.openRecordDetail('${q.id}')">
            <div class="min-w-0"><div class="font-semibold text-slate-900 truncate">${esc(q.company_name || q.title)} ${this.priorityChip(q.priority)}</div><div class="text-[11px] text-slate-500 truncate">${esc(q.next_step || q.stage_name)}</div></div>
            <div class="text-right shrink-0"><div class="text-[11px] font-bold ${days > 21 ? 'text-rose-600' : 'text-amber-700'}">${days !== null ? days + 'd' : '—'}</div><div class="text-[10px] text-slate-400">${esc(this.getUser(q.owner_id).name)}</div></div>
          </div>`;
      }).join('') || `<div class="py-6 text-center text-slate-400">Everyone has been contacted recently.</div>`;
    }

    // Live accounts by owner
    const ownerEl = document.getElementById('home-by-owner');
    if (ownerEl) {
      const rows = Object.entries(ov.by_owner || {}).map(([uid, v]) => ({ name: uid === 'unassigned' ? 'To confirm' : this.getUser(uid).name, ...v }))
        .sort((a, b) => b.live - a.live);
      ownerEl.innerHTML = rows.map(r => `<tr><td class="py-1.5 font-semibold text-slate-800">${esc(r.name)}</td><td class="text-right">${r.partners}</td><td class="text-right text-rose-700 font-semibold">${r.hot}</td><td class="text-right">${r.warm}</td><td class="text-right">${r.waiting}</td><td class="text-right font-bold">${r.live}</td></tr>`).join('')
        || `<tr><td colspan="6" class="py-4 text-center text-slate-400">No data yet.</td></tr>`;
    }
  },

  // Contacts (Clean table + Dynamic Owner/Scope Filtering)
  renderContacts() {
    const tbody = document.getElementById('contacts-tbody');
    if (!tbody) return;
    this.loadDuplicateBanner();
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

  // ---- Duplicate contacts (admins) ------------------------------------------------------------
  async loadDuplicateBanner(force = false) {
    const banner = document.getElementById('dup-banner');
    if (!banner) return;
    const isAdmin = this.currentUser && this.currentUser.role === 'Admin';
    if (!isAdmin) { banner.classList.add('hidden'); return; }
    if (!force && this._dupLoadedAt && Date.now() - this._dupLoadedAt < 60000) return this._paintDupBanner();
    try {
      const res = await API.getContactDuplicates();
      this.dupGroups = res.groups || [];
      this._dupLoadedAt = Date.now();
    } catch (e) { this.dupGroups = []; }
    this._paintDupBanner();
  },

  _paintDupBanner() {
    const banner = document.getElementById('dup-banner');
    const groups = this.dupGroups || [];
    banner?.classList.toggle('hidden', !groups.length);
    banner?.classList.toggle('flex', !!groups.length);
    const people = groups.reduce((a, g) => a + g.contacts.length, 0);
    const t = document.getElementById('dup-banner-text');
    if (t) t.textContent = `${groups.length} email address${groups.length === 1 ? ' is' : 'es are'} used by more than one contact (${people} contacts). Merge them so each person's history is in one place.`;
  },

  async openDuplicatesModal() {
    await this.loadDuplicateBanner(true);
    document.getElementById('modal-duplicates')?.classList.remove('hidden');
    this.renderDuplicateGroups();
  },

  closeDuplicatesModal() {
    document.getElementById('modal-duplicates')?.classList.add('hidden');
  },

  renderDuplicateGroups() {
    const box = document.getElementById('dup-list');
    if (!box) return;
    const groups = this.dupGroups || [];
    const esc = (v) => this._escapeHtml(v || '');
    const sameName = groups.filter(g => g.same_name).length;
    const all = document.getElementById('dup-merge-all');
    if (all) { all.classList.toggle('hidden', !sameName); all.textContent = `Merge all ${sameName} with the same name`; delete all.dataset.armed; }
    const foot = document.getElementById('dup-footer');
    if (foot) foot.textContent = groups.length ? `${groups.length} group${groups.length === 1 ? '' : 's'} to review` : '';
    if (!groups.length) {
      box.innerHTML = '<div class="py-10 text-center text-slate-500">No duplicates left. Each email belongs to one contact.</div>';
      return;
    }
    this._dupChoice = this._dupChoice || {};
    box.innerHTML = groups.map((g, gi) => {
      const choice = this._dupChoice[g.email] || g.suggested_keep_id;
      return `<div class="border ${g.same_name ? 'border-slate-200' : 'border-amber-300 bg-amber-50/40'} rounded-xl p-3">
        <div class="flex items-center justify-between gap-2 mb-2">
          <div class="font-semibold text-slate-900">${esc(g.email)}</div>
          ${g.same_name ? '<span class="text-[10px] text-slate-500">Same name: very likely the same person</span>'
                        : '<span class="text-[10px] font-semibold text-amber-800">Different names: check if this is a shared inbox</span>'}
        </div>
        <div class="space-y-1.5">${g.contacts.map(c => {
          const l = c.links || {};
          const linked = [l.deals ? `${l.deals} record${l.deals === 1 ? '' : 's'}` : '', l.touchpoints ? `${l.touchpoints} activity` : '',
                          l.tasks ? `${l.tasks} task${l.tasks === 1 ? '' : 's'}` : '', l.emails ? `${l.emails} email${l.emails === 1 ? '' : 's'}` : '']
                          .filter(Boolean).join(' · ') || 'nothing linked';
          return `<label class="flex items-start gap-2 p-2 rounded-lg border ${c.id === choice ? 'border-teal-500 bg-teal-50' : 'border-slate-200 bg-white'} cursor-pointer">
            <input type="radio" name="dupkeep-${gi}" ${c.id === choice ? 'checked' : ''} onchange="App._dupChoice[App.dupGroups[${gi}].email]='${c.id}';App.renderDuplicateGroups()" class="mt-0.5">
            <span class="min-w-0 flex-1">
              <span class="block font-semibold text-slate-900">${esc(`${c.first_name || ''} ${c.last_name || ''}`.trim() || '(no name)')}
                ${c.id === g.suggested_keep_id ? '<span class="ml-1 text-[9px] font-bold text-teal-700 bg-teal-100 px-1.5 py-0.5 rounded">suggested</span>' : ''}</span>
              <span class="block text-[11px] text-slate-500">${esc(c.title)}${c.title ? ' · ' : ''}${esc(c.company_name || 'no organisation')} · owner ${esc(c.owner_name || 'none')} · from ${esc(c.source || 'unknown')}</span>
              <span class="block text-[10px] text-slate-400">${linked}${c.phone ? ' · ' + esc(c.phone) : ''}</span>
            </span></label>`;
        }).join('')}</div>
        <div class="flex justify-end gap-2 mt-2">
          <button type="button" onclick="App.dupAction(this,'separate',${gi})" class="px-2.5 py-1 border border-slate-300 rounded-lg hover:bg-slate-50">Different people</button>
          <button type="button" onclick="App.dupAction(this,'merge',${gi})" class="px-2.5 py-1 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-lg">Merge into selected</button>
        </div>
      </div>`;
    }).join('');
  },

  // First click arms the button, second click confirms (no browser pop-ups)
  async dupAction(btn, kind, gi) {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.dataset.label = btn.textContent;
      btn.textContent = kind === 'merge' ? 'Click again to merge' : 'Click again to confirm';
      setTimeout(() => { if (btn.isConnected && btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = btn.dataset.label; } }, 4000);
      return;
    }
    const g = (this.dupGroups || [])[gi];
    if (!g) return;
    const email = g.email;
    const keep = (this._dupChoice || {})[email] || g.suggested_keep_id;
    const others = g.contacts.map(c => c.id).filter(id => id !== keep);
    btn.disabled = true;
    try {
      if (kind === 'merge') {
        const r = await API.mergeContacts(keep, others);
        const moved = Object.entries(r.moved || {}).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ');
        this.showToast(`Merged ${others.length} contact${others.length === 1 ? '' : 's'} into one${moved ? ` (moved ${moved})` : ''}.`);
      } else {
        await API.keepContactsSeparate(keep, others);
        this.showToast(`Kept separate: the address stays on one contact, the others have it in their notes.`);
      }
      delete this._dupChoice[email];
      await this.loadDuplicateBanner(true);
      this.renderDuplicateGroups();
      this.refreshData();
    } catch (e) {
      this.showToast(e.message || 'Could not save', null, true);
      btn.disabled = false;
    }
  },

  async mergeAllSuggested() {
    const btn = document.getElementById('dup-merge-all');
    const groups = (this.dupGroups || []).filter(g => g.same_name);
    if (!groups.length) return;
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = `Click again to merge ${groups.length} group${groups.length === 1 ? '' : 's'}`;
      return;
    }
    btn.disabled = true;
    let done = 0;
    for (const g of groups) {
      const keep = (this._dupChoice || {})[g.email] || g.suggested_keep_id;
      try { await API.mergeContacts(keep, g.contacts.map(c => c.id).filter(id => id !== keep)); done++; }
      catch (e) { this.showToast(`${g.email}: ${e.message}`, null, true); }
    }
    btn.disabled = false;
    this.showToast(`Merged ${done} group${done === 1 ? '' : 's'}. Groups with different names are left for you to review.`);
    await this.loadDuplicateBanner(true);
    this.renderDuplicateGroups();
    this.refreshData();
  },

  // Companies / Organisations (Dynamically scoped by Role / View)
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

      const sectorBadge = co.category || co.industry || '';
      const sc = this.lookupColor('org_category', co.category, '#2563eb');
      const sectorColor = '';
      const lead = lDeals[0];
      const leadStage = lead ? this.getStage(lead.stage_id) : null;
      const subtitle = lead ? `${leadStage.name}${lead.discussing ? ' · ' + lead.discussing : ''}` : (co.location || '');
      return `
        <div onclick="App.openCompanyDetail('${co.id}')" class="p-5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 hover:shadow-xs transition cursor-pointer flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="font-bold text-sm text-slate-900 truncate" title="${this._escapeHtml(co.name)}">${this._escapeHtml(co.name)}</h3>
                ${co.website ? `
                  <a href="${co.website.startsWith('http') ? co.website : 'https://' + co.website}" target="_blank" onclick="event.stopPropagation()" class="text-[11px] text-teal-700 hover:underline mt-0.5 inline-block truncate max-w-[200px]">
                    ${co.website.replace('https://', '').replace('http://', '').replace(/\/$/, '')} &nearr;
                  </a>
                ` : ''}
                ${subtitle ? `<div class="text-[11px] text-slate-500 mt-0.5 line-clamp-2">${this._escapeHtml(subtitle)}</div>` : ''}
              </div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0" style="background:${sc}14;color:${sc};border-color:${sc}55">
                ${this._escapeHtml(sectorBadge)}
              </span>
            </div>
            ${co.location ? `<div class="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg> ${co.location}</div>` : ''}
          </div>

          <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <div class="flex items-center space-x-3 text-[11px] text-slate-500">
              <span><strong>${contactCount}</strong> Contacts</span>
              <span>•</span>
              <span><strong>${dealCount}</strong> Partnerships</span>
            </div>
            <div class="flex items-center space-x-1.5">
              ${this.getOwnerAvatarHtml(owner, 'w-5 h-5 text-[9px]')}
              <span class="text-[10px] text-slate-500" title="Owner: ${owner.name}">${owner.name}</span>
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
    const progs = (this.products || []).filter(p => p.is_active !== false);
    const badgeCount = document.getElementById('badge-programs-count');
    if (badgeCount) badgeCount.textContent = `${progs.length} programme${progs.length === 1 ? '' : 's'}`;
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const addBtn = document.getElementById('btn-add-program');
    if (addBtn) addBtn.style.display = isMember ? 'none' : 'inline-flex';
    const pool = this.allDeals || [];
    const progsOf = d => { let p = d.programmes; if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = []; } } return p || []; };
    if (!progs.length) {
      grid.innerHTML = `<div class="col-span-3 text-center py-12 text-slate-400 text-xs">No programmes yet.${isMember ? '' : ' Add them here or in Settings → Programmes.'}</div>`;
      return;
    }
    grid.innerHTML = progs.map(p => {
      const linked = pool.filter(d => progsOf(d).includes(p.name));
      const contributing = linked.filter(d => [5, 6].includes(d.master_group)).length;
      return `
        <div class="p-5 rounded-2xl border border-slate-200 bg-white hover:border-teal-400 transition flex flex-col justify-between">
          <div>
            <div class="flex items-start justify-between gap-2">
              <h3 class="font-bold text-sm text-slate-900 leading-snug">${this._escapeHtml(p.name)}</h3>
              <span class="text-[10px] font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200 whitespace-nowrap">${linked.length} linked</span>
            </div>
            <p class="text-xs text-slate-500 mt-1.5 leading-relaxed">${this._escapeHtml(p.description || '')}</p>
            <div class="mt-3 flex flex-wrap gap-1">
              ${linked.slice(0, 8).map(d => `<button onclick="App.openRecordDetail('${d.id}')" class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-teal-50 text-slate-700">${this._escapeHtml(d.company_name || d.title)}</button>`).join('')}
              ${linked.length > 8 ? `<span class="text-[10px] text-slate-400">+${linked.length - 8} more</span>` : ''}
            </div>
          </div>
          <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>${contributing} contributing partner${contributing === 1 ? '' : 's'} · ${p.contributions || 0} contributions</span>
            ${!isMember ? `<button onclick="App.navigate('settings'); App.renderSettings('programmes')" class="text-teal-700 font-semibold hover:underline">Edit</button>` : ''}
          </div>
        </div>`;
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
            if (deal) relatedLabel = `• Partnership: ${deal.title}`;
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
                  <div class="font-semibold text-xs text-slate-900 leading-snug ${isDone ? 'line-through text-slate-400' : ''}">${this._escapeHtml(t.subject)}</div>
                  <div class="text-[11px] text-slate-500 mt-1 flex items-center space-x-2 truncate">
                    <select onclick="event.stopPropagation()" onchange="App.updateTaskField('${t.id}', 'priority', this.value)" class="px-1 py-0 rounded border text-[10px] ${prioClass}">${['High', 'Medium', 'Low'].map(p => `<option ${t.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
                    <label class="${isOverdue ? 'text-rose-600 font-bold bg-rose-50 px-1.5 py-0.2 rounded' : 'text-slate-400'}">Due <input type="date" value="${this._escapeHtml(t.due_at || '')}" onclick="event.stopPropagation()" onchange="App.updateTaskField('${t.id}', 'due_at', this.value)" class="bg-transparent border-0 p-0 text-[11px] ${isOverdue ? 'text-rose-600 font-bold' : 'text-slate-500'}" /></label>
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

  async updateTaskField(id, field, value) {
    try {
      await API.updateTask(id, { [field]: value });
      this.tasks = await API.getTasks();
      this.renderActivities();
      this.renderHome();
      this.showToast('Task updated');
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  populatePipelineSelects() {
    const opts = this.pipelines.map(p => `<option value="${p.id}">${this._escapeHtml(p.name)}</option>`).join('');
    ['add-deal-pipeline', 'stage-modal-pipeline'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const prev = el.value;
      el.innerHTML = opts;
      if (prev && this.pipelines.some(p => p.id === prev)) el.value = prev;
    });
    const src = document.getElementById('add-deal-source');
    if (src) {
      const prev = src.value;
      src.innerHTML = ((this.meta && this.meta.channels) || []).map(c => `<option>${this._escapeHtml(c)}</option>`).join('');
      if (prev) src.value = prev;
    }
    const grp = document.getElementById('stage-modal-group');
    if (grp) grp.innerHTML = ((this.meta && this.meta.master_groups) || []).map(g => `<option value="${g.group}">${g.group}. ${this._escapeHtml(g.name)}</option>`).join('');
  },

  // Reports (role-scoped)
  // ---- Reports: date-aware analytics (GET /api/reports/analytics) ---------------------------
  _localIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  },

  // Period presets. Financial year runs April–March (India).
  reportRange(preset) {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const iso = (d) => this._localIso(d);
    const minus = (n) => { const d = new Date(t); d.setDate(d.getDate() - n); return d; };
    const fyStartYear = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1;
    switch (preset) {
      case '7d': return { from: iso(minus(6)), to: iso(t) };
      case '90d': return { from: iso(minus(89)), to: iso(t) };
      case 'month': return { from: iso(new Date(t.getFullYear(), t.getMonth(), 1)), to: iso(t) };
      case 'lastmonth': return { from: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: iso(new Date(t.getFullYear(), t.getMonth(), 0)) };
      case 'quarter': { const q = Math.floor(t.getMonth() / 3) * 3; return { from: iso(new Date(t.getFullYear(), q, 1)), to: iso(t) }; }
      case 'fy': return { from: iso(new Date(fyStartYear, 3, 1)), to: iso(t) };
      case 'lastfy': return { from: iso(new Date(fyStartYear - 1, 3, 1)), to: iso(new Date(fyStartYear, 2, 31)) };
      case 'all': return { from: '', to: '' };
      case 'custom': return {
        from: document.getElementById('rep-from')?.value || iso(minus(29)),
        to: document.getElementById('rep-to')?.value || iso(t) };
      default: return { from: iso(minus(29)), to: iso(t) };
    }
  },

  onReportPeriodChange() {
    const preset = document.getElementById('rep-period')?.value || '30d';
    const custom = document.getElementById('rep-custom');
    if (custom) { custom.classList.toggle('hidden', preset !== 'custom'); custom.classList.toggle('flex', preset === 'custom'); }
    if (preset === 'custom') {
      const r = this.reportRange(this._lastReportRange ? 'custom' : '30d');
      const f = document.getElementById('rep-from'), to = document.getElementById('rep-to');
      if (f && !f.value) f.value = (this._lastReportRange && this._lastReportRange.from) || r.from;
      if (to && !to.value) to.value = (this._lastReportRange && this._lastReportRange.to) || r.to;
    }
    this.renderReports();
  },

  _initReportFilters() {
    const saved = (() => { try { return JSON.parse(localStorage.getItem('sama_crm_reports') || '{}'); } catch (e) { return {}; } })();
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const pipeSel = document.getElementById('rep-pipeline');
    if (pipeSel) {
      const cur = pipeSel.value || saved.pipeline || 'all';
      pipeSel.innerHTML = `<option value="all">All pipelines</option>` + this.pipelines.map(p => `<option value="${p.id}">${this._escapeHtml(p.name)}</option>`).join('');
      pipeSel.value = [...pipeSel.options].some(o => o.value === cur) ? cur : 'all';
    }
    const ownerSel = document.getElementById('rep-owner');
    document.getElementById('rep-owner-wrap')?.classList.toggle('hidden', !!isMember);
    if (ownerSel && !isMember) {
      const cur = ownerSel.value || saved.owner || 'all';
      ownerSel.innerHTML = `<option value="all">Everyone</option>` + this.users.filter(u => u.is_active !== false && u.is_active !== 0)
        .map(u => `<option value="${u.id}">${this._escapeHtml(u.name)}</option>`).join('');
      ownerSel.value = [...ownerSel.options].some(o => o.value === cur) ? cur : 'all';
    }
    const period = document.getElementById('rep-period');
    if (period && !this._reportFiltersReady) {
      if (saved.period) period.value = saved.period;
      if (saved.period === 'custom') {
        document.getElementById('rep-from').value = saved.from || '';
        document.getElementById('rep-to').value = saved.to || '';
        document.getElementById('rep-custom')?.classList.remove('hidden');
        document.getElementById('rep-custom')?.classList.add('flex');
      }
    }
    this._reportFiltersReady = true;
  },

  async renderReports() {
    this._initReportFilters();
    const preset = document.getElementById('rep-period')?.value || '30d';
    const range = this.reportRange(preset);
    this._lastReportRange = range;
    const pipeline = document.getElementById('rep-pipeline')?.value || 'all';
    const isMember = this.currentUser && this.currentUser.role === 'Member';
    const owner = isMember ? this.currentUser.id : (document.getElementById('rep-owner')?.value || 'all');
    try { localStorage.setItem('sama_crm_reports', JSON.stringify({ period: preset, pipeline, owner, from: range.from, to: range.to })); } catch (e) {}
    const body = document.getElementById('rep-body');
    body?.classList.add('opacity-60');
    const token = (this._reportReq = (this._reportReq || 0) + 1);
    try {
      const data = await API.getAnalytics({ date_from: range.from, date_to: range.to, pipeline_id: pipeline, owner_id: owner });
      if (token !== this._reportReq) return;   // a newer filter change is already loading
      this.reportData = data;
      this._reportShown = 50;
      this.renderReportHeader(data, preset);
      this.renderReportKpis(data);
      this.renderReportTrend(data);
      this.renderReportHealth(data);
      this.renderReportFunnel(data);
      this.renderReportTeam(data);
      this.renderReportMix(data);
      this.renderReportBars('rep-channels', data.channels.map(c => ({ label: c.channel, count: c.count })), '#0f766e', 'No conversations logged in this period.');
      const rm = data.reach_meta || {};
      const sub = document.getElementById('rep-reach-sub');
      if (sub) sub.textContent = `${rm.started || 0} records first contacted in the period · channel known for ${rm.known || 0} · Email + Call counts under both`;
      this.renderReportBars('rep-reach', data.reach.map(c => ({ label: c.channel, count: c.count })), '#2563eb', 'No new prospects in this period.', rm.known || 0);
      this.renderReportReasons(data);
      this.renderReportSpeed(data);
      this.renderReportTop(data);
      this.renderReportRecords();
      this.renderReportAudit();
    } catch (e) {
      console.error('Reports failed:', e);
      this.showToast(e.message || 'Could not load reports', null, true);
    } finally {
      if (token === this._reportReq) body?.classList.remove('opacity-60');
    }
  },

  _fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  },
  _num(n) { return Number(n || 0).toLocaleString('en-IN'); },

  renderReportHeader(data, preset) {
    const el = document.getElementById('rep-period-label');
    if (!el) return;
    const p = data.period;
    const scope = [data.filters.pipeline_id === 'all' ? 'All pipelines' : this.pipelineName(data.filters.pipeline_id),
                   data.filters.owner_id === 'all' ? 'everyone' : (this.getUser(data.filters.owner_id).name || '')].join(' · ');
    el.textContent = p.all_time
      ? `All time (${this._fmtDate(p.from)} – ${this._fmtDate(p.to)}) · ${scope}`
      : `${this._fmtDate(p.from)} – ${this._fmtDate(p.to)} (${p.days} days) · compared with ${this._fmtDate(p.previous_from)} – ${this._fmtDate(p.previous_to)} · ${scope}`;
  },

  renderReportKpis(data) {
    const box = document.getElementById('rep-kpis');
    if (!box) return;
    const k = data.kpis;
    const delta = (x) => {
      if (data.period.all_time || x.previous === null || x.previous === undefined) return '';
      if (x.change_pct === null || x.change_pct === undefined) {
        return x.value > 0
          ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700" title="None in the previous period">▲ new</span>`
          : `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500" title="None in either period">no change</span>`;
      }
      const up = x.change_pct > 0, flat = x.change_pct === 0;
      const cls = flat ? 'bg-slate-100 text-slate-600' : up ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700';
      return `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded ${cls}" title="Previous period: ${this._num(x.previous)}">${flat ? '±' : up ? '▲' : '▼'} ${Math.abs(x.change_pct)}%</span>`;
    };
    const received = [];
    if (k.devices.value) received.push(`${this._num(k.devices.value)} devices`);
    if (k.funds.value) received.push(`₹${this._num(k.funds.value)}`);
    if (k.hours.value) received.push(`${this._num(k.hours.value)} hrs`);
    const cards = [
      { label: 'New prospects', v: k.new_prospects, tip: 'Records whose first contact falls in the period', color: '#f59e0b' },
      { label: 'Conversations', v: k.conversations, tip: 'Emails, calls, LinkedIn / WhatsApp messages and first outreach logged (meetings counted separately)', color: '#0f766e' },
      { label: 'Meetings held', v: k.meetings, tip: 'Meetings dated in the period and not planned / cancelled' + (data.undated_meetings ? `. ${data.undated_meetings} meetings have no date in the sheet, so they are on their records but not counted in any period.` : ''), color: '#6366f1',
        sub: data.undated_meetings ? `${data.period.all_time || k.meetings.previous === null ? '' : `previous: ${this._num(k.meetings.previous)} · `}+${this._num(data.undated_meetings)} with no date` : '' },
      { label: 'Partners onboarded', v: k.partners_onboarded, tip: 'First contribution received (or onboarding date) in the period', color: '#059669',
        sub: `${this._num(k.partners_total.value)} partners in total` },
      { label: 'Contributions received', v: k.contributions, tip: 'Contributions recorded with a received date in the period', color: '#0891b2',
        sub: received.join(' · ') || (k.contributions.value ? 'recorded without quantities' : 'none in this period') },
      { label: 'Active pipeline', v: k.active_pipeline, tip: 'Records in an active stage today', color: '#334155',
        sub: `${this._num(data.health.hot)} hot · ${this._num(data.health.warm)} warm`, today: true },
    ];
    box.innerHTML = cards.map(c => `
      <div class="bg-white rounded-2xl border border-slate-200 p-4 relative overflow-hidden" title="${this._escapeHtml(c.tip)}">
        <div class="absolute inset-x-0 top-0 h-1" style="background:${c.color}"></div>
        <div class="text-[11px] font-semibold text-slate-500">${c.label}${c.today ? ' <span class="font-normal text-slate-400">· today</span>' : ''}</div>
        <div class="flex items-end justify-between mt-1.5">
          <div class="text-2xl font-extrabold text-slate-900">${this._num(c.v.value)}</div>
          ${c.today ? '' : delta(c.v)}
        </div>
        <div class="text-[10px] text-slate-400 mt-1 truncate">${c.sub || (data.period.all_time || c.v.previous === null ? '&nbsp;' : `previous period: ${this._num(c.v.previous)}`)}</div>
      </div>`).join('');
  },

  renderReportTrend(data) {
    const box = document.getElementById('rep-trend');
    if (!box) return;
    const t = data.trend, labels = t.labels;
    const defs = [
      { key: 'conversations', name: 'Conversations', color: '#0f766e' },
      { key: 'meetings', name: 'Meetings held', color: '#6366f1' },
      { key: 'new_prospects', name: 'New prospects', color: '#f59e0b' },
      { key: 'contributions', name: 'Contributions', color: '#059669' },
    ];
    const hidden = this._trendHidden || (this._trendHidden = {});
    const legend = document.getElementById('rep-trend-legend');
    if (legend) legend.innerHTML = defs.map(d => `<button type="button" onclick="App._trendHidden['${d.key}']=!App._trendHidden['${d.key}'];App.renderReportTrend(App.reportData)"
        class="flex items-center gap-1.5 ${hidden[d.key] ? 'opacity-40' : ''}"><span class="w-3 h-1.5 rounded" style="background:${d.color}"></span>${d.name} <b class="text-slate-700">${this._num(t.series[d.key].reduce((a, b) => a + b, 0))}</b></button>`).join('');
    const sub = document.getElementById('rep-trend-sub');
    if (sub) sub.textContent = `Per ${t.unit} · click a series to show or hide it`;
    if (!labels.length) { box.innerHTML = '<div class="py-10 text-center text-slate-400 text-xs">No data</div>'; return; }
    const W = 760, H = 220, L = 34, R = 10, T = 10, B = 26;
    const shown = defs.filter(d => !hidden[d.key]);
    const max = Math.max(1, ...shown.flatMap(d => t.series[d.key]));
    const nice = (() => { const p = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / p) * p; })();
    const x = (i) => L + (labels.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (labels.length - 1));
    const y = (v) => T + (H - T - B) * (1 - v / nice);
    const fmt = (iso) => {
      const d = new Date(iso + 'T00:00:00');
      return t.unit === 'month' ? d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    };
    const every = Math.max(1, Math.ceil(labels.length / 8));
    let svg = `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Activity over time">`;
    for (let i = 0; i <= 4; i++) {
      const v = nice * i / 4, yy = y(v);
      svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#eef2f6"/><text x="${L - 6}" y="${yy + 3}" text-anchor="end" font-size="10" fill="#94a3b8">${Math.round(v)}</text>`;
    }
    labels.forEach((l, i) => { if (i % every === 0 || (i === labels.length - 1 && (labels.length - 1) % every >= Math.ceil(every / 2))) svg += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#94a3b8">${fmt(l)}</text>`; });
    const bw = Math.max(2, Math.min(14, (W - L - R) / labels.length * 0.35));
    shown.forEach(d => {
      const vals = t.series[d.key];
      if (d.key === 'contributions') {
        vals.forEach((v, i) => { if (v) svg += `<rect x="${x(i) - bw / 2}" y="${y(v)}" width="${bw}" height="${H - B - y(v)}" rx="2" fill="${d.color}" opacity=".8"><title>${fmt(labels[i])}: ${v} contribution(s)</title></rect>`; });
        return;
      }
      svg += `<polyline fill="none" stroke="${d.color}" stroke-width="2" stroke-linejoin="round" points="${vals.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>`;
      vals.forEach((v, i) => { svg += `<circle cx="${x(i)}" cy="${y(v)}" r="${labels.length > 60 ? 1.5 : 3}" fill="#fff" stroke="${d.color}" stroke-width="1.5"><title>${fmt(labels[i])}: ${v} ${d.name.toLowerCase()}</title></circle>`; });
    });
    box.innerHTML = svg + '</svg>';
  },

  renderReportHealth(data) {
    const box = document.getElementById('rep-health');
    if (!box) return;
    const h = data.health;
    const colors = { '0-7 days': '#059669', '8-14 days': '#84cc16', '15-30 days': '#f59e0b', '31+ days': '#ef4444', 'No activity yet': '#94a3b8' };
    const total = Math.max(1, h.active);
    const bar = h.last_activity_age.map(a => a.count ? `<div style="width:${a.count * 100 / total}%;background:${colors[a.label]}" title="${a.label}: ${a.count}"></div>` : '').join('');
    const item = (label, n, cls, hint) => `<div class="flex items-center justify-between py-1.5" title="${hint}"><span class="text-slate-600">${label}</span><span class="font-bold ${n ? cls : 'text-slate-400'}">${this._num(n)}</span></div>`;
    box.innerHTML = `
      <div class="flex items-end justify-between mb-2"><div class="text-3xl font-extrabold text-slate-900">${this._num(h.active)}</div><div class="text-[11px] text-slate-500">active records</div></div>
      <div class="flex h-2.5 rounded-full overflow-hidden bg-slate-100 mb-2">${bar}</div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-slate-500 mb-3">
        ${h.last_activity_age.map(a => `<div class="flex items-center gap-1.5"><span class="w-2 h-2 rounded-full" style="background:${colors[a.label]}"></span>${a.label}: <b class="text-slate-700">${a.count}</b></div>`).join('')}
      </div>
      <div class="text-xs divide-y divide-slate-100 border-t border-slate-100">
        ${item(`Gone quiet (no contact for ${h.quiet_after_days}+ days)`, h.gone_quiet, 'text-rose-600', 'Set the number of days in Settings')}
        ${item('Next step overdue', h.overdue_next_steps, 'text-amber-600', 'Next-step date before today')}
        ${item('Tasks overdue', h.overdue_tasks, 'text-amber-600', 'Pending tasks due before today')}
        ${item('Waiting on leadership', h.leadership_asks, 'text-indigo-600', 'Records flagged as needing leadership input')}
      </div>`;
  },

  renderReportFunnel(data) {
    const box = document.getElementById('rep-funnel');
    const sub = document.getElementById('rep-funnel-sub');
    const m = data.funnel_meta;
    if (sub) sub.textContent = `${m.started} records first contacted in the period, by the furthest step reached · ${m.closed_or_not_now} since closed or set to "not now"`;
    if (!box) return;
    const top = Math.max(1, data.funnel[0] ? data.funnel[0].count : 1);
    const shades = ['#94a3b8', '#64748b', '#0ea5e9', '#8b5cf6', '#10b981', '#047857'];
    box.innerHTML = data.funnel.map((f, i) => `
      <div>
        <div class="flex items-center justify-between text-xs mb-1">
          <span class="font-semibold text-slate-700">${this._escapeHtml(f.name)}</span>
          <span class="text-slate-500"><b class="text-slate-900">${this._num(f.count)}</b>${f.from_previous_pct !== null ? ` · <span title="Of the previous step">${f.from_previous_pct}% →</span>` : ''}</span>
        </div>
        <div class="h-6 bg-slate-100 rounded-md overflow-hidden"><div class="h-6 rounded-md flex items-center justify-end pr-2 text-[10px] font-bold text-white"
          style="width:${Math.max(f.count ? 4 : 0, f.count * 100 / top)}%;background:${shades[i % shades.length]}">${f.of_started_pct !== null && f.count ? f.of_started_pct + '%' : ''}</div></div>
      </div>`).join('') || '<div class="text-slate-400 text-xs">No records</div>';
  },

  renderReportTeam(data) {
    const box = document.getElementById('rep-team');
    if (!box) return;
    if (!data.team.length) { box.innerHTML = '<div class="py-6 text-center text-slate-400 text-xs">No records for this selection.</div>'; return; }
    const maxAct = Math.max(1, ...data.team.map(r => r.conversations + r.meetings));
    const c = (n, cls = 'text-slate-800') => `<td class="py-2 px-2 text-right ${n ? cls : 'text-slate-300'} font-semibold">${this._num(n)}</td>`;
    box.innerHTML = `<table class="w-full text-xs">
      <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-200"><tr>
        <th class="py-2 px-2 text-left">Owner</th><th class="py-2 px-2 text-left w-1/4">Activity</th>
        <th class="py-2 px-2 text-right" title="Conversations logged in the period">Conv.</th><th class="py-2 px-2 text-right">Meetings</th>
        <th class="py-2 px-2 text-right" title="First contacted in the period">New</th><th class="py-2 px-2 text-right">Onboarded</th>
        <th class="py-2 px-2 text-right" title="Active records today">Active</th><th class="py-2 px-2 text-right">Gone quiet</th><th class="py-2 px-2 text-right">Overdue tasks</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${data.team.map(r => `<tr class="hover:bg-slate-50">
        <td class="py-2 px-2 font-semibold text-slate-900 whitespace-nowrap">${this._escapeHtml(r.name)}</td>
        <td class="py-2 px-2"><div class="flex h-2 rounded-full overflow-hidden bg-slate-100">
          <div style="width:${r.conversations * 100 / maxAct}%;background:#0f766e" title="${r.conversations} conversations"></div>
          <div style="width:${r.meetings * 100 / maxAct}%;background:#6366f1" title="${r.meetings} meetings"></div></div></td>
        ${c(r.conversations)}${c(r.meetings, 'text-indigo-700')}${c(r.new_prospects, 'text-amber-700')}${c(r.partners_onboarded, 'text-emerald-700')}
        ${c(r.active)}${c(r.gone_quiet, 'text-rose-600')}${c(r.overdue_tasks, 'text-amber-600')}</tr>`).join('')}</tbody></table>`;
  },

  renderReportMix(data) {
    const box = document.getElementById('rep-mix');
    if (!box) return;
    const mix = data.contribution_mix || [];
    if (!mix.length) { box.innerHTML = '<div class="py-6 text-center text-slate-400 text-xs">No contribution types recorded yet.</div>'; return; }
    const maxN = Math.max(1, ...mix.map(m => m.active + m.onboarded + m.closed));
    box.innerHTML = mix.map(m => {
      const total = m.active + m.onboarded + m.closed;
      const rec = [];
      if (m.received_qty) rec.push(`${this._num(m.received_qty)} ${m.unit && !['INR', 'hours'].includes(m.unit) ? m.unit : 'items'}`);
      if (m.received_amount) rec.push(`₹${this._num(m.received_amount)}`);
      if (m.received_hours) rec.push(`${this._num(m.received_hours)} hrs`);
      const w = (n) => `${n * 100 / maxN}%`;
      return `<div class="space-y-1">
        <div class="flex items-center justify-between text-xs">${this.contributionChip(m.type)}<b class="text-slate-900">${total}</b></div>
        <div class="flex h-2 rounded-full overflow-hidden bg-slate-100" title="${m.onboarded} partners · ${m.active} active · ${m.closed} closed">
          <div style="width:${w(m.onboarded)};background:#059669"></div><div style="width:${w(m.active)};background:#818cf8"></div><div style="width:${w(m.closed)};background:#cbd5e1"></div></div>
        <div class="flex justify-between text-[10px] text-slate-500"><span>${m.onboarded} partners · ${m.active} active${m.closed ? ` · ${m.closed} closed` : ''}</span>
          <span class="font-semibold text-emerald-700">${rec.length ? 'Received: ' + rec.join(', ') : ''}</span></div></div>`;
    }).join('') + (data.contribution_not_specified ? `<div class="text-[10px] text-slate-400 pt-2 border-t border-slate-100">${data.contribution_not_specified} records have no contribution type yet.</div>` : '');
  },

  renderReportBars(id, rows, color, empty, denominator) {
    const box = document.getElementById(id);
    if (!box) return;
    if (!rows.length) { box.innerHTML = `<div class="py-6 text-center text-slate-400 text-xs">${empty}</div>`; return; }
    const total = denominator || rows.reduce((a, r) => a + r.count, 0) || 1;
    const max = Math.max(1, ...rows.map(r => r.count));
    box.innerHTML = rows.map(r => `<div class="space-y-1">
      <div class="flex items-center justify-between text-xs"><span class="font-medium text-slate-700">${this._escapeHtml(r.label)}</span>
        <span><b class="text-slate-900">${this._num(r.count)}</b> <span class="text-slate-400">${Math.round(r.count * 100 / total)}%</span></span></div>
      <div class="h-2 bg-slate-100 rounded-full overflow-hidden"><div class="h-2 rounded-full" style="width:${Math.max(3, r.count * 100 / max)}%;background:${color}"></div></div></div>`).join('');
  },

  renderReportReasons(data) {
    const box = document.getElementById('rep-reasons');
    if (!box) return;
    const rows = data.reasons || [];
    if (!rows.length) { box.innerHTML = '<div class="py-6 text-center text-slate-400 text-xs">No declined or "not now" records.</div>'; return; }
    const total = rows.reduce((a, r) => a + r.count, 0);
    box.innerHTML = rows.slice(0, 8).map(r => `<div class="flex items-start justify-between gap-3 text-xs py-1">
        <span class="text-slate-700 leading-snug">${this._escapeHtml(r.reason)}</span>
        <span class="shrink-0 text-right"><b class="text-slate-900">${r.count}</b>
          <span class="block text-[10px] text-slate-400">${[r.closed ? `${r.closed} declined` : '', r.not_now ? `${r.not_now} not now` : ''].filter(Boolean).join(' · ')}</span></span></div>`).join('')
      + (rows.length > 8 ? `<div class="text-[10px] text-slate-400 pt-1">+ ${rows.length - 8} other reasons (${total} records in total)</div>` : '');
  },

  renderReportSpeed(data) {
    const box = document.getElementById('rep-speed');
    if (!box) return;
    const s = data.speed;
    box.innerHTML = s.partners_measured ? `
      <div class="grid grid-cols-2 gap-3">
        <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-100"><div class="text-[11px] text-emerald-800">Median</div><div class="text-2xl font-extrabold text-emerald-900">${s.median_days} <span class="text-sm font-semibold">days</span></div></div>
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[11px] text-slate-600">Average</div><div class="text-2xl font-extrabold text-slate-900">${s.avg_days} <span class="text-sm font-semibold">days</span></div></div>
      </div>
      <p class="text-[11px] text-slate-500 mt-3">Based on ${s.partners_measured} partner${s.partners_measured === 1 ? '' : 's'} with a recorded contribution and a known first-contact date. Record contributions on partners to make this more accurate.</p>`
      : '<div class="py-6 text-center text-slate-400 text-xs">No partner has both a first-contact date and a recorded contribution yet.</div>';
  },

  renderReportTop(data) {
    const box = document.getElementById('rep-top');
    if (!box) return;
    const rows = data.top_active || [];
    box.innerHTML = rows.length ? rows.map(r => `<button type="button" onclick="App.openRecordDetail('${r.id}')" class="w-full flex items-center justify-between py-2 text-left hover:bg-slate-50 rounded px-1">
        <span class="min-w-0"><span class="block text-xs font-semibold text-slate-900 truncate">${this._escapeHtml(r.name)}</span>
          <span class="block text-[10px] text-slate-400 truncate">${this._escapeHtml(r.stage || '')} · ${this._escapeHtml(r.owner || 'To confirm')}</span></span>
        <span class="shrink-0 text-[11px] text-slate-600"><b>${r.conversations}</b> conv · <b class="text-indigo-700">${r.meetings}</b> mtg</span></button>`).join('')
      : '<div class="py-6 text-center text-slate-400 text-xs">No activity logged in this period.</div>';
  },

  _filteredReportRecords() {
    const data = this.reportData;
    if (!data) return [];
    const q = (document.getElementById('rep-rec-search')?.value || '').trim().toLowerCase();
    const status = document.getElementById('rep-rec-status')?.value || 'all';
    const sort = document.getElementById('rep-rec-sort')?.value || 'activity';
    let rows = data.records.filter(r => {
      if (status === 'period' && !(r.conversations_in_period || r.meetings_in_period)) return false;
      if (!['all', 'period'].includes(status) && r.stage_type !== status) return false;
      if (!q) return true;
      return [r.title, r.company_name, r.owner_name, r.stage_name, ...(r.contribution_types || [])].some(v => (v || '').toLowerCase().includes(q));
    });
    const by = {
      activity: (a, b) => (b.meetings_in_period * 2 + b.conversations_in_period) - (a.meetings_in_period * 2 + a.conversations_in_period) || (b.last_activity || '').localeCompare(a.last_activity || ''),
      last: (a, b) => (b.last_activity || '').localeCompare(a.last_activity || ''),
      started: (a, b) => (b.started || '').localeCompare(a.started || ''),
      name: (a, b) => (a.company_name || a.title || '').localeCompare(b.company_name || b.title || ''),
    };
    return rows.sort(by[sort] || by.activity);
  },

  renderReportRecords() {
    const tbody = document.getElementById('rep-records');
    if (!tbody || !this.reportData) return;
    const rows = this._filteredReportRecords();
    const shown = rows.slice(0, this._reportShown || 50);
    const sub = document.getElementById('rep-records-sub');
    if (sub) sub.textContent = `${rows.length} of ${this.reportData.records.length} records · "In period" = conversations and meetings in the selected period`;
    tbody.innerHTML = shown.length ? shown.map(r => `<tr class="hover:bg-slate-50 cursor-pointer" onclick="App.openRecordDetail('${r.id}')">
        <td class="py-2 px-3"><div class="font-semibold text-slate-900">${this._escapeHtml(r.company_name || r.title)}</div>
          ${r.company_name && r.title !== r.company_name ? `<div class="text-[10px] text-slate-400">${this._escapeHtml(r.title)}</div>` : ''}</td>
        <td class="py-2 px-3"><div class="flex flex-wrap gap-1">${this.getDonationBadgeHtml(r)}</div></td>
        <td class="py-2 px-3 text-slate-600 whitespace-nowrap">${this._escapeHtml(this.pipelineName(r.pipeline_id))}</td>
        <td class="py-2 px-3"><span class="inline-flex px-2 py-0.5 rounded text-[10px] font-bold whitespace-nowrap" style="background:${r.stage_color || '#94a3b8'}20;color:${r.stage_color || '#475569'}">${this._escapeHtml(r.stage_name || '')}</span></td>
        <td class="py-2 px-3 text-slate-600 whitespace-nowrap">${this._escapeHtml(r.owner_name || 'To confirm')}</td>
        <td class="py-2 px-3 text-slate-500 whitespace-nowrap">${this._fmtDate(r.started)}</td>
        <td class="py-2 px-3 text-slate-500 whitespace-nowrap">${this._fmtDate(r.last_activity)}</td>
        <td class="py-2 px-3 text-right whitespace-nowrap">${r.conversations_in_period || r.meetings_in_period ? `<b>${r.conversations_in_period}</b> conv · <b class="text-indigo-700">${r.meetings_in_period}</b> mtg` : '<span class="text-slate-300">—</span>'}</td>
      </tr>`).join('') : '<tr><td colspan="8" class="py-8 text-center text-slate-400">No records match.</td></tr>';
    const more = document.getElementById('rep-records-more');
    if (more) more.innerHTML = rows.length > shown.length
      ? `<button type="button" onclick="App._reportShown=(App._reportShown||50)+100;App.renderReportRecords()" class="text-xs font-semibold text-teal-700 hover:underline">Show more (${rows.length - shown.length} left)</button>` : '';
  },

  downloadReportCsv() {
    const rows = this._filteredReportRecords();
    const p = (this.reportData || {}).period || {};
    const head = ['Partnership', 'Organisation', 'Contribution type', 'Pipeline', 'Stage', 'Owner', 'Temperature', 'Started', 'Last activity', 'Next step due', 'Conversations in period', 'Meetings in period'];
    const cell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [head.join(',')].concat(rows.map(r => [r.title, r.company_name, (r.contribution_types || []).join('; '), this.pipelineName(r.pipeline_id), r.stage_name,
      r.owner_name, r.temperature, r.started, r.last_activity, r.next_step_due, r.conversations_in_period, r.meetings_in_period].map(cell).join(',')));
    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Sama CRM report ${p.from || ''} to ${p.to || ''}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },

  async renderReportAudit() {
    const auditTbody = document.getElementById('report-audit-log-tbody');
    const auditBadge = document.getElementById('report-audit-count-badge');
    if (!auditTbody) return;
    const audits = await API.getAudits({ limit: 50 }).catch(() => []);
    if (auditBadge) auditBadge.textContent = `${audits.length} Events`;
    auditTbody.innerHTML = audits.length ? audits.map(a => `
      <tr class="hover:bg-slate-50 transition">
        <td class="py-2.5 px-3 text-slate-500 whitespace-nowrap">${this._formatDateTimeIST(a.at)}</td>
        <td class="py-2.5 px-3 font-medium text-slate-800">${this._escapeHtml(a.user_name || 'System')}</td>
        <td class="py-2.5 px-3"><span class="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">${this._escapeHtml(a.action)}</span></td>
        <td class="py-2.5 px-3 text-slate-600 uppercase text-[10px] font-semibold">${this._escapeHtml(a.entity)}</td>
        <td class="py-2.5 px-3 text-slate-600">${this._escapeHtml(this._formatAuditDiffText(a.diff) || '—')}</td>
      </tr>`).join('')
      : `<tr><td colspan="5" class="py-8 text-center text-slate-400">No changes recorded yet.</td></tr>`;
  },

  async renderImpactSection(pipelineId) {
    const box = document.getElementById('reports-impact');
    if (!box) return;
    try {
      const imp = await API.getImpact(pipelineId && pipelineId !== 'all' ? pipelineId : '');
      const t = imp.totals || {};
      const esc = v => this._escapeHtml(v || '');
      box.innerHTML = `
        <div class="grid grid-cols-2 gap-3">
          <div class="p-3 rounded-xl bg-indigo-50 border border-indigo-100"><div class="text-[11px] text-indigo-800">Devices received</div><div class="text-2xl font-extrabold text-indigo-900">${Number(t.devices || 0).toLocaleString('en-IN')}</div></div>
          <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-100"><div class="text-[11px] text-emerald-800">Funds received</div><div class="text-2xl font-extrabold text-emerald-900">₹${Number(t.funds_inr || 0).toLocaleString('en-IN')}</div></div>
          <div class="p-3 rounded-xl bg-sky-50 border border-sky-100"><div class="text-[11px] text-sky-800">Volunteer hours</div><div class="text-2xl font-extrabold text-sky-900">${Number(t.volunteer_hours || 0).toLocaleString('en-IN')}</div></div>
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-100"><div class="text-[11px] text-amber-800">Awaiting thank-you / receipt</div><div class="text-2xl font-extrabold text-amber-900">${t.pending_acknowledgements || 0}</div></div>
        </div>
        <div>
          <div class="text-[11px] font-bold text-slate-600 mb-1">By partner</div>
          <table class="w-full"><tbody class="divide-y divide-slate-100">
            ${(imp.by_partner || []).slice(0, 10).map(p => `<tr><td class="py-1.5 font-semibold text-slate-800">${esc(p.name)}</td><td class="text-right text-slate-600">${p.count} contribution${p.count > 1 ? 's' : ''}</td><td class="text-right">${p.devices ? p.devices + ' devices' : ''}</td><td class="text-right">${p.amount ? '₹' + Number(p.amount).toLocaleString('en-IN') : ''}</td></tr>`).join('')
              || '<tr><td class="py-4 text-center text-slate-400">No contributions recorded yet.</td></tr>'}
          </tbody></table>
        </div>`;
    } catch (e) {
      box.innerHTML = `<div class="text-slate-400">${this._escapeHtml(e.message)}</div>`;
    }
  },

  // ---------------- Sheet view: workbook layouts rebuilt from live CRM data ----------------
  sheetLayout: 'consolidated',
  sheetData: null,
  sheetTab: null,

  async setSheetLayout(layout) {
    this.sheetLayout = layout;
    this.sheetTab = null;
    await this.loadSheetLayout();
  },

  async loadSheetLayout() {
    ['consolidated', 'tracker'].forEach(l => {
      const b = document.getElementById(`sheet-layout-${l}`);
      if (b) b.className = `px-3 py-1 rounded-md ${l === this.sheetLayout ? 'font-semibold bg-white shadow-xs text-teal-800' : 'font-medium text-slate-600'}`;
    });
    const box = document.getElementById('sheet-table');
    if (box) box.innerHTML = '<div class="p-8 text-xs text-slate-400">Loading…</div>';
    try {
      this.sheetData = await API.getSheetLayout(this.sheetLayout);
      const names = this.sheetData.tabs.map(t => t.name);
      if (!this.sheetTab || !names.includes(this.sheetTab)) this.sheetTab = names.find(n => n !== 'Summary') || names[0];
      this.renderSheetTab();
    } catch (e) {
      if (box) box.innerHTML = `<div class="p-8 text-xs text-rose-600">${this._escapeHtml(e.message)}</div>`;
    }
  },

  renderSheetTab() {
    if (!this.sheetData) return;
    const tabsEl = document.getElementById('sheet-tabs');
    if (tabsEl) {
      tabsEl.innerHTML = this.sheetData.tabs.map(t => `
        <button onclick="App.sheetTab='${t.name.replace(/'/g, "\\'")}'; App.renderSheetTab()" class="py-2.5 border-b-2 whitespace-nowrap ${t.name === this.sheetTab ? 'border-teal-600 text-teal-800 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800'}">
          ${this._escapeHtml(t.name)} <span class="text-[10px] text-slate-400">${t.rows.length}</span>
        </button>`).join('');
    }
    const tab = this.sheetData.tabs.find(t => t.name === this.sheetTab);
    const box = document.getElementById('sheet-table');
    if (!tab || !box) return;
    const needle = (document.getElementById('sheet-search')?.value || '').trim().toLowerCase();
    const rows = needle ? tab.rows.filter(r => tab.columns.some(c => String(r[c] ?? '').toLowerCase().includes(needle))) : tab.rows;
    const wide = new Set(['Full conversation timeline', 'Current status', 'Next step (owner: action)', 'Next step', 'What happened / agenda', 'Their contacts', 'Decision / input needed']);
    const table = (columns, list) => `
      <table class="text-[11px] border-collapse">
        <thead class="sticky top-0 z-10"><tr>${columns.map(c => `<th class="bg-teal-700 text-white font-semibold text-left px-2 py-1.5 border border-teal-800 whitespace-nowrap">${this._escapeHtml(c)}</th>`).join('')}</tr></thead>
        <tbody>${list.map(r => `
          <tr class="bg-white hover:bg-amber-50 ${r._deal_id ? 'cursor-pointer' : ''}" ${r._deal_id ? `onclick="App.openRecordDetail('${r._deal_id}')"` : ''}>
            ${columns.map(c => `<td class="align-top px-2 py-1.5 border border-slate-200 ${wide.has(c) ? 'min-w-[260px] max-w-[420px]' : 'max-w-[220px]'} text-slate-700"><div class="max-h-28 overflow-y-auto whitespace-pre-line">${this._escapeHtml(String(r[c] ?? ''))}</div></td>`).join('')}
          </tr>`).join('') || `<tr><td colspan="${columns.length}" class="p-6 text-center text-slate-400 border border-slate-200">No rows</td></tr>`}
        </tbody>
      </table>`;
    let html = table(tab.columns, rows);
    if (tab.extra) {
      html += `<div class="mt-6 mb-2 px-1 text-xs font-bold text-slate-800">${this._escapeHtml(tab.extra.title)}</div>` + table(tab.extra.columns, tab.extra.rows);
    }
    box.innerHTML = `<div class="p-4">${html}</div>`;
  },

  downloadSheet() {
    window.open(API.getSheetDownloadUrl(this.sheetLayout), '_blank');
  },

  // ---------------- Settings (admins) ----------------
  settingsTab: 'pipelines',
  settingsListKind: 'contribution_type',

  async renderSettings(tab) {
    if (tab) this.settingsTab = tab;
    const tabs = [['pipelines', 'Pipelines & stages'], ['lists', 'Dropdown lists'], ['programmes', 'Programmes'], ['team', 'Team'], ['import', 'Sheet import & defaults']];
    const tabsEl = document.getElementById('settings-tabs');
    if (tabsEl) tabsEl.innerHTML = tabs.map(([k, l]) => `<button onclick="App.renderSettings('${k}')" class="py-2.5 border-b-2 ${k === this.settingsTab ? 'border-teal-600 text-teal-800 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800'}">${l}</button>`).join('');
    const body = document.getElementById('settings-body');
    if (!body) return;
    if (this.currentUser.role !== 'Admin') {
      body.innerHTML = '<div class="text-xs text-slate-500">Only admins can change settings.</div>';
      return;
    }
    body.innerHTML = '<div class="text-xs text-slate-400">Loading…</div>';
    try {
      if (this.settingsTab === 'pipelines') body.innerHTML = this.settingsPipelinesHtml();
      if (this.settingsTab === 'lists') await this.renderSettingsLists(body);
      if (this.settingsTab === 'programmes') await this.renderSettingsProgrammes(body);
      if (this.settingsTab === 'team') body.innerHTML = this.settingsTeamHtml();
      if (this.settingsTab === 'import') await this.renderSettingsImport(body);
    } catch (e) {
      body.innerHTML = `<div class="text-xs text-rose-600">${this._escapeHtml(e.message)}</div>`;
    }
  },

  async settingsSave(promise, okMsg = 'Saved') {
    try {
      await promise;
      this.meta = null;          // re-read lists from the server
      await this.refreshData();
      this.showToast(okMsg);
      this.renderSettings();
    } catch (e) {
      this.showToast(e.message, null, true);
    }
  },

  settingsPipelinesHtml() {
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const groups = (this.meta && this.meta.master_groups) || [];
    const pool = this.allDeals || [];
    const typeLabel = { open: 'Active', won: 'Onboarded / contributing', parked: 'Not now', lost: 'Closed' };
    return `
      <div class="space-y-5 max-w-5xl">
        ${this.pipelines.map(p => {
          const stages = this.stages.filter(st => st.pipeline_id === p.id).sort((a, b) => a.stage_order - b.stage_order);
          const n = pool.filter(d => d.pipeline_id === p.id).length;
          return `
          <div class="bg-white border border-slate-200 rounded-xl p-4 text-xs">
            <div class="flex flex-wrap items-end gap-2 mb-3">
              <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Pipeline name</span>
                <input value="${esc(p.name)}" onchange="App.settingsSave(API.updatePipeline('${p.id}', {name: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5 w-64 font-semibold" /></label>
              <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">One record is a…</span>
                <input value="${esc(p.record_label || '')}" onchange="App.settingsSave(API.updatePipeline('${p.id}', {record_label: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5 w-36" /></label>
              <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Colour</span>
                <input type="color" value="${esc(p.color || '#0f766e')}" onchange="App.settingsSave(API.updatePipeline('${p.id}', {color: this.value}))" class="h-8 w-12 border border-slate-200 rounded" /></label>
              <label class="flex flex-col gap-1 flex-1 min-w-[200px]"><span class="text-[10px] font-bold text-slate-500 uppercase">Description</span>
                <input value="${esc(p.description || '')}" onchange="App.settingsSave(API.updatePipeline('${p.id}', {description: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5" /></label>
              <span class="text-slate-500 pb-2">${n} record${n === 1 ? '' : 's'}</span>
              ${n === 0 ? `<button onclick="if(confirm('Delete this pipeline and its stages?')) App.settingsSave(API.deletePipeline('${p.id}'), 'Pipeline deleted')" class="pb-2 text-rose-600 hover:underline">Delete pipeline</button>` : ''}
            </div>
            <table class="w-full">
              <thead class="text-[10px] uppercase tracking-wider text-slate-400 text-left"><tr><th class="py-1">#</th><th>Stage</th><th>Type</th><th>"All pipelines" column</th><th>Moves here automatically when</th><th class="text-right">Records</th><th></th></tr></thead>
              <tbody class="divide-y divide-slate-100">
                ${stages.map(st => {
                  const c = pool.filter(d => d.stage_id === st.id).length;
                  const g = groups.find(x => x.group === st.master_group);
                  return `<tr>
                    <td class="py-1.5 text-slate-400">${st.stage_order}</td>
                    <td class="font-semibold text-slate-800"><span class="inline-block w-2 h-2 rounded-full mr-1.5" style="background:${st.color}"></span>${esc(st.name)}</td>
                    <td>${typeLabel[st.stage_type] || st.stage_type}</td>
                    <td>${g ? esc(g.name) : '—'}</td>
                    <td>${st.milestone === 'first_contribution' ? '1st contribution' : st.milestone === 'repeat_contribution' ? '2nd+ contribution' : st.milestone === 'meeting_held' ? 'Meeting held' : '—'}</td>
                    <td class="text-right">${c}</td>
                    <td class="text-right whitespace-nowrap"><button onclick="App.openEditStageModal('${st.id}')" class="text-teal-700 hover:underline">Edit</button>
                      ${c === 0 ? `<button onclick="App.deleteStage('${st.id}')" class="ml-2 text-rose-600 hover:underline">Delete</button>` : ''}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
            <button onclick="App.openAddStageModal('${p.id}')" class="mt-2 text-teal-700 font-semibold hover:underline">+ Add stage</button>
          </div>`;
        }).join('')}
        <div class="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-4 text-xs flex flex-wrap items-end gap-2">
          <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">New pipeline</span><input id="new-pipe-name" placeholder="e.g. Volunteering programmes" class="border border-slate-200 rounded-lg px-2 py-1.5 w-64" /></label>
          <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">One record is a…</span><input id="new-pipe-label" value="Partnership" class="border border-slate-200 rounded-lg px-2 py-1.5 w-36" /></label>
          <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Start with stages from</span>
            <select id="new-pipe-copy" class="border border-slate-200 rounded-lg px-2 py-1.5"><option value="">Basic set</option>${this.pipelines.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
          <button onclick="App.settingsSave(API.createPipeline({name: document.getElementById('new-pipe-name').value, record_label: document.getElementById('new-pipe-label').value, copy_stages_from: document.getElementById('new-pipe-copy').value || null}), 'Pipeline created')" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold">Create pipeline</button>
        </div>
      </div>`;
  },

  async renderSettingsLists(body) {
    const data = await API.getLookups(true);
    this._lookupKinds = data.kinds;
    const kind = this.settingsListKind;
    const items = data.items.filter(i => i.kind === kind);
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const metaField = (i, key, type = 'text', opts = null) => {
      const val = (i.meta || {})[key];
      const handler = (expr) => `App.settingsSave(API.updateLookup('${i.id}', {meta: {${key}: ${expr}}}))`;
      if (type === 'bool') return `<input type="checkbox" ${val ? 'checked' : ''} onchange="${handler('this.checked')}" />`;
      if (opts) return `<select onchange="${handler('this.value')}" class="border border-slate-200 rounded px-1 py-1">${opts.map(([v, l]) => `<option value="${v}" ${String(val ?? '') === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
      if (type === 'list') return `<input value="${esc((val || []).join(', '))}" onchange="${handler("this.value.split(',').map(x => x.trim()).filter(Boolean)")}" class="border border-slate-200 rounded px-1.5 py-1 w-56" />`;
      if (type === 'number') return `<input type="number" value="${esc(val)}" onchange="${handler('parseInt(this.value, 10)')}" class="border border-slate-200 rounded px-1.5 py-1 w-16" />`;
      return `<input value="${esc(val)}" onchange="${handler('this.value')}" class="border border-slate-200 rounded px-1.5 py-1 ${key === 'keywords' ? 'w-72 font-mono text-[10px]' : 'w-28'}" />`;
    };
    const pipeOpts = this.pipelines.map(p => [p.id, p.name]);
    const extraCols = {
      contribution_type: [['Short label', i => metaField(i, 'short')], ['Unit', i => metaField(i, 'unit', 'text', [['', '—'], ['devices', 'devices'], ['INR', '₹ amount'], ['hours', 'hours'], ['items', 'items']])], ['Counts as funds', i => metaField(i, 'is_fund', 'bool')], ['Words that mean it in the sheet (pattern)', i => metaField(i, 'keywords')]],
      track: [['Goes to pipeline', i => metaField(i, 'pipeline_id', 'text', pipeOpts)]],
      org_category: [['Sheet "Category" values', i => metaField(i, 'sheet_values', 'list')], ['Words in brackets after a name', i => metaField(i, 'name_hints', 'list')], ['Goes to pipeline', i => metaField(i, 'pipeline_id', 'text', [['', 'Decided by track'], ...pipeOpts])]],
      priority: [['Task priority', i => metaField(i, 'task_priority', 'text', [['High', 'High'], ['Medium', 'Medium'], ['Low', 'Low']])]],
      master_group: [['Column #', i => metaField(i, 'group', 'number')]],
    }[kind] || [];
    const hasColor = ['contribution_type', 'temperature', 'priority', 'org_category', 'master_group'].includes(kind);
    body.innerHTML = `
      <div class="flex gap-5 text-xs">
        <div class="w-56 shrink-0 space-y-0.5">
          ${Object.entries(data.kinds).map(([k, l]) => `<button onclick="App.settingsListKind='${k}'; App.renderSettings('lists')" class="w-full text-left px-3 py-2 rounded-lg ${k === kind ? 'bg-teal-50 text-teal-800 font-semibold' : 'text-slate-600 hover:bg-slate-100'}">${esc(l)} <span class="text-slate-400">${data.items.filter(i => i.kind === k && i.is_active).length}</span></button>`).join('')}
        </div>
        <div class="flex-1 bg-white border border-slate-200 rounded-xl p-4 overflow-x-auto">
          <table class="w-full">
            <thead class="text-[10px] uppercase tracking-wider text-slate-400 text-left"><tr><th class="py-1">Value</th>${hasColor ? '<th>Colour</th>' : ''}<th>Order</th>${extraCols.map(c => `<th>${c[0]}</th>`).join('')}<th>Shown</th></tr></thead>
            <tbody class="divide-y divide-slate-100">
              ${items.map(i => `<tr class="${i.is_active ? '' : 'opacity-50'}">
                <td class="py-1.5"><input value="${esc(i.value)}" onchange="App.settingsSave(API.updateLookup('${i.id}', {value: this.value}), 'Renamed everywhere')" class="border border-slate-200 rounded px-1.5 py-1 w-56 font-semibold" /></td>
                ${hasColor ? `<td><input type="color" value="${esc(i.color || '#64748b')}" onchange="App.settingsSave(API.updateLookup('${i.id}', {color: this.value}))" class="h-7 w-10 border border-slate-200 rounded" /></td>` : ''}
                <td><input type="number" value="${i.sort_order || 0}" onchange="App.settingsSave(API.updateLookup('${i.id}', {sort_order: parseInt(this.value, 10)}))" class="border border-slate-200 rounded px-1 py-1 w-14" /></td>
                ${extraCols.map(c => `<td>${c[1](i)}</td>`).join('')}
                <td><input type="checkbox" ${i.is_active ? 'checked' : ''} onchange="App.settingsSave(API.updateLookup('${i.id}', {is_active: this.checked}))" /></td>
              </tr>`).join('')}
            </tbody>
          </table>
          <div class="mt-3 flex items-center gap-2">
            <input id="new-lookup-value" placeholder="Add a value…" class="border border-slate-200 rounded-lg px-2 py-1.5 w-64" />
            <button onclick="App.settingsSave(API.createLookup({kind: '${kind}', value: document.getElementById('new-lookup-value').value}), 'Added')" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold">Add</button>
            <span class="text-[11px] text-slate-400">Renaming a value updates every record that uses it. Unticking "Shown" hides it from dropdowns but keeps history.</span>
          </div>
        </div>
      </div>`;
  },

  async renderSettingsProgrammes(body) {
    const progs = await API.getProducts();
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    body.innerHTML = `
      <div class="max-w-4xl bg-white border border-slate-200 rounded-xl p-4 text-xs">
        <table class="w-full">
          <thead class="text-[10px] uppercase tracking-wider text-slate-400 text-left"><tr><th class="py-1">Programme</th><th>Description</th><th>Other words for it (comma separated)</th><th class="text-right">Records</th><th>Shown</th></tr></thead>
          <tbody class="divide-y divide-slate-100">
            ${progs.map(p => `<tr class="${p.is_active ? '' : 'opacity-50'}">
              <td class="py-1.5"><input value="${esc(p.name)}" onchange="App.settingsSave(API.updateProgramme('${p.id}', {name: this.value}), 'Renamed everywhere')" class="border border-slate-200 rounded px-1.5 py-1 w-44 font-semibold" /></td>
              <td><input value="${esc(p.description)}" onchange="App.settingsSave(API.updateProgramme('${p.id}', {description: this.value}))" class="border border-slate-200 rounded px-1.5 py-1 w-64" /></td>
              <td><input value="${esc(p.keywords)}" onchange="App.settingsSave(API.updateProgramme('${p.id}', {keywords: this.value}))" class="border border-slate-200 rounded px-1.5 py-1 w-56" /></td>
              <td class="text-right">${p.partnerships || 0}</td>
              <td><input type="checkbox" ${p.is_active ? 'checked' : ''} onchange="App.settingsSave(API.updateProgramme('${p.id}', {is_active: this.checked}))" /></td>
            </tr>`).join('')}
          </tbody>
        </table>
        <div class="mt-3 flex gap-2">
          <input id="new-prog-name" placeholder="Programme name" class="border border-slate-200 rounded-lg px-2 py-1.5 w-56" />
          <input id="new-prog-desc" placeholder="Short description" class="border border-slate-200 rounded-lg px-2 py-1.5 w-72" />
          <button onclick="App.settingsSave(API.createProduct({name: document.getElementById('new-prog-name').value, description: document.getElementById('new-prog-desc').value}), 'Programme added')" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold">Add</button>
        </div>
      </div>`;
  },

  settingsTeamHtml() {
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const pool = this.allDeals || [];
    return `
      <div class="max-w-5xl bg-white border border-slate-200 rounded-xl p-4 text-xs">
        <table class="w-full">
          <thead class="text-[10px] uppercase tracking-wider text-slate-400 text-left"><tr><th class="py-1">Name</th><th>Email</th><th>Role</th><th>Names used in sheets (comma separated)</th><th class="text-right">Records</th><th>Access</th></tr></thead>
          <tbody class="divide-y divide-slate-100">
            ${this.users.map(u => {
              const active = !(u.is_active === false || u.is_active === 0);
              return `<tr class="${active ? '' : 'opacity-50'}">
                <td class="py-1.5"><input value="${esc(u.name)}" onchange="App.settingsSave(API.updateUser('${u.id}', {name: this.value}))" class="border border-slate-200 rounded px-1.5 py-1 w-40 font-semibold" /></td>
                <td class="text-slate-500">${esc(u.email)}</td>
                <td><select onchange="App.settingsSave(API.updateUser('${u.id}', {role: this.value}))" class="border border-slate-200 rounded px-1 py-1">${['Admin', 'Member'].map(r => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td>
                <td><input value="${esc(u.aliases)}" placeholder="e.g. Aritro" onchange="App.settingsSave(API.updateUser('${u.id}', {aliases: this.value}))" class="border border-slate-200 rounded px-1.5 py-1 w-52" /></td>
                <td class="text-right">${pool.filter(d => d.owner_id === u.id).length}</td>
                <td><label class="inline-flex items-center gap-1"><input type="checkbox" ${active ? 'checked' : ''} onchange="App.settingsSave(API.updateUser('${u.id}', {is_active: this.checked}))" /> ${active ? 'Active' : 'Off'}</label></td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
        <div class="mt-3 flex gap-2 items-center">
          <input id="new-user-name" placeholder="Name" class="border border-slate-200 rounded-lg px-2 py-1.5 w-40" />
          <input id="new-user-email" placeholder="Work email" class="border border-slate-200 rounded-lg px-2 py-1.5 w-56" />
          <select id="new-user-role" class="border border-slate-200 rounded-lg px-2 py-1.5"><option>Member</option><option>Admin</option></select>
          <button onclick="App.settingsSave(API.createUser({name: document.getElementById('new-user-name').value, email: document.getElementById('new-user-email').value, role: document.getElementById('new-user-role').value}), 'Team member added')" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold">Add member</button>
          <span class="text-[11px] text-slate-400">They sign in with Google. Members see only their own records.</span>
        </div>
      </div>`;
  },

  async renderSettingsImport(body) {
    const st = await API.getAppSettings();
    const esc = v => this._escapeHtml(v == null ? '' : String(v));
    const rules = st.import_rules || {};
    body.innerHTML = `
      <div class="max-w-4xl space-y-4 text-xs">
        <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div class="font-bold text-slate-800">Defaults</div>
          <div class="flex flex-wrap gap-4">
            <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Default pipeline</span>
              <select onchange="App.settingsSave(API.updateAppSettings({default_pipeline_id: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5">${this.pipelines.map(p => `<option value="${p.id}" ${p.id === st.default_pipeline_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
            <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Next step due after (days)</span>
              <input type="number" value="${esc(st.follow_up_days)}" onchange="App.settingsSave(API.updateAppSettings({follow_up_days: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5 w-24" /></label>
            <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">"Gone quiet" after (days)</span>
              <input type="number" value="${esc(st.quiet_after_days)}" onchange="App.settingsSave(API.updateAppSettings({quiet_after_days: this.value}))" class="border border-slate-200 rounded-lg px-2 py-1.5 w-24" /></label>
          </div>
        </div>
        <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div class="flex items-center justify-between"><div class="font-bold text-slate-800">Outreach sheet</div>
            <div class="flex gap-2"><button onclick="App.runCoverageCheck()" class="px-3 py-1.5 border border-slate-300 rounded-lg font-semibold text-slate-700 hover:bg-slate-50">Run data check</button>
            <button onclick="App.openSheetImportModal()" class="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold">Import now…</button></div></div>
          <div id="coverage-result"></div>
          <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Google Sheet id (only used for "Import from Google Sheet")</span>
            <input value="${esc(st.outreach_sheet_id)}" onchange="App.settingsSave(API.updateAppSettings({outreach_sheet_id: this.value.trim()}))" class="border border-slate-200 rounded-lg px-2 py-1.5 font-mono" /></label>
          <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">Tab ids (tab name → gid, as JSON)</span>
            <textarea rows="4" onchange="try { App.settingsSave(API.updateAppSettings({sheet_tab_gids: JSON.parse(this.value)})) } catch (e) { App.showToast('Not valid JSON', null, true) }" class="border border-slate-200 rounded-lg px-2 py-1.5 font-mono text-[11px]">${esc(JSON.stringify(st.sheet_tab_gids || {}, null, 2))}</textarea></label>
          <details class="pt-1"><summary class="cursor-pointer font-semibold text-slate-600">How the import reads the sheet (advanced)</summary>
            <div class="mt-2 grid grid-cols-1 gap-2">
              ${[['proposal_pattern', 'Words meaning a proposal was shared'], ['held_pattern', 'Words meaning a meeting was held'], ['closed_pattern', 'Words meaning it is closed'], ['handover_pattern', 'Pattern for a device handover count']].map(([k, l]) => `
                <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">${l}</span>
                  <input value="${esc(rules[k])}" onchange="App.settingsSave(API.updateAppSettings({import_rules: Object.assign({}, App._importRules, {${k}: this.value})}))" class="border border-slate-200 rounded-lg px-2 py-1.5 font-mono text-[11px]" /></label>`).join('')}
              ${[['existing_partner_values', 'Sheet stage values meaning an existing partner'], ['declined_values', 'Sheet stage values meaning declined'], ['parked_values', 'Sheet stage values meaning not now']].map(([k, l]) => `
                <label class="flex flex-col gap-1"><span class="text-[10px] font-bold text-slate-500 uppercase">${l} (comma separated)</span>
                  <input value="${esc((rules[k] || []).join(', '))}" onchange="App.settingsSave(API.updateAppSettings({import_rules: Object.assign({}, App._importRules, {${k}: this.value.split(',').map(x => x.trim()).filter(Boolean)})}))" class="border border-slate-200 rounded-lg px-2 py-1.5" /></label>`).join('')}
            </div>
          </details>
        </div>
      </div>`;
    this._importRules = rules;
  },

  async runCoverageCheck() {
    const box = document.getElementById('coverage-result');
    if (!box) return;
    box.innerHTML = '<div class="text-[11px] text-slate-400">Checking every imported cell…</div>';
    try {
      const r = await API.getImportCoverage();
      const pct = r.cells_checked ? (100 * r.cells_stored / r.cells_checked).toFixed(1) : '0';
      const bad = r.fields.filter(f => f.missing);
      box.innerHTML = `
        <div class="p-3 rounded-lg border ${bad.length ? 'border-amber-200 bg-amber-50' : 'border-emerald-200 bg-emerald-50'} text-[11px]">
          <div class="font-bold text-slate-800">${r.cells_stored.toLocaleString('en-IN')} of ${r.cells_checked.toLocaleString('en-IN')} sheet cells are stored in CRM fields (${pct}%)</div>
          <div class="text-slate-600 mt-0.5">${this._escapeHtml(r.note)}</div>
          ${bad.length ? `<table class="mt-2 w-full"><tbody>${bad.map(f => `<tr class="align-top"><td class="py-1 pr-3 font-semibold whitespace-nowrap">${this._escapeHtml(f.field)}</td><td class="py-1 pr-3">${f.missing} of ${f.cells}</td>
            <td class="py-1">${f.examples.map(e => `<button onclick="App.openRecordDetail('${e.deal_id}')" class="mr-2 text-teal-700 hover:underline">${this._escapeHtml(e.company)}: ${this._escapeHtml(e.value)}</button>`).join('')}</td></tr>`).join('')}</tbody></table>` : ''}
        </div>`;
    } catch (e) {
      box.innerHTML = `<div class="text-[11px] text-rose-600">${this._escapeHtml(e.message)}</div>`;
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
  // Opened from a partnership (deal id) or a contact (contact id). The log is saved against that record.
  openOutreachModal(contactOrDealId) {
    const deal = (this.allDeals || []).find(d => d.id === contactOrDealId) || (this.deals || []).find(d => d.id === contactOrDealId);
    const contact = deal ? null : (this.contacts || []).find(c => c.id === contactOrDealId);
    this.outreachTarget = { deal_id: deal ? deal.id : null, contact_id: deal ? (deal.contact_id || null) : (contact ? contact.id : null) };
    const name = deal ? (this.getCompany(deal.company_id).name || deal.title)
      : contact ? `${this.formatContactName(contact)}${contact.company_id ? ' · ' + (this.getCompany(contact.company_id).name || '') : ''}` : '';
    const t = document.getElementById('outreach-target');
    if (t) t.textContent = name ? `For: ${name}` : 'Not linked to a record';
    const today = new Date();
    document.getElementById('outreach-date').value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    document.getElementById('outreach-note').value = '';
    document.getElementById('outreach-sama-side').value = this.currentUser ? this.currentUser.name : '';
    const primary = deal && deal.contact_id ? this.getContact(deal.contact_id) : contact;
    document.getElementById('outreach-their-side').value = primary && primary.first_name && primary.first_name !== 'Lead' ? this.formatContactName(primary) : '';
    document.getElementById('outreach-direction').value = 'Sent';
    document.getElementById('outreach-autocadence').checked = true;
    this.setOutreachChannel(this.outreachSelectedChannel || 'Email');
    document.getElementById('modal-outreach').classList.remove('hidden');
  },
  closeOutreachModal() {
    document.getElementById('modal-outreach').classList.add('hidden');
  },
  setOutreachChannel(ch) {
    this.outreachSelectedChannel = ch;
    document.querySelectorAll('.channel-btn').forEach(btn => {
      btn.className = btn.dataset.ch === ch
        ? 'channel-btn py-2 rounded-lg border font-semibold text-center bg-teal-600 text-white'
        : 'channel-btn py-2 rounded-lg border font-semibold text-center hover:bg-slate-50';
    });
    const isMeeting = ch === 'Meeting';
    document.getElementById('outreach-meeting-fields')?.classList.toggle('hidden', !isMeeting);
    document.getElementById('outreach-meeting-fields')?.classList.toggle('grid', isMeeting);
    document.getElementById('outreach-direction-wrap')?.classList.toggle('hidden', isMeeting);
    this.syncOutreachOutcome(true);
  },

  // Status choices follow the channel; a meeting dated in the future is "Planned", otherwise "Held"
  syncOutreachOutcome(resetOptions = false) {
    const sel = document.getElementById('outreach-outcome');
    if (!sel) return;
    const isMeeting = this.outreachSelectedChannel === 'Meeting';
    const opts = isMeeting ? ['Held', 'Planned', 'Cancelled', 'Deadline'] : ['Replied', 'Interested', 'Meeting booked', 'No response'];
    if (resetOptions || ![...sel.options].some(o => o.value === sel.value) || sel.dataset.kind !== (isMeeting ? 'm' : 'o')) {
      sel.innerHTML = opts.map(o => `<option>${o}</option>`).join('');
      sel.dataset.kind = isMeeting ? 'm' : 'o';
    }
    const dateVal = document.getElementById('outreach-date')?.value || '';
    const todayIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    if (isMeeting && (sel.value === 'Held' || sel.value === 'Planned')) sel.value = dateVal > todayIso ? 'Planned' : 'Held';
    const lbl = document.getElementById('outreach-autocadence-label');
    if (lbl) lbl.textContent = isMeeting && dateVal > todayIso ? 'Create a follow-up task for the day after the meeting' : 'Create a follow-up task in 3 days';
  },
  async saveOutreach() {
    const channel = this.outreachSelectedChannel || 'Email';
    const outcome = document.getElementById('outreach-outcome').value;
    const note = (document.getElementById('outreach-note').value || '').trim() || `${channel} (${outcome})`;
    const target = this.outreachTarget || {};
    const btn = document.getElementById('outreach-save-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await API.logTouchpoint({
        channel,
        direction: channel === 'Meeting' ? 'Sent' : document.getElementById('outreach-direction').value,
        outcome,
        note,
        deal_id: target.deal_id || null,
        contact_id: target.contact_id || null,
        occurred_at: document.getElementById('outreach-date').value || null,
        sama_side: channel === 'Meeting' ? document.getElementById('outreach-sama-side').value : null,
        their_side: channel === 'Meeting' ? document.getElementById('outreach-their-side').value : null,
        auto_followup: document.getElementById('outreach-autocadence').checked
      });
      this.closeOutreachModal();
      await this.refreshData();
      if (target.deal_id && this.activeRecordId === target.deal_id) this.openRecordDetail(target.deal_id);
      this.showToast(`${channel} logged${channel === 'Meeting' ? ` (${outcome})` : ''}.`
        + (res && res.stage_moved ? ` Stage moved to "${res.stage_moved.to}".` : ''));
    } catch (e) {
      this.showToast(e.message || 'Could not save', null, true);
    } finally {
      if (btn) btn.disabled = false;
    }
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
    const inAWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    document.getElementById('add-deal-closing').value = inAWeek;
    const meta = this.meta || this.defaultMeta();
    this.addDealTypes = [];
    this.renderAddDealTypeChips();
    const tempSel = document.getElementById('add-deal-temperature');
    if (tempSel) tempSel.innerHTML = '<option value="">—</option>' + (meta.temperatures || []).map(t => `<option>${t}</option>`).join('');
    const progSel = document.getElementById('add-deal-program-area');
    if (progSel) progSel.innerHTML = '<option value="">—</option>' + (meta.programmes || []).map(p => `<option>${this._escapeHtml(p)}</option>`).join('');
    const prSel = document.getElementById('add-deal-priority');
    if (prSel) prSel.innerHTML = '<option value="">Not set</option>' + (meta.priorities || []).map(p => `<option>${p}</option>`).join('');
    const nsEl = document.getElementById('add-deal-next-step');
    if (nsEl) nsEl.value = '';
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
    if (!currentPipe || currentPipe === 'master') currentPipe = (this.pipelines[0] || {}).id;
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
    // New records start in an active stage; contribution stages are reached by recording a contribution
    const stages = this.stages.filter(s => s.pipeline_id === pipelineId && (s.stage_type === 'open' || (s.stage_type === 'won' && !s.milestone)))
      .sort((a, b) => a.stage_order - b.stage_order);
    const fallback = stages.find(s => s.master_group === 3) || stages[0];
    const chosen = stages.some(s => s.id === preselectedStageId) ? preselectedStageId : (fallback ? fallback.id : '');
    stageSelect.innerHTML = stages.map(s => `<option value="${s.id}" ${s.id === chosen ? 'selected' : ''}>${this._escapeHtml(s.name)}</option>`).join('');
  },

  renderAddDealTypeChips() {
    const box = document.getElementById('add-deal-contribution-types');
    if (!box) return;
    const meta = this.meta || this.defaultMeta();
    const sel = this.addDealTypes || [];
    box.innerHTML = meta.contribution_types.map(t => `
      <button type="button" onclick="App.toggleAddDealType('${t.replace(/'/g, "\\'")}')" class="px-2 py-1 rounded-lg border text-[11px] font-semibold transition ${sel.includes(t) ? 'bg-teal-700 text-white border-teal-700' : 'bg-white text-slate-600 border-slate-200 hover:border-teal-400'}">${this._escapeHtml(t)}</button>`).join('');
  },

  toggleAddDealType(t) {
    this.addDealTypes = this.addDealTypes || [];
    const i = this.addDealTypes.indexOf(t);
    if (i >= 0) this.addDealTypes.splice(i, 1); else this.addDealTypes.push(t);
    this.renderAddDealTypeChips();
  },

  async submitAddDeal() {
    const title = document.getElementById('add-deal-title').value.trim();
    if (!title) return this.showToast('Please enter a name', null, true);

    let companyId = null;
    if (this.isNewOrgMode) {
      const customName = document.getElementById('add-deal-company-custom')?.value.trim();
      if (!customName) return this.showToast('Please enter the organisation name', null, true);
      companyId = customName;
    } else {
      companyId = document.getElementById('add-deal-company')?.value || null;
    }
    if (!companyId) return this.showToast('Please pick or add the organisation', null, true);

    let contactId = null;
    if (this.isNewContactMode) {
      contactId = document.getElementById('add-deal-contact-custom')?.value.trim() || null;
    } else {
      contactId = document.getElementById('add-deal-contact')?.value || null;
    }

    const programme = document.getElementById('add-deal-program-area')?.value || '';
    const payload = {
      title,
      company_id: companyId,
      contact_id: contactId,
      pipeline_id: document.getElementById('add-deal-pipeline')?.value || (this.pipelines[0] || {}).id,
      stage_id: document.getElementById('add-deal-stage')?.value,
      amount: parseFloat(document.getElementById('add-deal-amount')?.value) || 0,
      currency: '₹',
      contribution_types: this.addDealTypes || [],
      programmes: programme ? [programme] : [],
      priority: document.getElementById('add-deal-priority')?.value || null,
      temperature: document.getElementById('add-deal-temperature')?.value || null,
      next_step: document.getElementById('add-deal-next-step')?.value.trim() || null,
      next_step_due: document.getElementById('add-deal-closing')?.value || null,
      conversation_notes: document.getElementById('add-deal-conversation-notes')?.value?.trim() || null,
      owner_id: (this.currentUser && this.currentUser.role === 'Member') ? this.currentUser.id : (document.getElementById('add-deal-owner')?.value || this.currentUser?.id),
      source: document.getElementById('add-deal-source')?.value || 'Outreach',
      tags: []
    };
    try {
      const res = await API.createDeal(payload);
      this.closeAddDealModal();
      await this.refreshData();
      this.showToast(`Created "${title}"`);
      if (res && res.id) this.openRecordDetail(res.id);
    } catch (e) {
      this.showToast(`Could not create: ${e.message}`, null, true);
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
    document.getElementById('stage-modal-pipeline').value = preselectedPipelineId || (this.activePipelineId === 'master' ? (this.pipelines[0] || {}).id : this.activePipelineId);
    document.getElementById('stage-modal-group').value = '3';
    document.getElementById('stage-modal-milestone').value = '';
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
    document.getElementById('stage-modal-group').value = String(stage.master_group || 3);
    document.getElementById('stage-modal-milestone').value = stage.milestone || '';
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
          stage_type: stageType,
          master_group: parseInt(document.getElementById('stage-modal-group').value, 10) || null,
          milestone: document.getElementById('stage-modal-milestone').value || null
        });
        this.showToast(`Updated stage "${name}"`);
      } else {
        await API.createStage({
          pipeline_id: pipelineId,
          name,
          color,
          probability,
          stage_type: stageType,
          master_group: parseInt(document.getElementById('stage-modal-group').value, 10) || null,
          milestone: document.getElementById('stage-modal-milestone').value || null
        });
        this.showToast(`Added stage "${name}"!`);
      }

      this.closeStageModal();
      await this.refreshData();
      if (this.currentModule === 'settings') this.renderSettings();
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
      dealSelect.innerHTML = `<option value="">+ Auto-Create New Partnership</option>` +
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
      const data = await API.req('/integrations/ai-conversation-ingest', {
        method: 'POST',
        body: JSON.stringify({
          raw_text: text,
          source: sourceEl ? sourceEl.value : 'Tracker Slot',
          deal_id: dealEl ? dealEl.value || null : null,
          owner_email: this.currentUser ? this.currentUser.email : null
        })
      });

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

  // ---------------- Outreach sheet import (admins) ----------------
  async openSheetImportModal() {
    this.toggleUserMenu(false);
    document.getElementById('sheet-import-result')?.classList.add('hidden');
    const f = document.getElementById('sheet-import-files');
    if (f) f.value = '';
    document.getElementById('modal-sheet-import')?.classList.remove('hidden');
    this.loadImportHistory();
  },

  closeSheetImportModal() {
    document.getElementById('modal-sheet-import')?.classList.add('hidden');
  },

  async loadImportHistory() {
    const box = document.getElementById('sheet-import-history');
    if (!box) return;
    try {
      const runs = await API.getImportHistory();
      box.innerHTML = runs.slice(0, 6).map(r => {
        const sm = r.summary || {};
        return `<div class="flex justify-between gap-2"><span>${this._formatDateTimeIST(r.started_at)} · ${this._escapeHtml(this.getUser(r.run_by).name)}</span><span class="text-slate-500">${sm.records_created || 0} new · ${sm.records_updated || 0} updated · ${sm.records_kept_crm_edits || 0} kept</span></div>`;
      }).join('') || '<div class="text-slate-400">No imports yet.</div>';
    } catch (e) {
      box.innerHTML = `<div class="text-slate-400">${this._escapeHtml(e.message)}</div>`;
    }
  },

  async runSheetImport(mode) {
    const out = document.getElementById('sheet-import-result');
    const show = (html, ok) => {
      if (!out) return;
      out.className = `p-3 rounded-xl border text-[11px] ${ok ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-800'}`;
      out.innerHTML = html;
    };
    show('Importing… this can take up to a minute.', true);
    try {
      let res;
      if (mode === 'upload') {
        const input = document.getElementById('sheet-import-files');
        const files = Array.from(input?.files || []);
        if (!files.length) return show('Choose the .xlsx file(s) first.', false);
        const payload = await Promise.all(files.map(f => new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve({ name: f.name, content_b64: String(reader.result).split(',')[1] || '' });
          reader.onerror = () => reject(new Error(`Could not read ${f.name}`));
          reader.readAsDataURL(f);
        })));
        res = await API.importSheetFiles(payload);
      } else {
        res = await API.importSheetFromGoogle();
      }
      const w = (res.warnings || []);
      show(`<div class="font-bold mb-1">Import finished (sheet dated ${this._escapeHtml(res.sheet_date)})</div>
        <div>${res.records_created} new and ${res.records_updated} updated records · ${res.records_kept_crm_edits} kept as edited in the CRM</div>
        <div>${res.organisations} organisations · ${res.contacts} contacts · ${res.activities} timeline entries · ${res.meetings} meetings · ${res.tasks} next-step tasks · ${res.contributions} contributions · ${res.leadership_asks} leadership asks</div>
        ${w.length ? `<div class="mt-2 text-amber-800"><b>Check:</b><ul class="list-disc ml-4">${w.map(x => `<li>${this._escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}`, true);
      await this.refreshData();
      this.loadImportHistory();
    } catch (e) {
      show(this._escapeHtml(e.message), false);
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
                ${head.deal_id ? `<button onclick="App.openRecordDetail('${head.deal_id}')" class="px-2.5 py-0.5 bg-teal-50 text-teal-800 rounded-md text-[11px] font-semibold hover:underline">Partnership: ${this._escapeHtml(head.deal_title || 'Open')}</button>` : ''}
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
            <span class="text-[11px] font-semibold text-slate-500">Associate Thread with CRM Partnership:</span>
            <select onchange="App.quickLinkEmailDeal('${head.id}', this.value)" class="crm-select max-w-xs flex-1">
              <option value="">Select Partnership to Link...</option>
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
      this.showToast('Conversation linked to Partnership');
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
      resultsEl.innerHTML = `<div class="py-6 text-center text-slate-400">Search across partnerships, contacts, partner organizations...</div>`;
      return;
    }
    const matches = [];
    this.deals.forEach(d => {
      if (d.title.toLowerCase().includes(q)) {
        matches.push({ type: 'Partnership', title: d.title, sub: (d.tags && d.tags[0]) || 'Outreach', action: () => { App.closeCmdK(); App.openRecordDetail(d.id); } });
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
