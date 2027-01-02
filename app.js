(() => {
  'use strict';

  const {
    uid, todayISO, addDaysISO, formatMoney, formatDateTime, escapeHtml, slugify,
    sbFetch, sbRpc, sendTelegram, sendTelegramTo, sendTelegramContactRequest,
    findTelegramChatByToken, findTelegramContactByChat, normalizePhone, botUsername,
  } = window.SaaSApi;

  const SESSION_KEY = 'uzdokon_saas_session_v1';
  const $ = (id) => document.getElementById(id);

  let session = loadSession(); // { mode: 'super' | 'shop', shop, user, fromSuper }
  let pendingReg = null;
  let pendingOtp = null;
  let pendingTgToken = null;
  let pendingTgChatId = null;
  let pendingTgStartUpdateId = 0;
  let pendingContactAsked = false;
  let pendingContactVerified = false;
  let pendingTgPoll = null;

  // Shop isolated state
  let shopData = { staff: [], products: [], income: [], expenses: [], debts: [], orders: [] };
  let cart = [];
  let activeView = 'dash';
  let searchQ = '';
  let activeCat = '';
  let stockCat = '__all__';
  let buyCatFilter = '__all__';
  let dashRange = 'today';
  let reportRange = 'all';
  let reportFrom = '';
  let reportTo = '';
  let reportSearch = '';
  let selectedReportDay = '';
  let activeViewRcpKey = '';
  let superShops = [];
  let orderFilter = 'all';
  let orderSearch = '';
  let ordDraftItems = [];
  let ordSyncLock = false;
  let ordLaborMode = 'unit'; // 'unit' | 'sqm'
  let editingOrderStatus = 'new';
  let editingOrderNo = 0;
  let pendingOrderCheckout = null;

  function getNextOrderNo() {
    const list = Array.isArray(shopData.orders) ? shopData.orders : [];
    let maxNo = 0;
    list.forEach((o) => {
      const n = Number(o && o.order_no) || 0;
      if (n > maxNo) maxNo = n;
    });
    return Math.max(maxNo, list.length) + 1;
  }

  function calcItemLabor(it, c) {
    if (!it || !it.laborOn) return 0;
    if (it.type === 'area') {
      const mode = it.laborMode === 'sqm' ? 'sqm' : 'unit';
      if (mode === 'sqm') {
        const rate = Math.max(0, Number(it.laborSqm) || 0);
        return Math.round(rate * (c ? c.area : 0));
      }
      const rate = Math.max(0, Number(it.laborUnit) || 0);
      return Math.round(rate * Math.max(0, Number(it.qty) || 0));
    }
    const rate = Math.max(0, Number(it.laborUnit) || 0);
    if (it.type === 'kg') return Math.round(rate * Math.max(0, Number(it.kg) || 0));
    if (it.type === 'length') return Math.round(rate * (c ? c.lengthM : 0));
    return Math.round(rate * Math.max(0, Number(it.qty) || 0));
  }

  function getOrderDeliveryAndLabor(order) {
    const deliv = (order && order.delivery_enabled) ? Math.max(0, Number(order.delivery_amount) || 0) : 0;
    const items = (order && Array.isArray(order.items)) ? order.items : [];
    const hasItemLabor = items.some((it) => it && it.laborOn);
    let labor = 0;
    if (hasItemLabor) {
      labor = items.reduce((s, it) => s + calcItemLabor(it, calcOrderItem(it)), 0);
    } else if (order && order.labor_enabled) {
      labor = Math.max(0, Number(order.labor_total) || 0);
    }
    return { deliv, labor };
  }

  function openOrderCheckoutModal(order) {
    if (!order) return;
    pendingOrderCheckout = order;
    const rawSub = Math.round(Number(order.subtotal || order.final_total || 0));
    const preFinal = Math.round(Number(order.final_total || rawSub));
    const preDisc = Math.max(0, rawSub - preFinal);
    const items = Array.isArray(order.items) ? order.items : [];
    const { deliv, labor } = getOrderDeliveryAndLabor(order);
    const discountable = Math.max(0, rawSub - Math.round(deliv + labor));
    const prePct = discountable > 0 ? Math.round((Math.min(preDisc, discountable) / discountable) * 10000) / 100 : 0;
    const extraLines = [];
    if (labor > 0) extraLines.push(`<div class="rcp-r"><span>👷 Usta haqi</span><strong>${formatMoney(labor)}</strong></div>`);
    if (deliv > 0) extraLines.push(`<div class="rcp-r"><span>🚚 Yetkazib berish</span><strong>${formatMoney(deliv)}</strong></div>`);
    $('rcpPaper').innerHTML =
      getReceiptHeaderHtml() +
      `<div style="text-align:center;font-size:11.5px;color:#b45309;font-weight:800;margin-top:2px;">🏆 BUYURTMA HISOBI</div>` +
      `<div style="font-size:12px;margin-top:4px;">Mijoz: <strong>${escapeHtml(order.customer || 'Mijoz')}</strong>${order.phone ? ` (${escapeHtml(order.phone)})` : ''}</div>` +
      `<hr class="rcp-hr"/>` +
      items.map((it) => {
        const c = calcOrderItem(it);
        return `<div class="rcp-r"><span>${escapeHtml(it.name || 'Mahsulot')} (${escapeHtml(c.desc)})</span><strong>${formatMoney(c.total)}</strong></div>`;
      }).join('') +
      extraLines.join('') +
      `<hr class="rcp-hr"/><div class="rcp-r" style="font-size:15px;font-weight:900;"><span>ASOSIY SUMMA:</span><span>${formatMoney(rawSub)}</span></div>`;
    $('rcpDiscPct').value = prePct > 0 ? prePct : '';
    $('rcpFinalIn').value = preFinal;
    $('rcpPaidIn').value = preFinal;
    $('rcpCustIn').value = order.customer || '';
    $('rcpPhoneIn').value = order.phone || '';
    if ($('rcpDelivWrap')) $('rcpDelivWrap').hidden = true;
    if ($('rcpDelivChk')) $('rcpDelivChk').checked = false;
    if ($('rcpDelivBox')) $('rcpDelivBox').hidden = true;
    if ($('rcpDelivAmt')) $('rcpDelivAmt').value = '';
    updateRcpCalc();
    $('rcpModal').hidden = false;
  }

  // Encode / decode optional category & delivery info inside saas_expenses.note (works with zero SQL migration)
  const EXP_PRESET_CATS = new Set([
    'Umumiy', 'Soliq', 'Kommunal', 'Oziq-ovqat', 'Ijara', 'Oylik maosh',
    'Transport / Yoqilg‘i', 'Tovar / Xomashyo', 'Ta’mirlash', 'Reklama',
    'Aloqa / Internet', 'Boshqalar',
  ]);

  function encodeExpNote(enabled, amount, car, category) {
    const amt = Math.max(0, Number(amount) || 0);
    const c = String(car || '').trim();
    const cat = String(category || 'Umumiy').trim() || 'Umumiy';
    const hasCustomCat = cat !== 'Umumiy';
    if (!enabled && !hasCustomCat) return '';
    const obj = {};
    if (hasCustomCat) obj.category = cat;
    if (enabled) {
      obj.delivery = true;
      obj.delivery_amount = amt;
      obj.delivery_car = c;
    }
    return JSON.stringify(obj);
  }

  function parseExpDelivery(exp) {
    if (!exp) return { enabled: false, amount: 0, car: '', category: 'Umumiy' };
    const raw = String(exp.note || '').trim();
    if (raw.startsWith('{')) {
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') {
          return {
            enabled: Boolean(obj.delivery),
            amount: obj.delivery ? Math.max(0, Number(obj.delivery_amount) || 0) : 0,
            car: obj.delivery ? String(obj.delivery_car || '').trim() : '',
            category: String(obj.category || 'Umumiy').trim() || 'Umumiy',
          };
        }
      } catch {}
    }
    return { enabled: false, amount: 0, car: '', category: 'Umumiy' };
  }

  function resolveExpCategory(selEl, customEl) {
    const v = String(selEl?.value || 'Umumiy').trim() || 'Umumiy';
    if (v === 'Boshqalar') {
      return String(customEl?.value || '').trim() || 'Boshqalar';
    }
    return v;
  }

  function applyExpCategoryToForm(cat, selEl, customWrapEl, customEl) {
    if (!selEl) return;
    const val = String(cat || 'Umumiy').trim() || 'Umumiy';
    if (EXP_PRESET_CATS.has(val) && val !== 'Boshqalar') {
      selEl.value = val;
      if (customWrapEl) customWrapEl.hidden = true;
      if (customEl) { customEl.value = ''; customEl.required = false; }
    } else if (val === 'Boshqalar') {
      selEl.value = 'Boshqalar';
      if (customWrapEl) customWrapEl.hidden = false;
      if (customEl) { customEl.value = ''; customEl.required = true; }
    } else {
      selEl.value = 'Boshqalar';
      if (customWrapEl) customWrapEl.hidden = false;
      if (customEl) { customEl.value = val; customEl.required = true; }
    }
  }

  function ordersLocalKey() {
    return `uzdokon_saas_orders_${session?.shop?.id || 'default'}`;
  }

  function loadOrdersLocal() {
    try {
      const r = localStorage.getItem(ordersLocalKey());
      const arr = r ? JSON.parse(r) : [];
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }

  function saveOrdersLocal(list) {
    try { localStorage.setItem(ordersLocalKey(), JSON.stringify(list || [])); } catch {}
  }

  function makeOrderItem(type = 'area') {
    const base = { laborOn: false, laborMode: 'unit', laborUnit: '', laborSqm: '' };
    if (type === 'unit') return { type: 'unit', name: '', qty: '', price: '', ...base };
    if (type === 'kg') return { type: 'kg', name: '', kg: '', price: '', ...base };
    if (type === 'length') return { type: 'length', name: '', len: '', unit: 'm', qty: '', price: '', ...base };
    return { type: 'area', name: '', w: '', h: '', unit: 'sm', qty: '', price: '', unitPrice: '', ...base };
  }

  function calcOrderItem(it) {
    const qty = Math.max(0, Number(it.qty) || 0);
    const price = Math.max(0, Number(it.price) || 0);
    if (it.type === 'unit') {
      return { area: 0, areaOne: 0, kg: 0, lengthM: 0, total: Math.round(qty * price), desc: `${qty} dona × ${formatMoney(price)}` };
    }
    if (it.type === 'kg') {
      const kg = Math.max(0, Number(it.kg) || 0);
      return { area: 0, areaOne: 0, kg, lengthM: 0, total: Math.round(kg * price), desc: `${kg} kg × ${formatMoney(price)}` };
    }
    if (it.type === 'length') {
      const len = Math.max(0, Number(it.len) || 0);
      const u = it.unit === 'sm' ? 'sm' : 'm';
      const lenM = u === 'sm' ? len / 100 : len;
      const totLenM = lenM * qty;
      return { area: 0, areaOne: 0, kg: 0, lengthM: totLenM, total: Math.round(totLenM * price), desc: `${len} ${u} × ${qty} ta (${totLenM.toFixed(2)} m)` };
    }
    // area (yuza): e.g. 50x60 sm × 7 ta => 2.10 m²
    const w = Math.max(0, Number(it.w) || 0);
    const h = Math.max(0, Number(it.h) || 0);
    const u = it.unit === 'm' ? 'm' : 'sm';
    const div = u === 'm' ? 1 : 100;
    const areaOne = (w / div) * (h / div);
    const area = areaOne * qty;
    return { area, areaOne, kg: 0, lengthM: 0, total: Math.round(area * price), desc: `${w}×${h} ${u} × ${qty} ta = ${area.toFixed(2)} m²` };
  }

  function updateOrderBadge() {
    const badge = $('shOrderBadge');
    if (!badge) return;
    const openCnt = (shopData.orders || []).filter((o) => o.status !== 'done' && o.status !== 'cancelled').length;
    badge.textContent = String(openCnt);
    badge.hidden = openCnt === 0;
  }

  const ORD_STATUS_LABEL = {
    new: '🟡 Yangi',
    progress: '🔵 Jarayonda',
    ready: '🟢 Tayyor',
    done: '✅ Yetkazib berildi',
    cancelled: '❌ Bekor qilingan',
  };

  const ORD_WATERMARK = {
    new: 'YANGI',
    progress: 'JARAYONDA',
    ready: 'TAYYOR',
    done: 'YETKAZIB BERILGAN',
    cancelled: 'BEKOR QILINDI',
  };

  function renderOrdersView() {
    const listEl = $('shOrdersList');
    if (!listEl) return;
    updateOrderBadge();
    const all = Array.isArray(shopData.orders) ? shopData.orders : [];
    const q = orderSearch.trim().toLowerCase();
    const filtered = all.filter((o) => {
      if (orderFilter !== 'all' && (o.status || 'new') !== orderFilter) return false;
      if (q) {
        const hay = `${o.customer || ''} ${o.phone || ''} ${o.note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if ($('ordSummarySub')) {
      const openSum = all.filter((o) => o.status !== 'done' && o.status !== 'cancelled').reduce((s, o) => s + Number(o.final_total || 0), 0);
      $('ordSummarySub').textContent = `Jami ${all.length} ta buyurtma · Faol summa: ${formatMoney(openSum)}`;
    }
    if (!filtered.length) {
      listEl.innerHTML = '<article class="card" style="text-align:center;padding:28px;"><div class="muted">Hozircha buyurtmalar yo‘q. "+ Buyurtma yaratish" tugmasini bosing.</div></article>';
      return;
    }
    listEl.innerHTML = filtered.map((o) => {
      const items = Array.isArray(o.items) ? o.items : [];
      const st = o.status || 'new';
      const wmTxt = ORD_WATERMARK[st] || 'YANGI';
      const areaSum = Number(o.total_area || 0);
      const kgSum = items.reduce((s, it) => s + (it.type === 'kg' ? (Number(it.kg) || 0) : 0), 0);
      const subTot = Number(o.subtotal || 0);
      const disc = Number(o.discount || 0);
      const fin = Number(o.final_total || 0);
      const metaParts = [];
      if (areaSum > 0) metaParts.push(`${areaSum.toFixed(2)} m²`);
      if (kgSum > 0) metaParts.push(`${kgSum.toFixed(2)} kg`);
      if (!metaParts.length) metaParts.push(`${items.length} ta band`);
      const isSuper = Boolean(session?.fromSuper);
      const isAdm = isShopAdmin();
      const stageOrder = { new: 0, progress: 1, ready: 2, done: 3 };
      const curRank = stageOrder[st] ?? -1;
      const isDone = st === 'done';
      const isLocked = isDone && !isSuper;
      const disBtn = (targetSt) => {
        if (isSuper) return '';
        if (isDone) return 'disabled';
        if (targetSt in stageOrder && curRank >= 0 && stageOrder[targetSt] < curRank) return 'disabled';
        return '';
      };
      const stBy = (o.status_by && typeof o.status_by === 'object') ? o.status_by : {};
      const trailParts = [];
      if (stBy.progress) trailParts.push(`🔵 Jarayonda: <strong>${escapeHtml(stBy.progress)}</strong>`);
      if (stBy.ready) trailParts.push(`🟢 Tayyor: <strong>${escapeHtml(stBy.ready)}</strong>`);
      if (stBy.done || o.delivered_by) trailParts.push(`✅ Yetkazdi: <strong>${escapeHtml(stBy.done || o.delivered_by)}</strong>`);
      if (stBy.cancelled) trailParts.push(`❌ Bekor qildi: <strong>${escapeHtml(stBy.cancelled)}</strong>`);
      return `
        <article class="ord-card ${st === 'cancelled' ? 'is-cancelled' : (isDone ? 'is-done' : '')}">
          <div class="ord-watermark ${escapeHtml(st)}">${escapeHtml(wmTxt)}</div>
          <div class="ord-card-head">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${o.order_no ? `<span class="badge" style="background:rgba(56,189,248,0.2);color:#7dd3fc;font-weight:900;">#${escapeHtml(o.order_no)}</span>` : ''}
                <strong style="font-size:15.5px;">${escapeHtml(o.customer || 'Mijoz')}</strong>
                <span class="ord-status ${escapeHtml(st)}">${ORD_STATUS_LABEL[st] || ORD_STATUS_LABEL.new}</span>
              </div>
              <div class="muted" style="font-size:12.5px;margin-top:3px;">
                📞 ${escapeHtml(o.phone || '—')} · 📅 ${escapeHtml(o.date || '')}${o.note ? ` · ${escapeHtml(o.note)}` : ''}
              </div>
              <div class="muted" style="font-size:11.8px;margin-top:3px;display:flex;flex-wrap:wrap;gap:8px;">
                <span>👤 Yaratdi: <strong style="color:var(--text);">${escapeHtml(o.user_name || '—')}</strong></span>
                ${trailParts.map((t) => `<span>→ ${t}</span>`).join('')}
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:17px;font-weight:900;color:${isDone ? '#fbbf24' : 'var(--income-l)'};">${formatMoney(fin)}</div>
              ${disc > 0 ? `<div class="muted" style="font-size:11.5px;">Chegirma: −${formatMoney(disc)} (Asl: ${formatMoney(subTot)})</div>` : ''}
            </div>
          </div>
          <div class="ord-card-lines">
            ${items.map((it) => {
              const c = calcOrderItem(it);
              const tIco = it.type === 'unit' ? '📦' : (it.type === 'kg' ? '⚖️' : (it.type === 'length' ? '📏' : '📐'));
              return `<div class="ord-line">
                <span>${tIco} <strong>${escapeHtml(it.name || 'Mahsulot')}</strong> — <span class="muted">${escapeHtml(c.desc)}</span></span>
                <strong>${formatMoney(c.total)}</strong>
              </div>`;
            }).join('')}
            ${o.labor_enabled && Number(o.labor_total) > 0 ? `<div class="ord-line"><span>👷 <strong>Usta haqi</strong></span><strong>${formatMoney(o.labor_total)}</strong></div>` : ''}
            ${o.delivery_enabled && Number(o.delivery_amount) > 0 ? `<div class="ord-line"><span>🚚 <strong>Yetkazib berish</strong></span><strong>${formatMoney(o.delivery_amount)}</strong></div>` : ''}
          </div>
          <div class="ord-card-foot" style="flex-direction:column;align-items:stretch;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="muted" style="font-size:12.5px;font-weight:700;">Jami: <strong style="color:var(--text);">${metaParts.join(' · ')}</strong></span>
              <button type="button" class="btn btn-outline btn-sm" data-ord-edit="${escapeHtml(o.id)}" ${isLocked ? 'disabled' : ''}>${isLocked ? '🔒 Qulflangan' : '✏️ Tahrirlash'}</button>
            </div>
            <div class="ord-actions-split">
              <div class="ord-3d-row">
                <button type="button" class="ord-3d-btn new ${st === 'new' ? 'is-active' : ''}" data-ord-status="${escapeHtml(o.id)}" data-st="new" ${disBtn('new')}>${disBtn('new') ? '🔒 ' : '🟡 '}Yangi</button>
                <button type="button" class="ord-3d-btn progress ${st === 'progress' ? 'is-active' : ''}" data-ord-status="${escapeHtml(o.id)}" data-st="progress" ${disBtn('progress')}>${disBtn('progress') ? '🔒 ' : '🔵 '}Jarayonda</button>
                <button type="button" class="ord-3d-btn ready ${st === 'ready' ? 'is-active' : ''}" data-ord-status="${escapeHtml(o.id)}" data-st="ready" ${disBtn('ready')}>${disBtn('ready') ? '🔒 ' : '🟢 '}Tayyor</button>
                <button type="button" class="ord-3d-btn done ${st === 'done' ? 'is-active' : ''}" data-ord-status="${escapeHtml(o.id)}" data-st="done" ${disBtn('done')}>${disBtn('done') ? '🔒 ' : '✅ '}Yetkazib berildi</button>
                <button type="button" class="ord-3d-btn cancelled ${st === 'cancelled' ? 'is-active' : ''}" data-ord-status="${escapeHtml(o.id)}" data-st="cancelled" ${disBtn('cancelled')}>${disBtn('cancelled') ? '🔒 ' : '❌ '}Bekor qilish</button>
              </div>
              ${(isDone && isAdm) ? `<button type="button" class="ord-3d-btn cancelled ord-3d-revert-btn" data-ord-revert="${escapeHtml(o.id)}">↩️ Bekor qilish</button>` : ''}
            </div>
          </div>
        </article>`;
    }).join('');
  }

  let ordAnimIndex = -1;

  function renderOrderDraftItems() {
    const box = $('ordItemsList');
    if (!box) return;
    if (!ordDraftItems.length) ordDraftItems = [makeOrderItem('area')];
    box.innerHTML = ordDraftItems.map((it, i) => {
      const c = calcOrderItem(it);
      let fieldsHtml = '';
      if (it.type === 'unit') {
        fieldsHtml = `
          <label class="field" style="grid-column:span 2;"><span>Mahsulot nomi</span><input type="text" class="input" data-oi="${i}" data-ok="name" value="${escapeHtml(it.name)}" placeholder="Masalan: Profil, burchak..." required /></label>
          <label class="field"><span>Soni (dona)</span><input type="number" class="input" data-oi="${i}" data-ok="qty" min="0.01" step="any" placeholder="1" value="${it.qty !== '' && it.qty !== undefined && it.qty !== null ? it.qty : ''}" /></label>
          <label class="field"><span>Narxi (1 dona)</span><input type="number" class="input" data-oi="${i}" data-ok="price" min="0" step="any" placeholder="so‘m" value="${Number(it.price) > 0 ? it.price : ''}" /></label>`;
      } else if (it.type === 'kg') {
        fieldsHtml = `
          <label class="field" style="grid-column:span 2;"><span>Mahsulot nomi</span><input type="text" class="input" data-oi="${i}" data-ok="name" value="${escapeHtml(it.name)}" placeholder="Masalan: Temir, sement..." required /></label>
          <label class="field"><span>Og‘irligi (kg)</span><input type="number" class="input" data-oi="${i}" data-ok="kg" min="0.01" step="any" placeholder="1" value="${it.kg !== '' && it.kg !== undefined && it.kg !== null ? it.kg : ''}" /></label>
          <label class="field"><span>Narxi (1 kg)</span><input type="number" class="input" data-oi="${i}" data-ok="price" min="0" step="any" placeholder="so‘m" value="${Number(it.price) > 0 ? it.price : ''}" /></label>`;
      } else if (it.type === 'length') {
        fieldsHtml = `
          <label class="field" style="grid-column:span 2;"><span>Mahsulot nomi</span><input type="text" class="input" data-oi="${i}" data-ok="name" value="${escapeHtml(it.name)}" placeholder="Masalan: Plintus, kabel..." required /></label>
          <label class="field"><span>Uzunligi</span><input type="number" class="input" data-oi="${i}" data-ok="len" min="0.01" step="any" placeholder="1" value="${it.len !== '' && it.len !== undefined && it.len !== null ? it.len : ''}" /></label>
          <label class="field"><span>Birlik</span><select class="input" data-oi="${i}" data-ok="unit"><option value="m" ${it.unit === 'm' ? 'selected' : ''}>m</option><option value="sm" ${it.unit === 'sm' ? 'selected' : ''}>sm</option></select></label>
          <label class="field"><span>Soni (ta)</span><input type="number" class="input" data-oi="${i}" data-ok="qty" min="1" step="any" placeholder="1" value="${it.qty !== '' && it.qty !== undefined && it.qty !== null ? it.qty : ''}" /></label>
          <label class="field"><span>Narxi (1 m)</span><input type="number" class="input" data-oi="${i}" data-ok="price" min="0" step="any" placeholder="so‘m" value="${Number(it.price) > 0 ? it.price : ''}" /></label>`;
      } else {
        const upRaw = it.unitPrice !== undefined ? it.unitPrice : Math.round((Number(it.price) || 0) * c.areaOne);
        const up = Number(upRaw) > 0 ? upRaw : '';
        fieldsHtml = `
          <label class="field" style="grid-column:span 2;"><span>Mahsulot nomi</span><input type="text" class="input" data-oi="${i}" data-ok="name" value="${escapeHtml(it.name)}" placeholder="Masalan: Patalok" required /></label>
          <label class="field"><span>Eni</span><input type="number" class="input" data-oi="${i}" data-ok="w" min="0.01" step="any" placeholder="50" value="${it.w !== '' && it.w !== undefined && it.w !== null ? it.w : ''}" /></label>
          <label class="field"><span>Bo‘yi</span><input type="number" class="input" data-oi="${i}" data-ok="h" min="0.01" step="any" placeholder="60" value="${it.h !== '' && it.h !== undefined && it.h !== null ? it.h : ''}" /></label>
          <label class="field"><span>Birlik</span><select class="input" data-oi="${i}" data-ok="unit"><option value="sm" ${it.unit === 'sm' ? 'selected' : ''}>sm</option><option value="m" ${it.unit === 'm' ? 'selected' : ''}>m</option></select></label>
          <label class="field"><span>Soni (ta)</span><input type="number" class="input" data-oi="${i}" data-ok="qty" min="1" step="any" placeholder="1" value="${it.qty !== '' && it.qty !== undefined && it.qty !== null ? it.qty : ''}" /></label>
          <label class="field"><span>Narxi (1 dona)</span><input type="number" class="input" data-oi="${i}" data-ok="unitPrice" min="0" step="any" placeholder="so‘m" value="${up}" /></label>
          <label class="field"><span>Narxi (1 m²)</span><input type="number" class="input" data-oi="${i}" data-ok="price" min="0" step="any" placeholder="so‘m" value="${Number(it.price) > 0 ? it.price : ''}" /></label>`;
      }
      const itemLab = calcItemLabor(it, c);
      const labHtml = it.type === 'area'
        ? `<div class="form-row">
            <label class="field"><span>Usta haqi (1 dona)</span><input type="number" class="input" data-oi="${i}" data-ok="laborUnit" min="0" step="any" placeholder="so‘m" value="${Number(it.laborUnit) > 0 ? Math.round(Number(it.laborUnit)) : ''}" /></label>
            <label class="field"><span>Usta haqi (1 kv.m)</span><input type="number" class="input" data-oi="${i}" data-ok="laborSqm" min="0" step="any" placeholder="so‘m" value="${Number(it.laborSqm) > 0 ? Math.round(Number(it.laborSqm)) : ''}" /></label>
          </div>`
        : `<label class="field"><span>Usta haqi (${it.type === 'kg' ? '1 kg' : (it.type === 'length' ? '1 m' : '1 dona')})</span><input type="number" class="input" data-oi="${i}" data-ok="laborUnit" min="0" step="any" placeholder="so‘m" value="${Number(it.laborUnit) > 0 ? Math.round(Number(it.laborUnit)) : ''}" /></label>`;
      const displayNo = ordDraftItems.length - i;
      const isNewCard = i === ordAnimIndex;
      return `
        <div class="ord-item-card ord-theme-${(displayNo - 1) % 6} ${isNewCard ? 'is-entering is-pulse' : ''}">
          <div class="ord-item-top">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="ord-item-num ${isNewCard ? 'is-bump' : ''}">#${displayNo}</span>
              <div class="ord-type-tabs">
                <button type="button" class="ord-type-btn ${it.type === 'unit' ? 'active' : ''}" data-oi-type="${i}" data-type="unit">Dona</button>
                <button type="button" class="ord-type-btn ${it.type === 'length' ? 'active' : ''}" data-oi-type="${i}" data-type="length">O‘lcham (m/sm)</button>
                <button type="button" class="ord-type-btn ${it.type === 'area' ? 'active' : ''}" data-oi-type="${i}" data-type="area">Yuza (m²)</button>
                <button type="button" class="ord-type-btn ${it.type === 'kg' ? 'active' : ''}" data-oi-type="${i}" data-type="kg">Kg</button>
              </div>
            </div>
            ${ordDraftItems.length > 1 ? `<button type="button" class="btn btn-danger btn-sm" data-oi-del="${i}" style="padding:4px 9px;">×</button>` : ''}
          </div>
          <div class="ord-item-fields">${fieldsHtml}</div>
          <label class="deliv-toggle" style="padding:6px 10px;font-size:12.5px;">
            <input type="checkbox" data-oi-labor-chk="${i}" ${it.laborOn ? 'checked' : ''} style="width:16px;height:16px;" />
            <span>👷 Usta haqi</span>
            <strong id="ordItemLab_${i}" style="margin-left:auto;color:#fbbf24;">${it.laborOn && itemLab > 0 ? formatMoney(itemLab) : ''}</strong>
          </label>
          <div class="deliv-box" id="ordItemLabBox_${i}" style="padding:8px 10px;" ${it.laborOn ? '' : 'hidden'}>
            ${labHtml}
          </div>
          <div class="ord-item-sub">
            <span class="muted" id="ordItemDesc_${i}">${escapeHtml(c.desc)}</span>
            <strong id="ordItemTot_${i}" style="color:var(--income-l);">${formatMoney(c.total)}</strong>
          </div>
        </div>`;
    }).join('');
    ordAnimIndex = -1;
    updateOrderDraftTotals('calc');
  }

  function updateOrderDraftTotals(source = 'calc') {
    if (ordSyncLock) return;
    ordSyncLock = true;
    try {
      let itemsSub = 0;
      let area = 0;
      let kgTot = 0;
      let laborTotal = 0;
      ordDraftItems.forEach((it, i) => {
        const c = calcOrderItem(it);
        const itemLab = calcItemLabor(it, c);
        itemsSub += c.total;
        area += c.area;
        kgTot += c.kg;
        laborTotal += itemLab;
        const dEl = $(`ordItemDesc_${i}`);
        const tEl = $(`ordItemTot_${i}`);
        const lEl = $(`ordItemLab_${i}`);
        if (dEl) dEl.textContent = c.desc;
        if (tEl) tEl.textContent = formatMoney(c.total);
        if (lEl) lEl.textContent = (it.laborOn && itemLab > 0) ? formatMoney(itemLab) : '';
      });

      // Yetkazib berish
      const delivOn = Boolean($('ordDelivChk')?.checked);
      const delivAmt = delivOn ? Math.max(0, Number($('ordDelivAmt')?.value) || 0) : 0;

      // One combined Jami usta haqi & Yetkazib berish row in the bottom summary
      if ($('ordItemsSubTotal')) $('ordItemsSubTotal').textContent = formatMoney(itemsSub);
      if ($('ordLaborSummaryRow')) $('ordLaborSummaryRow').hidden = laborTotal <= 0;
      if ($('ordLaborSummaryAmt')) $('ordLaborSummaryAmt').textContent = formatMoney(laborTotal);
      if ($('ordDelivSummaryRow')) $('ordDelivSummaryRow').hidden = delivAmt <= 0;
      if ($('ordDelivSummaryAmt')) $('ordDelivSummaryAmt').textContent = formatMoney(delivAmt);

      const extra = delivAmt + laborTotal;
      if ($('ordNoDiscNote')) $('ordNoDiscNote').hidden = extra <= 0;

      const sub = itemsSub + extra;
      if ($('ordTotalArea')) {
        const parts = [];
        if (area > 0 || kgTot === 0) parts.push(`${area.toFixed(2)} m²`);
        if (kgTot > 0) parts.push(`${kgTot.toFixed(2)} kg`);
        $('ordTotalArea').textContent = parts.join(' · ');
      }
      if ($('ordSubTotal')) $('ordSubTotal').textContent = formatMoney(sub);

      const discIn = $('ordDiscount');
      const finIn = $('ordFinalSum');
      if (!discIn || !finIn) return;
      if (source === 'final') {
        const finVal = Number(finIn.value);
        const fin = Math.max(extra, Math.min(sub, Number.isFinite(finVal) ? finVal : sub));
        discIn.value = Math.round(Math.max(0, Math.min(itemsSub, sub - fin)));
      } else {
        const disc = Math.max(0, Math.min(itemsSub, Number(discIn.value) || 0));
        if (source === 'calc' && (Number(discIn.value) || 0) > itemsSub) {
          discIn.value = Math.round(disc);
        }
        finIn.value = Math.round(Math.max(extra, (itemsSub - disc) + extra));
      }
    } finally {
      ordSyncLock = false;
    }
  }

  function setOrderModalStep(step) {
    const isSave = step === 'save';
    if ($('ordEditBody')) $('ordEditBody').hidden = isSave;
    if ($('ordStep1Foot')) $('ordStep1Foot').hidden = isSave;
    if ($('ordSaveStep')) $('ordSaveStep').hidden = !isSave;
    if (isSave) {
      updateOrderDraftTotals('calc');
      if (document.activeElement && document.activeElement.blur) {
        try { document.activeElement.blur(); } catch {}
      }
    }
  }

  function resetOrderFormToBlank() {
    $('ordId').value = '';
    editingOrderStatus = 'new';
    editingOrderNo = getNextOrderNo();
    $('ordModalTitle').textContent = `📋 Buyurtma yaratish — #${editingOrderNo}`;
    $('ordCustomer').value = '';
    $('ordPhone').value = '';
    $('ordNote').value = '';
    $('ordDiscount').value = 0;
    if ($('ordDelivChk')) $('ordDelivChk').checked = false;
    if ($('ordDelivBox')) $('ordDelivBox').hidden = true;
    if ($('ordDelivAmt')) $('ordDelivAmt').value = '';
    ordDraftItems = [makeOrderItem('area')];
    renderOrderDraftItems();
    setOrderModalStep('edit');
  }

  function openOrderModal(existingOrder = null) {
    if (!$('orderModal')) return;
    if (!existingOrder) {
      resetOrderFormToBlank();
      $('orderModal').hidden = false;
      return;
    }
    $('ordId').value = existingOrder.id;
    editingOrderNo = Number(existingOrder.order_no) || getNextOrderNo();
    $('ordModalTitle').textContent = `✏️ Buyurtma #${editingOrderNo} tahrirlash`;
    $('ordCustomer').value = existingOrder.customer || '';
    $('ordPhone').value = existingOrder.phone || '';
    editingOrderStatus = existingOrder.status || 'new';
    $('ordNote').value = existingOrder.note || '';
    $('ordDiscount').value = Math.round(Number(existingOrder.discount) || 0);

    // Yetkazib berish checkbox
    const delivOn = Boolean(existingOrder.delivery_enabled);
    if ($('ordDelivChk')) $('ordDelivChk').checked = delivOn;
    if ($('ordDelivBox')) $('ordDelivBox').hidden = !delivOn;
    if ($('ordDelivAmt')) $('ordDelivAmt').value = delivOn && Number(existingOrder.delivery_amount) > 0 ? Math.round(Number(existingOrder.delivery_amount)) : '';

    ordDraftItems = (Array.isArray(existingOrder.items) && existingOrder.items.length)
      ? JSON.parse(JSON.stringify(existingOrder.items)).map((it) => ({ laborOn: false, laborMode: 'unit', laborUnit: 0, laborSqm: 0, ...it }))
      : [makeOrderItem('area')];
    renderOrderDraftItems();
    setOrderModalStep('edit');
    $('orderModal').hidden = false;
  }

  function loadSession() {
    try {
      const r = localStorage.getItem(SESSION_KEY);
      return r ? JSON.parse(r) : null;
    } catch { return null; }
  }

  function saveSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function toast(msg, isErr = false) {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = `toast ${isErr ? 'err' : ''}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  function openTelegramBot(token) {
    if (!botUsername || !token) return;
    const tgUrl = `tg://resolve?domain=${encodeURIComponent(botUsername)}&start=${encodeURIComponent(token)}`;
    const webUrl = `https://t.me/${encodeURIComponent(botUsername)}?start=${encodeURIComponent(token)}`;
    let appOpened = false;
    const markOpened = () => {
      appOpened = true;
      cleanup();
    };
    const cleanup = () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', markOpened);
      window.removeEventListener('blur', markOpened);
      clearTimeout(timer);
    };
    const onVis = () => { if (document.hidden) markOpened(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', markOpened);
    window.addEventListener('blur', markOpened);
    const timer = setTimeout(() => {
      cleanup();
      if (!appOpened) {
        const w = window.open(webUrl, '_blank', 'noopener');
        if (!w) window.location.href = webUrl;
      }
    }, 1200);
    window.location.href = tgUrl;
  }

  function askIconConfirm() {
    return new Promise((resolve) => {
      const modal = $('iconConfirmModal');
      const yesBtn = $('iconConfirmYes');
      const noBtn = $('iconConfirmNo');
      if (!modal || !yesBtn || !noBtn) { resolve(false); return; }
      const done = (val) => {
        modal.hidden = true;
        yesBtn.removeEventListener('click', onYes);
        noBtn.removeEventListener('click', onNo);
        modal.removeEventListener('click', onBg);
        resolve(val);
      };
      const onYes = () => done(true);
      const onNo = () => done(false);
      const onBg = (e) => { if (e.target === modal) done(false); };
      yesBtn.addEventListener('click', onYes);
      noBtn.addEventListener('click', onNo);
      modal.addEventListener('click', onBg);
      modal.hidden = false;
    });
  }

  function stopTgPoll() {
    if (pendingTgPoll) {
      clearInterval(pendingTgPoll);
      pendingTgPoll = null;
    }
  }

  // ============ KASSA MUSIQASI (CASH REGISTER SOUND FOR OWNER) ============
  const SOUND_KEY = 'uzdokon_kassa_sound_on';
  let kassaSoundOn = localStorage.getItem(SOUND_KEY) !== '0';
  let audioCtx = null;
  let kassaAudio = null;
  let kassaAudioUnlocked = false;
  let ownerSalesTimer = null;
  let knownReceiptKeys = null;
  let isCheckingNewSales = false;

  function getKassaAudio() {
    if (kassaAudio) return kassaAudio;
    try {
      kassaAudio = new Audio('./kassa.mp3?v=20261230_10');
      kassaAudio.preload = 'auto';
      kassaAudio.volume = 1;
      return kassaAudio;
    } catch { return null; }
  }

  function ensureAudioCtx() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch {}
    if (!kassaAudioUnlocked) {
      const a = getKassaAudio();
      if (a) {
        kassaAudioUnlocked = true;
        try {
          a.load();
        } catch {}
      }
    }
    return audioCtx;
  }

  function playSynthCashSound() {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const bufLen = Math.floor(ctx.sampleRate * 0.055);
      const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufLen; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufLen * 0.25));
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.18, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      noise.connect(nGain).connect(ctx.destination);
      noise.start(now);

      const bell = (freq, start, dur, vol) => {
        const osc = ctx.createOscillator();
        const over = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        over.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        over.frequency.setValueAtTime(freq * 2.02, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(vol, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0008, start + dur);
        osc.connect(gain);
        over.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        over.start(start);
        osc.stop(start + dur);
        over.stop(start + dur);
      };
      bell(1568, now + 0.05, 0.45, 0.22);
      bell(2093, now + 0.16, 0.72, 0.28);
      bell(2637, now + 0.24, 0.85, 0.18);
    } catch {}
  }

  function playCashRegisterSound() {
    if (!kassaSoundOn) return;
    const a = getKassaAudio();
    if (a) {
      try {
        a.pause();
        a.currentTime = 0;
        const p = a.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => playSynthCashSound());
        }
        return;
      } catch {
        playSynthCashSound();
        return;
      }
    }
    playSynthCashSound();
  }

  function updateSoundBtn() {
    const btn = $('shSoundBtn');
    if (btn) {
      btn.textContent = kassaSoundOn ? '🔔' : '🔇';
      btn.title = kassaSoundOn ? 'Kassa ovozi yoqilgan (bosib o‘chirish)' : 'Kassa ovozi o‘chirilgan (bosib yoqish)';
      btn.hidden = !session || session.mode !== 'shop' || !isShopAdmin();
    }
    const sBtn = $('setSoundToggleBtn');
    if (sBtn) {
      sBtn.textContent = kassaSoundOn ? '🔔 Yoqilgan' : '🔇 O‘chirilgan';
      sBtn.className = kassaSoundOn ? 'btn btn-income btn-sm' : 'btn btn-danger btn-sm';
    }
  }

  function toggleKassaSound() {
    kassaSoundOn = !kassaSoundOn;
    localStorage.setItem(SOUND_KEY, kassaSoundOn ? '1' : '0');
    updateSoundBtn();
    if (kassaSoundOn) {
      playCashRegisterSound();
      toast('🔔 Kassa ovozi yoqildi!');
    } else {
      toast('🔇 Kassa ovozi o‘chirildi');
    }
  }

  function stopOwnerSalesWatcher() {
    if (ownerSalesTimer) {
      clearInterval(ownerSalesTimer);
      ownerSalesTimer = null;
    }
    knownReceiptKeys = null;
  }

  async function checkOwnerNewSales() {
    if (isCheckingNewSales || !session || session.mode !== 'shop' || !session.shop || !isShopAdmin()) return;
    isCheckingNewSales = true;
    try {
      const sid = encodeURIComponent(session.shop.id);
      const rows = await sbFetch(`saas_income?select=id,receipt_no,total,seller_name,customer,method&shop_id=eq.${sid}&order=created_at.desc&limit=15`);
      if (!Array.isArray(rows)) return;
      const valid = rows.filter((x) => x.method !== 'debt_paid' && x.method !== 'returned');
      const keys = new Set(valid.map((x) => x.receipt_no || x.id));
      if (knownReceiptKeys === null) {
        knownReceiptKeys = keys;
        return;
      }
      const newKeys = [];
      for (const k of keys) {
        if (!knownReceiptKeys.has(k)) newKeys.push(k);
      }
      knownReceiptKeys = new Set([...knownReceiptKeys, ...keys]);
      if (newKeys.length > 0) {
        const firstKey = newKeys[0];
        const matching = valid.filter((x) => (x.receipt_no || x.id) === firstKey);
        const sum = matching.reduce((s, x) => s + Number(x.total || 0), 0);
        const seller = matching[0]?.seller_name || 'Sotuvchi';
        playCashRegisterSound();
        toast(`💰 Yangi savdo! ${seller}: ${formatMoney(sum)}`);
        await loadShopData();
      }
    } catch {
      // ignore transient network errors
    } finally {
      isCheckingNewSales = false;
    }
  }

  function startOwnerSalesWatcher() {
    stopOwnerSalesWatcher();
    updateSoundBtn();
    if (!session || session.mode !== 'shop' || !isShopAdmin()) return;
    checkOwnerNewSales();
    ownerSalesTimer = setInterval(checkOwnerNewSales, 8000);
  }

  function setAuthTab(tab) {
    stopTgPoll();
    document.querySelectorAll('.auth-tab').forEach((b) => b.classList.toggle('active', b.dataset.atab === tab));
    $('shopLoginForm').hidden = tab !== 'login';
    $('registerWrap').hidden = tab !== 'register';
    if ($('forgotWrap')) $('forgotWrap').hidden = tab !== 'forgot';
    ['loginErr', 'regErr1', 'regErr2', 'forgotErr1', 'forgotErr2'].forEach((id) => { if ($(id)) $(id).textContent = ''; });
  }

  function showShell(which) {
    $('authScreen').hidden = which !== 'auth';
    $('superShell').hidden = which !== 'super';
    $('shopShell').hidden = which !== 'shop';
  }

  // ============ 1. SUPER-ADMIN ============
  async function loadSuperShops() {
    let totalAllIncome = 0;
    try {
      const [rows, incRows] = await Promise.all([
        sbFetch('saas_shops?select=id,code,name,owner_name,owner_login,phone,active,expires_at,low_stock_limit,created_at&order=created_at.desc'),
        sbFetch('saas_income?select=total,method'),
      ]);
      superShops = Array.isArray(rows) ? rows : [];
      if (Array.isArray(incRows)) {
        totalAllIncome = incRows
          .filter((x) => x.method !== 'debt_paid')
          .reduce((s, x) => s + Number(x.total || 0), 0);
      }
    } catch (e) {
      toast(`Xatolik: ${e.message}`, true);
      superShops = [];
    }
    const active = superShops.filter((s) => s.active).length;
    $('supTotalShops').textContent = superShops.length;
    $('supActiveShops').textContent = active;
    $('supBlockedShops').textContent = superShops.length - active;
    if ($('supTotalIncome')) $('supTotalIncome').textContent = formatMoney(totalAllIncome);

    const body = $('superShopsBody');
    if (!superShops.length) {
      body.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:24px;">Hali magazinlar ro‘yxatdan o‘tmagan</td></tr>';
      return;
    }

    body.innerHTML = superShops.map((s) => {
      const expired = s.expires_at && s.expires_at < todayISO();
      return `
        <tr>
          <td><strong>${escapeHtml(s.name)}</strong></td>
          <td><code>${escapeHtml(s.code)}</code></td>
          <td>${escapeHtml(s.owner_name)}<div class="muted">${escapeHtml(s.owner_login)}</div></td>
          <td>${escapeHtml(s.phone || '—')}</td>
          <td><span class="badge ${expired ? 'bad' : 'ok'}">${escapeHtml(s.expires_at || 'Cheksiz')}</span></td>
          <td><span class="badge ${s.active ? 'ok' : 'bad'}">${s.active ? 'Faol' : 'Bloklangan'}</span></td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" data-sup-open="${escapeHtml(s.id)}">👁 Kirish</button>
              <button type="button" class="btn btn-income btn-sm" data-sup-ext="${escapeHtml(s.id)}">+30 kun</button>
              <button type="button" class="btn btn-outline btn-sm" data-sup-tog="${escapeHtml(s.id)}" data-act="${s.active ? '1' : '0'}">${s.active ? 'Bloklash' : 'Ochish'}</button>
              <button type="button" class="btn btn-danger btn-sm" data-sup-del="${escapeHtml(s.id)}">O‘chirish</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // ============ 2. SHOP DATA & OFFLINE QUEUE (STRICTLY ISOLATED BY shop_id) ============
  function shopCacheKey() { return `uzdokon_cache_${session?.shop?.id || 'none'}`; }
  function shopQueueKey() { return `uzdokon_queue_${session?.shop?.id || 'none'}`; }

  function loadQueue() {
    try {
      const r = localStorage.getItem(shopQueueKey());
      return r ? JSON.parse(r) : [];
    } catch { return []; }
  }
  function saveQueue(q) {
    try { localStorage.setItem(shopQueueKey(), JSON.stringify(q)); } catch {}
    updateSyncBtnBadge();
  }
  function updateSyncBtnBadge() {
    const btn = $('shSyncBtn');
    if (!btn) return;
    const n = loadQueue().length;
    btn.textContent = n > 0 ? `🔄 Yangilash (${n})` : '🔄 Yangilash';
  }
  function receiptCfgKey() { return `uzdokon_receipt_cfg_${session?.shop?.id || 'none'}`; }

  function loadReceiptCfg() {
    const def = {
      name: session?.shop?.name || 'MAGAZIN',
      logo: '',
      phones: session?.shop?.phone ? [session.shop.phone] : [],
    };
    const remote = session?.shop?.receipt_cfg;
    if (remote && typeof remote === 'object' && (remote.name || remote.logo || (Array.isArray(remote.phones) && remote.phones.length))) {
      return {
        name: typeof remote.name === 'string' && remote.name.trim() ? remote.name.trim() : def.name,
        logo: typeof remote.logo === 'string' ? remote.logo : '',
        phones: Array.isArray(remote.phones) ? remote.phones.map((p) => String(p || '').trim()).filter(Boolean) : def.phones,
      };
    }
    try {
      const r = localStorage.getItem(receiptCfgKey());
      if (!r) return def;
      const parsed = JSON.parse(r);
      return {
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : def.name,
        logo: typeof parsed.logo === 'string' ? parsed.logo : '',
        phones: Array.isArray(parsed.phones) ? parsed.phones.map((p) => String(p || '').trim()).filter(Boolean) : def.phones,
      };
    } catch { return def; }
  }

  async function saveReceiptCfg(cfg) {
    try { localStorage.setItem(receiptCfgKey(), JSON.stringify(cfg)); } catch {}
    if (!session?.shop?.id) return false;
    session.shop = { ...session.shop, receipt_cfg: cfg };
    saveSession(session);
    try {
      await sbFetch(`saas_shops?id=eq.${encodeURIComponent(session.shop.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ receipt_cfg: cfg }),
      });
      return true;
    } catch {
      return false;
    }
  }

  function getReceiptHeaderHtml() {
    const cfg = loadReceiptCfg();
    const logoHtml = cfg.logo
      ? `<div style="text-align:center;margin-bottom:6px;"><img src="${cfg.logo}" alt="Logo" style="max-width:72px;max-height:72px;object-fit:contain;border-radius:8px;" /></div>`
      : '';
    const nameHtml = `<div style="text-align:center;font-weight:900;font-size:15px;">${escapeHtml(cfg.name.toUpperCase())}</div>`;
    const phonesHtml = cfg.phones.length
      ? cfg.phones.map((p) => `<div style="text-align:center;font-size:11.5px;color:#334155;">${escapeHtml(p)}</div>`).join('')
      : '';
    return logoHtml + nameHtml + phonesHtml;
  }

  function renderReceiptPhoneInputs(phones) {
    const list = $('rcpPhonesList');
    if (!list) return;
    const rows = Array.isArray(phones) && phones.length ? phones : [''];
    list.innerHTML = rows.map((p, idx) => `
      <div class="rcp-phone-row">
        <input type="tel" class="input rcp-phone-in" value="${escapeHtml(p)}" placeholder="+998 __-___-__-__" maxlength="17" data-rp-idx="${idx}" />
        <button type="button" class="btn btn-danger btn-sm" data-rp-del="${idx}" title="O‘chirish" style="padding:8px 11px;">×</button>
      </div>
    `).join('');
  }

  let draftReceiptLogo = '';
  function renderReceiptSettings() {
    const cfg = loadReceiptCfg();
    draftReceiptLogo = cfg.logo || '';
    if ($('rcpSetName')) $('rcpSetName').value = cfg.name || '';
    if ($('rcpLogoPreview')) {
      $('rcpLogoPreview').src = draftReceiptLogo || '';
      $('rcpLogoPreview').hidden = !draftReceiptLogo;
    }
    if ($('rcpLogoDelBtn')) $('rcpLogoDelBtn').hidden = !draftReceiptLogo;
    renderReceiptPhoneInputs(cfg.phones);
  }

  function saveShopCache() {
    try { localStorage.setItem(shopCacheKey(), JSON.stringify(shopData)); } catch {}
  }
  function loadShopCache() {
    try {
      const r = localStorage.getItem(shopCacheKey());
      if (r) shopData = JSON.parse(r);
    } catch {}
  }

  let isFlushingQueue = false;
  async function flushOfflineQueue() {
    if (isFlushingQueue || !session || session.mode !== 'shop' || !session.shop) return 0;
    const q = loadQueue();
    if (!q.length) return 0;
    isFlushingQueue = true;
    let synced = 0;
    const remaining = [];
    try {
      for (const entry of q) {
        try {
          if (Array.isArray(entry.stockUpdates)) {
            for (const su of entry.stockUpdates) {
              await sbFetch(`saas_products?id=eq.${encodeURIComponent(su.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ stock: su.stock }),
              });
            }
          }
          if (Array.isArray(entry.incomeRows)) {
            for (const row of entry.incomeRows) {
              await sbFetch('saas_income', {
                method: 'POST',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify(row),
              });
            }
          }
          if (entry.debtRow) {
            await sbFetch('saas_debts', {
              method: 'POST',
              headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(entry.debtRow),
            });
          }
          synced += 1;
        } catch {
          remaining.push(entry);
        }
      }
      saveQueue(remaining);
      if (synced > 0) {
        toast(`✅ ${synced} ta oflayn savdo bulutga yuborildi!`);
      }
    } finally {
      isFlushingQueue = false;
    }
    return synced;
  }

  async function loadShopData() {
    if (!session || session.mode !== 'shop' || !session.shop) return;
    await flushOfflineQueue();
    const sid = encodeURIComponent(session.shop.id);
    try {
      const [staff, products, income, expenses, debts] = await Promise.all([
        sbFetch(`saas_staff?select=id,shop_id,name,role,active,created_at&shop_id=eq.${sid}&order=created_at.asc`),
        sbFetch(`saas_products?shop_id=eq.${sid}&order=id.asc`),
        sbFetch(`saas_income?shop_id=eq.${sid}&order=created_at.desc&limit=500`),
        sbFetch(`saas_expenses?shop_id=eq.${sid}&order=created_at.desc&limit=500`),
        sbFetch(`saas_debts?shop_id=eq.${sid}&order=created_at.desc&limit=500`),
      ]);
      shopData = {
        staff: Array.isArray(staff) ? staff : [],
        products: Array.isArray(products) ? products : [],
        income: Array.isArray(income) ? income : [],
        expenses: Array.isArray(expenses) ? expenses : [],
        debts: Array.isArray(debts) ? debts : [],
        orders: loadOrdersLocal(),
      };
      // Try syncing orders from Supabase if saas_orders table exists
      try {
        const oRows = await sbFetch(`saas_orders?shop_id=eq.${sid}&order=created_at.desc&limit=300`);
        if (Array.isArray(oRows)) {
          shopData.orders = oRows;
          saveOrdersLocal(oRows);
        }
      } catch {
        // Table optional — falls back cleanly to localStorage
      }
      updateOrderBadge();
      // Sync shared receipt settings (logo, name, phones) across all devices
      try {
        const sRows = await sbFetch(`saas_shops?select=name,phone,low_stock_limit,receipt_cfg&id=eq.${sid}&limit=1`);
        if (Array.isArray(sRows) && sRows[0]) {
          session.shop = { ...session.shop, ...sRows[0] };
          saveSession(session);
          if (sRows[0].receipt_cfg && typeof sRows[0].receipt_cfg === 'object') {
            try { localStorage.setItem(receiptCfgKey(), JSON.stringify(sRows[0].receipt_cfg)); } catch {}
          }
        }
      } catch {
        // Column may not exist yet before running supabase-receipt-cfg.sql
      }
      saveShopCache();
    } catch (e) {
      loadShopCache();
      toast('Internet yo‘q — saqlangan oflayn ma’lumotlar ochildi', true);
    }
    updateSyncBtnBadge();
    renderShopActive();
  }

  function isShopAdmin() {
    return session?.user?.role === 'admin';
  }

  function applyShopPermissions() {
    const adm = isShopAdmin();
    const isSupInspect = Boolean(session?.fromSuper);
    $('shBrandName').textContent = (session?.shop?.name || 'MAGAZIN').toUpperCase();
    $('shBrandCode').textContent = `Kod: ${session?.shop?.code || ''}`;
    $('shUserIco').textContent = isSupInspect ? '👑' : (adm ? '🏪' : '🧑‍💼');
    $('shUserName').textContent = session?.user?.name || '';
    $('shUserRole').textContent = isSupInspect ? 'Super-Admin · Orqaga ↩' : `${adm ? 'Magazin egasi' : 'Sotuvchi'} · Chiqish ↪`;

    ['shNavDash', 'shNavBuy', 'shNavStaff', 'shNavSettings', 'dExpCard', 'dProfCard', 'rExpCard', 'rProfCard', 'rExpDetailCard', 'shStockAdminWrap', 'rSellerSummaryCard'].forEach((id) => {
      if ($(id)) $(id).hidden = !adm;
    });
    if ($('shNavReports')) {
      $('shNavReports').innerHTML = adm ? '📊 Hisobot' : '📊 Mening hisobotim';
    }
    if ($('rIncLbl')) $('rIncLbl').textContent = adm ? 'Jami kirim' : 'Mening savdom';
    if ($('rDebtLbl')) $('rDebtLbl').textContent = adm ? 'Ochiq nasiya' : 'Men yechgan nasiyalar';
    if ($('rDetailTitle')) {
      $('rDetailTitle').textContent = adm
        ? 'Sotuvchilar bo‘yicha batafsil (1 mijoz = 1 bo‘lak)'
        : 'Mening sotuvlarim va yechgan nasiyalarim';
    }
    const startView = adm ? 'dash' : 'sell';
    if (!adm && ['dash', 'buy', 'staff', 'settings'].includes(activeView)) {
      activeView = startView;
    }
    switchShopView(activeView || startView, true);
  }

  function switchShopView(view, skipRender = false) {
    if (['dash', 'buy', 'staff', 'settings'].includes(view) && !isShopAdmin()) {
      toast('Bu bo‘lim faqat magazin egasi uchun!', true);
      return;
    }
    activeView = view;
    document.querySelectorAll('#shopShell .view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    document.querySelectorAll('#shopShell .nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    const adm = isShopAdmin();
    const titles = {
      dash: ['Bosh sahifa', 'Bugungi savdo va ombor'],
      sell: ['Kirim (Sotuv)', 'Mahsulotlarni tanlab savatga to‘plang'],
      buy: ['Chiqim (Xarid)', 'Sotib olingan tovar, xomashyo va yetkazib berish'],
      orders: ['Buyurtmalar', 'Dona, o‘lcham (m/sm) va yuza (m²) bo‘yicha buyurtmalar'],
      stock: ['Ombor', adm ? 'Mahsulot qo‘shish va ombor qoldig‘i' : 'Tayyor mahsulotlar qoldig‘i'],
      debts: ['Nasiya', 'Ochiq qarzi bor mijozlar (yechish)'],
      reports: [adm ? 'Hisobot' : 'Mening hisobotim', adm ? 'Kirim, chiqim, sof foyda va sotuvchilar' : 'O‘zingizning sotuvlaringiz va yechgan nasiyalaringiz'],
      staff: ['Xodimlar', 'Sotuvchilar va parollar (min 8 belgi)'],
      settings: ['Sozlash', 'Magazin, admin kirish va eksport sozlamalari'],
    };
    const [t, s] = titles[view] || ['Bosh sahifa', ''];
    $('shTitle').textContent = t;
    $('shSub').textContent = s;
    if (!skipRender) renderShopActive();
  }

  function groupByReceipt(items) {
    const map = new Map();
    items.forEach((x) => {
      // Skip legacy separate debt_paid rows so debt settlement stays in-place & doesn't double-count
      if (x.method === 'debt_paid') return;
      const k = x.receipt_no || x.id;
      if (!map.has(k)) {
        map.set(k, {
          key: k,
          date: x.date,
          soldAt: x.sold_at || x.created_at || '',
          customer: x.customer || '',
          phone: x.phone || '',
          sellerName: x.seller_name || '',
          method: x.method || 'cash',
          note: x.note || '',
          items: [],
          total: 0,
          paidSum: 0,
          debtSum: 0,
        });
      }
      const g = map.get(k);
      g.items.push(x);
      g.total += Number(x.total) || 0;
      g.paidSum += Number(x.paid_amount) || 0;
      g.debtSum += Number(x.debt_amount) || 0;
      if (!g.note && x.note) g.note = x.note;
    });
    const dMap = new Map();
    shopData.debts.forEach((d) => { if (d.receipt_no) dMap.set(d.receipt_no, d); });
    return Array.from(map.values()).map((g) => {
      const d = dMap.get(g.key);
      if (d) {
        g.paid = Number(d.paid) || 0;
        g.debt = Number(d.remaining) || 0;
        g.payments = Array.isArray(d.payments) ? d.payments : [];
        const lastPay = g.debt <= 0 && g.payments.length ? g.payments[g.payments.length - 1] : null;
        g.settledBy = lastPay ? (lastPay.by || '') : '';
        g.settledAmount = lastPay ? Number(lastPay.amount || g.paid || 0) : 0;
      } else {
        g.paid = g.paidSum || g.total;
        g.debt = g.debtSum || 0;
        g.payments = [];
        g.settledBy = '';
        g.settledAmount = 0;
      }
      return g;
    });
  }

  function renderShopActive() {
    const returnedRcps = new Set(shopData.income.filter((x) => x.method === 'returned' && x.receipt_no).map((x) => x.receipt_no));
    const openDebts = shopData.debts.filter((d) => Number(d.remaining) > 0 && !returnedRcps.has(d.receipt_no));
    const badge = $('shDebtBadge');
    badge.textContent = openDebts.length;
    badge.hidden = openDebts.length === 0;

    if (activeView === 'dash') {
      const today = todayISO();
      const weekStart = addDaysISO(-6);
      const monthStart = `${today.slice(0, 7)}-01`;
      const yearStart = `${today.slice(0, 4)}-01-01`;
      const inDashRange = (dStr) => {
        if (!dStr) return false;
        if (dashRange === 'today') return dStr === today;
        if (dashRange === 'week') return dStr >= weekStart && dStr <= today;
        if (dashRange === 'month') return dStr >= monthStart && dStr <= today;
        if (dashRange === 'year') return dStr >= yearStart && dStr <= today;
        return true;
      };
      const rangeTitle = dashRange === 'today' ? 'Bugungi' : dashRange === 'week' ? '1 haftalik' : dashRange === 'month' ? 'Oylik' : 'Yillik';
      if ($('dIncLbl')) $('dIncLbl').textContent = `${rangeTitle} kirim`;
      if ($('dExpLbl')) $('dExpLbl').textContent = `${rangeTitle} chiqim`;

      const tInc = shopData.income.filter((x) => inDashRange(x.date) && x.method !== 'debt_paid' && x.method !== 'returned').reduce((s, x) => s + Number(x.total || 0), 0);
      const tExp = shopData.expenses.filter((x) => inDashRange(x.date)).reduce((s, x) => s + Number(x.total || 0), 0);
      const unitMap = new Map();
      shopData.products.forEach((p) => {
        const u = String(p.unit || 'dona').trim() || 'dona';
        const val = Number(p.stock) || 0;
        unitMap.set(u, Number(((unitMap.get(u) || 0) + val).toFixed(3)));
      });
      const stockParts = Array.from(unitMap.entries())
        .filter(([, v]) => v !== 0)
        .map(([u, v]) => `${v} ${escapeHtml(u)}`);
      $('dInc').textContent = formatMoney(tInc);
      $('dExp').textContent = formatMoney(tExp);
      $('dProf').textContent = formatMoney(tInc - tExp);
      $('dStock').innerHTML = stockParts.length
        ? stockParts.join(' <span style="opacity:0.5;">·</span> ')
        : '0 dona';
      $('dStock').style.fontSize = stockParts.length > 1 ? '17px' : '';
      $('dStock').style.lineHeight = stockParts.length > 1 ? '1.35' : '';

      const groups = groupByReceipt(shopData.income).filter((g) => inDashRange(g.date)).slice(0, 20);
      $('dRecentBody').innerHTML = groups.length
        ? groups.map((g) => {
            const isRet = g.method === 'returned';
            const isSettled = !isRet && g.debt <= 0 && Boolean(g.settledBy);
            const discHtml = g.note ? `<div class="muted" style="color:var(--gold);font-size:11px;">${escapeHtml(g.note)}</div>` : '';
            const partHtml = !isRet && g.debt > 0 && Array.isArray(g.payments) && g.payments.length
              ? g.payments.map((p) => `<div style="color:var(--income-l);font-size:11px;">+${formatMoney(p.amount)}${p.by ? ` · ${escapeHtml(p.by)}` : ''}</div>`).join('')
              : '';
            const statusCell = isRet
              ? `<span class="badge bad">Qaytarilgan</span>`
              : (g.debt > 0 ? `<strong style="color:var(--expense-l);">${formatMoney(g.debt)}</strong>` : (isSettled ? `<button type="button" class="badge purple" data-debt-hist="${escapeHtml(g.key)}" style="cursor:pointer;border:1px solid rgba(192,132,252,0.5);">Nasiya yechildi · ${escapeHtml(g.settledBy)} (${formatMoney(g.settledAmount)})</button>` : '—'));
            return `<tr class="${isRet ? 'returned-row' : (isSettled ? 'purple-row' : '')}">
              <td>${formatDateTime(g.soldAt)}</td>
              <td><strong>${escapeHtml(g.customer || 'Oddiy mijoz')}</strong></td>
              <td class="no-strike" style="text-align:center;"><button type="button" class="btn btn-outline btn-sm" data-view-rcp="${escapeHtml(g.key)}" title="Chekni ko‘rish" style="padding:4px 10px;font-size:15px;">🧾</button></td>
              <td><strong class="${isSettled ? 'purple-txt' : ''}">${formatMoney(g.total)}</strong>${discHtml}</td>
              <td><strong style="color:var(--income-l);">${formatMoney(g.paid)}</strong>${partHtml}</td>
              <td class="no-strike">${statusCell}</td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="6" class="muted" style="text-align:center;padding:20px;">Hali sotuv yo‘q</td></tr>';

      // 1) Last 7 days vibrant sales chart (Kirim vs Chiqim)
      if ($('dWeekChart')) {
        const days = [];
        for (let i = -6; i <= 0; i++) {
          const iso = addDaysISO(i);
          const inc = shopData.income
            .filter((x) => x.date === iso && x.method !== 'debt_paid' && x.method !== 'returned')
            .reduce((s, x) => s + Number(x.total || 0), 0);
          const exp = shopData.expenses
            .filter((x) => x.date === iso)
            .reduce((s, x) => s + Number(x.total || 0), 0);
          days.push({ iso, label: `${iso.slice(8, 10)}.${iso.slice(5, 7)}`, inc, exp, isToday: i === 0 });
        }
        const maxVal = Math.max(1, ...days.map((d) => Math.max(d.inc, d.exp)));
        const shortMoney = (n) => {
          if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
          if (n >= 1000) return `${Math.round(n / 1000)}k`;
          return n > 0 ? String(Math.round(n)) : '';
        };
        $('dWeekChart').innerHTML = days.map((d) => {
          const incH = d.inc > 0 ? Math.max(8, Math.round((d.inc / maxVal) * 100)) : 4;
          const expH = d.exp > 0 ? Math.max(8, Math.round((d.exp / maxVal) * 100)) : 4;
          return `<div class="bar-col ${d.isToday ? 'today' : ''}" title="${d.label}: Kirim ${formatMoney(d.inc)}, Chiqim ${formatMoney(d.exp)}">
            <div class="bar-val">${shortMoney(d.inc)}</div>
            <div class="bar-pair">
              <div class="bar-fill inc" style="height:${incH}%;"></div>
              <div class="bar-fill exp" style="height:${expH}%;"></div>
            </div>
            <div class="bar-day">${d.label}</div>
          </div>`;
        }).join('');
      }

      // 2) Top 5 selling products in current dash range
      if ($('dTopPeriodLbl')) $('dTopPeriodLbl').textContent = rangeTitle;
      if ($('dTopList')) {
        const pMap = new Map();
        shopData.income
          .filter((x) => inDashRange(x.date) && x.method !== 'debt_paid' && x.method !== 'returned')
          .forEach((x) => {
            const key = x.product_id || x.product_name || 'Noma’lum';
            if (!pMap.has(key)) pMap.set(key, { name: x.product_name || 'Noma’lum', unit: x.unit || 'dona', qty: 0, total: 0 });
            const r = pMap.get(key);
            r.qty = Number((r.qty + (Number(x.qty) || 0)).toFixed(3));
            r.total += Number(x.total || 0);
          });
        const topRows = Array.from(pMap.values()).sort((a, b) => b.total - a.total).slice(0, 5);
        const maxTop = Math.max(1, ...topRows.map((r) => r.total));
        const topGrads = [
          'linear-gradient(90deg, #fbbf24, #f97316)',
          'linear-gradient(90deg, #38bdf8, #6366f1)',
          'linear-gradient(90deg, #34d399, #06b6d4)',
          'linear-gradient(90deg, #c084fc, #ec4899)',
          'linear-gradient(90deg, #fb7185, #f59e0b)',
        ];
        $('dTopList').innerHTML = topRows.length
          ? topRows.map((r, i) => `
            <div class="top-row">
              <div class="top-head">
                <span>${i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : '🔹'} ${escapeHtml(r.name)} <span class="muted">(${r.qty} ${escapeHtml(r.unit)})</span></span>
                <strong>${formatMoney(r.total)}</strong>
              </div>
              <div class="top-track"><div class="top-fill" style="width:${Math.max(10, Math.round((r.total / maxTop) * 100))}%;background:${topGrads[i % topGrads.length]};"></div></div>
            </div>`).join('')
          : '<div class="muted" style="text-align:center;padding:16px;">Bu davrda sotuvlar yo‘q</div>';
      }

      // 3) Low stock alert products
      if ($('dLowList')) {
        const lowLimit = Number(session?.shop?.low_stock_limit ?? 5);
        const lowItems = shopData.products
          .filter((p) => Number(p.stock || 0) <= lowLimit)
          .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0))
          .slice(0, 6);
        if ($('dLowBadge')) {
          $('dLowBadge').textContent = lowItems.length;
          $('dLowBadge').hidden = lowItems.length === 0;
        }
        $('dLowList').innerHTML = lowItems.length
          ? lowItems.map((p) => `
            <div class="low-row">
              <span>${escapeHtml(p.emoji || '📦')} <strong>${escapeHtml(p.name)}</strong></span>
              <span class="low-qty">${Number(p.stock || 0)} ${escapeHtml(p.unit || 'dona')}</span>
            </div>`).join('')
          : '<div style="text-align:center;padding:16px;color:#34d399;font-weight:800;">✅ Hamma tovar yetarli!</div>';
      }
    } else if (activeView === 'sell') {
      renderSellView();
    } else if (activeView === 'buy') {
      const catSet = new Set();
      EXP_PRESET_CATS.forEach((c) => { if (c !== 'Boshqalar') catSet.add(c); });
      shopData.expenses.forEach((x) => {
        const cat = parseExpDelivery(x).category || 'Umumiy';
        if (cat) catSet.add(cat);
      });
      const catList = Array.from(catSet);
      const filterSel = $('buyCatFilter');
      if (filterSel) {
        const cur = buyCatFilter && (buyCatFilter === '__all__' || catSet.has(buyCatFilter)) ? buyCatFilter : '__all__';
        buyCatFilter = cur;
        filterSel.innerHTML = `<option value="__all__">Hammasi</option>` + catList.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        filterSel.value = cur;
      }
      const filteredExpenses = buyCatFilter === '__all__'
        ? shopData.expenses
        : shopData.expenses.filter((x) => (parseExpDelivery(x).category || 'Umumiy') === buyCatFilter);
      let sumGoods = 0;
      let sumDeliv = 0;
      $('shBuyBody').innerHTML = filteredExpenses.length
        ? filteredExpenses.map((x) => {
            const d = parseExpDelivery(x);
            const gTot = Number(x.total || 0);
            sumGoods += gTot;
            sumDeliv += d.amount;
            const dCell = d.enabled
              ? `<span class="deliv-pill">🚚 ${formatMoney(d.amount)}</span>${d.car ? `<div class="muted" style="font-size:11.5px;margin-top:2px;">🚗 ${escapeHtml(d.car)}</div>` : ''}`
              : '<span class="muted">—</span>';
            const catBadge = `<div class="muted" style="font-size:11.5px;margin-top:2px;">${escapeHtml(d.category || 'Umumiy')}</div>`;
            return `<tr><td>${escapeHtml(x.date)}</td><td><strong>${escapeHtml(x.name)}</strong>${catBadge}</td><td>${x.qty} ${escapeHtml(x.unit)}</td><td>${formatMoney(x.price)}</td><td>${dCell}</td><td style="color:var(--expense-l);font-weight:800;">${formatMoney(gTot + d.amount)}</td><td>${escapeHtml(x.user_name || '—')}</td><td><button type="button" class="btn btn-outline btn-sm" data-edit-buy="${escapeHtml(x.id)}">Tahrirlash</button></td></tr>`;
          }).join('')
        : `<tr><td colspan="8" class="muted" style="text-align:center;padding:18px;">${buyCatFilter === '__all__' ? 'Xaridlar yo‘q' : 'Bu tur bo‘yicha chiqim yo‘q'}</td></tr>`;
      if ($('buySummarySub')) {
        $('buySummarySub').textContent = buyCatFilter === '__all__'
          ? `Jami ${filteredExpenses.length} ta chiqim`
          : `${buyCatFilter} · ${filteredExpenses.length} ta chiqim`;
      }
      if ($('buySumGoods')) $('buySumGoods').textContent = formatMoney(sumGoods);
      if ($('buySumDeliv')) $('buySumDeliv').textContent = formatMoney(sumDeliv);
      if ($('buySumAll')) $('buySumAll').textContent = formatMoney(sumGoods + sumDeliv);
    } else if (activeView === 'orders') {
      renderOrdersView();
    } else if (activeView === 'stock') {
      const lowLimit = Number(session?.shop?.low_stock_limit ?? 5);
      const cats = Array.from(new Set(shopData.products.map((p) => p.category).filter(Boolean))).sort();
      if ($('prCatList')) {
        $('prCatList').innerHTML = cats.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');
      }
      const sel = $('shStockCatSel');
      if (sel) {
        const cur = stockCat && (stockCat === '__all__' || cats.includes(stockCat)) ? stockCat : '__all__';
        stockCat = cur;
        sel.innerHTML = `<option value="__all__">Hammasi (${shopData.products.length})</option>`
          + cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        sel.value = cur;
      }
      const visibleProds = stockCat === '__all__'
        ? shopData.products
        : shopData.products.filter((p) => p.category === stockCat);

      $('shStockGrid').innerHTML = !shopData.products.length
        ? '<div class="muted">Hali mahsulot yo‘q</div>'
        : visibleProds.map((p) => {
            const isLow = Number(p.stock) <= lowLimit;
            return `<div class="prod-card" style="${isLow ? 'border-color:rgba(239,68,68,0.6);' : ''}"><div style="font-size:26px;">${escapeHtml(p.emoji)}</div><strong>${escapeHtml(p.name)}</strong><span class="muted">${escapeHtml(p.category)}</span><div style="font-size:22px;font-weight:900;color:${isLow ? 'var(--expense-l)' : 'var(--accent)'};">${p.stock} <span class="muted">${escapeHtml(p.unit)}</span></div><span style="color:var(--gold);font-weight:800;">${formatMoney(p.price)}</span></div>`;
          }).join('');

      if ($('shSetProdsBody')) {
        $('shSetProdsBody').innerHTML = visibleProds.length
          ? visibleProds.map((p) => `
          <tr>
            <td>${escapeHtml(p.emoji)}</td>
            <td><strong>${escapeHtml(p.name)}</strong></td>
            <td>${escapeHtml(p.category)}</td>
            <td>${formatMoney(p.price)}</td>
            <td>${p.stock} ${escapeHtml(p.unit)}</td>
            <td>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-income btn-sm" data-add-pr="${escapeHtml(p.id)}" title="Kirim qo‘shish">+ Kirim</button>
                <button type="button" class="btn btn-outline btn-sm" data-edit-pr="${escapeHtml(p.id)}">Tahrirlash</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-pr="${escapeHtml(p.id)}">O‘chirish</button>
              </div>
            </td>
          </tr>
        `).join('')
          : '<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">Mahsulot yo‘q</td></tr>';
      }
    } else if (activeView === 'debts') {
      const sum = openDebts.reduce((s, d) => s + Number(d.remaining || 0), 0);
      $('shOpenDebtSum').textContent = `Jami: ${formatMoney(sum)}`;
      $('shDebtsBody').innerHTML = openDebts.length
        ? openDebts.map((d) => {
            const pList = Array.isArray(d.payments) && d.payments.length
              ? d.payments.map((p) => `<div style="color:var(--income-l);font-size:11px;">+${formatMoney(p.amount)}${p.by ? ` · ${escapeHtml(p.by)}` : ''}</div>`).join('')
              : '';
            return `<tr>
            <td>${formatDateTime(d.sold_at || d.created_at)}</td>
            <td><strong>${escapeHtml(d.customer)}</strong></td>
            <td>${escapeHtml(d.phone || '—')}</td>
            <td class="muted">${escapeHtml(d.items_summary)}</td>
            <td><strong style="color:var(--income-l);">${formatMoney(d.paid)}</strong>${pList}</td>
            <td style="color:var(--expense-l);font-weight:900;">${formatMoney(d.remaining)}</td>
            <td><button type="button" class="btn btn-income btn-sm" data-pay-d="${escapeHtml(d.id)}">Yechish</button></td>
          </tr>`;
          }).join('')
        : '<tr><td colspan="7" class="muted" style="text-align:center;padding:20px;">Ochiq nasiya yo‘q ✅</td></tr>';
    } else if (activeView === 'reports') {
      const adm = isShopAdmin();
      const myName = String(session?.user?.name || '').trim();
      const myId = session?.user?.id || '';
      const today = todayISO();
      const weekStart = addDaysISO(-6);
      const monthStart = `${today.slice(0, 7)}-01`;
      const inRange = (dStr) => {
        if (!dStr) return reportRange === 'all' && !reportFrom && !reportTo;
        if (reportFrom && dStr < reportFrom) return false;
        if (reportTo && dStr > reportTo) return false;
        if (reportRange === 'today') return dStr === today;
        if (reportRange === 'week') return dStr >= weekStart && dStr <= today;
        if (reportRange === 'month') return dStr >= monthStart && dStr <= today;
        return true;
      };
      const rq = reportSearch.trim().toLowerCase();
      const matchesSearch = (g) => {
        if (!rq) return true;
        const prods = g.items.map((i) => i.product_name || '').join(' ');
        const hay = `${g.customer || ''} ${g.phone || ''} ${g.sellerName || ''} ${prods}`.toLowerCase();
        return hay.includes(rq);
      };
      const allGroups = groupByReceipt(shopData.income).filter((g) => inRange(g.date) && matchesSearch(g));
      const groups = adm
        ? allGroups
        : allGroups.filter((g) => {
            const isMySale = g.items.some((i) => (myId && i.seller_id === myId) || i.seller_name === myName);
            const iSettled = g.settledBy && g.settledBy === myName;
            return isMySale || iSettled;
          });
      const activeGroups = groups.filter((g) => g.method !== 'returned');
      const orderGroups = activeGroups.filter((g) => String(g.key).startsWith('ORD-'));
      const tOrdDeliv = orderGroups.reduce((s, g) => s + Number(g.total || 0), 0);
      const tInc = activeGroups.reduce((s, g) => s + Number(g.total || 0), 0);
      const rangeExpenses = shopData.expenses.filter((x) => inRange(x.date));
      const tExpGoods = rangeExpenses.reduce((s, x) => s + Number(x.total || 0), 0);
      const tExpDeliv = rangeExpenses.reduce((s, x) => s + parseExpDelivery(x).amount, 0);
      const tExp = tExpGoods + tExpDeliv;
      const tDebt = adm
        ? activeGroups.reduce((s, g) => s + Number(g.debt || 0), 0)
        : shopData.debts.reduce((s, d) => {
            if (!Array.isArray(d.payments) || returnedRcps.has(d.receipt_no)) return s;
            return s + d.payments
              .filter((p) => p.by === myName && inRange(p.date))
              .reduce((ps, p) => ps + Number(p.amount || 0), 0);
          }, 0);
      $('rInc').textContent = formatMoney(tInc);
      $('rExp').textContent = formatMoney(tExp);
      $('rProf').textContent = formatMoney(tInc - tExp);
      $('rDebt').textContent = formatMoney(tDebt);

      if ($('rOrdDelivBody')) {
        if ($('rOrdDelivSum')) $('rOrdDelivSum').textContent = formatMoney(tOrdDeliv);
        $('rOrdDelivBody').innerHTML = orderGroups.length
          ? orderGroups.map((g) => `<tr>
              <td>${escapeHtml(g.date || '')}</td>
              <td><strong>${escapeHtml(g.customer || 'Mijoz')}</strong></td>
              <td>${escapeHtml(g.phone || '—')}</td>
              <td><strong>${escapeHtml(g.sellerName || '—')}</strong></td>
              <td><button type="button" class="ord-gold-chk-btn" data-view-rcp="${escapeHtml(g.key)}">🧾 Chek (${g.items.length})</button></td>
              <td style="color:#047857;font-weight:800;">${formatMoney(g.paid)}</td>
              <td style="color:${g.debt > 0 ? '#b91c1c' : '#574200'};font-weight:800;">${g.debt > 0 ? formatMoney(g.debt) : '—'}</td>
              <td style="font-weight:900;">${formatMoney(g.total)}</td>
            </tr>`).join('')
          : '<tr><td colspan="8" style="text-align:center;padding:14px;opacity:0.75;">Bu davrda yetkazib berilgan buyurtma yo‘q</td></tr>';
      }

      if (adm && $('rExpDetailBody')) {
        if ($('rExpGoodsSum')) $('rExpGoodsSum').textContent = formatMoney(tExpGoods);
        if ($('rExpDelivSum')) $('rExpDelivSum').textContent = formatMoney(tExpDeliv);
        $('rExpDetailBody').innerHTML = rangeExpenses.length
          ? rangeExpenses.map((x) => {
              const d = parseExpDelivery(x);
              const gTot = Number(x.total || 0);
              return `<tr>
                <td>${escapeHtml(x.date)}</td>
                <td><strong>${escapeHtml(x.name)}</strong><div class="muted" style="font-size:11.5px;margin-top:2px;">${escapeHtml(d.category || 'Umumiy')}</div></td>
                <td>${formatMoney(gTot)}</td>
                <td>${d.enabled ? `<span class="deliv-pill">🚚 ${formatMoney(d.amount)}</span>` : '<span class="muted">—</span>'}</td>
                <td>${d.car ? escapeHtml(d.car) : '<span class="muted">—</span>'}</td>
                <td style="color:var(--expense-l);font-weight:800;">${formatMoney(gTot + d.amount)}</td>
              </tr>`;
            }).join('')
          : '<tr><td colspan="6" class="muted" style="text-align:center;padding:14px;">Bu davrda chiqim yo‘q</td></tr>';
      }

      if (adm && $('rSellerSummaryBody')) {
        const sMap = new Map();
        allGroups.filter((g) => g.method !== 'returned').forEach((g) => {
          const sn = g.sellerName || 'Noma’lum';
          if (!sMap.has(sn)) sMap.set(sn, { name: sn, count: 0, total: 0, paid: 0, debt: 0 });
          const r = sMap.get(sn);
          r.count += 1;
          r.total += Number(g.total || 0);
          r.paid += Number(g.paid || 0);
          r.debt += Number(g.debt || 0);
        });
        const sRows = Array.from(sMap.values()).sort((a, b) => b.total - a.total);
        $('rSellerSummaryBody').innerHTML = sRows.length
          ? sRows.map((r) => `<tr><td><strong>${escapeHtml(r.name)}</strong></td><td>${r.count} ta</td><td style="font-weight:900;">${formatMoney(r.total)}</td><td style="color:var(--income-l);">${formatMoney(r.paid)}</td><td style="color:${r.debt > 0 ? 'var(--expense-l)' : 'var(--muted)'};">${r.debt > 0 ? formatMoney(r.debt) : '—'}</td></tr>`).join('')
          : '<tr><td colspan="5" class="muted" style="text-align:center;padding:14px;">Bu davrda sotuv yo‘q</td></tr>';
      }

      // Group filtered sales by date (YYYY-MM-DD)
      const dayMap = new Map();
      groups.forEach((g) => {
        const dKey = g.date || (g.soldAt ? String(g.soldAt).slice(0, 10) : 'Noma’lum');
        if (!dayMap.has(dKey)) {
          dayMap.set(dKey, { date: dKey, count: 0, total: 0, paid: 0, debt: 0, returnedCount: 0 });
        }
        const dr = dayMap.get(dKey);
        if (g.method === 'returned') {
          dr.returnedCount += 1;
        } else {
          dr.count += 1;
          dr.total += Number(g.total || 0);
          dr.paid += Number(g.paid || 0);
          dr.debt += Number(g.debt || 0);
        }
      });
      const dayRows = Array.from(dayMap.values()).sort((a, b) => b.date.localeCompare(a.date));
      const fmtDay = (iso) => {
        if (!iso || iso.length !== 10) return iso || '—';
        const [y, m, d] = iso.split('-');
        return `${d}.${m}.${y}`;
      };

      if (selectedReportDay && !dayMap.has(selectedReportDay)) {
        selectedReportDay = '';
      }

      const buildSaleRowsHtml = (list) => list.length
        ? list.map((g) => {
            const isRet = g.method === 'returned';
            const isSettled = !isRet && g.debt <= 0 && Boolean(g.settledBy);
            const discHtml = g.note ? `<div class="muted" style="color:var(--gold);font-size:11px;">${escapeHtml(g.note)}</div>` : '';
            const partHtml = !isRet && g.debt > 0 && Array.isArray(g.payments) && g.payments.length
              ? g.payments.map((p) => `<div style="color:var(--income-l);font-size:11px;">+${formatMoney(p.amount)}${p.by ? ` · ${escapeHtml(p.by)}` : ''}</div>`).join('')
              : '';
            const statusCell = isRet
              ? `<span class="badge bad">Qaytarilgan</span>`
              : (g.debt > 0 ? `<strong style="color:var(--expense-l);">${formatMoney(g.debt)}</strong>` : (isSettled ? `<button type="button" class="badge purple" data-debt-hist="${escapeHtml(g.key)}" style="cursor:pointer;border:1px solid rgba(192,132,252,0.5);">Nasiya yechildi · ${escapeHtml(g.settledBy)} (${formatMoney(g.settledAmount)})</button>` : '—'));
            return `<tr class="${isRet ? 'returned-row' : (isSettled ? 'purple-row' : '')}">
              <td>${formatDateTime(g.soldAt)}</td>
              <td class="${isSettled ? 'purple-txt' : ''}">${escapeHtml(g.sellerName || '—')}</td>
              <td><strong>${escapeHtml(g.customer || 'Oddiy mijoz')}</strong></td>
              <td class="no-strike" style="text-align:center;"><button type="button" class="btn btn-outline btn-sm" data-view-rcp="${escapeHtml(g.key)}" title="Chekni ko‘rish" style="padding:4px 10px;font-size:15px;">🧾</button></td>
              <td><strong class="${isSettled ? 'purple-txt' : ''}">${formatMoney(g.total)}</strong>${discHtml}</td>
              <td><strong style="color:var(--income-l);">${formatMoney(g.paid)}</strong>${partHtml}</td>
              <td class="no-strike">${statusCell}</td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="7" class="muted" style="text-align:center;padding:16px;">Ma’lumot yo‘q</td></tr>';

      if ($('rDaysCount')) $('rDaysCount').textContent = `${dayRows.length} kun`;
      if ($('rDaysBody')) {
        $('rDaysBody').innerHTML = dayRows.length
          ? dayRows.map((dr) => {
              const isOpen = selectedReportDay === dr.date;
              const dList = isOpen
                ? groups.filter((g) => (g.date || (g.soldAt ? String(g.soldAt).slice(0, 10) : 'Noma’lum')) === dr.date)
                : [];
              const expandRow = isOpen
                ? `<tr class="rday-expand-row"><td colspan="5"><div class="rday-inner-wrap"><table class="tbl rday-inner-tbl"><thead><tr><th>Sana / Vaqt</th><th>Sotuvchi</th><th>Mijoz</th><th style="text-align:center;">Chek</th><th>Jami</th><th>Naqd</th><th>Nasiya</th></tr></thead><tbody>${buildSaleRowsHtml(dList)}</tbody></table></div></td></tr>`
                : '';
              return `
                <tr class="rday-row ${isOpen ? 'is-open' : ''}" data-rday="${escapeHtml(dr.date)}">
                  <td><button type="button" class="rday-btn" data-rday="${escapeHtml(dr.date)}">${isOpen ? '▾' : '▸'} 📅 ${escapeHtml(fmtDay(dr.date))}</button></td>
                  <td><strong>${dr.count} ta</strong>${dr.returnedCount ? ` <span class="muted">(+${dr.returnedCount} qaytar.)</span>` : ''}</td>
                  <td style="font-weight:900;">${formatMoney(dr.total)}</td>
                  <td style="color:var(--income-l);font-weight:800;">${formatMoney(dr.paid)}</td>
                  <td style="color:${dr.debt > 0 ? 'var(--expense-l)' : 'var(--muted)'};font-weight:800;">${dr.debt > 0 ? formatMoney(dr.debt) : '—'}</td>
                </tr>${expandRow}`;
            }).join('')
          : '<tr><td colspan="5" class="muted" style="text-align:center;padding:20px;">Ma’lumot yo‘q</td></tr>';
      }

      if ($('rDaysCard')) $('rDaysCard').hidden = false;
      if ($('rDetailCard')) $('rDetailCard').hidden = true;
      if ($('rDetailBody')) $('rDetailBody').innerHTML = '';
    } else if (activeView === 'staff') {
      $('shStaffBody').innerHTML = shopData.staff.map((s) => `
        <tr>
          <td><strong>${s.role === 'admin' ? '👑' : '🧑‍💼'} ${escapeHtml(s.name)}</strong></td>
          <td>${s.role === 'admin' ? 'Admin' : 'Sotuvchi'}</td>
          <td><span class="badge ${s.active ? 'ok' : 'bad'}">${s.active ? 'Faol' : 'Blok'}</span></td>
          <td>${s.role !== 'admin' ? `<div style="display:flex;gap:5px;"><button type="button" class="btn btn-outline btn-sm" data-edit-st="${escapeHtml(s.id)}">Tahrirlash</button><button type="button" class="btn btn-danger btn-sm" data-del-st="${escapeHtml(s.id)}">O‘chirish</button></div>` : '—'}</td>
        </tr>
      `).join('');
    } else if (activeView === 'settings') {
      const sh = session?.shop || {};
      if ($('setShopName')) $('setShopName').value = sh.name || '';
      if ($('setShopPhone')) $('setShopPhone').value = sh.phone || '';
      if ($('setLowStock')) $('setLowStock').value = sh.low_stock_limit ?? 5;
      if ($('setOwnerName')) $('setOwnerName').value = sh.owner_name || '';
      if ($('setOwnerLogin')) $('setOwnerLogin').value = sh.owner_login || '';
      if ($('setOwnerPass')) $('setOwnerPass').value = '';
      if ($('setInfoCode')) $('setInfoCode').textContent = sh.code || '—';
      if ($('setInfoExpiry')) $('setInfoExpiry').textContent = sh.expires_at || 'Cheksiz';
      if ($('setInfoStatus')) {
        $('setInfoStatus').textContent = sh.active ? 'Faol' : 'Bloklangan';
        $('setInfoStatus').className = `badge ${sh.active ? 'ok' : 'bad'}`;
      }
      renderReceiptSettings();
    }
  }

  const MEASURABLE_UNITS = new Set(['kg', 'g', 'm', 'sm', 'litr', 'kv.m']);
  function isMeasurableUnit(unit) {
    return MEASURABLE_UNITS.has(String(unit || '').trim().toLowerCase());
  }
  function getCartItemTotal(c) {
    if (c.customTotal !== null && c.customTotal !== undefined && Number.isFinite(Number(c.customTotal))) {
      return Math.max(0, Math.round(Number(c.customTotal)));
    }
    return Math.round(Number(c.qty) * Number(c.price));
  }

  function renderSellView() {
    const cats = Array.from(new Set(shopData.products.map((p) => p.category).filter(Boolean))).sort();
    if ($('shCatChips')) {
      $('shCatChips').innerHTML = cats.length > 1
        ? [`<button type="button" class="btn btn-sm ${!activeCat ? 'btn-primary' : 'btn-outline'}" data-cat="">Hammasi</button>`]
            .concat(cats.map((c) => `<button type="button" class="btn btn-sm ${activeCat === c ? 'btn-primary' : 'btn-outline'}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`))
            .join('')
        : '';
    }
    const q = searchQ.trim().toLowerCase();
    const list = shopData.products.filter((p) => {
      if (activeCat && p.category !== activeCat) return false;
      return !q || `${p.name} ${p.category}`.toLowerCase().includes(q);
    });
    $('shProdGrid').innerHTML = list.length
      ? list.map((p) => {
          const ex = cart.find((c) => c.id === p.id);
          const qv = ex ? ex.qty : 0;
          return `
            <div class="prod-card ${ex ? 'in-cart' : ''}">
              <div>
                <div style="font-size:26px;">${escapeHtml(p.emoji)}</div>
                <div style="font-weight:800;font-size:13.5px;">${escapeHtml(p.name)}</div>
                <div class="muted">Ombor: ${p.stock} ${escapeHtml(p.unit)}</div>
              </div>
              <div style="color:var(--gold);font-weight:900;">${formatMoney(p.price)}</div>
              <div class="qty-ctrl">
                <button type="button" data-pdec="${escapeHtml(p.id)}">−</button>
                <input type="number" min="0" step="any" value="${qv > 0 ? qv : ''}" placeholder="0" data-pqty="${escapeHtml(p.id)}" />
                <button type="button" data-pinc="${escapeHtml(p.id)}">+</button>
              </div>
              <input type="number" min="0" step="any" value="${qv > 0 ? getCartItemTotal(ex) : ''}" placeholder="Summa (so‘m)" data-pamt="${escapeHtml(p.id)}" class="input" style="padding:6px 8px;font-size:12.5px;text-align:center;" />
            </div>
          `;
        }).join('')
      : '<div class="muted" style="grid-column:1/-1;text-align:center;padding:24px;">Mahsulot yo‘q. Admin Sozlash bo‘limidan qo‘shadi.</div>';

    const tot = getRawCartTotal();
    $('shCartTotal').textContent = formatMoney(tot);
    $('shOpenReceipt').disabled = cart.length === 0;
    if ($('shFloatCount')) $('shFloatCount').textContent = `${cart.length} ta mahsulot`;
    if ($('shFloatTotal')) $('shFloatTotal').textContent = formatMoney(tot);
    $('shCartList').innerHTML = cart.length
      ? cart.map((c) => `<div class="cart-item"><span>${escapeHtml(c.name)} (${c.qty} ${escapeHtml(c.unit || '')})</span><strong>${formatMoney(getCartItemTotal(c))}</strong></div>`).join('')
      : '<div class="muted" style="text-align:center;padding:12px;">Savat bo‘sh</div>';
  }

  function setCartQty(pid, val) {
    const p = shopData.products.find((x) => x.id === pid);
    if (!p) return;
    const i = cart.findIndex((c) => c.id === pid);
    if (!(val > 0)) { if (i >= 0) cart.splice(i, 1); }
    else if (i >= 0) {
      cart[i].qty = Number(val.toFixed(3));
      cart[i].customTotal = null;
    } else {
      cart.push({ id: p.id, name: p.name, unit: p.unit, price: Number(p.price), qty: Number(val.toFixed(3)), customTotal: null });
    }
  }

  function setCartCustomTotal(pid, amt) {
    const p = shopData.products.find((x) => x.id === pid);
    if (!p) return null;
    let ex = cart.find((c) => c.id === pid);
    if (!ex) {
      ex = { id: p.id, name: p.name, unit: p.unit, price: Number(p.price), qty: 1, customTotal: Math.max(0, Math.round(amt)) };
      cart.push(ex);
    } else {
      ex.customTotal = Math.max(0, Math.round(amt));
    }
    return ex;
  }

  function refreshCartSidebar() {
    const tot = getRawCartTotal();
    $('shCartTotal').textContent = formatMoney(tot);
    $('shOpenReceipt').disabled = cart.length === 0;
    if ($('shFloatCount')) $('shFloatCount').textContent = `${cart.length} ta mahsulot`;
    if ($('shFloatTotal')) $('shFloatTotal').textContent = formatMoney(tot);
    $('shCartList').innerHTML = cart.length
      ? cart.map((c) => `<div class="cart-item"><span>${escapeHtml(c.name)} (${c.qty} ${escapeHtml(c.unit || '')})</span><strong>${formatMoney(getCartItemTotal(c))}</strong></div>`).join('')
      : '<div class="muted" style="text-align:center;padding:12px;">Savat bo‘sh</div>';
  }

  function getRcpDelivAmt() {
    if (pendingOrderCheckout) return 0;
    return ($('rcpDelivChk')?.checked) ? Math.max(0, Number($('rcpDelivAmt')?.value) || 0) : 0;
  }

  function renderCartRcpPaper() {
    if (pendingOrderCheckout) return;
    const deliv = getRcpDelivAmt();
    const tot = getRawCartTotal();
    $('rcpPaper').innerHTML = getReceiptHeaderHtml() + `<hr class="rcp-hr"/>` +
      cart.map((c) => `<div class="rcp-r"><span>${escapeHtml(c.name)} (${c.qty} ${escapeHtml(c.unit || '')})</span><strong>${formatMoney(getCartItemTotal(c))}</strong></div>`).join('') +
      (deliv > 0 ? `<div class="rcp-r"><span>🚚 Yetkazib berish</span><strong>${formatMoney(deliv)}</strong></div>` : '') +
      `<hr class="rcp-hr"/><div class="rcp-r" style="font-size:15px;font-weight:900;"><span>ASOSIY SUMMA:</span><span>${formatMoney(tot)}</span></div>`;
  }

  function getRcpBreakdown() {
    if (pendingOrderCheckout) {
      const rawTotal = Math.round(Number(pendingOrderCheckout.subtotal || pendingOrderCheckout.final_total || 0));
      const { deliv, labor } = getOrderDeliveryAndLabor(pendingOrderCheckout);
      const extra = Math.round(deliv + labor);
      const discountable = Math.max(0, rawTotal - extra);
      return { rawTotal, extra, discountable };
    }
    const discountable = Math.round(cart.reduce((s, c) => s + getCartItemTotal(c), 0));
    const extra = Math.round(getRcpDelivAmt());
    return { rawTotal: discountable + extra, extra, discountable };
  }

  function getRawCartTotal() {
    return getRcpBreakdown().rawTotal;
  }

  function updateRcpCalc() {
    const { rawTotal, extra, discountable } = getRcpBreakdown();
    const finalTotal = Math.max(extra, Math.min(rawTotal, Number($('rcpFinalIn').value) || 0));
    const discAmt = Math.max(0, Math.min(discountable, rawTotal - finalTotal));
    const pct = discountable > 0 ? Math.round((discAmt / discountable) * 10000) / 100 : 0;

    $('rcpDiscInfoRow').hidden = discAmt <= 0;
    $('rcpDiscAmtText').textContent = `−${formatMoney(discAmt)} (${pct}%)`;

    const paid = Math.max(0, Math.min(finalTotal, Number($('rcpPaidIn').value) || 0));
    const debt = Math.max(0, finalTotal - paid);
    $('rcpDebtCalc').textContent = formatMoney(debt);
    $('rcpDebtReq').hidden = debt <= 0;
  }

  function syncRcpFromPct() {
    const { rawTotal, extra, discountable } = getRcpBreakdown();
    const pct = Math.max(0, Math.min(100, Number($('rcpDiscPct').value) || 0));
    const discAmt = Math.round((discountable * pct) / 100);
    const finalTotal = Math.max(extra, rawTotal - discAmt);
    $('rcpFinalIn').value = finalTotal;
    if ($('shPayMethod').value !== 'debt') $('rcpPaidIn').value = finalTotal;
    else if (Number($('rcpPaidIn').value) > finalTotal) $('rcpPaidIn').value = finalTotal;
    updateRcpCalc();
  }

  function syncRcpFromFinal() {
    const { rawTotal, extra, discountable } = getRcpBreakdown();
    const finalVal = Number($('rcpFinalIn').value);
    const finalTotal = Math.max(extra, Math.min(rawTotal, Number.isFinite(finalVal) ? finalVal : rawTotal));
    const discAmt = Math.max(0, Math.min(discountable, rawTotal - finalTotal));
    const pct = discountable > 0 ? Math.round((discAmt / discountable) * 10000) / 100 : 0;
    $('rcpDiscPct').value = pct > 0 ? pct : '';
    if ($('shPayMethod').value !== 'debt') $('rcpPaidIn').value = finalTotal;
    else if (Number($('rcpPaidIn').value) > finalTotal) $('rcpPaidIn').value = finalTotal;
    updateRcpCalc();
  }

  // Input sanitizers & masks
  function filterLettersOnly(val) {
    return String(val || '').replace(/[^A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ‘’'`\s-]/g, '');
  }

  function formatUzPhone(val) {
    let digits = String(val || '').replace(/\D/g, '');
    if (digits.startsWith('998')) digits = digits.slice(3);
    digits = digits.slice(0, 9);
    if (!digits.length) return '';
    let out = '+998 ';
    out += digits.slice(0, 2);
    if (digits.length > 2) out += '-' + digits.slice(2, 5);
    if (digits.length > 5) out += '-' + digits.slice(5, 7);
    if (digits.length > 7) out += '-' + digits.slice(7, 9);
    return out;
  }

  function bindEvents() {
    document.querySelectorAll('.auth-tab').forEach((b) => b.addEventListener('click', () => setAuthTab(b.dataset.atab)));
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.close === 'rcpModal') pendingOrderCheckout = null;
      $(b.dataset.close).hidden = true;
    }));

    // Clickable settled debt badge -> show full payment history modal
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-debt-hist]');
      if (btn) {
        const key = btn.dataset.debtHist;
        const d = shopData.debts.find((x) => x.receipt_no === key);
        if (!d) return;
        const pays = Array.isArray(d.payments) ? d.payments : [];
        $('debtHistHead').innerHTML = `<strong>${escapeHtml(d.customer)}</strong> ${d.phone ? `(${escapeHtml(d.phone)})` : ''}<br /><span class="muted">Mahsulotlar: ${escapeHtml(d.items_summary || '—')}</span><br />Jami: <strong>${formatMoney(d.total)}</strong>`;
        $('debtHistBody').innerHTML = pays.length
          ? pays.map((p) => `<tr><td>${formatDateTime(p.time || p.date)}</td><td style="color:var(--income-l);font-weight:800;">${formatMoney(p.amount)}</td><td><strong>${escapeHtml(p.by || '—')}</strong></td></tr>`).join('')
          : '<tr><td colspan="3" class="muted" style="text-align:center;padding:14px;">To‘lov tarixi yo‘q</td></tr>';
        $('debtHistModal').hidden = false;
        return;
      }

      const rBtn = e.target.closest('[data-view-rcp]');
      if (rBtn) {
        const key = rBtn.dataset.viewRcp;
        const g = groupByReceipt(shopData.income).find((x) => x.key === key);
        if (!g) return;
        const itemsHtml = g.items
          .map((i) => `<div class="rcp-r"><span>${escapeHtml(i.product_name)} (${i.qty} × ${formatMoney(i.price).replace(' so‘m', '')})</span><strong>${formatMoney(i.total)}</strong></div>`)
          .join('');
        const isSettled = g.debt <= 0 && Boolean(g.settledBy);
        $('viewRcpPaper').innerHTML =
          getReceiptHeaderHtml() +
          `<div style="text-align:center;font-size:11.5px;color:#475569;margin-top:2px;">${formatDateTime(g.soldAt)}</div>` +
          `<div style="font-size:12px;margin-top:6px;">Sotuvchi: <strong>${escapeHtml(g.sellerName || '—')}</strong></div>` +
          `<div style="font-size:12px;">Mijoz: <strong>${escapeHtml(g.customer || 'Oddiy mijoz')}</strong>${g.phone ? ` (${escapeHtml(g.phone)})` : ''}</div>` +
          `<hr class="rcp-hr"/>` +
          itemsHtml +
          `<hr class="rcp-hr"/>` +
          (g.note ? `<div class="rcp-r" style="font-size:12px;color:#b45309;"><span>Izoh:</span><span>${escapeHtml(g.note)}</span></div>` : '') +
          `<div class="rcp-r" style="font-size:15px;font-weight:900;"><span>JAMI:</span><span>${formatMoney(g.total)}</span></div>` +
          `<div class="rcp-r" style="color:#047857;font-weight:700;"><span>To‘landi (Naqd):</span><span>${formatMoney(g.paid)}</span></div>` +
          (g.debt > 0
            ? `<div class="rcp-r" style="color:#b91c1c;font-weight:900;"><span>Nasiya:</span><span>${formatMoney(g.debt)}</span></div>`
            : (isSettled ? `<div class="rcp-r" style="color:#6d28d9;font-weight:800;"><span>Holat:</span><span>Yechildi · ${escapeHtml(g.settledBy)}</span></div>` : '')) +
          `<hr class="rcp-hr"/><div style="text-align:center;font-size:11.5px;color:#475569;">Xaridingiz uchun rahmat!</div>`;
        activeViewRcpKey = key;
        const isOrderRcp = String(key).startsWith('ORD-');
        if ($('viewRcpRefundBtn')) {
          $('viewRcpRefundBtn').hidden = isOrderRcp || !isShopAdmin();
          const isRet = g.method === 'returned';
          $('viewRcpRefundBtn').textContent = isRet ? '♻️ Tiklash' : '↩️ Qaytarish';
          $('viewRcpRefundBtn').className = isRet ? 'btn btn-income' : 'btn btn-danger';
        }
        $('viewRcpModal').hidden = false;
      }
    });

    if ($('viewRcpRefundBtn')) {
      $('viewRcpRefundBtn').addEventListener('click', async () => {
        if (!isShopAdmin() || !activeViewRcpKey || String(activeViewRcpKey).startsWith('ORD-')) return;
        const g = groupByReceipt(shopData.income).find((x) => x.key === activeViewRcpKey);
        if (!g) return;
        const isRet = g.method === 'returned';
        const ok = await askIconConfirm();
        if (!ok) return;
        try {
          for (const item of g.items) {
            if (!item.product_id) continue;
            const prod = shopData.products.find((p) => p.id === item.product_id);
            if (prod) {
              const delta = isRet ? -Number(item.qty || 0) : Number(item.qty || 0);
              const newStock = Math.max(0, Number((Number(prod.stock || 0) + delta).toFixed(3)));
              await sbFetch(`saas_products?id=eq.${encodeURIComponent(prod.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ stock: newStock }),
              });
            }
          }
          const sid = encodeURIComponent(session.shop.id);
          const rKey = encodeURIComponent(g.key);
          const nextMethod = isRet ? (g.debt > 0 && g.paid <= 0 ? 'debt' : 'cash') : 'returned';
          if (g.items.length === 1 && !g.items[0].receipt_no) {
            await sbFetch(`saas_income?shop_id=eq.${sid}&id=eq.${encodeURIComponent(g.items[0].id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ method: nextMethod }),
            });
          } else {
            await sbFetch(`saas_income?shop_id=eq.${sid}&receipt_no=eq.${rKey}`, {
              method: 'PATCH',
              body: JSON.stringify({ method: nextMethod }),
            });
          }
          activeViewRcpKey = '';
          $('viewRcpModal').hidden = true;
          toast(isRet ? 'Qaytarish bekor qilindi — savdo tiklandi!' : 'Chek qaytarildi (xira holatda). Istalgan vaqt tiklash mumkin.');
          await loadShopData();
        } catch (err) {
          toast(`Xatolik: ${err.message}`, true);
        }
      });
    }

    if ($('viewRcpPrintBtn')) {
      $('viewRcpPrintBtn').addEventListener('click', () => {
        const html = $('viewRcpPaper').innerHTML;
        const w = window.open('', '_blank', 'width=340,height=520');
        if (!w) { toast('Brauzer chop oynasini blokladi', true); return; }
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Chek</title><style>body{font-family:monospace;font-size:12px;width:280px;margin:0 auto;padding:8px;color:#000;}hr,.rcp-hr{border:none;border-top:1px dashed #333;margin:6px 0;}.rcp-r{display:flex;justify-content:space-between;margin:3px 0;}</style></head><body>${html}<script>window.print();setTimeout(()=>window.close(),300);</script></body></html>`);
        w.document.close();
      });
    }

    // Letters-only for customer name (nasiya)
    ['shCustomer', 'rcpCustIn'].forEach((id) => {
      if ($(id)) {
        $(id).addEventListener('input', (e) => {
          const clean = filterLettersOnly(e.target.value);
          if (e.target.value !== clean) e.target.value = clean;
        });
      }
    });

    // +998 __-___-__-__ mask for phone inputs (max 9 digits after +998)
    ['shPhone', 'rcpPhoneIn', 'regPhone', 'setShopPhone', 'ordPhone'].forEach((id) => {
      if ($(id)) {
        $(id).addEventListener('input', (e) => {
          e.target.value = formatUzPhone(e.target.value);
        });
        $(id).addEventListener('focus', (e) => {
          if (!e.target.value) e.target.value = '+998 ';
        });
      }
    });

    // Settings: receipt header (logo, shop name, multiple editable phones)
    if ($('rcpLogoFile')) {
      $('rcpLogoFile').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const maxDim = 220;
            let w = img.width;
            let h = img.height;
            if (w > maxDim || h > maxDim) {
              const r = Math.min(maxDim / w, maxDim / h);
              w = Math.max(1, Math.round(w * r));
              h = Math.max(1, Math.round(h * r));
            }
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            draftReceiptLogo = c.toDataURL('image/png');
            if ($('rcpLogoPreview')) {
              $('rcpLogoPreview').src = draftReceiptLogo;
              $('rcpLogoPreview').hidden = false;
            }
            if ($('rcpLogoDelBtn')) $('rcpLogoDelBtn').hidden = false;
            toast('Logo yuklandi — saqlashni bosing!');
          };
          img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
        e.target.value = '';
      });
    }
    if ($('rcpLogoDelBtn')) {
      $('rcpLogoDelBtn').addEventListener('click', () => {
        draftReceiptLogo = '';
        if ($('rcpLogoPreview')) {
          $('rcpLogoPreview').src = '';
          $('rcpLogoPreview').hidden = true;
        }
        $('rcpLogoDelBtn').hidden = true;
      });
    }
    if ($('rcpAddPhoneBtn')) {
      $('rcpAddPhoneBtn').addEventListener('click', () => {
        const cur = Array.from(document.querySelectorAll('#rcpPhonesList .rcp-phone-in')).map((i) => i.value);
        cur.push('');
        renderReceiptPhoneInputs(cur);
        const inputs = document.querySelectorAll('#rcpPhonesList .rcp-phone-in');
        if (inputs.length) inputs[inputs.length - 1].focus();
      });
    }
    if ($('rcpPhonesList')) {
      $('rcpPhonesList').addEventListener('input', (e) => {
        if (e.target.classList.contains('rcp-phone-in')) {
          e.target.value = formatUzPhone(e.target.value);
        }
      });
      $('rcpPhonesList').addEventListener('click', (e) => {
        const del = e.target.closest('[data-rp-del]');
        if (!del) return;
        const idx = Number(del.dataset.rpDel);
        const cur = Array.from(document.querySelectorAll('#rcpPhonesList .rcp-phone-in')).map((i) => i.value);
        cur.splice(idx, 1);
        renderReceiptPhoneInputs(cur);
      });
    }
    if ($('shSaveReceiptForm')) {
      $('shSaveReceiptForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = ($('rcpSetName')?.value || '').trim() || session?.shop?.name || 'MAGAZIN';
        const phones = Array.from(document.querySelectorAll('#rcpPhonesList .rcp-phone-in'))
          .map((i) => i.value.trim())
          .filter((v) => v && v.replace(/\D/g, '').length >= 7);
        const synced = await saveReceiptCfg({ name, logo: draftReceiptLogo, phones });
        toast(synced
          ? 'Chek sozlamalari barcha qurilmalar uchun saqlandi!'
          : 'Qurilmada saqlandi (bulutga saqlash uchun SQL ni Run qiling)');
      });
    }

    // Settings: shop info & admin credentials & CSV export
    if ($('shSaveSettingsForm')) {
      $('shSaveSettingsForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('setShopName').value.trim();
        const phone = $('setShopPhone').value.trim();
        const low_stock_limit = Math.max(0, Number($('setLowStock').value) || 0);
        if (!name) return;
        try {
          await sbFetch(`saas_shops?id=eq.${encodeURIComponent(session.shop.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name, phone, low_stock_limit }),
          });
          session.shop = { ...session.shop, name, phone, low_stock_limit };
          saveSession(session);
          applyShopPermissions();
          toast('Magazin sozlamalari saqlandi!');
        } catch (err) {
          toast(`Xatolik: ${err.message}`, true);
        }
      });
    }

    if ($('shSaveAdminCredForm')) {
      $('shSaveAdminCredForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const owner_name = $('setOwnerName').value.trim();
        const owner_login = $('setOwnerLogin').value.trim();
        const owner_password = $('setOwnerPass').value;
        if (!owner_name || !owner_login) return;
        if (owner_password && owner_password.length < 8) {
          toast('Parol kamida 8 ta belgi bo‘lsin!', true);
          return;
        }
        try {
          const res = await sbRpc('saas_update_owner_creds', {
            p_shop_id: session.shop.id,
            p_owner_name: owner_name,
            p_owner_login: owner_login,
            p_new_password: owner_password || '',
          });
          if (!res || !res.ok) {
            toast((res && res.error) || 'Yangilab bo‘lmadi', true);
            return;
          }
          session.shop = { ...session.shop, ...(res.shop || { owner_name, owner_login }) };
          if (!session.fromSuper) session.user = { ...session.user, name: owner_name };
          saveSession(session);
          applyShopPermissions();
          $('setOwnerPass').value = '';
          toast('Admin login/paroli shifrlab yangilandi!');
        } catch (err) {
          toast(`Xatolik: ${err.message}`, true);
        }
      });
    }

    if ($('shExportCsvBtn')) {
      $('shExportCsvBtn').addEventListener('click', () => {
        const adm = isShopAdmin();
        const myName = String(session?.user?.name || '').trim();
        const myId = session?.user?.id || '';
        const today = todayISO();
        const weekStart = addDaysISO(-6);
        const monthStart = `${today.slice(0, 7)}-01`;
        const inRange = (dStr) => {
          if (!dStr) return reportRange === 'all' && !reportFrom && !reportTo;
          if (reportFrom && dStr < reportFrom) return false;
          if (reportTo && dStr > reportTo) return false;
          if (reportRange === 'today') return dStr === today;
          if (reportRange === 'week') return dStr >= weekStart && dStr <= today;
          if (reportRange === 'month') return dStr >= monthStart && dStr <= today;
          return true;
        };
        const rq = reportSearch.trim().toLowerCase();
        const matchesSearch = (g) => {
          if (!rq) return true;
          const prods = g.items.map((i) => i.product_name || '').join(' ');
          return `${g.customer || ''} ${g.phone || ''} ${g.sellerName || ''} ${prods}`.toLowerCase().includes(rq);
        };

        const allGroups = groupByReceipt(shopData.income).filter((g) => inRange(g.date) && matchesSearch(g));
        const groups = adm
          ? allGroups
          : allGroups.filter((g) => {
              const isMySale = g.items.some((i) => (myId && i.seller_id === myId) || i.seller_name === myName);
              return isMySale || (g.settledBy && g.settledBy === myName);
            });

        let sumTotal = 0;
        let sumPaid = 0;
        let sumDebt = 0;
        const bodyRows = groups.map((g, idx) => {
          const isRet = g.method === 'returned';
          const isSettled = !isRet && g.debt <= 0 && Boolean(g.settledBy);
          if (!isRet) {
            sumTotal += Number(g.total || 0);
            sumPaid += Number(g.paid || 0);
            sumDebt += Number(g.debt || 0);
          }
          const prods = g.items.map((i) => `${escapeHtml(i.product_name)} (${i.qty})`).join(', ');
          const rowBg = isRet ? '#fef2f2' : (isSettled ? '#f5f3ff' : (idx % 2 === 1 ? '#f8fafc' : '#ffffff'));
          const strike = isRet ? 'text-decoration:line-through;color:#94a3b8;' : '';
          const statusTxt = isRet
            ? 'Qaytarilgan'
            : (g.debt > 0 ? 'Nasiya' : (isSettled ? `Yechildi · ${escapeHtml(g.settledBy)}` : 'To‘langan'));
          const statusColor = isRet ? '#b91c1c' : (g.debt > 0 ? '#b91c1c' : (isSettled ? '#6d28d9' : '#047857'));
          return `<tr style="background:${rowBg};">
            <td style="text-align:center;${strike}">${idx + 1}</td>
            <td style="${strike}">${escapeHtml(formatDateTime(g.soldAt))}</td>
            <td style="${strike}">${escapeHtml(g.sellerName || '—')}</td>
            <td style="${strike}"><b>${escapeHtml(g.customer || 'Oddiy mijoz')}</b></td>
            <td style="${strike}">${escapeHtml(g.phone || '—')}</td>
            <td style="${strike}">${prods}</td>
            <td class="num" style="font-weight:bold;${strike}">${Math.round(g.total)}</td>
            <td class="num" style="color:#047857;font-weight:bold;${strike}">${Math.round(g.paid)}</td>
            <td class="num" style="color:${g.debt > 0 ? '#b91c1c' : '#64748b'};font-weight:bold;${strike}">${Math.round(g.debt)}</td>
            <td style="color:${statusColor};font-weight:bold;">${statusTxt}</td>
            <td style="${strike}">${escapeHtml(g.note || '')}</td>
          </tr>`;
        }).join('');

        const shopName = escapeHtml(session?.shop?.name || 'MAGAZIN');
        const rangeLbl = reportFrom || reportTo
          ? `${reportFrom || '...'} — ${reportTo || '...'}`
          : (reportRange === 'today' ? 'Bugun' : reportRange === 'week' ? 'Shu hafta' : reportRange === 'month' ? 'Shu oy' : 'Hammasi');

        const xls = `\uFEFF<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8" />
<!--[if gte mso 9]><xml>
<x:ExcelWorkbook>
  <x:ExcelWorksheets>
    <x:ExcelWorksheet>
      <x:Name>Hisobot</x:Name>
      <x:WorksheetOptions>
        <x:DisplayGridlines/>
        <x:Print>
          <x:ValidPrinterInfo/>
          <x:PaperSizeIndex>9</x:PaperSizeIndex>
          <x:FitWidth>1</x:FitWidth>
          <x:FitHeight>0</x:FitHeight>
        </x:Print>
        <x:PageSetup>
          <x:Layout x:Orientation="Landscape"/>
          <x:PageMargins x:Bottom="0.4" x:Left="0.35" x:Right="0.35" x:Top="0.4"/>
        </x:PageSetup>
        <x:FitToPage/>
      </x:WorksheetOptions>
    </x:ExcelWorksheet>
  </x:ExcelWorksheets>
</x:ExcelWorkbook>
</xml><![endif]-->
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: Calibri, Arial, sans-serif; font-size: 10pt; color: #0f172a; }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; }
  th, td { border: 1px solid #94a3b8; padding: 6px 7px; vertical-align: middle; word-wrap: break-word; mso-number-format:"\@"; }
  th { background: #1e293b; color: #ffffff; font-weight: bold; text-align: center; font-size: 9.5pt; }
  .meta td { border: none; background: #ffffff; color: #334155; font-size: 9.5pt; padding: 3px 4px; }
  .title td { background: #0f172a; color: #fbbf24; font-size: 14pt; font-weight: bold; text-align: center; padding: 10px; border: 1px solid #0f172a; }
  .num { mso-number-format:"\#\,\#\#0"; text-align: right; white-space: nowrap; }
  .total td { background: #dbeafe; color: #0f172a; font-weight: bold; font-size: 10.5pt; border-top: 2px solid #0f172a; }
</style>
</head>
<body>
  <table>
    <colgroup>
      <col style="width:32px;" />
      <col style="width:115px;" />
      <col style="width:90px;" />
      <col style="width:110px;" />
      <col style="width:118px;" />
      <col style="width:205px;" />
      <col style="width:92px;" />
      <col style="width:92px;" />
      <col style="width:92px;" />
      <col style="width:95px;" />
      <col style="width:145px;" />
    </colgroup>
    <tr class="meta">
      <td colspan="5" style="text-align:left;"><b>Sana:</b> ${escapeHtml(today)} &nbsp;|&nbsp; <b>Davr:</b> ${escapeHtml(rangeLbl)}</td>
      <td colspan="6" style="text-align:right;"><b>Cheklar soni:</b> ${groups.filter((g) => g.method !== 'returned').length} ta</td>
    </tr>
    <tr class="title"><td colspan="11">${shopName} — SAVDO HISOBOTI</td></tr>
    <tr>
      <th>№</th>
      <th>Sana / Vaqt</th>
      <th>Sotuvchi</th>
      <th>Mijoz</th>
      <th>Telefon</th>
      <th>Mahsulotlar</th>
      <th>Jami (so‘m)</th>
      <th>Naqd (so‘m)</th>
      <th>Nasiya (so‘m)</th>
      <th>Holat</th>
      <th>Izoh / Chegirma</th>
    </tr>
    ${bodyRows || '<tr><td colspan="11" style="text-align:center;padding:12px;">Ma’lumot yo‘q</td></tr>'}
    <tr class="total">
      <td colspan="6" style="text-align:right;">JAMI (qaytarilganlarsiz):</td>
      <td class="num">${Math.round(sumTotal)}</td>
      <td class="num" style="color:#047857;">${Math.round(sumPaid)}</td>
      <td class="num" style="color:#b91c1c;">${Math.round(sumDebt)}</td>
      <td colspan="2"></td>
    </tr>
  </table>
</body>
</html>`;

        const blob = new Blob([xls], { type: 'application/vnd.ms-excel;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${session.shop.code || 'magazin'}-hisobot-${today}.xls`;
        a.click();
        URL.revokeObjectURL(url);
        toast('Excel jadval yuklab olindi!');
      });
    }

    // Emoji picker click
    if ($('prEmojiPicker')) {
      $('prEmojiPicker').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ep]');
        if (!btn) return;
        $('prEmoji').value = btn.dataset.ep;
      });
    }

    // 1. UNIFIED SERVER-SIDE LOGIN (Super-Admin / Shop Owner Admin / Seller)
    $('shopLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('loginErr').textContent = '';
      const login = $('loginUser').value.trim();
      const pass = $('loginPass').value;

      try {
        const res = await sbRpc('saas_login', { p_login: login, p_password: pass });
        if (!res || !res.ok) {
          $('loginErr').textContent = (res && res.error) || 'Login yoki parol noto‘g‘ri!';
          return;
        }
        if (res.mode === 'super') {
          saveSession({ mode: 'super', user: res.user || { name: 'Super-Admin', role: 'super' } });
          showShell('super');
          await loadSuperShops();
          return;
        }
        saveSession({ mode: 'shop', shop: res.shop, user: res.user });
        activeView = res.user?.role === 'admin' ? 'dash' : 'sell';
        showShell('shop');
        applyShopPermissions();
        await loadShopData();
        startOwnerSalesWatcher();
      } catch (err) {
        $('loginErr').textContent = `Xatolik: ${err.message}`;
      }
    });

    // Helper: 1) find /start token, 2) request Telegram contact, 3) verify own contact & send 4-digit OTP
    async function trySendUserTelegramOtp() {
      if (!pendingTgToken || !pendingOtp || pendingContactVerified) return false;
      if (!pendingTgChatId) {
        const found = await findTelegramChatByToken(pendingTgToken);
        if (!found) return false;
        pendingTgChatId = found.chatId;
        pendingTgStartUpdateId = found.updateId || 0;
      }
      if (!pendingContactAsked) {
        const asked = await sendTelegramContactRequest(
          pendingTgChatId,
          `👋 Assalomu alaykum!\n\nRo‘yxatdan o‘tish va akkauntingizni himoyalash uchun pastdagi «📱 Kontaktni yuborish» tugmasini bosing.`
        );
        if (asked) {
          pendingContactAsked = true;
          if ($('regOtpInfo')) {
            $('regOtpInfo').hidden = false;
            $('regOtpInfo').innerHTML = '📱 Endi Telegram botda <b>«Kontaktni yuborish»</b> tugmasini bosing!';
          }
          $('regErr2').textContent = '';
        }
      }
      const contact = await findTelegramContactByChat(pendingTgChatId, pendingTgStartUpdateId);
      if (!contact) return false;
      if (!contact.own || !contact.phone) {
        pendingTgStartUpdateId = contact.updateId;
        await sendTelegramContactRequest(
          pendingTgChatId,
          '❌ Iltimos, boshqa odamning emas, o‘zingizning kontaktingizni «📱 Kontaktni yuborish» tugmasi orqali yuboring!'
        );
        $('regErr2').textContent = 'Faqat o‘zingizning kontaktingizni yuboring!';
        return false;
      }
      pendingContactVerified = true;
      pendingReg.phone = `+${contact.phone}`;
      stopTgPoll();
      const sent = await sendTelegramTo(
        pendingTgChatId,
        `✅ Raqamingiz tasdiqlandi: ${pendingReg.phone}\n\n🔐 UzDokon SaaS tasdiqlash kodi: ${pendingOtp}\nLogin: ${pendingReg.ownerLogin}\n\nBu kodni saytdagi tasdiqlash oynasiga kiriting.`,
        { remove_keyboard: true }
      );
      if (sent) {
        if ($('regOtpInfo')) {
          $('regOtpInfo').hidden = false;
          $('regOtpInfo').innerHTML = `✅ Raqam tasdiqlandi (${escapeHtml(pendingReg.phone)})! 4 xonali kod Telegramingizga yuborildi!`;
        }
        $('regErr2').textContent = '';
        toast('4 xonali kod Telegramingizga yuborildi!');
      } else {
        $('regErr2').textContent = 'Kod yuborishda xatolik. Qayta urinib ko‘ring.';
      }
      return sent;
    }

    // 2. New Shop Registration (Step 1 -> Login, Password, Confirm Password)
    $('regFormStep1').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('regErr1').textContent = '';
      const ownerLogin = $('regOwnerLogin').value.trim();
      const ownerPass = $('regOwnerPass').value;
      const ownerPass2 = $('regOwnerPass2').value;
      const code = slugify(ownerLogin) || uid('shop').slice(0, 12);

      if (!ownerLogin) { $('regErr1').textContent = 'Loginni kiriting'; return; }
      if (ownerPass.length < 8) { $('regErr1').textContent = 'Parol kamida 8 ta belgi bo‘lsin'; return; }
      if (ownerPass !== ownerPass2) { $('regErr1').textContent = 'Parollar bir xil emas!'; return; }

      try {
        const chk = await sbRpc('saas_check_login_available', { p_login: ownerLogin, p_code: code });
        if (chk && chk.available === false) {
          $('regErr1').textContent = 'Bu login band! Boshqa login kiriting.';
          return;
        }
      } catch (err) {
        $('regErr1').textContent = `Xatolik: ${err.message}`;
        return;
      }

      pendingReg = { name: ownerLogin, code, ownerName: ownerLogin, phone: '', ownerLogin, ownerPass };
      pendingOtp = String(Math.floor(1000 + Math.random() * 9000)); // 4-digit OTP
      pendingTgToken = `reg_${Math.random().toString(36).slice(2, 10)}`;
      pendingTgChatId = null;
      pendingTgStartUpdateId = 0;
      pendingContactAsked = false;
      pendingContactVerified = false;

      // Save OTP request to Supabase so the 24/7 Telegram Webhook can reply immediately
      try {
        await sbFetch('saas_tg_otp', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            token: pendingTgToken,
            purpose: 'register',
            login: ownerLogin,
            expected_phone: '',
            otp: pendingOtp,
          }),
        });
      } catch {
        // Fallback: client polling still works if saas_tg_otp table is not yet created
      }

      $('regTgDeepLink').href = `tg://resolve?domain=${encodeURIComponent(botUsername)}&start=${encodeURIComponent(pendingTgToken)}`;
      if ($('regCheckTgBtn')) $('regCheckTgBtn').hidden = true;
      if ($('regOtpInfo')) { $('regOtpInfo').hidden = true; $('regOtpInfo').innerHTML = ''; }
      $('regOtpInput').value = '';
      $('regErr2').textContent = '';
      $('regFormStep1').hidden = true;
      $('regFormStep2').hidden = false;

      stopTgPoll();
      pendingTgPoll = setInterval(() => { trySendUserTelegramOtp(); }, 2500);
    });

    if ($('regTgDeepLink')) {
      $('regTgDeepLink').addEventListener('click', (e) => {
        e.preventDefault();
        if ($('regCheckTgBtn')) $('regCheckTgBtn').hidden = false;
        openTelegramBot(pendingTgToken);
      });
    }

    if ($('regCheckTgBtn')) {
      $('regCheckTgBtn').addEventListener('click', async () => {
        const btn = $('regCheckTgBtn');
        const prev = btn.textContent;
        $('regErr2').textContent = '';
        btn.disabled = true;
        btn.textContent = '⏳ Tekshirilmoqda...';
        try {
          if (pendingContactVerified && pendingTgChatId && pendingOtp) {
            const resent = await sendTelegramTo(
              pendingTgChatId,
              `🔐 UzDokon SaaS tasdiqlash kodi: ${pendingOtp}\nLogin: ${pendingReg.ownerLogin}\n\nBu kodni saytdagi tasdiqlash oynasiga kiriting.`,
              { remove_keyboard: true }
            );
            if (resent) {
              toast('4 xonali kod Telegramingizga qayta yuborildi!');
              return;
            }
          }
          const ok = await trySendUserTelegramOtp();
          if (!ok && !pendingContactAsked) {
            $('regErr2').textContent = 'Avval botda Start tugmasini bosing, keyin «Kontaktni yuborish»ni bosing.';
          } else if (!ok && pendingContactAsked && !pendingContactVerified) {
            $('regErr2').textContent = 'Telegram botda «📱 Kontaktni yuborish» tugmasini bosing!';
          }
        } finally {
          btn.disabled = false;
          btn.textContent = prev;
        }
      });
    }

    if ($('regBackBtn')) {
      $('regBackBtn').addEventListener('click', () => {
        stopTgPoll();
        $('regFormStep2').hidden = true;
        $('regFormStep1').hidden = false;
      });
    }

    // 3. FORGOT PASSWORD FLOW (Telegram Contact Verification + 4-digit OTP + bcrypt reset)
    let forgotLoginVal = '';
    let forgotExpectedPhone = '';
    let forgotOtp = null;
    let forgotTgToken = null;
    let forgotTgChatId = null;
    let forgotStartUpdateId = 0;
    let forgotContactAsked = false;
    let forgotContactVerified = false;

    async function trySendForgotTelegramOtp() {
      if (!forgotTgToken || !forgotOtp || forgotContactVerified) return false;
      if (!forgotTgChatId) {
        const found = await findTelegramChatByToken(forgotTgToken);
        if (!found) return false;
        forgotTgChatId = found.chatId;
        forgotStartUpdateId = found.updateId || 0;
      }
      if (!forgotContactAsked) {
        forgotContactAsked = true;
        await sendTelegramContactRequest(
          forgotTgChatId,
          `🔐 Parolni tiklash uchun pastdagi «📱 Kontaktni yuborish» tugmasini bosing.\n\nLogin: ${forgotLoginVal}`
        );
        if ($('forgotOtpInfo')) {
          $('forgotOtpInfo').hidden = false;
          $('forgotOtpInfo').innerHTML = '📱 Endi Telegram botda <b>«Kontaktni yuborish»</b> tugmasini bosing!';
        }
        $('forgotErr2').textContent = '';
        return false;
      }
      const contact = await findTelegramContactByChat(forgotTgChatId, forgotStartUpdateId);
      if (!contact) return false;
      if (!contact.own || !contact.phone) {
        forgotStartUpdateId = contact.updateId;
        await sendTelegramContactRequest(
          forgotTgChatId,
          '❌ Iltimos, boshqa odamning emas, o‘zingizning kontaktingizni «📱 Kontaktni yuborish» tugmasi orqali yuboring!'
        );
        $('forgotErr2').textContent = 'Faqat o‘zingizning kontaktingizni yuboring!';
        return false;
      }
      const expected = normalizePhone(forgotExpectedPhone);
      if (!expected) {
        stopTgPoll();
        await sendTelegramTo(
          forgotTgChatId,
          '❌ Bu akkauntga telefon raqam bog‘lanmagan. Parolni tiklash uchun administrator bilan bog‘laning.',
          { remove_keyboard: true }
        );
        $('forgotErr2').textContent = 'Bu akkauntga telefon raqam bog‘lanmagan!';
        return false;
      }
      if (contact.phone !== expected) {
        stopTgPoll();
        await sendTelegramTo(
          forgotTgChatId,
          '❌ Kechirasiz! Bu telefon raqam ushbu akkauntga bog‘lanmagan. Parolni tiklash rad etildi.',
          { remove_keyboard: true }
        );
        if ($('forgotOtpInfo')) {
          $('forgotOtpInfo').hidden = true;
          $('forgotOtpInfo').innerHTML = '';
        }
        $('forgotErr2').textContent = 'Bu Telegram raqam ushbu akkauntga bog‘lanmagan!';
        toast('Raqam mos kelmadi — tiklash rad etildi!', true);
        return false;
      }
      forgotContactVerified = true;
      stopTgPoll();
      const sent = await sendTelegramTo(
        forgotTgChatId,
        `✅ Raqamingiz tasdiqlandi!\n\n🔐 UzDokon SaaS parolni tiklash kodi: ${forgotOtp}\nLogin: ${forgotLoginVal}\n\nBu kodni saytdagi tasdiqlash oynasiga kiriting.`,
        { remove_keyboard: true }
      );
      if (sent) {
        if ($('forgotOtpInfo')) {
          $('forgotOtpInfo').hidden = false;
          $('forgotOtpInfo').innerHTML = '✅ Raqam tasdiqlandi! 4 xonali kod Telegramingizga yuborildi!';
        }
        $('forgotErr2').textContent = '';
        toast('4 xonali kod Telegramingizga yuborildi!');
      } else {
        $('forgotErr2').textContent = 'Kod yuborishda xatolik. Qayta urinib ko‘ring.';
      }
      return sent;
    }

    if ($('forgotOpenBtn')) {
      $('forgotOpenBtn').addEventListener('click', () => {
        $('forgotLogin').value = ($('loginUser').value || '').trim();
        $('forgotFormStep1').hidden = false;
        $('forgotFormStep2').hidden = true;
        setAuthTab('forgot');
      });
    }
    if ($('forgotBackLogin1')) $('forgotBackLogin1').addEventListener('click', () => setAuthTab('login'));
    if ($('forgotBackLogin2')) {
      $('forgotBackLogin2').addEventListener('click', () => {
        stopTgPoll();
        $('forgotFormStep2').hidden = true;
        $('forgotFormStep1').hidden = false;
      });
    }
    if ($('forgotFormStep1')) {
      $('forgotFormStep1').addEventListener('submit', async (e) => {
        e.preventDefault();
        $('forgotErr1').textContent = '';
        const login = $('forgotLogin').value.trim();
        if (!login) { $('forgotErr1').textContent = 'Loginni kiriting'; return; }
        if (login.toLowerCase() === 'superadmin') {
          $('forgotErr1').textContent = 'Super-Admin parolini faqat Supabase bazasidan tiklash mumkin!';
          return;
        }
        try {
          const chk = await sbRpc('saas_is_login_taken', { p_login: login });
          if (!chk) {
            $('forgotErr1').textContent = 'Bunday login topilmadi!';
            return;
          }
          const rows = await sbFetch(`saas_shops?select=owner_login,phone&owner_login=ilike.${encodeURIComponent(login)}&limit=1`);
          const shopRow = Array.isArray(rows) && rows.length ? rows[0] : null;
          if (!shopRow) {
            $('forgotErr1').textContent = 'Sotuvchi parolini faqat magazin egasi yangilashi mumkin!';
            return;
          }
          if (!normalizePhone(shopRow.phone)) {
            $('forgotErr1').textContent = 'Bu akkauntga telefon raqam bog‘lanmagan. Administrator bilan bog‘laning!';
            return;
          }
          forgotExpectedPhone = shopRow.phone;
        } catch (err) {
          $('forgotErr1').textContent = `Xatolik: ${err.message}`;
          return;
        }
        forgotLoginVal = login;
        forgotOtp = String(Math.floor(1000 + Math.random() * 9000));
        forgotTgToken = `rst_${Math.random().toString(36).slice(2, 10)}`;
        forgotTgChatId = null;
        forgotStartUpdateId = 0;
        forgotContactAsked = false;
        forgotContactVerified = false;

        // Save OTP request to Supabase so the 24/7 Telegram Webhook can reply immediately
        try {
          await sbFetch('saas_tg_otp', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              token: forgotTgToken,
              purpose: 'reset',
              login,
              expected_phone: forgotExpectedPhone,
              otp: forgotOtp,
            }),
          });
        } catch {
          // Fallback: client polling still works if saas_tg_otp table is not yet created
        }

        $('forgotTgDeepLink').href = `tg://resolve?domain=${encodeURIComponent(botUsername)}&start=${encodeURIComponent(forgotTgToken)}`;
        if ($('forgotCheckTgBtn')) $('forgotCheckTgBtn').hidden = true;
        if ($('forgotOtpInfo')) { $('forgotOtpInfo').hidden = true; $('forgotOtpInfo').innerHTML = ''; }
        $('forgotOtpInput').value = '';
        $('forgotNewPass').value = '';
        $('forgotNewPass2').value = '';
        $('forgotErr2').textContent = '';
        $('forgotFormStep1').hidden = true;
        $('forgotFormStep2').hidden = false;

        stopTgPoll();
        pendingTgPoll = setInterval(() => { trySendForgotTelegramOtp(); }, 2500);
      });
    }
    if ($('forgotTgDeepLink')) {
      $('forgotTgDeepLink').addEventListener('click', (e) => {
        e.preventDefault();
        if ($('forgotCheckTgBtn')) $('forgotCheckTgBtn').hidden = false;
        openTelegramBot(forgotTgToken);
      });
    }
    if ($('forgotCheckTgBtn')) {
      $('forgotCheckTgBtn').addEventListener('click', async () => {
        const btn = $('forgotCheckTgBtn');
        const prev = btn.textContent;
        $('forgotErr2').textContent = '';
        btn.disabled = true;
        btn.textContent = '⏳ Tekshirilmoqda...';
        try {
          if (forgotContactVerified && forgotTgChatId && forgotOtp) {
            const resent = await sendTelegramTo(
              forgotTgChatId,
              `🔐 UzDokon SaaS parolni tiklash kodi: ${forgotOtp}\nLogin: ${forgotLoginVal}\n\nBu kodni saytdagi tasdiqlash oynasiga kiriting.`,
              { remove_keyboard: true }
            );
            if (resent) {
              toast('4 xonali kod Telegramingizga qayta yuborildi!');
              return;
            }
          }
          const ok = await trySendForgotTelegramOtp();
          if (!ok && !forgotContactAsked) {
            $('forgotErr2').textContent = 'Avval botda Start tugmasini bosing, keyin «Kontaktni yuborish»ni bosing.';
          } else if (!ok && forgotContactAsked && !forgotContactVerified) {
            $('forgotErr2').textContent = 'Telegram botda «📱 Kontaktni yuborish» tugmasini bosing!';
          }
        } finally {
          btn.disabled = false;
          btn.textContent = prev;
        }
      });
    }
    if ($('forgotFormStep2')) {
      $('forgotFormStep2').addEventListener('submit', async (e) => {
        e.preventDefault();
        $('forgotErr2').textContent = '';
      if (!forgotContactVerified && forgotTgToken) {
        try {
          const rows = await sbFetch(`saas_tg_otp?select=verified,verified_phone&token=eq.${encodeURIComponent(forgotTgToken)}&limit=1`);
          if (Array.isArray(rows) && rows[0]?.verified) forgotContactVerified = true;
        } catch {}
      }
      if (!forgotContactVerified) {
          $('forgotErr2').textContent = 'Avval Telegram botda kontaktingizni tasdiqlang!';
          return;
        }
        if ($('forgotOtpInput').value.trim() !== forgotOtp) {
          $('forgotErr2').textContent = '4 xonali tasdiqlash kodi noto‘g‘ri!';
          return;
        }
        const p1 = $('forgotNewPass').value;
        const p2 = $('forgotNewPass2').value;
        if (p1.length < 8) { $('forgotErr2').textContent = 'Yangi parol kamida 8 ta belgi bo‘lsin!'; return; }
        if (p1 !== p2) { $('forgotErr2').textContent = 'Parollar bir xil emas!'; return; }

        stopTgPoll();
        try {
          const res = await sbRpc('saas_reset_password', { p_login: forgotLoginVal, p_new_password: p1 });
          if (!res || !res.ok) {
            $('forgotErr2').textContent = (res && res.error) || 'Parolni yangilab bo‘lmadi!';
            return;
          }
          forgotOtp = null;
          forgotTgToken = null;
          forgotTgChatId = null;
          $('loginUser').value = forgotLoginVal;
          $('loginPass').value = '';
          setAuthTab('login');
          toast('Parol muvaffaqiyatli yangilandi! Endi kirishingiz mumkin.');
        } catch (err) {
          $('forgotErr2').textContent = `Xatolik: ${err.message}`;
        }
      });
    }

    // Step 2 -> verify 4-digit OTP and open new isolated shop
    $('regFormStep2').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('regErr2').textContent = '';
      if (!pendingReg) return;
      if (!pendingContactVerified && pendingTgToken) {
        try {
          const rows = await sbFetch(`saas_tg_otp?select=verified,verified_phone&token=eq.${encodeURIComponent(pendingTgToken)}&limit=1`);
          if (Array.isArray(rows) && rows[0]?.verified) {
            pendingContactVerified = true;
            if (rows[0].verified_phone) pendingReg.phone = rows[0].verified_phone;
          }
        } catch {}
      }
      if (!pendingContactVerified) {
        $('regErr2').textContent = 'Avval Telegram botda kontaktingizni tasdiqlang!';
        return;
      }
      if ($('regOtpInput').value.trim() !== pendingOtp) {
        $('regErr2').textContent = '4 xonali tasdiqlash kodi noto‘g‘ri!';
        return;
      }
      stopTgPoll();
      const shopId = uid('shop');
      const expDate = addDaysISO(30);
      try {
        const res = await sbRpc('saas_register_shop', {
          p_id: shopId,
          p_code: pendingReg.code,
          p_name: pendingReg.name,
          p_owner_name: pendingReg.ownerName,
          p_owner_login: pendingReg.ownerLogin,
          p_owner_password: pendingReg.ownerPass,
          p_phone: pendingReg.phone,
          p_expires_at: expDate,
        });
        if (!res || !res.ok || !res.shop) {
          $('regErr2').textContent = (res && res.error) || 'Saqlash xatosi!';
          return;
        }
        const newShop = res.shop;
        // Notify Super-Admin ONLY about the new shop (NOT the OTP code)
        sendTelegram(`🏪 Yangi magazin ochildi!\nNomi: ${newShop.name}\nKodi: ${newShop.code}\nEgasi: ${newShop.owner_name} (${newShop.phone})`);
        saveSession({ mode: 'shop', shop: newShop, user: { id: `owner_${shopId}`, name: newShop.owner_name, role: 'admin' } });
        pendingReg = null;
        pendingOtp = null;
        pendingTgToken = null;
        pendingTgChatId = null;
        activeView = 'dash';
        showShell('shop');
        applyShopPermissions();
        await loadShopData();
        startOwnerSalesWatcher();
        toast(`${newShop.name} ochildi! 30 kun bepul faol.`);
      } catch (err) {
        $('regErr2').textContent = `Saqlash xatosi: ${err.message}`;
      }
    });

    $('superLogoutBtn').addEventListener('click', () => { saveSession(null); showShell('auth'); });
    $('superRefreshBtn').addEventListener('click', loadSuperShops);
    $('superShopsBody').addEventListener('click', async (e) => {
      const openBtn = e.target.closest('[data-sup-open]');
      const ext = e.target.closest('[data-sup-ext]');
      const tog = e.target.closest('[data-sup-tog]');
      const del = e.target.closest('[data-sup-del]');
      if (openBtn) {
        const shop = superShops.find((s) => s.id === openBtn.dataset.supOpen);
        if (!shop) return;
        saveSession({
          mode: 'shop',
          fromSuper: true,
          shop,
          user: { id: `super_${shop.id}`, name: 'Super-Admin', role: 'admin' },
        });
        activeView = 'dash';
        showShell('shop');
        applyShopPermissions();
        await loadShopData();
      } else if (ext) {
        await sbFetch(`saas_shops?id=eq.${encodeURIComponent(ext.dataset.supExt)}`, { method: 'PATCH', body: JSON.stringify({ expires_at: addDaysISO(30), active: true }) });
        toast('Obuna +30 kunga uzaytirildi!');
        loadSuperShops();
      } else if (tog) {
        const nextAct = tog.dataset.act !== '1';
        await sbFetch(`saas_shops?id=eq.${encodeURIComponent(tog.dataset.supTog)}`, { method: 'PATCH', body: JSON.stringify({ active: nextAct }) });
        toast(nextAct ? 'Magazin ochildi!' : 'Magazin bloklandi!');
        loadSuperShops();
      } else if (del) {
        const ok = await askIconConfirm();
        if (!ok) return;
        await sbFetch(`saas_shops?id=eq.${encodeURIComponent(del.dataset.supDel)}`, { method: 'DELETE' });
        toast('Magazin o‘chirildi');
        loadSuperShops();
      }
    });

    // Shop Nav & Logout (or return to Super-Admin)
    document.querySelectorAll('#shopShell .nav-btn').forEach((b) => b.addEventListener('click', () => switchShopView(b.dataset.view)));
    $('shLogoutBtn').addEventListener('click', async () => {
      if (session?.fromSuper) {
        saveSession({ mode: 'super', user: { name: 'Super-Admin', role: 'super' } });
        cart = [];
        showShell('super');
        await loadSuperShops();
        return;
      }
      const ok = await askIconConfirm();
      if (ok) { stopOwnerSalesWatcher(); saveSession(null); cart = []; showShell('auth'); }
    });
    $('shSyncBtn').addEventListener('click', loadShopData);

    // Sell POS events
    $('shSearch').addEventListener('input', (e) => { searchQ = e.target.value; renderSellView(); });
    $('shProdGrid').addEventListener('click', (e) => {
      const inc = e.target.closest('[data-pinc]');
      const dec = e.target.closest('[data-pdec]');
      if (e.target.closest('[data-pqty]') || e.target.closest('[data-pamt]')) return;
      if (inc) { const id = inc.dataset.pinc; const ex = cart.find((c) => c.id === id); setCartQty(id, (ex ? ex.qty : 0) + 1); renderSellView(); }
      if (dec) { const id = dec.dataset.pdec; const ex = cart.find((c) => c.id === id); if (ex) setCartQty(id, ex.qty - 1); renderSellView(); }
    });
    $('shProdGrid').addEventListener('input', (e) => {
      const qInp = e.target.closest('[data-pqty]');
      const aInp = e.target.closest('[data-pamt]');
      if (qInp) {
        const pid = qInp.dataset.pqty;
        const qty = Math.max(0, Number(qInp.value) || 0);
        setCartQty(pid, qty);
        const p = shopData.products.find((x) => x.id === pid);
        const card = qInp.closest('.prod-card');
        if (card) {
          card.classList.toggle('in-cart', qty > 0);
          const amtBox = card.querySelector('[data-pamt]');
          if (amtBox && p) amtBox.value = qty > 0 ? Math.round(qty * Number(p.price)) : '';
        }
        refreshCartSidebar();
        return;
      }
      if (aInp) {
        const pid = aInp.dataset.pamt;
        const p = shopData.products.find((x) => x.id === pid);
        if (!p || !(Number(p.price) > 0)) return;
        const amt = Math.max(0, Number(aInp.value) || 0);
        const card = aInp.closest('.prod-card');
        if (isMeasurableUnit(p.unit)) {
          // Weight/length/volume units (kg, g, m, sm, litr, kv.m): keep recalculating qty from entered sum
          const qty = amt > 0 ? Number((amt / Number(p.price)).toFixed(3)) : 0;
          setCartQty(pid, qty);
          if (card) {
            card.classList.toggle('in-cart', qty > 0);
            const qtyBox = card.querySelector('[data-pqty]');
            if (qtyBox) qtyBox.value = qty > 0 ? qty : '';
          }
        } else {
          // Piece/discrete units (dona, etc.): keep qty unchanged when editing sum
          if (aInp.value === '') {
            const ex = cart.find((c) => c.id === pid);
            if (ex) ex.customTotal = null;
          } else {
            const ex = setCartCustomTotal(pid, amt);
            if (card && ex) {
              card.classList.toggle('in-cart', ex.qty > 0);
              const qtyBox = card.querySelector('[data-pqty]');
              if (qtyBox) qtyBox.value = ex.qty > 0 ? ex.qty : '';
            }
          }
        }
        refreshCartSidebar();
      }
    });
    $('shClearCart').addEventListener('click', () => { cart = []; renderSellView(); });

    if ($('shFloatHisobBtn')) {
      $('shFloatHisobBtn').addEventListener('click', () => {
        const card = $('shCartCard');
        if (!card) return;
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('hisob-flash');
        void card.offsetWidth;
        card.classList.add('hisob-flash');
        setTimeout(() => card.classList.remove('hisob-flash'), 1200);
      });
    }

    $('shOpenReceipt').addEventListener('click', () => {
      pendingOrderCheckout = null;
      if ($('rcpDelivWrap')) $('rcpDelivWrap').hidden = false;
      if ($('rcpDelivChk')) $('rcpDelivChk').checked = false;
      if ($('rcpDelivBox')) $('rcpDelivBox').hidden = true;
      if ($('rcpDelivAmt')) $('rcpDelivAmt').value = '';
      const tot = getRawCartTotal();
      renderCartRcpPaper();
      $('rcpDiscPct').value = '';
      $('rcpFinalIn').value = tot;
      $('rcpPaidIn').value = $('shPayMethod').value === 'debt' ? 0 : tot;
      $('rcpCustIn').value = $('shCustomer').value.trim();
      $('rcpPhoneIn').value = $('shPhone').value.trim();
      updateRcpCalc();
      $('rcpModal').hidden = false;
    });
    if ($('rcpDelivChk')) {
      $('rcpDelivChk').addEventListener('change', (e) => {
        if ($('rcpDelivBox')) $('rcpDelivBox').hidden = !e.target.checked;
        if (!e.target.checked && $('rcpDelivAmt')) $('rcpDelivAmt').value = '';
        renderCartRcpPaper();
        syncRcpFromPct();
      });
    }
    if ($('rcpDelivAmt')) {
      $('rcpDelivAmt').addEventListener('input', () => {
        renderCartRcpPaper();
        syncRcpFromPct();
      });
      $('rcpDelivAmt').addEventListener('focusin', (e) => { try { e.target.select(); } catch {} });
    }
    $('rcpDiscPct').addEventListener('input', syncRcpFromPct);
    $('rcpFinalIn').addEventListener('input', syncRcpFromFinal);
    $('rcpPaidIn').addEventListener('input', updateRcpCalc);

    let isSavingSale = false;
    $('rcpConfirmBtn').addEventListener('click', async () => {
      if (isSavingSale || (!cart.length && !pendingOrderCheckout)) return;
      const ordSnap = pendingOrderCheckout;
      const { rawTotal, extra, discountable } = getRcpBreakdown();
      const finalTotal = Math.max(extra, Math.min(rawTotal, Number($('rcpFinalIn').value) || 0));
      const discAmt = Math.max(0, Math.min(discountable, rawTotal - finalTotal));
      const discPct = discountable > 0 ? Math.round((discAmt / discountable) * 10000) / 100 : 0;
      const paid = Math.max(0, Math.min(finalTotal, Number($('rcpPaidIn').value) || 0));
      const debt = Math.max(0, finalTotal - paid);
      const customer = $('rcpCustIn').value.trim() || (ordSnap ? (ordSnap.customer || '') : $('shCustomer').value.trim());
      const phone = $('rcpPhoneIn').value.trim() || (ordSnap ? (ordSnap.phone || '') : $('shPhone').value.trim());
      if (debt > 0 && (!customer || phone.replace(/\D/g, '').length < 7)) {
        toast('Nasiya uchun ism va telefon shart!', true);
        return;
      }

      isSavingSale = true;
      const confirmBtn = $('rcpConfirmBtn');
      const prevLabel = confirmBtn.textContent;
      confirmBtn.disabled = true;
      confirmBtn.textContent = '⏳ Saqlanmoqda...';

      try {
        if (ordSnap) {
          const rcpNo = `ORD-${uid('r')}`;
          const nowISO = new Date().toISOString();
          const dateStr = todayISO();
          const items = Array.isArray(ordSnap.items) ? ordSnap.items : [];
          const { deliv, labor } = getOrderDeliveryAndLabor(ordSnap);
          const allLines = items.map((it) => {
            const c = calcOrderItem(it);
            const unitStr = it.type === 'kg' ? 'kg' : (it.type === 'length' ? (it.unit || 'm') : (it.type === 'area' ? 'm²' : 'dona'));
            const qtyVal = it.type === 'kg' ? (Number(it.kg) || 0) : (it.type === 'area' ? Number(c.area.toFixed(2)) : (it.type === 'length' ? Number(c.lengthM.toFixed(2)) : (Number(it.qty) || 0)));
            return { name: it.name || 'Buyurtma mahsuloti', unit: unitStr, qty: qtyVal, price: Number(it.price) || 0, raw: c.total, desc: c.desc };
          });
          if (labor > 0) allLines.push({ name: 'Usta haqi', unit: 'xizmat', qty: 1, price: labor, raw: labor, desc: 'Usta haqi' });
          if (deliv > 0) allLines.push({ name: 'Yetkazib berish', unit: 'xizmat', qty: 1, price: deliv, raw: deliv, desc: 'Yetkazib berish' });
          const summary = allLines.map((l) => `${l.name} (${l.desc})`).join(', ');
          const discNote = discAmt > 0 ? `Buyurtma · Chegirma: ${discPct}% (−${formatMoney(discAmt)})` : 'Buyurtma';

          const incomeRows = [];
          for (let i = 0; i < allLines.length; i++) {
            const l = allLines[i];
            incomeRows.push({
              id: uid('inc'), shop_id: session.shop.id, receipt_no: rcpNo, product_id: null,
              product_name: l.name, unit: l.unit, qty: l.qty, price: l.price, total: Math.round(l.raw),
              paid_amount: i === 0 ? paid : 0, debt_amount: i === 0 ? debt : 0,
              method: debt > 0 && paid === 0 ? 'debt' : 'cash',
              date: dateStr, sold_at: nowISO, customer, phone, note: i === 0 ? discNote : '',
              seller_id: session.user.id, seller_name: session.user.name,
            });
          }
          if (discAmt > 0) {
            incomeRows.push({
              id: uid('inc'), shop_id: session.shop.id, receipt_no: rcpNo, product_id: null,
              product_name: `Chegirma (${discPct}%)`, unit: 'chegirma', qty: 1, price: -Math.round(discAmt), total: -Math.round(discAmt),
              paid_amount: 0, debt_amount: 0,
              method: debt > 0 && paid === 0 ? 'debt' : 'cash',
              date: dateStr, sold_at: nowISO, customer, phone, note: '',
              seller_id: session.user.id, seller_name: session.user.name,
            });
          }
          const debtRow = debt > 0
            ? {
                id: uid('dbt'), shop_id: session.shop.id, receipt_no: rcpNo, customer, phone,
                items_summary: summary, total: finalTotal, paid, remaining: debt, date: dateStr, sold_at: nowISO,
                seller_id: session.user.id, seller_name: session.user.name, note: discNote,
                payments: paid > 0 ? [{ amount: paid, date: dateStr, time: nowISO, by: session.user.name }] : [],
              }
            : null;

          try {
            for (const row of incomeRows) {
              await sbFetch('saas_income', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(row) });
            }
            if (debtRow) {
              await sbFetch('saas_debts', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(debtRow) });
            }
          } catch {
            const q = loadQueue();
            q.push({ stockUpdates: [], incomeRows, debtRow, createdAt: nowISO });
            saveQueue(q);
            shopData.income = [...incomeRows, ...shopData.income];
            if (debtRow) shopData.debts = [debtRow, ...shopData.debts];
            saveShopCache();
          }

          ordSnap.prev_status = ordSnap.status && ordSnap.status !== 'done' ? ordSnap.status : 'ready';
          ordSnap.status = 'done';
          ordSnap.delivered_date = dateStr;
          ordSnap.delivered_by = session.user.name;
          ordSnap.status_by = { ...(ordSnap.status_by || {}), done: session.user.name };
          ordSnap.receipt_no = rcpNo;
          ordSnap.discount = discAmt;
          ordSnap.final_total = finalTotal;
          saveOrdersLocal(shopData.orders);
          try { await sbFetch(`saas_orders?id=eq.${encodeURIComponent(ordSnap.id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'done', discount: discAmt, final_total: finalTotal }) }); } catch {}

          pendingOrderCheckout = null;
          $('rcpModal').hidden = true;
          updateOrderBadge();
          if (typeof playCashRegisterSound === 'function') playCashRegisterSound();
          toast(debt > 0 ? `Buyurtma hisobga o‘tdi! Naqd: ${formatMoney(paid)}, Nasiya: ${formatMoney(debt)}` : 'Yetkazib berildi — hisobga qo‘shildi! 🏆');
          await loadShopData();
          return;
        }

        const cartDelivAmt = getRcpDelivAmt();
        const cartSnapshot = cart.slice();
        cart = [];
        $('shOpenReceipt').disabled = true;

        const rcpNo = uid('rcp');
        const nowISO = new Date().toISOString();
        const dateStr = todayISO();
        const summary = cartSnapshot.map((c) => `${c.name} (${c.qty})`).join(', ') + (cartDelivAmt > 0 ? `, Yetkazib berish (${formatMoney(cartDelivAmt)})` : '');
        const discNote = discAmt > 0 ? `Chegirma: ${discPct}% (−${formatMoney(discAmt)})` : '';

        // Build income rows, stock updates, and optional debt row (keep exact item/delivery prices; discount only off grand total)
        const incomeRows = [];
        const stockUpdates = [];
        for (let i = 0; i < cartSnapshot.length; i++) {
          const c = cartSnapshot[i];
          const lineRaw = Math.round(getCartItemTotal(c));
          const prod = shopData.products.find((p) => p.id === c.id);
          if (prod) {
            prod.stock = Math.max(0, Number((Number(prod.stock) - c.qty).toFixed(3)));
            stockUpdates.push({ id: prod.id, stock: prod.stock });
          }
          incomeRows.push({
            id: uid('inc'), shop_id: session.shop.id, receipt_no: rcpNo, product_id: c.id,
            product_name: c.name, unit: c.unit, qty: c.qty, price: c.price, total: lineRaw,
            paid_amount: i === 0 ? paid : 0, debt_amount: i === 0 ? debt : 0,
            method: debt > 0 && paid === 0 ? 'debt' : $('shPayMethod').value,
            date: dateStr, sold_at: nowISO, customer, phone, note: i === 0 ? discNote : '',
            seller_id: session.user.id, seller_name: session.user.name,
          });
        }
        if (cartDelivAmt > 0) {
          incomeRows.push({
            id: uid('inc'), shop_id: session.shop.id, receipt_no: rcpNo, product_id: null,
            product_name: 'Yetkazib berish', unit: 'xizmat', qty: 1, price: Math.round(cartDelivAmt), total: Math.round(cartDelivAmt),
            paid_amount: cartSnapshot.length === 0 ? paid : 0, debt_amount: cartSnapshot.length === 0 ? debt : 0,
            method: debt > 0 && paid === 0 ? 'debt' : $('shPayMethod').value,
            date: dateStr, sold_at: nowISO, customer, phone, note: cartSnapshot.length === 0 ? discNote : '',
            seller_id: session.user.id, seller_name: session.user.name,
          });
        }
        if (discAmt > 0) {
          incomeRows.push({
            id: uid('inc'), shop_id: session.shop.id, receipt_no: rcpNo, product_id: null,
            product_name: `Chegirma (${discPct}%)`, unit: 'chegirma', qty: 1, price: -Math.round(discAmt), total: -Math.round(discAmt),
            paid_amount: 0, debt_amount: 0,
            method: debt > 0 && paid === 0 ? 'debt' : $('shPayMethod').value,
            date: dateStr, sold_at: nowISO, customer, phone, note: '',
            seller_id: session.user.id, seller_name: session.user.name,
          });
        }
        const debtRow = debt > 0
          ? {
              id: uid('dbt'), shop_id: session.shop.id, receipt_no: rcpNo, customer, phone,
              items_summary: summary, total: finalTotal, paid, remaining: debt, date: dateStr, sold_at: nowISO,
              seller_id: session.user.id, seller_name: session.user.name, note: discNote,
              payments: paid > 0 ? [{ amount: paid, date: dateStr, time: nowISO, by: session.user.name }] : [],
            }
          : null;

        let savedOffline = false;
        try {
          for (const su of stockUpdates) {
            await sbFetch(`saas_products?id=eq.${encodeURIComponent(su.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ stock: su.stock }),
            });
          }
          for (const row of incomeRows) {
            await sbFetch('saas_income', {
              method: 'POST', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(row),
            });
          }
          if (debtRow) {
            await sbFetch('saas_debts', {
              method: 'POST', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(debtRow),
            });
          }
        } catch {
          // Offline queue fallback: save locally and sync automatically when internet returns
          const q = loadQueue();
          q.push({ stockUpdates, incomeRows, debtRow, createdAt: nowISO });
          saveQueue(q);
          shopData.income = [...incomeRows, ...shopData.income];
          if (debtRow) shopData.debts = [debtRow, ...shopData.debts];
          saveShopCache();
          savedOffline = true;
        }

        $('shCustomer').value = '';
        $('shPhone').value = '';
        $('rcpModal').hidden = true;
        if (savedOffline) {
          toast('Internet yo‘q — savdo oflayn saqlandi! Internet kelganda yuboriladi.');
          renderShopActive();
        } else {
          toast(debt > 0 ? `Saqlandi! Naqd: ${formatMoney(paid)}, Nasiya: ${formatMoney(debt)}` : 'Sotuv saqlandi!');
          await loadShopData();
        }
      } finally {
        isSavingSale = false;
        confirmBtn.disabled = false;
        confirmBtn.textContent = prevLabel;
      }
    });

    // Debt Payoff (any seller in that shop!)
    $('shDebtsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pay-d]');
      if (!btn) return;
      const d = shopData.debts.find((x) => x.id === btn.dataset.payD);
      if (!d) return;
      $('payDebtId').value = d.id;
      $('payInfo').textContent = `${d.customer} (${d.phone || '—'}) — qoldiq: ${formatMoney(d.remaining)}`;
      $('payAmt').value = d.remaining;
      $('payModal').hidden = false;
    });
    $('payForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = shopData.debts.find((x) => x.id === $('payDebtId').value);
      if (!d) return;
      const amt = Math.min(Number(d.remaining) || 0, Math.max(0, Number($('payAmt').value) || 0));
      if (!(amt > 0)) return;
      const nowISO = new Date().toISOString();
      const newPaid = Number(d.paid || 0) + amt;
      const newRem = Math.max(0, Number(d.total || 0) - newPaid);
      const pays = [...(Array.isArray(d.payments) ? d.payments : []), { amount: amt, date: todayISO(), time: nowISO, by: session.user.name }];
      // Update debt in-place; do NOT insert a separate row into saas_income
      await sbFetch(`saas_debts?id=eq.${encodeURIComponent(d.id)}`, { method: 'PATCH', body: JSON.stringify({ paid: newPaid, remaining: newRem, payments: pays }) });
      $('payModal').hidden = true;
      toast(newRem <= 0 ? `Nasiya yechildi (${session.user.name})!` : `${formatMoney(amt)} yechildi!`);
      await loadShopData();
    });

    // Buy (Expenses) — open modal + filter + category/custom + delivery toggle
    if ($('buyCatFilter')) {
      $('buyCatFilter').addEventListener('change', (e) => {
        buyCatFilter = e.target.value || '__all__';
        renderShopActive();
      });
    }
    if ($('buyCat')) {
      $('buyCat').addEventListener('change', (e) => {
        const isOther = e.target.value === 'Boshqalar';
        if ($('buyCatCustomWrap')) $('buyCatCustomWrap').hidden = !isOther;
        if ($('buyCatCustom')) {
          $('buyCatCustom').required = isOther;
          if (isOther) $('buyCatCustom').focus();
          else $('buyCatCustom').value = '';
        }
      });
    }
    if ($('editBuyCat')) {
      $('editBuyCat').addEventListener('change', (e) => {
        const isOther = e.target.value === 'Boshqalar';
        if ($('editBuyCatCustomWrap')) $('editBuyCatCustomWrap').hidden = !isOther;
        if ($('editBuyCatCustom')) {
          $('editBuyCatCustom').required = isOther;
          if (isOther) $('editBuyCatCustom').focus();
          else $('editBuyCatCustom').value = '';
        }
      });
    }
    if ($('openBuyModalBtn')) {
      $('openBuyModalBtn').addEventListener('click', () => {
        $('shBuyForm').reset();
        $('buyQty').value = 1;
        $('buyUnit').value = 'dona';
        applyExpCategoryToForm('Umumiy', $('buyCat'), $('buyCatCustomWrap'), $('buyCatCustom'));
        if ($('buyDelivChk')) $('buyDelivChk').checked = false;
        if ($('buyDelivBox')) $('buyDelivBox').hidden = true;
        if ($('buyAddModal')) $('buyAddModal').hidden = false;
      });
    }
    if ($('buyDelivChk')) {
      $('buyDelivChk').addEventListener('change', (e) => {
        if ($('buyDelivBox')) $('buyDelivBox').hidden = !e.target.checked;
      });
    }
    if ($('editBuyDelivChk')) {
      $('editBuyDelivChk').addEventListener('change', (e) => {
        if ($('editBuyDelivBox')) $('editBuyDelivBox').hidden = !e.target.checked;
      });
    }

    $('shBuyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const qty = Number($('buyQty').value) || 0;
      const price = Number($('buyPrice').value) || 0;
      const delivOn = Boolean($('buyDelivChk')?.checked);
      const delivAmt = delivOn ? (Math.max(0, Number($('buyDelivAmt')?.value) || 0)) : 0;
      const delivCar = delivOn ? String($('buyDelivCar')?.value || '').trim() : '';
      const category = resolveExpCategory($('buyCat'), $('buyCatCustom'));
      await sbFetch('saas_expenses', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: uid('exp'), shop_id: session.shop.id, name: $('buyName').value.trim(), qty,
          unit: $('buyUnit').value.trim() || 'dona', price, total: Math.round(qty * price),
          date: todayISO(), supplier: $('buySupplier').value.trim(),
          note: encodeExpNote(delivOn, delivAmt, delivCar, category),
          user_name: session.user.name,
        }),
      });
      $('shBuyForm').reset();
      $('buyQty').value = 1;
      $('buyUnit').value = 'dona';
      applyExpCategoryToForm('Umumiy', $('buyCat'), $('buyCatCustomWrap'), $('buyCatCustom'));
      if ($('buyDelivBox')) $('buyDelivBox').hidden = true;
      if ($('buyAddModal')) $('buyAddModal').hidden = true;
      toast('Xarid saqlandi!');
      await loadShopData();
    });

    // Orders (Buyurtmalar) events
    if ($('openOrderModalBtn')) {
      $('openOrderModalBtn').addEventListener('click', () => openOrderModal(null));
    }
    if ($('ordFilterBar')) {
      $('ordFilterBar').addEventListener('click', (e) => {
        const b = e.target.closest('[data-ofilt]');
        if (!b) return;
        orderFilter = b.dataset.ofilt;
        document.querySelectorAll('#ordFilterBar [data-ofilt]').forEach((x) => {
          x.classList.toggle('btn-primary', x === b);
          x.classList.toggle('btn-outline', x !== b);
        });
        renderOrdersView();
      });
    }
    if ($('ordSearchIn')) {
      $('ordSearchIn').addEventListener('input', (e) => {
        orderSearch = e.target.value;
        renderOrdersView();
      });
    }
    if ($('ordAddItemBtn')) {
      $('ordAddItemBtn').addEventListener('click', () => {
        const lastType = ordDraftItems.length ? ordDraftItems[0].type : 'area';
        ordDraftItems.unshift(makeOrderItem(lastType));
        ordAnimIndex = 0;
        renderOrderDraftItems();
        requestAnimationFrame(() => {
          const head = document.querySelector('#orderModal .ord-items-head');
          if (head && head.scrollIntoView) {
            head.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
      });
    }
    if ($('ordItemsList')) {
      $('ordItemsList').addEventListener('click', (e) => {
        const tBtn = e.target.closest('[data-oi-type]');
        if (tBtn) {
          const idx = Number(tBtn.dataset.oiType);
          const nextType = tBtn.dataset.type;
          const prevName = ordDraftItems[idx]?.name || '';
          ordDraftItems[idx] = { ...makeOrderItem(nextType), name: prevName };
          renderOrderDraftItems();
          return;
        }
        const del = e.target.closest('[data-oi-del]');
        if (del) {
          const idx = Number(del.dataset.oiDel);
          ordDraftItems.splice(idx, 1);
          renderOrderDraftItems();
        }
      });
      // Auto-select number input on focus so typing immediately replaces existing dimension/value
      $('ordItemsList').addEventListener('focusin', (e) => {
        if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'number') {
          try { e.target.select(); } catch {}
        }
      });

      const handleOrdItemInput = (e) => {
        const labChk = e.target.closest('[data-oi-labor-chk]');
        if (labChk) {
          const idx = Number(labChk.dataset.oiLaborChk);
          const it = ordDraftItems[idx];
          if (!it) return;
          it.laborOn = Boolean(labChk.checked);
          const box = $(`ordItemLabBox_${idx}`);
          if (box) box.hidden = !it.laborOn;
          if (!it.laborOn) {
            it.laborUnit = 0;
            it.laborSqm = 0;
          }
          updateOrderDraftTotals('calc');
          return;
        }
        const el = e.target.closest('[data-oi][data-ok]');
        if (!el) return;
        const idx = Number(el.dataset.oi);
        const key = el.dataset.ok;
        const it = ordDraftItems[idx];
        if (!it) return;
        it[key] = (key === 'name' || key === 'unit') ? el.value : (Number(el.value) || 0);

        // Bidirectional sync between 1 dona price (unitPrice) and 1 m² price (price) for area items
        if (it.type === 'area') {
          const c = calcOrderItem(it);
          const areaOne = c.areaOne;
          if (key === 'unitPrice') {
            it.price = areaOne > 0 ? Math.round((Number(it.unitPrice) || 0) / areaOne) : 0;
            const pEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="price"]`);
            if (pEl) pEl.value = it.price;
          } else if (key === 'price' || key === 'w' || key === 'h' || key === 'unit') {
            it.unitPrice = Math.round((Number(it.price) || 0) * areaOne);
            const uEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="unitPrice"]`);
            if (uEl) uEl.value = it.unitPrice;
          }
          // Bidirectional sync for per-item Usta haqi (1 dona <-> 1 kv.m)
          if (key === 'laborUnit') {
            it.laborMode = 'unit';
            it.laborSqm = areaOne > 0 ? Math.round((Number(it.laborUnit) || 0) / areaOne) : 0;
            const sEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="laborSqm"]`);
            if (sEl) sEl.value = it.laborSqm > 0 ? it.laborSqm : '';
          } else if (key === 'laborSqm') {
            it.laborMode = 'sqm';
            it.laborUnit = Math.round((Number(it.laborSqm) || 0) * areaOne);
            const uEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="laborUnit"]`);
            if (uEl) uEl.value = it.laborUnit > 0 ? it.laborUnit : '';
          } else if (it.laborOn && (key === 'w' || key === 'h' || key === 'unit')) {
            if (it.laborMode === 'sqm') {
              it.laborUnit = Math.round((Number(it.laborSqm) || 0) * areaOne);
              const uEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="laborUnit"]`);
              if (uEl) uEl.value = it.laborUnit > 0 ? it.laborUnit : '';
            } else {
              it.laborSqm = areaOne > 0 ? Math.round((Number(it.laborUnit) || 0) / areaOne) : 0;
              const sEl = $('ordItemsList').querySelector(`[data-oi="${idx}"][data-ok="laborSqm"]`);
              if (sEl) sEl.value = it.laborSqm > 0 ? it.laborSqm : '';
            }
          }
        }
        updateOrderDraftTotals('calc');
      };
      $('ordItemsList').addEventListener('input', handleOrdItemInput);
      $('ordItemsList').addEventListener('change', handleOrdItemInput);
    }
    if ($('ordDelivChk')) {
      $('ordDelivChk').addEventListener('change', (e) => {
        if ($('ordDelivBox')) $('ordDelivBox').hidden = !e.target.checked;
        if (!e.target.checked && $('ordDelivAmt')) $('ordDelivAmt').value = '';
        updateOrderDraftTotals('calc');
      });
    }
    if ($('ordDelivAmt')) {
      $('ordDelivAmt').addEventListener('input', () => updateOrderDraftTotals('calc'));
      $('ordDelivAmt').addEventListener('focusin', (e) => { try { e.target.select(); } catch {} });
    }
    if ($('ordDiscount')) {
      $('ordDiscount').addEventListener('input', () => updateOrderDraftTotals('disc'));
    }
    if ($('ordFinalSum')) {
      $('ordFinalSum').addEventListener('input', () => updateOrderDraftTotals('final'));
    }
    if ($('ordToSaveStepBtn')) {
      $('ordToSaveStepBtn').addEventListener('click', () => {
        const form = $('ordForm');
        if (form && !form.reportValidity()) return;
        setOrderModalStep('save');
      });
    }
    if ($('ordBackToEditBtn')) {
      $('ordBackToEditBtn').addEventListener('click', () => {
        setOrderModalStep('edit');
      });
    }
    if ($('ordForm')) {
      $('ordForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if ($('ordSaveStep') && $('ordSaveStep').hidden) {
          if (!$('ordForm').reportValidity()) return;
          setOrderModalStep('save');
          return;
        }
        const existingId = $('ordId').value;
        let itemsSub = 0;
        let area = 0;
        let laborTotal = 0;
        ordDraftItems.forEach((it) => {
          const c = calcOrderItem(it);
          itemsSub += c.total;
          area += c.area;
          laborTotal += calcItemLabor(it, c);
        });
        const delivOn = Boolean($('ordDelivChk')?.checked);
        const delivAmt = delivOn ? Math.max(0, Number($('ordDelivAmt')?.value) || 0) : 0;
        const laborOn = laborTotal > 0;
        const extra = delivAmt + laborTotal;
        const sub = itemsSub + extra;
        const disc = Math.max(0, Math.min(itemsSub, Number($('ordDiscount').value) || 0));
        const finalTot = Math.max(extra, (itemsSub - disc) + extra);
        const orderNo = existingId ? (Number(editingOrderNo) || getNextOrderNo()) : getNextOrderNo();
        const orderObj = {
          id: existingId || uid('ord'),
          order_no: orderNo,
          shop_id: session.shop.id,
          date: todayISO(),
          customer: $('ordCustomer').value.trim(),
          phone: $('ordPhone').value.trim(),
          status: existingId ? (editingOrderStatus || 'new') : 'new',
          note: $('ordNote').value.trim(),
          delivery_enabled: delivOn,
          delivery_amount: Math.round(delivAmt),
          labor_enabled: laborOn,
          labor_total: Math.round(laborTotal),
          items: JSON.parse(JSON.stringify(ordDraftItems)),
          total_area: Number(area.toFixed(4)),
          subtotal: Math.round(sub),
          discount: Math.round(disc),
          final_total: Math.round(finalTot),
          user_name: session.user.name,
        };
        if (!Array.isArray(shopData.orders)) shopData.orders = [];
        const exIdx = shopData.orders.findIndex((o) => o.id === orderObj.id);
        if (exIdx >= 0) {
          const prevOrd = shopData.orders[exIdx];
          orderObj.date = prevOrd.date || orderObj.date;
          orderObj.user_name = prevOrd.user_name || orderObj.user_name;
          if (prevOrd.status_by) orderObj.status_by = prevOrd.status_by;
          if (prevOrd.delivered_by) orderObj.delivered_by = prevOrd.delivered_by;
          shopData.orders[exIdx] = orderObj;
        } else {
          orderObj.status_by = { new: session.user.name };
          shopData.orders.unshift(orderObj);
        }
        saveOrdersLocal(shopData.orders);
        // Best-effort Supabase sync if saas_orders table exists
        try {
          if (exIdx >= 0) {
            await sbFetch(`saas_orders?id=eq.${encodeURIComponent(orderObj.id)}`, { method: 'PATCH', body: JSON.stringify(orderObj) });
          } else {
            await sbFetch('saas_orders', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(orderObj) });
          }
        } catch {}
        updateOrderBadge();
        renderOrdersView();
        resetOrderFormToBlank();
        $('orderModal').hidden = true;
        toast(existingId ? `Buyurtma #${orderNo} yangilandi!` : `Buyurtma #${orderNo} saqlandi! ✅`);
      });
    }
    if ($('shOrdersList')) {
      $('shOrdersList').addEventListener('click', async (e) => {
        const revBtn = e.target.closest('[data-ord-revert]');
        if (revBtn) {
          if (!isShopAdmin()) { toast('Faqat do‘kon egasi bekor qila oladi!', true); return; }
          const id = revBtn.dataset.ordRevert;
          const o = (shopData.orders || []).find((i) => i.id === id);
          if (!o || o.status !== 'done') return;
          const ok = typeof askIconConfirm === 'function' ? await askIconConfirm() : true;
          if (!ok) return;
          const rcpNo = o.receipt_no || '';
          const prevSt = o.prev_status && o.prev_status !== 'done' ? o.prev_status : 'ready';
          // Remove this delivered order from income & debts so it disappears from reports immediately
          if (rcpNo) {
            shopData.income = shopData.income.filter((r) => r.receipt_no !== rcpNo);
            shopData.debts = shopData.debts.filter((d) => d.receipt_no !== rcpNo);
            try { await sbFetch(`saas_income?receipt_no=eq.${encodeURIComponent(rcpNo)}`, { method: 'DELETE' }); } catch {}
            try { await sbFetch(`saas_debts?receipt_no=eq.${encodeURIComponent(rcpNo)}`, { method: 'DELETE' }); } catch {}
          }
          o.status = prevSt;
          o.delivered_date = '';
          o.receipt_no = '';
          saveOrdersLocal(shopData.orders);
          try {
            await sbFetch(`saas_orders?id=eq.${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: prevSt }),
            });
          } catch {}
          updateOrderBadge();
          saveShopCache();
          toast('To‘lov bekor qilindi — buyurtma oldingi holatiga qaytdi!');
          await loadShopData();
          return;
        }
        const editBtn = e.target.closest('[data-ord-edit]');
        if (editBtn) {
          const o = (shopData.orders || []).find((i) => i.id === editBtn.dataset.ordEdit);
          if (o && o.status !== 'done') openOrderModal(o);
          return;
        }
        const stBtn = e.target.closest('[data-ord-status]');
        if (stBtn) {
          const id = stBtn.dataset.ordStatus;
          const nextSt = stBtn.dataset.st;
          const o = (shopData.orders || []).find((i) => i.id === id);
          const isSuper = Boolean(session?.fromSuper);
          const stageOrder = { new: 0, progress: 1, ready: 2, done: 3 };
          if (!o || o.status === nextSt) return;
          if (!isSuper) {
            if (o.status === 'done') return;
            if (nextSt in stageOrder && (o.status in stageOrder) && stageOrder[nextSt] < stageOrder[o.status]) {
              toast('Oldingi bosqich qulflangan! Faqat Super-Admin ochadi.', true);
              return;
            }
          }
          const ok = typeof askIconConfirm === 'function' ? await askIconConfirm() : true;
          if (!ok) return;
          if (nextSt === 'done') {
            openOrderCheckoutModal(o);
            return;
          }
          o.status = nextSt;
          o.status_by = { ...(o.status_by || {}), [nextSt]: session.user.name };
          saveOrdersLocal(shopData.orders);
          try {
            await sbFetch(`saas_orders?id=eq.${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: nextSt }),
            });
          } catch {}
          updateOrderBadge();
          renderOrdersView();
          if (nextSt === 'cancelled') {
            toast('Buyurtma bekor qilindi (joyida hira qoldirildi)');
          } else {
            toast(`Holat o‘zgardi: ${ORD_STATUS_LABEL[nextSt] || nextSt}`);
          }
          return;
        }
      });
    }
    if ($('rOrdDelivBody')) {
      $('rOrdDelivBody').addEventListener('click', (e) => {
        const rBtn = e.target.closest('[data-view-rcp]');
        if (!rBtn) return;
        const key = rBtn.dataset.viewRcp;
        const g = groupByReceipt(shopData.income).find((x) => x.key === key);
        if (!g) return;
        const itemsHtml = g.items
          .map((i) => `<div class="rcp-r"><span>${escapeHtml(i.product_name)} (${i.qty} ${escapeHtml(i.unit || '')})</span><strong>${formatMoney(i.total)}</strong></div>`)
          .join('');
        $('viewRcpPaper').innerHTML =
          getReceiptHeaderHtml() +
          `<div style="text-align:center;font-size:11.5px;color:#b45309;font-weight:800;margin-top:2px;">🏆 BUYURTMA CHEKI</div>` +
          `<div style="text-align:center;font-size:11.5px;color:#475569;">${formatDateTime(g.soldAt)}</div>` +
          `<div style="font-size:12px;margin-top:6px;">Sotuvchi: <strong>${escapeHtml(g.sellerName || '—')}</strong></div>` +
          `<div style="font-size:12px;">Mijoz: <strong>${escapeHtml(g.customer || 'Mijoz')}</strong>${g.phone ? ` (${escapeHtml(g.phone)})` : ''}</div>` +
          `<hr class="rcp-hr"/>` + itemsHtml + `<hr class="rcp-hr"/>` +
          (g.note ? `<div class="rcp-r" style="font-size:12px;color:#b45309;"><span>Izoh:</span><span>${escapeHtml(g.note)}</span></div>` : '') +
          `<div class="rcp-r" style="font-size:15px;font-weight:900;"><span>JAMI:</span><span>${formatMoney(g.total)}</span></div>` +
          `<div class="rcp-r" style="color:#047857;font-weight:700;"><span>To‘landi (Naqd):</span><span>${formatMoney(g.paid)}</span></div>` +
          (g.debt > 0 ? `<div class="rcp-r" style="color:#b91c1c;font-weight:900;"><span>Nasiya:</span><span>${formatMoney(g.debt)}</span></div>` : '') +
          `<hr class="rcp-hr"/><div style="text-align:center;font-size:11.5px;color:#475569;">Xaridingiz uchun rahmat!</div>`;
        activeViewRcpKey = key;
        if ($('viewRcpRefundBtn')) $('viewRcpRefundBtn').hidden = true;
        $('viewRcpModal').hidden = false;
      });
    }

    // Dashboard period filters (Bugungi / 1 haftalik / Oylik / Yillik)
    document.querySelectorAll('[data-dfilt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        dashRange = btn.dataset.dfilt;
        document.querySelectorAll('[data-dfilt]').forEach((x) => {
          x.classList.toggle('btn-primary', x === btn);
          x.classList.toggle('btn-outline', x !== btn);
        });
        renderShopActive();
      });
    });

    // Edit Expense (Chiqim)
    if ($('shBuyBody')) {
      $('shBuyBody').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-edit-buy]');
        if (!btn) return;
        const x = shopData.expenses.find((i) => i.id === btn.dataset.editBuy);
        if (!x) return;
        const d = parseExpDelivery(x);
        $('editBuyId').value = x.id;
        $('editBuyDate').value = x.date || todayISO();
        applyExpCategoryToForm(d.category, $('editBuyCat'), $('editBuyCatCustomWrap'), $('editBuyCatCustom'));
        $('editBuyName').value = x.name || '';
        $('editBuyQty').value = x.qty ?? 1;
        $('editBuyUnit').value = x.unit || 'dona';
        $('editBuyPrice').value = x.price ?? 0;
        $('editBuySupplier').value = x.supplier || '';
        if ($('editBuyDelivChk')) $('editBuyDelivChk').checked = d.enabled;
        if ($('editBuyDelivBox')) $('editBuyDelivBox').hidden = !d.enabled;
        if ($('editBuyDelivAmt')) $('editBuyDelivAmt').value = d.enabled ? d.amount : '';
        if ($('editBuyDelivCar')) $('editBuyDelivCar').value = d.enabled ? d.car : '';
        $('editBuyModal').hidden = false;
      });
    }
    if ($('editBuyForm')) {
      $('editBuyForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = $('editBuyId').value;
        const qty = Number($('editBuyQty').value) || 0;
        const price = Number($('editBuyPrice').value) || 0;
        const delivOn = Boolean($('editBuyDelivChk')?.checked);
        const delivAmt = delivOn ? (Math.max(0, Number($('editBuyDelivAmt')?.value) || 0)) : 0;
        const delivCar = delivOn ? String($('editBuyDelivCar')?.value || '').trim() : '';
        const category = resolveExpCategory($('editBuyCat'), $('editBuyCatCustom'));
        const patch = {
          date: $('editBuyDate').value || todayISO(),
          name: $('editBuyName').value.trim(),
          qty,
          unit: $('editBuyUnit').value || 'dona',
          price,
          total: Math.round(qty * price),
          supplier: $('editBuySupplier').value.trim(),
          note: encodeExpNote(delivOn, delivAmt, delivCar, category),
        };
        if (!patch.name) return;
        try {
          await sbFetch(`saas_expenses?id=eq.${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          $('editBuyModal').hidden = true;
          toast('Chiqim yangilandi!');
          await loadShopData();
        } catch (err) {
          toast(`Xatolik: ${err.message}`, true);
        }
      });
    }

    // Staff (encrypted via RPC)
    $('shAddStaffForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = $('stPass').value;
      if (pass.length < 8) { toast('Parol kamida 8 ta belgi bo‘lsin!', true); return; }
      const res = await sbRpc('saas_save_staff', {
        p_id: uid('st'),
        p_shop_id: session.shop.id,
        p_name: $('stName').value.trim(),
        p_role: 'seller',
        p_password: pass,
        p_active: true,
        p_is_new: true,
      });
      if (!res || !res.ok) { toast((res && res.error) || 'Xatolik', true); return; }
      $('shAddStaffForm').reset();
      toast('Sotuvchi qo‘shildi!');
      await loadShopData();
    });
    $('shStaffBody').addEventListener('click', async (e) => {
      const edit = e.target.closest('[data-edit-st]');
      const del = e.target.closest('[data-del-st]');
      if (edit) {
        const st = shopData.staff.find((x) => x.id === edit.dataset.editSt);
        if (!st) return;
        $('editStId').value = st.id;
        $('editStName').value = st.name || '';
        $('editStPass').value = '';
        $('editStActive').value = st.active ? '1' : '0';
        $('editStaffModal').hidden = false;
        return;
      } else if (del) {
        const ok = await askIconConfirm();
        if (!ok) return;
        await sbFetch(`saas_staff?id=eq.${encodeURIComponent(del.dataset.delSt)}`, { method: 'DELETE' });
        await loadShopData();
        return;
      }
    });
    $('editStaffForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('editStId').value;
      const name = $('editStName').value.trim();
      const pass = $('editStPass').value;
      const active = $('editStActive').value === '1';
      if (!name) return;
      if (pass && pass.length < 8) {
        toast('Parol kamida 8 ta belgi bo‘lsin!', true);
        return;
      }
      const res = await sbRpc('saas_save_staff', {
        p_id: id,
        p_shop_id: session.shop.id,
        p_name: name,
        p_role: 'seller',
        p_password: pass || '',
        p_active: active,
        p_is_new: false,
      });
      if (!res || !res.ok) { toast((res && res.error) || 'Xatolik', true); return; }
      $('editStaffModal').hidden = true;
      toast('Xodim ma’lumotlari yangilandi!');
      await loadShopData();
    });

    // Products
    $('shAddProdForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await sbFetch('saas_products', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: uid('pr'), shop_id: session.shop.id, emoji: $('prEmoji').value.trim() || '📦',
          name: $('prName').value.trim(), category: $('prCat').value.trim() || 'Umumiy',
          unit: $('prUnit').value.trim() || 'dona', price: Number($('prPrice').value) || 0, stock: Number($('prStock').value) || 0,
        }),
      });
      $('shAddProdForm').reset();
      $('prEmoji').value = '📦';
      $('prCat').value = 'Umumiy';
      $('prUnit').value = 'dona';
      toast('Mahsulot qo‘shildi!');
      await loadShopData();
    });
    // Auto-select "Umumiy" in Kategoriya input so typing replaces it immediately
    if ($('prCat')) {
      const selCat = (e) => {
        if (e.target.value === 'Umumiy') {
          setTimeout(() => e.target.select(), 0);
        }
      };
      $('prCat').addEventListener('focus', selCat);
      $('prCat').addEventListener('click', selCat);
    }

    // Category select in Ombor
    if ($('shStockCatSel')) {
      $('shStockCatSel').addEventListener('change', (e) => {
        stockCat = e.target.value;
        renderShopActive();
      });
    }

    // Category chips & Report date filters & Print receipt
    if ($('shCatChips')) {
      $('shCatChips').addEventListener('click', (e) => {
        const b = e.target.closest('[data-cat]');
        if (!b) return;
        activeCat = b.dataset.cat;
        renderSellView();
      });
    }
    if ($('rDaysBody')) {
      $('rDaysBody').addEventListener('click', (e) => {
        if (e.target.closest('[data-view-rcp]') || e.target.closest('[data-debt-hist]')) return;
        const el = e.target.closest('[data-rday]');
        if (!el) return;
        const clicked = el.dataset.rday;
        selectedReportDay = (selectedReportDay === clicked) ? '' : clicked;
        renderShopActive();
      });
    }
    if ($('rBackDaysBtn')) {
      $('rBackDaysBtn').addEventListener('click', () => {
        selectedReportDay = '';
        renderShopActive();
      });
    }

    document.querySelectorAll('[data-rfilt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        reportRange = btn.dataset.rfilt;
        reportFrom = '';
        reportTo = '';
        selectedReportDay = reportRange === 'today' ? todayISO() : '';
        if ($('rDateFrom')) $('rDateFrom').value = '';
        if ($('rDateTo')) $('rDateTo').value = '';
        document.querySelectorAll('[data-rfilt]').forEach((x) => {
          x.classList.toggle('btn-primary', x === btn);
          x.classList.toggle('btn-outline', x !== btn);
        });
        if ($('rCalendarBtn')) {
          $('rCalendarBtn').classList.remove('btn-primary');
          $('rCalendarBtn').classList.add('btn-outline');
          $('rCalendarBtn').textContent = '📅 Kalendar';
        }
        renderShopActive();
      });
    });

    // Report interactive Calendar modal (single day or range)
    const UZ_MONTHS = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
    let calYear = new Date().getFullYear();
    let calMonth = new Date().getMonth();
    let calStart = '';
    let calEnd = '';

    function pad2(n) { return String(n).padStart(2, '0'); }
    function toISODate(y, m, d) { return `${y}-${pad2(m + 1)}-${pad2(d)}`; }
    function updateCalSelLabel() {
      const lbl = $('rCalSelLabel');
      if (!lbl) return;
      if (!calStart) lbl.textContent = 'Kun yoki oraliqni tanlang';
      else if (!calEnd || calEnd === calStart) lbl.textContent = calStart;
      else lbl.textContent = `${calStart} — ${calEnd}`;
    }
    function renderCalGrid() {
      const grid = $('rCalGrid');
      const title = $('rCalTitle');
      if (!grid || !title) return;
      title.textContent = `${UZ_MONTHS[calMonth]} ${calYear}`;
      const firstDay = new Date(calYear, calMonth, 1).getDay(); // 0=Sun..6=Sat
      const startOffset = (firstDay + 6) % 7; // Mon=0..Sun=6
      const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
      const prevDays = new Date(calYear, calMonth, 0).getDate();
      const todayStr = todayISO();
      const cells = [];

      for (let i = startOffset - 1; i >= 0; i--) {
        cells.push(`<button type="button" class="cal-day muted" disabled>${prevDays - i}</button>`);
      }
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = toISODate(calYear, calMonth, d);
        const cls = ['cal-day'];
        if (iso === todayStr) cls.push('today');
        const isStart = calStart && iso === calStart;
        const isEnd = calEnd && iso === calEnd;
        if (isStart || isEnd) cls.push('selected');
        else if (calStart && calEnd && iso > calStart && iso < calEnd) cls.push('in-range');
        cells.push(`<button type="button" class="${cls.join(' ')}" data-cdate="${iso}">${d}</button>`);
      }
      const rem = (7 - (cells.length % 7)) % 7;
      for (let i = 1; i <= rem; i++) {
        cells.push(`<button type="button" class="cal-day muted" disabled>${i}</button>`);
      }
      grid.innerHTML = cells.join('');
      updateCalSelLabel();
    }

    if ($('rCalendarBtn')) {
      $('rCalendarBtn').addEventListener('click', () => {
        calStart = reportFrom || '';
        calEnd = reportTo || '';
        const ref = calStart ? new Date(`${calStart}T00:00:00`) : new Date();
        if (!Number.isNaN(ref.getTime())) {
          calYear = ref.getFullYear();
          calMonth = ref.getMonth();
        }
        renderCalGrid();
        $('rCalModal').hidden = false;
      });
    }
    if ($('rCalPrev')) {
      $('rCalPrev').addEventListener('click', () => {
        calMonth -= 1;
        if (calMonth < 0) { calMonth = 11; calYear -= 1; }
        renderCalGrid();
      });
    }
    if ($('rCalNext')) {
      $('rCalNext').addEventListener('click', () => {
        calMonth += 1;
        if (calMonth > 11) { calMonth = 0; calYear += 1; }
        renderCalGrid();
      });
    }
    if ($('rCalGrid')) {
      $('rCalGrid').addEventListener('click', (e) => {
        const b = e.target.closest('[data-cdate]');
        if (!b) return;
        const picked = b.dataset.cdate;
        if (!calStart || (calStart && calEnd && calEnd !== calStart)) {
          calStart = picked;
          calEnd = '';
        } else if (picked === calStart) {
          calEnd = picked;
        } else if (picked < calStart) {
          calEnd = calStart;
          calStart = picked;
        } else {
          calEnd = picked;
        }
        renderCalGrid();
      });
    }
    if ($('rCalClear')) {
      $('rCalClear').addEventListener('click', () => {
        calStart = '';
        calEnd = '';
        reportFrom = '';
        reportTo = '';
        reportRange = 'all';
        if ($('rDateFrom')) $('rDateFrom').value = '';
        if ($('rDateTo')) $('rDateTo').value = '';
        document.querySelectorAll('[data-rfilt]').forEach((x) => {
          x.classList.toggle('btn-primary', x.dataset.rfilt === 'all');
          x.classList.toggle('btn-outline', x.dataset.rfilt !== 'all');
        });
        if ($('rCalendarBtn')) {
          $('rCalendarBtn').classList.remove('btn-primary');
          $('rCalendarBtn').classList.add('btn-outline');
          $('rCalendarBtn').textContent = '📅 Kalendar';
        }
        $('rCalModal').hidden = true;
        renderShopActive();
      });
    }
    if ($('rCalApply')) {
      $('rCalApply').addEventListener('click', () => {
        if (!calStart) { $('rCalModal').hidden = true; return; }
        const from = calStart;
        const to = calEnd || calStart;
        reportFrom = from;
        reportTo = to;
        reportRange = 'custom';
        selectedReportDay = from === to ? from : '';
        if ($('rDateFrom')) $('rDateFrom').value = from;
        if ($('rDateTo')) $('rDateTo').value = to;
        document.querySelectorAll('[data-rfilt]').forEach((x) => {
          x.classList.remove('btn-primary');
          x.classList.add('btn-outline');
        });
        if ($('rCalendarBtn')) {
          $('rCalendarBtn').classList.add('btn-primary');
          $('rCalendarBtn').classList.remove('btn-outline');
          $('rCalendarBtn').textContent = from === to ? `📅 ${from}` : `📅 ${from} — ${to}`;
        }
        $('rCalModal').hidden = true;
        renderShopActive();
      });
    }
    if ($('rSearchIn')) $('rSearchIn').addEventListener('input', (e) => { reportSearch = e.target.value; renderShopActive(); });
    if ($('rDateFrom')) $('rDateFrom').addEventListener('change', (e) => { reportFrom = e.target.value; reportRange = 'custom'; renderShopActive(); });
    if ($('rDateTo')) $('rDateTo').addEventListener('change', (e) => { reportTo = e.target.value; reportRange = 'custom'; renderShopActive(); });
    if ($('rcpPrintBtn')) {
      $('rcpPrintBtn').addEventListener('click', () => {
        const { rawTotal, extra, discountable } = getRcpBreakdown();
        const finalTotal = Math.max(extra, Math.min(rawTotal, Number($('rcpFinalIn').value) || 0));
        const discAmt = Math.max(0, Math.min(discountable, rawTotal - finalTotal));
        const paid = Math.max(0, Math.min(finalTotal, Number($('rcpPaidIn').value) || 0));
        const debt = Math.max(0, finalTotal - paid);
        const cust = $('rcpCustIn').value.trim() || $('shCustomer').value.trim();
        const w = window.open('', '_blank', 'width=340,height=520');
        if (!w) { toast('Brauzer chop oynasini blokladi', true); return; }
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Chek</title><style>body{font-family:monospace;font-size:12px;width:280px;margin:0 auto;padding:8px;}h3{text-align:center;margin:4px 0;}hr{border:none;border-top:1px dashed #333;margin:6px 0;}.r{display:flex;justify-content:space-between;margin:3px 0;}</style></head><body>${getReceiptHeaderHtml()}<div style="text-align:center;">${formatDateTime(new Date().toISOString())}</div>${cust ? `<div style="text-align:center;">Mijoz: ${escapeHtml(cust)}</div>` : ''}<hr/>${cart.map((c) => `<div class="r"><span>${escapeHtml(c.name)} x${c.qty}</span><strong>${formatMoney(getCartItemTotal(c))}</strong></div>`).join('')}<hr/>${discAmt > 0 ? `<div class="r"><span>Asosiy:</span><span>${formatMoney(rawTotal)}</span></div><div class="r"><span>Chegirma:</span><span>−${formatMoney(discAmt)}</span></div>` : ''}<div class="r" style="font-size:14px;"><strong>JAMI:</strong><strong>${formatMoney(finalTotal)}</strong></div><div class="r"><span>To‘landi:</span><span>${formatMoney(paid)}</span></div>${debt > 0 ? `<div class="r"><strong>Nasiya:</strong><strong>${formatMoney(debt)}</strong></div>` : ''}<hr/><div style="text-align:center;">Xaridingiz uchun rahmat!</div><script>window.print();setTimeout(()=>window.close(),300);</script></body></html>`);
        w.document.close();
      });
    }

    $('shSetProdsBody').addEventListener('click', async (e) => {
      const addBtn = e.target.closest('[data-add-pr]');
      const editBtn = e.target.closest('[data-edit-pr]');
      const del = e.target.closest('[data-del-pr]');
      if (addBtn) {
        const p = shopData.products.find((x) => x.id === addBtn.dataset.addPr);
        if (!p) return;
        if ($('addStockProdId')) $('addStockProdId').value = p.id;
        if ($('addStockProdInfo')) $('addStockProdInfo').textContent = `${p.emoji || '📦'} ${p.name}`;
        if ($('addStockQtyLbl')) $('addStockQtyLbl').textContent = `Miqdor (${p.unit || 'dona'})`;
        if ($('addStockQty')) $('addStockQty').value = '10';
        if ($('addStockModal')) {
          $('addStockModal').hidden = false;
          setTimeout(() => $('addStockQty')?.select(), 50);
        }
        return;
      }
      if (editBtn) {
        const p = shopData.products.find((x) => x.id === editBtn.dataset.editPr);
        if (!p) return;
        $('editPrId').value = p.id;
        $('editPrEmoji').value = p.emoji || '📦';
        $('editPrName').value = p.name || '';
        $('editPrCat').value = p.category || 'Umumiy';
        $('editPrUnit').value = p.unit || 'dona';
        $('editPrPrice').value = p.price ?? 0;
        $('editPrStock').value = p.stock ?? 0;
        $('editProdModal').hidden = false;
        return;
      }
      if (!del) return;
      const ok = await askIconConfirm();
      if (!ok) return;
      await sbFetch(`saas_products?id=eq.${encodeURIComponent(del.dataset.delPr)}`, { method: 'DELETE' });
      await loadShopData();
    });
    if ($('addStockForm')) {
      $('addStockForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pid = $('addStockProdId').value;
        const qty = Number($('addStockQty').value);
        const p = shopData.products.find((x) => x.id === pid);
        if (!p || !(qty > 0)) return;
        const newStock = Number((Number(p.stock || 0) + qty).toFixed(2));
        await sbFetch(`saas_products?id=eq.${encodeURIComponent(p.id)}`, { method: 'PATCH', body: JSON.stringify({ stock: newStock }) });
        $('addStockModal').hidden = true;
        toast(`${p.name}: +${qty} ${p.unit} qo‘shildi!`);
        await loadShopData();
      });
    }
    if ($('editProdForm')) {
      $('editProdForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = $('editPrId').value;
        const patch = {
          emoji: $('editPrEmoji').value.trim() || '📦',
          name: $('editPrName').value.trim(),
          category: $('editPrCat').value.trim() || 'Umumiy',
          unit: $('editPrUnit').value.trim() || 'dona',
          price: Number($('editPrPrice').value) || 0,
          stock: Math.max(0, Number($('editPrStock').value) || 0),
        };
        if (!patch.name) return;
        await sbFetch(`saas_products?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
        $('editProdModal').hidden = true;
        toast('Mahsulot yangilandi!');
        await loadShopData();
      });
    }
  }

  // Unlock audio on first gesture so kassa sound plays reliably on mobile/desktop
  ['pointerdown', 'keydown'].forEach((evt) => {
    document.addEventListener(evt, () => { ensureAudioCtx(); }, { once: true, passive: true });
  });

  // Immediately re-check Telegram OTP when user returns from Telegram app
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (typeof pendingTgToken === 'string' && pendingTgToken && !pendingContactVerified) {
      if ($('regCheckTgBtn') && !$('regCheckTgBtn').hidden) $('regCheckTgBtn').click();
    }
    if (session?.mode === 'shop' && isShopAdmin()) {
      checkOwnerNewSales();
    }
  });

  // Auto-sync offline queue when internet reconnects
  window.addEventListener('online', () => {
    if (session?.mode === 'shop' && session.shop && loadQueue().length > 0) {
      loadShopData();
    }
  });

  // Pull-to-refresh for mobile browsers and Android WebView
  function initPullToRefresh() {
    const ind = $('ptrIndicator');
    const txt = $('ptrText');
    if (!ind || !txt) return;
    let startY = 0;
    let pulling = false;
    let refreshing = false;
    let activeScroller = null;
    const THRESHOLD = 68;

    document.addEventListener('touchstart', (e) => {
      if (refreshing || e.touches.length !== 1) return;
      if (document.querySelector('.modal-bg:not([hidden])')) return;
      const scroller = e.target.closest('.content');
      if (!scroller || scroller.scrollTop > 2) return;
      if ($('shopShell').hidden && $('superShell').hidden) return;
      activeScroller = scroller;
      startY = e.touches[0].clientY;
      pulling = true;
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
      if (!pulling || refreshing || !activeScroller) return;
      if (activeScroller.scrollTop > 2) { pulling = false; return; }
      const dy = e.touches[0].clientY - startY;
      if (dy <= 6) {
        ind.classList.remove('visible');
        return;
      }
      const dist = Math.min(88, dy * 0.55);
      ind.style.transition = 'none';
      ind.style.transform = `translate(-50%, ${dist - 58}px)`;
      ind.classList.add('visible');
      txt.textContent = dist >= THRESHOLD * 0.8 ? 'Qo‘yib yuboring' : 'Yangilash';
    }, { passive: true });

    const finishPull = async (e) => {
      if (!pulling) return;
      pulling = false;
      const endY = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : startY;
      const dy = endY - startY;
      ind.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
      if (dy >= THRESHOLD && !refreshing) {
        refreshing = true;
        ind.classList.add('visible', 'loading');
        ind.style.transform = 'translate(-50%, 10px)';
        txt.textContent = 'Yangilanmoqda...';
        try {
          if (!$('shopShell').hidden) await loadShopData();
          else if (!$('superShell').hidden) await loadSuperShops();
        } catch {}
        ind.classList.remove('loading');
        ind.style.transform = 'translate(-50%, -70px)';
        ind.classList.remove('visible');
        refreshing = false;
      } else {
        ind.style.transform = 'translate(-50%, -70px)';
        ind.classList.remove('visible');
      }
      activeScroller = null;
    };

    document.addEventListener('touchend', finishPull, { passive: true });
    document.addEventListener('touchcancel', finishPull, { passive: true });
  }

  // Currency Converter widget (Dashboard right panel)
  const FX_CACHE_KEY = 'uzdokon_fx_rates_v1';
  let fxRates = { USD: 12150, EUR: 12880, RUB: 147 };
  let fxLastUpdated = '';

  function loadFxCache() {
    try {
      const r = JSON.parse(localStorage.getItem(FX_CACHE_KEY) || 'null');
      if (r && r.rates && r.rates.USD) {
        fxRates = r.rates;
        fxLastUpdated = r.updated || '';
      }
    } catch {}
  }

  function renderFxRates() {
    if ($('fxUsdRate')) $('fxUsdRate').textContent = Math.round(fxRates.USD).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    if ($('fxEurRate')) $('fxEurRate').textContent = Math.round(fxRates.EUR).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    if ($('fxRubRate')) $('fxRubRate').textContent = Math.round(fxRates.RUB).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    const ccy = $('fxCcy')?.value || 'USD';
    if ($('fxFromLbl')) $('fxFromLbl').textContent = `${ccy} miqdori`;
    const fromVal = Number($('fxFromIn')?.value);
    if ($('fxUzsIn') && Number.isFinite(fromVal)) {
      $('fxUzsIn').value = Math.round(fromVal * (fxRates[ccy] || 1));
    }
    if ($('fxUpdatedTxt')) {
      $('fxUpdatedTxt').textContent = fxLastUpdated ? `Yangilandi: ${fxLastUpdated}` : 'Oflayn kurs';
    }
  }

  async function fetchFxRates(showToast = false) {
    loadFxCache();
    renderFxRates();
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/USD');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data?.rates?.UZS && data?.rates?.EUR && data?.rates?.RUB) {
        const uzs = Number(data.rates.UZS);
        fxRates = {
          USD: uzs,
          EUR: uzs / Number(data.rates.EUR),
          RUB: uzs / Number(data.rates.RUB),
        };
        const d = new Date();
        fxLastUpdated = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        try { localStorage.setItem(FX_CACHE_KEY, JSON.stringify({ rates: fxRates, updated: fxLastUpdated })); } catch {}
        renderFxRates();
        if (showToast) toast('Valyuta kurslari yangilandi!');
      }
    } catch {
      if (showToast) toast('Kursni yangilab bo‘lmadi (oflayn)', true);
    }
  }

  function initFxWidget() {
    if (!$('fxCard')) return;
    fetchFxRates(false);
    $('fxCcy')?.addEventListener('change', () => renderFxRates());
    $('fxFromIn')?.addEventListener('input', () => {
      const ccy = $('fxCcy')?.value || 'USD';
      const v = Number($('fxFromIn').value);
      if ($('fxUzsIn')) $('fxUzsIn').value = Number.isFinite(v) && v >= 0 ? Math.round(v * (fxRates[ccy] || 1)) : '';
    });
    $('fxUzsIn')?.addEventListener('input', () => {
      const ccy = $('fxCcy')?.value || 'USD';
      const v = Number($('fxUzsIn').value);
      const rate = fxRates[ccy] || 1;
      if ($('fxFromIn')) $('fxFromIn').value = Number.isFinite(v) && v >= 0 ? Number((v / rate).toFixed(2)) : '';
    });
    $('fxRefreshBtn')?.addEventListener('click', () => fetchFxRates(true));
  }

  // Init
  bindEvents();
  initPullToRefresh();
  initFxWidget();
  if ($('shSoundBtn')) {
    $('shSoundBtn').addEventListener('click', toggleKassaSound);
  }
  if ($('setSoundToggleBtn')) {
    $('setSoundToggleBtn').addEventListener('click', toggleKassaSound);
  }
  if ($('setSoundTestBtn')) {
    $('setSoundTestBtn').addEventListener('click', () => {
      const prev = kassaSoundOn;
      kassaSoundOn = true;
      playCashRegisterSound();
      kassaSoundOn = prev;
    });
  }
  if (session?.mode === 'super') {
    showShell('super');
    loadSuperShops();
  } else if (session?.mode === 'shop' && session.shop) {
    showShell('shop');
    applyShopPermissions();
    loadShopData().then(() => startOwnerSalesWatcher());
  } else {
    showShell('auth');
  }
})();
