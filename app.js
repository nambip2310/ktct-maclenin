(function () {
  'use strict';

  const STORAGE_KEY = 'ktct_mln_study_state_v1';
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  const DEFAULT_STORE = {
    questionStats: {}, // { [id]: { attempts, correctCount, lastCorrect, consecutiveCorrect, inWrongBook, bookmarked } }
    flashcardStats: {}, // { ["c1-0"]: "known" | "unknown" }
    examHistory: [], // [{ id, date, label, score10, correct, wrong, blank, total, durationSec, chapterStats }]
    studyDays: [], // ["YYYY-MM-DD"]
    settings: {
      theme: 'light',
      immediateExplanation: true,
      shuffleQuestions: false,
      shuffleOptions: false
    },
    activeSession: null // { type: 'practice'|'exam', label, chapterId, items: [{ qId, optionOrder }], answers: { [idx]: optOrigIdx }, flags: { [idx]: true }, currentIndex: 0, immediateExplanation, submitted: false, remainingSec: null, totalSec: null, startedAt }
  };

  let store = loadStore();
  let ui = {
    view: 'home', // home | chapter | session | exam | wrongbook | search | dashboard | settings
    chapterId: 1,
    chapterTab: 'summary', // summary | flashcards | practice
    fcFilter: 'all', // all | unknown | known
    fcIndex: 0,
    fcFlipped: false,
    fcOrder: [],
    practiceCount: 'all',
    practiceTopic: 'all',
    reviewFilter: 'all', // all | wrong | correct | blank | flagged
    searchQuery: '',
    searchChapter: 'all',
    searchTopic: 'all',
    searchStatus: 'all', // all | unseen | correct | wrong | flagged
    searchExpanded: {}
  };

  let examTimerId = null;
  let chapterChartInstance = null;
  let examChartInstance = null;
  let modalConfirmHandler = null;

  // ==================== STORAGE & UTILITIES ====================
  function loadStore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredCloneSafe(DEFAULT_STORE);
      const parsed = JSON.parse(raw);
      return {
        ...structuredCloneSafe(DEFAULT_STORE),
        ...parsed,
        settings: { ...DEFAULT_STORE.settings, ...(parsed.settings || {}) }
      };
    } catch (e) {
      return structuredCloneSafe(DEFAULT_STORE);
    }
  }

  function saveStore() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) {
      // Ignore storage quota or sandbox errors
    }
  }

  function structuredCloneSafe(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getAppData() {
    return window.APP || { chapters: [], exam: { totalQuestions: 80, minutes: 50, distribution: {} }, knowledge: {}, questions: [] };
  }

  function getQuestionById(id) {
    return getAppData().questions.find((q) => q.id === id) || null;
  }

  function getChapterById(id) {
    return getAppData().chapters.find((c) => c.id === Number(id)) || null;
  }

  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function touchStudyDay() {
    const t = todayStr();
    if (!store.studyDays.includes(t)) {
      store.studyDays.push(t);
      store.studyDays.sort();
      saveStore();
    }
    updateHeaderBadges();
  }

  function calcStreak() {
    if (!store.studyDays.length) return 0;
    const set = new Set(store.studyDays);
    let streak = 0;
    const d = new Date();
    // If user hasn't studied today yet, check starting from yesterday
    if (!set.has(todayStr())) {
      d.setDate(d.getDate() - 1);
    }
    while (true) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (set.has(key)) {
        streak += 1;
        d.setDate(d.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripVietnamese(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
  }


  let _searchIndexCache = null;
  function getSearchIndex() {
    const app = getAppData();
    if (_searchIndexCache && _searchIndexCache.count === app.questions.length) return _searchIndexCache;
    const qMap = new Map();
    for (const q of app.questions) {
      const blob = [
        q.question,
        ...(q.options || []),
        q.explanation?.correct || '',
        ...(q.explanation?.wrong || []),
        q.explanation?.source || '',
        q.explanation?.tip || '',
        q.topic || '',
        q.origin || ''
      ].join(' ');
      qMap.set(q.id, stripVietnamese(blob));
    }
    const sMap = new Map();
    for (const ch of app.chapters) {
      sMap.set(ch.id, stripVietnamese(app.knowledge[ch.id]?.summary || ''));
    }
    _searchIndexCache = { count: app.questions.length, qMap, sMap };
    return _searchIndexCache;
  }

  function highlightMatch(text, rawQuery) {
    const safeText = String(text == null ? '' : text);
    const qNorm = stripVietnamese(rawQuery).trim();
    if (!qNorm) return escapeHtml(safeText);

    // Map each char in safeText to normalized string indices
    const chars = Array.from(safeText);
    let norm = '';
    const mapStart = [];
    for (let i = 0; i < chars.length; i++) {
      const n = stripVietnamese(chars[i]);
      for (let k = 0; k < n.length; k++) {
        mapStart.push(i);
      }
      norm += n;
    }

    const ranges = [];
    let pos = 0;
    while (pos <= norm.length - qNorm.length) {
      const idx = norm.indexOf(qNorm, pos);
      if (idx === -1) break;
      const origStart = mapStart[idx];
      const origEnd = mapStart[idx + qNorm.length - 1] + 1;
      if (ranges.length && origStart <= ranges[ranges.length - 1][1]) {
        ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], origEnd);
      } else {
        ranges.push([origStart, origEnd]);
      }
      pos = idx + qNorm.length;
    }

    if (!ranges.length) return escapeHtml(safeText);
    let out = '';
    let last = 0;
    for (const [s, e] of ranges) {
      out += escapeHtml(chars.slice(last, s).join(''));
      out += '<mark class="search-hl">' + escapeHtml(chars.slice(s, e).join('')) + '</mark>';
      last = e;
    }
    out += escapeHtml(chars.slice(last).join(''));
    return out;
  }

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function renderMarkdown(md) {
    if (!md) return '<p class="text-slate-500">Chưa có nội dung tóm tắt cho chương này.</p>';
    const lines = String(md).split('\n');
    let html = '';
    let inUl = false;
    let inOl = false;

    function closeLists() {
      if (inUl) { html += '</ul>'; inUl = false; }
      if (inOl) { html += '</ol>'; inOl = false; }
    }

    function fmtMath(expr) {
      let e = expr.trim();
      e = e.replace(/\\text\{([^}]+)\}/g, '$1');
      e = e.replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '<span class="math-frac"><span class="math-num">$1</span><span class="math-den">$2</span></span>');
      e = e.replace(/\\bar\{([^}]+)\}/g, '$1\u0304');
      e = e.replace(/\\rightarrow/g, '→').replace(/\\Rightarrow/g, '⇒')
           .replace(/\\times/g, '×').replace(/\\cdot/g, '·')
           .replace(/\\Sigma/g, 'Σ').replace(/\\Delta/g, 'Δ')
           .replace(/\\%/g, '%').replace(/\\\{/g, '{').replace(/\\\}/g, '}')
           .replace(/_\{([^}]+)\}/g, '<sub>$1</sub>').replace(/_([0-9a-zA-Z]+)/g, '<sub>$1</sub>');
      return e;
    }

    function inlineFmt(line) {
      let s = escapeHtml(line);
      s = s.replace(/\$\$([^$]+)\$\$/g, (_, m) => `<span class="math-block">${fmtMath(m)}</span>`);
      s = s.replace(/\$([^$]+)\$/g, (_, m) => `<span class="math-inline">${fmtMath(m)}</span>`);
      s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
      return s;
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) { closeLists(); continue; }

      // Markdown table detection
      if (line.startsWith('|') && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
        closeLists();
        const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        const headers = parseRow(line);
        i += 2; // skip header + separator
        let rowsHtml = '';
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          const cells = parseRow(lines[i]);
          rowsHtml += '<tr>' + cells.map(c => `<td>${inlineFmt(c)}</td>`).join('') + '</tr>';
          i++;
        }
        i--; // compensate loop increment
        html += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headers.map(h => `<th>${inlineFmt(h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
        continue;
      }

      if (line.startsWith('## ')) {
        closeLists();
        html += `<h2>${inlineFmt(line.slice(3))}</h2>`;
      } else if (line.startsWith('### ')) {
        closeLists();
        html += `<h3>${inlineFmt(line.slice(4))}</h3>`;
      } else if (line.startsWith('#### ')) {
        closeLists();
        html += `<h4>${inlineFmt(line.slice(5))}</h4>`;
      } else if (line.startsWith('- ')) {
        if (inOl) { html += '</ol>'; inOl = false; }
        if (!inUl) { html += '<ul>'; inUl = true; }
        html += `<li>${inlineFmt(line.slice(2))}</li>`;
      } else if (/^\d+\.\s+/.test(line)) {
        if (inUl) { html += '</ul>'; inUl = false; }
        if (!inOl) { html += '<ol>'; inOl = true; }
        html += `<li>${inlineFmt(line.replace(/^\d+\.\s+/, ''))}</li>`;
      } else if (line.startsWith('$$') && line.endsWith('$$')) {
        closeLists();
        html += `<div class="math-block">${fmtMath(line.slice(2, -2))}</div>`;
      } else {
        closeLists();
        html += `<p>${inlineFmt(line)}</p>`;
      }
    }
    closeLists();
    return html;
  }

  function renderMath(container) {
    if (!container || typeof window.renderMathInElement !== 'function') return;
    try {
      window.renderMathInElement(container, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false }
        ],
        throwOnError: false
      });
    } catch (e) {
      // Fail gracefully if KaTeX unavailable
    }
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function showToast(msg, type = 'info') {
    const wrap = document.getElementById('toast-container');
    if (!wrap) return;
    const colors = {
      info: 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900',
      success: 'bg-emerald-600 text-white',
      error: 'bg-rose-600 text-white',
      warning: 'bg-amber-600 text-white'
    };
    const el = document.createElement('div');
    el.className = `pointer-events-auto px-4 py-2.5 rounded-xl text-sm font-medium shadow-lg fade-in ${colors[type] || colors.info}`;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 200ms';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  function openModal(title, body, confirmText, onConfirm, danger = false) {
    const modal = document.getElementById('app-modal');
    const titleEl = document.getElementById('modal-title');
    const bodyEl = document.getElementById('modal-body');
    const confirmBtn = document.getElementById('modal-confirm-btn');
    if (!modal) return;
    titleEl.textContent = title;
    bodyEl.textContent = body;
    confirmBtn.textContent = confirmText || 'Xác nhận';
    confirmBtn.className = danger
      ? 'px-4 py-2 rounded-xl text-sm font-semibold bg-rose-600 text-white hover:bg-rose-700 transition'
      : 'px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition';
    modalConfirmHandler = onConfirm;
    modal.classList.remove('hidden');
  }

  function closeModal() {
    const modal = document.getElementById('app-modal');
    if (modal) modal.classList.add('hidden');
    modalConfirmHandler = null;
  }

  // ==================== STATS & WRONG BOOK ====================
  function getWrongBookIds() {
    return Object.keys(store.questionStats).filter((id) => store.questionStats[id]?.inWrongBook && getQuestionById(id));
  }

  function recordAnswerStat(qId, isCorrect) {
    touchStudyDay();
    const cur = store.questionStats[qId] || {
      attempts: 0,
      correctCount: 0,
      lastCorrect: false,
      consecutiveCorrect: 0,
      inWrongBook: false,
      bookmarked: false
    };
    cur.attempts += 1;
    cur.lastCorrect = isCorrect;
    if (isCorrect) {
      cur.correctCount += 1;
      cur.consecutiveCorrect += 1;
      if (cur.inWrongBook && cur.consecutiveCorrect >= 2) {
        cur.inWrongBook = false;
        showToast('Đúng 2 lần liên tiếp! Câu hỏi đã ra khỏi Sổ tay câu sai.', 'success');
      }
    } else {
      cur.consecutiveCorrect = 0;
      cur.inWrongBook = true;
    }
    store.questionStats[qId] = cur;
    saveStore();
    updateHeaderBadges();
  }

  function toggleBookmark(qId) {
    const cur = store.questionStats[qId] || {
      attempts: 0,
      correctCount: 0,
      lastCorrect: false,
      consecutiveCorrect: 0,
      inWrongBook: false,
      bookmarked: false
    };
    cur.bookmarked = !cur.bookmarked;
    store.questionStats[qId] = cur;
    saveStore();
    return cur.bookmarked;
  }

  function getChapterStats(chId) {
    const qs = getAppData().questions.filter((q) => q.chapter === chId);
    const total = qs.length;
    let attempted = 0;
    let correct = 0;
    for (const q of qs) {
      const st = store.questionStats[q.id];
      if (st && st.attempts > 0) {
        attempted += 1;
        if (st.lastCorrect) correct += 1;
      }
    }
    return {
      total,
      attempted,
      correct,
      donePct: total ? Math.round((attempted / total) * 100) : 0,
      accPct: attempted ? Math.round((correct / attempted) * 100) : 0
    };
  }

  function getOriginalPapers() {
    const map = {};
    for (const q of getAppData().questions) {
      if (!q.origin) continue;
      const paper = q.origin.split(' - ')[0].trim();
      if (!map[paper]) map[paper] = [];
      map[paper].push(q);
    }
    return Object.entries(map).map(([name, qs]) => ({ name, count: qs.length, questions: qs }));
  }

  // ==================== THEME & HEADER ====================
  function applyTheme() {
    const isDark = store.settings.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
  }

  function updateHeaderBadges() {
    const wrongCount = getWrongBookIds().length;
    const navBadge = document.getElementById('nav-wrong-badge');
    const mobBadge = document.getElementById('mob-wrong-badge');
    if (navBadge) {
      navBadge.textContent = String(wrongCount);
      navBadge.classList.toggle('hidden', wrongCount === 0);
    }
    if (mobBadge) {
      mobBadge.textContent = String(wrongCount);
      mobBadge.classList.toggle('hidden', wrongCount === 0);
    }
    const streakEl = document.getElementById('streak-count');
    if (streakEl) streakEl.textContent = String(calcStreak());

    // Resume banner
    const banner = document.getElementById('resume-banner');
    const bannerText = document.getElementById('resume-banner-text');
    const sess = store.activeSession;
    if (banner && bannerText) {
      const showBanner = Boolean(sess && !sess.submitted && ui.view !== 'session');
      banner.classList.toggle('hidden', !showBanner);
      if (showBanner) {
        const answeredCount = Object.keys(sess.answers || {}).length;
        const timeInfo = sess.type === 'exam' && sess.remainingSec != null ? ` · Còn ${formatTime(sess.remainingSec)}` : '';
        bannerText.textContent = `Đang làm dở: ${sess.label} (${answeredCount}/${sess.items.length} câu${timeInfo})`;
      }
    }

    // Active nav styling
    const activeTab = ui.view === 'chapter' ? 'home' : ui.view === 'session' ? (store.activeSession?.type === 'exam' ? 'exam' : 'home') : ui.view;
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      const active = btn.dataset.nav === activeTab;
      btn.className = active
        ? 'nav-btn px-3 py-2 rounded-lg text-sm font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 transition flex items-center gap-1.5'
        : 'nav-btn px-3 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 transition flex items-center gap-1.5';
    });
    document.querySelectorAll('.mob-nav-btn').forEach((btn) => {
      const active = btn.dataset.nav === activeTab;
      btn.className = active
        ? 'mob-nav-btn flex flex-col items-center gap-0.5 py-1 rounded-lg text-indigo-600 dark:text-indigo-400 font-semibold relative'
        : 'mob-nav-btn flex flex-col items-center gap-0.5 py-1 rounded-lg text-slate-500 dark:text-slate-400 relative';
    });
  }

  // ==================== SESSION ENGINE (PRACTICE & EXAM) ====================
  function stopTimer() {
    if (examTimerId) {
      clearInterval(examTimerId);
      examTimerId = null;
    }
  }

  function startExamTimer() {
    stopTimer();
    const sess = store.activeSession;
    if (!sess || sess.type !== 'exam' || sess.submitted) return;
    examTimerId = setInterval(() => {
      if (!store.activeSession || store.activeSession.submitted) {
        stopTimer();
        return;
      }
      store.activeSession.remainingSec = Math.max(0, (store.activeSession.remainingSec || 0) - 1);
      saveStore();
      const timerEl = document.getElementById('exam-timer-display');
      if (timerEl) {
        timerEl.textContent = formatTime(store.activeSession.remainingSec);
        if (store.activeSession.remainingSec <= 300) {
          timerEl.classList.add('text-rose-600', 'dark:text-rose-400', 'animate-pulse');
        }
      }
      if (store.activeSession.remainingSec <= 0) {
        stopTimer();
        submitActiveSession(true);
      }
    }, 1000);
  }

  function buildSessionItems(questions, doShuffleQ, doShuffleOpt) {
    const list = doShuffleQ ? shuffleArray(questions) : questions.slice();
    return list.map((q) => {
      const baseOrder = q.options.map((_, i) => i);
      const canShuffle = doShuffleOpt && q.shuffleSafe !== false;
      return {
        qId: q.id,
        optionOrder: canShuffle ? shuffleArray(baseOrder) : baseOrder
      };
    });
  }

  function startSession({ type, label, chapterId = null, questions, minutes = null, immediateExplanation = null }) {
    if (!questions.length) {
      showToast('Không có câu hỏi phù hợp để bắt đầu.', 'warning');
      return;
    }
    stopTimer();
    const doShuffleQ = store.settings.shuffleQuestions;
    const doShuffleOpt = store.settings.shuffleOptions;
    const items = buildSessionItems(questions, doShuffleQ, doShuffleOpt);
    const totalSec = type === 'exam' && minutes ? minutes * 60 : null;
    store.activeSession = {
      type,
      label,
      chapterId,
      items,
      answers: {},
      flags: {},
      currentIndex: 0,
      immediateExplanation: type === 'exam' ? false : (immediateExplanation ?? store.settings.immediateExplanation),
      submitted: false,
      remainingSec: totalSec,
      totalSec,
      startedAt: Date.now()
    };
    saveStore();
    ui.view = 'session';
    ui.reviewFilter = 'all';
    if (type === 'exam') startExamTimer();
    render();
  }

  function startRandomExam80() {
    const app = getAppData();
    const dist = app.exam.distribution || {};
    const selected = [];
    const usedIds = new Set();

    // Deduplicate by normalized question text for random exam
    const uniquePool = [];
    const seenTexts = new Set();
    for (const q of app.questions) {
      const key = stripVietnamese(q.question).replace(/\s+/g, ' ').trim();
      if (!seenTexts.has(key)) {
        seenTexts.add(key);
        uniquePool.push(q);
      }
    }

    for (const [chKey, targetCount] of Object.entries(dist)) {
      const chId = Number(chKey);
      const chPool = shuffleArray(uniquePool.filter((q) => q.chapter === chId));
      for (const q of chPool.slice(0, targetCount)) {
        selected.push(q);
        usedIds.add(q.id);
      }
    }

    // Fill up if bank currently has fewer questions in some chapters
    const targetTotal = Math.min(app.exam.totalQuestions, uniquePool.length);
    if (selected.length < targetTotal) {
      const rest = shuffleArray(uniquePool.filter((q) => !usedIds.has(q.id)));
      for (const q of rest.slice(0, targetTotal - selected.length)) {
        selected.push(q);
      }
    }

    const mixedExam = shuffleArray(selected);
    startSession({
      type: 'exam',
      label: `Thi thử tổng hợp (${mixedExam.length} câu · ${app.exam.minutes} phút)`,
      questions: mixedExam,
      minutes: app.exam.minutes
    });
  }

  function submitActiveSession(isAuto = false) {
    const sess = store.activeSession;
    if (!sess || sess.submitted) return;
    stopTimer();
    sess.submitted = true;

    let correct = 0;
    let wrong = 0;
    let blank = 0;
    const chapterStats = {};

    sess.items.forEach((item, idx) => {
      const q = getQuestionById(item.qId);
      if (!q) return;
      if (!chapterStats[q.chapter]) chapterStats[q.chapter] = { correct: 0, total: 0 };
      chapterStats[q.chapter].total += 1;

      const chosen = sess.answers[idx];
      if (chosen === undefined) {
        blank += 1;
      } else if (chosen === q.answer) {
        correct += 1;
        chapterStats[q.chapter].correct += 1;
        // If not immediate mode, record stat on submit
        if (!sess.immediateExplanation) recordAnswerStat(q.id, true);
      } else {
        wrong += 1;
        if (!sess.immediateExplanation) recordAnswerStat(q.id, false);
      }
    });

    const total = sess.items.length;
    const score10 = total ? Number(((correct / total) * 10).toFixed(2)) : 0;
    const durationSec = sess.totalSec != null
      ? Math.max(1, sess.totalSec - (sess.remainingSec || 0))
      : Math.max(1, Math.round((Date.now() - (sess.startedAt || Date.now())) / 1000));

    sess.result = { score10, correct, wrong, blank, total, durationSec, chapterStats };

    if (sess.type === 'exam') {
      store.examHistory.unshift({
        id: 'ex-' + Date.now(),
        date: new Date().toISOString(),
        label: sess.label,
        score10,
        correct,
        wrong,
        blank,
        total,
        durationSec,
        chapterStats
      });
      if (store.examHistory.length > 50) store.examHistory.length = 50;
    }

    touchStudyDay();
    saveStore();
    if (isAuto) showToast('Hết giờ! Hệ thống đã tự động nộp bài.', 'warning');
    else showToast(`Đã nộp bài! Điểm: ${score10}/10 (${correct}/${total} câu đúng)`, 'success');
    render();
  }

  // ==================== VIEWS ====================
  function render() {
    applyTheme();
    updateHeaderBadges();
    const main = document.getElementById('app-main');
    if (!main) return;

    // Destroy charts if leaving dashboard
    if (ui.view !== 'dashboard') {
      if (chapterChartInstance) { chapterChartInstance.destroy(); chapterChartInstance = null; }
      if (examChartInstance) { examChartInstance.destroy(); examChartInstance = null; }
    }

    if (ui.view === 'home') renderHomeView(main);
    else if (ui.view === 'chapter') renderChapterView(main);
    else if (ui.view === 'session') renderSessionView(main);
    else if (ui.view === 'exam') renderExamHubView(main);
    else if (ui.view === 'wrongbook') renderWrongBookView(main);
    else if (ui.view === 'search') renderSearchView(main);
    else if (ui.view === 'dashboard') renderDashboardView(main);
    else if (ui.view === 'settings') renderSettingsView(main);
    else if (ui.view === 'about') renderAboutView(main);

    renderMath(main);
    refreshIcons();
  }

  function renderHomeView(main) {
    const app = getAppData();
    const totalQ = app.questions.length;
    let totalAttempted = 0;
    let totalCorrect = 0;
    for (const q of app.questions) {
      const st = store.questionStats[q.id];
      if (st && st.attempts > 0) {
        totalAttempted += 1;
        if (st.lastCorrect) totalCorrect += 1;
      }
    }
    const overallDone = totalQ ? Math.round((totalAttempted / totalQ) * 100) : 0;
    const overallAcc = totalAttempted ? Math.round((totalCorrect / totalAttempted) * 100) : 0;

    const cardsHtml = app.chapters.map((ch) => {
      const st = getChapterStats(ch.id);
      const distCount = app.exam.distribution[String(ch.id)] || 0;
      const fcCount = (app.knowledge[ch.id]?.flashcards || []).length;
      return `
        <article class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 hover:border-indigo-400 dark:hover:border-indigo-500 hover:shadow-md transition flex flex-col justify-between gap-4">
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300">
                ${ch.id <= 6 ? `Chương ${ch.id}` : 'Mở rộng'}
              </span>
              <span class="text-xs text-slate-500 dark:text-slate-400">Đề thật: ~${distCount} câu</span>
            </div>
            <h2 class="mt-3 font-bold text-base text-slate-900 dark:text-white leading-snug">${escapeHtml(ch.shortTitle)}</h2>
            <p class="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">${escapeHtml(ch.title)}</p>
          </div>
          <div>
            <div class="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 mb-1.5">
              <span>${st.total} câu hỏi · ${fcCount} flashcard</span>
              <span class="font-semibold text-slate-800 dark:text-slate-200">${st.donePct}% đã làm · ${st.accPct}% đúng</span>
            </div>
            <div class="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div class="h-full bg-indigo-600 rounded-full transition-all" style="width:${st.donePct}%"></div>
            </div>
            <div class="mt-4 grid grid-cols-3 gap-2">
              <button data-open-chapter="${ch.id}" data-tab="summary" type="button" class="px-2 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition">Tóm tắt</button>
              <button data-open-chapter="${ch.id}" data-tab="flashcards" type="button" class="px-2 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition">Flashcard</button>
              <button data-open-chapter="${ch.id}" data-tab="practice" type="button" class="px-2 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition">Luyện tập</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    main.innerHTML = `
      <section class="fade-in space-y-6">
        <div class="bg-gradient-to-br from-indigo-600 to-blue-700 text-white rounded-3xl p-6 sm:p-8 shadow-sm">
          <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-6">
            <div class="space-y-2 max-w-2xl">
              <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-xs font-semibold backdrop-blur-xs">
                <i data-lucide="graduation-cap" class="w-3.5 h-3.5"></i>
                Giáo trình 2021 · Đề thi chuẩn 80 câu / 50 phút
              </div>
              <h1 class="text-2xl sm:text-3xl font-extrabold tracking-tight">Ôn thi Kinh tế chính trị Mác - Lênin</h1>
              <p class="text-sm text-indigo-100 leading-relaxed">
                Hệ thống học lý thuyết trọng tâm, flashcard, luyện trắc nghiệm theo chương có giải thích chi tiết từng đáp án, sổ tay câu sai và phòng thi thử đếm ngược.
              </p>
            </div>
            <div class="flex flex-wrap gap-2.5 shrink-0">
              <button id="hero-start-exam" type="button" class="px-5 py-3 rounded-xl bg-white text-indigo-700 font-bold text-sm hover:bg-indigo-50 transition shadow-sm flex items-center gap-2">
                <i data-lucide="play" class="w-4 h-4"></i> Vào thi thử 80 câu
              </button>
              <button id="hero-open-search" type="button" class="px-4 py-3 rounded-xl bg-indigo-500/40 border border-white/25 text-white font-semibold text-sm hover:bg-indigo-500/60 transition flex items-center gap-2">
                <i data-lucide="search" class="w-4 h-4"></i> Tra cứu nhanh
              </button>
            </div>
          </div>

          <div class="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div class="bg-white/10 rounded-2xl p-3.5">
              <div class="text-xs text-indigo-100">Ngân hàng hiện nạp</div>
              <div class="text-xl font-extrabold mt-0.5">${totalQ} câu</div>
            </div>
            <div class="bg-white/10 rounded-2xl p-3.5">
              <div class="text-xs text-indigo-100">Tiến độ đã làm</div>
              <div class="text-xl font-extrabold mt-0.5">${overallDone}%</div>
            </div>
            <div class="bg-white/10 rounded-2xl p-3.5">
              <div class="text-xs text-indigo-100">Độ chính xác</div>
              <div class="text-xl font-extrabold mt-0.5">${overallAcc}%</div>
            </div>
            <div class="bg-white/10 rounded-2xl p-3.5">
              <div class="text-xs text-indigo-100">Sổ tay câu sai</div>
              <div class="text-xl font-extrabold mt-0.5">${getWrongBookIds().length} câu</div>
            </div>
          </div>
        </div>

        <div>
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-bold text-slate-900 dark:text-white">Danh sách Chương học</h2>
            <span class="text-xs text-slate-500 dark:text-slate-400">Chọn chương để xem tóm tắt, flashcard hoặc luyện đề</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${cardsHtml}
          </div>
        </div>
      </section>
    `;

    document.getElementById('hero-start-exam')?.addEventListener('click', startRandomExam80);
    document.getElementById('hero-open-search')?.addEventListener('click', () => { ui.view = 'search'; render(); });
    main.querySelectorAll('[data-open-chapter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.chapterId = Number(btn.dataset.openChapter);
        ui.chapterTab = btn.dataset.tab || 'summary';
        ui.fcIndex = 0;
        ui.fcFlipped = false;
        ui.fcOrder = [];
        ui.practiceTopic = 'all';
        ui.view = 'chapter';
        render();
      });
    });
  }

  function renderChapterView(main) {
    const ch = getChapterById(ui.chapterId);
    if (!ch) { ui.view = 'home'; render(); return; }
    const st = getChapterStats(ch.id);

    main.innerHTML = `
      <section class="fade-in space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <button id="back-home-btn" type="button" class="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400 transition">
            <i data-lucide="arrow-left" class="w-4 h-4"></i> Quay lại danh sách chương
          </button>
          <div class="text-xs font-medium text-slate-500 dark:text-slate-400">
            ${st.attempted}/${st.total} câu đã làm · Chính xác ${st.accPct}%
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h1 class="text-xl font-extrabold text-slate-900 dark:text-white">${escapeHtml(ch.title)}</h1>
          <div class="mt-4 flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            ${[
              { id: 'summary', label: 'Tóm tắt kiến thức', icon: 'file-text' },
              { id: 'flashcards', label: 'Flashcard', icon: 'layers' },
              { id: 'practice', label: 'Luyện tập', icon: 'check-circle-2' }
            ].map((t) => `
              <button data-ch-tab="${t.id}" type="button" class="px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 transition ${
                ui.chapterTab === t.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }">
                <i data-lucide="${t.icon}" class="w-4 h-4"></i> ${t.label}
              </button>
            `).join('')}
          </div>
          <div id="chapter-tab-content" class="mt-5"></div>
        </div>
      </section>
    `;

    document.getElementById('back-home-btn')?.addEventListener('click', () => { ui.view = 'home'; render(); });
    main.querySelectorAll('[data-ch-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.chapterTab = btn.dataset.chTab;
        ui.fcFlipped = false;
        render();
      });
    });

    const contentEl = document.getElementById('chapter-tab-content');
    if (ui.chapterTab === 'summary') renderChapterSummaryTab(contentEl, ch.id);
    else if (ui.chapterTab === 'flashcards') renderChapterFlashcardsTab(contentEl, ch.id);
    else renderChapterPracticeTab(contentEl, ch.id);
  }

  function renderChapterSummaryTab(container, chId) {
    const knowledge = getAppData().knowledge[chId];
    container.innerHTML = `<div class="md-prose text-sm sm:text-base text-slate-700 dark:text-slate-300">${renderMarkdown(knowledge?.summary || '')}</div>`;
  }

  function renderChapterFlashcardsTab(container, chId) {
    const rawCards = getAppData().knowledge[chId]?.flashcards || [];
    if (!rawCards.length) {
      container.innerHTML = `<p class="text-sm text-slate-500">Chưa có flashcard cho chương này.</p>`;
      return;
    }

    const withKeys = rawCards.map((fc, idx) => ({ ...fc, key: `c${chId}-${idx}` }));
    const knownCount = withKeys.filter((c) => store.flashcardStats[c.key] === 'known').length;

    let filtered = withKeys.filter((c) => {
      const st = store.flashcardStats[c.key] === 'known' ? 'known' : 'unknown';
      if (ui.fcFilter === 'known') return st === 'known';
      if (ui.fcFilter === 'unknown') return st === 'unknown';
      return true;
    });

    if (!filtered.length) {
      container.innerHTML = `
        <div class="text-center py-10 space-y-3">
          <p class="text-slate-600 dark:text-slate-300 font-medium">Không có thẻ nào trong mục lọc này.</p>
          <button id="fc-reset-filter" type="button" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold">Xem tất cả (${withKeys.length} thẻ)</button>
        </div>
      `;
      document.getElementById('fc-reset-filter')?.addEventListener('click', () => { ui.fcFilter = 'all'; ui.fcIndex = 0; render(); });
      return;
    }

    if (ui.fcIndex >= filtered.length) ui.fcIndex = 0;
    const card = filtered[ui.fcIndex];
    const isKnown = store.flashcardStats[card.key] === 'known';

    container.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            ${[
              { id: 'all', label: `Tất cả (${withKeys.length})` },
              { id: 'unknown', label: `Chưa thuộc (${withKeys.length - knownCount})` },
              { id: 'known', label: `Đã thuộc (${knownCount})` }
            ].map((f) => `
              <button data-fc-filter="${f.id}" type="button" class="px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                ui.fcFilter === f.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
              }">${f.label}</button>
            `).join('')}
          </div>
          <span class="text-xs font-medium text-slate-500">Thẻ ${ui.fcIndex + 1} / ${filtered.length} · Bấm thẻ hoặc phím Space để lật</span>
        </div>

        <div class="flashcard-scene cursor-pointer select-none" id="fc-card-box">
          <div class="flashcard-inner ${ui.fcFlipped ? 'is-flipped' : ''}">
            <div class="flashcard-face bg-slate-50 dark:bg-slate-800/80 border-2 border-slate-200 dark:border-slate-700 text-center">
              <span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300 mb-3">${escapeHtml(card.topic || 'Trọng tâm')}</span>
              <div class="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-relaxed max-w-xl">${escapeHtml(card.front)}</div>
              <div class="mt-4 text-xs text-slate-400">Chạm để xem đáp án</div>
            </div>
            <div class="flashcard-face flashcard-back bg-indigo-50 dark:bg-indigo-950/60 border-2 border-indigo-300 dark:border-indigo-700 text-center">
              <span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300 mb-3">Đáp án chuẩn Giáo trình 2021</span>
              <div class="text-sm sm:text-base font-medium text-slate-800 dark:text-slate-100 leading-relaxed max-w-xl">${escapeHtml(card.back)}</div>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            <button id="fc-prev-btn" type="button" class="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-1">
              <i data-lucide="chevron-left" class="w-4 h-4"></i> Trước
            </button>
            <button id="fc-next-btn" type="button" class="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-1">
              Sau <i data-lucide="chevron-right" class="w-4 h-4"></i>
            </button>
          </div>
          <div class="flex items-center gap-2">
            <button id="fc-mark-unknown" type="button" class="px-4 py-2 rounded-xl text-sm font-semibold border transition ${
              !isKnown ? 'bg-amber-100 border-amber-300 text-amber-800 dark:bg-amber-900/40 dark:border-amber-700 dark:text-amber-300' : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }">Chưa thuộc</button>
            <button id="fc-mark-known" type="button" class="px-4 py-2 rounded-xl text-sm font-semibold border transition ${
              isKnown ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300'
            }">Đã thuộc ✓</button>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-fc-filter]').forEach((b) => {
      b.addEventListener('click', () => { ui.fcFilter = b.dataset.fcFilter; ui.fcIndex = 0; ui.fcFlipped = false; render(); });
    });
    document.getElementById('fc-card-box')?.addEventListener('click', () => { ui.fcFlipped = !ui.fcFlipped; render(); });
    document.getElementById('fc-prev-btn')?.addEventListener('click', () => { ui.fcIndex = (ui.fcIndex - 1 + filtered.length) % filtered.length; ui.fcFlipped = false; render(); });
    document.getElementById('fc-next-btn')?.addEventListener('click', () => { ui.fcIndex = (ui.fcIndex + 1) % filtered.length; ui.fcFlipped = false; render(); });
    document.getElementById('fc-mark-known')?.addEventListener('click', () => {
      store.flashcardStats[card.key] = 'known';
      touchStudyDay();
      saveStore();
      ui.fcFlipped = false;
      if (ui.fcIndex < filtered.length - 1) ui.fcIndex += 1;
      render();
    });
    document.getElementById('fc-mark-unknown')?.addEventListener('click', () => {
      store.flashcardStats[card.key] = 'unknown';
      touchStudyDay();
      saveStore();
      ui.fcFlipped = false;
      if (ui.fcIndex < filtered.length - 1) ui.fcIndex += 1;
      render();
    });
  }

  function renderChapterPracticeTab(container, chId) {
    const chQuestions = getAppData().questions.filter((q) => q.chapter === chId);
    const topics = Array.from(new Set(chQuestions.map((q) => q.topic).filter(Boolean)));
    const matching = ui.practiceTopic === 'all' ? chQuestions : chQuestions.filter((q) => q.topic === ui.practiceTopic);

    container.innerHTML = `
      <div class="space-y-5 max-w-2xl">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label for="prac-topic" class="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">Lọc theo chủ đề</label>
            <select id="prac-topic" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm">
              <option value="all">Tất cả chủ đề (${chQuestions.length} câu)</option>
              ${topics.map((t) => `<option value="${escapeHtml(t)}" ${ui.practiceTopic === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">Số lượng câu</label>
            <div class="grid grid-cols-4 gap-1.5">
              ${['10', '20', '40', 'all'].map((cnt) => `
                <button data-prac-cnt="${cnt}" type="button" class="py-2 rounded-xl text-xs font-semibold border transition ${
                  ui.practiceCount === cnt
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }">${cnt === 'all' ? 'Tất cả' : cnt + ' câu'}</button>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3 text-sm">
          <label class="flex items-center justify-between gap-3 cursor-pointer">
            <span>Hiện giải thích ngay sau mỗi câu</span>
            <input id="prac-imm-exp" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.immediateExplanation ? 'checked' : ''} />
          </label>
          <label class="flex items-center justify-between gap-3 cursor-pointer">
            <span>Xáo trộn thứ tự câu hỏi</span>
            <input id="prac-shuf-q" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.shuffleQuestions ? 'checked' : ''} />
          </label>
          <label class="flex items-center justify-between gap-3 cursor-pointer">
            <span>Xáo trộn thứ tự đáp án (tự khóa câu "Cả A và B"...)</span>
            <input id="prac-shuf-opt" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.shuffleOptions ? 'checked' : ''} />
          </label>
        </div>

        <button id="prac-start-btn" type="button" class="w-full sm:w-auto px-6 py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm hover:bg-indigo-700 transition shadow-sm flex items-center justify-center gap-2">
          <i data-lucide="play" class="w-4 h-4"></i>
          Bắt đầu luyện tập (${ui.practiceCount === 'all' ? matching.length : Math.min(Number(ui.practiceCount), matching.length)} câu)
        </button>
      </div>
    `;

    document.getElementById('prac-topic')?.addEventListener('change', (e) => { ui.practiceTopic = e.target.value; render(); });
    container.querySelectorAll('[data-prac-cnt]').forEach((b) => {
      b.addEventListener('click', () => { ui.practiceCount = b.dataset.pracCnt; render(); });
    });
    document.getElementById('prac-imm-exp')?.addEventListener('change', (e) => { store.settings.immediateExplanation = e.target.checked; saveStore(); });
    document.getElementById('prac-shuf-q')?.addEventListener('change', (e) => { store.settings.shuffleQuestions = e.target.checked; saveStore(); });
    document.getElementById('prac-shuf-opt')?.addEventListener('change', (e) => { store.settings.shuffleOptions = e.target.checked; saveStore(); });
    document.getElementById('prac-start-btn')?.addEventListener('click', () => {
      const ch = getChapterById(chId);
      const count = ui.practiceCount === 'all' ? matching.length : Math.min(Number(ui.practiceCount), matching.length);
      const chosen = store.settings.shuffleQuestions ? shuffleArray(matching).slice(0, count) : matching.slice(0, count);
      startSession({
        type: 'practice',
        label: `Luyện tập ${ch?.shortTitle || ''}`,
        chapterId: chId,
        questions: chosen,
        immediateExplanation: store.settings.immediateExplanation
      });
    });
  }

  // ==================== EXPLANATION BLOCK ====================
  function renderExplanationHtml(q, optionOrder, highlightQuery = '') {
    const exp = q.explanation || {};
    const displayCorrectPos = optionOrder.indexOf(q.answer);
    const correctLabel = LETTERS[displayCorrectPos] || 'A';
    const wrongRows = optionOrder
      .map((origIdx, dispIdx) => {
        if (origIdx === q.answer) return '';
        const reason = (exp.wrong && exp.wrong[origIdx]) ? exp.wrong[origIdx] : 'Không phù hợp với nội dung câu hỏi theo giáo trình.';
        return `
          <li class="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
            <strong class="text-rose-600 dark:text-rose-400">Vì sao ${LETTERS[dispIdx]} sai:</strong> ${highlightMatch(reason, highlightQuery)}
          </li>
        `;
      })
      .filter(Boolean)
      .join('');

    return `
      <div class="mt-4 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2.5 fade-in">
        <div class="flex flex-wrap items-center gap-2 text-sm font-bold text-emerald-700 dark:text-emerald-400">
          <i data-lucide="check-circle-2" class="w-4 h-4"></i>
          Đáp án đúng: ${correctLabel}
        </div>
        <p class="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
          <strong>Vì sao đúng:</strong> ${highlightMatch(exp.correct || 'Theo đáp án chuẩn của bộ đề.', highlightQuery)}
        </p>
        ${wrongRows ? `<ul class="space-y-1.5 pl-4 list-disc">${wrongRows}</ul>` : ''}
        <div class="pt-2 border-t border-slate-200 dark:border-slate-700 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span><strong>Nguồn:</strong> ${highlightMatch(exp.source || 'Giáo trình KTCT Mác - Lênin', highlightQuery)}</span>
          ${q.origin ? `<span><strong>Xuất xứ:</strong> ${escapeHtml(q.origin)}</span>` : ''}
        </div>
        ${exp.tip ? `
          <div class="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200">
            <strong>💡 Mẹo nhớ:</strong> ${highlightMatch(exp.tip, highlightQuery)}
          </div>
        ` : ''}
      </div>
    `;
  }

  // ==================== ACTIVE PRACTICE / EXAM SESSION VIEW ====================
  function renderSessionView(main) {
    const sess = store.activeSession;
    if (!sess) { ui.view = 'home'; render(); return; }
    if (sess.submitted) {
      renderSessionResultsView(main, sess);
      return;
    }

    const idx = sess.currentIndex;
    const item = sess.items[idx];
    const q = getQuestionById(item.qId);
    if (!q) { ui.view = 'home'; render(); return; }

    const chosenOrig = sess.answers[idx];
    const isAnswered = chosenOrig !== undefined;
    const showExpNow = sess.immediateExplanation && isAnswered;
    const isFlagged = Boolean(sess.flags[idx]);
    const isBookmarked = Boolean(store.questionStats[q.id]?.bookmarked);
    const answeredTotal = Object.keys(sess.answers).length;

    const optionsHtml = item.optionOrder.map((origIdx, dispIdx) => {
      const text = q.options[origIdx];
      let cls = 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 dark:hover:border-indigo-500';
      if (showExpNow) {
        if (origIdx === q.answer) {
          cls = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200';
        } else if (origIdx === chosenOrig && chosenOrig !== q.answer) {
          cls = 'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200';
        }
      } else if (origIdx === chosenOrig) {
        cls = 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-950 dark:text-indigo-100 ring-1 ring-indigo-600';
      }

      return `
        <button data-select-opt="${origIdx}" type="button" ${showExpNow ? 'disabled' : ''} class="option-card w-full text-left p-4 sm:p-4.5 lg:p-5 rounded-xl border-2 flex items-center gap-4 text-sm sm:text-base lg:text-[17px] leading-relaxed ${cls}">
          <span class="w-8 h-8 md:w-9 md:h-9 rounded-lg shrink-0 flex items-center justify-center text-xs md:text-sm font-bold ${
            origIdx === chosenOrig
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
          }">${LETTERS[dispIdx]}</span>
          <span class="text-sm sm:text-base leading-relaxed pt-0.5">${escapeHtml(text)}</span>
        </button>
      `;
    }).join('');

    const navGridHtml = sess.items.map((_, i) => {
      const done = sess.answers[i] !== undefined;
      const flg = Boolean(sess.flags[i]);
      const cur = i === idx;
      let bg = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400';
      if (flg) bg = 'bg-amber-400 text-slate-950 font-bold';
      else if (done) bg = 'bg-indigo-600 text-white font-semibold';
      return `<button data-jump-q="${i}" type="button" class="h-10 rounded-lg text-xs sm:text-sm font-medium transition ${bg} ${cur ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-white' : ''}">${i + 1}</button>`;
    }).join('');

    main.innerHTML = `
      <div class="lg:min-h-[calc(100vh-9.5rem)] lg:flex lg:items-center"><section class="w-full grid grid-cols-1 lg:grid-cols-12 gap-6 xl:gap-8 items-start">
        <div class="lg:col-span-8 space-y-4">
          <!-- Session Top Bar -->
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div class="text-xs font-semibold text-indigo-600 dark:text-indigo-400">${escapeHtml(sess.label)}</div>
              <div class="text-sm md:text-base font-bold text-slate-900 dark:text-white">Câu ${idx + 1} / ${sess.items.length} · Đã làm ${answeredTotal}</div>
            </div>
            <div class="flex items-center gap-2.5">
              ${sess.type === 'exam' ? `
                <div class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 font-mono text-sm font-bold flex items-center gap-1.5">
                  <i data-lucide="timer" class="w-4 h-4 text-indigo-600"></i>
                  <span id="exam-timer-display">${formatTime(sess.remainingSec || 0)}</span>
                </div>
              ` : ''}
              <button id="toggle-mob-nav-btn" type="button" class="lg:hidden px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition"><i data-lucide="grid" class="w-3.5 h-3.5"></i> Bảng câu</button>
              <button id="session-submit-btn" type="button" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs sm:text-sm font-bold hover:bg-emerald-700 transition">Nộp bài</button>
            </div>
          </div>

          <!-- Question Card -->
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-7 lg:p-9 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
                <span class="px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">${escapeHtml(q.topic || '')}</span>
                ${q.shuffleSafe === false ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-500">Khóa A–D</span>` : ''}
                ${q.needsReview ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">⚠ Cần kiểm tra</span>` : ''}
              </div>
              <div class="flex items-center gap-1.5">
                <button id="toggle-flag-btn" type="button" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1 ${
                  isFlagged ? 'bg-amber-100 border-amber-400 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }" title="Đánh dấu xem lại (Phím F)">
                  <i data-lucide="flag" class="w-3.5 h-3.5"></i> ${isFlagged ? 'Đã gắn cờ' : 'Xem lại'}
                </button>
                <button id="toggle-bookmark-btn" type="button" class="p-1.5 rounded-lg border transition ${
                  isBookmarked ? 'bg-indigo-100 border-indigo-400 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300' : 'border-slate-200 dark:border-slate-700 text-slate-500'
                }" title="Lưu câu hỏi vào mục Đánh dấu">
                  <i data-lucide="bookmark" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>

            <h2 class="text-lg sm:text-xl lg:text-2xl font-bold text-slate-900 dark:text-white leading-snug">${escapeHtml(q.question)}</h2>

            <div class="mt-6 space-y-3.5">${optionsHtml}</div>

            ${showExpNow ? renderExplanationHtml(q, item.optionOrder) : ''}

            <div class="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <button id="q-prev-btn" type="button" ${idx === 0 ? 'disabled' : ''} class="min-h-[46px] px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm md:text-base font-semibold disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 transition flex items-center gap-1">
                <i data-lucide="arrow-left" class="w-4 h-4"></i> Câu trước
              </button>
              <span class="hidden sm:inline text-[11px] text-slate-400">Phím tắt: A–D / 1–4 chọn · ← → chuyển câu · F gắn cờ</span>
              <button id="q-next-btn" type="button" ${idx === sess.items.length - 1 ? 'disabled' : ''} class="min-h-[46px] px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm md:text-base font-semibold disabled:opacity-40 hover:bg-indigo-700 transition flex items-center gap-1">
                Câu sau <i data-lucide="arrow-right" class="w-4 h-4"></i>
              </button>
            </div>
          </div>
        </div>

        <!-- Question Navigator -->
        <aside id="session-nav-aside" class="${ui.mobileNavOpen ? 'block' : 'hidden'} lg:block lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 lg:p-5 space-y-3.5 lg:sticky lg:top-20 shadow-xs">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-bold text-slate-900 dark:text-white">Bảng điều hướng câu hỏi</h3>
            <span class="text-xs text-slate-500">${answeredTotal}/${sess.items.length}</span>
          </div>
          <div class="flex flex-wrap gap-3 text-[11px] text-slate-500">
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-indigo-600 inline-block"></span>Đã làm</span>
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-slate-200 dark:bg-slate-700 inline-block"></span>Chưa làm</span>
            <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-amber-400 inline-block"></span>Xem lại</span>
          </div>
          <div class="grid grid-cols-6 sm:grid-cols-10 lg:grid-cols-8 xl:grid-cols-10 gap-2 max-h-80 lg:max-h-[calc(100vh-13rem)] overflow-y-auto p-0.5">
            ${navGridHtml}
          </div>
        </aside>
      </section></div>
    `;

    main.querySelectorAll('[data-select-opt]').forEach((btn) => {
      btn.addEventListener('click', () => selectOptionInSession(Number(btn.dataset.selectOpt)));
    });
    main.querySelectorAll('[data-jump-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.activeSession.currentIndex = Number(btn.dataset.jumpQ);
        saveStore();
        render();
      });
    });
    document.getElementById('q-prev-btn')?.addEventListener('click', () => {
      if (store.activeSession.currentIndex > 0) {
        store.activeSession.currentIndex -= 1;
        saveStore();
        render();
      }
    });
    document.getElementById('q-next-btn')?.addEventListener('click', () => {
      if (store.activeSession.currentIndex < store.activeSession.items.length - 1) {
        store.activeSession.currentIndex += 1;
        saveStore();
        render();
      }
    });
    document.getElementById('toggle-flag-btn')?.addEventListener('click', () => {
      store.activeSession.flags[idx] = !store.activeSession.flags[idx];
      saveStore();
      render();
    });
    document.getElementById('toggle-bookmark-btn')?.addEventListener('click', () => {
      const saved = toggleBookmark(q.id);
      showToast(saved ? 'Đã lưu câu hỏi vào mục Đánh dấu.' : 'Đã bỏ lưu câu hỏi.');
      render();
    });
    document.getElementById('toggle-mob-nav-btn')?.addEventListener('click', () => { ui.mobileNavOpen = !ui.mobileNavOpen; render(); });
    document.getElementById('session-submit-btn')?.addEventListener('click', () => {
      const unanswered = sess.items.length - Object.keys(sess.answers).length;
      const msg = unanswered > 0
        ? `Bạn còn ${unanswered} câu chưa chọn đáp án. Bạn có chắc chắn muốn nộp bài sớm không?`
        : 'Bạn đã hoàn thành tất cả các câu hỏi. Xác nhận nộp bài và xem kết quả?';
      openModal('Xác nhận nộp bài', msg, 'Nộp bài ngay', () => submitActiveSession(false));
    });
  }

  function selectOptionInSession(origIdx) {
    const sess = store.activeSession;
    if (!sess || sess.submitted) return;
    const idx = sess.currentIndex;
    if (sess.immediateExplanation && sess.answers[idx] !== undefined) return;
    sess.answers[idx] = origIdx;
    const q = getQuestionById(sess.items[idx].qId);
    if (sess.immediateExplanation && q) {
      recordAnswerStat(q.id, origIdx === q.answer);
    }
    saveStore();
    render();
  }

  function renderSessionResultsView(main, sess) {
    const res = sess.result || { score10: 0, correct: 0, wrong: 0, blank: 0, total: sess.items.length, durationSec: 0, chapterStats: {} };
    const chRows = Object.entries(res.chapterStats).map(([chId, st]) => {
      const ch = getChapterById(Number(chId));
      const pct = st.total ? Math.round((st.correct / st.total) * 100) : 0;
      return `
        <div class="flex items-center justify-between gap-3 py-2 border-b border-slate-100 dark:border-slate-800 last:border-0 text-sm">
          <span class="font-medium text-slate-700 dark:text-slate-300">${escapeHtml(ch?.shortTitle || `Chương ${chId}`)}</span>
          <div class="flex items-center gap-3">
            <div class="w-24 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div class="h-full ${pct >= 70 ? 'bg-emerald-500' : pct >= 50 ? 'bg-amber-500' : 'bg-rose-500'}" style="width:${pct}%"></div>
            </div>
            <span class="font-bold text-xs w-16 text-right">${st.correct}/${st.total} (${pct}%)</span>
          </div>
        </div>
      `;
    }).join('');

    const reviewCards = sess.items.map((item, idx) => {
      const q = getQuestionById(item.qId);
      if (!q) return '';
      const chosen = sess.answers[idx];
      const status = chosen === undefined ? 'blank' : chosen === q.answer ? 'correct' : 'wrong';
      const flagged = Boolean(sess.flags[idx]);

      if (ui.reviewFilter === 'wrong' && status !== 'wrong') return '';
      if (ui.reviewFilter === 'correct' && status !== 'correct') return '';
      if (ui.reviewFilter === 'blank' && status !== 'blank') return '';
      if (ui.reviewFilter === 'flagged' && !flagged) return '';

      const badge = status === 'correct'
        ? '<span class="px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">Đúng</span>'
        : status === 'wrong'
        ? '<span class="px-2 py-0.5 rounded-md text-xs font-bold bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300">Sai</span>'
        : '<span class="px-2 py-0.5 rounded-md text-xs font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">Bỏ trống</span>';

      const opts = item.optionOrder.map((origIdx, dispIdx) => {
        let cls = 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300';
        if (origIdx === q.answer) cls = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 font-semibold text-emerald-900 dark:text-emerald-200';
        else if (origIdx === chosen) cls = 'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200';
        return `<div class="px-3 py-2 rounded-xl border text-sm flex gap-2"><span class="font-bold">${LETTERS[dispIdx]}.</span><span>${escapeHtml(q.options[origIdx])}</span></div>`;
      }).join('');

      return `
        <article class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div class="flex items-center gap-2">
              <span class="text-xs font-bold text-slate-500">Câu ${idx + 1}</span>
              ${badge}
              ${q.needsReview ? '<span class="px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-100 text-amber-800">⚠ Cần kiểm tra</span>' : ''}
            </div>
            <span class="text-xs text-slate-400">${escapeHtml(q.origin || '')}</span>
          </div>
          <h3 class="font-bold text-slate-900 dark:text-white text-sm sm:text-base">${escapeHtml(q.question)}</h3>
          <div class="mt-3 space-y-2">${opts}</div>
          ${renderExplanationHtml(q, item.optionOrder)}
        </article>
      `;
    }).join('');

    main.innerHTML = `
      <section class="fade-in space-y-6">
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8">
          <div class="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <div class="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Kết quả bài làm</div>
              <h1 class="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">${escapeHtml(sess.label)}</h1>
              <p class="text-sm text-slate-500 mt-1">Thời gian hoàn thành: ${formatTime(res.durationSec)}</p>
            </div>
            <div class="flex items-center gap-4">
              <div class="text-center px-6 py-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800">
                <div class="text-3xl font-extrabold text-indigo-700 dark:text-indigo-300">${res.score10}<span class="text-base font-semibold">/10</span></div>
                <div class="text-xs font-medium text-indigo-600 dark:text-indigo-400">Điểm thang 10</div>
              </div>
            </div>
          </div>

          <div class="mt-6 grid grid-cols-3 gap-3 text-center">
            <div class="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
              <div class="text-xl font-extrabold">${res.correct}</div>
              <div class="text-xs font-medium">Câu đúng</div>
            </div>
            <div class="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300">
              <div class="text-xl font-extrabold">${res.wrong}</div>
              <div class="text-xs font-medium">Câu sai</div>
            </div>
            <div class="p-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              <div class="text-xl font-extrabold">${res.blank}</div>
              <div class="text-xs font-medium">Bỏ trống</div>
            </div>
          </div>

          <div class="mt-6">
            <h2 class="text-sm font-bold text-slate-900 dark:text-white mb-2">Thống kê theo chương</h2>
            ${chRows}
          </div>

          <div class="mt-6 flex flex-wrap gap-2.5">
            <button id="res-finish-btn" type="button" class="px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 transition">Hoàn tất & Về trang chủ</button>
            <button id="res-retry-exam" type="button" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition">Làm đề thi thử mới</button>
          </div>
        </div>

        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-lg font-bold">Xem lại chi tiết từng câu</h2>
            <div class="flex flex-wrap gap-1.5">
              ${[
                { id: 'all', label: 'Tất cả' },
                { id: 'wrong', label: `Sai (${res.wrong})` },
                { id: 'correct', label: `Đúng (${res.correct})` },
                { id: 'blank', label: `Bỏ trống (${res.blank})` },
                { id: 'flagged', label: 'Đánh dấu' }
              ].map((f) => `
                <button data-rev-filter="${f.id}" type="button" class="px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  ui.reviewFilter === f.id ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
                }">${f.label}</button>
              `).join('')}
            </div>
          </div>
          <div class="space-y-4">
            ${reviewCards || '<p class="text-sm text-slate-500">Không có câu hỏi nào trong nhóm lọc này.</p>'}
          </div>
        </div>
      </section>
    `;

    document.getElementById('res-finish-btn')?.addEventListener('click', () => {
      store.activeSession = null;
      saveStore();
      ui.view = 'home';
      render();
    });
    document.getElementById('res-retry-exam')?.addEventListener('click', startRandomExam80);
    main.querySelectorAll('[data-rev-filter]').forEach((b) => {
      b.addEventListener('click', () => { ui.reviewFilter = b.dataset.revFilter; render(); });
    });
  }

  // ==================== EXAM HUB VIEW ====================
  function renderExamHubView(main) {
    const app = getAppData();
    const papers = getOriginalPapers();

    const distChips = app.chapters.map((ch) => {
      const n = app.exam.distribution[String(ch.id)] || 0;
      return `<div class="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs"><span class="font-medium">${escapeHtml(ch.shortTitle)}</span><span class="font-bold text-indigo-600 dark:text-indigo-400">${n} câu</span></div>`;
    }).join('');

    const paperCards = papers.map((p) => `
      <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <div>
          <div class="font-bold text-sm text-slate-900 dark:text-white">${escapeHtml(p.name)}</div>
          <div class="text-xs text-slate-500">${p.count} câu hiện có trong ngân hàng</div>
        </div>
        <button data-start-paper="${escapeHtml(p.name)}" type="button" class="px-3.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/70 dark:text-indigo-300 text-xs font-bold transition">Thi đề này</button>
      </div>
    `).join('');

    main.innerHTML = `
      <section class="fade-in space-y-6">
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 space-y-5">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 class="text-2xl font-extrabold text-slate-900 dark:text-white">Phòng Thi thử chuẩn 80 câu – 50 phút</h1>
              <p class="text-sm text-slate-500 dark:text-slate-400 mt-1">Tự động chọn ngẫu nhiên không trùng lặp theo đúng cơ cấu phân bổ chương của đề thi thật.</p>
            </div>
            <button id="hub-start-random-exam" type="button" class="px-6 py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm hover:bg-indigo-700 transition shadow-sm shrink-0 flex items-center justify-center gap-2">
              <i data-lucide="timer" class="w-4 h-4"></i> Bắt đầu thi ngay
            </button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">${distChips}</div>
        </div>

        <div class="space-y-3">
          <h2 class="text-lg font-bold text-slate-900 dark:text-white">Thi lại nguyên một đề gốc (theo trường origin)</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${paperCards || '<p class="text-sm text-slate-500">Chưa có dữ liệu đề gốc.</p>'}
          </div>
        </div>
      </section>
    `;

    document.getElementById('hub-start-random-exam')?.addEventListener('click', startRandomExam80);
    main.querySelectorAll('[data-start-paper]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.startPaper;
        const found = papers.find((p) => p.name === name);
        if (found) {
          startSession({
            type: 'exam',
            label: `Thi lại đề gốc: ${found.name}`,
            questions: found.questions,
            minutes: app.exam.minutes
          });
        }
      });
    });
  }

  // ==================== WRONG BOOK VIEW ====================
  function renderWrongBookView(main) {
    const ids = getWrongBookIds();
    const qs = ids.map(getQuestionById).filter(Boolean);

    const listHtml = qs.map((q) => {
      const st = store.questionStats[q.id];
      return `
        <article class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 font-semibold">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
              <span class="text-slate-500">Đúng liên tiếp: <strong>${st.consecutiveCorrect}/2</strong></span>
              ${q.needsReview ? '<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">⚠ Cần kiểm tra</span>' : ''}
            </div>
            <p class="text-sm font-semibold text-slate-900 dark:text-white">${escapeHtml(q.question)}</p>
          </div>
          <span class="text-xs text-slate-400 shrink-0">${escapeHtml(q.origin || '')}</span>
        </article>
      `;
    }).join('');

    main.innerHTML = `
      <section class="fade-in space-y-5">
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 class="text-xl font-extrabold text-slate-900 dark:text-white">Sổ tay câu sai (${qs.length} câu)</h1>
            <p class="text-sm text-slate-500 dark:text-slate-400 mt-1">Câu làm sai sẽ tự động vào đây. Trả lời <strong>đúng liên tiếp 2 lần</strong> câu sẽ tự động rời khỏi sổ.</p>
          </div>
          <button id="wb-drill-btn" type="button" ${qs.length === 0 ? 'disabled' : ''} class="px-5 py-2.5 rounded-xl bg-rose-600 text-white font-bold text-sm hover:bg-rose-700 disabled:opacity-40 transition shrink-0">
            Ôn lại toàn bộ câu sai
          </button>
        </div>
        <div class="space-y-3">
          ${listHtml || '<div class="text-center py-12 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 text-sm text-slate-500">Tuyệt vời! Sổ tay câu sai hiện đang trống.</div>'}
        </div>
      </section>
    `;

    document.getElementById('wb-drill-btn')?.addEventListener('click', () => {
      startSession({
        type: 'practice',
        label: `Ôn Sổ tay câu sai (${qs.length} câu)`,
        questions: qs,
        immediateExplanation: true
      });
    });
  }

  // ==================== GLOBAL SEARCH VIEW ====================
  let _searchDebounceTimer = null;
  function renderSearchView(main) {
    const app = getAppData();
    const allTopics = Array.from(new Set(app.questions.map((q) => q.topic).filter(Boolean)));

    main.innerHTML = `
      <section class="fade-in space-y-5">
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div class="relative">
            <i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5"></i>
            <input id="global-search-input" type="text" value="${escapeHtml(ui.searchQuery)}" placeholder="Tìm câu hỏi, đáp án, giải thích hoặc tóm tắt (không cần gõ dấu)..." class="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select id="search-ch-filter" class="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm">
              <option value="all">Tất cả chương</option>
              ${app.chapters.map((c) => `<option value="${c.id}" ${ui.searchChapter === String(c.id) ? 'selected' : ''}>${escapeHtml(c.shortTitle)}</option>`).join('')}
            </select>
            <select id="search-topic-filter" class="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm">
              <option value="all">Tất cả chủ đề</option>
              ${allTopics.map((t) => `<option value="${escapeHtml(t)}" ${ui.searchTopic === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
            <select id="search-status-filter" class="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm">
              <option value="all" ${ui.searchStatus === 'all' ? 'selected' : ''}>Mọi trạng thái</option>
              <option value="unseen" ${ui.searchStatus === 'unseen' ? 'selected' : ''}>Chưa làm</option>
              <option value="correct" ${ui.searchStatus === 'correct' ? 'selected' : ''}>Đã làm đúng</option>
              <option value="wrong" ${ui.searchStatus === 'wrong' ? 'selected' : ''}>Đã làm sai</option>
              <option value="flagged" ${ui.searchStatus === 'flagged' ? 'selected' : ''}>Đã đánh dấu</option>
            </select>
          </div>
        </div>
        <div id="search-results-container" class="space-y-4"></div>
      </section>
    `;

    function updateSearchResults() {
      const container = document.getElementById('search-results-container');
      if (!container) return;
      const idx = getSearchIndex();
      const qNorm = stripVietnamese(ui.searchQuery).trim();

      const matchedSummaries = [];
      if (qNorm) {
        for (const ch of app.chapters) {
          if (ui.searchChapter !== 'all' && String(ch.id) !== ui.searchChapter) continue;
          if ((idx.sMap.get(ch.id) || '').includes(qNorm)) {
            matchedSummaries.push({ ch, sum: app.knowledge[ch.id]?.summary || '' });
          }
        }
      }

      const matchedQuestions = app.questions.filter((q) => {
        if (ui.searchChapter !== 'all' && String(q.chapter) !== ui.searchChapter) return false;
        if (ui.searchTopic !== 'all' && q.topic !== ui.searchTopic) return false;
        const st = store.questionStats[q.id];
        if (ui.searchStatus === 'unseen' && st && st.attempts > 0) return false;
        if (ui.searchStatus === 'correct' && !(st && st.attempts > 0 && st.lastCorrect)) return false;
        if (ui.searchStatus === 'wrong' && !(st && st.attempts > 0 && !st.lastCorrect)) return false;
        if (ui.searchStatus === 'flagged' && !(st && st.bookmarked)) return false;
        if (!qNorm) return true;
        return (idx.qMap.get(q.id) || '').includes(qNorm);
      });

      const visible = matchedQuestions.slice(0, ui.searchLimit);
      const remaining = matchedQuestions.length - visible.length;

      container.innerHTML = `
        ${matchedSummaries.length ? `
          <div class="space-y-2.5">
            <h2 class="text-sm font-bold uppercase tracking-wider text-slate-500">Khớp trong Tóm tắt kiến thức (${matchedSummaries.length})</h2>
            ${matchedSummaries.map(({ ch, sum }) => `
              <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-sm text-indigo-600 dark:text-indigo-400">${escapeHtml(ch.title)}</span>
                  <button data-goto-sum="${ch.id}" type="button" class="text-xs font-semibold text-indigo-600 hover:underline">Mở chương →</button>
                </div>
                <p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-3">${highlightMatch(sum.replace(/[#*|]/g, ''), ui.searchQuery)}</p>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div class="space-y-3">
          <div class="text-sm font-bold text-slate-600 dark:text-slate-300">Kết quả câu hỏi: ${matchedQuestions.length} câu (đang hiển thị ${visible.length})</div>
          ${visible.map((q) => {
            const expanded = Boolean(ui.searchExpanded[q.id]);
            return `
              <article class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div class="flex items-center gap-1.5">
                    <span class="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
                    <span class="text-slate-500">${escapeHtml(q.topic || '')}</span>
                    ${q.needsReview ? '<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">⚠ Cần kiểm tra</span>' : ''}
                  </div>
                  <button data-toggle-s-exp="${q.id}" type="button" class="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">${expanded ? 'Ẩn đáp án' : 'Xem đáp án & giải thích'}</button>
                </div>
                <h3 class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">${highlightMatch(q.question, ui.searchQuery)}</h3>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs sm:text-sm">
                  ${q.options.map((opt, i) => `
                    <div class="px-3 py-1.5 rounded-lg border ${
                      expanded && i === q.answer
                        ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 font-semibold text-emerald-800 dark:text-emerald-200'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                    }"><strong>${LETTERS[i]}.</strong> ${highlightMatch(opt, ui.searchQuery)}</div>
                  `).join('')}
                </div>
                ${expanded ? renderExplanationHtml(q, q.options.map((_, i) => i), ui.searchQuery) : ''}
              </article>
            `;
          }).join('')}
          ${remaining > 0 ? `
            <div class="text-center pt-2">
              <button id="search-load-more-btn" type="button" class="px-5 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold text-sm hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition">
                Xem thêm ${Math.min(30, remaining)} câu (còn ${remaining} câu)
              </button>
            </div>
          ` : ''}
        </div>
      `;

      container.querySelectorAll('[data-toggle-s-exp]').forEach((b) => {
        b.addEventListener('click', () => {
          ui.searchExpanded[b.dataset.toggleSExp] = !ui.searchExpanded[b.dataset.toggleSExp];
          updateSearchResults();
        });
      });
      container.querySelectorAll('[data-goto-sum]').forEach((b) => {
        b.addEventListener('click', () => { ui.chapterId = Number(b.dataset.gotoSum); ui.chapterTab = 'summary'; ui.view = 'chapter'; render(); });
      });
      document.getElementById('search-load-more-btn')?.addEventListener('click', () => {
        ui.searchLimit += 30;
        updateSearchResults();
      });
    }

    const inputEl = document.getElementById('global-search-input');
    inputEl?.addEventListener('input', (e) => {
      ui.searchQuery = e.target.value;
      ui.searchLimit = 30;
      clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(updateSearchResults, 160);
    });
    document.getElementById('search-ch-filter')?.addEventListener('change', (e) => { ui.searchChapter = e.target.value; ui.searchLimit = 30; updateSearchResults(); });
    document.getElementById('search-topic-filter')?.addEventListener('change', (e) => { ui.searchTopic = e.target.value; ui.searchLimit = 30; updateSearchResults(); });
    document.getElementById('search-status-filter')?.addEventListener('change', (e) => { ui.searchStatus = e.target.value; ui.searchLimit = 30; updateSearchResults(); });

    updateSearchResults();
  }

  // ==================== DASHBOARD VIEW ====================
  function renderDashboardView(main) {
    const app = getAppData();
    const totalQ = app.questions.length;
    let attempted = 0;
    let correct = 0;
    const topicMap = {};

    for (const q of app.questions) {
      const st = store.questionStats[q.id];
      if (st && st.attempts > 0) {
        attempted += 1;
        if (st.lastCorrect) correct += 1;
        const tKey = q.topic || 'Khác';
        if (!topicMap[tKey]) topicMap[tKey] = { attempts: 0, correct: 0, chapter: q.chapter };
        topicMap[tKey].attempts += st.attempts;
        topicMap[tKey].correct += st.correctCount;
      }
    }

    const weakTopics = Object.entries(topicMap)
      .map(([topic, d]) => ({ topic, chapter: d.chapter, acc: Math.round((d.correct / d.attempts) * 100), attempts: d.attempts }))
      .sort((a, b) => a.acc - b.acc)
      .slice(0, 6);

    const knownFc = Object.values(store.flashcardStats).filter((v) => v === 'known').length;
    const totalFc = Object.values(app.knowledge).reduce((acc, k) => acc + (k?.flashcards?.length || 0), 0);

    main.innerHTML = `
      <section class="fade-in space-y-6">
        <h1 class="text-2xl font-extrabold text-slate-900 dark:text-white">Dashboard Tiến độ ôn tập</h1>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <div class="text-xs font-medium text-slate-500">Tiến độ câu hỏi</div>
            <div class="text-2xl font-extrabold mt-1">${attempted}/${totalQ}</div>
            <div class="text-xs text-indigo-600 font-semibold mt-0.5">${totalQ ? Math.round((attempted / totalQ) * 100) : 0}% hoàn thành</div>
          </div>
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <div class="text-xs font-medium text-slate-500">Độ chính xác chung</div>
            <div class="text-2xl font-extrabold mt-1 text-emerald-600">${attempted ? Math.round((correct / attempted) * 100) : 0}%</div>
            <div class="text-xs text-slate-400 mt-0.5">${correct} câu đang đúng</div>
          </div>
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <div class="text-xs font-medium text-slate-500">Flashcard đã thuộc</div>
            <div class="text-2xl font-extrabold mt-1">${knownFc}/${totalFc}</div>
            <div class="text-xs text-slate-400 mt-0.5">${totalFc ? Math.round((knownFc / totalFc) * 100) : 0}% thẻ</div>
          </div>
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <div class="text-xs font-medium text-slate-500">Chuỗi ngày ôn liên tiếp</div>
            <div class="text-2xl font-extrabold mt-1 text-amber-600">${calcStreak()} ngày</div>
            <div class="text-xs text-slate-400 mt-0.5">Tổng ${store.studyDays.length} ngày đã học</div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <h2 class="text-base font-bold mb-4">Độ chính xác theo Chương (%)</h2>
            <div class="relative h-72"><canvas id="chapter-acc-chart"></canvas></div>
          </div>
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <h2 class="text-base font-bold mb-4">Lịch sử điểm thi thử (Thang 10)</h2>
            <div class="relative h-72"><canvas id="exam-score-chart"></canvas></div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 class="text-base font-bold">Chủ đề cần cải thiện</h2>
            ${weakTopics.length ? weakTopics.map((w) => `
              <div class="flex items-center justify-between text-sm py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
                <div>
                  <div class="font-semibold">${escapeHtml(w.topic)}</div>
                  <div class="text-xs text-slate-400">${escapeHtml(getChapterById(w.chapter)?.shortTitle || '')} · ${w.attempts} lượt trả lời</div>
                </div>
                <span class="px-2.5 py-1 rounded-lg text-xs font-bold ${w.acc < 60 ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'}">${w.acc}%</span>
              </div>
            `).join('') : '<p class="text-sm text-slate-500">Hãy làm một vài câu trắc nghiệm để hệ thống phân tích chủ đề yếu.</p>'}
          </div>

          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 class="text-base font-bold">Các lần thi thử gần đây</h2>
            ${store.examHistory.length ? store.examHistory.slice(0, 6).map((ex) => `
              <div class="flex items-center justify-between text-sm py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
                <div>
                  <div class="font-semibold">${escapeHtml(ex.label)}</div>
                  <div class="text-xs text-slate-400">${new Date(ex.date).toLocaleString('vi-VN')} · ${ex.correct}/${ex.total} đúng</div>
                </div>
                <span class="px-3 py-1 rounded-lg font-extrabold text-sm bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">${ex.score10} đ</span>
              </div>
            `).join('') : '<p class="text-sm text-slate-500">Chưa có lịch sử thi thử nào.</p>'}
          </div>
        </div>
      </section>
    `;

    // Render Chart.js
    if (typeof window.Chart === 'function') {
      const isDark = store.settings.theme === 'dark';
      const tickColor = isDark ? '#94a3b8' : '#475569';
      const gridColor = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(148,163,184,0.25)';

      const chCtx = document.getElementById('chapter-acc-chart');
      if (chCtx) {
        chapterChartInstance = new window.Chart(chCtx, {
          type: 'bar',
          data: {
            labels: app.chapters.map((c) => c.id <= 6 ? `Ch.${c.id}` : 'Mở rộng'),
            datasets: [{
              label: '% Chính xác',
              data: app.chapters.map((c) => getChapterStats(c.id).accPct),
              backgroundColor: '#4f46e5',
              borderRadius: 8
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: { beginAtZero: true, max: 100, ticks: { color: tickColor }, grid: { color: gridColor } },
              x: { ticks: { color: tickColor }, grid: { display: false } }
            },
            plugins: { legend: { display: false } }
          }
        });
      }

      const exCtx = document.getElementById('exam-score-chart');
      if (exCtx) {
        const recent = store.examHistory.slice(0, 10).reverse();
        examChartInstance = new window.Chart(exCtx, {
          type: 'line',
          data: {
            labels: recent.length ? recent.map((_, i) => `Lần ${i + 1}`) : ['Chưa thi'],
            datasets: [{
              label: 'Điểm (thang 10)',
              data: recent.length ? recent.map((e) => e.score10) : [0],
              borderColor: '#10b981',
              backgroundColor: 'rgba(16,185,129,0.15)',
              fill: true,
              tension: 0.3
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: { beginAtZero: true, max: 10, ticks: { color: tickColor }, grid: { color: gridColor } },
              x: { ticks: { color: tickColor }, grid: { display: false } }
            },
            plugins: { legend: { display: false } }
          }
        });
      }
    }
  }

  // ==================== SETTINGS VIEW ====================
  function renderSettingsView(main) {
    main.innerHTML = `
      <section class="fade-in max-w-2xl space-y-6">
        <h1 class="text-2xl font-extrabold text-slate-900 dark:text-white">Cài đặt & Quản lý dữ liệu</h1>

        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <h2 class="font-bold text-base">Tùy chọn luyện tập & Xáo trộn</h2>
          <label class="flex items-center justify-between gap-4 text-sm cursor-pointer">
            <span>Mặc định hiện giải thích ngay sau mỗi câu (khi luyện tập)</span>
            <input id="set-imm-exp" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.immediateExplanation ? 'checked' : ''} />
          </label>
          <label class="flex items-center justify-between gap-4 text-sm cursor-pointer">
            <span>Bật xáo trộn thứ tự câu hỏi</span>
            <input id="set-shuf-q" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.shuffleQuestions ? 'checked' : ''} />
          </label>
          <label class="flex items-center justify-between gap-4 text-sm cursor-pointer">
            <span>Bật xáo trộn thứ tự đáp án (tự bỏ qua câu shuffleSafe = false)</span>
            <input id="set-shuf-opt" type="checkbox" class="w-4 h-4 accent-indigo-600" ${store.settings.shuffleOptions ? 'checked' : ''} />
          </label>
        </div>

        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <h2 class="font-bold text-base">Sao lưu & Khôi phục tiến trình (JSON)</h2>
          <p class="text-xs text-slate-500">Toàn bộ tiến trình học, sổ tay câu sai, flashcard và lịch sử thi thử được lưu trên trình duyệt. Bạn có thể xuất ra file JSON để chuyển sang thiết bị khác.</p>
          <div class="flex flex-wrap gap-3">
            <button id="export-json-btn" type="button" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition flex items-center gap-2">
              <i data-lucide="download" class="w-4 h-4"></i> Xuất tiến trình JSON
            </button>
            <label class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer flex items-center gap-2">
              <i data-lucide="upload" class="w-4 h-4"></i> Nhập file JSON
              <input id="import-json-input" type="file" accept=".json,application/json" class="hidden" />
            </label>
          </div>
        </div>

        <div class="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-2xl p-6 space-y-3">
          <h2 class="font-bold text-base text-rose-700 dark:text-rose-300">Vùng nguy hiểm</h2>
          <p class="text-xs text-rose-600 dark:text-rose-400">Xóa toàn bộ tiến độ câu hỏi, flashcard, sổ tay câu sai và lịch sử thi thử khỏi trình duyệt này.</p>
          <button id="reset-all-btn" type="button" class="px-4 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 transition">Xóa toàn bộ tiến trình</button>
        </div>
      </section>
    `;

    document.getElementById('set-imm-exp')?.addEventListener('change', (e) => { store.settings.immediateExplanation = e.target.checked; saveStore(); showToast('Đã lưu cài đặt.'); });
    document.getElementById('set-shuf-q')?.addEventListener('change', (e) => { store.settings.shuffleQuestions = e.target.checked; saveStore(); showToast('Đã lưu cài đặt.'); });
    document.getElementById('set-shuf-opt')?.addEventListener('change', (e) => { store.settings.shuffleOptions = e.target.checked; saveStore(); showToast('Đã lưu cài đặt.'); });

    document.getElementById('export-json-btn')?.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ktct-mln-progress-${todayStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Đã xuất file tiến trình JSON.', 'success');
    });

    document.getElementById('import-json-input')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || '{}'));
          if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
            throw new Error('Invalid format');
          }
          store = { ...structuredCloneSafe(DEFAULT_STORE), ...parsed, settings: { ...DEFAULT_STORE.settings, ...parsed.settings } };
          saveStore();
          showToast('Đã khôi phục tiến trình thành công!', 'success');
          render();
        } catch (err) {
          showToast('File JSON không hợp lệ.', 'error');
        }
      };
      reader.readAsText(file);
    });

    document.getElementById('reset-all-btn')?.addEventListener('click', () => {
      openModal(
        'Xóa toàn bộ tiến trình?',
        'Hành động này sẽ xóa vĩnh viễn lịch sử làm bài, flashcard, sổ tay câu sai và chuỗi ngày học trên trình duyệt này.',
        'Xóa toàn bộ',
        () => {
          stopTimer();
          store = structuredCloneSafe(DEFAULT_STORE);
          saveStore();
          showToast('Đã xóa toàn bộ tiến trình.', 'warning');
          ui.view = 'home';
          render();
        },
        true
      );
    });
  }

  // ==================== GLOBAL EVENTS & KEYBOARD SHORTCUTS ====================

  // ==================== ABOUT & GUIDE VIEW ====================
  function renderAboutView(main) {
    const app = getAppData();
    const totalQ = app.questions.length;
    const totalFc = Object.values(app.knowledge || {}).reduce((s, k) => s + (k.flashcards?.length || 0), 0);
    main.innerHTML = `
      <section class="fade-in max-w-4xl mx-auto space-y-5">
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
          <h1 class="text-xl font-bold text-slate-900 dark:text-white">Giới thiệu &amp; Hướng dẫn sử dụng</h1>
          <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Ứng dụng luyện thi môn <strong>Kinh tế chính trị Mác - Lênin</strong> (chuẩn đề thi thật <strong>80 câu / 50 phút</strong>), biên soạn dựa trên <em>Giáo trình KTCT Mác - Lênin (NXB Chính trị Quốc gia Sự thật, 2021)</em> và tổng hợp 10 bộ đề tham khảo (<strong>${totalQ} câu duy nhất</strong>, <strong>${totalFc} flashcard</strong>). Chạy trực tiếp 100% trên trình duyệt, không cần máy chủ.
          </p>
        </div>

        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
          <h2 class="text-base font-bold text-slate-900 dark:text-white">Cách học hiệu quả trong 4 bước</h2>
          <ol class="list-decimal pl-5 space-y-2 text-sm text-slate-600 dark:text-slate-300">
            <li><strong>Ôn theo chương</strong>: Đọc mục <em>Tóm tắt kiến thức</em> (có bảng so sánh &amp; điểm hay nhầm), lật <em>Flashcard</em> để nhớ nhanh khái niệm/công thức, rồi chọn <em>Luyện tập</em> theo chủ đề.</li>
            <li><strong>Thi thử 80 câu / 50 phút</strong>: Hệ thống tự bốc ngẫu nhiên đúng ma trận chương đã chốt, hoặc chọn <em>Thi lại nguyên đề gốc</em> (Đề 1–Đề 10). Tải lại trang vẫn tự động khôi phục bài đang làm dở và thời gian còn lại.</li>
            <li><strong>Sổ câu sai tự động</strong>: Mọi câu làm sai tự động vào Sổ câu sai; trả lời <strong>đúng liên tiếp 2 lần</strong> câu sẽ tự ra khỏi sổ.</li>
            <li><strong>Tìm kiếm &amp; Sao lưu</strong>: Tìm không cần gõ dấu trên cả câu hỏi, đáp án, giải thích và tóm tắt; dùng mục <em>Cài đặt → Xuất/Nhập JSON</em> để chuyển tiến độ giữa máy tính và điện thoại.</li>
          </ol>
        </div>

        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
          <h2 class="text-base font-bold text-slate-900 dark:text-white">Phím tắt &amp; Ký hiệu cần biết</h2>
          <ul class="list-disc pl-5 space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
            <li><strong>Phím tắt máy tính</strong>: <code>A–D</code> hoặc <code>1–4</code> để chọn đáp án; <code>←</code> / <code>→</code> chuyển câu; <code>F</code> gắn cờ xem lại.</li>
            <li><strong>Nhãn Khóa A–D</strong>: Những câu có <em>"Cả A và B"</em>, <em>"Tất cả các đáp án đều đúng"</em>... được khóa cố định thứ tự đáp án ngay cả khi bật chế độ xáo đáp án.</li>
            <li><strong>Nhãn ⚠ Cần kiểm tra</strong>: Đáp án vẫn giữ nguyên theo đề gốc nhưng có điểm cần đối chiếu thêm với Giáo trình 2021 (đã ghi chú rõ trong phần Giải thích).</li>
          </ul>
        </div>
      </section>
    `;
  }

  function bindGlobalEvents() {
    document.getElementById('brand-home-btn')?.addEventListener('click', () => { ui.view = 'home'; render(); });
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.view = btn.dataset.nav;
        render();
      });
    });

    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
      store.settings.theme = store.settings.theme === 'dark' ? 'light' : 'dark';
      saveStore();
      render();
    });

    document.getElementById('resume-continue-btn')?.addEventListener('click', () => {
      if (store.activeSession && !store.activeSession.submitted) {
        ui.view = 'session';
        if (store.activeSession.type === 'exam') startExamTimer();
        render();
      }
    });

    document.getElementById('resume-discard-btn')?.addEventListener('click', () => {
      openModal('Hủy bài đang làm dở?', 'Tiến độ của phiên làm bài hiện tại sẽ bị hủy.', 'Hủy bài', () => {
        stopTimer();
        store.activeSession = null;
        saveStore();
        showToast('Đã hủy bài làm dở.');
        render();
      }, true);
    });

    document.getElementById('modal-cancel-btn')?.addEventListener('click', closeModal);
    document.getElementById('modal-confirm-btn')?.addEventListener('click', () => {
      const fn = modalConfirmHandler;
      closeModal();
      if (typeof fn === 'function') fn();
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!document.getElementById('app-modal')?.classList.contains('hidden')) {
        if (e.key === 'Escape') closeModal();
        return;
      }

      // Active quiz session shortcuts
      if (ui.view === 'session' && store.activeSession && !store.activeSession.submitted) {
        const sess = store.activeSession;
        const item = sess.items[sess.currentIndex];
        const keyLower = e.key.toLowerCase();
        const optMap = { a: 0, b: 1, c: 2, d: 3, '1': 0, '2': 1, '3': 2, '4': 3 };
        if (keyLower in optMap) {
          const dispIdx = optMap[keyLower];
          if (item && dispIdx < item.optionOrder.length) {
            e.preventDefault();
            selectOptionInSession(item.optionOrder[dispIdx]);
          }
        } else if (e.key === 'ArrowRight' && sess.currentIndex < sess.items.length - 1) {
          e.preventDefault();
          sess.currentIndex += 1;
          saveStore();
          render();
        } else if (e.key === 'ArrowLeft' && sess.currentIndex > 0) {
          e.preventDefault();
          sess.currentIndex -= 1;
          saveStore();
          render();
        } else if (keyLower === 'f') {
          e.preventDefault();
          sess.flags[sess.currentIndex] = !sess.flags[sess.currentIndex];
          saveStore();
          render();
        }
      } else if (ui.view === 'chapter' && ui.chapterTab === 'flashcards') {
        if (e.code === 'Space') {
          e.preventDefault();
          ui.fcFlipped = !ui.fcFlipped;
          render();
        } else if (e.key === 'ArrowRight') {
          document.getElementById('fc-next-btn')?.click();
        } else if (e.key === 'ArrowLeft') {
          document.getElementById('fc-prev-btn')?.click();
        }
      }
    });
  }

  // ==================== BOOT ====================
  window.addEventListener('DOMContentLoaded', () => {
    bindGlobalEvents();
    if (store.activeSession && !store.activeSession.submitted && store.activeSession.type === 'exam') {
      startExamTimer();
    }
    render();
  });
})();
