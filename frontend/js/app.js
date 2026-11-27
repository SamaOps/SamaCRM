// Main Application Logic for Sama CRM
const App = {
  users: [],
  currentUser: null,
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
  filterOverdue: false,
  activeRecordId: null,
  activeRecordTab: 'timeline',
  draggedDealId: null,
  pendingWonDealId: null,
  pendingLostDealId: null,

  async init() {
    await this.refreshData();
    this.setupKeyboard();
  },

  async refreshData() {
    try {
      const [users, pipelinesData, deals, contacts, companies, tasks, products] = await Promise.all([
        API.getUsers(),
        API.getPipelines(),
        API.getDeals(this.activePipelineId, this.filterOwner),
        API.getContacts(),
        API.getCompanies(),
        API.getTasks(),
        API.getProducts().catch(() => [])
      ]);

      this.users = users;
      this.currentUser = this.currentUser || users[0];
      this.pipelines = pipelinesData.pipelines;
      this.stages = pipelinesData.all_stages;
      this.deals = deals;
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
    } catch (e) {
      console.error('Failed to load CRM data from backend:', e);
      this.showToast('⚠️ Could not connect to backend server. Make sure run.py is active.', null, true);
    }
  },

  navigate(module) {
    this.currentModule = module;
    const breadcrumb = document.getElementById('module-breadcrumb');
    if (breadcrumb) breadcrumb.textContent = module === 'home' ? 'Home Dashboard' : module;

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
    return this.users.find(u => u.id === id) || { name: 'Sama Rep', avatar: '' };
  },
  getCompany(id) {
    return this.companies.find(c => c.id === id) || { name: 'Direct Lead', website: '' };
  },
  getContact(id) {
    return this.contacts.find(c => c.id === id) || { first_name: 'Lead', last_name: '', email: '', phone: '' };
  },
  getStage(id) {
    return this.stages.find(s => s.id === id) || { name: 'Stage', color: '#94a3b8', probability: 0, type: 'open' };
  },

  renderUser() {
    if (!this.currentUser) return;
    document.getElementById('current-user-avatar').src = this.currentUser.avatar;
    document.getElementById('current-user-name').textContent = this.currentUser.name;
    document.getElementById('current-user-fullname').textContent = this.currentUser.name;
    document.getElementById('current-user-role').textContent = `${this.currentUser.role} • ${this.currentUser.email}`;

    const list = document.getElementById('user-switch-list');
    if (list) {
      list.innerHTML = this.users.map(u => `
        <button onclick="App.switchUser('${u.id}')" class="w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-teal-50 ${u.id === this.currentUser.id ? 'font-bold text-teal-700' : 'text-slate-600'}">
          <div class="flex items-center space-x-2">
            <img src="${u.avatar}" class="w-5 h-5 rounded-full object-cover" />
            <span>${u.name}</span>
          </div>
          <span class="text-[10px] text-slate-400">${u.role}</span>
        </button>
      `).join('');
    }

    const ownerSelect = document.getElementById('filter-owner');
    if (ownerSelect) {
      ownerSelect.innerHTML = `<option value="all">All Owners</option>` + this.users.map(u => `<option value="${u.id}">${u.name}</option>`).join('');
    }
  },

  switchUser(userId) {
    const u = this.users.find(x => x.id === userId);
    if (u) {
      this.currentUser = u;
      this.renderUser();
      this.toggleUserMenu(false);
      this.refreshData();
      this.showToast(`Switched active user to ${u.name}`);
    }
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
    const today = '2026-11-27';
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
      if (!el) return;
      if (p === pipelineId) {
        let colorClass = 'text-blue-700 font-bold';
        if (p === 'ngo') colorClass = 'text-emerald-700 font-bold';
        if (p === 'grants') colorClass = 'text-purple-700 font-bold';
        if (p === 'master') colorClass = 'text-teal-800 font-bold';
        el.className = `pipe-pill px-3 py-1.5 rounded-lg text-xs bg-white shadow-xs ${colorClass} transition flex items-center space-x-1.5`;
      } else {
        el.className = 'pipe-pill px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 transition flex items-center space-x-1.5';
      }
    });

    this.deals = await API.getDeals(pipelineId, this.filterOwner);
    this.renderBoard();
  },

  setViewMode(mode) {
    this.viewMode = mode;
    document.getElementById('board-container')?.classList.toggle('hidden', mode !== 'board');
    document.getElementById('list-container')?.classList.toggle('hidden', mode !== 'list');
    const bBtn = document.getElementById('view-mode-board');
    const lBtn = document.getElementById('view-mode-list');
    if (bBtn) {
      bBtn.className = mode === 'board' 
        ? 'px-2.5 py-1 rounded bg-white shadow-xs text-teal-700 font-bold transition' 
        : 'px-2.5 py-1 rounded text-slate-500 hover:text-slate-700 font-medium transition';
    }
    if (lBtn) {
      lBtn.className = mode === 'list' 
        ? 'px-2.5 py-1 rounded bg-white shadow-xs text-teal-700 font-bold transition' 
        : 'px-2.5 py-1 rounded text-slate-500 hover:text-slate-700 font-medium transition';
    }
    this.renderBoard();
  },

  async filterDeals() {
    this.filterOwner = document.getElementById('filter-owner').value;
    this.deals = await API.getDeals(this.activePipelineId, this.filterOwner);
    this.renderBoard();
  },

  toggleOverdueFilter() {
    this.filterOverdue = !this.filterOverdue;
    const btn = document.getElementById('filter-overdue-btn');
    const dot = document.getElementById('overdue-dot');
    if (this.filterOverdue) {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold border border-red-300 bg-red-50 text-red-700 flex items-center space-x-1.5 transition';
      dot.className = 'w-2 h-2 rounded-full bg-red-500';
    } else {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center space-x-1.5 transition';
      dot.className = 'w-2 h-2 rounded-full bg-slate-300';
    }
    this.renderBoard();
  },

  getFilteredDeals() {
    const today = '2026-11-27';
    return this.deals.filter(d => {
      if (this.filterOverdue && d.closing_date >= today) return false;
      return true;
    });
  },

  renderBoard() {
    const filtered = this.getFilteredDeals();
    document.getElementById('pipeline-deals-count').textContent = `${filtered.length} Initiatives`;
    
    let pipelineName = 'Corporate Outreach';
    if (this.activePipelineId === 'ngo') pipelineName = 'NGO Implementation Partners';
    else if (this.activePipelineId === 'grants') pipelineName = 'Grants / Fellowship Tracker';
    else if (this.activePipelineId === 'master') pipelineName = 'Master View (All Pipelines)';

    document.getElementById('pipeline-deals-sum').textContent = pipelineName;
    document.getElementById('badge-deals').textContent = this.deals.length;

    let stages = [];
    const isMaster = this.activePipelineId === 'master';

    if (isMaster) {
      stages = [
        { id: 'master_1', name: '1. Identified / Prospect', color: '#64748b', stage_type: 'open', match_orders: [1] },
        { id: 'master_2', name: '2. Pitch / Initial Outreach', color: '#0ea5e9', stage_type: 'open', match_orders: [2] },
        { id: 'master_3', name: '3. Alignment & Synergy Calls', color: '#8b5cf6', stage_type: 'open', match_orders: [3, 4] },
        { id: 'master_4', name: '4. Due Diligence / MoU / RFP', color: '#ec4899', stage_type: 'open', match_orders: [5] },
        { id: 'master_5', name: '5. Partner Secured / Awarded', color: '#10b981', stage_type: 'won', match_orders: [6] },
        { id: 'master_6', name: '6. Dropped / Inactive', color: '#ef4444', stage_type: 'lost', match_orders: [7] },
      ];
    } else {
      stages = this.stages.filter(s => s.pipeline_id === this.activePipelineId).sort((a,b) => a.stage_order - b.stage_order);
    }

    const container = document.getElementById('board-container');
    if (!container) return;

    container.innerHTML = stages.map(stage => {
      const colDeals = isMaster
        ? filtered.filter(d => {
            const st = this.getStage(d.stage_id);
            return stage.match_orders.includes(st.stage_order);
          })
        : filtered.filter(d => d.stage_id === stage.id);

      return `
        <div class="kanban-col flex flex-col rounded-xl bg-slate-200/60 border border-slate-200 min-w-[260px] max-w-[280px]" ondragover="App.onDragOver(event, '${stage.id}')" ondrop="App.onDrop(event, '${stage.id}')">
          <div class="p-3 bg-white rounded-t-xl border-b border-slate-200 flex items-center justify-between sticky top-0 z-10 shadow-xs">
            <div class="flex items-center space-x-2">
              <span class="w-2.5 h-2.5 rounded-full" style="background-color: ${stage.color}"></span>
              <span class="font-semibold text-xs text-slate-800 truncate max-w-[150px]">${stage.name}</span>
              <span class="text-[10px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.2 rounded-full">${colDeals.length}</span>
            </div>
            <div class="flex items-center space-x-1">
              <button onclick="App.openAddDealModal('${stage.id}')" title="Add lead to ${stage.name}" class="p-1 hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded transition font-bold text-sm">+</button>
            </div>
          </div>

          <div class="p-2 flex-1 overflow-y-auto space-y-2.5 min-h-[140px]">
            ${colDeals.map(d => {
              const company = this.getCompany(d.company_id);
              const contact = this.getContact(d.contact_id);
              const owner = this.getUser(d.owner_id);
              const isOverdue = d.closing_date < '2026-11-27' && stage.stage_type === 'open';

              let pipeBadge = '';
              if (d.pipeline_id === 'corporate') {
                pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">Corporate</span>`;
              } else if (d.pipeline_id === 'ngo') {
                pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">NGO Partner</span>`;
              } else if (d.pipeline_id === 'grants') {
                pipeBadge = `<span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">Grants / Fellowship</span>`;
              }

              return `
                <div
                  id="card-${d.id}"
                  draggable="true"
                  ondragstart="App.onDragStart('${d.id}')"
                  onclick="App.openRecordDetail('${d.id}')"
                  class="deal-card bg-white p-3 rounded-xl border border-slate-200 cursor-grab active:cursor-grabbing hover:border-teal-400 transition"
                >
                  <div class="mb-1.5 flex items-center justify-between">
                    ${pipeBadge}
                    <span class="text-[9px] font-medium text-slate-400">${d.source || 'Outreach'}</span>
                  </div>
                  <div class="font-semibold text-xs text-slate-900 leading-snug line-clamp-2">${d.title}</div>
                  <div class="text-[11px] text-slate-500 mt-1 flex items-center space-x-1 truncate">
                    <span class="font-medium text-slate-700">${company.name}</span>
                    <span>•</span>
                    <span class="truncate">${contact.first_name} ${contact.last_name}</span>
                  </div>
                  <div class="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between">
                    <span class="text-[10px] font-semibold bg-teal-50 text-teal-700 border border-teal-200/60 px-2 py-0.5 rounded truncate max-w-[130px]">${(d.tags && d.tags[0]) ? d.tags[0] : 'Outreach Focus'}</span>
                    <div class="flex items-center space-x-2">
                      <span class="text-[10px] font-medium ${isOverdue ? 'text-red-600 bg-red-50 px-1.5 py-0.2 rounded font-bold' : 'text-slate-400'}">${d.closing_date ? d.closing_date.slice(5) : 'Ongoing'}</span>
                      <img src="${owner.avatar}" title="Owner: ${owner.name}" class="w-5 h-5 rounded-full object-cover border border-slate-200" />
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
            ${colDeals.length === 0 ? `<div class="h-24 border-2 border-dashed border-slate-200 rounded-xl flex items-center justify-center text-[11px] text-slate-400">Empty stage</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // List Table
    const tbody = document.getElementById('list-deals-tbody');
    if (tbody) {
      tbody.innerHTML = filtered.map(d => {
        const st = this.getStage(d.stage_id);
        const comp = this.getCompany(d.company_id);
        const ct = this.getContact(d.contact_id);
        const owner = this.getUser(d.owner_id);

        let pipeLabel = d.pipeline_id === 'corporate' ? 'Corporate' : (d.pipeline_id === 'ngo' ? 'NGO Partner' : 'Grants');

        return `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3 font-semibold text-slate-900 cursor-pointer hover:text-teal-600" onclick="App.openRecordDetail('${d.id}')">
              <div>${d.title}</div>
              <div class="text-[10px] text-slate-400 font-normal">${pipeLabel}</div>
            </td>
            <td class="py-2.5 px-3 text-slate-600">${comp.name} (${ct.first_name})</td>
            <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded text-[10px] font-semibold text-white" style="background-color: ${st.color}">${st.name}</span></td>
            <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-teal-700 border border-teal-200/60">${(d.tags && d.tags[0]) ? d.tags[0] : 'Outreach'}</span></td>
            <td class="py-2.5 px-3 text-slate-500">${d.closing_date}</td>
            <td class="py-2.5 px-3 text-slate-700">${owner.name}</td>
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
        'master_4': 5,
        'master_5': 6,
        'master_6': 7,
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
      this.openWonModal(deal);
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

  openWonModal(deal) {
    document.getElementById('won-deal-title').textContent = deal.title;
    document.getElementById('won-amount-input').value = deal.amount;
    document.getElementById('modal-won').classList.remove('hidden');
  },
  closeWonModal() {
    document.getElementById('modal-won').classList.add('hidden');
  },
  async confirmWonDeal() {
    const deal = this.deals.find(d => d.id === this.pendingWonDealId);
    if (deal) {
      const closingDate = document.getElementById('won-date-input').value || '2026-11-27';
      await API.updateDeal(deal.id, { stage_id: 's7', amount: 0, closing_date: closingDate, probability: 100 });
      this.closeWonModal();
      await this.refreshData();
      this.showToast(`Partnership successfully secured with "${deal.title}"`);
    }
  },

  openLostModal(deal) {
    document.getElementById('lost-deal-title').textContent = deal.title;
    document.getElementById('modal-lost').classList.remove('hidden');
  },
  closeLostModal() {
    document.getElementById('modal-lost').classList.add('hidden');
  },
  async confirmLostDeal() {
    const deal = this.deals.find(d => d.id === this.pendingLostDealId);
    if (deal) {
      const reason = document.getElementById('lost-reason-select').value;
      const note = document.getElementById('lost-note-input').value;
      await API.updateDeal(deal.id, { stage_id: 's8', lost_reason: reason, lost_note: note, probability: 0 });
      this.closeLostModal();
      await this.refreshData();
      this.showToast(`Deal marked as Lost (${reason})`);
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
    document.getElementById('slideover-meta').textContent = `${comp.name} • ${ct.first_name} ${ct.last_name} (${ct.title || 'Lead'})`;
    document.getElementById('slideover-amount').textContent = (deal.tags && deal.tags[0]) || 'Outreach Lead';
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
      this.openWonModal(deal);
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
              <div class="flex items-center justify-between">
                <span class="font-bold text-teal-700">${tp.channel} (${tp.direction})</span>
                <span class="text-[10px] bg-slate-200 px-1.5 py-0.2 rounded font-semibold">${tp.outcome}</span>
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
              <p class="text-[11px] text-slate-500 mt-0.5">Active communication sequence with ${ct.first_name} ${ct.last_name} (${comp.name})</p>
            </div>
            <button onclick="App.openOutreachModal('${deal.id}')" class="px-3 py-1.5 bg-teal-800 text-white rounded-lg text-xs font-semibold hover:bg-teal-900 transition">
              + Log New Touchpoint
            </button>
          </div>
          <div class="space-y-2.5">
            <div class="text-xs font-bold text-slate-700">Logged Outreach Interactions (${touches.length})</div>
            ${touches.map(tp => `
              <div class="p-3 bg-white rounded-xl border border-slate-200 space-y-1 hover:border-teal-300 transition">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-teal-800 text-xs">${tp.channel} · ${tp.direction}</span>
                  <span class="text-[10px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">${tp.outcome}</span>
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

  // Home Dashboard (Outreach Focused)
  renderHome() {
    if (!this.currentUser) return;
    document.getElementById('home-greeting').textContent = `Good afternoon, ${this.currentUser.name}`;

    const openDeals = this.deals.filter(d => this.getStage(d.stage_id).stage_type === 'open');
    const meetingsDeals = this.deals.filter(d => {
      const st = this.getStage(d.stage_id);
      return (st.name || '').toLowerCase().includes('meeting') || (st.name || '').toLowerCase().includes('proposal') || (st.name || '').toLowerCase().includes('negotiation');
    });

    const todayTasks = this.tasks.filter(t => t.due_at === '2026-11-27' && t.status !== 'Completed');
    const overdueTasks = this.tasks.filter(t => t.due_at < '2026-11-27' && t.status !== 'Completed');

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

  // Contacts
  renderContacts() {
    const tbody = document.getElementById('contacts-tbody');
    if (!tbody) return;
    document.getElementById('badge-contacts').textContent = this.contacts.length;

    tbody.innerHTML = this.contacts.map(c => {
      const comp = this.getCompany(c.company_id);
      const owner = this.getUser(c.owner_id);

      return `
        <tr class="hover:bg-slate-50 transition">
          <td class="py-2.5 px-3">
            <input type="checkbox" />
          </td>
          <td class="py-2.5 px-3">
            <div class="font-semibold text-slate-800 flex items-center space-x-2">
              <span class="w-6 h-6 rounded-full bg-teal-100 text-teal-800 font-bold flex items-center justify-center text-[10px]">${c.first_name[0]}${c.last_name[0]}</span>
              <span>${c.first_name} ${c.last_name}</span>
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
            <span class="text-[10px] font-semibold bg-slate-100 px-2 py-0.5 rounded">${c.status}</span>
            <div class="text-[10px] text-slate-400 mt-0.5">${c.outreach_touches || 0} touches</div>
          </td>
          <td class="py-2.5 px-3 text-slate-600">${owner.name}</td>
          <td class="py-2.5 px-3 text-right">
            <button onclick="App.openOutreachModal('${c.id}')" class="px-2 py-1 bg-teal-50 text-teal-700 font-semibold rounded hover:bg-teal-100">Log Outreach</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  // Companies
  renderCompanies() {
    const grid = document.getElementById('companies-grid');
    if (!grid) return;
    document.getElementById('badge-companies').textContent = this.companies.length;

    grid.innerHTML = this.companies.map(co => {
      const lContacts = this.contacts.filter(c => c.company_id === co.id);
      const lDeals = this.deals.filter(d => d.company_id === co.id);
      const sum = lDeals.reduce((s, d) => s + d.amount, 0);

      return `
        <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 hover:bg-teal-50/30 transition">
          <div class="flex items-start justify-between">
            <div>
              <h3 class="font-bold text-xs text-slate-900">${co.name}</h3>
              <div class="text-[11px] text-teal-600 mt-0.5">${(co.website || '').replace('https://', '')}</div>
            </div>
            <span class="text-[10px] bg-slate-200 px-2 py-0.5 rounded font-medium">${co.industry || 'Tech'}</span>
          </div>
          <div class="mt-3 pt-3 border-t border-slate-200 grid grid-cols-2 gap-2 text-center text-xs">
            <div><div class="text-[10px] text-slate-400">Key Contacts</div><div class="font-bold text-slate-800">${lContacts.length}</div></div>
            <div><div class="text-[10px] text-slate-400">Initiatives</div><div class="font-bold text-teal-700">${lDeals.length}</div></div>
          </div>
        </div>
      `;
    }).join('');
  },

  renderProducts() {
    const grid = document.getElementById('products-grid');
    if (!grid) return;
    if (!this.products || this.products.length === 0) {
      grid.innerHTML = `
        <div class="col-span-3 text-center py-12 text-slate-400 text-xs">
          Loading offerings...
        </div>
      `;
      return;
    }
    grid.innerHTML = this.products.map(p => `
      <div class="p-5 rounded-xl border border-slate-200 bg-white hover:border-teal-300 hover:shadow-xs transition">
        <div class="flex items-start justify-between">
          <div class="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-700">
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m7.5 4.27 9 5.15"/>
              <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>
              <path d="m3.3 7 8.7 5 8.7-5"/>
              <path d="M12 22V12"/>
            </svg>
          </div>
          <span class="text-xs font-bold text-teal-600 bg-teal-50 px-2.5 py-1 rounded-lg border border-teal-200">
            $${Number(p.price).toLocaleString()}
          </span>
        </div>
        <h3 class="font-bold text-sm text-slate-900 mt-3">${p.name}</h3>
        <p class="text-xs text-slate-500 mt-1.5 leading-relaxed">${p.description || 'Enterprise package tailored for outbound campaigns.'}</p>
        <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
          <span class="text-slate-400">SKU: ${p.id.toUpperCase()}</span>
          <button onclick="App.quickCreate('deal')" class="text-teal-600 font-semibold hover:text-teal-800 flex items-center space-x-1">
            <span>Attach to Deal →</span>
          </button>
        </div>
      </div>
    `).join('');
  },

  // Activities
  renderActivities() {
    const container = document.getElementById('activities-content');
    if (!container) return;
    container.innerHTML = `
      <div class="space-y-2">
        ${this.tasks.map(t => `
          <div class="p-3 border rounded-xl flex items-center justify-between ${t.status === 'Completed' ? 'opacity-60 bg-slate-50' : 'bg-white'}">
            <div class="flex items-center space-x-3">
              <input type="checkbox" onchange="App.toggleTask('${t.id}')" ${t.status === 'Completed' ? 'checked' : ''} />
              <div>
                <div class="font-semibold text-xs ${t.status === 'Completed' ? 'line-through text-slate-400' : 'text-slate-800'}">${t.subject}</div>
                <div class="text-[10px] text-slate-400">Due: ${t.due_at} • Priority: ${t.priority}</div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  },

  // Outreach Analytics Hub Filter
  outreachFilterPeriod: '7days',
  outreachFilterChannel: 'all',
  outreachFilterMember: 'everyone',

  setOutreachFilter(type, value) {
    if (type === 'period') {
      this.outreachFilterPeriod = value;
      document.querySelectorAll('.outreach-filter-period').forEach(btn => {
        if (btn.getAttribute('onclick').includes(`'${value}'`)) {
          btn.className = 'outreach-filter-period px-3 py-1 rounded-full text-xs font-semibold bg-teal-800 text-white shadow-xs transition';
        } else {
          btn.className = 'outreach-filter-period px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 transition';
        }
      });
    } else if (type === 'channel') {
      this.outreachFilterChannel = value;
      document.querySelectorAll('.outreach-filter-channel').forEach(btn => {
        if (btn.getAttribute('onclick').includes(`'${value}'`)) {
          btn.className = 'outreach-filter-channel px-3 py-1 rounded-full text-xs font-semibold bg-teal-800 text-white shadow-xs transition';
        } else {
          btn.className = 'outreach-filter-channel px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 transition';
        }
      });
    } else if (type === 'member') {
      this.outreachFilterMember = value;
    }
    this.renderReports();
  },

  // Reports (Sama Outreach Hub)
  async renderReports() {
    try {
      const data = await API.getOutreachHub(this.outreachFilterPeriod, this.outreachFilterChannel, this.outreachFilterMember);

      // Date range label update
      const dateLabel = document.getElementById('hub-date-range-label');
      if (dateLabel) {
        if (this.outreachFilterPeriod === 'today') dateLabel.textContent = 'Today · 27 Nov 2026';
        else if (this.outreachFilterPeriod === '14days') dateLabel.textContent = 'Last 14 days · 14 Nov – 27 Nov 2026';
        else if (this.outreachFilterPeriod === '30days') dateLabel.textContent = 'Last 30 days · 29 Oct – 27 Nov 2026';
        else if (this.outreachFilterPeriod === 'cycle') dateLabel.textContent = 'Current Sprint Cycle · 07 Nov – 27 Nov 2026';
        else dateLabel.textContent = 'Last 7 days incl. today · 21 Nov – 27 Nov 2026';
      }

      // 1. Hero KPI Cards
      const sentEl = document.getElementById('hub-kpi-sent');
      if (sentEl) sentEl.textContent = data.kpis.messages_sent.toLocaleString();
      const repEl = document.getElementById('hub-kpi-replies');
      if (repEl) repEl.textContent = data.kpis.replies.toLocaleString();
      const posEl = document.getElementById('hub-kpi-positive');
      if (posEl) posEl.textContent = data.kpis.positive_replies.toLocaleString();
      const meetEl = document.getElementById('hub-kpi-meetings');
      if (meetEl) meetEl.textContent = data.kpis.meetings_booked.toLocaleString();

      // 2. Secondary Rates
      const rRep = document.getElementById('hub-rate-reply');
      if (rRep) rRep.textContent = `${data.rates.reply_rate}%`;
      const rPos = document.getElementById('hub-rate-positive');
      if (rPos) rPos.textContent = `${data.rates.positive_rate}%`;
      const rMeet = document.getElementById('hub-rate-meeting');
      if (rMeet) rMeet.textContent = `${data.rates.meeting_rate}%`;
      const rPros = document.getElementById('hub-rate-prospects');
      if (rPros) rPros.textContent = data.rates.prospects_contacted.toLocaleString();
      const rFoll = document.getElementById('hub-rate-followups');
      if (rFoll) rFoll.textContent = data.rates.follow_ups.toLocaleString();
      const rMsgPros = document.getElementById('hub-rate-per-prospect');
      if (rMsgPros) rMsgPros.textContent = data.rates.messages_per_prospect;

      // 3. Funnel
      const funnelContainer = document.getElementById('hub-funnel-container');
      if (funnelContainer) {
        funnelContainer.innerHTML = data.funnel.map(f => `
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
              <span class="font-bold text-slate-800">${f.step}</span>
              <span class="font-extrabold text-slate-900">${f.count}</span>
            </div>
            <div class="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
              <div class="h-3 rounded-full transition-all duration-500" style="width: ${Math.max(f.pct_starting, 3)}%; background-color: ${f.color || '#10b981'};"></div>
            </div>
            <div class="text-[11px] text-slate-400 font-medium">${f.detail}</div>
          </div>
        `).join('');
      }

      // 4. Daily Activity Chart
      const dailyChart = document.getElementById('hub-daily-chart');
      if (dailyChart) {
        dailyChart.innerHTML = data.daily_activity.map(d => {
          if (d.off) {
            return `
              <div class="flex-1 flex flex-col items-center justify-end h-full px-1">
                <div class="w-full h-36 bg-slate-100/80 rounded-xl flex items-center justify-center border border-dashed border-slate-200">
                  <span class="text-[10px] text-slate-400 font-medium rotate-[-90deg]">Off</span>
                </div>
                <div class="text-[11px] text-slate-400 mt-2 font-medium">${d.day}</div>
              </div>
            `;
          }
          const maxSent = 200;
          const sentHeight = Math.min(100, Math.round((d.sent / maxSent) * 100));
          const repHeight = Math.min(80, Math.round((d.replies / 25) * 80));
          return `
            <div class="flex-1 flex flex-col items-center justify-end h-full px-1 group relative">
              ${d.meetings > 0 ? `
                <div class="mb-1 w-5 h-5 rounded-full bg-slate-900 text-white flex items-center justify-center text-[10px] font-bold shadow-xs">
                  ${d.meetings}
                </div>
              ` : ''}
              <div class="w-full flex items-end justify-center space-x-1 h-36">
                <div class="w-5 bg-blue-500 rounded-t-lg transition-all" style="height: ${sentHeight}%;" title="Sent: ${d.sent}"></div>
                <div class="w-3 bg-amber-500 rounded-t-lg transition-all" style="height: ${repHeight}%;" title="Replies: ${d.replies}"></div>
              </div>
              <div class="text-[11px] text-slate-600 mt-2 font-bold">${d.day}</div>
            </div>
          `;
        }).join('');
      }

      // 5. Team Leaderboard
      const leaderboardTbody = document.getElementById('hub-leaderboard-tbody');
      if (leaderboardTbody) {
        leaderboardTbody.innerHTML = data.leaderboard.map(u => `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-3 px-3">
              <div class="flex items-center space-x-2">
                <span class="font-bold text-slate-900">${u.name}</span>
                ${u.tag ? `<span class="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold px-1.5 py-0.2 rounded">${u.tag}</span>` : ''}
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">${u.dept}</div>
            </td>
            <td class="py-3 px-3 text-slate-600 font-medium">${u.slots}</td>
            <td class="py-3 px-3 text-slate-600 font-medium">${u.prospects}</td>
            <td class="py-3 px-3 text-slate-800 font-bold">${u.sent}</td>
            <td class="py-3 px-3 text-slate-800 font-bold">${u.replies}</td>
            <td class="py-3 px-3 text-slate-700 font-medium">${u.positive}</td>
            <td class="py-3 px-3 font-extrabold text-teal-800 bg-teal-50/50">${u.meetings}</td>
            <td class="py-3 px-3 text-slate-600 font-medium">${u.followups}</td>
            <td class="py-3 px-3 font-semibold text-slate-800">${u.reply_rate}%</td>
            <td class="py-3 px-3 font-semibold text-slate-800">${u.meeting_rate}%</td>
          </tr>
        `).join('');
      }

      // 6. Channel Performance
      const channelsTbody = document.getElementById('hub-channels-tbody');
      if (channelsTbody) {
        channelsTbody.innerHTML = data.channel_performance.map(c => `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3 font-bold text-slate-900">${c.channel}</td>
            <td class="py-2.5 px-3 text-slate-700">${c.sent}</td>
            <td class="py-2.5 px-3 font-semibold text-slate-800">${c.reply_rate}%</td>
            <td class="py-2.5 px-3 font-semibold text-slate-800">${c.positive_rate}%</td>
            <td class="py-2.5 px-3 font-bold text-teal-800">${c.meetings}</td>
            <td class="py-2.5 px-3 font-semibold text-slate-800">${c.meeting_rate}%</td>
          </tr>
        `).join('');
      }

      // 7. Best Time Heatmap
      const heatmapContainer = document.getElementById('hub-timing-heatmap');
      if (heatmapContainer) {
        heatmapContainer.innerHTML = data.best_time_slots.map(s => {
          let bgClass = 'bg-slate-50 border-slate-200 text-slate-700';
          if (s.level === 1) bgClass = 'bg-emerald-50/70 border-emerald-200 text-emerald-900';
          else if (s.level === 2) bgClass = 'bg-emerald-100 border-emerald-300 text-emerald-900 font-semibold';
          else if (s.level === 3) bgClass = 'bg-emerald-500 border-emerald-600 text-white font-bold';
          else if (s.level === 4) bgClass = 'bg-teal-900 border-teal-950 text-white font-extrabold shadow-sm';

          return `
            <div class="p-3 rounded-xl border ${bgClass} transition flex flex-col justify-between">
              <div class="text-[10px] ${s.level >= 3 ? 'text-white/80' : 'text-slate-500'} font-medium truncate">${s.slot}</div>
              <div class="text-lg font-bold mt-2">${s.rate}</div>
              <div class="text-[10px] ${s.level >= 3 ? 'text-white/70' : 'text-slate-400'} mt-0.5">${s.stat}</div>
            </div>
          `;
        }).join('');
      }

      // 8. Campaigns Table
      const campaignsTbody = document.getElementById('hub-campaigns-tbody');
      if (campaignsTbody) {
        campaignsTbody.innerHTML = data.campaigns.map(c => `
          <tr class="hover:bg-slate-50 transition">
            <td class="py-2.5 px-3 font-bold text-slate-900">${c.campaign}</td>
            <td class="py-2.5 px-3 text-slate-600">${c.people}</td>
            <td class="py-2.5 px-3 text-slate-800 font-semibold">${c.sent}</td>
            <td class="py-2.5 px-3 text-slate-800">${c.replies}</td>
            <td class="py-2.5 px-3 font-bold text-teal-800">${c.meetings}</td>
            <td class="py-2.5 px-3 font-bold text-slate-900">${c.reply_rate}%</td>
          </tr>
        `).join('');
      }

      // 9. Blockers Container
      const blockersContainer = document.getElementById('hub-blockers-container');
      if (blockersContainer) {
        blockersContainer.innerHTML = data.blockers.map(b => `
          <div class="p-3 rounded-xl bg-amber-50/60 border-l-4 border-l-amber-500 border border-slate-200">
            <div class="font-bold text-xs text-slate-900">${b.type}</div>
            <div class="text-[11px] text-slate-500 mt-1">${b.author} · ${b.date} · ${b.channel}</div>
          </div>
        `).join('');
      }

      // 10. Smart Insights
      const insightsContainer = document.getElementById('hub-insights-container');
      if (insightsContainer) {
        insightsContainer.innerHTML = data.insights.map(i => `
          <div class="p-3 rounded-xl ${i.bg} border ${i.border} flex items-center space-x-3 text-xs ${i.text_color}">
            <span class="w-5 h-5 rounded-full bg-white shadow-xs flex items-center justify-center font-bold text-xs shrink-0">${i.icon}</span>
            <span class="font-medium">${i.text}</span>
          </div>
        `).join('');
      }
    } catch (e) {
      console.error('Error rendering outreach hub:', e);
    }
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
      if (btn) btn.textContent = '← Select Existing';
      document.getElementById('add-deal-contact-custom')?.focus();
    } else {
      selBox?.classList.remove('hidden');
      custBox?.classList.add('hidden');
      if (btn) btn.textContent = '+ New Contact';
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
        this.contacts.map(c => `<option value="${c.id}">${c.first_name} ${c.last_name} (${this.getCompany(c.company_id).name})</option>`).join('');
    }

    // Populate Owner dropdown
    const ownerSelect = document.getElementById('add-deal-owner');
    if (ownerSelect) {
      ownerSelect.innerHTML = this.users.map(u => 
        `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u1') ? 'selected' : ''}>${u.name}</option>`
      ).join('');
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
    const ownerId = document.getElementById('add-deal-owner')?.value || (this.currentUser?.id || 'u1');
    const source = document.getElementById('add-deal-source')?.value || 'Outreach';

    const stageObj = this.getStage(stageId);

    try {
      await API.createDeal({
        title,
        company_id: companyId,
        contact_id: contactId,
        pipeline_id: pipelineId,
        stage_id: stageId,
        amount: 0,
        currency: '',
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

    // Populate Owner dropdown
    const ownerSelect = document.getElementById('add-contact-owner');
    if (ownerSelect) {
      ownerSelect.innerHTML = this.users.map(u => 
        `<option value="${u.id}" ${u.id === (this.currentUser?.id || 'u1') ? 'selected' : ''}>${u.name}</option>`
      ).join('');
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
      resultsEl.innerHTML = `<div class="py-6 text-center text-slate-400">Search across deals, contacts, companies...</div>`;
      return;
    }
    const matches = [];
    this.deals.forEach(d => {
      if (d.title.toLowerCase().includes(q)) {
        matches.push({ type: 'Initiative', title: d.title, sub: (d.tags && d.tags[0]) || 'Outreach', action: () => { App.closeCmdK(); App.openRecordDetail(d.id); } });
      }
    });
    this.contacts.forEach(c => {
      const name = `${c.first_name} ${c.last_name}`;
      if (name.toLowerCase().includes(q) || (c.email && c.email.toLowerCase().includes(q))) {
        matches.push({ type: 'Contact', title: name, sub: c.email, action: () => { App.closeCmdK(); App.navigate('contacts'); } });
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
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.openCmdK();
      } else if (e.key === 'Escape') {
        this.closeCmdK();
        this.closeRecordDetail();
        this.closeAddDealModal();
        this.closeAddContactModal();
        this.closeWonModal();
        this.closeLostModal();
        this.closeOutreachModal();
        this.toggleUserMenu(false);
        this.toggleNotifications(false);
        this.toggleQuickCreate(false);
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
