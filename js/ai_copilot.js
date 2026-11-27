// Gemini 3.8 Flash RAG Copilot UI Logic

const AICopilot = {
  isOpen: false,
  messages: [
    {
      sender: 'ai',
      text: "👋 Hi! I'm your Sama CRM Copilot powered by Gemini 3.8 Flash. I have real-time access to your deals, contacts, and touchpoints. Ask me anything, or tell me to schedule tasks or draft outreach messages!"
    }
  ],

  init() {
    this.renderMessages();
  },

  toggle(force) {
    this.isOpen = force !== undefined ? force : !this.isOpen;
    const drawer = document.getElementById('ai-copilot-drawer');
    if (drawer) {
      drawer.classList.toggle('hidden', !this.isOpen);
      if (this.isOpen) {
        this.renderMessages();
        setTimeout(() => {
          document.getElementById('ai-chat-input')?.focus();
        }, 50);
      }
    }
  },

  async sendQuery(queryText) {
    const input = document.getElementById('ai-chat-input');
    const text = queryText || input?.value.trim();
    if (!text) return;

    if (input) input.value = '';

    // Push user message
    this.messages.push({ sender: 'user', text });
    this.renderMessages();

    // Show loading indicator
    this.messages.push({ sender: 'ai', text: 'Thinking with Gemini 3.8 Flash...', loading: true });
    this.renderMessages();

    try {
      const activeRecordId = window.App ? window.App.activeRecordId : null;
      const res = await API.aiChat(text, activeRecordId);

      // Remove loading
      this.messages.pop();

      // Add AI reply
      let replyText = res.answer;
      if (res.executed_action && res.executed_action.status === 'success') {
        replyText += `\n\n⚡ **Action Executed:** ${res.executed_action.action} (Task: ${res.executed_action.subject || res.executed_action.task_id || 'Updated'})`;
        if (window.App) window.App.refreshData();
      }

      this.messages.push({ sender: 'ai', text: replyText });
    } catch (e) {
      this.messages.pop();
      this.messages.push({ sender: 'ai', text: `⚠️ Error communicating with Gemini API: ${e.message}` });
    }

    this.renderMessages();
  },

  renderMessages() {
    const box = document.getElementById('ai-messages-container');
    if (!box) return;

    box.innerHTML = this.messages.map(m => {
      const isUser = m.sender === 'user';
      return `
        <div class="flex ${isUser ? 'justify-end' : 'justify-start'}">
          <div class="max-w-[85%] rounded-2xl p-3 text-xs ${
            isUser 
              ? 'bg-teal-600 text-white rounded-br-xs' 
              : 'bg-slate-100 text-slate-800 rounded-bl-xs border border-slate-200'
          }">
            ${m.loading ? '<span class="animate-pulse">✨ Analyzing CRM data with Gemini 3.8 Flash...</span>' : m.text.replace(/\n/g, '<br/>')}
          </div>
        </div>
      `;
    }).join('');

    box.scrollTop = box.scrollHeight;
  },

  async analyzeCurrentDeal(dealId) {
    const container = document.getElementById('deal-ai-analysis-container');
    if (!container) return;
    container.innerHTML = `<div class="p-4 bg-teal-50 text-teal-800 rounded-xl text-xs animate-pulse">✨ Running Gemini 3.8 Flash Deal Intelligence...</div>`;

    try {
      const data = await API.aiAnalyzeDeal(dealId);
      container.innerHTML = `
        <div class="p-4 bg-gradient-to-br from-teal-50 to-blue-50 border border-teal-200 rounded-xl space-y-3 text-xs">
          <div class="flex items-center justify-between">
            <span class="font-bold text-teal-900 flex items-center gap-1.5">
              <span>Gemini Deal Health Score</span>
            </span>
            <span class="text-sm font-extrabold ${data.win_probability_score >= 70 ? 'text-emerald-600' : 'text-amber-600'}">
              ${data.win_probability_score}% Prob
            </span>
          </div>

          <div>
            <div class="font-semibold text-slate-700">Health Status: <span class="font-bold text-teal-700">${data.health_status}</span></div>
          </div>

          ${data.risk_factors && data.risk_factors.length ? `
            <div>
              <div class="font-semibold text-red-700 text-[11px] mb-1">Key Risks:</div>
              <ul class="list-disc pl-4 space-y-0.5 text-slate-600 text-[11px]">
                ${data.risk_factors.map(r => `<li>${r}</li>`).join('')}
              </ul>
            </div>
          ` : ''}

          ${data.recommended_next_actions && data.recommended_next_actions.length ? `
            <div>
              <div class="font-semibold text-teal-800 text-[11px] mb-1">Recommended Next Actions:</div>
              <ul class="list-disc pl-4 space-y-0.5 text-slate-700 text-[11px]">
                ${data.recommended_next_actions.map(a => `<li>${a}</li>`).join('')}
              </ul>
            </div>
          ` : ''}
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="p-3 bg-red-50 text-red-600 rounded-lg text-xs">Failed to analyze deal: ${e.message}</div>`;
    }
  },

  async generateOutreachCopy(contactId, dealId, channel) {
    const previewBox = document.getElementById('ai-outreach-preview');
    if (!previewBox) return;
    previewBox.innerHTML = `<div class="p-3 bg-slate-50 text-slate-500 rounded text-xs animate-pulse">✨ Generating tailored ${channel} copy with Gemini 3.8 Flash...</div>`;

    try {
      const res = await API.aiDraftOutreach(contactId, dealId, channel);
      previewBox.innerHTML = `
        <div class="space-y-2">
          <div class="flex justify-between items-center">
            <span class="font-bold text-[11px] text-teal-800">Generated ${channel} Pitch</span>
            <button onclick="navigator.clipboard.writeText(\`${res.draft.replace(/`/g, '\\`')}\`); alert('Copied to clipboard!')" class="px-2 py-0.5 bg-white border rounded text-[10px] font-semibold text-slate-700 hover:bg-slate-50">Copy</button>
          </div>
          <pre class="whitespace-pre-wrap font-sans text-slate-700 text-[11px] p-2.5 bg-white rounded border border-slate-200">${res.draft}</pre>
        </div>
      `;
    } catch (e) {
      previewBox.innerHTML = `<div class="p-2 text-red-500 text-xs">Error: ${e.message}</div>`;
    }
  }
};

// Auto-init on page load
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    AICopilot.init();
  });
}
