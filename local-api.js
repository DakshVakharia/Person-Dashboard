(function () {
  'use strict';

  const STORE_KEY = 'pd_store_v1';
  const GROQ_KEY_STORAGE = 'pd_groq_key';
  const GOOGLE_CLIENT_ID_STORAGE = 'pd_google_client_id';
  const DEFAULT_GOOGLE_CLIENT_ID = '245792791098-0t567bn7mv2jhh45rsc2l67447q1l5v6.apps.googleusercontent.com';
  const GOOGLE_TOKEN_STORAGE = 'pd_google_token';
  const GOOGLE_TOKEN_EXP_STORAGE = 'pd_google_token_exp';

  // ── Date Helpers ────────────────────────────────────────────────────────────
  function localDateStr(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function todayStr() {
    return localDateStr(new Date());
  }

  function weekStartStr(d = new Date()) {
    const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dow = copy.getDay() || 7; // Mon=1..Sun=7
    copy.setDate(copy.getDate() - (dow - 1));
    return localDateStr(copy);
  }

  function periodKey(period, d = new Date()) {
    if (period === 'weekly') return weekStartStr(d);
    if (period === 'monthly') return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return localDateStr(d);
  }

  function paceToSeconds(pace) {
    if (!pace) return null;
    const [m, s] = String(pace).split(':').map(Number);
    if (Number.isNaN(m)) return null;
    return m * 60 + (s || 0);
  }

  function secondsToPace(sec) {
    if (sec == null) return null;
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function computeStreak(dates, today = new Date()) {
    if (!dates.length) return 0;
    let streak = 0;
    const offset = dates[0] === localDateStr(today) ? 0 : 1;
    for (let i = 0; i < dates.length; i++) {
      const expected = new Date(today);
      expected.setDate(today.getDate() - i - offset);
      if (dates[i] === localDateStr(expected)) streak++;
      else break;
    }
    return streak;
  }

  // ── Store ───────────────────────────────────────────────────────────────────
  function defaultStore() {
    return {
      nextId: 10,
      goals: {
        protein_goal: '130',
        calorie_goal: '2200',
      },
      rings: {},
      meals: [],
      habits: [
        { id: 1, name: 'Drink 3L Water', description: 'Stay hydrated', icon: '💧', sort_order: 1, is_active: 1 },
        { id: 2, name: 'Creatine 5g', description: 'Daily supplement', icon: '⚡', sort_order: 2, is_active: 1 },
        { id: 3, name: 'Read 20 mins', description: 'Before bed', icon: '📖', sort_order: 3, is_active: 1 },
      ],
      habit_logs: {},
      weight_logs: [],
      workouts: [],
      goal_definitions: [
        { id: 1, title: 'Hit 10k steps', period: 'daily', target_value: 1, unit: '', icon: '🚶', is_active: 1 },
      ],
      goal_progress: {},
      runs: [],
      study_sessions: [],
      calorie_burns: [],
      custom_cards: [],
      custom_card_logs: {},
      calendar_events: [],
      activity_log: [],
    };
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) {
        const s = defaultStore();
        localStorage.setItem(STORE_KEY, JSON.stringify(s));
        return s;
      }
      return { ...defaultStore(), ...JSON.parse(raw) };
    } catch (e) {
      return defaultStore();
    }
  }

  function saveStore(s) {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  }

  function getOrCreateRings(s, date) {
    if (!s.rings[date]) {
      s.rings[date] = {
        date,
        protein_intake: 0,
        creatine_taken: 0,
        workout_done: 0,
        schedule_completion: 0,
      };
    }
    return s.rings[date];
  }

  function logActivity(s, action, summary, details = null) {
    s.activity_log.unshift({
      id: ++s.nextId,
      action,
      summary,
      details,
      created_at: new Date().toISOString(),
    });
    if (s.activity_log.length > 500) s.activity_log.length = 500;
  }

  // ── Mock WebSocket for Live UI Updates ──────────────────────────────────────
  const wsClients = new Set();
  const NativeWS = window.WebSocket;

  window.WebSocket = function (url, protocols) {
    try {
      const parsed = new URL(url, location.href);
      if (parsed.host === location.host) {
        const mock = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close() {
            this.readyState = 3;
            wsClients.delete(this);
          },
          addEventListener(type, fn) {
            if (type === 'message') this.onmessage = fn;
            if (type === 'open') this.onopen = fn;
            if (type === 'close') this.onclose = fn;
          },
        };
        wsClients.add(mock);
        setTimeout(() => mock.onopen && mock.onopen({}), 10);
        return mock;
      }
    } catch (_) {}
    return new NativeWS(url, protocols);
  };

  function emitBroadcast(type, data) {
    const payload = JSON.stringify({ type, data, ts: Date.now() });
    wsClients.forEach(c => {
      if (c.readyState === 1 && typeof c.onmessage === 'function') {
        try { c.onmessage({ data: payload }); } catch (_) {}
      }
    });
  }

  // ── Apple Calendar (.ics) Generator ─────────────────────────────────────────
  function toIcsDate(isoLocal, allDay = false) {
    if (!isoLocal) return '';
    const clean = isoLocal.replace(/[-:]/g, '').slice(0, 15);
    if (allDay) return clean.slice(0, 8);
    return clean.length === 15 ? clean : clean + '00';
  }

  function buildIcsContent(events) {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Personal Dashboard//PWA//EN',
      'CALSCALE:GREGORIAN',
    ];
    events.forEach(ev => {
      const allDay = !!ev.start?.date;
      const dtStart = allDay ? ev.start.date.replace(/-/g, '') : toIcsDate(ev.start?.dateTime);
      const dtEnd = allDay
        ? (ev.end?.date || ev.start.date).replace(/-/g, '')
        : toIcsDate(ev.end?.dateTime || ev.start?.dateTime);
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${ev.id}@personal-dashboard`);
      lines.push(`DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`);
      lines.push(allDay ? `DTSTART;VALUE=DATE:${dtStart}` : `DTSTART:${dtStart}`);
      lines.push(allDay ? `DTEND;VALUE=DATE:${dtEnd}` : `DTEND:${dtEnd}`);
      lines.push(`SUMMARY:${(ev.summary || 'Event').replace(/\n/g, ' ')}`);
      if (ev.description) lines.push(`DESCRIPTION:${ev.description.replace(/\n/g, '\\n')}`);
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  function downloadIcs(events, filename = 'event.ics') {
    const ics = buildIcsContent(Array.isArray(events) ? events : [events]);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ── Groq AI Direct Client ───────────────────────────────────────────────────
  async function getGroqKey() {
    let key = localStorage.getItem(GROQ_KEY_STORAGE);
    if (!key) {
      key = await openKeyPrompt();
    }
    if (!key) throw new Error('Groq API key required for AI parsing. Tap ⚙ to add it.');
    return key.trim();
  }

  async function callGroq(systemPrompt, userPrompt, temperature = 0.2) {
    const key = await getGroqKey();
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      if (res.status === 401) localStorage.removeItem(GROQ_KEY_STORAGE);
      throw new Error(`Groq API error (${res.status}): ${err}`);
    }
    const data = await res.json();
    return JSON.parse(data.choices[0].message.content);
  }

  // ── Backup Export / Import ──────────────────────────────────────────────────
  function exportBackup() {
    const data = loadStore();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dashboard-backup-${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function importBackup() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return resolve(false);
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          saveStore({ ...defaultStore(), ...parsed });
          emitBroadcast('rings_updated', {});
          location.reload();
          resolve(true);
        } catch (e) {
          reject(e);
        }
      };
      input.click();
    });
  }

  // ── Google Identity Services (Calendar OAuth) ───────────────────────────────
  function getGoogleClientId() {
    return localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE) || DEFAULT_GOOGLE_CLIENT_ID;
  }

  function getGoogleToken() {
    const tok = localStorage.getItem(GOOGLE_TOKEN_STORAGE);
    const exp = Number(localStorage.getItem(GOOGLE_TOKEN_EXP_STORAGE) || '0');
    if (tok && Date.now() < exp - 30000) return tok;
    return null;
  }

  function signInGoogle() {
    return new Promise((resolve, reject) => {
      if (!window.google?.accounts?.oauth2) {
        return reject(new Error('Google Sign-In script still loading — try again in a second.'));
      }
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: getGoogleClientId(),
        scope: 'https://www.googleapis.com/auth/calendar',
        callback: resp => {
          if (resp.error) return reject(new Error(resp.error_description || resp.error));
          localStorage.setItem(GOOGLE_TOKEN_STORAGE, resp.access_token);
          localStorage.setItem(GOOGLE_TOKEN_EXP_STORAGE, String(Date.now() + (Number(resp.expires_in) || 3600) * 1000));
          const btn = document.getElementById('pd-gcal-btn');
          if (btn) btn.remove();
          emitBroadcast('calendar_updated', {});
          location.reload();
          resolve(resp.access_token);
        },
      });
      client.requestAccessToken({ prompt: 'consent' });
    });
  }

  function signOutGoogle() {
    const tok = getGoogleToken();
    if (tok && window.google?.accounts?.oauth2) {
      try { window.google.accounts.oauth2.revoke(tok); } catch (_) {}
    }
    localStorage.removeItem(GOOGLE_TOKEN_STORAGE);
    localStorage.removeItem(GOOGLE_TOKEN_EXP_STORAGE);
    location.reload();
  }

  async function gcalFetch(endpoint, options = {}) {
    const tok = getGoogleToken();
    if (!tok) throw new Error('Not signed into Google');
    const res = await nativeFetch(`https://www.googleapis.com/calendar/v3/calendars/primary${endpoint}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (res.status === 401) {
      localStorage.removeItem(GOOGLE_TOKEN_STORAGE);
      localStorage.removeItem(GOOGLE_TOKEN_EXP_STORAGE);
      throw new Error('Google session expired — tap Sign in with Google again.');
    }
    if (!res.ok) throw new Error(`Google Calendar error (${res.status}): ${await res.text()}`);
    if (res.status === 204) return { ok: true };
    return res.json();
  }

  function toGoogleEventPayload(body) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    if (body.all_day) {
      const startD = (body.start_time || todayStr()).slice(0, 10);
      const endRaw = (body.end_time || startD).slice(0, 10);
      const endObj = new Date(endRaw + 'T00:00:00');
      if (endRaw <= startD) endObj.setDate(endObj.getDate() + 1);
      return {
        summary: body.title || body.summary || 'Event',
        description: body.description || '',
        start: { date: startD },
        end: { date: localDateStr(endObj) },
      };
    }
    const ensureSec = t => (t && t.length === 16 ? t + ':00' : t);
    const startISO = new Date(ensureSec(body.start_time)).toISOString();
    const endISO = new Date(ensureSec(body.end_time || body.start_time)).toISOString();
    return {
      summary: body.title || body.summary || 'Event',
      description: body.description || '',
      start: { dateTime: startISO, timeZone: tz },
      end: { dateTime: endISO, timeZone: tz },
    };
  }

  // ── Settings / Apple Calendar Floating Drawer ───────────────────────────────
  function openKeyPrompt() {
    return new Promise(resolve => {
      const val = window.prompt('Enter your free Groq API key (from console.groq.com) for AI logging:');
      if (val && val.trim()) {
        localStorage.setItem(GROQ_KEY_STORAGE, val.trim());
        resolve(val.trim());
      } else {
        resolve(null);
      }
    });
  }

  function injectSettingsPill() {
    if (document.getElementById('pd-pwa-pill')) return;
    const pill = document.createElement('button');
    pill.id = 'pd-pwa-pill';
    pill.title = 'PWA Settings, Groq Key & Apple Calendar (.ics)';
    pill.textContent = '⚙';
    Object.assign(pill.style, {
      position: 'fixed',
      bottom: '76px',
      right: '14px',
      zIndex: '9999',
      width: '38px',
      height: '38px',
      borderRadius: '50%',
      border: '1px solid rgba(255,255,255,0.16)',
      background: 'rgba(22,22,29,0.88)',
      color: '#eee',
      fontSize: '17px',
      cursor: 'pointer',
      backdropFilter: 'blur(8px)',
      boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
    });
    pill.onclick = () => {
      const existing = document.getElementById('pd-pwa-modal');
      if (existing) return existing.remove();
      const modal = document.createElement('div');
      modal.id = 'pd-pwa-modal';
      Object.assign(modal.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '10000',
        background: 'rgba(0,0,0,0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      });
      const hasKey = !!localStorage.getItem(GROQ_KEY_STORAGE);
      const hasGoogle = !!getGoogleToken();
      modal.innerHTML = `
        <div style="background:#14141b;border:1px solid #2b2b36;border-radius:14px;padding:18px;width:100%;max-width:340px;color:#eee;font-family:system-ui,sans-serif;display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong style="font-size:15px">Phone PWA Settings</strong>
            <button id="pd-m-close" style="background:none;border:0;color:#aaa;font-size:18px;cursor:pointer">✕</button>
          </div>
          <div style="font-size:12px;color:#9a9aa6">Data is saved locally on this device.</div>
          <button id="pd-m-google" style="padding:10px;border-radius:9px;border:1px solid #333;background:#1d1d27;color:#eee;cursor:pointer;text-align:left">
            ${hasGoogle ? '✅ Google Calendar Connected (Sign out)' : '🔑 Sign in with Google (Calendar)'}
          </button>
          <button id="pd-m-groq" style="padding:10px;border-radius:9px;border:1px solid #333;background:#1d1d27;color:#eee;cursor:pointer;text-align:left">
            🤖 ${hasKey ? 'Update' : 'Set'} Groq API Key ${hasKey ? '(saved ✓)' : '(not set)'}
          </button>
          <button id="pd-m-ics" style="padding:10px;border-radius:9px;border:1px solid #333;background:#1d1d27;color:#eee;cursor:pointer;text-align:left">
            📅 Export All Events to Apple Calendar (.ics)
          </button>
          <button id="pd-m-exp" style="padding:10px;border-radius:9px;border:1px solid #333;background:#1d1d27;color:#eee;cursor:pointer;text-align:left">
            💾 Export Backup (.json)
          </button>
          <button id="pd-m-imp" style="padding:10px;border-radius:9px;border:1px solid #333;background:#1d1d27;color:#eee;cursor:pointer;text-align:left">
            📥 Restore Backup (.json)
          </button>
        </div>
      `;
      modal.onclick = e => { if (e.target === modal) modal.remove(); };
      document.body.appendChild(modal);
      modal.querySelector('#pd-m-close').onclick = () => modal.remove();
      modal.querySelector('#pd-m-google').onclick = async () => {
        if (getGoogleToken()) return signOutGoogle();
        try { await signInGoogle(); } catch (e) { alert(e.message); }
      };
      modal.querySelector('#pd-m-groq').onclick = async () => {
        await openKeyPrompt();
        modal.remove();
      };
      modal.querySelector('#pd-m-ics').onclick = () => {
        const s = loadStore();
        if (!s.calendar_events.length) return alert('No calendar events yet.');
        downloadIcs(s.calendar_events, `dashboard-calendar-${todayStr()}.ics`);
      };
      modal.querySelector('#pd-m-exp').onclick = () => exportBackup();
      modal.querySelector('#pd-m-imp').onclick = () => importBackup();
    };
    document.body.appendChild(pill);

    if (!getGoogleToken() && !document.getElementById('pd-gcal-btn')) {
      const gbtn = document.createElement('button');
      gbtn.id = 'pd-gcal-btn';
      gbtn.textContent = '🔑 Google';
      gbtn.title = 'Sign in with Google for Calendar sync';
      Object.assign(gbtn.style, {
        position: 'fixed',
        bottom: '76px',
        right: '60px',
        zIndex: '9999',
        height: '38px',
        padding: '0 12px',
        borderRadius: '19px',
        border: '1px solid rgba(46,226,125,0.35)',
        background: 'rgba(22,22,29,0.92)',
        color: '#2ee27d',
        fontSize: '12px',
        fontWeight: '600',
        cursor: 'pointer',
        backdropFilter: 'blur(8px)',
        boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
      });
      gbtn.onclick = async () => {
        try { await signInGoogle(); } catch (e) { alert(e.message); }
      };
      document.body.appendChild(gbtn);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectSettingsPill);
  } else {
    injectSettingsPill();
  }

  // ── API Router ──────────────────────────────────────────────────────────────
  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function handleApi(path, method, query, body) {
    const s = loadStore();

    // Auth
    if (path === '/api/auth/me') {
      return jsonResponse({ user: { id: 1, email: 'local@dashboard', name: 'Daksh', avatar: null } });
    }

    // Rings
    if (path === '/api/rings/today' && method === 'GET') {
      const date = query.get('date') || todayStr();
      const rings = getOrCreateRings(s, date);
      saveStore(s);
      return jsonResponse({ ...rings, protein_goal: parseInt(s.goals.protein_goal || '130', 10) });
    }
    if (path === '/api/rings/today' && method === 'PATCH') {
      const today = todayStr();
      const r = getOrCreateRings(s, today);
      if (body.protein_intake !== undefined) r.protein_intake = body.protein_intake;
      if (body.creatine_taken !== undefined) r.creatine_taken = body.creatine_taken ? 1 : 0;
      if (body.workout_done !== undefined) r.workout_done = body.workout_done ? 1 : 0;
      if (body.schedule_completion !== undefined) r.schedule_completion = body.schedule_completion;
      saveStore(s);
      emitBroadcast('rings_updated', r);
      return jsonResponse(r);
    }

    // Meals
    if (path === '/api/meals' && method === 'GET') {
      const date = query.get('date') || todayStr();
      return jsonResponse(s.meals.filter(m => m.date === date));
    }
    if (path === '/api/meals' && method === 'POST') {
      const date = body.date || todayStr();
      if (!body.name) return jsonResponse({ error: 'name required' }, 400);
      const id = ++s.nextId;
      s.meals.push({
        id,
        date,
        name: body.name,
        calories: Number(body.calories) || 0,
        protein: Number(body.protein) || 0,
        carbs: Number(body.carbs) || 0,
        fat: Number(body.fat) || 0,
        notes: body.notes || null,
        meal_time: new Date().toISOString(),
      });
      const r = getOrCreateRings(s, date);
      r.protein_intake = s.meals.filter(m => m.date === date).reduce((a, m) => a + (m.protein || 0), 0);
      logActivity(s, 'meal_log', `Logged meal "${body.name}" (${body.calories || 0} kcal, ${body.protein || 0}g protein)`);
      saveStore(s);
      emitBroadcast('meals_updated', { date });
      emitBroadcast('rings_updated', r);
      return jsonResponse({ id });
    }
    if (path === '/api/meals/parse' && method === 'POST') {
      if (!body.text) return jsonResponse({ error: 'text required' }, 400);
      const meal = await callGroq(
        `You are a nutrition expert. Given a meal description, estimate the macros and return ONLY a JSON object with these fields:\n{\n  "name": "clean meal name",\n  "calories": number,\n  "protein": number (grams),\n  "carbs": number (grams),\n  "fat": number (grams)\n}\nBe realistic with portions.`,
        body.text
      );
      const date = body.date || todayStr();
      const id = ++s.nextId;
      const entry = {
        id,
        date,
        name: meal.name || body.text,
        calories: Number(meal.calories) || 0,
        protein: Number(meal.protein) || 0,
        carbs: Number(meal.carbs) || 0,
        fat: Number(meal.fat) || 0,
        meal_time: new Date().toISOString(),
      };
      s.meals.push(entry);
      const r = getOrCreateRings(s, date);
      r.protein_intake = s.meals.filter(m => m.date === date).reduce((a, m) => a + (m.protein || 0), 0);
      saveStore(s);
      emitBroadcast('meals_updated', { date });
      emitBroadcast('rings_updated', r);
      return jsonResponse({ ok: true, meal: entry });
    }
    if (path.startsWith('/api/meals/') && method === 'PUT') {
      const id = Number(path.split('/').pop());
      const meal = s.meals.find(m => m.id === id);
      if (!meal) return jsonResponse({ error: 'Not found' }, 404);
      Object.assign(meal, {
        name: body.name || meal.name,
        calories: body.calories ?? meal.calories,
        protein: body.protein ?? meal.protein,
        carbs: body.carbs ?? meal.carbs,
        fat: body.fat ?? meal.fat,
        notes: body.notes ?? meal.notes,
      });
      const r = getOrCreateRings(s, meal.date);
      r.protein_intake = s.meals.filter(m => m.date === meal.date).reduce((a, m) => a + (m.protein || 0), 0);
      saveStore(s);
      emitBroadcast('meals_updated', { date: meal.date });
      emitBroadcast('rings_updated', r);
      return jsonResponse({ ok: true });
    }
    if (path.startsWith('/api/meals/') && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      const meal = s.meals.find(m => m.id === id);
      if (!meal) return jsonResponse({ error: 'Not found' }, 404);
      s.meals = s.meals.filter(m => m.id !== id);
      const r = getOrCreateRings(s, meal.date);
      r.protein_intake = s.meals.filter(m => m.date === meal.date).reduce((a, m) => a + (m.protein || 0), 0);
      saveStore(s);
      emitBroadcast('meals_updated', { date: meal.date });
      emitBroadcast('rings_updated', r);
      return jsonResponse({ ok: true });
    }

    // Calories burnt
    if (path === '/api/calories' && method === 'GET') {
      const date = query.get('date') || todayStr();
      const entries = s.calorie_burns.filter(e => e.date === date);
      const total = entries.reduce((sum, e) => sum + e.calories, 0);
      return jsonResponse({ date, total, entries });
    }
    if (path === '/api/calories/week' && method === 'GET') {
      const mon = new Date(weekStartStr());
      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        return localDateStr(d);
      });
      const dailyTotals = Object.fromEntries(dates.map(d => [d, 0]));
      s.calorie_burns.forEach(e => {
        if (dailyTotals[e.date] !== undefined) dailyTotals[e.date] += e.calories;
      });
      return jsonResponse({ week_start: dates[0], dates, dailyTotals });
    }
    if (path === '/api/calories' && method === 'POST') {
      const cals = parseFloat(body.calories);
      if (!body.activity || !cals || cals <= 0) return jsonResponse({ error: 'activity and positive calories required' }, 400);
      const date = body.date || todayStr();
      const id = ++s.nextId;
      s.calorie_burns.push({ id, date, activity: body.activity.trim(), calories: cals, created_at: new Date().toISOString() });
      saveStore(s);
      emitBroadcast('calories_burnt_updated', { date });
      return jsonResponse({ ok: true, id, date, activity: body.activity, calories: cals });
    }
    if (path === '/api/calories/parse' && method === 'POST') {
      if (!body.text) return jsonResponse({ error: 'text required' }, 400);
      const burn = await callGroq(
        `You are a fitness expert. Given a workout/activity description, estimate calories burnt and return ONLY a JSON object:\n{\n  "activity": "clean activity name",\n  "calories": number\n}`,
        body.text
      );
      const date = body.date || todayStr();
      const id = ++s.nextId;
      s.calorie_burns.push({ id, date, activity: burn.activity || body.text, calories: Number(burn.calories) || 0, created_at: new Date().toISOString() });
      saveStore(s);
      emitBroadcast('calories_burnt_updated', { date });
      return jsonResponse({ ok: true, id, date, ...burn });
    }
    if (path.startsWith('/api/calories/') && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      s.calorie_burns = s.calorie_burns.filter(e => e.id !== id);
      saveStore(s);
      return jsonResponse({ ok: true });
    }

    // Habits
    if (path === '/api/habits' && method === 'GET') {
      const date = query.get('date') || todayStr();
      const active = s.habits.filter(h => h.is_active).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      return jsonResponse(active.map(h => ({ ...h, completed_today: s.habit_logs[`${h.id}:${date}`] ? 1 : 0 })));
    }
    if (path === '/api/habits' && method === 'POST') {
      if (!body.name) return jsonResponse({ error: 'name required' }, 400);
      const id = ++s.nextId;
      s.habits.push({ id, name: body.name, description: body.description || null, icon: body.icon || '✓', sort_order: s.habits.length + 1, is_active: 1 });
      saveStore(s);
      return jsonResponse({ id });
    }
    if (path === '/api/habits/reorder' && method === 'PUT') {
      if (Array.isArray(body.ids)) {
        body.ids.forEach((id, i) => {
          const h = s.habits.find(x => x.id === Number(id));
          if (h) h.sort_order = i + 1;
        });
        saveStore(s);
      }
      return jsonResponse({ ok: true });
    }
    if (path === '/api/habits/week' && method === 'GET') {
      const mon = new Date(weekStartStr());
      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        return localDateStr(d);
      });
      const active = s.habits.filter(h => h.is_active).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      const result = active.map(h => {
        const days = dates.map(d => !!s.habit_logs[`${h.id}:${d}`]);
        const doneDates = Object.keys(s.habit_logs)
          .filter(k => k.startsWith(`${h.id}:`) && s.habit_logs[k])
          .map(k => k.split(':')[1])
          .sort()
          .reverse();
        return { ...h, days, dates, streak: computeStreak(doneDates) };
      });
      return jsonResponse({ week_start: dates[0], dates, habits: result });
    }
    if (path.match(/^\/api\/habits\/\d+\/complete$/) && method === 'PATCH') {
      const id = Number(path.split('/')[3]);
      const date = body.date || todayStr();
      const completed = body.completed !== undefined ? !!body.completed : true;
      s.habit_logs[`${id}:${date}`] = completed;
      saveStore(s);
      emitBroadcast('habits_updated', { date });
      return jsonResponse({ ok: true });
    }
    if (path.match(/^\/api\/habits\/\d+$/) && method === 'PUT') {
      const id = Number(path.split('/').pop());
      const h = s.habits.find(x => x.id === id);
      if (h) {
        if (body.name !== undefined) h.name = body.name;
        if (body.icon !== undefined) h.icon = body.icon;
        if (body.description !== undefined) h.description = body.description;
        saveStore(s);
      }
      return jsonResponse({ ok: true });
    }
    if (path.match(/^\/api\/habits\/\d+$/) && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      const h = s.habits.find(x => x.id === id);
      if (h) { h.is_active = 0; saveStore(s); }
      return jsonResponse({ ok: true });
    }

    // Goals (settings + intentions)
    if (path === '/api/goals' && method === 'GET') {
      return jsonResponse(s.goals);
    }
    if (path === '/api/goals/intention' && method === 'GET') {
      const date = query.get('date') || todayStr();
      return jsonResponse(s.goals[`intention_${date}`] ? { date, text: s.goals[`intention_${date}`] } : null);
    }
    if (path === '/api/goals/intention' && method === 'POST') {
      const date = body.date || todayStr();
      s.goals[`intention_${date}`] = body.text;
      saveStore(s);
      return jsonResponse({ ok: true });
    }
    if (path.startsWith('/api/goals/') && method === 'PUT') {
      const key = path.split('/').pop();
      s.goals[key] = String(body.value);
      saveStore(s);
      emitBroadcast('goals_updated', { key, value: body.value });
      return jsonResponse({ ok: true });
    }

    // Goal Tracker
    if (path === '/api/goal-tracker' && method === 'GET') {
      const now = query.get('date') ? new Date(query.get('date') + 'T00:00:00') : new Date();
      const active = s.goal_definitions.filter(g => g.is_active);
      return jsonResponse(active.map(g => {
        const pk = periodKey(g.period, now);
        const prog = s.goal_progress[`${g.id}:${pk}`] || { value: 0, completed: false };
        return { ...g, period_key: pk, value: prog.value || 0, completed: !!prog.completed };
      }));
    }
    if (path === '/api/goal-tracker' && method === 'POST') {
      const id = ++s.nextId;
      s.goal_definitions.push({
        id,
        title: body.title,
        period: body.period,
        target_value: body.target_value ?? 1,
        unit: body.unit || '',
        icon: body.icon || '🎯',
        is_active: 1,
      });
      saveStore(s);
      emitBroadcast('goal_tracker_updated', null);
      return jsonResponse({ id });
    }
    if (path.match(/^\/api\/goal-tracker\/\d+\/progress$/) && method === 'POST') {
      const id = Number(path.split('/')[3]);
      const g = s.goal_definitions.find(x => x.id === id);
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      const when = body.date ? new Date(body.date + 'T00:00:00') : new Date();
      const pk = periodKey(g.period, when);
      const cur = s.goal_progress[`${id}:${pk}`] || { value: 0, completed: false };
      const newVal = body.value !== undefined ? Number(body.value) : cur.value + Number(body.delta ?? 1);
      const completed = newVal >= g.target_value;
      s.goal_progress[`${id}:${pk}`] = { value: newVal, completed };
      saveStore(s);
      emitBroadcast('goal_tracker_updated', null);
      return jsonResponse({ ok: true, value: newVal, completed });
    }
    if (path.match(/^\/api\/goal-tracker\/\d+$/) && method === 'PUT') {
      const id = Number(path.split('/').pop());
      const g = s.goal_definitions.find(x => x.id === id);
      if (g) { Object.assign(g, body); saveStore(s); }
      emitBroadcast('goal_tracker_updated', null);
      return jsonResponse({ ok: true });
    }
    if (path.match(/^\/api\/goal-tracker\/\d+$/) && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      const g = s.goal_definitions.find(x => x.id === id);
      if (g) { g.is_active = 0; saveStore(s); }
      emitBroadcast('goal_tracker_updated', null);
      return jsonResponse({ ok: true });
    }

    // Workouts
    if (path === '/api/workouts' && method === 'GET') {
      const ws = weekStartStr();
      const totals = {};
      s.workouts.filter(w => w.week_start_date === ws).forEach(w => {
        totals[w.muscle_group] = (totals[w.muscle_group] || 0) + w.sets;
      });
      return jsonResponse(Object.entries(totals).map(([muscle_group, total_sets]) => ({ muscle_group, total_sets })));
    }
    if (path === '/api/workouts' && method === 'POST') {
      const date = todayStr();
      const ws = weekStartStr();
      const row = s.workouts.find(w => w.muscle_group === body.muscle_group && w.date === date);
      if (row) row.sets += 1;
      else s.workouts.push({ muscle_group: body.muscle_group, sets: 1, week_start_date: ws, date });
      saveStore(s);
      emitBroadcast('workouts_updated', { date });
      return jsonResponse({ ok: true });
    }
    if (path === '/api/workouts/decrement' && method === 'POST') {
      const date = todayStr();
      const row = s.workouts.find(w => w.muscle_group === body.muscle_group && w.date === date);
      if (row && row.sets > 0) row.sets -= 1;
      saveStore(s);
      emitBroadcast('workouts_updated', { date });
      return jsonResponse({ ok: true });
    }

    // Runs
    if (path === '/api/runs/week' && method === 'GET') {
      const ws = weekStartStr();
      const rows = s.runs.filter(r => r.week_start_date === ws).sort((a, b) => a.date.localeCompare(b.date));
      const start = new Date(ws + 'T00:00:00');
      const days = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        const ds = localDateStr(d);
        const run = rows.find(r => r.date === ds);
        return { date: ds, distance_km: run?.distance_km || 0 };
      });
      const totalDist = rows.reduce((sum, r) => sum + Number(r.distance_km || 0), 0);
      return jsonResponse({ week_start: ws, runs: rows, days, total_runs: rows.length, total_distance_km: Math.round(totalDist * 10) / 10 });
    }
    if (path === '/api/runs/trend' && method === 'GET') {
      const byWeek = {};
      s.runs.forEach(r => {
        if (!byWeek[r.week_start_date]) byWeek[r.week_start_date] = [];
        byWeek[r.week_start_date].push(r);
      });
      const result = Object.keys(byWeek).sort().slice(-24).map(ws => {
        const list = byWeek[ws];
        const dist = list.reduce((a, b) => a + Number(b.distance_km || 0), 0);
        const paceSecs = list.map(p => paceToSeconds(p.pace)).filter(x => x != null);
        const avg = paceSecs.length ? paceSecs.reduce((a, b) => a + b, 0) / paceSecs.length : null;
        const vo2 = avg ? Math.round((55 - Math.min(Math.max(avg - 240, 0), 180) / 180 * 17) * 10) / 10 : null;
        return { week_start: ws, distance_km: Math.round(dist * 10) / 10, avg_pace_sec: avg ? Math.round(avg) : null, avg_pace: secondsToPace(avg), vo2max: vo2 };
      });
      return jsonResponse(result);
    }
    if (path === '/api/runs' && method === 'POST') {
      const d = body.date || todayStr();
      const ws = weekStartStr(new Date(d + 'T00:00:00'));
      const id = ++s.nextId;
      s.runs.push({ id, date: d, week_start_date: ws, distance_km: Number(body.distance_km), pace: body.pace || null, cadence: body.cadence || null, bpm: body.bpm || null });
      saveStore(s);
      emitBroadcast('runs_updated', { date: d });
      return jsonResponse({ id });
    }

    // Study
    if (path === '/api/study' && method === 'GET') {
      const date = query.get('date') || todayStr();
      const sessions = s.study_sessions.filter(x => x.date === date);
      const total_minutes = sessions.reduce((a, b) => a + b.duration_minutes, 0);
      return jsonResponse({ date, total_minutes, sessions });
    }
    if (path === '/api/study/week' && method === 'GET') {
      const mon = new Date(weekStartStr());
      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        return localDateStr(d);
      });
      const dailyTotals = Object.fromEntries(dates.map(d => [d, 0]));
      s.study_sessions.forEach(x => { if (dailyTotals[x.date] !== undefined) dailyTotals[x.date] += x.duration_minutes; });
      return jsonResponse({ week_start: dates[0], dates, dailyTotals });
    }
    if (path === '/api/study' && method === 'POST') {
      const duration = (parseInt(body.hours, 10) || 0) * 60 + (parseInt(body.minutes, 10) || 0);
      if (!body.title || duration <= 0) return jsonResponse({ error: 'title and positive duration required' }, 400);
      const date = body.date || todayStr();
      const id = ++s.nextId;
      const item = { id, date, title: body.title.trim(), duration_minutes: duration, created_at: new Date().toISOString() };
      s.study_sessions.push(item);
      saveStore(s);
      return jsonResponse({ ok: true, ...item });
    }
    if (path.startsWith('/api/study/') && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      s.study_sessions = s.study_sessions.filter(x => x.id !== id);
      saveStore(s);
      return jsonResponse({ ok: true });
    }

    // Weight
    if (path === '/api/weight' && method === 'GET') {
      const days = parseInt(query.get('days') || '30', 10);
      return jsonResponse([...s.weight_logs].sort((a, b) => a.date.localeCompare(b.date)).slice(-days));
    }
    if (path === '/api/weight' && method === 'POST') {
      const date = body.date || todayStr();
      const existing = s.weight_logs.find(w => w.date === date);
      if (existing) { existing.weight = body.weight; existing.unit = body.unit || 'kg'; }
      else s.weight_logs.push({ id: ++s.nextId, date, weight: body.weight, unit: body.unit || 'kg' });
      saveStore(s);
      emitBroadcast('weight_updated', { date, weight: body.weight });
      return jsonResponse({ ok: true });
    }

    // Custom Cards
    if (path === '/api/cards' && method === 'GET') {
      const active = s.custom_cards.filter(c => c.is_active);
      return jsonResponse(active.map(c => {
        const pk = periodKey(c.frequency, new Date());
        return { ...c, period_key: pk, current_values: s.custom_card_logs[`${c.id}:${pk}`] || {} };
      }));
    }
    if (path === '/api/cards' && method === 'POST') {
      const id = ++s.nextId;
      const qtys = Array.isArray(body.quantities) && body.quantities.length ? body.quantities : [{ name: body.value_label || 'value', unit: body.unit || '' }];
      s.custom_cards.push({
        id,
        title: body.title,
        icon: body.icon || '📊',
        value_label: body.value_label || '',
        unit: body.unit || '',
        viz_mode: body.viz_mode || 'ring',
        frequency: body.frequency || 'daily',
        target_value: Number(body.target_value) || 1,
        quantities: qtys,
        is_active: 1,
      });
      saveStore(s);
      return jsonResponse({ id });
    }
    if (path.match(/^\/api\/cards\/\d+\/log$/) && method === 'POST') {
      const id = Number(path.split('/')[3]);
      const card = s.custom_cards.find(c => c.id === id);
      if (!card) return jsonResponse({ error: 'card not found' }, 404);
      const pk = periodKey(card.frequency, new Date());
      let newValues = body.values || {};
      if (body.value !== undefined && !body.values) {
        const firstName = card.quantities?.[0]?.name || 'value';
        newValues = { [firstName]: Number(body.value) };
      }
      s.custom_card_logs[`${id}:${pk}`] = newValues;
      saveStore(s);
      return jsonResponse({ ok: true, values: newValues, period_key: pk });
    }
    if (path.match(/^\/api\/cards\/\d+$/) && method === 'PUT') {
      const id = Number(path.split('/').pop());
      const card = s.custom_cards.find(c => c.id === id);
      if (card) { Object.assign(card, body); saveStore(s); }
      return jsonResponse({ ok: true });
    }
    if (path.match(/^\/api\/cards\/\d+$/) && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      const card = s.custom_cards.find(c => c.id === id);
      if (card) { card.is_active = 0; saveStore(s); }
      return jsonResponse({ ok: true });
    }

    // Calendar (Google Calendar when signed in, else Local + Apple Calendar .ics export)
    if (path === '/api/calendar/events' && method === 'GET') {
      const date = query.get('date');
      const days = parseInt(query.get('days') || '7', 10);
      if (getGoogleToken()) {
        let start, end;
        if (date) {
          const [y, m, d] = date.split('-').map(Number);
          start = new Date(y, m - 1, d, 0, 0, 0);
          end = new Date(y, m - 1, d + 1, 0, 0, 0);
        } else {
          const now = new Date();
          start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
          end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
        }
        const qs = new URLSearchParams({
          timeMin: start.toISOString(),
          timeMax: end.toISOString(),
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '50',
        });
        const data = await gcalFetch(`/events?${qs.toString()}`);
        return jsonResponse(data.items || []);
      }
      let list = s.calendar_events;
      if (date) {
        list = list.filter(ev => (ev.start?.dateTime || ev.start?.date || '').slice(0, 10) === date);
      } else {
        const start = todayStr();
        const endD = new Date();
        endD.setDate(endD.getDate() + days);
        const end = localDateStr(endD);
        list = list.filter(ev => {
          const d = (ev.start?.dateTime || ev.start?.date || '').slice(0, 10);
          return d >= start && d <= end;
        });
      }
      return jsonResponse(list);
    }
    if (path === '/api/calendar/week' && method === 'GET') {
      const mon = new Date(weekStartStr() + 'T00:00:00');
      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(mon);
        d.setDate(mon.getDate() + i);
        return localDateStr(d);
      });
      if (getGoogleToken()) {
        const nextMon = new Date(mon);
        nextMon.setDate(mon.getDate() + 7);
        const qs = new URLSearchParams({
          timeMin: mon.toISOString(),
          timeMax: nextMon.toISOString(),
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
        });
        const data = await gcalFetch(`/events?${qs.toString()}`);
        const items = data.items || [];
        const days = dates.map(ds => ({
          date: ds,
          events: items.filter(ev => (ev.start?.dateTime || ev.start?.date || '').slice(0, 10) === ds),
        }));
        return jsonResponse({ week_start: dates[0], dates, days });
      }
      const days = dates.map(ds => ({
        date: ds,
        events: s.calendar_events.filter(ev => (ev.start?.dateTime || ev.start?.date || '').slice(0, 10) === ds),
      }));
      return jsonResponse({ week_start: dates[0], dates, days });
    }
    if (path === '/api/calendar/events' && method === 'POST') {
      if (getGoogleToken()) {
        const created = await gcalFetch('/events', {
          method: 'POST',
          body: JSON.stringify(toGoogleEventPayload(body)),
        });
        return jsonResponse(created);
      }
      const id = `ev_${++s.nextId}`;
      const ev = {
        id,
        summary: body.title || body.summary || 'Event',
        description: body.description || '',
        start: body.all_day ? { date: (body.start_time || todayStr()).slice(0, 10) } : { dateTime: body.start_time },
        end: body.all_day ? { date: (body.end_time || body.start_time || todayStr()).slice(0, 10) } : { dateTime: body.end_time || body.start_time },
      };
      s.calendar_events.push(ev);
      saveStore(s);
      downloadIcs(ev, `${ev.summary.replace(/[^a-z0-9]/gi, '_')}.ics`);
      return jsonResponse(ev);
    }
    if (path.startsWith('/api/calendar/events/') && method === 'PUT') {
      const id = path.split('/').pop();
      if (getGoogleToken()) {
        const updated = await gcalFetch(`/events/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(toGoogleEventPayload(body)),
        });
        return jsonResponse(updated);
      }
      const ev = s.calendar_events.find(e => e.id === id);
      if (ev) {
        if (body.title) ev.summary = body.title;
        if (body.description !== undefined) ev.description = body.description;
        if (body.start_time) ev.start = body.all_day ? { date: body.start_time.slice(0, 10) } : { dateTime: body.start_time };
        if (body.end_time) ev.end = body.all_day ? { date: body.end_time.slice(0, 10) } : { dateTime: body.end_time };
        saveStore(s);
      }
      return jsonResponse(ev || { ok: true });
    }
    if (path.startsWith('/api/calendar/events/') && method === 'DELETE') {
      const id = path.split('/').pop();
      if (getGoogleToken()) {
        await gcalFetch(`/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return jsonResponse({ ok: true });
      }
      s.calendar_events = s.calendar_events.filter(e => e.id !== id);
      saveStore(s);
      return jsonResponse({ ok: true });
    }
    if (path === '/api/calendar/parse' && method === 'POST') {
      if (!body.text) return jsonResponse({ error: 'text required' }, 400);
      const now = new Date();
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const pad = n => String(n).padStart(2, '0');
      const todayContext = `${todayStr()} ${pad(now.getHours())}:${pad(now.getMinutes())} (${dayNames[now.getDay()]})`;
      const existing = body.events || s.calendar_events;
      const eventsCtx = existing.length
        ? '\n\nExisting events:\n' + existing.map(ev => `  id="${ev.id}" title="${ev.summary}" time=${ev.start?.dateTime || 'all-day'}`).join('\n')
        : '';

      const parsed = await callGroq(
        `You are a calendar assistant. Return ONLY this JSON:\n{\n  "action": "create",\n  "event_id": null,\n  "title": "clean event title",\n  "start_time": "YYYY-MM-DDTHH:MM:00",\n  "end_time": "YYYY-MM-DDTHH:MM:00",\n  "all_day": false,\n  "description": ""\n}\nRules:\n- action: "create", "update", or "delete"\n- Local time only, no Z suffix`,
        `Today is ${todayContext}.${eventsCtx}\n\nInstruction: ${body.text}`,
        0.1
      );
      if (getGoogleToken()) {
        if (parsed.action === 'delete' && parsed.event_id) {
          await gcalFetch(`/events/${encodeURIComponent(parsed.event_id)}`, { method: 'DELETE' });
          return jsonResponse({ ok: true, action: 'delete' });
        }
        if (parsed.action === 'update' && parsed.event_id) {
          const event = await gcalFetch(`/events/${encodeURIComponent(parsed.event_id)}`, {
            method: 'PATCH',
            body: JSON.stringify(toGoogleEventPayload(parsed)),
          });
          return jsonResponse({ ok: true, action: 'update', event });
        }
        const event = await gcalFetch('/events', {
          method: 'POST',
          body: JSON.stringify(toGoogleEventPayload(parsed)),
        });
        return jsonResponse({ ok: true, action: 'create', event });
      }
      if (parsed.action === 'delete' && parsed.event_id) {
        s.calendar_events = s.calendar_events.filter(e => e.id !== parsed.event_id);
        saveStore(s);
        return jsonResponse({ ok: true, action: 'delete' });
      }
      if (parsed.action === 'update' && parsed.event_id) {
        const ev = s.calendar_events.find(e => e.id === parsed.event_id);
        if (ev) {
          if (parsed.title) ev.summary = parsed.title;
          if (parsed.start_time) ev.start = parsed.all_day ? { date: parsed.start_time.slice(0, 10) } : { dateTime: parsed.start_time };
          if (parsed.end_time) ev.end = parsed.all_day ? { date: parsed.end_time.slice(0, 10) } : { dateTime: parsed.end_time };
          saveStore(s);
        }
        return jsonResponse({ ok: true, action: 'update', event: ev });
      }
      const ev = {
        id: `ev_${++s.nextId}`,
        summary: parsed.title || body.text,
        description: parsed.description || '',
        start: parsed.all_day ? { date: (parsed.start_time || todayStr()).slice(0, 10) } : { dateTime: parsed.start_time },
        end: parsed.all_day ? { date: (parsed.end_time || parsed.start_time || todayStr()).slice(0, 10) } : { dateTime: parsed.end_time || parsed.start_time },
      };
      s.calendar_events.push(ev);
      saveStore(s);
      downloadIcs(ev, `${ev.summary.replace(/[^a-z0-9]/gi, '_')}.ics`);
      return jsonResponse({ ok: true, action: 'create', event: ev });
    }

    // Logs & Reports
    if (path === '/api/logs' && method === 'GET') {
      const days = parseInt(query.get('days') || '7', 10);
      const out = [];
      for (let i = 0; i < days; i++) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const ds = localDateStr(d);
        out.push({
          date: ds,
          rings: s.rings[ds] || { protein_intake: 0, workout_done: 0 },
          meals: s.meals.filter(m => m.date === ds),
          habits: s.habits.filter(h => h.is_active).map(h => ({ name: h.name, icon: h.icon, completed: s.habit_logs[`${h.id}:${ds}`] ? 1 : 0 })),
          weight: s.weight_logs.find(w => w.date === ds) || null,
          goals: [],
        });
      }
      return jsonResponse(out);
    }
    if (path === '/api/logs/activity' && method === 'GET') {
      return jsonResponse(s.activity_log);
    }
    if (path.startsWith('/api/logs/activity/') && method === 'DELETE') {
      const id = Number(path.split('/').pop());
      s.activity_log = s.activity_log.filter(a => a.id !== id);
      saveStore(s);
      return jsonResponse({ ok: true });
    }
    if (path === '/api/logs/reports' && method === 'GET') {
      return jsonResponse([]);
    }

    // Backup (Download / Upload JSON)
    if (path === '/api/backup/trigger' && method === 'POST') {
      exportBackup();
      return jsonResponse({ ok: true });
    }
    if (path === '/api/backup/restore-from-drive' && method === 'POST') {
      await importBackup();
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: `Unknown local API route: ${method} ${path}` }, 404);
  }

  // ── Intercept window.fetch for /api/* ───────────────────────────────────────
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : input?.url || '';
    let url;
    try {
      url = new URL(rawUrl, location.href);
    } catch (_) {
      return nativeFetch(input, init);
    }

    if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
      const method = (init.method || 'GET').toUpperCase();
      let body = {};
      if (init.body && typeof init.body === 'string') {
        try { body = JSON.parse(init.body); } catch (_) {}
      }
      try {
        return await handleApi(url.pathname, method, url.searchParams, body);
      } catch (e) {
        return jsonResponse({ error: e.message || 'Local API error' }, 500);
      }
    }

    return nativeFetch(input, init);
  };
})();
