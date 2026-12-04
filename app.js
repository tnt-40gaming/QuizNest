/* QuizNest Offline — dependency-free, mobile-friendly IndexedDB quiz website. */
(() => {
  'use strict';

  const QUESTION_DURATION_MS = 60_000;
  const AUTO_ADVANCE_MS = 1_800;
  const DATABASE_NAME = 'quiznest_offline_web';
  const DATABASE_VERSION = 1;
  const ROOT = document.querySelector('#main');
  const MODAL_ROOT = document.querySelector('#modal-root');
  const TOAST = document.querySelector('#toast');
  const BANK = window.QUIZ_BANK;
  const letters = ['A', 'B', 'C', 'D'];
  const PART_SIZE = 50;
  let database;
  const LOCAL_ATTEMPTS_KEY = 'quiznest_file_attempts_v1';
  let fallbackAttempts = new Map();
  let writeQueue = Promise.resolve();
  let autoAdvanceHandle = null;
  let toastHandle = null;
  // Narration uses on-device/browser Web Speech rather than downloading audio.
  // A single utterance per question avoids mobile browsers losing queued speech.
  const VOICE_STORAGE_KEY = 'quiznest_voice_enabled_v1';
  const androidVoice = location.hostname === 'appassets.androidplatform.net' ? window.QuizNestAndroid : null;
  const speechAvailable = androidVoice || ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window);
  let voiceEnabled = (() => {
    try { return localStorage.getItem(VOICE_STORAGE_KEY) !== 'false'; }
    catch { return true; }
  })();
  let speechRequest = 0;
  let speechWatchdog = null;
  let activeUtterance = null;
  let voiceStatusMessage = '';
  function setVoiceStatus(message) {
    voiceStatusMessage = message;
    const status = ROOT.querySelector('#voice-status');
    if (status) {
      status.textContent = message;
      status.hidden = !message;
    }
  }
  function cancelNarration() {
    speechRequest += 1;
    clearTimeout(speechWatchdog);
    speechWatchdog = null;
    if (!speechAvailable) return;
    setVoiceStatus('');
    // Ignore onerror/onend events from an old, intentionally cancelled voice.
    if (activeUtterance) {
      activeUtterance.onstart = null;
      activeUtterance.onend = null;
      activeUtterance.onerror = null;
      activeUtterance = null;
    }
    try {
      // Avoid cancelling an idle engine before the first utterance: some
      // mobile browsers silently drop a speak() made right after cancel().
      if (androidVoice) androidVoice.stop();
      else if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    } catch (error) { console.warn('Unable to stop speech:', error); }
  }
  function chosenVoice() {
    let voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; }
    catch { /* Use the browser default voice when voices are unavailable. */ }
    const english = voices.filter(voice => /^en(?:-|$)/i.test(voice.lang));
    const natural = voice => /natural|enhanced|premium|neural|samantha|google uk/i.test(voice.name);
    return english.find(voice => voice.localService && natural(voice)) ||
      english.find(voice => voice.localService) || english.find(natural) || english[0] || null;
  }
  if (androidVoice) {
    window.quizNestVoiceEvent = (request, event) => {
      if (request !== speechRequest) return;
      clearTimeout(speechWatchdog);
      if (event === 'start') setVoiceStatus('🔊 Reading aloud…');
      else if (event === 'end') setVoiceStatus('');
      else if (event === 'unavailable') setVoiceStatus('Offline voice unavailable. Install an English voice in Android text-to-speech settings.');
      else setVoiceStatus('Voice did not play. Tap ▶ Listen to try again.');
    };
  }
  function speakText(text) {
    if (!speechAvailable) {
      setVoiceStatus('Speech is unavailable in this browser.');
      toast('Speech is not supported here. Try Chrome or Edge with a voice installed.');
      return;
    }
    if (!voiceEnabled) {
      setVoiceStatus('Voice is off. Turn it on to hear questions.');
      return;
    }
    if (document.hidden) return;
    cancelNarration();
    const request = speechRequest;
    try {
      if (androidVoice) {
        setVoiceStatus('Preparing voice…');
        androidVoice.speak(String(text).trim(), request);
        speechWatchdog = setTimeout(() => {
          if (request === speechRequest) setVoiceStatus('Voice has not started. Tap ▶ Listen to retry.');
        }, 4500);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(String(text).trim());
      const voice = chosenVoice();
      utterance.lang = voice?.lang || 'en-US';
      if (voice) utterance.voice = voice;
      utterance.rate = 0.96;
      utterance.pitch = 1;
      utterance.volume = 1;
      let playbackStarted = false;
      utterance.onstart = () => {
        if (request !== speechRequest) return;
        playbackStarted = true;
        setVoiceStatus('🔊 Reading aloud…');
      };
      utterance.onend = () => {
        if (request !== speechRequest) return;
        activeUtterance = null;
        clearTimeout(speechWatchdog);
        setVoiceStatus('');
      };
      utterance.onerror = event => {
        if (request !== speechRequest || event.error === 'canceled' || event.error === 'interrupted') return;
        activeUtterance = null;
        clearTimeout(speechWatchdog);
        setVoiceStatus('Voice did not play. Tap ▶ Listen to try again.');
        console.warn('QuizNest speech error:', event.error);
      };
      activeUtterance = utterance;
      setVoiceStatus('Preparing voice…');
      // Called directly by Start, Next, Listen or the Voice on button. Some
      // browsers prohibit speech that is not initiated by the player.
      window.speechSynthesis.speak(utterance);
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      speechWatchdog = setTimeout(() => {
        if (request !== speechRequest || !activeUtterance) return;
        // Pending can be stuck forever on devices without an installed voice,
        // so detect missing onstart rather than relying on pending/speaking.
        if (!playbackStarted) {
          setVoiceStatus('Voice has not started. Tap ▶ Listen, and check the device volume.');
        }
      }, 4500);
    } catch (error) {
      console.warn('Speech is not available on this device:', error);
      setVoiceStatus('Speech could not start. Tap ▶ Listen to retry.');
    }
  }
  // Every question is narrated in full: its prompt and all four answer options.
  // The welcome message is added only when starting a new quiz.
  function narrate(question, { welcome = false } = {}) {
    if (!question || !voiceEnabled) return;
    const segments = [];
    if (welcome) segments.push('Welcome to QuizNest. Let’s begin your quiz.');
    segments.push(String(question.prompt || '').trim());
    if (Array.isArray(question.options)) {
      segments.push(...question.options.slice(0, 4)
        .map((answer, index) => `Option ${letters[index]}. ${String(answer).trim()}.`));
    }
    // Keep each question and its four options in one utterance, avoiding
    // dropped speech requests on mobile browsers.
    speakText(segments.join(' '));
  }
  function toggleNarration() {
    if (!speechAvailable) return toast('This browser does not support spoken questions.');
    voiceEnabled = !voiceEnabled;
    try { localStorage.setItem(VOICE_STORAGE_KEY, String(voiceEnabled)); }
    catch { /* Private browsing may block preference storage. */ }
    if (!voiceEnabled) {
      cancelNarration();
      setVoiceStatus('Voice is off.');
    }
    render();
    if (voiceEnabled && state.screen === 'quiz') narrate(getQuestion(currentQuestionId()));
  }

  const state = {
    screen: 'home', categories: [], questions: [], questionById: new Map(), questionsByCategory: new Map(),
    attempt: null, activeAttempt: null, history: [],
    resultFilter: 'all', clock: null, busy: false
  };

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }
  function asNumber(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
  function localDate(iso) {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  }
  function timeDisplay(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function getCategory(id) { return state.categories.find(category => category.id === id); }
  function getQuestion(id) { return state.questionById.get(id); }
  function currentQuestionId() { return state.attempt?.questionIds[state.attempt.currentIndex]; }
  function currentItem() { return state.attempt?.items[currentQuestionId()]; }
  function questionPending(item) { return item && (item.status === 'unanswered' || item.retrying); }
  function categoryQuestions(categoryId) { return state.questionsByCategory.get(categoryId) || []; }
  function totals(attempt) {
    const items = attempt.questionIds.map(id => attempt.items[id]);
    const correct = items.filter(item => item.status === 'correct').length;
    const incorrect = items.filter(item => item.status === 'incorrect').length;
    const timedOut = items.filter(item => item.status === 'timed_out').length;
    const neverAnswered = items.filter(item => item.status === 'unanswered').length;
    return { correct, incorrect, timedOut, neverAnswered, unanswered: timedOut + neverAnswered,
      completed: correct + incorrect + timedOut, total: items.length };
  }
  function statusText(status) {
    return ({ correct: 'Correct', incorrect: 'Incorrect', timed_out: 'Timed out', unanswered: 'Not answered' })[status] || 'Not answered';
  }
  function toast(message) {
    clearTimeout(toastHandle);
    TOAST.textContent = message;
    TOAST.classList.add('visible');
    toastHandle = setTimeout(() => TOAST.classList.remove('visible'), 3400);
  }
  function clearAutoAdvance() { clearTimeout(autoAdvanceHandle); autoAdvanceHandle = null; }
  function focusContent() { window.scrollTo({ top: 0, behavior: 'instant' }); }
  // Only on entering a quiz (not on Next/Previous), put the question in view.
  // The heading and progress above it remain accessible by scrolling up.
  function focusQuestionCard() {
    const card = ROOT.querySelector('.question-card');
    if (card) window.scrollTo({ top: window.scrollY + card.getBoundingClientRect().top - 12, behavior: 'instant' });
  }

  // IndexedDB is preferred. Some browsers restrict it for file:// pages,
  // so local preview can instead save attempt history in localStorage. The
  // bundled 31,000 questions are never duplicated into localStorage.
  function useLocalFallback(reason) {
    console.warn('IndexedDB unavailable; using local attempt storage:', reason);
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_ATTEMPTS_KEY) || '[]');
      fallbackAttempts = new Map(Array.isArray(saved) ? saved.filter(x => x && x.id).map(x => [x.id, x]) : []);
    } catch (error) { console.warn('Stored attempt data unavailable:', error); }
    return { fallback: true };
  }
  function openDatabase() {
    return new Promise(resolve => {
      if (!('indexedDB' in window)) return resolve(useLocalFallback('No indexedDB API'));
      let request;
      try { request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION); }
      catch (error) { return resolve(useLocalFallback(error)); }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('questions')) db.createObjectStore('questions', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('attempts')) db.createObjectStore('attempts', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('events')) {
          const events = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
          events.createIndex('attemptId', 'attemptId', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(useLocalFallback(request.error));
      request.onblocked = () => resolve(useLocalFallback('Another tab blocked IndexedDB'));
    });
  }
  function getAll(storeName) {
    if (database?.fallback) {
      const data = storeName === 'categories' ? BANK.categories
        : storeName === 'questions' ? BANK.questions
        : storeName === 'attempts' ? [...fallbackAttempts.values()] : [];
      return Promise.resolve(data);
    }
    return new Promise((resolve, reject) => {
      const tx = database.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function getRecord(storeName, id) {
    if (database?.fallback) return Promise.resolve(storeName === 'attempts' ? fallbackAttempts.get(id) : undefined);
    return new Promise((resolve, reject) => {
      const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function seedQuestions() {
    if (!BANK || !Array.isArray(BANK.questions) || !Array.isArray(BANK.categories)) {
      throw new Error('The bundled question bank is missing.');
    }
    if (database?.fallback) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(['categories', 'questions'], 'readwrite');
      const categories = tx.objectStore('categories');
      const questions = tx.objectStore('questions');
      for (const category of BANK.categories) categories.put(category);
      for (const question of BANK.questions) questions.put(question);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Question bank import failed.'));
    });
  }
  function writeAttemptRecord(snapshot, event = null) {
    if (database?.fallback) {
      fallbackAttempts.set(snapshot.id, snapshot);
      try {
        localStorage.setItem(LOCAL_ATTEMPTS_KEY, JSON.stringify([...fallbackAttempts.values()]));
        return Promise.resolve();
      } catch (error) { return Promise.reject(new Error('Local storage is blocked or full. Use the hosted site to save progress.')); }
    }
    return new Promise((resolve, reject) => {
      const names = event ? ['attempts', 'events'] : ['attempts'];
      const tx = database.transaction(names, 'readwrite');
      tx.objectStore('attempts').put(snapshot);
      if (event) tx.objectStore('events').add(event);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Failed to save quiz progress.'));
    });
  }
  function persistAttempt(event = null) {
    if (!state.attempt) return Promise.resolve();
    // Snapshot at enqueue time; serialize writes so a timer update cannot overwrite a submitted answer.
    const snapshot = structuredClone(state.attempt);
    writeQueue = writeQueue.catch(() => {}).then(() => writeAttemptRecord(snapshot, event));
    return writeQueue;
  }
  async function reloadHistory() {
    const attempts = await getAll('attempts');
    state.history = attempts.filter(attempt => attempt.completedAt)
      .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
    state.activeAttempt = attempts.filter(attempt => !attempt.completedAt)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] || null;
  }

  function remainingNow() {
    if (!state.clock) return currentItem()?.remainingMs ?? 0;
    return Math.max(0, state.clock.baseMs - (Date.now() - state.clock.startedAt));
  }
  function stopClock() {
    if (!state.clock) return;
    const id = state.clock.questionId;
    const item = state.attempt?.items[id];
    if (item) item.remainingMs = remainingNow();
    clearInterval(state.clock.intervalId);
    state.clock = null;
  }
  async function pauseClock() {
    if (!state.clock) return;
    stopClock();
    await persistAttempt();
  }
  function updateTimerUI() {
    const item = currentItem();
    const ring = document.querySelector('#timer-ring');
    const value = document.querySelector('#timer-value');
    const subtitle = document.querySelector('#timer-subtitle');
    const compact = document.querySelector('#timer-compact');
    if (!ring || !value || !item) return;
    const remaining = questionPending(item) ? remainingNow() : item.remainingMs;
    ring.style.setProperty('--progress', `${Math.min(100, Math.max(0, 100 * remaining / QUESTION_DURATION_MS))}%`);
    ring.classList.toggle('urgent', questionPending(item) && remaining <= 10000);
    ring.classList.toggle('warning', questionPending(item) && remaining > 10000 && remaining <= 20000);
    ring.classList.toggle('paused', !questionPending(item));
    value.textContent = timeDisplay(remaining);
    if (compact) compact.textContent = timeDisplay(remaining);
    subtitle.textContent = questionPending(item) ? 'Time left' : item.status === 'timed_out' ? 'Time expired' : 'Completed';
  }
  function startClock() {
    if (state.clock || state.screen !== 'quiz') return;
    const item = currentItem();
    if (!questionPending(item)) { updateTimerUI(); return; }
    if (item.remainingMs <= 0) { void expireQuestion(); return; }
    state.clock = { questionId: currentQuestionId(), baseMs: item.remainingMs, startedAt: Date.now(), intervalId: null, lastSavedSecond: Math.ceil(item.remainingMs / 1000) };
    const intervalId = setInterval(() => {
      if (!state.clock || state.screen !== 'quiz') return;
      const remaining = remainingNow();
      updateTimerUI();
      const second = Math.ceil(remaining / 1000);
      if (second !== state.clock.lastSavedSecond && remaining > 0) {
        state.clock.lastSavedSecond = second;
        const current = currentItem();
        if (current) current.remainingMs = remaining;
        void persistAttempt().catch(() => toast('Progress could not be saved. Check browser storage permissions.'));
      }
      if (remaining === 0) void expireQuestion();
    }, 125);
    state.clock.intervalId = intervalId;
    updateTimerUI();
  }
  async function expireQuestion() {
    const item = currentItem();
    if (!state.attempt || state.screen !== 'quiz' || !questionPending(item)) return;
    const expiredQuestionId = currentQuestionId();
    cancelNarration();
    const expiredIndex = state.attempt.currentIndex;
    stopClock();
    item.remainingMs = 0;
    item.status = 'timed_out';
    item.selectedIndex = null;
    item.retrying = false;
    item.lastAnsweredAt = new Date().toISOString();
    try {
      await persistAttempt({ attemptId: state.attempt.id, questionId: expiredQuestionId, kind: 'timeout', selectedIndex: null, at: item.lastAnsweredAt });
    } catch (error) { toast('Could not save the timeout result.'); console.error(error); }
    if (state.screen !== 'quiz' || currentQuestionId() !== expiredQuestionId) return;
    render();
    clearAutoAdvance();
    autoAdvanceHandle = setTimeout(() => {
      if (state.screen !== 'quiz' || currentQuestionId() !== expiredQuestionId) return;
      if (expiredIndex < state.attempt.questionIds.length - 1) void navigateToQuestion(expiredIndex + 1);
      else void openReview();
    }, AUTO_ADVANCE_MS);
  }

  function pageHead(label, title, description) {
    return `<div class="eyebrow">${escapeHTML(label)}</div><h1 class="page-title">${escapeHTML(title)}</h1><p class="page-description">${escapeHTML(description)}</p>`;
  }
  function renderHome() {
    const categories = BANK.categories;
    const active = state.activeAttempt;
    const activeCategory = active ? getCategory(active.categoryId) : null;
    ROOT.innerHTML = `
      <div class="hero">
        <div><span class="hero-tag">✦ Your learning space</span><h1>Small quizzes.<br>Big progress.</h1><p>Pick a subject, take on a challenge, and keep getting better. Your learning journey starts here.</p></div>
        <div class="hero-art" aria-hidden="true"><span class="star a">✧</span><div class="disc"><div class="disc-inner">?</div></div><span class="star b">✦</span></div>
      </div>
      <div class="stat-strip" aria-label="Learning overview">
        <div class="stat"><span class="stat-icon">▦</span><div><strong class="stat-number">${categories.length}</strong><span class="stat-label">Categories</span></div></div>
        <div class="stat"><span class="stat-icon">☑</span><div><strong class="stat-number">${BANK.questions.length.toLocaleString()}</strong><span class="stat-label">Questions</span></div></div>
        <div class="stat"><span class="stat-icon">◷</span><div><strong class="stat-number">${state.history.length}</strong><span class="stat-label">Completed quizzes</span></div></div>
      </div>
      ${active && activeCategory ? `<div class="resume-banner"><div><strong>Continue your ${escapeHTML(activeCategory.title)} quiz</strong><p>Question ${active.currentIndex + 1} of ${active.questionIds.length} · Your unfinished progress is saved.</p></div><button class="btn small" data-action="resume" data-id="${escapeHTML(active.id)}">Resume quiz →</button></div>` : ''}
      <div class="section-header"><div><h2 class="section-title">Explore categories</h2><p class="section-subtitle">Choose a topic — questions shuffle with each new test</p></div><span class="tiny-label">${categories.length} topics available</span></div>
      <div class="category-grid">${categories.map(category => {
        const count = categoryQuestions(category.id).length;
        const partCount = Math.floor(count / PART_SIZE);
        const parts = Array.from({ length: partCount }, (_, i) => `<button type="button" class="btn secondary small" data-action="start" data-category="${category.id}" data-part="${i + 1}" aria-label="${escapeHTML(category.title)}, Part ${i + 1}, questions ${i * PART_SIZE + 1} to ${(i + 1) * PART_SIZE}">Part ${i + 1}</button>`).join('');
        return `<article class="category-card" style="--category-bg:${escapeHTML(category.color)}15"><div class="category-head"><span class="category-icon" aria-hidden="true">${escapeHTML(category.icon)}</span><span class="category-count">${count.toLocaleString()} questions</span></div><h3>${escapeHTML(category.title)}</h3><p>${escapeHTML(category.description)}</p>${partCount ? `<details class="category-footer"><summary>Choose a part (${partCount} × ${PART_SIZE} questions)</summary><div class="part-buttons">${parts}</div></details>` : ''}</article>`;
      }).join('')}</div>`;
  }

  function answerOptions(question, item) {
    const pending = questionPending(item);
    return question.options.map((answer, index) => {
      const isCorrect = index === question.correct_index;
      const isSelectedWrong = index === item.selectedIndex && !isCorrect && !pending;
      const showCorrect = isCorrect && !pending;
      const className = showCorrect ? 'correct' : isSelectedWrong ? 'wrong' : '';
      return `<button type="button" class="option ${pending ? '' : 'locked'} ${className}" data-action="answer" data-choice="${index}" ${pending ? '' : 'disabled'}>
        <span class="option-key">${letters[index]}</span><span class="option-copy">${escapeHTML(answer)}</span>
        ${showCorrect ? '<span class="option-mark" aria-label="Correct answer">✓</span>' : isSelectedWrong ? '<span class="option-mark" aria-label="Your incorrect answer">×</span>' : ''}
      </button>`;
    }).join('');
  }
  function feedbackHTML(question, item) {
    if (questionPending(item) || item.status === 'unanswered') return '';
    const name = item.status === 'correct' ? 'success' : item.status === 'incorrect' ? 'incorrect' : 'timeout';
    const title = item.status === 'correct' ? '✓ That’s correct!' : item.status === 'incorrect' ? 'Not quite — keep learning!' : '◷ Time is up!';
    return `<div class="feedback ${name}" role="status"><strong>${title}</strong><p>Correct answer: <strong>${letters[question.correct_index]}. ${escapeHTML(question.options[question.correct_index])}</strong></p><p>${escapeHTML(question.explanation)}</p>${item.status === 'timed_out' ? '<p><strong>Moving to the next question…</strong></p>' : ''}</div>`;
  }
  function navigationHTML() {
    const attempt = state.attempt;
    const t = totals(attempt);
    return `<div class="navigator-card"><div class="navigator-header"><strong>Question navigator</strong><span>${t.completed}/${t.total} done</span></div>
      <div class="question-numbers" aria-label="Jump to a question">${attempt.questionIds.map((id, index) => {
        const item = attempt.items[id];
        const status = item.retrying ? 'retrying' : item.status;
        return `<button type="button" class="number-btn ${status} ${index === attempt.currentIndex ? 'current' : ''}" data-action="go-question" data-index="${index}" aria-label="Question ${index + 1}: ${item.retrying ? 'reattempt in progress' : statusText(item.status)}" ${index === attempt.currentIndex ? 'aria-current="step"' : ''}>${index + 1}</button>`;
      }).join('')}</div><div class="legend"><span><i class="correct-dot"></i>Correct</span><span><i class="wrong-dot"></i>Incorrect</span><span><i class="skipped-dot"></i>Timed out</span><span><i class="pending-dot"></i>Pending</span></div>
      <button class="btn secondary small navigator-finish" data-action="review">Review &amp; finish →</button></div>`;
  }
  // Show the full answer note below Previous/Next without its own scrollbar.
  // For unusually long explanations, normal page scrolling remains available.
  function renderQuiz() {
    // Rebuilding the question DOM must not jump the user back to the page header.
    // Keep the viewport (and question body's own scroll on answer/retry) stable.
    const previousCard = ROOT.querySelector('.question-card');
    const previousWindowY = previousCard ? window.scrollY : null;
    const previousQuestionId = previousCard?.dataset.questionId;
    const previousBodyY = previousCard?.querySelector('.question-body')?.scrollTop ?? 0;
    const attempt = state.attempt;
    const category = getCategory(attempt.categoryId);
    const id = currentQuestionId();
    const question = getQuestion(id);
    const item = currentItem();
    const index = attempt.currentIndex;
    const count = attempt.questionIds.length;
    const pending = questionPending(item);
    const t = totals(attempt);
    const feedback = feedbackHTML(question, item);
    ROOT.innerHTML = `
      <button class="back-button" data-action="home">← Back to categories</button>
      <div class="quiz-top"><div class="quiz-heading"><div class="eyebrow">QUIZ IN PROGRESS</div><h1>${escapeHTML(category.title)} Quiz${attempt.part ? ` · Part ${attempt.part}` : ''}</h1><p>Take your time, think it through, and do your best.</p></div><div class="quiz-top-actions">
        ${speechAvailable ? `<button type="button" class="btn ghost small voice-control" data-action="toggle-voice" aria-pressed="${voiceEnabled}" title="${voiceEnabled ? 'Mute the quiz voice' : 'Enable the quiz voice'}">${voiceEnabled ? '🔊 Voice on' : '🔇 Voice off'}</button><button type="button" class="btn ghost small voice-control" data-action="replay-voice" ${voiceEnabled ? '' : 'disabled'} title="Play the question and all four options">▶ Listen</button>` : ''}
        <button class="btn ghost small" data-action="review">Finish quiz</button></div></div>
      <div class="progress-row"><span>Question ${index + 1} of ${count}</span><span>${t.completed} completed · ${Math.round(t.completed * 100 / count)}%</span></div><div class="progress-track"><div class="progress-fill" style="width:${t.completed * 100 / count}%"></div></div>
      <div class="quiz-grid"><div class="quiz-primary"><section class="question-card" data-question-id="${id}" aria-label="Question ${index + 1}">
        <div class="question-body">
        <div class="question-header"><span class="question-index">QUESTION ${String(index + 1).padStart(2, '0')}</span><span class="question-type">☷ &nbsp; Multiple choice · 1 correct answer</span><span class="question-compact-time" aria-label="Time remaining">◷ <strong id="timer-compact">${timeDisplay(item.remainingMs)}</strong></span></div>
        ${speechAvailable ? `<div class="question-voice-row"><button type="button" class="btn ghost small" data-action="replay-voice" ${voiceEnabled ? '' : 'disabled'} title="Hear the question and all four options again">▶ Listen</button><span id="voice-status" class="voice-status" role="status" ${voiceStatusMessage ? '' : 'hidden'}>${escapeHTML(voiceStatusMessage)}</span></div>` : ''}
        <h2 class="question-prompt">${escapeHTML(question.prompt)}</h2>
        ${item.retrying ? '<div class="retry-note">↻ Reattempt in progress. Your previous result is kept until you submit again.</div>' : ''}
        <p class="answer-guidance">${pending ? 'Select the best answer from the options below.' : 'Review the answer or reattempt this question.'}</p>
        <div class="options-grid">${answerOptions(question, item)}</div>
        </div>
        <div class="question-actions"><div>${!pending ? `<button class="btn ghost small" data-action="retry">↻ Reattempt</button>` : ''}</div><div class="question-action-right">
          <button class="btn secondary" data-action="go-question" data-index="${index - 1}" ${index === 0 ? 'disabled' : ''}>← Previous</button>
          ${index < count - 1 ? `<button class="btn" data-action="go-question" data-index="${index + 1}">Next →</button>` : `<button class="btn" data-action="review">Review →</button>`}
        </div></div>
        <div class="quiz-feedback ${feedback ? 'has-answer' : 'pending-answer'}" aria-label="Answer explanation">
          ${feedback || '<p class="quiz-feedback-placeholder">The correct answer and explanation will appear here after you answer.</p>'}
        </div>
      </section></div><aside class="quiz-side"><div class="timer-card"><div class="timer-ring" id="timer-ring"><div class="timer-inner"><strong class="timer-value" id="timer-value">${timeDisplay(item.remainingMs)}</strong><span class="timer-subtitle" id="timer-subtitle">Time left</span></div></div><div class="timer-footer">${pending ? 'Stay focused — you’ve got this!' : 'You can review or retry.'}</div></div>${navigationHTML()}</aside></div>`;
    // Keep the same page position when changing, answering, or retrying a question.
    // This keeps changing questions from jumping to the top of the page.
    if (previousWindowY !== null) {
      if (String(previousQuestionId) === String(id)) {
        const body = ROOT.querySelector('.question-body');
        if (body) body.scrollTop = previousBodyY;
      }
      window.scrollTo({ top: previousWindowY, behavior: 'instant' });
    }
    startClock();
    updateTimerUI();
  }

  function renderReview() {
    const a = state.attempt;
    const t = totals(a);
    const unattempted = a.questionIds.map((id, index) => ({ id, index })).filter(({ id }) => a.items[id].status === 'unanswered');
    ROOT.innerHTML = `<button class="back-button" data-action="go-question" data-index="${a.currentIndex}">← Back to quiz</button>
      <div style="margin-top:22px">${pageHead('Almost there', 'Review your quiz', 'Go back to any question, improve an answer, or finish and save your result.')}</div>
      <div class="overview-grid"><div class="overview-item correct"><strong>${t.correct}</strong><small>Correct answers</small></div><div class="overview-item incorrect"><strong>${t.incorrect}</strong><small>Incorrect answers</small></div><div class="overview-item unanswered"><strong>${t.unanswered}</strong><small>Unanswered / timed out</small></div></div>
      <section class="review-card"><h2>${unattempted.length ? `${unattempted.length} question${unattempted.length === 1 ? '' : 's'} still waiting` : 'All questions have been visited!'}</h2>
      <p>${unattempted.length ? 'You can still attempt unanswered questions before you finish. Questions that timed out can also be reattempted from the question navigator.' : 'You can revisit any question and reattempt it. Only your latest submitted answer is used for the final score.'}</p>
      <div class="review-list">${a.questionIds.map((id, index) => {
        const item = a.items[id]; const status = item.retrying ? 'Retry in progress' : statusText(item.status);
        return `<button data-action="go-question" data-index="${index}" title="${escapeHTML(status)}">${index + 1} · ${escapeHTML(status)}</button>`;
      }).join('')}</div>
      <div class="review-bottom"><button class="btn secondary" data-action="go-question" data-index="${a.currentIndex}">← Continue reviewing</button><button class="btn" data-action="finish-confirm">Finish &amp; save results →</button></div></section>`;
  }

  function renderHistory() {
    ROOT.innerHTML = `${pageHead('Your progress', 'Attempt history', 'All completed quizzes and their scores, stored privately on this device.')}
      ${state.history.length ? `<div class="history-list">${state.history.map(attempt => {
        const category = getCategory(attempt.categoryId);
        const t = totals(attempt);
        const percent = t.total ? Math.round(t.correct * 100 / t.total) : 0;
        return `<article class="history-card"><div class="history-left"><div class="history-icon">${escapeHTML(category?.icon || '📝')}</div><div class="history-info"><h3>${escapeHTML(category?.title || 'Quiz')} Quiz</h3><p>◷ ${escapeHTML(localDate(attempt.completedAt))} · ${t.total} questions</p></div></div><div><strong class="history-score">${t.correct}/${t.total}<small>${percent}% score</small></strong><button style="margin-top:7px" class="link-button" data-action="view-result" data-id="${escapeHTML(attempt.id)}">View results →</button></div></article>`;
      }).join('')}</div>` : `<div class="empty-card"><span class="empty-icon">✎</span><h3>No quiz attempts yet</h3><p>Complete your first quiz to see your scores and answers here.</p><button class="btn" data-action="home">Explore categories →</button></div>`}`;
  }
  function summaryQuestionHTML(question, item, index) {
    const selected = item.status === 'unanswered' || item.status === 'timed_out' || item.selectedIndex === null
      ? 'No answer submitted' : `${letters[item.selectedIndex]}. ${question.options[item.selectedIndex]}`;
    return `<article class="result-card"><div class="result-card-top"><span class="result-number">QUESTION ${String(index + 1).padStart(2, '0')}</span><span class="status ${item.status}">${statusText(item.status)}</span></div>
      <h3 class="result-question">${escapeHTML(question.prompt)}</h3><p class="result-answer">Your answer: <strong>${escapeHTML(selected)}</strong></p>
      <p class="result-answer">Correct answer: <strong class="right">${letters[question.correct_index]}. ${escapeHTML(question.options[question.correct_index])}</strong></p>
      <p class="explanation">${escapeHTML(question.explanation)}</p></article>`;
  }
  function renderResults() {
    const a = state.attempt;
    const category = getCategory(a.categoryId);
    const t = totals(a);
    const percent = t.total ? Math.round(t.correct * 100 / t.total) : 0;
    const subtitle = percent >= 80 ? 'Excellent work! Keep the momentum going.' : percent >= 50 ? 'Great effort! Every attempt helps you learn.' : 'Keep practicing. Progress comes with every try.';
    const filters = [['all', 'All questions'], ['correct', 'Correct'], ['incorrect', 'Incorrect'], ['unanswered', 'Unanswered']];
    const filteredQuestions = a.questionIds.map((id, index) => ({ id, index })).filter(({ id }) => {
      const status = a.items[id].status;
      return state.resultFilter === 'all' || status === state.resultFilter || (state.resultFilter === 'unanswered' && (status === 'unanswered' || status === 'timed_out'));
    });
    ROOT.innerHTML = `<button class="back-button" data-action="history">← Back to history</button>
      <div class="result-hero"><div><span class="hero-tag">QUIZ COMPLETE</span><h1>Your results are in! ✦</h1><p>${escapeHTML(category?.title || 'Quiz')} · ${escapeHTML(localDate(a.completedAt))}</p><p style="margin-top:10px">${escapeHTML(subtitle)}</p></div><div class="result-score"><div><strong>${percent}%</strong><span>Overall score</span></div></div></div>
      <div class="overview-grid"><div class="overview-item correct"><strong>${t.correct}</strong><small>Correct</small></div><div class="overview-item incorrect"><strong>${t.incorrect}</strong><small>Incorrect</small></div><div class="overview-item unanswered"><strong>${t.unanswered}</strong><small>Unanswered / timed out</small></div></div>
      <div class="result-toolbar"><h2 class="section-title">Answer breakdown</h2><div class="filter-buttons" role="group" aria-label="Filter quiz results">${filters.map(([value, label]) => `<button data-action="filter" data-filter="${value}" class="${state.resultFilter === value ? 'active' : ''}" aria-pressed="${state.resultFilter === value}">${label}</button>`).join('')}</div></div>
      <div class="result-list">${filteredQuestions.length ? filteredQuestions.map(({ id, index }) => summaryQuestionHTML(getQuestion(id), a.items[id], index)).join('') : `<div class="empty-card" style="margin:0"><p>No questions match this filter.</p></div>`}</div>
      <div class="result-buttons"><button class="btn" data-action="start" data-category="${a.categoryId}" data-limit="${a.questionIds.length}" data-part="${a.part || 0}">↻ Try again</button><button class="btn secondary" data-action="history">View attempt history</button><button class="btn ghost" data-action="home">Explore categories</button></div>`;
  }
  function updateNav() {
    const history = state.screen === 'history' || state.screen === 'results';
    const items = [['nav-home', !history], ['nav-history', history], ['mobile-home', !history], ['mobile-history', history]];
    for (const [id, selected] of items) {
      const element = document.getElementById(id);
      if (element) { element.classList.toggle('active', selected); element.setAttribute('aria-current', selected ? 'page' : 'false'); }
    }
  }
  function render() {
    updateNav();
    if (state.screen === 'home') renderHome();
    else if (state.screen === 'quiz') renderQuiz();
    else if (state.screen === 'review') renderReview();
    else if (state.screen === 'history') renderHistory();
    else if (state.screen === 'results') renderResults();
  }
  async function goHome() {
    cancelNarration(); clearAutoAdvance(); await pauseClock(); state.screen = 'home'; await reloadHistory(); render(); focusContent();
  }
  async function goHistory() {
    cancelNarration(); clearAutoAdvance(); await pauseClock(); state.screen = 'history'; await reloadHistory(); render(); focusContent();
  }
  async function startQuiz(categoryId, limit = 0, part = 0) {
    const category = getCategory(categoryId);
    if (!category) return toast('Category not found.');
    const allQuestions = part ? categoryQuestions(category.id) : state.questions.filter(question => question.category_id === category.id);
    if (!allQuestions.length) return toast('This category has no questions yet.');
    // Keep the same 50 questions in a numbered part, but shuffle their order
    // whenever a NEW attempt begins. This includes Try again and full tests.
    // The order is saved in attempt.questionIds, so resuming, navigation and
    // reattempting individual questions never reshuffle an in-progress test.
    let questions = part > 0
      ? allQuestions.slice((part - 1) * PART_SIZE, part * PART_SIZE)
      : allQuestions.slice();
    if (part > 0 && (!Number.isInteger(part) || questions.length !== PART_SIZE)) {
      return toast('That quiz part is not available.');
    }
    // Fisher–Yates gives each question an equal chance at each position.
    for (let i = questions.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [questions[i], questions[j]] = [questions[j], questions[i]];
    }
    if (part === 0 && limit > 0) questions.length = Math.min(limit, questions.length);
    // For an immediate repeat with the same set, never show an identical order
    // simply because the random shuffle happened to return the same permutation.
    const previousIds = state.attempt?.questionIds;
    if (questions.length > 1 && previousIds?.length === questions.length &&
        questions.every((question, index) => question.id === previousIds[index])) {
      [questions[0], questions[1]] = [questions[1], questions[0]];
    }
    // Start speaking from the user's Start/Try again click, before the first
    // asynchronous database write (required by some mobile browsers).
    narrate(questions[0], { welcome: true });
    clearAutoAdvance(); await pauseClock();
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const items = {};
    for (const question of questions) {
      items[question.id] = { status: 'unanswered', selectedIndex: null, remainingMs: QUESTION_DURATION_MS, retries: 0, retrying: false, lastAnsweredAt: null };
    }
    state.attempt = { id, categoryId, part, startedAt: new Date().toISOString(), completedAt: null, currentIndex: 0, questionIds: questions.map(question => question.id), items };
    await persistAttempt();
    state.resultFilter = 'all'; state.screen = 'quiz'; render(); focusQuestionCard();
  }
  async function resumeQuiz(id) {
    clearAutoAdvance(); await pauseClock();
    const attempt = await getRecord('attempts', id);
    if (!attempt || attempt.completedAt) return toast('This quiz is no longer available to resume.');
    state.attempt = attempt; state.screen = 'quiz'; render(); focusQuestionCard();
  }
  async function navigateToQuestion(index) {
    if (!state.attempt || index < 0 || index >= state.attempt.questionIds.length || state.attempt.completedAt) return;
    // Read each new question and all four options on Next, Previous or an index jump.
    narrate(getQuestion(state.attempt.questionIds[index]));
    const alreadyInQuiz = state.screen === 'quiz';
    clearAutoAdvance(); await pauseClock();
    state.attempt.currentIndex = index;
    state.screen = 'quiz'; await persistAttempt(); render();
    if (!alreadyInQuiz) focusQuestionCard();
  }
  async function answer(choice) {
    const a = state.attempt; if (!a || a.completedAt || state.screen !== 'quiz') return;
    const questionId = currentQuestionId();
    const question = getQuestion(questionId);
    const item = currentItem();
    if (!questionPending(item) || choice < 0 || choice >= question.options.length) return;
    if (remainingNow() <= 0) { await expireQuestion(); return; }
    cancelNarration(); clearAutoAdvance(); stopClock();
    item.status = choice === question.correct_index ? 'correct' : 'incorrect';
    item.selectedIndex = choice;
    item.retrying = false;
    item.remainingMs = 0;
    item.lastAnsweredAt = new Date().toISOString();
    await persistAttempt({ attemptId: a.id, questionId, kind: 'answer', selectedIndex: choice, at: item.lastAnsweredAt });
    render();
  }
  async function retryQuestion() {
    const item = currentItem();
    if (!state.attempt || state.attempt.completedAt || !item || questionPending(item)) return;
    clearAutoAdvance(); stopClock();
    item.retrying = true;
    item.remainingMs = QUESTION_DURATION_MS;
    item.retries += 1;
    await persistAttempt(); render();
  }
  async function openReview() {
    if (!state.attempt || state.attempt.completedAt) return;
    cancelNarration(); clearAutoAdvance(); await pauseClock(); state.screen = 'review'; render(); focusContent();
  }
  function showFinishModal() {
    if (!state.attempt || state.attempt.completedAt) return;
    cancelNarration();
    const t = totals(state.attempt);
    MODAL_ROOT.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="finish-title">
      <h2 id="finish-title">Finish this quiz?</h2><p>Your results will be saved to local attempt history. You currently have <strong>${t.correct} correct</strong>, <strong>${t.incorrect} incorrect</strong>, and <strong>${t.unanswered} unanswered or timed-out</strong> questions. Any unfinished reattempt keeps its previous result.</p>
      <div class="modal-actions"><button class="btn secondary" data-action="close-modal">Keep reviewing</button><button class="btn" data-action="finish">Finish &amp; save</button></div></div>`;
    const focusTarget = MODAL_ROOT.querySelector('[data-action="close-modal"]');
    focusTarget?.focus();
  }
  function closeModal() { MODAL_ROOT.innerHTML = ''; }
  async function finishQuiz() {
    cancelNarration();
    const a = state.attempt;
    if (!a || a.completedAt) return;
    closeModal(); clearAutoAdvance(); await pauseClock();
    const t = totals(a);
    a.completedAt = new Date().toISOString();
    a.score = t.correct;
    a.total = t.total;
    await persistAttempt();
    await reloadHistory(); state.resultFilter = 'all'; state.screen = 'results'; render(); focusContent();
  }
  async function viewResult(id) {
    cancelNarration(); clearAutoAdvance(); await pauseClock();
    const attempt = await getRecord('attempts', id);
    if (!attempt || !attempt.completedAt) return toast('Saved attempt not found.');
    state.attempt = attempt; state.resultFilter = 'all'; state.screen = 'results'; render(); focusContent();
  }

  async function dispatchAction(action, button) {
    const categoryId = asNumber(button.dataset.category);
    const index = asNumber(button.dataset.index, -1);
    switch (action) {
      case 'home': return goHome();
      case 'history': return goHistory();
      case 'start': return startQuiz(categoryId, asNumber(button.dataset.limit, 0), asNumber(button.dataset.part, 0));
      case 'resume': {
        const active = state.activeAttempt;
        if (active?.id === button.dataset.id) narrate(getQuestion(active.questionIds[active.currentIndex]));
        return resumeQuiz(button.dataset.id);
      }
      case 'toggle-voice': return toggleNarration();
      case 'replay-voice': return narrate(getQuestion(currentQuestionId()));
      case 'go-question': return navigateToQuestion(index);
      case 'answer': return answer(asNumber(button.dataset.choice, -1));
      case 'retry': return retryQuestion();
      case 'review': return openReview();
      case 'finish-confirm': return showFinishModal();
      case 'close-modal': return closeModal();
      case 'finish': return finishQuiz();
      case 'view-result': return viewResult(button.dataset.id);
      case 'filter': state.resultFilter = button.dataset.filter; render(); return;
      default: return;
    }
  }

  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    if (!button || button.disabled || state.busy) return;
    event.preventDefault();
    state.busy = true;
    try { await dispatchAction(button.dataset.action, button); }
    catch (error) { console.error(error); toast(`Something went wrong: ${error.message || 'Please try again.'}`); }
    finally { state.busy = false; }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && MODAL_ROOT.innerHTML) closeModal();
  });
  if (androidVoice) {
    window.quizNestAndroidBack = () => {
      if (MODAL_ROOT.firstChild) closeModal();
      else if (state.busy) return true;
      else if (state.screen !== 'home') document.querySelector('#nav-home').click();
      else return false;
      return true;
    };
  }
  document.addEventListener('visibilitychange', () => {
    // The question clock pauses while the website is hidden and resumes with its saved time.
    if (document.hidden) { cancelNarration(); void pauseClock(); }
    else if (state.screen === 'quiz' && !state.clock) startClock();
  });
  window.addEventListener('pagehide', () => { cancelNarration(); stopClock(); void persistAttempt(); });

  async function boot() {
    try {
      database = await openDatabase();
      await seedQuestions();
      state.categories = (await getAll('categories')).sort((a, b) => a.id - b.id);
      state.questions = (await getAll('questions')).sort((a, b) => a.id - b.id);
      state.questionById = new Map(state.questions.map(question => [question.id, question]));
      // Old imported records remain available to history without altering the fixed part boundaries.
      for (const question of BANK.questions) {
        if (!state.questionsByCategory.has(question.category_id)) state.questionsByCategory.set(question.category_id, []);
        state.questionsByCategory.get(question.category_id).push(question);
      }
      await reloadHistory();
      render();
      if ('serviceWorker' in navigator && location.protocol !== 'file:' && location.hostname !== 'appassets.androidplatform.net') {
        navigator.serviceWorker.register('./service-worker.js').catch(error => console.warn('Offline installation not available:', error));
      }
    } catch (error) {
      console.error(error);
      ROOT.innerHTML = `<div class="fatal"><h2>Unable to open local quiz storage</h2><p>${escapeHTML(error.message)}</p><p>Try a modern browser with IndexedDB enabled. If you opened a local file and storage is blocked, run this website through a local web server instead.</p></div>`;
    }
  }
  void boot();
})();
