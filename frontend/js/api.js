// API Client for Sama CRM Backend
const API_BASE = '/api';

const API = {
  async req(endpoint, options = {}) {
    try {
      let authHeaders = {};
      try {
        const stored = localStorage.getItem('sama_crm_session');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && parsed.user && parsed.user.id) {
            authHeaders['X-User-Id'] = parsed.user.id;
          }
        }
      } catch (_) {}
      const res = await fetch(`${API_BASE}${endpoint}`, {
        headers: { 'Content-Type': 'application/json', ...authHeaders, ...options.headers },
        ...options,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new Error(err.detail || 'Request failed');
      }
      return await res.json();
    } catch (e) {
      console.warn(`API Error [${endpoint}]:`, e);
      throw e;
    }
  },

  // Deals
  getDeals(pipelineId = 'corporate', ownerId = 'all') {
    return this.req(`/deals?pipeline_id=${pipelineId}&owner_id=${ownerId}`);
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
    return `${BASE_URL}/documents/${docId}/download${inline ? '?inline=1' : ''}`;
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
