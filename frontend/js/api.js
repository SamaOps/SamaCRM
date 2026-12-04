// API Client for Sama CRM Backend
const API_BASE = '/api';

const API = {
  getSession() {
    try {
      const stored = localStorage.getItem('sama_crm_session');
      return stored ? JSON.parse(stored) : null;
    } catch (_) {
      return null;
    }
  },

  getToken() {
    const s = this.getSession();
    return s && s.token ? s.token : null;
  },

  async req(endpoint, options = {}) {
    const token = this.getToken();
    const authHeaders = token ? { 'Authorization': `Bearer ${token}` } : {};
    let res;
    try {
      res = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...authHeaders, ...(options.headers || {}) },
      });
    } catch (e) {
      console.warn(`API network error [${endpoint}]:`, e);
      throw new Error('Could not reach the server. Check your connection.');
    }
    if (res.status === 401 && !endpoint.startsWith('/auth/')) {
      // Session missing/expired/revoked: back to the sign-in screen
      localStorage.removeItem('sama_crm_session');
      if (typeof App !== 'undefined' && typeof App.handleSessionExpired === 'function') App.handleSessionExpired();
      throw new Error('Your session has expired. Please sign in again.');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      const detail = Array.isArray(err.detail) ? err.detail.map(d => d.msg).join('; ') : err.detail;
      throw new Error(detail || 'Request failed');
    }
    return await res.json();
  },

  // Reports → analytics for a date range / pipeline / owner
  getAnalytics(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v) qs.append(k, v); });
    return this.req(`/reports/analytics?${qs.toString()}`);
  },

  // Everything the first screen needs, in one request
  getBootstrap(includeMeta = true) {
    return this.req(`/bootstrap?include_meta=${includeMeta ? 'true' : 'false'}`);
  },

  // Deals
  getDeals(pipelineId = 'master', ownerId = 'all') {
    const qs = new URLSearchParams({ pipeline_id: pipelineId || 'master', owner_id: ownerId || 'all' });
    return this.req(`/deals?${qs.toString()}`);
  },
  getDealSheetRows(id) {
    return this.req(`/deals/${id}/sheet-rows`);
  },

  // Settings (admins): lists, app settings, pipelines, team, programmes
  getLookups(includeInactive = false) {
    return this.req(`/settings/lookups${includeInactive ? '?include_inactive=true' : ''}`);
  },
  createLookup(data) {
    return this.req('/settings/lookups', { method: 'POST', body: JSON.stringify(data) });
  },
  updateLookup(id, data) {
    return this.req(`/settings/lookups/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  hideLookup(id) {
    return this.req(`/settings/lookups/${id}`, { method: 'DELETE' });
  },
  getAppSettings() {
    return this.req('/settings/app');
  },
  updateAppSettings(values) {
    return this.req('/settings/app', { method: 'PUT', body: JSON.stringify({ values }) });
  },
  createPipeline(data) {
    return this.req('/pipelines', { method: 'POST', body: JSON.stringify(data) });
  },
  updatePipeline(id, data) {
    return this.req(`/pipelines/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  deletePipeline(id) {
    return this.req(`/pipelines/${id}`, { method: 'DELETE' });
  },
  createUser(data) {
    return this.req('/users', { method: 'POST', body: JSON.stringify(data) });
  },
  updateUser(id, data) {
    return this.req(`/settings/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  updateProgramme(id, data) {
    return this.req(`/settings/programmes/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  updateContact(id, data) {
    return this.req(`/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  updateCompany(id, data) {
    return this.req(`/companies/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  updateTask(id, data) {
    return this.req(`/activities/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },

  // "Same as the sheets": live data in the workbook layouts
  getSheetLayout(layout) {
    return this.req(`/exports/${layout}/rows`);
  },
  getSheetDownloadUrl(layout) {
    const t = this.getToken();
    return `${API_BASE}/exports/${layout}/download${t ? `?token=${encodeURIComponent(t)}` : ''}`;
  },
  getDeal(id) {
    return this.req(`/deals/${id}`);
  },
  createDeal(data) {
    return this.req('/deals', { method: 'POST', body: JSON.stringify(data) });
  },
  updateDeal(id, data) {
    return this.req(`/deals/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  deleteDeal(id) {
    return this.req(`/deals/${id}`, { method: 'DELETE' });
  },

  // Contacts
  getContacts(search = '', ownerId = 'all', unreached = false) {
    return this.req(`/contacts?search=${encodeURIComponent(search)}&owner_id=${ownerId}&unreached=${unreached}`);
  },
  getContactDuplicates() {
    return this.req('/contacts/duplicates');
  },
  mergeContacts(keepId, mergeIds) {
    return this.req('/contacts/merge', { method: 'POST', body: JSON.stringify({ keep_id: keepId, merge_ids: mergeIds }) });
  },
  keepContactsSeparate(keepId, otherIds) {
    return this.req('/contacts/keep-separate', { method: 'POST', body: JSON.stringify({ keep_id: keepId, other_ids: otherIds }) });
  },
  getContact(id) {
    return this.req(`/contacts/${id}`);
  },
  createContact(data) {
    return this.req('/contacts', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteContact(id) {
    return this.req(`/contacts/${id}`, { method: 'DELETE' });
  },

  // Companies / Partners
  getCompanies() {
    return this.req('/companies');
  },
  createCompany(data) {
    return this.req('/companies', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteCompany(id) {
    return this.req(`/companies/${id}`, { method: 'DELETE' });
  },

  // Products / Programs
  getProducts() {
    return this.req('/products');
  },
  createProduct(data) {
    return this.req('/products', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteProduct(id) {
    return this.req(`/products/${id}`, { method: 'DELETE' });
  },

  // Pipelines & Stages
  getPipelines() {
    return this.req('/pipelines');
  },
  createStage(data) {
    return this.req('/pipelines/stages', { method: 'POST', body: JSON.stringify(data) });
  },
  updateStage(id, data) {
    return this.req(`/pipelines/stages/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  deleteStage(id) {
    return this.req(`/pipelines/stages/${id}`, { method: 'DELETE' });
  },

  // Activities & Touches
  getTasks(status = '') {
    return this.req(`/activities/tasks${status ? `?status=${status}` : ''}`);
  },
  createTask(data) {
    return this.req('/activities/tasks', { method: 'POST', body: JSON.stringify(data) });
  },
  toggleTask(id) {
    return this.req(`/activities/tasks/${id}/toggle`, { method: 'PATCH' });
  },
  deleteTask(id) {
    return this.req(`/activities/tasks/${id}`, { method: 'DELETE' });
  },
  getTouchpoints(dealId = '', contactId = '') {
    const params = new URLSearchParams();
    if (dealId) params.append('deal_id', dealId);
    if (contactId) params.append('contact_id', contactId);
    return this.req(`/activities/touchpoints?${params.toString()}`);
  },
  logTouchpoint(data) {
    return this.req('/activities/touchpoints', { method: 'POST', body: JSON.stringify(data) });
  },

  // Auth
  getAuthConfig() {
    return this.req('/auth/config');
  },
  loginGoogle(credential) {
    return this.req('/auth/google', { method: 'POST', body: JSON.stringify({ credential }) });
  },
  loginDirect(email) {
    return this.req('/auth/direct-switch', { method: 'POST', body: JSON.stringify({ email }) });
  },

  // Users
  getUsers() {
    return this.req('/users');
  },
  createUser(data) {
    return this.req('/users', { method: 'POST', body: JSON.stringify(data) });
  },

  // Reports
  getReports(pipelineId = 'corporate', ownerId = 'all') {
    return this.req(`/reports/metrics?pipeline_id=${pipelineId}&owner_id=${ownerId}`);
  },
  getBiginReports(pipelineId = 'corporate', ownerId = 'all') {
    return this.req(`/reports/bigin-summary?pipeline_id=${pipelineId}&owner_id=${ownerId}`);
  },

  // SamaTracker Integration
  getTrackerFeed(sinceDate = '') {
    return this.req(`/integrations/tracker-feed${sinceDate ? `?since_date=${encodeURIComponent(sinceDate)}` : ''}`);
  },
  syncFromTracker(maxSlots = 12, sinceDate = '') {
    return this.req('/integrations/tracker-sync', {
      method: 'POST',
      body: JSON.stringify({
        max_slots: maxSlots,
        since_date: sinceDate || null
      })
    });
  },

  // AI Copilot (Gemini 3.8 Flash)
  aiChat(query, contextRecordId = null, userId = 'u1') {
    return this.req('/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ query, context_record_id: contextRecordId, user_id: userId })
    });
  },
  aiDraftOutreach(contactId, dealId = null, channel = 'Email', tone = 'Professional & Warm NGO Partnership', customInstructions = null, companyId = null) {
    return this.req('/ai/draft-outreach', {
      method: 'POST',
      body: JSON.stringify({
        contact_id: contactId || null,
        deal_id: dealId || null,
        company_id: companyId || null,
        channel,
        tone,
        custom_instructions: customInstructions
      })
    });
  },
  aiAnalyzeDeal(dealId) {
    return this.req('/ai/analyze-deal', {
      method: 'POST',
      body: JSON.stringify({ deal_id: dealId })
    });
  },
  aiParseContact(rawText) {
    return this.req('/ai/parse-contact', {
      method: 'POST',
      body: JSON.stringify({ raw_text: rawText })
    });
  },

  // Documents & Links
  getDocuments(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.append(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.req(`/documents${suffix}`);
  },
  createDocument(data) {
    return this.req('/documents', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteDocument(docId) {
    return this.req(`/documents/${docId}`, { method: 'DELETE' });
  },
  getDocumentDownloadUrl(docId, inline = false) {
    // Opened in a new tab (no headers), so the session token goes in the query string for this GET only
    const qs = new URLSearchParams();
    if (inline) qs.append('inline', '1');
    const t = this.getToken();
    if (t) qs.append('token', t);
    return `${API_BASE}/documents/${docId}/download?${qs.toString()}`;
  },

  // HubSpot-Style Emails & Conversations
  getEmails(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.append(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.req(`/emails${suffix}`);
  },
  getEmailAccount() {
    return this.req('/emails/account');
  },
  connectEmailAccount(data) {
    return this.req('/emails/connect', { method: 'POST', body: JSON.stringify(data) });
  },
  syncEmails(limit = 20) {
    return this.req(`/emails/sync?limit=${limit}`, { method: 'POST' });
  },
  sendEmail(data) {
    return this.req('/emails/send', { method: 'POST', body: JSON.stringify(data) });
  },
  linkEmail(emailId, data) {
    return this.req(`/emails/${emailId}/link`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  ignoreEmailRule(data) {
    return this.req('/emails/ignore', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteEmail(emailId, thread = false) {
    return this.req(`/emails/${emailId}?thread=${thread ? 1 : 0}`, { method: 'DELETE' });
  },
  createContactFromEmail(emailId, data = {}) {
    return this.req(`/emails/${emailId}/create-contact`, { method: 'POST', body: JSON.stringify(data) });
  },

  // Contributions ledger (laptops, funds, volunteering hours, grant tranches)
  getMeta() {
    return this.req('/contributions/meta');
  },
  getContributions(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v) qs.append(k, v); });
    return this.req(`/contributions?${qs.toString()}`);
  },
  createContribution(data) {
    return this.req('/contributions', { method: 'POST', body: JSON.stringify(data) });
  },
  updateContribution(id, data) {
    return this.req(`/contributions/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  },
  deleteContribution(id) {
    return this.req(`/contributions/${id}`, { method: 'DELETE' });
  },
  getImpact(pipelineId = '') {
    return this.req(`/contributions/impact${pipelineId ? `?pipeline_id=${pipelineId}` : ''}`);
  },
  getHomeOverview() {
    return this.req('/reports/home');
  },

  // Outreach sheet import (admins)
  importSheetFromGoogle() {
    return this.req('/integrations/sheet-import', { method: 'POST', body: JSON.stringify({}) });
  },
  importSheetFiles(files) {
    return this.req('/integrations/sheet-import/upload', { method: 'POST', body: JSON.stringify({ files }) });
  },
  getImportCoverage() {
    return this.req('/integrations/sheet-import/coverage');
  },
  getImportHistory() {
    return this.req('/integrations/sheet-import/history');
  },

  // Audit Log
  getAudits(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.append(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.req(`/audits${suffix}`);
  },

  // Conversation Notes / Comments
  getNotes(relatedType, relatedId) {
    return this.req(`/activities/notes?related_type=${encodeURIComponent(relatedType)}&related_id=${encodeURIComponent(relatedId)}`);
  },
  createNote(data) {
    return this.req('/activities/notes', { method: 'POST', body: JSON.stringify(data) });
  },
  deleteNote(noteId) {
    return this.req(`/activities/notes/${noteId}`, { method: 'DELETE' });
  }
};
