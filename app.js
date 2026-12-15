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
    if (!md) return '<p style="color:var(--text-muted);">Chưa có nội dung tóm tắt cho chương này.</p>';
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
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'error' ? ' error' : '');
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
    confirmBtn.className = danger ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm';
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
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', isDark);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) btn.textContent = isDark ? '☀️ Sáng' : '🌙 Tối';
  }

  function updateHeaderBadges() {
    const wrongCount = getWrongBookIds().length;
    const navBadge = document.getElementById('nav-wrong-badge');
    if (navBadge) {
      navBadge.textContent = String(wrongCount);
      navBadge.classList.toggle('hidden', wrongCount === 0);
    }
    const streakEl = document.getElementById('streak-count');
    if (streakEl) streakEl.textContent = String(calcStreak());

    const banner = document.getElementById('resume-banner');
    const bannerText = document.getElementById('resume-banner-text');
    const sess = store.activeSession;
    if (banner && bannerText) {
      const showBanner = Boolean(sess && !sess.submitted && ui.view !== 'session');
      banner.classList.toggle('hidden', !showBanner);
      if (showBanner) {
        const answeredCount = Object.keys(sess.answers || {}).length;
        const timeInfo = sess.type === 'exam' && sess.remainingSec != null ? ` · Còn ${formatTime(sess.remainingSec)}` : '';
        bannerText.textContent = `⏱ Đang làm dở: ${sess.label} (${answeredCount}/${sess.items.length} câu${timeInfo})`;
      }
    }

    const activeTab = ui.view === 'chapter' ? 'home' : ui.view === 'session' ? (store.activeSession?.type === 'exam' ? 'exam' : 'home') : ui.view;
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === activeTab);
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
      const timerPill = document.getElementById('exam-timer-pill');
      if (timerEl) {
        timerEl.textContent = formatTime(store.activeSession.remainingSec);
      }
      if (timerPill) {
        timerPill.classList.toggle('danger', store.activeSession.remainingSec <= 300);
        timerPill.classList.toggle('warn', store.activeSession.remainingSec > 300 && store.activeSession.remainingSec <= 600);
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

    startSession({
      type: 'exam',
      label: `Thi thử tổng hợp (${selected.length} câu · ${app.exam.minutes} phút)`,
      questions: selected,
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
    if (sess.type === 'practice') {
      ui.reviewFilter = wrong > 0 ? 'wrong' : 'all';
      showToast(
        wrong > 0
          ? `Hoàn thành luyện tập! Đúng ${correct}/${total} câu · Có ${wrong} câu sai để làm lại ngay.`
          : `Tuyệt vời! Bạn đã làm đúng ${correct}/${total} câu.`,
        'success'
      );
    } else if (isAuto) {
      showToast('Hết giờ! Hệ thống đã tự động nộp bài.', 'warning');
    } else {
      showToast(`Đã nộp bài! Điểm: ${score10}/10 (${correct}/${total} câu đúng)`, 'success');
    }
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
        <article class="chapter-card" data-card-ch="${ch.id}">
          <div>
            <div class="chapter-top">
              <span class="chapter-num">${ch.id <= 6 ? `Chương ${ch.id}` : 'Mở rộng'}</span>
              <span class="badge">Đề thật: ~${distCount} câu</span>
            </div>
            <h3 class="chapter-name">${escapeHtml(ch.shortTitle)}</h3>
            <p style="font-size:13px; color:var(--text-secondary); margin-top:4px;">${escapeHtml(ch.title)}</p>
          </div>
          <div>
            <div class="chapter-meta">
              <span>${st.total} câu · ${fcCount} flashcard</span>
              <span><strong>${st.donePct}%</strong> làm · <strong>${st.accPct}%</strong> đúng</span>
            </div>
            <div class="progress-bar"><div class="progress-fill" style="width:${st.donePct}%"></div></div>
            <div style="display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:8px; margin-top:12px;">
              <button data-open-chapter="${ch.id}" data-tab="summary" type="button" class="btn btn-outline btn-sm">Tóm tắt</button>
              <button data-open-chapter="${ch.id}" data-tab="flashcards" type="button" class="btn btn-outline btn-sm">Flashcard</button>
              <button data-open-chapter="${ch.id}" data-tab="practice" type="button" class="btn btn-primary btn-sm">Luyện tập</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    main.innerHTML = `
      <section class="hero-banner">
        <div>
          <span class="badge badge-gold" style="margin-bottom:10px;">Giáo trình 2021 · Đề thi chuẩn 80 câu / 50 phút</span>
          <h2>Ôn thi Kinh tế chính trị Mác - Lênin</h2>
          <p>Học lý thuyết trọng tâm, flashcard, luyện trắc nghiệm theo chương có giải thích chi tiết từng đáp án, sổ tay câu sai và phòng thi thử đếm ngược.</p>
        </div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button id="hero-start-exam" type="button" class="btn btn-gold">▶ Vào thi thử 80 câu</button>
          <button id="hero-open-search" type="button" class="btn btn-outline" style="background:rgba(255,255,255,0.12); color:#fff; border-color:rgba(255,255,255,0.28);">🔍 Tra cứu nhanh</button>
        </div>
      </section>

      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Ngân hàng câu hỏi</div>
          <div class="kpi-value">${totalQ} câu</div>
          <div class="kpi-sub">Đã loại trùng từ 10 bộ đề</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Tiến độ đã làm</div>
          <div class="kpi-value">${overallDone}%</div>
          <div class="kpi-sub">${totalAttempted}/${totalQ} câu đã luyện</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Độ chính xác</div>
          <div class="kpi-value">${overallAcc}%</div>
          <div class="kpi-sub">${totalCorrect} câu đang đúng</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Sổ tay câu sai</div>
          <div class="kpi-value">${getWrongBookIds().length} câu</div>
          <div class="kpi-sub">Đúng 2 lần liên tiếp để xóa</div>
        </div>
      </section>

      <div class="section-header">
        <div>
          <h2 class="section-title">Danh sách Chương học</h2>
          <p class="section-subtitle">Chọn chương để xem tóm tắt kiến thức, flashcard hoặc luyện trắc nghiệm</p>
        </div>
      </div>

      <section class="chapters-grid">${cardsHtml}</section>
    `;

    document.getElementById('hero-start-exam')?.addEventListener('click', startRandomExam80);
    document.getElementById('hero-open-search')?.addEventListener('click', () => { ui.view = 'search'; render(); });
    main.querySelectorAll('[data-open-chapter]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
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
      <div class="section-header">
        <div>
          <button id="back-home-btn" type="button" class="btn btn-outline btn-sm" style="margin-bottom:10px;">← Quay lại danh sách chương</button>
          <h2 class="section-title">${escapeHtml(ch.title)}</h2>
          <p class="section-subtitle">${st.attempted}/${st.total} câu đã làm · Chính xác ${st.accPct}%</p>
        </div>
      </div>

      <div class="mode-tabs">
        ${[
          { id: 'summary', label: '📖 Tóm tắt kiến thức' },
          { id: 'flashcards', label: '🃏 Flashcard' },
          { id: 'practice', label: '✍️ Luyện tập' }
        ].map((t) => `
          <button data-ch-tab="${t.id}" type="button" class="mode-tab ${ui.chapterTab === t.id ? 'active' : ''}">${t.label}</button>
        `).join('')}
      </div>

      <div class="card" id="chapter-tab-content"></div>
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
    container.innerHTML = `<div class="md-prose">${renderMarkdown(knowledge?.summary || '')}</div>`;
  }

  function renderChapterFlashcardsTab(container, chId) {
    const rawCards = getAppData().knowledge[chId]?.flashcards || [];
    if (!rawCards.length) {
      container.innerHTML = `<p style="color:var(--text-secondary);">Chưa có flashcard cho chương này.</p>`;
      return;
    }

    const withKeys = rawCards.map((fc, idx) => ({ ...fc, key: `c${chId}-${idx}` }));
    const knownCount = withKeys.filter((c) => store.flashcardStats[c.key] === 'known').length;

    const filtered = withKeys.filter((c) => {
      const st = store.flashcardStats[c.key] === 'known' ? 'known' : 'unknown';
      if (ui.fcFilter === 'known') return st === 'known';
      if (ui.fcFilter === 'unknown') return st === 'unknown';
      return true;
    });

    if (!filtered.length) {
      container.innerHTML = `
        <div style="text-align:center; padding:32px 12px;">
          <p style="color:var(--text-secondary); margin-bottom:14px;">Không có thẻ nào trong mục lọc này.</p>
          <button id="fc-reset-filter" type="button" class="btn btn-primary btn-sm">Xem tất cả (${withKeys.length} thẻ)</button>
        </div>
      `;
      document.getElementById('fc-reset-filter')?.addEventListener('click', () => { ui.fcFilter = 'all'; ui.fcIndex = 0; render(); });
      return;
    }

    if (ui.fcIndex >= filtered.length) ui.fcIndex = 0;
    const card = filtered[ui.fcIndex];
    const isKnown = store.flashcardStats[card.key] === 'known';

    container.innerHTML = `
      <div class="flashcard-wrap">
        <div class="filter-bar">
          <div class="filter-pills">
            ${[
              { id: 'all', label: `Tất cả (${withKeys.length})` },
              { id: 'unknown', label: `Chưa thuộc (${withKeys.length - knownCount})` },
              { id: 'known', label: `Đã thuộc (${knownCount})` }
            ].map((f) => `
              <button data-fc-filter="${f.id}" type="button" class="pill ${ui.fcFilter === f.id ? 'active' : ''}">${f.label}</button>
            `).join('')}
          </div>
          <span style="font-size:13px; color:var(--text-muted);">Thẻ ${ui.fcIndex + 1} / ${filtered.length} · Bấm thẻ hoặc Space để lật</span>
        </div>

        <div class="flashcard-scene" id="fc-card-box">
          <div class="flashcard-inner ${ui.fcFlipped ? 'is-flipped' : ''}">
            <div class="flashcard-face">
              <span class="badge">${escapeHtml(card.topic || 'Trọng tâm')}</span>
              <div style="font-size:18px; font-weight:700; line-height:1.55; max-width:560px;">${escapeHtml(card.front)}</div>
              <span style="font-size:12px; color:var(--text-muted);">Chạm để xem đáp án</span>
            </div>
            <div class="flashcard-face flashcard-back">
              <span class="badge badge-success">Đáp án chuẩn Giáo trình 2021</span>
              <div style="font-size:15.5px; font-weight:500; line-height:1.65; max-width:560px;">${escapeHtml(card.back)}</div>
              <span style="font-size:12px; color:var(--text-muted);">Chạm để lật lại</span>
            </div>
          </div>
        </div>

        <div class="flashcard-controls">
          <button id="fc-prev-btn" type="button" class="btn btn-outline btn-sm">← Trước</button>
          <button id="fc-mark-unknown" type="button" class="btn btn-sm ${!isKnown ? 'btn-gold' : 'btn-outline'}">Chưa thuộc</button>
          <button id="fc-mark-known" type="button" class="btn btn-sm ${isKnown ? 'btn-success' : 'btn-outline'}">Đã thuộc ✓</button>
          <button id="fc-next-btn" type="button" class="btn btn-outline btn-sm">Sau →</button>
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
    const chWrong = chQuestions.filter((q) => {
      const st = store.questionStats[q.id];
      return st && (st.inWrongBook || (st.attempts > 0 && !st.lastCorrect));
    });

    container.innerHTML = `
      <div style="max-width:680px; display:flex; flex-direction:column; gap:18px;">
        <div class="settings-grid">
          <div>
            <label for="prac-topic" style="display:block; font-size:12px; font-weight:700; text-transform:uppercase; color:var(--text-muted); margin-bottom:6px;">Lọc theo chủ đề</label>
            <select id="prac-topic" class="form-input" style="width:100%;">
              <option value="all">Tất cả chủ đề (${chQuestions.length} câu)</option>
              ${topics.map((t) => `<option value="${escapeHtml(t)}" ${ui.practiceTopic === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="display:block; font-size:12px; font-weight:700; text-transform:uppercase; color:var(--text-muted); margin-bottom:6px;">Số lượng câu</label>
            <div class="filter-pills">
              ${['10', '20', '40', 'all'].map((cnt) => `
                <button data-prac-cnt="${cnt}" type="button" class="pill ${ui.practiceCount === cnt ? 'active' : ''}">${cnt === 'all' ? 'Tất cả' : cnt + ' câu'}</button>
              `).join('')}
            </div>
          </div>
        </div>

        <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:var(--radius-md); padding:14px 16px;">
          <label class="status-row" style="cursor:pointer;">
            <span>Hiện giải thích ngay sau mỗi câu</span>
            <input id="prac-imm-exp" type="checkbox" ${store.settings.immediateExplanation ? 'checked' : ''} />
          </label>
          <label class="status-row" style="cursor:pointer;">
            <span>Xáo trộn thứ tự câu hỏi</span>
            <input id="prac-shuf-q" type="checkbox" ${store.settings.shuffleQuestions ? 'checked' : ''} />
          </label>
          <label class="status-row" style="cursor:pointer; border-bottom:none;">
            <span>Xáo trộn thứ tự đáp án (tự khóa câu "Cả A và B"...)</span>
            <input id="prac-shuf-opt" type="checkbox" ${store.settings.shuffleOptions ? 'checked' : ''} />
          </label>
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button id="prac-start-btn" type="button" class="btn btn-primary">
            ▶ Bắt đầu luyện tập (${ui.practiceCount === 'all' ? matching.length : Math.min(Number(ui.practiceCount), matching.length)} câu)
          </button>
          ${chWrong.length > 0 ? `
            <button id="prac-retry-wrong-btn" type="button" class="btn btn-gold">
              ↻ Làm lại ${chWrong.length} câu sai chương này
            </button>
          ` : ''}
        </div>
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
    document.getElementById('prac-retry-wrong-btn')?.addEventListener('click', () => {
      const ch = getChapterById(chId);
      startSession({
        type: 'practice',
        label: `Làm lại câu sai · ${ch?.shortTitle || ''}`,
        chapterId: chId,
        questions: chWrong,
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
        return `<li><strong style="color:var(--danger-text);">Vì sao ${LETTERS[dispIdx]} sai:</strong> ${highlightMatch(reason, highlightQuery)}</li>`;
      })
      .filter(Boolean)
      .join('');

    return `
      <div class="explanation-box">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
          <span class="badge badge-success">✓ Đáp án đúng: ${correctLabel}</span>
        </div>
        <div class="exp-block"><strong>Vì sao đúng:</strong> ${highlightMatch(exp.correct || 'Theo đáp án chuẩn của bộ đề.', highlightQuery)}</div>
        ${wrongRows ? `<div class="exp-block"><ul class="exp-wrong-list">${wrongRows}</ul></div>` : ''}
        <div class="exp-block" style="font-size:12.5px; color:var(--text-muted); border-top:1px solid var(--border-color); padding-top:8px;">
          <span><strong>Nguồn:</strong> ${highlightMatch(exp.source || 'Giáo trình KTCT Mác - Lênin', highlightQuery)}</span>
          ${q.origin ? `<span style="margin-left:14px;"><strong>Xuất xứ:</strong> ${escapeHtml(q.origin)}</span>` : ''}
        </div>
        ${exp.tip ? `<div class="exp-tip"><strong>💡 Mẹo nhớ:</strong> ${highlightMatch(exp.tip, highlightQuery)}</div>` : ''}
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
      let cls = 'option-btn';
      if (showExpNow) {
        if (origIdx === q.answer) cls += ' is-correct';
        else if (origIdx === chosenOrig && chosenOrig !== q.answer) cls += ' is-wrong';
      } else if (origIdx === chosenOrig) {
        cls += ' selected';
      }

      return `
        <button data-select-opt="${origIdx}" type="button" ${showExpNow ? 'disabled' : ''} class="${cls}">
          <span class="option-key">${LETTERS[dispIdx]}</span>
          <span>${escapeHtml(text)}</span>
        </button>
      `;
    }).join('');

    const navGridHtml = sess.items.map((_, i) => {
      const done = sess.answers[i] !== undefined;
      const flg = Boolean(sess.flags[i]);
      const cur = i === idx;
      let cls = 'q-cell';
      if (done) cls += ' answered';
      if (cur) cls += ' current';
      if (flg) cls += ' flagged';
      return `<button data-jump-q="${i}" type="button" class="${cls}">${i + 1}</button>`;
    }).join('');

    const rem = sess.remainingSec || 0;
    const timerCls = rem <= 300 ? 'timer-pill danger' : rem <= 600 ? 'timer-pill warn' : 'timer-pill';

    main.innerHTML = `
      <div class="exam-sticky-bar">
        <div>
          <div style="font-size:12px; font-weight:700; color:var(--blue-600);">${escapeHtml(sess.label)}</div>
          <div style="font-size:15px; font-weight:800;">Câu ${idx + 1} / ${sess.items.length} · Đã làm ${answeredTotal}</div>
        </div>
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          ${sess.type === 'exam' ? `
            <div id="exam-timer-pill" class="${timerCls}">
              <span>⏱</span>
              <span id="exam-timer-display">${formatTime(rem)}</span>
            </div>
          ` : ''}
          <button id="toggle-mob-nav-btn" type="button" class="btn btn-outline btn-sm mob-nav-toggle-btn">☰ Bảng câu</button>
          <button id="session-submit-btn" type="button" class="btn btn-success btn-sm">${sess.type === 'practice' ? 'Hoàn thành' : 'Nộp bài'}</button>
        </div>
      </div>

      <div class="exam-layout">
        <div class="card">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="badge">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
              <span class="badge badge-gold">${escapeHtml(q.topic || '')}</span>
              ${q.shuffleSafe === false ? `<span class="badge">Khóa A–D</span>` : ''}
              ${q.needsReview ? `<span class="badge badge-warn">⚠ Cần kiểm tra</span>` : ''}
            </div>
            <div style="display:flex; align-items:center; gap:6px;">
              <button id="toggle-flag-btn" type="button" class="btn btn-sm ${isFlagged ? 'btn-gold' : 'btn-outline'}" title="Đánh dấu xem lại (Phím F)">
                ${isFlagged ? '⚑ Đã gắn cờ' : '⚐ Xem lại'}
              </button>
              <button id="toggle-bookmark-btn" type="button" class="btn btn-sm ${isBookmarked ? 'btn-primary' : 'btn-outline'}" title="Lưu câu hỏi">
                ${isBookmarked ? '★ Đã lưu' : '☆ Lưu'}
              </button>
            </div>
          </div>

          <div class="question-text">${escapeHtml(q.question)}</div>
          <div class="options-list">${optionsHtml}</div>

          ${showExpNow ? renderExplanationHtml(q, item.optionOrder) : ''}

          <div class="quiz-nav">
            <button id="q-prev-btn" type="button" ${idx === 0 ? 'disabled' : ''} class="btn btn-outline">← Câu trước</button>
            ${sess.type === 'practice' && idx === sess.items.length - 1
              ? '<button id="q-finish-practice-btn" type="button" class="btn btn-gold">Hoàn thành &amp; Xem câu sai ✓</button>'
              : `<button id="q-next-btn" type="button" ${idx === sess.items.length - 1 ? 'disabled' : ''} class="btn btn-primary">Câu sau →</button>`
            }
          </div>
          <div class="shortcut-hint">Phím tắt: A–D hoặc 1–4 chọn đáp án · ← → chuyển câu · F gắn cờ xem lại</div>
        </div>

        <aside id="session-nav-aside" class="card nav-grid-card ${ui.mobileNavOpen ? 'mobile-open' : ''}">
          <div style="display:flex; align-items:center; justify-content:space-between;">
            <strong style="font-size:14.5px;">Bảng điều hướng</strong>
            <span style="font-size:12.5px; color:var(--text-muted);">${answeredTotal}/${sess.items.length}</span>
          </div>
          <div class="legend-row">
            <span><span class="legend-dot" style="background:var(--navy-800);"></span>Đã làm</span>
            <span><span class="legend-dot" style="background:var(--bg-surface); border:1px solid var(--border-color);"></span>Chưa làm</span>
            <span><span class="legend-dot" style="background:var(--gold-500);"></span>Xem lại</span>
          </div>
          <div class="q-grid">${navGridHtml}</div>
        </aside>
      </div>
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
    function triggerFinishSession() {
      const unanswered = sess.items.length - Object.keys(sess.answers).length;
      if (sess.type === 'practice') {
        if (unanswered === 0) {
          submitActiveSession(false);
        } else {
          openModal(
            'Kết thúc phiên luyện tập?',
            `Bạn còn ${unanswered} câu chưa làm. Kết thúc ngay để xem và làm lại các câu sai?`,
            'Kết thúc ngay',
            () => submitActiveSession(false)
          );
        }
        return;
      }
      const msg = unanswered > 0
        ? `Bạn còn ${unanswered} câu chưa chọn đáp án. Bạn có chắc chắn muốn nộp bài sớm không?`
        : 'Bạn đã hoàn thành tất cả các câu hỏi. Xác nhận nộp bài và xem kết quả?';
      openModal('Xác nhận nộp bài', msg, 'Nộp bài ngay', () => submitActiveSession(false));
    }
    document.getElementById('session-submit-btn')?.addEventListener('click', triggerFinishSession);
    document.getElementById('q-finish-practice-btn')?.addEventListener('click', triggerFinishSession);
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
    const isPractice = sess.type === 'practice';

    const wrongQuestions = [];
    const allSessionQuestions = [];
    sess.items.forEach((item, idx) => {
      const q = getQuestionById(item.qId);
      if (!q) return;
      allSessionQuestions.push(q);
      const chosen = sess.answers[idx];
      if (chosen !== undefined && chosen !== q.answer) {
        wrongQuestions.push(q);
      }
    });

    const chRows = Object.entries(res.chapterStats).map(([chId, st]) => {
      const ch = getChapterById(Number(chId));
      const pct = st.total ? Math.round((st.correct / st.total) * 100) : 0;
      return `
        <div class="status-row">
          <span style="font-weight:600;">${escapeHtml(ch?.shortTitle || `Chương ${chId}`)}</span>
          <div style="display:flex; align-items:center; gap:12px;">
            <div class="progress-bar" style="width:110px;"><div class="progress-fill" style="width:${pct}%"></div></div>
            <span style="font-weight:700; font-size:13px; min-width:74px; text-align:right;">${st.correct}/${st.total} (${pct}%)</span>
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
        ? '<span class="badge badge-success">Đúng</span>'
        : status === 'wrong'
        ? '<span class="badge badge-danger">Sai</span>'
        : '<span class="badge">Chưa làm</span>';

      const opts = item.optionOrder.map((origIdx, dispIdx) => {
        let cls = 'option-btn';
        if (origIdx === q.answer) cls += ' is-correct';
        else if (origIdx === chosen) cls += ' is-wrong';
        return `<div class="${cls}" style="min-height:42px; padding:10px 12px; cursor:default;"><span class="option-key">${LETTERS[dispIdx]}</span><span>${escapeHtml(q.options[origIdx])}</span></div>`;
      }).join('');

      return `
        <article class="card" style="margin-bottom:14px;">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="font-size:12.5px; font-weight:700; color:var(--text-muted);">Câu ${idx + 1}</span>
              ${badge}
              ${q.needsReview ? '<span class="badge badge-warn">⚠ Cần kiểm tra</span>' : ''}
            </div>
            <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(q.origin || '')}</span>
          </div>
          <h3 style="font-size:16px; font-weight:700; margin-bottom:12px;">${escapeHtml(q.question)}</h3>
          <div class="options-list">${opts}</div>
          ${renderExplanationHtml(q, item.optionOrder)}
        </article>
      `;
    }).join('');

    const heroHtml = isPractice ? `
      <section class="score-hero">
        <div>
          <span class="badge badge-gold" style="margin-bottom:8px;">Hoàn thành luyện tập</span>
          <h2 style="font-size:22px; font-weight:800;">${escapeHtml(sess.label)}</h2>
          <p style="color:#cfe0fc; font-size:14px; margin-top:4px;">
            ${wrongQuestions.length > 0
              ? `Bạn làm đúng ${res.correct}/${res.total} câu · Còn ${wrongQuestions.length} câu sai có thể làm lại ngay.`
              : `Xuất sắc! Bạn không sai câu nào trong lượt luyện tập này (${res.correct}/${res.total} câu đúng).`}
          </p>
          <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:14px;">
            ${wrongQuestions.length > 0 ? `<button id="res-retry-wrong-btn" type="button" class="btn btn-gold">↻ Làm lại ${wrongQuestions.length} câu sai ngay</button>` : ''}
            <button id="res-restart-practice-btn" type="button" class="btn btn-outline" style="background:rgba(255,255,255,0.12); color:#fff; border-color:rgba(255,255,255,0.28);">Luyện lại lượt này</button>
            <button id="res-finish-btn" type="button" class="btn btn-outline" style="background:rgba(255,255,255,0.12); color:#fff; border-color:rgba(255,255,255,0.28);">${sess.chapterId ? 'Về trang chương' : 'Về trang chủ'}</button>
          </div>
        </div>
        <div style="text-align:center;">
          <div class="score-big">${res.correct}<span style="font-size:20px; color:#fff;">/${res.total}</span></div>
          <div style="font-size:13px; color:#cfe0fc;">Số câu làm đúng</div>
        </div>
      </section>
    ` : `
      <section class="score-hero">
        <div>
          <span class="badge badge-gold" style="margin-bottom:8px;">Kết quả thi thử</span>
          <h2 style="font-size:22px; font-weight:800;">${escapeHtml(sess.label)}</h2>
          <p style="color:#cfe0fc; font-size:14px; margin-top:4px;">Thời gian hoàn thành: ${formatTime(res.durationSec)}</p>
          <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:14px;">
            ${wrongQuestions.length > 0 ? `<button id="res-retry-wrong-btn" type="button" class="btn btn-gold">↻ Làm lại ${wrongQuestions.length} câu sai</button>` : ''}
            <button id="res-retry-exam" type="button" class="btn btn-outline" style="background:rgba(255,255,255,0.12); color:#fff; border-color:rgba(255,255,255,0.28);">Làm đề thi thử mới</button>
            <button id="res-finish-btn" type="button" class="btn btn-outline" style="background:rgba(255,255,255,0.12); color:#fff; border-color:rgba(255,255,255,0.28);">Về trang chủ</button>
          </div>
        </div>
        <div style="text-align:center;">
          <div class="score-big">${res.score10}<span style="font-size:20px; color:#fff;">/10</span></div>
          <div style="font-size:13px; color:#cfe0fc;">Điểm thang 10</div>
        </div>
      </section>
    `;

    main.innerHTML = `
      ${heroHtml}

      <section class="kpi-grid" style="grid-template-columns:repeat(3, minmax(0,1fr));">
        <div class="kpi-card">
          <div class="kpi-label">Câu đúng</div>
          <div class="kpi-value" style="color:var(--success-text);">${res.correct}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Câu sai</div>
          <div class="kpi-value" style="color:var(--danger-text);">${res.wrong}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${isPractice ? 'Chưa làm' : 'Bỏ trống'}</div>
          <div class="kpi-value">${res.blank}</div>
        </div>
      </section>

      ${!isPractice ? `
        <div class="card" style="margin-bottom:20px;">
          <h3 style="font-size:16px; font-weight:700; margin-bottom:8px;">Thống kê theo chương</h3>
          ${chRows}
        </div>
      ` : ''}

      <div class="section-header">
        <h3 class="section-title" style="font-size:18px;">Xem lại chi tiết từng câu</h3>
        <div class="filter-pills">
          ${[
            { id: 'all', label: 'Tất cả' },
            { id: 'wrong', label: `Sai (${res.wrong})` },
            { id: 'correct', label: `Đúng (${res.correct})` },
            { id: 'blank', label: `${isPractice ? 'Chưa làm' : 'Bỏ trống'} (${res.blank})` },
            { id: 'flagged', label: 'Đánh dấu' }
          ].map((f) => `
            <button data-rev-filter="${f.id}" type="button" class="pill ${ui.reviewFilter === f.id ? 'active' : ''}">${f.label}</button>
          `).join('')}
        </div>
      </div>

      <div>${reviewCards || '<div class="card" style="color:var(--text-secondary);">Không có câu hỏi nào trong nhóm lọc này.</div>'}</div>
    `;

    document.getElementById('res-retry-wrong-btn')?.addEventListener('click', () => {
      if (!wrongQuestions.length) return;
      const ch = sess.chapterId ? getChapterById(sess.chapterId) : null;
      startSession({
        type: 'practice',
        label: ch ? `Làm lại câu sai · ${ch.shortTitle}` : `Làm lại ${wrongQuestions.length} câu sai`,
        chapterId: sess.chapterId || null,
        questions: wrongQuestions,
        immediateExplanation: store.settings.immediateExplanation
      });
    });

    document.getElementById('res-restart-practice-btn')?.addEventListener('click', () => {
      startSession({
        type: 'practice',
        label: sess.label,
        chapterId: sess.chapterId || null,
        questions: allSessionQuestions,
        immediateExplanation: store.settings.immediateExplanation
      });
    });

    document.getElementById('res-finish-btn')?.addEventListener('click', () => {
      const targetCh = sess.chapterId;
      store.activeSession = null;
      saveStore();
      if (isPractice && targetCh) {
        ui.chapterId = targetCh;
        ui.chapterTab = 'practice';
        ui.view = 'chapter';
      } else {
        ui.view = 'home';
      }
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
      return `
        <div class="status-row">
          <span style="font-weight:600;">${escapeHtml(ch.shortTitle)}</span>
          <span class="badge">${n} câu</span>
        </div>
      `;
    }).join('');

    const paperCards = papers.map((p) => `
      <div class="card" style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
        <div>
          <div style="font-weight:700; font-size:15px;">${escapeHtml(p.name)}</div>
          <div style="font-size:13px; color:var(--text-secondary);">${p.count} câu hiện có trong ngân hàng</div>
        </div>
        <button data-start-paper="${escapeHtml(p.name)}" type="button" class="btn btn-primary btn-sm">Thi đề này</button>
      </div>
    `).join('');

    main.innerHTML = `
      <section class="hero-banner">
        <div>
          <span class="badge badge-gold" style="margin-bottom:8px;">Chuẩn đề thi thật</span>
          <h2>Phòng Thi thử 80 câu – 50 phút</h2>
          <p>Tự động chọn ngẫu nhiên không trùng lặp theo đúng cơ cấu phân bổ chương của đề thi thật.</p>
        </div>
        <button id="hub-start-random-exam" type="button" class="btn btn-gold">⏱ Bắt đầu thi ngay</button>
      </section>

      <div class="card" style="margin-bottom:22px;">
        <h3 style="font-size:16px; font-weight:700; margin-bottom:8px;">Cơ cấu phân bổ câu hỏi theo chương</h3>
        <div class="settings-grid">${distChips}</div>
      </div>

      <div class="section-header">
        <div>
          <h3 class="section-title" style="font-size:19px;">Thi lại nguyên một đề gốc</h3>
          <p class="section-subtitle">Làm lại từng bộ đề PDF gốc theo trường origin</p>
        </div>
      </div>

      <div class="settings-grid">
        ${paperCards || '<div class="card">Chưa có dữ liệu đề gốc.</div>'}
      </div>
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
        <article class="card" style="margin-bottom:12px; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
          <div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
              <span class="badge">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
              <span style="font-size:12.5px; color:var(--text-secondary);">Đúng liên tiếp: <strong>${st.consecutiveCorrect}/2</strong></span>
              ${q.needsReview ? '<span class="badge badge-warn">⚠ Cần kiểm tra</span>' : ''}
            </div>
            <p style="font-size:14.5px; font-weight:600;">${escapeHtml(q.question)}</p>
          </div>
          <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(q.origin || '')}</span>
        </article>
      `;
    }).join('');

    main.innerHTML = `
      <div class="section-header">
        <div>
          <h2 class="section-title">Sổ tay câu sai (${qs.length} câu)</h2>
          <p class="section-subtitle">Câu làm sai sẽ tự động vào đây. Trả lời đúng liên tiếp 2 lần câu sẽ tự động rời khỏi sổ.</p>
        </div>
        <button id="wb-drill-btn" type="button" ${qs.length === 0 ? 'disabled' : ''} class="btn btn-danger">Ôn lại toàn bộ câu sai</button>
      </div>
      <div>
        ${listHtml || '<div class="card" style="text-align:center; padding:36px; color:var(--text-secondary);">Tuyệt vời! Sổ tay câu sai hiện đang trống.</div>'}
      </div>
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
      <div class="section-header">
        <div>
          <h2 class="section-title">Tìm kiếm toàn cục</h2>
          <p class="section-subtitle">Tìm nhanh trên câu hỏi, đáp án, giải thích và tóm tắt kiến thức (hỗ trợ gõ không dấu)</p>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px; display:flex; flex-direction:column; gap:12px;">
        <input id="global-search-input" type="text" class="form-input" style="width:100%;" value="${escapeHtml(ui.searchQuery)}" placeholder="Nhập từ khóa tìm kiếm (ví dụ: giá trị thặng dư, tích lũy tư bản)..." />
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;">
          <select id="search-ch-filter" class="form-input">
            <option value="all">Tất cả chương</option>
            ${app.chapters.map((c) => `<option value="${c.id}" ${ui.searchChapter === String(c.id) ? 'selected' : ''}>${escapeHtml(c.shortTitle)}</option>`).join('')}
          </select>
          <select id="search-topic-filter" class="form-input">
            <option value="all">Tất cả chủ đề</option>
            ${allTopics.map((t) => `<option value="${escapeHtml(t)}" ${ui.searchTopic === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
          </select>
          <select id="search-status-filter" class="form-input">
            <option value="all" ${ui.searchStatus === 'all' ? 'selected' : ''}>Mọi trạng thái</option>
            <option value="unseen" ${ui.searchStatus === 'unseen' ? 'selected' : ''}>Chưa làm</option>
            <option value="correct" ${ui.searchStatus === 'correct' ? 'selected' : ''}>Đã làm đúng</option>
            <option value="wrong" ${ui.searchStatus === 'wrong' ? 'selected' : ''}>Đã làm sai</option>
            <option value="flagged" ${ui.searchStatus === 'flagged' ? 'selected' : ''}>Đã đánh dấu</option>
          </select>
        </div>
      </div>
      <div id="search-results-container"></div>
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
          <div style="margin-bottom:18px;">
            <h3 style="font-size:13px; font-weight:700; text-transform:uppercase; color:var(--text-muted); margin-bottom:10px;">Khớp trong Tóm tắt kiến thức (${matchedSummaries.length})</h3>
            ${matchedSummaries.map(({ ch, sum }) => `
              <div class="card" style="margin-bottom:10px;">
                <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
                  <strong style="color:var(--blue-600);">${escapeHtml(ch.title)}</strong>
                  <button data-goto-sum="${ch.id}" type="button" class="btn btn-outline btn-sm">Mở chương →</button>
                </div>
                <p style="font-size:13.5px; color:var(--text-secondary);">${highlightMatch(sum.replace(/[#*|]/g, '').slice(0, 260), ui.searchQuery)}...</p>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div style="font-size:14px; font-weight:700; color:var(--text-secondary); margin-bottom:10px;">Kết quả câu hỏi: ${matchedQuestions.length} câu (đang hiển thị ${visible.length})</div>
        ${visible.map((q) => {
          const expanded = Boolean(ui.searchExpanded[q.id]);
          return `
            <article class="card" style="margin-bottom:12px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <span class="badge">${escapeHtml(getChapterById(q.chapter)?.shortTitle || '')}</span>
                  <span style="font-size:12.5px; color:var(--text-muted);">${escapeHtml(q.topic || '')}</span>
                  ${q.needsReview ? '<span class="badge badge-warn">⚠ Cần kiểm tra</span>' : ''}
                </div>
                <button data-toggle-s-exp="${q.id}" type="button" class="btn btn-outline btn-sm">${expanded ? 'Ẩn đáp án' : 'Xem đáp án & giải thích'}</button>
              </div>
              <h3 style="font-size:15.5px; font-weight:700; margin-bottom:10px;">${highlightMatch(q.question, ui.searchQuery)}</h3>
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px;">
                ${q.options.map((opt, i) => `
                  <div class="option-btn ${expanded && i === q.answer ? 'is-correct' : ''}" style="min-height:38px; padding:8px 10px; font-size:13.5px; cursor:default;">
                    <span class="option-key">${LETTERS[i]}</span>
                    <span>${highlightMatch(opt, ui.searchQuery)}</span>
                  </div>
                `).join('')}
              </div>
              ${expanded ? renderExplanationHtml(q, q.options.map((_, i) => i), ui.searchQuery) : ''}
            </article>
          `;
        }).join('')}
        ${remaining > 0 ? `
          <div style="text-align:center; padding-top:8px;">
            <button id="search-load-more-btn" type="button" class="btn btn-primary">Xem thêm ${Math.min(30, remaining)} câu (còn ${remaining} câu)</button>
          </div>
        ` : ''}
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
      <div class="section-header">
        <div>
          <h2 class="section-title">Thống kê Tiến độ ôn tập</h2>
          <p class="section-subtitle">Theo dõi độ chính xác từng chương, lịch sử điểm thi thử và các chủ đề cần cải thiện</p>
        </div>
      </div>

      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Tiến độ câu hỏi</div>
          <div class="kpi-value">${attempted}/${totalQ}</div>
          <div class="kpi-sub">${totalQ ? Math.round((attempted / totalQ) * 100) : 0}% hoàn thành</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Độ chính xác chung</div>
          <div class="kpi-value" style="color:var(--success-text);">${attempted ? Math.round((correct / attempted) * 100) : 0}%</div>
          <div class="kpi-sub">${correct} câu đang đúng</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Flashcard đã thuộc</div>
          <div class="kpi-value">${knownFc}/${totalFc}</div>
          <div class="kpi-sub">${totalFc ? Math.round((knownFc / totalFc) * 100) : 0}% thẻ</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Chuỗi ngày ôn liên tiếp</div>
          <div class="kpi-value" style="color:var(--gold-600);">${calcStreak()} ngày</div>
          <div class="kpi-sub">Tổng ${store.studyDays.length} ngày đã học</div>
        </div>
      </section>

      <section class="charts-two-col">
        <div class="card">
          <h3 style="font-size:16px; font-weight:700;">Độ chính xác theo Chương (%)</h3>
          <div class="chart-box"><canvas id="chapter-acc-chart"></canvas></div>
        </div>
        <div class="card">
          <h3 style="font-size:16px; font-weight:700;">Lịch sử điểm thi thử (Thang 10)</h3>
          <div class="chart-box"><canvas id="exam-score-chart"></canvas></div>
        </div>
      </section>

      <section class="charts-two-col">
        <div class="card" style="display:flex; flex-direction:column; gap:10px;">
          <h3 style="font-size:16px; font-weight:700;">Chủ đề cần cải thiện</h3>
          ${weakTopics.length ? weakTopics.map((w) => `
            <div class="weak-item">
              <div>
                <div style="font-weight:700; font-size:14px;">${escapeHtml(w.topic)}</div>
                <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(getChapterById(w.chapter)?.shortTitle || '')} · ${w.attempts} lượt trả lời</div>
              </div>
              <span class="badge ${w.acc < 60 ? 'badge-danger' : 'badge-warn'}">${w.acc}%</span>
            </div>
          `).join('') : '<p style="font-size:14px; color:var(--text-secondary);">Hãy làm một vài câu trắc nghiệm để hệ thống phân tích chủ đề yếu.</p>'}
        </div>

        <div class="card" style="display:flex; flex-direction:column; gap:4px;">
          <h3 style="font-size:16px; font-weight:700; margin-bottom:6px;">Các lần thi thử gần đây</h3>
          ${store.examHistory.length ? store.examHistory.slice(0, 6).map((ex) => `
            <div class="status-row">
              <div>
                <div style="font-weight:600;">${escapeHtml(ex.label)}</div>
                <div style="font-size:12px; color:var(--text-muted);">${new Date(ex.date).toLocaleString('vi-VN')} · ${ex.correct}/${ex.total} đúng</div>
              </div>
              <span class="badge">${ex.score10} đ</span>
            </div>
          `).join('') : '<p style="font-size:14px; color:var(--text-secondary);">Chưa có lịch sử thi thử nào.</p>'}
        </div>
      </section>
    `;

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
              backgroundColor: '#2563eb',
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
              borderColor: '#eab308',
              backgroundColor: 'rgba(234,179,8,0.16)',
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
      <div class="section-header">
        <div>
          <h2 class="section-title">Cài đặt & Quản lý dữ liệu</h2>
          <p class="section-subtitle">Tùy chỉnh cách luyện tập và sao lưu / khôi phục tiến trình học tập</p>
        </div>
      </div>

      <div class="settings-grid">
        <div class="card">
          <h3 style="font-size:16px; font-weight:700; margin-bottom:8px;">Tùy chọn luyện tập & Xáo trộn</h3>
          <label class="status-row" style="cursor:pointer;">
            <span>Hiện giải thích ngay sau mỗi câu (khi luyện tập)</span>
            <input id="set-imm-exp" type="checkbox" ${store.settings.immediateExplanation ? 'checked' : ''} />
          </label>
          <label class="status-row" style="cursor:pointer;">
            <span>Bật xáo trộn thứ tự câu hỏi</span>
            <input id="set-shuf-q" type="checkbox" ${store.settings.shuffleQuestions ? 'checked' : ''} />
          </label>
          <label class="status-row" style="cursor:pointer; border-bottom:none;">
            <span>Bật xáo trộn đáp án (tự khóa câu shuffleSafe = false)</span>
            <input id="set-shuf-opt" type="checkbox" ${store.settings.shuffleOptions ? 'checked' : ''} />
          </label>
        </div>

        <div class="card" style="display:flex; flex-direction:column; gap:12px;">
          <h3 style="font-size:16px; font-weight:700;">Sao lưu & Khôi phục tiến trình (JSON)</h3>
          <p style="font-size:13.5px; color:var(--text-secondary);">Xuất file JSON để đồng bộ tiến trình học, sổ tay câu sai và lịch sử thi thử giữa máy tính và điện thoại.</p>
          <div style="display:flex; gap:10px; flex-wrap:wrap;">
            <button id="export-json-btn" type="button" class="btn btn-primary btn-sm">⬇ Xuất tiến trình JSON</button>
            <label class="btn btn-outline btn-sm" style="cursor:pointer;">
              ⬆ Nhập file JSON
              <input id="import-json-input" type="file" accept=".json,application/json" class="hidden" />
            </label>
          </div>
        </div>
      </div>

      <div class="card" style="margin-top:16px; border-color:var(--danger-border); background:var(--danger-bg);">
        <h3 style="font-size:16px; font-weight:700; color:var(--danger-text);">Vùng nguy hiểm</h3>
        <p style="font-size:13.5px; color:var(--danger-text); margin:6px 0 12px;">Xóa toàn bộ tiến độ câu hỏi, flashcard, sổ tay câu sai và lịch sử thi thử khỏi trình duyệt này.</p>
        <button id="reset-all-btn" type="button" class="btn btn-danger btn-sm">Xóa toàn bộ tiến trình</button>
      </div>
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

  // ==================== ABOUT & GUIDE VIEW ====================
  function renderAboutView(main) {
    const app = getAppData();
    const totalQ = app.questions.length;
    const totalFc = Object.values(app.knowledge || {}).reduce((s, k) => s + (k.flashcards?.length || 0), 0);
    main.innerHTML = `
      <div class="section-header">
        <div>
          <h2 class="section-title">Giới thiệu & Hướng dẫn sử dụng</h2>
          <p class="section-subtitle">Chuẩn đề thi 80 câu / 50 phút · Giáo trình KTCT Mác - Lênin (NXB CTQG Sự thật, 2021)</p>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <p style="font-size:14.5px; color:var(--text-secondary);">
          Ứng dụng tổng hợp từ 10 bộ đề tham khảo (<strong>${totalQ} câu hỏi duy nhất</strong> và <strong>${totalFc} flashcard</strong>). Toàn bộ chạy trực tiếp trên trình duyệt, không cần máy chủ.
        </p>
      </div>

      <div class="settings-grid">
        <div class="card">
          <h3 style="font-size:16px; font-weight:700; margin-bottom:10px;">Cách học hiệu quả trong 4 bước</h3>
          <ol style="padding-left:20px; display:flex; flex-direction:column; gap:8px; font-size:14px; color:var(--text-secondary);">
            <li><strong>Ôn theo chương:</strong> Đọc <em>Tóm tắt kiến thức</em>, lật <em>Flashcard</em> rồi chọn <em>Luyện tập</em> theo chủ đề.</li>
            <li><strong>Thi thử 80 câu / 50 phút:</strong> Tự động bốc đúng ma trận chương hoặc chọn <em>Thi lại nguyên đề gốc</em> (Đề 1–Đề 10).</li>
            <li><strong>Sổ câu sai tự động:</strong> Câu sai tự động vào sổ; trả lời <strong>đúng liên tiếp 2 lần</strong> câu sẽ tự rời khỏi sổ.</li>
            <li><strong>Tìm kiếm & Sao lưu:</strong> Tìm không cần gõ dấu; xuất/nhập JSON trong <em>Cài đặt</em> để đồng bộ thiết bị.</li>
          </ol>
        </div>

        <div class="card">
          <h3 style="font-size:16px; font-weight:700; margin-bottom:10px;">Phím tắt & Ký hiệu cần biết</h3>
          <ul style="padding-left:20px; display:flex; flex-direction:column; gap:8px; font-size:14px; color:var(--text-secondary);">
            <li><strong>Phím tắt máy tính:</strong> <code>A–D</code> hoặc <code>1–4</code> chọn đáp án; <code>←</code> / <code>→</code> chuyển câu; <code>F</code> gắn cờ.</li>
            <li><strong>Nhãn Khóa A–D:</strong> Câu có <em>"Cả A và B"</em>... được khóa thứ tự đáp án dù bật xáo đáp án.</li>
            <li><strong>Nhãn ⚠ Cần kiểm tra:</strong> Giữ nguyên đáp án đề gốc và có ghi chú đối chiếu Giáo trình 2021 trong Giải thích.</li>
          </ul>
        </div>
      </div>
    `;
  }

  // ==================== GLOBAL EVENTS & KEYBOARD SHORTCUTS ====================
  function bindGlobalEvents() {
    document.getElementById('brand-home-btn')?.addEventListener('click', () => {
      document.getElementById('desktop-nav')?.classList.remove('open');
      ui.view = 'home';
      render();
    });
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('desktop-nav')?.classList.remove('open');
        ui.view = btn.dataset.nav;
        render();
      });
    });

    document.getElementById('quick-search-topbar-btn')?.addEventListener('click', () => {
      document.getElementById('desktop-nav')?.classList.remove('open');
      ui.view = 'search';
      render();
      document.getElementById('global-search-input')?.focus();
    });

    document.getElementById('menu-toggle-btn')?.addEventListener('click', () => {
      document.getElementById('desktop-nav')?.classList.toggle('open');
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
