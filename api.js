/* UzDokon SaaS — Supabase PostgREST + Telegram Bot API + Offline helpers */
(function (global) {
  const cfg = global.SAAS_CONFIG || {};
  const HAS_SB = Boolean(cfg.supabaseUrl && cfg.supabaseKey);

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function addDaysISO(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatMoney(n) {
    return `${Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so‘m`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
  }

  async function sbFetch(path, options = {}) {
    if (!HAS_SB) throw new Error('Supabase sozlanmagan');
    const headers = {
      apikey: cfg.supabaseKey,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (cfg.supabaseKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${cfg.supabaseKey}`;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`${cfg.supabaseUrl}/rest/v1/${path}`, {
        ...options,
        headers,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!res.ok) {
        const err = new Error((data && (data.message || data.error)) || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(t);
    }
  }

  function normalizePhone(val) {
    return String(val || '').replace(/\D/g, '');
  }

  async function sendTelegramTo(chatId, text, replyMarkup = null) {
    if (!cfg.telegramBotToken || !chatId) return false;
    try {
      const payload = { chat_id: chatId, text };
      if (replyMarkup) payload.reply_markup = replyMarkup;
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(cfg.telegramBotToken)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function sendTelegramContactRequest(chatId, text) {
    return sendTelegramTo(chatId, text, {
      keyboard: [[{ text: '📱 Kontaktni yuborish', request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    });
  }

  async function sendTelegram(text) {
    return sendTelegramTo(cfg.superAdminChatId, text);
  }

  async function findTelegramChatByToken(token) {
    if (!cfg.telegramBotToken || !token) return null;
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(cfg.telegramBotToken)}/getUpdates?offset=-100&limit=100`);
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.result)) return null;
      const needle = `/start ${token}`.toLowerCase();
      for (let i = data.result.length - 1; i >= 0; i--) {
        const upd = data.result[i];
        const msg = upd?.message || upd?.edited_message;
        const txt = String(msg?.text || '').trim().toLowerCase();
        if (txt === needle || txt.startsWith(`${needle} `)) {
          return {
            updateId: upd.update_id,
            chatId: msg.chat.id,
            firstName: msg.from?.first_name || '',
            username: msg.from?.username || '',
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function findTelegramContactByChat(chatId, afterUpdateId = 0) {
    if (!cfg.telegramBotToken || !chatId) return null;
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(cfg.telegramBotToken)}/getUpdates?offset=-100&limit=100`);
      if (!res.ok) return null;
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.result)) return null;
      for (let i = data.result.length - 1; i >= 0; i--) {
        const upd = data.result[i];
        if (upd.update_id <= afterUpdateId) break;
        const msg = upd?.message;
        if (!msg || !msg.contact) continue;
        if (String(msg.chat?.id) !== String(chatId)) continue;
        // Security: only accept user's OWN contact, never a forwarded contact card
        if (msg.contact.user_id && msg.from?.id && String(msg.contact.user_id) !== String(msg.from.id)) {
          return { own: false, updateId: upd.update_id, phone: '' };
        }
        return {
          own: true,
          updateId: upd.update_id,
          phone: normalizePhone(msg.contact.phone_number),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  async function sbRpc(fnName, params = {}) {
    return sbFetch(`rpc/${fnName}`, {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  global.SaaSApi = {
    uid,
    todayISO,
    addDaysISO,
    formatMoney,
    formatDateTime,
    escapeHtml,
    slugify,
    sbFetch,
    sbRpc,
    sendTelegram,
    sendTelegramTo,
    sendTelegramContactRequest,
    findTelegramChatByToken,
    findTelegramContactByChat,
    normalizePhone,
    botUsername: cfg.telegramBotUsername || 'MeningBotim06_bot',
  };
})(window);
