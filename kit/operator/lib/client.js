window.__ModuleLoader__.load({
  id: '@local/dsh-voice-operator',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } = React;

    const NS = 'voiceOperator';
    const TAB_ID = '@local/dsh-voice-operator/operator-tab';
    const TAB_KIND = 'voice-operator';
    const HUD_MODE_KEY = 'dsh-voice-operator.hudMode';
    // Журнал статусов — диагностика, а не штатный элемент HUD. Включается
    // только осознанно из консоли/отладки и по умолчанию скрыт.
    const DEBUG_STATUS_LOG_KEY = 'dsh-voice-operator.debugStatusLog';
    const debugStatusLogStore = {
      value: (() => { try { return localStorage.getItem(DEBUG_STATUS_LOG_KEY) === '1'; } catch { return false; } })(),
      listeners: new Set(),
      set(next) {
        const v = next === true;
        if (v === this.value) return;
        this.value = v;
        try { if (v) localStorage.setItem(DEBUG_STATUS_LOG_KEY, '1'); else localStorage.removeItem(DEBUG_STATUS_LOG_KEY); } catch { /* optional */ }
        for (const fn of this.listeners) { try { fn(v); } catch { /* ignore */ } }
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    };
    function useDebugStatusLog() {
      const [enabled, setEnabled] = useState(debugStatusLogStore.value);
      useEffect(() => debugStatusLogStore.subscribe(setEnabled), []);
      return enabled;
    }
    const hudMode = {
      value: (() => { try { const v = localStorage.getItem(HUD_MODE_KEY); return ['expanded', 'compact', 'hidden'].includes(v) ? v : 'expanded'; } catch { return 'expanded'; } })(),
      listeners: new Set(),
      set(next) {
        const v = ['expanded', 'compact', 'hidden'].includes(next) ? next : 'expanded';
        if (v === this.value) return;
        this.value = v;
        try { localStorage.setItem(HUD_MODE_KEY, v); } catch { /* optional */ }
        for (const fn of this.listeners) { try { fn(v); } catch { /* ignore */ } }
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    };
    function useHudMode() {
      const [mode, setMode] = useState(hudMode.value);
      useEffect(() => hudMode.subscribe(setMode), []);
      return mode;
    }
    const TYPING_HOLD_MS = 10000;
    let activeSessionResolver = null;
    let focusTrace = null;
    let latestAutofocusView = { stage: 'init' };
    // После рестарта DSH может завершить собственную восстановительную навигацию
    // уже после ack. Держим цель, пока старт не успокоится; ручной ввод отменяет удержание.
    let focusLeaseToken = 0;
    let lastFocusUserInputAt = 0;
    const focusLeaseState = { token: 0, lastBump: '', lastBumpAt: 0, activeTarget: '', corrections: 0, ticks: 0, lastTickAt: 0, lastSeen: '', lastCleanupAt: 0 };
    function bumpFocusLease(reason) {
      focusLeaseToken += 1;
      focusLeaseState.token = focusLeaseToken;
      focusLeaseState.lastBump = String(reason || '');
      focusLeaseState.lastBumpAt = Date.now();
      try { if (typeof focusTrace === 'function') focusTrace('autofocus-lease-token', { reason: focusLeaseState.lastBump, token: focusLeaseToken, activeTarget: focusLeaseState.activeTarget }); } catch { /* diagnostics */ }
      return focusLeaseToken;
    }
    const ownerSessionId = () => { try { return typeof activeSessionResolver === 'function' ? (activeSessionResolver() || '') : ''; } catch { return ''; } };
    const ownerTyping = {
      sessionId: '', at: 0, listeners: new Set(),
      debug: {
        version: 'typing-native-reactive-2-dock-bridge', loadedAt: Date.now(),
        observations: 0, markCount: 0, clearCount: 0, lastMark: null, lastObservation: null, lastError: null,
      },
      mark(sessionId) {
        this.sessionId = String(sessionId || '');
        this.at = Date.now();
        this.debug.markCount += 1;
        this.debug.lastMark = { at: this.at, sessionId: this.sessionId };
        for (const fn of this.listeners) { try { fn(this.at); } catch { /* ignore */ } }
      },
      clear() {
        if (!this.at && !this.sessionId) return;
        this.sessionId = ''; this.at = 0;
        this.debug.clearCount += 1;
        for (const fn of this.listeners) { try { fn(0); } catch { /* ignore */ } }
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    };
    // Тот же алгоритм, что в lib/typing-presence.js (чистые тесты 7/7):
    // реактивный снимок штатного InputShell DSH, без DOM-событий и таймеров опроса.
    function createNativeTypingDetector(holdMs = TYPING_HOLD_MS) {
      let sessionId = '';
      let baselineDraft = '';
      let baselineReady = false;
      let markedAt = 0;
      const editable = new Set(['plain', 'claimed']);
      return {
        observe(state, now = Date.now()) {
          const snapshot = state && typeof state === 'object' ? state : {};
          const sid = String(snapshot.sessionId || '');
          const draft = typeof snapshot.draft === 'string' ? snapshot.draft : '';
          const phase = snapshot.phase === undefined ? 'plain' : String(snapshot.phase || 'plain');
          if (sid !== sessionId) {
            sessionId = sid; baselineDraft = draft; baselineReady = true; markedAt = 0;
            return { active: false, markedAt: 0, typedNow: false, reason: 'session-baseline' };
          }
          if (!baselineReady) {
            baselineDraft = draft; baselineReady = true;
            return { active: false, markedAt: 0, typedNow: false, reason: 'baseline' };
          }
          const previousLength = baselineDraft.length;
          const grew = draft.length > previousLength;
          baselineDraft = draft;
          let typedNow = false;
          let reason = 'unchanged';
          const nowMs = Number(now) || Date.now();
          if (!editable.has(phase)) {
            markedAt = 0; reason = 'not-editable';
          } else if (grew) {
            markedAt = nowMs; typedNow = true; reason = 'insert';
          } else if (draft.length < previousLength) {
            reason = markedAt && nowMs >= markedAt && nowMs - markedAt < holdMs ? 'deleted' : 'deleted-idle';
          }
          const active = markedAt > 0 && nowMs >= markedAt && nowMs - markedAt < holdMs;
          return { active, markedAt, typedNow, reason };
        },
      };
    }
    // Мост из дерева разговора: ComposerDock получает штатный useInput и
    // публикует его реактивный снимок для глобального HUD и sidebar-слота.
    const nativeInputStore = {
      value: undefined, hookSeen: false, updates: 0, listeners: new Set(),
      set(value) {
        if (value === this.value) return;
        this.value = value;
        for (const fn of this.listeners) { try { fn(); } catch { /* ignore */ } }
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    };
    const getNativeInputSnapshot = () => nativeInputStore.value;
    const subscribeNativeInput = (listener) => nativeInputStore.subscribe(listener);
    function useNativeInputSnapshot() {
      return useSyncExternalStore(subscribeNativeInput, getNativeInputSnapshot, getNativeInputSnapshot);
    }
    const operatorPresenceStore = {
      value: { restart: null, inbox: null }, listeners: new Set(),
      set(raw) {
        const next = { restart: raw?.restart || null, inbox: raw?.inbox || null, compaction: raw?.compaction || null };
        if (JSON.stringify(next) === JSON.stringify(this.value)) return;
        this.value = next;
        for (const fn of this.listeners) { try { fn(); } catch { /* ignore */ } }
      },
    };
    const getOperatorPresence = () => operatorPresenceStore.value;
    const subscribeOperatorPresence = (listener) => operatorPresenceStore.subscribe(listener);
    function formatStatusLogTime(at) {
      const date = new Date(Number(at));
      if (!Number.isFinite(date.getTime())) return '--:--:--';
      const pad = (value) => String(value).padStart(2, '0');
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    }
    function operatorPresenceFor(sessionId, presence = operatorPresenceStore.value) {
      if (!presence) return null;
      if (presence.compaction && Array.isArray(presence.compaction.sessionIds) && presence.compaction.sessionIds.includes(sessionId)) {
        return { tone: 'compacting', label: presence.compaction.label || 'Компактирование…' };
      }
      if (presence.inbox && Array.isArray(presence.inbox.sessionIds) && presence.inbox.sessionIds.includes(sessionId)) {
        return { tone: 'inbox', label: presence.inbox.label || 'Отработка инбокса' };
      }
      if (presence.restart && presence.restart.sessionId === sessionId) {
        return { tone: 'restart', label: presence.restart.label || 'Ждёт рестарта' };
      }
      return null;
    }
    /**
     * Операторский статус поверх нативного. Компактирование показываем всегда,
     * даже когда DSH уже отдаёт running (автосжатие идёт внутри хода); ручной
     * /compact при этом имеет нативный idle и тоже попадает сюда. Остальные
     * подписи, как и раньше, видны только поверх нейтрального статуса.
     */
    function operatorCustomViewFor(item, nativeView, presence, typingHere) {
      const presenceView = operatorPresenceFor(item.sessionId, presence);
      const compactingHere = !!(presenceView && presenceView.tone === 'compacting');
      const customAllowed = compactingHere || (nativeView
        ? nativeView.tone === ''
        : !item.active && !/ошибк|прерван|ждёт|ожида|требует проверки|работает|выполняется|результат|готов|done/i.test(String(item.status || '')) && !item.unread);
      if (!customAllowed) return null;
      if (compactingHere) return presenceView;
      return typingHere ? { tone: 'typing', label: 'Печать…' } : presenceView;
    }
    // Централизованный снимок отображаемого статуса для строк левой панели:
    // одна публикация из HUD, без таймеров и подписок на каждую сессию.
    const rowStatusStore = {
      views: {}, listeners: new Set(),
      set(next) {
        const keysA = Object.keys(this.views); const keysB = Object.keys(next);
        const same = keysA.length === keysB.length && keysA.every((key) => this.views[key] === next[key]);
        if (same) return;
        this.views = next;
        for (const fn of this.listeners) { try { fn(); } catch { /* ignore */ } }
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    };
    const subscribeRowStatus = (listener) => rowStatusStore.subscribe(listener);
    function useRowStatusView(sessionId) {
      const read = () => rowStatusStore.views[sessionId] || '';
      return useSyncExternalStore(subscribeRowStatus, read, read);
    }
    function useOwnerTyping() {
      const [, refresh] = useState(0);
      useEffect(() => {
        const update = () => refresh((value) => value + 1);
        let timer = null;
        const scheduleExpiry = () => {
          if (timer !== null) clearTimeout(timer);
          timer = null;
          const remaining = ownerTyping.at > 0 ? ownerTyping.at + TYPING_HOLD_MS - Date.now() : 0;
          if (remaining > 0) timer = setTimeout(update, remaining + 30);
        };
        const onTyping = () => { update(); scheduleExpiry(); };
        const stop = ownerTyping.subscribe(onTyping);
        scheduleExpiry();
        return () => { stop(); if (timer !== null) clearTimeout(timer); };
      }, []);
      const active = ownerTyping.at > 0 && Date.now() - ownerTyping.at < TYPING_HOLD_MS;
      return { active, sessionId: ownerTyping.sessionId, at: ownerTyping.at };
    }

    const DICT_RU = {
      title: 'Оператор',
      quota: 'Квота',
      quotaUnavailable: 'Квота: нет данных',
      hudTitle: 'Пульт оператора',
      hudActive: 'Активные',
      hudContext: 'Контекст',
      hudUnread: 'Непрочитанные результаты',
      hudBrand: 'Ганида',
      hudLive: 'активны',
      hudToday: 'Сессии за 12 часов',
      hudStatusLog: 'Логи статусов',
      hudNoSessions: 'За последние 12 часов сессий нет',
      hudCollapse: 'Свернуть пульт',
      hudExpand: 'Развернуть пульт',
      hudHide: 'Скрыть HUD',
      hudShow: 'Показать HUD',
      description: 'Голосовой пульт: бриф, подтверждение, ход исполнителя',
      reset: 'Сбросить задачу',
      send: 'Отправить оператору',
      messagePlaceholder: 'Напишите задачу оператору…',
      confirmPlaceholder: 'подтверждаю / отмена…',
      talk: 'Говорить',
      talkNeedsModel: 'Выберите модель в настройках',
      stopTalk: 'Прекратить',
      stopReading: 'Остановить чтение',
      micSignal: 'Сигнал с микрофона',
      micOff: 'выключен',
      micStarting: 'запуск…',
      micCalibrating: 'настраиваю…',
      micListening: 'слушаю…',
      micSpeech: 'говорите…',
      micTranscribing: 'распознаю…',
      micError: 'ошибка',
      listening: 'Слушаю…',
      transcribing: 'Распознаю…',
      voiceError: 'Голосовой ввод недоступен',
      textMode: 'Текст',
      speechToggle: 'Подробно',
      speechToggleTitle: 'Озвучивать действия исполнителя и промежуточные итоги',
      executor: 'Исполнитель',
      executorNone: 'текущая сессия',
      model: 'Модель',
      brief: 'Бриф',
      briefPending: 'на подтверждении',
      briefApproved: 'подтверждён',
      briefDetails: 'Подробности',
      briefCollapse: 'Свернуть',
      saveDraft: 'Сохранить правку',
      saveSettings: 'Сохранить настройки',
      confirm: 'Подтвердить и запустить',
      cancel: 'Отменить',
      voiceConfirm: 'Голосом',
      voiceConfirmHint: 'Скажите «подтверждаю» или «отмена».',
      approval: 'Нужно подтверждение',
      approvalAllow: 'Разрешить один раз',
      approvalReject: 'Отклонить',
      question: 'Вопрос исполнителя',
      questionOther: 'Свой ответ',
      questionAnswer: 'Ответить',
      owner: 'Вы',
      operatorRole: 'Оператор',
      system: 'Система',
      actionLabel: 'Оператор',
      task: 'Задача',
      settings: 'Настройки',
      settingsTitle: 'Настройки оператора и исполнителя',
      optOperatorModel: 'Модель оператора',
      loadModel: 'Загрузить модель',
      warmVoice: 'Подготовить голос',
      loadingModel: 'Загружаю…',
      cancelLoading: 'Остановить загрузку',
      cancellingLoad: 'Останавливаю загрузку…',
      stopModel: 'Остановить модель',
      unloadingModel: 'Останавливаю…',
      optExecutorSession: 'Сессия исполнителя',
      optExecutorModel: 'Модель исполнителя',
      optEffort: 'Усилие',
      optMode: 'Режим',
      optTaskType: 'Тип задачи',
      optControlMode: 'Контроль',
      optResultDir: 'Папка результата',
      optContextSize: 'Размер контекста',
      optDefaultModel: 'текущая модель',
      optDefaultEffort: 'по умолчанию',
      optReadOnly: 'только чтение',
      optEditAllowed: 'можно править',
      optControlDeterministic: 'детерминированный',
      optControlLocal: 'детерм. + локальный',
      briefMeta: 'Стандартный brief@1 · результат: result.json',
      resultFile: 'Результат',
      emptyTitle: 'Задача не задана',
      emptyHint: 'Нажмите «Говорить» и скажите задачу — хост соберёт стандартный бриф, а после подтверждения передаст его исполнителю и озвучит итог из result.json.',
      recordNotSupported: 'Микрофон недоступен в этом окне',
      'states.idle': 'ожидание',
      'states.drafting': 'формулирую бриф',
      'states.awaiting_owner_confirm': 'жду подтверждения',
      'states.confirmed': 'подтверждено',
      'states.dispatching': 'передаю исполнителю',
      'states.running': 'исполнитель работает',
      'states.waiting': 'жду ответа',
      'states.awaiting_review': 'нужна проверка',
      'states.done': 'готово',
      'states.failed': 'ошибка',
      'states.cancelled': 'отменено',
      'states.interrupted': 'прервано',
    };

    const DICT_EN = {
      title: 'Operator',
      quota: 'Quota',
      quotaUnavailable: 'Quota: no data',
      hudTitle: 'Operator console',
      hudActive: 'Active',
      hudContext: 'Context',
      hudUnread: 'Unread results',
      hudBrand: 'Ganida',
      hudLive: 'active',
      hudToday: 'Sessions · last 12 hours',
      hudStatusLog: 'Status log',
      hudNoSessions: 'No sessions in the last 12 hours',
      hudCollapse: 'Collapse console',
      hudExpand: 'Expand console',
      hudHide: 'Hide HUD',
      hudShow: 'Show HUD',
      description: 'Voice console: brief, confirmation, executor progress',
      reset: 'Reset task',
      send: 'Send to operator',
      messagePlaceholder: 'Type a task for the operator…',
      confirmPlaceholder: 'confirm / cancel…',
      talk: 'Speak',
      talkNeedsModel: 'Load a model in settings',
      stopTalk: 'Stop',
      stopReading: 'Stop reading',
      micSignal: 'Microphone signal',
      micOff: 'off',
      micStarting: 'starting…',
      micCalibrating: 'calibrating…',
      micListening: 'listening…',
      micSpeech: 'speaking…',
      micTranscribing: 'transcribing…',
      micError: 'error',
      listening: 'Listening…',
      transcribing: 'Transcribing…',
      voiceError: 'Voice input is unavailable',
      textMode: 'Text',
      speechToggle: 'Detailed',
      speechToggleTitle: 'Speak executor actions and intermediate progress aloud',
      executor: 'Executor',
      executorNone: 'current session',
      model: 'Model',
      brief: 'Brief',
      briefPending: 'awaiting confirmation',
      briefApproved: 'approved',
      briefDetails: 'Details',
      briefCollapse: 'Collapse',
      saveDraft: 'Save edit',
      confirm: 'Confirm and run',
      cancel: 'Cancel',
      voiceConfirm: 'By voice',
      voiceConfirmHint: 'Say “confirm” or “cancel”.',
      approval: 'Approval required',
      approvalAllow: 'Allow once',
      approvalReject: 'Reject',
      question: 'Executor question',
      questionOther: 'Custom answer',
      questionAnswer: 'Answer',
      owner: 'You',
      operatorRole: 'Operator',
      system: 'System',
      actionLabel: 'Operator',
      task: 'Task',
      settings: 'Settings',
      settingsTitle: 'Operator and executor settings',
      optOperatorModel: 'Operator model',
      loadModel: 'Load model',
      warmVoice: 'Prepare voice',
      loadingModel: 'Loading…',
      cancelLoading: 'Stop loading',
      cancellingLoad: 'Stopping loading…',
      stopModel: 'Stop model',
      unloadingModel: 'Stopping…',
      optExecutorSession: 'Executor session',
      optExecutorModel: 'Executor model',
      optEffort: 'Effort',
      optMode: 'Mode',
      optTaskType: 'Task type',
      optControlMode: 'Control',
      optResultDir: 'Result folder',
      optContextSize: 'Context size',
      optDefaultModel: 'current model',
      optDefaultEffort: 'default',
      optReadOnly: 'read only',
      optEditAllowed: 'edit allowed',
      optControlDeterministic: 'deterministic',
      optControlLocal: 'deterministic + local',
      briefMeta: 'Standard brief@1 · result: result.json',
      resultFile: 'Result',
      emptyTitle: 'No task yet',
      emptyHint: 'Press “Speak” and say the task — the host builds a standard brief, dispatches it after confirmation, and speaks the result.json summary.',
      recordNotSupported: 'Microphone is unavailable in this window',
      'states.idle': 'idle',
      'states.drafting': 'drafting brief',
      'states.awaiting_owner_confirm': 'awaiting confirmation',
      'states.confirmed': 'confirmed',
      'states.dispatching': 'dispatching',
      'states.running': 'executor running',
      'states.waiting': 'waiting for answer',
      'states.awaiting_review': 'needs review',
      'states.done': 'done',
      'states.failed': 'error',
      'states.cancelled': 'cancelled',
      'states.interrupted': 'interrupted',
    };

    function strictCodec(typeSymbol) {
      return Object.freeze({
        mode: 'strict',
        typeSymbol,
        create: () => ({ parse: (value) => value }),
      });
    }
    const RESULT = strictCodec('@local/dsh-voice-operator#VoiceJsonResult');
    const param = (name) => Object.freeze({
      name,
      wire: name,
      source: 'json',
      codec: strictCodec('@local/dsh-voice-operator#VoiceParam/' + name),
    });
    const SOURCE = Object.freeze({ file: 'lib/client.js', line: 1, column: 1 });
    const descriptor = (method, parameters) => Object.freeze({
      id: '@local/dsh-voice-operator#voiceOperator/' + method,
      service: 'voiceOperator',
      namespace: 'voiceOperator',
      method,
      invocation: Object.freeze({ kind: 'direct' }),
      parameters: Object.freeze(parameters || []),
      result: RESULT,
      sourceLocation: SOURCE,
    });
    const VOICE_REMOTE = Object.freeze({
      package: '@local/dsh-voice-operator',
      descriptors: Object.freeze([
        descriptor('snapshot', [param('scopeId')]),
        descriptor('overview', [param('activeSessionId')]),
        descriptor('ownerMessage', [param('text'), param('scopeId')]),
        descriptor('voiceSpeculativeEvent', [param('event')]),
        descriptor('voiceSpeculativeStatus', []),
        descriptor('voiceSpeculativeCancel', [param('reason')]),
        descriptor('transcribe', [param('audioData'), param('mime'), param('language')]),
        descriptor('synthesize', [param('text')]),
        descriptor('ackSpeech', [param('id')]),
        descriptor('interruptSpeech', [param('id'), param('fraction')]),
        descriptor('stopSpeech', []),
        descriptor('updateDraft', [param('briefText'), param('scopeId')]),
        descriptor('confirmBrief', [param('draftId'), param('briefHash'), param('scopeId')]),
        descriptor('cancelTask', [param('reason'), param('scopeId')]),
        descriptor('resetTask', [param('scopeId')]),
        descriptor('answerApproval', [param('id'), param('decision'), param('scopeId')]),
        descriptor('answerQuestion', [param('id'), param('answersJson'), param('scopeId')]),
        descriptor('setExecutorModel', [param('provider'), param('model'), param('reasoningEffort'), param('scopeId')]),
        descriptor('selectExecutor', [param('sessionId'), param('scopeId')]),
        descriptor('updateOptions', [param('optionsJson'), param('scopeId')]),
        descriptor('loadModel', [param('model')]),
        descriptor('cancelLoadModel', []),
        descriptor('modelStatus', [param('model')]),
        descriptor('unloadModel', [param('model')]),
        descriptor('ackUiAction', [param('id')]),
        descriptor('ackResultNotice', [param('scopeId')]),
        descriptor('shutdownVoice', [param('scopeId')]),
        descriptor('ensureLoopback', []),
        descriptor('poll', [param('activeSessionId')]),
        descriptor('clientTrace', [param('entryJson'), param('scopeId')]),
        descriptor('reportNativeStatus', [param('statusJson')]),
        descriptor('ackOpenSession', [param('id')]),
      ]),
    });

    function clientTrace(api, scopeId, event, data = {}) {
      try {
        if (!api || typeof api.clientTrace !== 'function') return;
        Promise.resolve(api.clientTrace(JSON.stringify({ event, ...(data || {}) }), scopeId || '')).catch(() => {});
      } catch { /* logging must not break UI */ }
    }

    function createApi(remote) {
      const unwrap = (result, method) => {
        if (!result || result.ok !== true) {
          const reason = result && result.error ? (result.error.message || result.error.code) : 'ошибка';
          throw new Error('voiceOperator.' + method + ': ' + reason);
        }
        return result.value;
      };
      return {
        snapshot: async (scopeId) => unwrap(await remote.snapshot(scopeId), 'snapshot'),
        overview: async (activeSessionId) => unwrap(await remote.overview(activeSessionId), 'overview'),
        poll: async (activeSessionId) => unwrap(await remote.poll(activeSessionId), 'poll'),
        clientTrace: async (entryJson, scopeId) => { try { await remote.clientTrace(entryJson, scopeId); } catch { /* ignore */ } return { ok: true }; },
        reportNativeStatus: async (statusJson) => unwrap(await remote.reportNativeStatus(statusJson), 'reportNativeStatus'),
        ackOpenSession: async (id) => unwrap(await remote.ackOpenSession(id), 'ackOpenSession'),
        ownerMessage: async (text, scopeId) => unwrap(await remote.ownerMessage(text, scopeId), 'ownerMessage'),
        transcribe: async (audioData, mime, language) => unwrap(await remote.transcribe(audioData, mime, language), 'transcribe'),
        synthesize: async (text) => unwrap(await remote.synthesize(text), 'synthesize'),
        ackSpeech: async (id) => unwrap(await remote.ackSpeech(id), 'ackSpeech'),
        interruptSpeech: async (id, fraction) => unwrap(await remote.interruptSpeech(id, fraction), 'interruptSpeech'),
        stopSpeech: async () => unwrap(await remote.stopSpeech(), 'stopSpeech'),
        updateDraft: async (briefText, scopeId) => unwrap(await remote.updateDraft(briefText, scopeId), 'updateDraft'),
        confirmBrief: async (draftId, briefHash, scopeId) => unwrap(await remote.confirmBrief(draftId, briefHash, scopeId), 'confirmBrief'),
        cancelTask: async (reason, scopeId) => unwrap(await remote.cancelTask(reason, scopeId), 'cancelTask'),
        resetTask: async (scopeId) => unwrap(await remote.resetTask(scopeId), 'resetTask'),
        answerApproval: async (id, decision, scopeId) => unwrap(await remote.answerApproval(id, decision, scopeId), 'answerApproval'),
        answerQuestion: async (id, answersJson, scopeId) => unwrap(await remote.answerQuestion(id, answersJson, scopeId), 'answerQuestion'),
        setExecutorModel: async (provider, model, reasoningEffort, scopeId) => unwrap(await remote.setExecutorModel(provider, model, reasoningEffort, scopeId), 'setExecutorModel'),
        selectExecutor: async (sessionId, scopeId) => unwrap(await remote.selectExecutor(sessionId, scopeId), 'selectExecutor'),
        updateOptions: async (optionsJson, scopeId) => unwrap(await remote.updateOptions(optionsJson, scopeId), 'updateOptions'),
        loadModel: async (model) => unwrap(await remote.loadModel(model), 'loadModel'),
        cancelLoadModel: async () => unwrap(await remote.cancelLoadModel(), 'cancelLoadModel'),
        modelStatus: async (model) => unwrap(await remote.modelStatus(model), 'modelStatus'),
        unloadModel: async (model) => unwrap(await remote.unloadModel(model), 'unloadModel'),
        ackUiAction: async (id) => unwrap(await remote.ackUiAction(id), 'ackUiAction'),
        ackResultNotice: async (scopeId) => unwrap(await remote.ackResultNotice(scopeId), 'ackResultNotice'),
        shutdownVoice: async (scopeId) => unwrap(await remote.shutdownVoice(scopeId), 'shutdownVoice'),
        ensureLoopback: async () => unwrap(await remote.ensureLoopback(), 'ensureLoopback'),
      };
    }

    function scopeApi(api, scopeId) {
      if (!scopeId) return api;
      return {
        ...api,
        snapshot: () => api.snapshot(scopeId),
        ownerMessage: (text) => api.ownerMessage(text, scopeId),
        updateDraft: (briefText) => api.updateDraft(briefText, scopeId),
        confirmBrief: (draftId, briefHash) => api.confirmBrief(draftId, briefHash, scopeId),
        cancelTask: (reason) => api.cancelTask(reason, scopeId),
        resetTask: () => api.resetTask(scopeId),
        answerApproval: (id, decision) => api.answerApproval(id, decision, scopeId),
        answerQuestion: (id, answersJson) => api.answerQuestion(id, answersJson, scopeId),
        setExecutorModel: (provider, model, reasoningEffort) => api.setExecutorModel(provider, model, reasoningEffort, scopeId),
        selectExecutor: (executorId) => api.selectExecutor(executorId, scopeId),
        updateOptions: (optionsJson) => api.updateOptions(optionsJson, scopeId),
        clientTrace: (entryJson, explicitScope) => api.clientTrace(entryJson, explicitScope || scopeId),
        ackResultNotice: () => api.ackResultNotice(scopeId),
        shutdownVoice: () => api.shutdownVoice(scopeId),
      };
    }

    function installStyles() {
      const style = document.createElement('style');
      style.dataset.dshVoiceOperator = '1';
      style.textContent = `
        .dvo-root { display:flex; flex-direction:column; height:100%; min-height:0; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); font-size:13px; line-height:1.45; }
        .dvo-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:10px 14px 4px; flex:none; }
        .dvo-status { display:flex; align-items:center; gap:7px; min-width:0; font-size:12px; color:var(--dsw-alias-label-secondary); }
        .dvo-statusText { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .dvo-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-label-tertiary); flex:none; }
        .dvo-dot.running { background:var(--dsw-alias-state-business-primary); animation:dvo-pulse 1.4s ease-in-out infinite; }
        .dvo-dot.awaiting_owner_confirm, .dvo-dot.dispatching, .dvo-dot.confirmed { background:var(--dsw-alias-state-warn-primary); }
        .dvo-dot.done { background:var(--dsw-alias-state-success-primary); }
        .dvo-dot.failed { background:var(--dsw-alias-state-error-primary); }
        .dvo-dot.recording { background:var(--dsw-alias-state-error-primary); animation:dvo-pulse .9s ease-in-out infinite; }
        @keyframes dvo-pulse { 0%,100% { opacity:1; } 50% { opacity:.35; } }
        @keyframes dvo-slide { 0% { transform:translateX(-120%); } 100% { transform:translateX(320%); } }
        .dvo-headActions { display:flex; align-items:center; gap:2px; flex:none; }
        .dvo-tier { font-size:10px; padding:1px 6px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); }
        .dvo-context { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:0 14px 8px; flex:none; font-size:11px; color:var(--dsw-alias-label-tertiary); }
        .dvo-contextItem { max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .dvo-contextSep { opacity:.5; }
        .dvo-progress { height:2px; flex:none; overflow:hidden; opacity:.9; }
        .dvo-progress > i { display:block; height:100%; width:34%; background:var(--dsw-alias-state-business-primary); animation:dvo-slide 1.2s ease-in-out infinite; }
        .dvo-loadWrap { flex:none; padding:0 14px 8px; }
        .dvo-modelLoad { display:flex; flex-direction:column; gap:7px; padding:10px 11px 9px; border:1px solid var(--dsw-alias-border-l2, rgba(148,163,184,.28)); border-left:3px solid var(--dsw-alias-brand-primary, #4f8cff); border-radius:10px; background:var(--dsw-alias-bg-layer-2, #25272d); color:var(--dsw-alias-label-primary, #f3f4f6); box-shadow:0 4px 14px rgba(0,0,0,.16); }
        .dvo-modelLoad.error { border-color:var(--dsw-alias-state-error-primary, #f87171); }
        .dvo-modelLoad.cancelled { border-left-color:var(--dsw-alias-label-tertiary, #9ca3af); }
        .dvo-modelLoad.done { border-left-color:var(--dsw-alias-state-business-primary, #34d399); }
        .dvo-modelLoadHead { display:flex; justify-content:space-between; align-items:center; gap:8px; min-width:0; }
        .dvo-modelLoadName { flex:1 1 auto; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12.5px; font-weight:650; color:var(--dsw-alias-label-primary, #f3f4f6); }
        .dvo-modelLoadPercent { flex:none; padding:2px 7px; border-radius:999px; background:rgba(79,140,255,.16); color:var(--dsw-alias-brand-primary, #7aa7ff); font-size:12px; font-weight:700; font-variant-numeric:tabular-nums; white-space:nowrap; }
        .dvo-modelLoad.done .dvo-modelLoadPercent { background:rgba(52,211,153,.14); color:var(--dsw-alias-state-business-primary, #34d399); }
        .dvo-modelLoad.error .dvo-modelLoadPercent { background:rgba(248,113,113,.14); color:var(--dsw-alias-state-error-primary, #f87171); }
        .dvo-modelLoadDetail { font-size:11px; line-height:1.4; color:var(--dsw-alias-label-secondary, #b7bcc7); white-space:normal; overflow-wrap:anywhere; }
        .dvo-modelLoadTrack { position:relative; height:8px; border-radius:999px; background:rgba(148,163,184,.22); overflow:hidden; box-shadow:inset 0 0 0 1px rgba(255,255,255,.04); }
        .dvo-modelLoadFill { height:100%; min-width:0; border-radius:999px; background:linear-gradient(90deg, var(--dsw-alias-brand-primary, #3b82f6), var(--dsw-alias-state-business-primary, #38bdf8)); transition:width .35s cubic-bezier(.2,.8,.2,1); }
        .dvo-modelLoadTrack.indeterminate .dvo-modelLoadFill { width:36%; animation:dvoLoadSlide 1.15s ease-in-out infinite; }
        @keyframes dvoLoadSlide { 0% { transform:translateX(-110%); } 100% { transform:translateX(310%); } }
        .dvo-modelLoad.error .dvo-modelLoadFill { background:var(--dsw-alias-state-error-primary, #f87171); }
        .dvo-modelLoad.cancelled .dvo-modelLoadFill { background:var(--dsw-alias-label-tertiary, #9ca3af); }
        .dvo-modelLoadSteps { display:flex; flex-wrap:nowrap; align-items:center; justify-content:space-between; gap:6px; font-size:10.5px; color:var(--dsw-alias-label-tertiary, #8b92a0); white-space:nowrap; overflow-x:auto; overflow-y:hidden; scrollbar-width:none; }
        .dvo-modelLoadSteps::-webkit-scrollbar { display:none; }
        .dvo-modelLoadStep { flex:0 0 auto; white-space:nowrap; }
        .dvo-modelLoadStep.loading { color:var(--dsw-alias-brand-primary, #7aa7ff); font-weight:600; }
        .dvo-modelLoadStep.done { color:var(--dsw-alias-state-business-primary, #34d399); }
        .dvo-modelLoadStep.error { color:var(--dsw-alias-state-error-primary, #f87171); }
        .dvo-pinned { flex:none; display:flex; flex-direction:column; gap:8px; padding:2px 14px 8px; max-height:68%; overflow:auto; }
        .dvo-pinned:empty { display:none; }
        .dvo-feedScroll { flex:1 1 auto; min-height:0; overflow:auto; padding:4px 14px 10px; display:flex; flex-direction:column; }
        .dvo-placeholder { border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; padding:12px; display:flex; flex-direction:column; gap:4px; color:var(--dsw-alias-label-secondary); margin-top:4px; }
        .dvo-placeholderTitle { font-size:12px; font-weight:600; color:var(--dsw-alias-label-primary); }
        .dvo-placeholderHint { font-size:12px; color:var(--dsw-alias-label-tertiary); line-height:1.45; }
        .dvo-card { border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); border-radius:10px; padding:10px; display:flex; flex-direction:column; gap:8px; flex:none; }
        .dvo-card.warn { border-color:var(--dsw-alias-state-warn-primary); }
        .dvo-cardHead { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; font-weight:600; }
        .dvo-cardSub { font-size:11px; font-weight:400; color:var(--dsw-alias-label-tertiary); }
        .dvo-work { white-space:pre-wrap; word-break:break-word; }
        .dvo-taskGoal { white-space:pre-wrap; word-break:break-word; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
        .dvo-taskTitle { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-weight:600; font-size:13px; cursor:pointer; }
        .dvo-briefDetails { max-height:45vh; overflow:auto; white-space:pre-wrap; word-break:break-word; font-size:11.5px; line-height:1.45; color:var(--dsw-alias-label-secondary); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:8px; background:var(--dsw-alias-bg-base); }
        .dvo-root.briefFull .dvo-pinned { flex:1 1 auto; max-height:none; min-height:0; overflow:hidden; }
        .dvo-root.briefFull .dvo-pinned > .dvo-card { flex:1 1 auto; min-height:0; }
        .dvo-root.briefFull .dvo-feedScroll { display:none; }
        .dvo-root.briefFull .dvo-textarea { flex:1 1 auto; min-height:0; height:auto !important; overflow-y:auto !important; }
        .dvo-root.briefFull .dvo-briefDetails { flex:1 1 auto; min-height:0; max-height:none; }
        .dvo-textarea { width:100%; min-height:126px; box-sizing:border-box; resize:vertical; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); border-radius:8px; padding:7px 8px; font:inherit; line-height:1.4; }
        .dvo-textarea:focus, .dvo-input:focus { outline:none; border-color:var(--dsw-alias-brand-primary); }
        .dvo-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
        .dvo-between { display:flex; align-items:center; justify-content:space-between; gap:8px; }
        .dvo-btn { border:1px solid var(--dsw-alias-border-l2); background:transparent; color:var(--dsw-alias-label-primary); padding:5px 10px; border-radius:8px; font:inherit; font-size:12px; cursor:pointer; white-space:nowrap; }
        .dvo-btn:hover { background:var(--dsw-alias-bg-overlay); }
        .dvo-btn:disabled { opacity:.45; cursor:default; }
        .dvo-btn.primary { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary-inverted); }
        .dvo-btn.primary:hover { filter:brightness(1.06); }
        .dvo-btn.ghost { border-color:transparent; color:var(--dsw-alias-label-tertiary); padding:4px 6px; }
        .dvo-btn.ghost:hover { color:var(--dsw-alias-label-primary); }
        .dvo-btn.danger { border-color:transparent; color:var(--dsw-alias-state-error-primary); padding:4px 6px; }
        .dvo-iconBtn { display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; padding:0; border-radius:8px; border:1px solid transparent; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; flex:none; }
        .dvo-iconBtn:hover { background:var(--dsw-alias-bg-overlay); color:var(--dsw-alias-label-primary); }
.dvo-iconBtn.active { background:var(--dsw-alias-bg-overlay); color:var(--dsw-alias-label-primary); }
        .dvo-iconBtn:disabled { opacity:.4; cursor:default; }
        .dvo-iconBtn.send { color:var(--dsw-alias-brand-primary); }
        .dvo-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-tertiary); }
        .dvo-meta .dvo-btn.danger { margin-left:auto; }
        .dvo-settings { display:flex; flex-direction:column; gap:8px; padding:10px; margin:8px 12px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); flex:none; overflow:visible; }
        .dvo-settings label { width:100%; }
        .dvo-settings select, .dvo-settings input { box-sizing:border-box; width:100%; }
        .dvo-settings select, .dvo-settings input { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:5px 8px; font:inherit; }
        .dvo-settings select option { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }
        .dvo-settings label > span { color:var(--dsw-alias-label-secondary); }
        .dvo-settingRow { display:flex; align-items:center; gap:8px; font-size:11px; color:var(--dsw-alias-label-secondary); }
        .dvo-settingRow > span { flex:0 0 112px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .dvo-settingRow select, .dvo-settingRow input { flex:1 1 auto; min-width:0; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; padding:2px 5px; }
        .dvo-settingRow select:disabled, .dvo-settingRow input:disabled { opacity:.5; }
        .dvo-voiceRow { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
        .dvo-voiceHint { font-size:11px; color:var(--dsw-alias-label-tertiary); line-height:1.35; }
        .dvo-voiceBtn { display:inline-flex; align-items:center; gap:4px; border:1px solid var(--dsw-alias-border-l2); background:transparent; color:var(--dsw-alias-label-secondary); border-radius:999px; padding:2px 8px; font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; }
        .dvo-voiceBtn:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-brand-primary); }
        .dvo-voiceBtn:disabled { opacity:.45; cursor:default; }
        .dvo-voiceBtn.recording { border-color:var(--dsw-alias-state-error-primary); color:var(--dsw-alias-state-error-primary); }
        .dvo-feed { display:flex; flex-direction:column; gap:2px; }
        .dvo-feedRow { display:flex; align-items:flex-start; gap:8px; padding:5px 0; }
        .dvo-feedDot { width:6px; height:6px; border-radius:50%; margin-top:5px; flex:none; background:var(--dsw-alias-label-tertiary); }
        .dvo-feedRow.owner .dvo-feedDot { background:var(--dsw-alias-brand-primary); }
        .dvo-feedRow.operator .dvo-feedDot { background:var(--dsw-alias-state-business-primary); }
        .dvo-feedRow.action .dvo-feedDot { width:5px; height:5px; margin-top:6px; }
        .dvo-feedRow.action.error .dvo-feedDot { background:var(--dsw-alias-state-error-primary); }
        .dvo-feedBody { min-width:0; flex:1 1 auto; }
        .dvo-feedMeta { display:flex; align-items:center; gap:6px; font-size:10px; color:var(--dsw-alias-label-tertiary); }
        .dvo-feedLabel { font-weight:600; }
        .dvo-feedRow.owner .dvo-feedLabel { color:var(--dsw-alias-brand-primary); }
        .dvo-feedRow.operator .dvo-feedLabel { color:var(--dsw-alias-label-secondary); }
        .dvo-feedTime { margin-left:auto; white-space:nowrap; }
        .dvo-feedText { font-size:12px; line-height:1.45; white-space:pre-wrap; word-break:break-word; color:var(--dsw-alias-label-primary); }
        .dvo-feedRow.owner .dvo-feedText { font-weight:500; }
        .dvo-feedRow.action .dvo-feedText { color:var(--dsw-alias-label-secondary); font-size:11.5px; }
        .dvo-feedRow.system .dvo-feedText { color:var(--dsw-alias-label-tertiary); }
        .dvo-footer { flex:none; padding:10px 12px 12px; border-top:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); display:flex; flex-direction:column; gap:8px; }
        .dvo-voiceBar { display:flex; align-items:center; gap:6px; }
        .dvo-talkBtn { flex:1 1 auto; position:relative; overflow:hidden; display:inline-flex; align-items:center; justify-content:center; gap:7px; height:38px; padding:0 12px; border-radius:12px; border:1px solid var(--dsw-alias-border-l2); background:linear-gradient(180deg, #8b95a5, #5f6b7d); color:#fff; font:inherit; font-size:12px; font-weight:600; cursor:pointer; text-shadow:0 1px 2px rgba(0,0,0,.22); box-shadow:inset 0 1px 0 rgba(255,255,255,.22); transition:filter .5s ease, transform .15s ease, box-shadow .5s ease, border-color .3s ease; }
        .dvo-talkBtn > * { position:relative; z-index:1; }
        .dvo-talkBtn::before { content:''; position:absolute; inset:0; z-index:0; background:linear-gradient(110deg, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #f59e0b, #06b6d4); background-size:300% 100%; background-position:var(--dvo-grad-pos, 0%) 50%; filter:hue-rotate(var(--dvo-hue, 0deg)); opacity:0; transition:opacity 1.1s ease, background-position 1.15s cubic-bezier(.22,.61,.36,1), filter 1.15s cubic-bezier(.22,.61,.36,1); pointer-events:none; }
        .dvo-talkBtn.active { background:linear-gradient(180deg, #0ea5e9, #0284c7); border-color:rgba(255,255,255,.24); box-shadow:0 4px 14px rgba(2,132,199,.24), inset 0 1px 0 rgba(255,255,255,.26); }
        .dvo-talkBtn.speaking { box-shadow:0 6px 22px rgba(99,102,241,.40), 0 0 0 1px rgba(255,255,255,.14), inset 0 1px 0 rgba(255,255,255,.32); }
        .dvo-talkBtn.speaking::before { opacity:1; }
        .dvo-talkBtn:hover { transform:translateY(-1px); }
        .dvo-talkBtn:disabled { opacity:.45; cursor:default; filter:grayscale(.25); }
        @media (prefers-reduced-motion: reduce) { .dvo-talkBtn, .dvo-talkBtn::before { transition:none; } }
        .dvo-textBtn { display:inline-flex; align-items:center; gap:5px; height:38px; padding:0 10px; border-radius:12px; border:1px solid transparent; background:transparent; color:var(--dsw-alias-label-tertiary); font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; }
        .dvo-textBtn:hover, .dvo-textBtn[aria-expanded=true] { background:var(--dsw-alias-bg-overlay); color:var(--dsw-alias-label-primary); }
        .dvo-textBtn:disabled { opacity:.4; cursor:default; }
        .dvo-check { display:inline-flex; align-items:center; gap:5px; flex:none; padding:0 2px; font-size:11px; color:var(--dsw-alias-label-secondary); cursor:pointer; user-select:none; white-space:nowrap; }
        .dvo-check input { margin:0; width:13px; height:13px; accent-color:var(--dsw-alias-brand-primary); cursor:pointer; }
        .dvo-composerBox { display:flex; align-items:center; gap:4px; padding:4px 6px 4px 10px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); border-radius:12px; min-height:36px; }
        .dvo-composerBox:focus-within { border-color:var(--dsw-alias-brand-primary); }
        .dvo-input { flex:1 1 auto; min-width:0; border:0; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; padding:4px 2px; }
        .dvo-input::placeholder { color:var(--dsw-alias-label-tertiary); }
        .dvo-hint { font-size:11px; color:var(--dsw-alias-label-tertiary); padding:0 2px; }
        .dvo-err { color:var(--dsw-alias-state-error-primary); font-size:11px; padding:0 2px 4px; white-space:pre-wrap; }
        .dvo-dock { display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font-size:11px; cursor:pointer; }
        .dvo-dock:hover { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary); }
        .dvo-dock .dvo-dot { width:6px; height:6px; }
        .dvo-quotaDock { display:inline-flex; align-items:center; gap:6px; padding:2px 9px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
        .dvo-quotaDock:hover { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary); }
        .dvo-hudToggle { display:inline-flex; align-items:center; gap:4px; height:24px; padding:0 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l1); background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; font-weight:600; letter-spacing:.04em; cursor:pointer; }
        .dvo-hudToggle:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
        .dvo-hudHeaderBtn { display:inline-flex; align-items:center; gap:5px; height:26px; padding:0 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; font-weight:650; letter-spacing:.04em; cursor:pointer; white-space:nowrap; }
        .dvo-hudHeaderBtn:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
        .dvo-island { position:fixed; top:var(--dvo-island-top, 136px); left:50%; transform:translateX(-50%); z-index:2147483000; width:min(720px, calc(100vw - 40px)); pointer-events:auto; color:var(--dsw-alias-label-primary); font-size:12px; line-height:1.35; }
        .dvo-islandPill { position:relative; overflow:hidden; display:flex; align-items:center; gap:10px; width:100%; min-height:34px; padding:6px 15px; border-radius:999px; border:1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent); background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-2) 86%, transparent), color-mix(in srgb, var(--dsw-alias-bg-overlay) 92%, transparent)); color:inherit; font:inherit; cursor:pointer; box-shadow:0 14px 36px rgba(0,0,0,.34), inset 0 1px rgba(255,255,255,.09); backdrop-filter:blur(22px) saturate(150%); text-align:left; }
        .dvo-islandPill:hover { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l2)); }
        .dvo-islandPill::before { content:""; position:absolute; inset:0; opacity:.24; background:linear-gradient(105deg, transparent 8%, var(--dsw-alias-brand-primary) 28%, color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent) 45%, var(--dsw-alias-state-success-primary) 64%, transparent 86%); background-size:240% 100%; animation:dvo-islandGradient 4.8s linear infinite; pointer-events:none; }
        .dvo-islandPill > * { position:relative; }
        .dvo-islandPill[data-active="false"]::before { animation:none; opacity:.09; }
        .dvo-islandPill[data-alert="true"] { border-color:var(--dsw-alias-state-warn-primary); }
        .dvo-islandExpanded { margin-top:6px; padding:8px; border-radius:22px; border:1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 62%, transparent); background:color-mix(in srgb, var(--dsw-alias-bg-overlay) 95%, transparent); box-shadow:0 18px 44px rgba(0,0,0,.36), inset 0 1px rgba(255,255,255,.07); backdrop-filter:blur(24px) saturate(150%); max-height:44vh; overflow:auto; }
        .dvo-islandTitle { font-weight:650; letter-spacing:.02em; white-space:nowrap; }
        .dvo-islandMetric { color:var(--dsw-alias-label-secondary); white-space:nowrap; font-variant-numeric:tabular-nums; }
        .dvo-islandKpi { display:inline-flex; align-items:center; gap:4px; }
        .dvo-islandKpi b { color:var(--dsw-alias-label-primary); font-weight:600; }
        .dvo-islandSpacer { flex:1 1 auto; }
        .dvo-islandBadge { padding:2px 8px; border-radius:999px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent); white-space:nowrap; }
        .dvo-islandBadge.ok { border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); }
        .dvo-islandBadge.compacting { border-color:color-mix(in srgb,#d946ef 50%, transparent); background:color-mix(in srgb,#d946ef 18%, transparent); color:#f5d0fe; }
        .dvo-islandBadge.restart { margin-right:-2px; text-align:right; font-variant-numeric:tabular-nums; }
        .dvo-islandDock { display:inline-flex; align-items:center; gap:6px; flex:0 0 auto; margin-left:auto; min-width:0; }
        .dvo-islandRow { display:flex; align-items:center; gap:10px; width:100%; padding:8px 9px; border:0; border-radius:12px; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }
        .dvo-islandRow:hover { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
        .dvo-islandRowWrap { border-radius:12px; }
        .dvo-islandRowWrap.open { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); }
        .dvo-islandDetails { margin:0 12px 8px 27px; padding:6px 0 4px 10px; border-left:1px solid var(--dsw-alias-border-l2); color:var(--dsw-alias-label-secondary); font-size:11px; }
        .dvo-islandDetails div { padding:2px 0; overflow-wrap:anywhere; }
        .dvo-islandOperation { display:block; width:100%; margin:1px 0; padding:3px 6px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; text-align:left; white-space:normal; overflow-wrap:anywhere; cursor:pointer; transition:background .15s ease,color .15s ease; }
        .dvo-islandOperation:hover { background:rgba(148,163,184,.16); color:var(--dsw-alias-label-primary); }
        .dvo-islandOpenBtn { margin-top:5px; padding:3px 9px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:transparent; color:var(--dsw-alias-label-primary); font:inherit; cursor:pointer; }
        .dvo-islandOpenBtn:hover { border-color:var(--dsw-alias-brand-primary); }
        .dvo-islandName { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:42%; }
        .dvo-islandAction { color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }
        .dvo-islandState { color:var(--dsw-alias-label-tertiary); white-space:nowrap; font-size:11px; }
        .dvo-islandDot { width:8px; height:8px; border-radius:50%; background:var(--dsw-alias-label-tertiary); flex:none; }
        .dvo-islandDot.running { background:var(--dsw-alias-state-business-primary); animation:dvo-pulse 1.2s ease-in-out infinite; }
        .dvo-islandDot.waiting, .dvo-islandDot.awaiting_owner_confirm, .dvo-islandDot.awaiting_review { background:var(--dsw-alias-state-warn-primary); }
        .dvo-islandDot.done { background:var(--dsw-alias-state-success-primary); }
        .dvo-islandDot.failed { background:var(--dsw-alias-state-error-primary); }
        .dvo-islandDot.compacting { background:#d946ef; animation:dvo-pulse 1.1s ease-in-out infinite; }
        .dvo-islandDot.typing { background:#a78bfa; animation:dvo-pulse 1.05s ease-in-out infinite; }
        .dvo-islandDot.inbox { background:#22d3ee; animation:dvo-pulse 1.4s ease-in-out infinite; }
        .dvo-islandDot.restart { background:#f59e0b; animation:dvo-pulse 1.8s ease-in-out infinite; }
        .dvo-nativeTyping { display:inline-flex; align-items:center; gap:4px; color:#c4b5fd; font-size:10px; line-height:1; white-space:nowrap; }
        .dvo-nativeTypingDot { width:7px; height:7px; border-radius:50%; background:#a78bfa; flex:none; animation:dvo-pulse 1.05s ease-in-out infinite; }
        .dvo-nativeTyping.compacting { color:#f0abfc; }
        .dvo-nativeTyping.compacting .dvo-nativeTypingDot { background:#d946ef; animation-duration:1.1s; }
        .dvo-nativeTyping.inbox { color:#67e8f9; }
        .dvo-nativeTyping.inbox .dvo-nativeTypingDot { background:#22d3ee; animation-duration:1.4s; }
        .dvo-nativeTyping.restart { color:#fcd34d; }
        .dvo-nativeTyping.restart .dvo-nativeTypingDot { background:#f59e0b; animation-duration:1.8s; }
        .dvo-nativeTyping.idle { color:var(--dsw-alias-label-tertiary,#9ca3af); }
        .dvo-nativeTyping.idle .dvo-nativeTypingDot { background:var(--dsw-alias-label-tertiary,#9ca3af); animation:none; }
        .dvo-nativeRowStatus { margin-left:4px; font-size:9.5px; line-height:1.15; white-space:nowrap; color:var(--dsw-alias-label-tertiary,#9ca3af); }
        .dvo-nativeRowStatus.dvo-tone-running { color:var(--dsw-alias-state-business-primary,#60a5fa); }
        .dvo-nativeRowStatus.dvo-tone-waiting { color:var(--dsw-alias-state-warn-primary,#f59e0b); }
        .dvo-nativeRowStatus.dvo-tone-done { color:var(--dsw-alias-state-success-primary,#22c55e); }
        .dvo-nativeRowStatus.dvo-tone-failed { color:var(--dsw-alias-state-error-primary,#ef4444); }
        .dvo-nativeRowStatus.dvo-tone-compacting { color:#f0abfc; }
        .dvo-nativeRowStatus.dvo-tone-typing { color:#c4b5fd; }
        .dvo-nativeRowStatus.dvo-tone-inbox { color:#67e8f9; }
        .dvo-nativeRowStatus.dvo-tone-restart { color:#fcd34d; }
        .dvo-unreadDot { display:inline-block; width:8px; height:8px; flex:none; border-radius:50%; background:var(--dsw-alias-state-success-primary); box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 24%,transparent); }
        .dvo-islandWarn { margin:2px 4px 6px; padding:6px 8px; border-radius:9px; background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%, transparent); color:var(--dsw-alias-state-warn-primary); }
        .dvo-islandTopicHints { margin:2px 4px 6px; padding:5px 8px; border-radius:9px; background:rgba(148,163,184,.09); color:var(--dsw-alias-label-secondary); font-size:9.9px; line-height:1.35; }
        .dvo-islandTopicNote { font-weight:600; margin-bottom:2px; }
        .dvo-islandTopicItem { margin-top:1px; overflow-wrap:anywhere; }
        .dvo-islandEmpty { padding:8px 10px; color:var(--dsw-alias-label-tertiary); }
        /* Adaptive HUD layout: the chevron never participates in text wrapping. */
        .dvo-island { container-type:inline-size; }
        .dvo-islandPill { display:flex; flex-wrap:nowrap; align-items:center; gap:10px; min-width:0; min-height:38px; padding:6px 8px 6px 12px; border-radius:22px; }
        .dvo-islandOrb { width:11px; height:11px; flex:0 0 11px; border-radius:50%; background:radial-gradient(circle at 34% 28%, #fff, var(--dsw-alias-brand-primary) 48%, color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, #000)); box-shadow:0 0 14px color-mix(in srgb, var(--dsw-alias-brand-primary) 65%, transparent); }
        .dvo-islandPillBody { display:flex; flex:1 1 auto; flex-wrap:wrap; align-items:center; gap:3px 12px; min-width:0; }
        .dvo-islandPillBody > * { min-width:0; }
        .dvo-islandChevron { flex:0 0 26px; width:26px; height:26px; display:grid; place-items:center; border-radius:50%; color:var(--dsw-alias-label-primary); background:color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent); }
        .dvo-islandMic { position:relative; overflow:hidden; flex:0 0 32px; width:32px; height:32px; display:grid; place-items:center; padding:0; border-radius:50%; border:1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.22)); color:#fff; cursor:pointer; background:linear-gradient(180deg,#8b95a5,#5f6b7d); box-shadow:inset 0 1px 0 rgba(255,255,255,.24); transition:background .45s ease,box-shadow .45s ease,transform .16s ease,opacity .2s ease; }
        .dvo-islandMic:hover:not(:disabled) { transform:scale(1.06); filter:brightness(1.06); }
        .dvo-islandMic:active:not(:disabled) { transform:scale(.95); }
        .dvo-islandMic:disabled { opacity:.38; cursor:default; filter:grayscale(.35); }
        .dvo-islandMic.active { background:linear-gradient(180deg,#0ea5e9,#0284c7); border-color:rgba(255,255,255,.25); box-shadow:0 3px 12px rgba(2,132,199,.34),inset 0 1px 0 rgba(255,255,255,.28); }
        .dvo-islandPill.voice-speaking .dvo-islandMic.active { background:rgba(255,255,255,.13); box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 2px 10px rgba(15,23,42,.18); }
        .dvo-islandMic svg { display:block; filter:drop-shadow(0 1px 2px rgba(0,0,0,.26)); }
        .dvo-islandVoiceState { display:inline-flex; align-items:center; gap:4px; padding:1px 7px; border-radius:999px; background:rgba(255,255,255,.13); color:#fff; font-size:10px; font-weight:600; white-space:nowrap; }
        .dvo-islandVoiceState.on::before { content:''; width:5px; height:5px; border-radius:50%; background:#fff; animation:dvo-pulse 1.1s ease-in-out infinite; }
        .dvo-islandVoiceState.error { background:rgba(248,113,113,.2); color:#fecaca; }
        .dvo-islandChevron svg { display:block; transition:transform .18s ease; transform-origin:center; }
        .dvo-islandPill[aria-expanded="true"] .dvo-islandChevron svg { transform:rotate(180deg); }
        .dvo-islandRow { display:grid; grid-template-columns:10px minmax(0,1fr) max-content 18px; align-items:center; column-gap:9px; min-width:0; }
        .dvo-islandMain { display:flex; flex-direction:row; align-items:baseline; gap:8px; min-width:0; overflow:hidden; }
        .dvo-islandTitleLine { display:flex; align-items:center; gap:6px; min-width:0; max-width:100%; }
        .dvo-islandName { flex:0 1 auto; min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .dvo-islandAction { flex:1 1 60px; width:auto; min-width:0; font-size:10px; line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .dvo-islandTrailing { display:contents; }
        .dvo-islandState { min-width:0; max-width:190px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; text-align:right; }
        .dvo-islandStatusLog { display:flex; flex-direction:column; align-items:flex-end; gap:1px; min-width:0; max-width:390px; overflow:hidden; }
        .dvo-islandLogLine { display:flex; align-items:baseline; justify-content:flex-end; gap:6px; max-width:100%; color:var(--dsw-alias-label-secondary); font-size:9.4px; line-height:1.25; white-space:nowrap; font-variant-numeric:tabular-nums; }
        .dvo-islandLogLine:not(.latest) { opacity:.52; }
        .dvo-islandLogTime { flex:none; color:var(--dsw-alias-label-tertiary); font-size:8.8px; }
        .dvo-islandLogLabel { min-width:0; overflow:hidden; text-overflow:ellipsis; }
        .dvo-islandLogLine.latest { font-weight:600; }
        .dvo-islandLogLine.latest.dvo-log-running { color:var(--dsw-alias-state-business-primary,#60a5fa); }
        .dvo-islandLogLine.latest.dvo-log-waiting { color:var(--dsw-alias-state-warn-primary,#f59e0b); }
        .dvo-islandLogLine.latest.dvo-log-done { color:var(--dsw-alias-state-success-primary,#22c55e); }
        .dvo-islandLogLine.latest.dvo-log-failed { color:var(--dsw-alias-state-error-primary,#ef4444); }
        .dvo-islandLogLine.latest.dvo-log-compacting { color:#f0abfc; }
        .dvo-islandLogLine.latest.dvo-log-typing { color:#c4b5fd; }
        .dvo-islandLogLine.latest.dvo-log-inbox { color:#67e8f9; }
        .dvo-islandLogLine.latest.dvo-log-restart { color:#fcd34d; }
        .dvo-islandExpandGlyph { width:18px; min-width:18px; display:grid; place-items:center; color:var(--dsw-alias-label-secondary); line-height:1; }
        .dvo-islandJumpGlyph { width:16px; min-width:16px; display:grid; place-items:center; color:var(--dsw-alias-label-secondary); line-height:1; font-size:13px; transition:transform .15s ease,color .15s ease; }
        .dvo-islandRow:hover .dvo-islandJumpGlyph { color:var(--dsw-alias-label-primary); transform:translate(1px,-1px); }
        .dvo-islandExpandGlyph svg { display:block; transition:transform .16s ease; transform-origin:center; }
        .dvo-islandRow[aria-expanded="true"] .dvo-islandExpandGlyph svg { transform:rotate(180deg); }
        .dvo-islandDot.unread { background:var(--dsw-alias-state-success-primary, #34d399); box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary,#34d399) 24%,transparent); }
        .dvo-islandQuotaStrip { display:flex; flex-wrap:wrap; gap:4px 12px; padding:0 9px 7px; color:var(--dsw-alias-label-secondary); }
        @container (max-width:620px) {
          .dvo-islandPill { gap:7px; padding-left:10px; }
          .dvo-islandPillBody { column-gap:9px; }
          .dvo-islandKpi .dvo-islandMetric { display:inline !important; }
          .dvo-islandLogLine:not(.latest) { display:none; }
          .dvo-islandStatusLog { max-width:240px; }
        }
        @container (max-width:430px) {
          .dvo-islandTitle { display:none; }
          .dvo-islandPillBody { row-gap:2px; }
          .dvo-islandPill { min-height:34px; padding-top:5px; padding-bottom:5px; }
          .dvo-islandState { max-width:112px; font-size:10px; }
          .dvo-islandPillBody { gap:2px 8px; }
          .dvo-islandStatusLog { max-width:112px; }
          .dvo-islandLogTime { display:none; }
          .dvo-islandLogLabel { max-width:110px; }
        }
        /* Glass HUD: translucent surface + blur; explicit text colors keep it readable. */
        .dvo-island { color:var(--dsw-alias-label-primary) !important; }
        .dvo-islandPill { position:relative; overflow:hidden; box-sizing:border-box !important; width:100% !important; max-width:100% !important; background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-layer-2,#1b1e27) 6%,transparent),color-mix(in srgb,var(--dsw-alias-bg-overlay,#12151c) 4%,transparent)) !important; border:1px solid rgba(255,255,255,.15) !important; box-shadow:0 7px 24px rgba(0,0,0,.12),inset 0 1px 0 rgba(255,255,255,.15) !important; color:var(--dsw-alias-label-primary) !important; backdrop-filter:blur(26px) saturate(190%) brightness(1.1) !important; -webkit-backdrop-filter:blur(26px) saturate(190%) brightness(1.1) !important; transition:background .5s ease,box-shadow .5s ease,border-color .3s ease; text-shadow:0 1px 2px rgba(0,0,0,.32); }
        .dvo-islandPill .dvo-islandPillBody { flex:0 1 auto; }
        .dvo-islandPill .dvo-islandChevron { margin-left:auto; }
        .dvo-islandPill > * { position:relative; z-index:1; }
        /* Тот же градиент и те же переменные, что у кнопки «Говорить»: цвет плашки реагирует на голосовую активность, а не анимируется сама по себе. */
        .dvo-islandPill::before { display:block !important; content:'' !important; position:absolute !important; inset:0 !important; z-index:0 !important; pointer-events:none !important; background:linear-gradient(110deg,#06b6d4,#3b82f6,#8b5cf6,#ec4899,#f59e0b,#06b6d4) !important; background-size:300% 100% !important; background-position:var(--dvo-grad-pos,0%) 50% !important; filter:hue-rotate(var(--dvo-hue,0deg)) saturate(1.35) brightness(1.2); opacity:.08; transition:opacity .45s ease,background-position .2s linear,filter .2s linear; animation:none !important; }
        .dvo-islandPill.voice-active { background:linear-gradient(180deg,rgba(14,165,233,.07),rgba(2,132,199,.05)) !important; border-color:rgba(255,255,255,.23) !important; box-shadow:0 4px 18px rgba(2,132,199,.12), inset 0 1px 0 rgba(255,255,255,.22) !important; }
        .dvo-islandPill.voice-active::before { opacity:.08; }
        .dvo-islandPill.voice-speaking::before { opacity:.14; }
        .dvo-islandPill.voice-active .dvo-islandTitle, .dvo-islandPill.voice-active .dvo-islandMetric, .dvo-islandPill.voice-active .dvo-islandKpi b { color:#fff !important; }
        .dvo-islandPillBody, .dvo-islandTitle, .dvo-islandKpi, .dvo-islandKpi b, .dvo-islandMetric, .dvo-islandOrb, .dvo-islandChevron { color:inherit !important; opacity:1 !important; }
        .dvo-islandExpanded { background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-layer-2,#1b1e27) 16%,transparent),color-mix(in srgb,var(--dsw-alias-bg-overlay,#12151c) 10%,transparent)) !important; border-color:rgba(255,255,255,.14) !important; box-shadow:0 12px 34px rgba(0,0,0,.16),inset 0 1px 0 rgba(255,255,255,.12) !important; backdrop-filter:blur(26px) saturate(175%) brightness(1.04) !important; -webkit-backdrop-filter:blur(26px) saturate(175%) brightness(1.04) !important; color:var(--dsw-alias-label-primary) !important; }
        .dvo-islandRow, .dvo-islandName, .dvo-islandAction, .dvo-islandState, .dvo-islandExpandGlyph, .dvo-islandDetails, .dvo-islandOpenBtn { color:var(--dsw-alias-label-primary) !important; }
        .dvo-islandAction, .dvo-islandState, .dvo-islandDetails { color:var(--dsw-alias-label-secondary) !important; }
        .dvo-islandRow:hover { background:var(--dsw-alias-bg-layer-1) !important; }
        .dvo-islandRow.current { background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#60a5fa) 13%,transparent) !important; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary,#60a5fa) 72%,transparent); }
        .dvo-islandRow.current .dvo-islandName { font-weight:650; }
        .dvo-islandRow.current .dvo-islandJumpGlyph { color:var(--dsw-alias-state-business-primary,#60a5fa); }
        /* Компактные нижние индикаторы DSH: убираем лишние горизонтальные промежутки между иконкой, подписью и разделителями. */
        [data-composer-stat] [class*="_pill"] { gap:3px !important; padding:1px 3px !important; }
        [data-composer-stat] [class*="_pill"] svg { width:12px !important; height:12px !important; }
        [data-composer-stat] [class*="_sep"] { margin:0 1px !important; }
        [data-composer-stat] { font-size:10.5px !important; }
        /* HUD на 10% компактнее по шрифту и вертикали; ширина по-прежнему задаётся JS. */
        .dvo-island { font-size:10.8px !important; line-height:1.22 !important; }
        .dvo-islandPill { min-height:34px !important; padding:4px 7px 4px 10px !important; gap:8px !important; border-radius:20px !important; font-size:15px !important; line-height:1.08 !important; }
        .dvo-islandPill .dvo-islandPillBody { column-gap:10px; row-gap:2px; }
        .dvo-islandOrb { width:12px !important; height:12px !important; flex-basis:12px !important; }
        .dvo-islandChevron { flex-basis:24px !important; width:24px !important; height:24px !important; }
        .dvo-islandPill .dvo-islandDock { margin-left:auto !important; }
        .dvo-islandPill .dvo-islandDock .dvo-islandMic { flex:0 0 58px !important; width:58px !important; height:29px !important; border-radius:999px !important; margin-left:0 !important; }
        .dvo-islandMic svg { width:15px !important; height:15px !important; }
        .dvo-islandPill .dvo-islandChevron { margin-left:0 !important; }
        .dvo-islandVoiceState { font-size:11.5px !important; padding:2px 7px !important; }
        .dvo-islandExpanded { margin-top:5px !important; padding:7px !important; border-radius:20px !important; }
        .dvo-islandRow { grid-template-columns:9px minmax(0,1fr) max-content 16px !important; column-gap:8px !important; padding:7px 8px !important; border-radius:11px !important; }
        .dvo-islandAction { font-size:9px !important; }
        .dvo-islandState { font-size:9.9px !important; max-width:171px !important; }
        .dvo-islandDetails { margin:0 11px 7px 24px !important; padding:5px 0 4px 9px !important; font-size:9.9px !important; }
        .dvo-islandOperation { font-size:9.9px !important; padding:2px 5px !important; }
        .dvo-islandQuotaStrip { gap:4px 10px !important; padding:0 8px 6px !important; }
        .dvo-islandWarn { margin:2px 4px 5px !important; padding:5px 7px !important; }
        .dvo-islandEmpty { padding:7px 9px !important; }
        @keyframes dvo-islandGradient { from { background-position:240% 0; } to { background-position:-20% 0; } }
        @media (prefers-reduced-motion: reduce) { .dvo-islandPill::before, .dvo-islandDot { animation:none !important; } }
      `;
      document.head.appendChild(style);
      return () => { style.remove(); };
    }

    /**
     * Компактные подписи производительности под полем ввода DSH.
     * Оригинальный ui-chat печатает «Ходов: N, шагов: M», «N ток»,
     * «Попадание в кэш: P%». Меняем только видимые тексты нижних pill-
     * индикаторов (data-composer-stat), не трогая диалоги статистики и app.asar.
     */
    function installCompactPerformanceLabels() {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || typeof NodeFilter === 'undefined') return () => {};
      const compactActivity = (text) => text
        .replace(/Ходов\s*:\s*(\d+)/g, 'Х: $1')
        .replace(/шагов\s*:\s*(\d+)/g, 'ш: $1');
      const compactUsage = (text) => text
        .replace(/(\d+(?:[.,]\d+)?)\s*([KMBTКМБТ])?\s*ток(?:ов)?(?![А-Яа-яЁёA-Za-z])/gi, (_match, number, unit = '') => `${number}${unit.replace('M', 'М').replace('K', 'К').replace('B', 'Б').replace('T', 'Т')} т`)
        .replace(/Попадание в кэш\s*:\s*(\d+)\s*%/gi, 'кэш: $1%');
      const compact = () => {
        try {
          const anchors = document.querySelectorAll('[data-composer-stat="activity"],[data-composer-stat="usage"]');
          for (const anchor of anchors) {
            const kind = anchor.getAttribute('data-composer-stat');
            const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            for (const node of nodes) {
              const value = String(node.nodeValue || '');
              if (!value || !/(Ходов|шагов|ток|Попадание в кэш)/.test(value)) continue;
              const next = kind === 'activity' ? compactActivity(value) : (kind === 'usage' ? compactUsage(value) : value);
              if (next !== value) node.nodeValue = next;
            }
          }
        } catch { /* optional presentation layer */ }
      };
      let frame = null;
      const schedule = () => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => { frame = null; compact(); });
      };
      const observer = new MutationObserver(schedule);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      const poll = setInterval(compact, 1200);
      compact();
      return () => { observer.disconnect(); clearInterval(poll); if (frame !== null) cancelAnimationFrame(frame); };
    }

    // Hot-test audio constants (kit/checks/tests/голос-чат.py listen()/say()).
    // Normalized to Float32 [-1..1]; hot test used int16 units divided by 32768.
    const HOTTEST = {
      preRollMs: 360,
      hotMs: 150,
      silenceMs: 1600,
      maxSeconds: 40,
      minSpeechMs: 120,
      releaseMs: 360,
      preGuardMs: 350,
      bargeWarmupMs: 180,
      refWindowMs: 350,
      noiseMin: 110 / 32768,
      noiseMax: 1500 / 32768,
      bargeFloor: 800 / 32768,
      refMin: 300 / 32768,
      margin: 250 / 32768,
      bargeFactor: 1.7,
      echoRatioMax: 1.5,
    };

    let speechPlayback = null;
    let speechEpoch = 0;
    let activeSpeechSession = null;
    const stopAudioListeners = new Set();

    function ensurePlaybackContextRunning(ctx) {
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        try { Promise.resolve(ctx.resume()).catch(() => {}); } catch { /* ignore */ }
      }
    }

    function pauseSpeechPlayback(pb) {
      if (!pb || !pb.active || pb.paused) return false;
      const ctx = pb.ctx;
      const elapsedMs = Math.max(0, (ctx.currentTime - pb.startedAt) * 1000);
      pb.pauseFraction = Math.max(0, Math.min(1, elapsedMs / Math.max(1, pb.duration * 1000)));
      pb.paused = true;
      pb.pausedAt = performance.now();
      // Stop the current source without suspending the AudioContext: suspending
      // the WebAudio context makes Windows WASAPI loopback stop delivering
      // callbacks on this machine, which stalls the Python AEC pipeline.
      try {
        if (pb.source) {
          pb.source.onended = null;
          try { pb.source.stop(); } catch { /* already stopped */ }
          pb.source = null;
        }
      } catch { /* ignore */ }
      return true;
    }

    function resumeSpeechPlayback(pb) {
      if (!pb || !pb.active || !pb.paused) return;
      pb.paused = false;
      pb.pausedAt = 0;
      try {
        if (typeof pb.resumeFromOffset === 'function') {
          const offset = (Number(pb.pauseFraction) || 0) * Math.max(0, Number(pb.duration) || 0);
          pb.resumeFromOffset(offset);
        }
      } catch { /* ignore */ }
    }

    function dismissBargeCandidate(reason = 'empty') {
      const session = activeSpeechSession;
      if (!session || !session.bargePending) return false;
      session.bargePending = false;
      session.lastBargeReason = reason;
      const pb = session.pausedPlayback;
      session.pausedPlayback = null;
      session.pausedFraction = 0;
      if (pb && pb.active && pb.paused) resumeSpeechPlayback(pb);
      return true;
    }

    function commitSpeechBarge() {
      const session = activeSpeechSession;
      if (!session) return null;
      session.bargePending = false;
      if (session.bargeCommitted) {
        return { session, playback: session.pausedPlayback || null, fraction: Number(session.committedFraction) || 0 };
      }
      session.bargeCommitted = true;
      const pb = (session.pausedPlayback && session.pausedPlayback.active)
        ? session.pausedPlayback
        : ((speechPlayback && speechPlayback.active) ? speechPlayback : null);
      let fraction = 0;
      if (pb) {
        if (pb.paused) {
          fraction = Number.isFinite(Number(pb.pauseFraction))
            ? Number(pb.pauseFraction)
            : Number(session.pausedFraction) || 0;
        } else if (pb.ctx && pb.startedAt) {
          const elapsedMs = Math.max(0, (pb.ctx.currentTime - pb.startedAt) * 1000);
          fraction = Math.max(0, Math.min(1, elapsedMs / Math.max(1, pb.duration * 1000)));
        }
        session.committedFraction = fraction;
        session.pausedPlayback = null;
        try { pb.finish({ interrupted: true, fraction, barged: true }); } catch { /* ignore */ }
      } else {
        session.committedFraction = 0;
      }
      return { session, playback: pb, fraction };
    }
    function registerStopAudioListener(listener) {
      stopAudioListeners.add(listener);
      return () => { stopAudioListeners.delete(listener); };
    }
    let playbackCtx = null;
    let plainAudio = null;
    let plainAudioCancel = null;
    let plainAudioSpeaking = false;
    const dvoDebug = { play: null, poll: null };
    const setPlayDebug = (stage, extra = {}) => {
      dvoDebug.play = { at: Date.now(), stage, ...extra };
    };

    function getPlaybackContext() {
      if (!playbackCtx || playbackCtx.state === 'closed') {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { playbackCtx = new AC(); } catch { return null; }
      }
      return playbackCtx;
    }

    function base64ToArrayBuffer(base64) {
      const raw = String(base64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
      const bin = atob(raw);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return bytes.buffer;
    }

    function decodeAudioDataAsync(ctx, arrayBuffer) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const ok = (buffer) => { if (!settled) { settled = true; resolve(buffer); } };
        const fail = (error) => { if (!settled) { settled = true; reject(error || new Error('decode error')); } };
        try {
          const maybe = ctx.decodeAudioData(arrayBuffer, ok, fail);
          if (maybe && typeof maybe.then === 'function') maybe.then(ok, fail);
        } catch (error) { fail(error); }
      });
    }

    function computeEnvelope(audioBuffer, frameMs = 30) {
      const data = audioBuffer.getChannelData(0);
      const sr = audioBuffer.sampleRate || 48000;
      const frame = Math.max(1, Math.round(sr * frameMs / 1000));
      const out = [];
      for (let i = 0; i < data.length; i += frame) {
        const end = Math.min(data.length, i + frame);
        let sum = 0;
        for (let j = i; j < end; j += 1) sum += data[j] * data[j];
        out.push(Math.sqrt(sum / Math.max(1, end - i)));
      }
      return out;
    }

    function playbackEnvelopeMax(playback, elapsedMs) {
      const env = playback && playback.envelope;
      if (!env || !env.length) return 0;
      const frameMs = playback.frameMs || 30;
      const from = Math.max(0, Math.floor((elapsedMs - HOTTEST.refWindowMs) / frameMs));
      const to = Math.min(env.length - 1, Math.max(0, Math.floor((elapsedMs + 30) / frameMs)));
      let max = 0;
      for (let i = from; i <= to; i += 1) {
        if (env[i] > max) max = env[i];
      }
      return max;
    }

    class LoopbackRef {
      constructor() {
        this.ws = null;
        this.connected = false;
        this.buffer = [];
        this.lastMessageAt = 0;
        this.retryTimer = null;
        this.stopped = true;
        this.port = 18083;
        this.host = '127.0.0.1';
      }

      async start(api) {
        this.stopped = false;
        this.buffer = [];
        if (this.ws && (this.connected || this.ws.readyState === 0)) return;
        let port = this.port;
        try {
          if (api && typeof api.ensureLoopback === 'function') {
            const result = await api.ensureLoopback();
            if (result && Number(result.port)) port = Number(result.port);
          }
        } catch { /* helper unavailable: fall back to TTS-only reference */ }
        this.port = port;
        this.connect();
      }

      connect() {
        if (this.stopped) return;
        if (this.ws && (this.connected || this.ws.readyState === 0)) return;
        try {
          const ws = new WebSocket('ws://' + this.host + ':' + this.port + '/ws');
          this.ws = ws;
          ws.onopen = () => { this.connected = true; };
          ws.onmessage = (event) => {
            try {
              const message = JSON.parse(event.data);
              const rms = Number(message && message.rms);
              if (!Number.isFinite(rms)) return;
              const at = performance.now();
              this.buffer.push({ at, rms: Math.max(0, rms) });
              while (this.buffer.length > 140) this.buffer.shift();
              this.lastMessageAt = at;
            } catch { /* ignore malformed frame */ }
          };
          ws.onclose = () => {
            this.connected = false;
            if (this.ws === ws) this.ws = null;
            this.scheduleRetry();
          };
          ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
        } catch {
          this.scheduleRetry();
        }
      }

      scheduleRetry() {
        if (this.stopped || this.retryTimer) return;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.connect();
        }, 120);
      }

      stop() {
        this.stopped = true;
        if (this.retryTimer) {
          clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
        if (this.ws) {
          try { this.ws.onclose = null; this.ws.close(); } catch { /* ignore */ }
          this.ws = null;
        }
        this.connected = false;
        this.buffer = [];
        this.lastMessageAt = 0;
      }

      fresh() {
        return this.buffer.length > 0 && (performance.now() - this.lastMessageAt) < 700;
      }

      recentMax(windowMs = HOTTEST.refWindowMs) {
        if (!this.fresh()) return 0;
        const now = performance.now();
        let max = 0;
        for (let i = this.buffer.length - 1; i >= 0; i -= 1) {
          const item = this.buffer[i];
          if (now - item.at > windowMs) break;
          if (item.rms > max) max = item.rms;
        }
        return max;
      }
    }
    const loopbackRef = new LoopbackRef();

    const SPEECH_PREF_KEY = 'dsh-voice-operator.detailedSpeech';
    const ALWAYS_SPEECH_KINDS = new Set(['operator', 'brief', 'question', 'approval', 'error', 'done', 'cancel']);
    let detailedSpeech = true;
    try {
      const stored = window.localStorage.getItem(SPEECH_PREF_KEY);
      if (stored === '0') detailedSpeech = false;
    } catch { /* ignore */ }
    const isDetailedSpeech = (item) => {
      const kind = String(item && item.kind ? item.kind : 'info');
      return !ALWAYS_SPEECH_KINDS.has(kind);
    };
    const plainAudioActive = () => {
      if (plainAudio && !plainAudio.paused && !plainAudio.ended) return true;
      return plainAudioSpeaking;
    };

    function stopCurrentPlayback() {
      speechEpoch += 1;
      if (activeSpeechSession) {
        activeSpeechSession.bargePending = false;
        activeSpeechSession.pausedPlayback = null;
      }
      if (speechPlayback && speechPlayback.active) {
        try { speechPlayback.finish({ interrupted: false, cancelled: true, fraction: 0 }); } catch { /* ignore */ }
      }
      if (playbackCtx && playbackCtx.state === 'suspended') ensurePlaybackContextRunning(playbackCtx);
      if (plainAudio) {
        try { plainAudio.pause(); } catch { /* ignore */ }
        plainAudio = null;
      }
      if (plainAudioCancel) {
        const cancel = plainAudioCancel;
        plainAudioCancel = null;
        try { cancel(); } catch { /* ignore */ }
      }
      if (typeof speechSynthesis !== 'undefined') {
        try { speechSynthesis.cancel(); } catch { /* ignore */ }
      }
      plainAudioSpeaking = false;
    }

    function stopAudio() {
      stopCurrentPlayback();
      for (const listener of stopAudioListeners) {
        try { listener(); } catch { /* ignore */ }
      }
    }

    const speechListeners = new Set();
    function setDetailedSpeech(value) {
      const next = !!value;
      detailedSpeech = next;
      try { window.localStorage.setItem(SPEECH_PREF_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      if (!next) stopAudio();
      for (const listener of speechListeners) {
        try { listener(next); } catch { /* ignore */ }
      }
    }
    function useDetailedSpeech() {
      const [enabled, setEnabled] = useState(detailedSpeech);
      useEffect(() => {
        const listener = (value) => setEnabled(value);
        speechListeners.add(listener);
        setEnabled(detailedSpeech);
        return () => { speechListeners.delete(listener); };
      }, []);
      return [enabled, setDetailedSpeech];
    }

    async function playFallbackSpeech(text) {
      if (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
        plainAudioSpeaking = true;
        try {
          await new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              plainAudioSpeaking = false;
              if (plainAudioCancel === finish) plainAudioCancel = null;
              resolve();
            };
            try {
              const utterance = new SpeechSynthesisUtterance(text);
              utterance.lang = 'ru-RU';
              utterance.onend = finish;
              utterance.onerror = finish;
              plainAudioCancel = finish;
              speechSynthesis.speak(utterance);
              setTimeout(finish, Math.min(20000, 2500 + String(text).length * 90));
            } catch { finish(); }
          });
          return { interrupted: false, fraction: 1 };
        } finally {
          plainAudioSpeaking = false;
        }
      }
      return { interrupted: false, fraction: 0 };
    }

    function splitSpeechPhrases(text, maxChars = 140) {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (!clean) return [];
      const sentences = clean.split(/(?<=[.!?…])\s+/).map((part) => part.trim()).filter(Boolean);
      const phrases = [];
      for (const sentence of sentences) {
        if (sentence.length <= maxChars) {
          phrases.push(sentence);
          continue;
        }
        let current = '';
        for (const word of sentence.split(' ')) {
          const candidate = current ? `${current} ${word}` : word;
          if (candidate.length > maxChars && current) {
            phrases.push(current);
            current = word;
          } else {
            current = candidate;
          }
        }
        if (current) phrases.push(current);
      }
      return phrases;
    }

    async function synthesizeSpeechBuffer(api, text, ctx) {
      try {
        const result = await api.synthesize(text);
        if (!result || !result.ok || !result.audioBase64) return { ok: false, error: result && result.error, mime: result && result.mime };
        if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* ignore */ } }
        const buffer = await decodeAudioDataAsync(ctx, base64ToArrayBuffer(result.audioBase64));
        return { ok: true, buffer };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    }

    async function playDecodedSpeech(ctx, buffer, meta) {
      const playback = {
        active: true,
        ctx,
        buffer,
        duration: buffer.duration,
        startedAt: 0,
        envelope: computeEnvelope(buffer, 30),
        frameMs: 30,
        floor: HOTTEST.bargeFloor,
        echoRatio: Number.isFinite(Number(meta.echoRatio)) ? Number(meta.echoRatio) : 1.0,
        hotMs: 0,
        warmupMs: Number.isFinite(Number(meta.warmupMs)) ? Number(meta.warmupMs) : HOTTEST.bargeWarmupMs,
        itemId: meta.item && meta.item.id ? String(meta.item.id) : '',
        text: meta.text,
        settled: false,
        source: null,
        timeout: null,
        finish: null,
      };
      return await new Promise((resolve) => {
        const finish = (outcome) => {
          if (playback.settled) return;
          playback.settled = true;
          playback.active = false;
          playback.paused = false;
          if (playback.timeout) clearTimeout(playback.timeout);
          playback.timeout = null;
          try {
            if (playback.source) {
              playback.source.onended = null;
              try { playback.source.stop(); } catch { /* already stopped */ }
              playback.source = null;
            }
          } catch { /* ignore */ }
          if (activeSpeechSession && activeSpeechSession.pausedPlayback === playback) activeSpeechSession.pausedPlayback = null;
          if (speechPlayback === playback) speechPlayback = null;
          const resolved = { ...(outcome || { interrupted: false, fraction: 1 }), echoRatio: playback.echoRatio };
          try { voiceEngine.onPlaybackEnded(outcome || { interrupted: false, fraction: 1 }); } catch { /* ignore */ }
          setPlayDebug('finish', { outcome: resolved, echoRatio: playback.echoRatio, lastRef: playback.lastRef, lastLimit: playback.lastLimit });
          const bargeStats = {
            bargePeak: Number((playback.maxResidual || 0).toFixed(4)),
            bargeLimit: Number((playback.bargeThreshold || 0).toFixed(4)),
            bargeHotMs: Math.round(Number(playback.maxHotMs || 0)),
          };
          clientTrace(meta.api, (meta.item && meta.item.scopeSessionId) || '', 'play-chunk-finish', { id: meta.item && meta.item.id, kind: meta.item && meta.item.kind, text: meta.text, outcome: resolved, echoRatio: playback.echoRatio, ...bargeStats });
          resolve(resolved);
        };
        playback.finish = finish;
        speechPlayback = playback;
        try { voiceEngine.onPlaybackStarted(playback); } catch { /* ignore */ }
        const startSourceAt = (offsetSeconds = 0) => {
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          playback.source = source;
          source.onended = () => {
            if (playback.paused || !playback.active) return;
            finish({ interrupted: false, fraction: 1 });
          };
          const maxOffset = Math.max(0, buffer.duration - 0.01);
          const safeOffset = Math.max(0, Math.min(maxOffset, Number(offsetSeconds) || 0));
          const startAt = ctx.currentTime + 0.02;
          playback.startedAt = startAt - safeOffset;
          source.start(startAt, safeOffset);
        };
        playback.resumeFromOffset = (offsetSeconds) => {
          if (!playback.active || playback.settled) return;
          const duration = Math.max(0, Number(buffer.duration) || 0);
          if ((Number(offsetSeconds) || 0) >= duration - 0.01) {
            finish({ interrupted: false, fraction: 1 });
            return;
          }
          playback.paused = false;
          startSourceAt(offsetSeconds);
        };
        try {
          startSourceAt(0);
          const armTimeout = () => {
            playback.timeout = setTimeout(() => {
              if (!playback.active) return;
              if (playback.paused) { armTimeout(); return; }
              finish({ interrupted: false, fraction: 1 });
            }, Math.max(5000, buffer.duration * 1000 + 5000));
          };
          armTimeout();
        } catch {
          finish({ interrupted: false, fraction: 0, error: true });
        }
      });
    }

    async function playSpeech(api, text, item, fetchItem) {
      const playbackEpoch = speechEpoch;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      let itemComplete = !item || item.complete !== false;
      let lastText = String(text || '');
      if (!splitSpeechPhrases(lastText, 140).length) return { interrupted: false, fraction: 0 };
      const session = {
        item,
        epoch: playbackEpoch,
        bargePending: false,
        bargeCommitted: false,
        pausedPlayback: null,
        pausedFraction: 0,
        committedFraction: 0,
        interruptSettled: null,
        markInterruptSettled: null,
      };
      let resolveInterrupt = null;
      let interruptResolved = false;
      session.interruptSettled = new Promise((resolve) => { resolveInterrupt = resolve; });
      session.markInterruptSettled = () => {
        if (interruptResolved) return;
        interruptResolved = true;
        try { resolveInterrupt(); } catch { /* ignore */ }
      };
      activeSpeechSession = session;
      const run = async () => {
        let cursor = 0;
        let refreshing = null;
        const totalCharsNow = () => Math.max(1, String(lastText || '').length);
        const fractionOf = (chars, phraseChars = 0, phraseFraction = 0) => {
          const value = (Number(chars) || 0) + (Number(phraseChars) || 0) * (Number(phraseFraction) || 0);
          return Math.max(0, Math.min(1, value / totalCharsNow()));
        };
        const refreshItem = async () => {
          if (itemComplete || typeof fetchItem !== 'function' || !item || !item.id) return;
          if (refreshing) { await refreshing; return; }
          refreshing = (async () => {
            try {
              const upd = await fetchItem(item.id);
              if (!upd) return;
              if (upd.text && upd.text.length > lastText.length) lastText = upd.text;
              if (upd.complete || upd.exists === false) itemComplete = true;
            } catch { /* keep waiting */ }
          })();
          try { await refreshing; } finally { refreshing = null; }
        };
        const takeChunk = () => {
          let start = cursor;
          while (start < lastText.length && lastText[start] === ' ') start += 1;
          if (start >= lastText.length) return { phrase: '', next: lastText.length };
          const rest = lastText.slice(start);
          const parts = splitSpeechPhrases(rest, 140);
          const phrase = parts[0] || '';
          if (!phrase) return { phrase: '', next: start };
          let next = (parts.length > 1 && rest.startsWith(phrase)) ? start + phrase.length : lastText.length;
          if (next <= start) next = start + phrase.length;
          return { phrase, next };
        };
        const waitDecision = async () => {
          while (playbackEpoch === speechEpoch) {
            if (session.bargeCommitted) return 'committed';
            if (session.bargePending) { await pause(40); continue; }
            if (voiceEngine.active && (voiceEngine.isUserSpeaking() || voiceEngine.phase === 'transcribing')) {
              await pause(50);
              continue;
            }
            return 'ready';
          }
          return 'cancelled';
        };
        setPlayDebug('synth-start', { text: String(text || '').slice(0, 80), streaming: !itemComplete, ctxState: playbackCtx ? playbackCtx.state : 'no-ctx' });
        clientTrace(api, (item && item.scopeSessionId) || '', 'play-start', { id: item && item.id, kind: item && item.kind, streaming: !itemComplete, complete: itemComplete, text });
        let ctx = getPlaybackContext();
        if (!ctx) {
          while (!itemComplete && playbackEpoch === speechEpoch) {
            await pause(150);
            await refreshItem();
          }
          return await playFallbackSpeech(lastText);
        }
        ensurePlaybackContextRunning(ctx);
        const nextBufferedPhrase = async () => {
          while (playbackEpoch === speechEpoch) {
            if (session.bargeCommitted) return { committed: true };
            const chunk = takeChunk();
            if (chunk.phrase) {
              cursor = chunk.next;
              const res = await synthesizeSpeechBuffer(api, chunk.phrase, ctx);
              if (!res || !res.ok) {
                clientTrace(api, (item && item.scopeSessionId) || '', 'play-synth-error', {
                  id: item && item.id, text: chunk.phrase.slice(0, 120), error: (res && (res.error || res.mime)) || 'empty',
                });
              }
              if (playbackEpoch !== speechEpoch) return { cancelled: true };
              if (session.bargeCommitted) return { committed: true };
              return { phrase: chunk.phrase, buffer: res && res.ok && res.buffer && res.buffer.duration ? res.buffer : null };
            }
            if (itemComplete) return null;
            await pause(70);
            await refreshItem();
          }
          return { cancelled: true };
        };
        if (voiceEngine.active) {
          const decision = await waitDecision();
          if (decision === 'committed') return { interrupted: true, fraction: 0, barged: true, preempted: true };
          if (decision === 'cancelled') return { interrupted: false, cancelled: true, fraction: 0 };
        }
        const firstRes = await nextBufferedPhrase();
        if (firstRes && firstRes.committed) return { interrupted: true, fraction: 0, barged: true, preempted: true };
        if (firstRes && firstRes.cancelled) return { interrupted: false, cancelled: true, fraction: 0 };
        if (!firstRes || !firstRes.buffer) {
          while (!itemComplete && playbackEpoch === speechEpoch) {
            await pause(100);
            await refreshItem();
          }
          if (session.bargeCommitted) return { interrupted: true, fraction: 0, barged: true, preempted: true };
          if (playbackEpoch !== speechEpoch) return { interrupted: false, cancelled: true, fraction: 0 };
          if (String(lastText || '').trim()) {
            clientTrace(api, (item && item.scopeSessionId) || '', 'play-fallback-tts', { id: item && item.id, reason: 'synth-unavailable', text: String(lastText).slice(0, 120) });
            return await playFallbackSpeech(lastText);
          }
          return { interrupted: false, fraction: 0 };
        }
        setPlayDebug('synth-done', { ok: true, duration: firstRes.buffer.duration });
        clientTrace(api, (item && item.scopeSessionId) || '', 'play-synth-done', { id: item && item.id, duration: firstRes.buffer.duration });
        let spokenChars = 0;
        let currentBuffer = firstRes.buffer;
        let currentPhrase = firstRes.phrase;
        let echoRatio = 0.05;
        let nextPromise = nextBufferedPhrase();
        for (let index = 0; ; index += 1) {
          if (playbackEpoch !== speechEpoch) {
            return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (session.bargeCommitted) {
            return { interrupted: true, fraction: fractionOf(spokenChars), barged: true };
          }
          if (voiceEngine.active && (session.bargePending || voiceEngine.isUserSpeaking() || voiceEngine.phase === 'transcribing')) {
            const decision = await waitDecision();
            if (decision === 'committed') return { interrupted: true, fraction: fractionOf(spokenChars), barged: true };
            if (decision === 'cancelled') return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (playbackEpoch !== speechEpoch) {
            return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (!currentPhrase) break;
          setPlayDebug('chunk-play', { index, chars: currentPhrase.length, duration: currentBuffer.duration, text: currentPhrase });
          clientTrace(api, (item && item.scopeSessionId) || '', 'play-chunk', { id: item && item.id, index, chars: currentPhrase.length, text: currentPhrase });
          const outcome = await playDecodedSpeech(ctx, currentBuffer, {
            api,
            item,
            text: currentPhrase,
            echoRatio,
            warmupMs: index === 0 ? HOTTEST.bargeWarmupMs : 80,
          });
          if (Number.isFinite(Number(outcome.echoRatio))) echoRatio = Number(outcome.echoRatio);
          if (outcome.cancelled) {
            return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (outcome.interrupted) {
            const fraction = fractionOf(spokenChars, currentPhrase.length, Number(outcome.fraction) || 0);
            return { ...outcome, fraction };
          }
          spokenChars += currentPhrase.length;
          const nextRes = await nextPromise;
          if (playbackEpoch !== speechEpoch) {
            return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (session.bargeCommitted || (nextRes && nextRes.committed)) {
            return { interrupted: true, fraction: fractionOf(spokenChars), barged: true };
          }
          if (nextRes && nextRes.cancelled) {
            return { interrupted: false, cancelled: true, fraction: fractionOf(spokenChars) };
          }
          if (!nextRes || !nextRes.buffer || !nextRes.phrase) break;
          currentBuffer = nextRes.buffer;
          currentPhrase = nextRes.phrase;
          nextPromise = nextBufferedPhrase();
        }
        if (session.bargeCommitted) return { interrupted: true, fraction: fractionOf(spokenChars), barged: true };
        return { interrupted: false, fraction: 1, echoRatio };
      };
      try {
        const out = await run();
        const result = (out && typeof out === 'object') ? out : { interrupted: false, fraction: 0 };
        try { Object.defineProperty(result, '__speechSession', { value: session, enumerable: false, configurable: true }); } catch { /* ignore */ }
        return result;
      } finally {
        if (activeSpeechSession === session) activeSpeechSession = null;
      }
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(reader.error || new Error('read error'));
        reader.readAsDataURL(blob);
      });
    }

    function rmsOfFloat(samples) {
      if (!samples || !samples.length) return 0;
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const v = samples[i];
        sum += v * v;
      }
      return Math.sqrt(sum / samples.length);
    }

    // Energy-domain echo subtraction: residual energy after removing the
    // speaker-reference energy predicted from the WASAPI loopback envelope.
    function echoResidualRms(rms, ref, ratio) {
      const echo = Math.max(0, Number(ref) || 0) * Math.max(0, Number(ratio) || 0);
      return Math.sqrt(Math.max(0, (Number(rms) || 0) ** 2 - echo ** 2));
    }

    function resampleFloat(samples, fromRate, toRate) {
      if (!samples || !samples.length || fromRate === toRate) return samples;
      const ratio = fromRate / toRate;
      const outLength = Math.max(1, Math.round(samples.length * toRate / fromRate));
      const out = new Float32Array(outLength);
      for (let i = 0; i < outLength; i += 1) {
        const pos = i * ratio;
        const i0 = Math.floor(pos);
        const i1 = Math.min(samples.length - 1, i0 + 1);
        const frac = pos - i0;
        out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
      }
      return out;
    }

    function encodeWavBlob(samples, sampleRate) {
      const pcm = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i += 1) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      const header = new ArrayBuffer(44);
      const view = new DataView(header);
      const writeStr = (offset, text) => {
        for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + pcm.byteLength, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, pcm.byteLength, true);
      return new Blob([header, pcm.buffer], { type: 'audio/wav' });
    }

    /**
     * Continuous hands-free voice conversation engine. Lives for the whole
     * client lifetime so switching DSH sessions does not stop the dialogue.
     * Mirrors the hot-test dialogue rules: room noise calibration, VAD with
     * pre-roll, energy/silence turn end, half-duplex wait before TTS, barge-in
     * while speaking, and automatic listening after every turn until the owner
     * presses «Прекратить».
     */
    class AudioBridge {
      constructor() {
        this.ws = null;
        this.connected = false;
        this.stopped = true;
        this.retryTimer = null;
        this.host = '127.0.0.1';
        this.port = 18083;
        this.lastMessageAt = 0;
        this.lastStatus = null;
        this.handlers = {};
      }

      async start(api, handlers = {}) {
        this.stopped = false;
        this.handlers = handlers || {};
        let port = this.port;
        try {
          if (api && typeof api.ensureLoopback === 'function') {
            const result = await api.ensureLoopback();
            if (result && Number(result.port)) port = Number(result.port);
          }
        } catch { /* helper may already be running; connect anyway */ }
        this.port = port;
        this.lastMessageAt = 0;
        this.connect();
      }

      connect() {
        if (this.stopped) return;
        if (this.ws && (this.connected || this.ws.readyState === 0)) return;
        try {
          const ws = new WebSocket('ws://' + this.host + ':' + this.port + '/ws');
          this.ws = ws;
          ws.onopen = () => {
            this.connected = true;
            this.lastMessageAt = performance.now();
            try { this.handlers.onOpen && this.handlers.onOpen(); } catch { /* ignore */ }
          };
          ws.onmessage = (event) => {
            this.lastMessageAt = performance.now();
            let message;
            try { message = JSON.parse(event.data); } catch { return; }
            if (!message || typeof message !== 'object') return;
            if (message.type === 'status') {
              this.lastStatus = message;
              try { this.handlers.onStatus && this.handlers.onStatus(message); } catch { /* ignore */ }
            } else {
              try { this.handlers.onEvent && this.handlers.onEvent(message); } catch { /* ignore */ }
            }
          };
          ws.onclose = () => {
            const wasConnected = this.connected;
            this.connected = false;
            if (this.ws === ws) this.ws = null;
            if (wasConnected) {
              try { this.handlers.onClose && this.handlers.onClose(); } catch { /* ignore */ }
            }
            this.scheduleRetry();
          };
          ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
        } catch {
          this.scheduleRetry();
        }
      }

      scheduleRetry() {
        if (this.stopped || this.retryTimer) return;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.connect();
        }, 120);
      }

      stop() {
        this.stopped = true;
        if (this.retryTimer) {
          clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
        if (this.ws) {
          try {
            this.ws.onopen = null;
            this.ws.onmessage = null;
            this.ws.onclose = null;
            this.ws.onerror = null;
            this.ws.close();
          } catch { /* ignore */ }
          this.ws = null;
        }
        this.connected = false;
        this.lastStatus = null;
        this.handlers = {};
      }

      fresh() {
        return !!this.connected && (performance.now() - this.lastMessageAt) < 2000;
      }
    }

    const audioBridge = new AudioBridge();

    function isContinuationCue(text) {
      const norm = String(text || '').toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[.,!?…;:—–-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!norm) return false;
      const words = norm.split(' ');
      if (words.length > 6) return false;
      const patterns = [
        /^(?:ну|да|ага|угу|ок|окей|хорошо)$/,
        /^(?:давай|дальше|продолжай|продолжи|рассказывай|говори|слушаю|валяй|поехали|погнали)(?:\s+(?:дальше|пожалуйста|продолжай|продолжи|рассказывай|говори))?$/,
        /^(?:ну|да|а|и|так|давай|продолжай|продолжи)\s+(?:дальше|продолжай|продолжи|рассказывай|говори|поехали|что там|что дальше)$/,
        /^(?:а|и|ну|так)\s+что\s+(?:там|дальше)$/,
        /^(?:что\s+там|что\s+дальше|дальше\s+что)$/,
        /^(?:не\s+останавливайся|продолжай\s+пожалуйста|рассказывай\s+дальше|говори\s+дальше|давай\s+дальше)$/,
      ];
      return patterns.some((rx) => rx.test(norm));
    }

    const voiceEngine = {
      active: false,
      phase: 'off',
      error: '',
      bands: new Array(12).fill(0),
      level: 0,
      threshold: 0,
      voiceSpeaking: false,
      partialText: '',
      api: null,
      scopeId: '',
      subscribers: new Set(),
      _snapshotSink: null,
      _starting: false,
      _generation: 0,
      _speechActive: false,
      _status: null,
      _lastEmit: 0,
      _connectTimer: null,
      _lastStatusAt: 0,
      _transcribingSince: 0,
      _stallTimer: null,

      subscribe(fn) {
        this.subscribers.add(fn);
        return () => this.subscribers.delete(fn);
      },
      snapshot() {
        const playbackActive = !!speechPlayback && speechPlayback.active;
        const status = this._status || {};
        return {
          active: this.active,
          phase: this.phase,
          error: this.error,
          bands: this.bands,
          level: this.level,
          threshold: this.threshold,
          partialText: this.partialText || '',
          voiceSpeaking: !!(this.voiceSpeaking || this._speechActive || this.phase === 'speech'),
          playback: playbackActive ? {
            active: true,
            elapsedMs: Math.max(0, (speechPlayback.ctx.currentTime - speechPlayback.startedAt) * 1000),
            durationMs: speechPlayback.duration * 1000,
            echoRatio: speechPlayback.echoRatio,
          } : null,
          loopback: audioBridge.fresh() ? {
            fresh: true,
            rms: Number(status.far_rms || 0),
          } : { fresh: false, rms: 0 },
          aec: {
            delayMs: Number(status.delay_ms || 0),
            erleDb: Number.isFinite(Number(status.erle_db)) ? Number(status.erle_db) : null,
            speechProbability: Number(status.speech_probability || 0),
            calibrating: !!status.calibrating,
          },
        };
      },
      _emit(force = false) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!force && now - this._lastEmit < 55) return;
        this._lastEmit = now;
        const snap = this.snapshot();
        for (const fn of this.subscribers) {
          try { fn(snap); } catch { /* ignore */ }
        }
      },
      setScope(scopeId, api) {
        if (api) this.api = api;
        if (scopeId !== undefined) this.scopeId = String(scopeId || '');
      },
      getScopeId() {
        return this.scopeId || '';
      },
      setSnapshotSink(fn) {
        this._snapshotSink = typeof fn === 'function' ? fn : null;
      },
      isUserSpeaking() {
        return !!(this.active && (this._speechActive || this.phase === 'speech'));
      },
      async preGuard() {
        if (!this.active) return false;
        if (this.phase === 'speech' || this._speechActive) return true;
        const started = performance.now();
        while (performance.now() - started < HOTTEST.preGuardMs) {
          await new Promise((resolveWait) => setTimeout(resolveWait, 40));
          if (!this.active) return false;
          if (this.phase === 'speech' || this._speechActive) return true;
        }
        return false;
      },
      applyStatus(message) {
        if (!this.active) return;
        this._lastStatusAt = performance.now();
        this._status = message;
        if (this._connectTimer) {
          clearTimeout(this._connectTimer);
          this._connectTimer = null;
        }
        this._speechActive = !!message.speech_active;
        if (message.phase === 'error') {
          this.phase = 'error';
          this.error = String(message.error || 'ошибка AEC-сервиса');
        } else if (message.phase) {
          this.phase = String(message.phase);
          if (this.error && this.phase !== 'error') this.error = '';
        }
        this.voiceSpeaking = this._speechActive || this.phase === 'speech';
        if (Array.isArray(message.bands) && message.bands.length) {
          this.bands = message.bands.slice(0, 12).map((value) => Math.max(0, Math.min(1, Number(value) || 0)));
        }
        if (Number.isFinite(Number(message.level))) {
          this.level = Math.max(0, Math.min(1, Number(message.level)));
        }
        if (Number.isFinite(Number(message.threshold))) {
          this.threshold = Number(message.threshold);
        }
        this._emit();
      },
      notifySpeculative(api, event) {
        try {
          if (!api || typeof api.voiceSpeculativeEvent !== 'function') return Promise.resolve(null);
          return Promise.resolve(api.voiceSpeculativeEvent(event)).catch(() => null);
        } catch { return Promise.resolve(null); }
      },
      async handleBridgeEvent(message, generation) {
        if (!message || !message.type) return;
        const api = this.api;
        const scopeId = this.scopeId || '';
        if (message.type === 'speech-start') {
          this._speechActive = true;
          this.voiceSpeaking = true;
          this.partialText = '';
          this._speculativeUtteranceSeq = (Number(this._speculativeUtteranceSeq) || 0) + 1;
          this._speculativeUtterance = `${Date.now().toString(36)}-${this._speculativeUtteranceSeq}`;
          this._transcribingSince = 0;
          if (this.phase !== 'error') this.phase = 'speech';
          clientTrace(api, scopeId, 'vad-speech-start', {
            source: 'python-aec3',
            rms: Number(message.rms || 0),
            prob: Number(message.prob || 0),
            delayMs: Number(message.delay_ms || 0),
          });
          await this.notifySpeculative(api, { type: 'speech-start', utteranceId: this._speculativeUtterance, at: Date.now() });
          const session = activeSpeechSession;
          if (session) {
            session.bargePending = true;
            const pb = (speechPlayback && speechPlayback.active) ? speechPlayback : null;
            let paused = false;
            if (pb && !pb.paused) paused = pauseSpeechPlayback(pb);
            if (pb) {
              session.pausedPlayback = pb;
              session.pausedFraction = Number(pb.pauseFraction) || 0;
            }
            clientTrace(api, scopeId, 'vad-barge-pause', {
              source: 'python-aec3',
              paused,
              fraction: Number(session.pausedFraction) || 0,
              playbackId: pb ? (pb.itemId || '') : '',
              itemId: session.item && session.item.id ? session.item.id : '',
              rms: Number(message.rms || 0),
              prob: Number(message.prob || 0),
            });
          }
          this._emit(true);
          return;
        }
        if (message.type === 'speech-end') {
          this._speechActive = false;
          this.voiceSpeaking = false;
          this._transcribingSince = performance.now();
          if (this.phase !== 'error') this.phase = 'transcribing';
          void this.notifySpeculative(api, { type: 'speech-end', utteranceId: this._speculativeUtterance || '', at: Date.now() });
          this._emit(true);
          return;
        }
        if (message.type === 'transcript-partial') {
          const partial = String(message.text || '').trim();
          if (partial) {
            this.partialText = partial;
            void this.notifySpeculative(api, { type: 'transcript-partial', utteranceId: this._speculativeUtterance || '', text: partial, at: Date.now() });
            this._emit(true);
          }
          return;
        }
        if (message.type === 'transcript') {
          const text = String(message.text || '').trim();
          const ms = Number(message.ms) || 0;
          clientTrace(api, scopeId, 'whisper-result', {
            ms,
            ok: true,
            text,
            engine: message.engine || 'gigaam',
            durationMs: Number(message.duration_ms) || 0,
            source: 'python-aec3',
          });
          await this.notifySpeculative(api, { type: 'transcript', utteranceId: this._speculativeUtterance || '', text, at: Date.now() });
          this._speechActive = false;
          this._transcribingSince = 0;
          const transcriptSession = activeSpeechSession;
          if (!text) {
            this.partialText = '';
            const dismissed = dismissBargeCandidate('empty');
            if (dismissed) {
              clientTrace(api, scopeId, 'vad-barge-dismissed', {
                reason: 'empty',
                itemId: transcriptSession && transcriptSession.item && transcriptSession.item.id ? transcriptSession.item.id : '',
              });
            }
            if (this.phase !== 'error') this.phase = 'listening';
            this._emit(true);
            return;
          }
          const normalized = text.toLowerCase().replace(/[.!?…]/g, '').replace(/\s+/g, ' ').trim();
          if (['прекратить разговор', 'завершить разговор', 'закончить разговор', 'выключить разговор', 'хватит разговаривать'].includes(normalized)) {
            try { dismissBargeCandidate('stop-phrase'); } catch { /* ignore */ }
            this.stop();
            return;
          }
          if (transcriptSession && !transcriptSession.bargeCommitted && isContinuationCue(text)) {
            const dismissed = dismissBargeCandidate('continue');
            if (dismissed) {
              clientTrace(api, scopeId, 'vad-barge-continue', {
                itemId: transcriptSession.item && transcriptSession.item.id ? transcriptSession.item.id : '',
                text: text.slice(0, 120),
              });
            }
            this.partialText = '';
            if (this.phase !== 'error') this.phase = 'listening';
            this._emit(true);
            return;
          }
          let waitInterrupt = null;
          if (transcriptSession && !transcriptSession.bargeCommitted) {
            const info = commitSpeechBarge();
            if (info && info.session === transcriptSession) {
              clientTrace(api, scopeId, 'vad-barge-in', {
                source: 'python-aec3',
                fraction: Number(info.fraction) || 0,
                playbackId: info.playback ? (info.playback.itemId || '') : '',
                itemId: transcriptSession.item && transcriptSession.item.id ? transcriptSession.item.id : '',
                text: text.slice(0, 160),
              });
            }
            waitInterrupt = transcriptSession.interruptSettled || null;
          } else if (transcriptSession && transcriptSession.interruptSettled) {
            waitInterrupt = transcriptSession.interruptSettled;
          }
          if (waitInterrupt) {
            try {
              await Promise.race([
                waitInterrupt,
                new Promise((resolveWait) => setTimeout(resolveWait, 1200)),
              ]);
            } catch { /* ignore */ }
          }
          clientTrace(api, scopeId, 'owner-message-send', { text });
          const started = Date.now();
          try {
            const after = api && typeof api.ownerMessage === 'function' ? await api.ownerMessage(text, scopeId) : null;
            clientTrace(api, scopeId, 'owner-message-returned', {
              ms: Date.now() - started,
              state: after && after.state,
              revision: after && after.revision,
            });
            if (after && typeof this._snapshotSink === 'function') {
              try { this._snapshotSink(after); } catch { /* ignore */ }
            }
            this.partialText = '';
          } catch (error) {
            clientTrace(api, scopeId, 'owner-message-error', { error: error && error.message ? error.message : String(error) });
            this.partialText = '';
            if (generation === this._generation) {
              this.error = error && error.message ? error.message : String(error);
              this._emit(true);
            }
          }
          if (generation === this._generation && this.active && this.phase !== 'error') {
            this.phase = 'listening';
            this._emit(true);
          }
          return;
        }
        if (message.type === 'transcript-error') {
          const error = String(message.error || 'ошибка распознавания');
          void this.notifySpeculative(api, { type: 'transcript-error', utteranceId: this._speculativeUtterance || '', at: Date.now() });
          clientTrace(api, scopeId, 'whisper-result', {
            ms: Number(message.ms) || 0,
            ok: false,
            text: '',
            error,
            source: 'python-aec3',
          });
          this._speechActive = false;
          this._transcribingSince = 0;
          this.partialText = '';
          const dismissed = dismissBargeCandidate('transcript-error');
          if (dismissed) clientTrace(api, scopeId, 'vad-barge-dismissed', { reason: 'transcript-error' });
          if (this.phase !== 'error') this.phase = 'listening';
          this.error = 'Ошибка распознавания: ' + error.slice(0, 220);
          this._emit(true);
          return;
        }
        if (message.type === 'error' || message.type === 'engine-error') {
          const error = String(message.error || 'ошибка AEC-сервиса');
          void this.notifySpeculative(api, { type: 'speech-cancelled', utteranceId: this._speculativeUtterance || '', at: Date.now() });
          this.partialText = '';
          this._transcribingSince = 0;
          const dismissed = dismissBargeCandidate('engine-error');
          if (dismissed) clientTrace(api, scopeId, 'vad-barge-dismissed', { reason: 'engine-error' });
          this.error = error;
          this.phase = 'error';
          clientTrace(api, scopeId, 'voice-engine-error', { error, source: 'python-aec3' });
          this._emit(true);
        }
      },
      start(api, scopeId) {
        if (this.active || this._starting) return;
        if (api) this.api = api;
        if (scopeId !== undefined) this.scopeId = String(scopeId || '');
        this._starting = false;
        this.error = '';
        this._speechActive = false;
        this._status = null;
        this._lastStatusAt = 0;
        this._transcribingSince = 0;
        this.voiceSpeaking = false;
        this.partialText = '';
        this.bands = new Array(12).fill(0);
        this.level = 0;
        const generation = ++this._generation;
        const bridgeApi = api || this.api;
        clientTrace(bridgeApi, this.scopeId || '', 'voice-start', { scopeId: this.scopeId || '', backend: 'python-aec3' });
        // Respond on the button press synchronously: the Python AEC helper is
        // prewarmed and already calibrated, so show active/listening at once
        // and attach the WebSocket in the background.
        this.active = true;
        this.phase = 'listening';
        if (this._stallTimer) clearInterval(this._stallTimer);
        this._stallTimer = setInterval(() => {
          if (!this.active || !audioBridge.connected) return;
          const now = performance.now();
          const last = this._lastStatusAt || 0;
          if (last && now - last > 3000) {
            const hadPause = !!(activeSpeechSession && activeSpeechSession.bargePending);
            const dismissed = dismissBargeCandidate('stall');
            clientTrace(this.api, this.scopeId || '', 'voice-stall-fallback', {
              ageMs: Math.round(now - last), phase: this.phase, speechActive: !!this._speechActive,
              bargePending: hadPause, dismissed,
            });
            if (dismissed) clientTrace(this.api, this.scopeId || '', 'vad-barge-dismissed', { reason: 'stall' });
            this._speechActive = false;
            this.voiceSpeaking = false;
            this.partialText = '';
            this._transcribingSince = 0;
            if (this.phase !== 'error') this.phase = 'listening';
            this._lastStatusAt = now;
            this._emit(true);
            return;
          }
          if (this.phase === 'transcribing' && this._transcribingSince && now - this._transcribingSince > 10000) {
            const dismissed = dismissBargeCandidate('transcribe-timeout');
            clientTrace(this.api, this.scopeId || '', 'voice-transcribe-timeout-fallback', {
              ageMs: Math.round(now - this._transcribingSince), dismissed, partialText: String(this.partialText || '').slice(0, 120),
            });
            this._transcribingSince = 0;
            this.partialText = '';
            if (this.phase !== 'error') this.phase = 'listening';
            this._emit(true);
          }
        }, 1000);
        this._emit(true);
        if (!bridgeApi || typeof bridgeApi.ensureLoopback !== 'function') {
          this.active = false;
          this.phase = 'error';
          this.error = 'API оператора недоступен';
          this._emit(true);
          return;
        }
        void audioBridge.start(bridgeApi, {
          onOpen: () => {
            if (generation !== this._generation) return;
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            if (this.active && this.phase !== 'error') this._emit(true);
          },
          onStatus: (message) => {
            if (this.active && generation === this._generation) this.applyStatus(message);
          },
          onEvent: (message) => {
            if (this.active && generation === this._generation) {
              void this.handleBridgeEvent(message, generation);
            }
          },
          onClose: () => {
            if (this.active && generation === this._generation) {
              const dismissed = dismissBargeCandidate('bridge-closed');
              if (dismissed) clientTrace(bridgeApi, this.scopeId || '', 'vad-barge-dismissed', { reason: 'bridge-closed' });
              this.error = 'AEC-сервис отключился';
              this.phase = 'error';
              this._emit(true);
            }
          },
        }).then(() => {
          if (generation !== this._generation) return;
          if (this._connectTimer) clearTimeout(this._connectTimer);
          this._connectTimer = setTimeout(() => {
            if (this.active && generation === this._generation && !audioBridge.connected) {
              this.error = 'AEC-сервис не отвечает на 127.0.0.1:18083';
              this.phase = 'error';
              this._emit(true);
            }
          }, 7000);
        }).catch((error) => {
          if (generation !== this._generation) return;
          this._starting = false;
          this.active = false;
          this.phase = 'error';
          this.error = error && error.message ? error.message : String(error);
          audioBridge.stop();
          this._emit(true);
        });
      },
      stop() {
        if (this.active || this._starting) {
          clientTrace(this.api, this.scopeId || '', 'voice-stop', { active: !!this.active, phase: this.phase, backend: 'python-aec3' });
        }
        this._starting = false;
        this._generation += 1;
        this.active = false;
        if (this._stallTimer) {
          clearInterval(this._stallTimer);
          this._stallTimer = null;
        }
        if (this._connectTimer) {
          clearTimeout(this._connectTimer);
          this._connectTimer = null;
        }
        this._speechActive = false;
        this._status = null;
        this._lastStatusAt = 0;
        this._transcribingSince = 0;
        this.voiceSpeaking = false;
        this.partialText = '';
        this.phase = 'off';
        this.error = '';
        this.bands = new Array(12).fill(0);
        this.level = 0;
        this.threshold = 0;
        audioBridge.stop();
        stopAudio();
        this._emit(true);
      },
      onPlaybackStarted() {
        // Echo cancellation and VAD live in the Python AEC3 service; playback
        // state is tracked by speechPlayback for UI and preGuard.
      },
      onPlaybackEnded() {
        // Nothing to reset here: the Python bridge keeps AEC/VAD continuity.
      },
    };

    try {
      window.__dvoVoiceDebug = () => {
        const snap = voiceEngine.snapshot();
        return {
          ...snap,
          status: voiceEngine._status || null,
          speechActive: voiceEngine._speechActive,
          bridgeConnected: audioBridge.connected,
          play: dvoDebug.play,
          poll: dvoDebug.poll,
        };
      };
    } catch { /* ignore */ }

    function useVoiceEngine() {
      const [state, setState] = useState(() => voiceEngine.snapshot());
      useEffect(() => {
        const unsubscribe = voiceEngine.subscribe(setState);
        setState(voiceEngine.snapshot());
        return unsubscribe;
      }, []);
      return state;
    }

    const stateLabel = (t, state) => {
      const key = 'states.' + state;
      const value = t(key);
      return value && value !== key ? value : String(state || '');
    };
    const fmtTime = (iso) => {
      try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
      catch { return ''; }
    };
    const toMs = (iso) => {
      const value = Date.parse(iso);
      return Number.isFinite(value) ? value : 0;
    };

    const MicIcon = ({ size = 17 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }),
      h('path', { d: 'M5 11a7 7 0 0 0 14 0' }),
      h('path', { d: 'M12 18v3M8.5 21h7' }));

    const StopIcon = ({ size = 15 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true },
      h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor' }));

    const SendIcon = ({ size = 16 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M12 19V5M6 11l6-6 6 6' }));

    const ResetIcon = ({ size = 15 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M4 12a8 8 0 1 0 2.3-5.7' }),
      h('path', { d: 'M4 4v5h5' }));

    const SettingsIcon = ({ size = 15 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z' }),
      h('path', { d: 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' }));

    const SpeakerOffIcon = ({ size = 15 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M11 5 6 9H3v6h3l5 4z' }),
      h('path', { d: 'M16 9l5 6M21 9l-5 6' }));

    const KeyboardIcon = ({ size = 15 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('rect', { x: 3, y: 6, width: 18, height: 12, rx: 2 }),
      h('path', { d: 'M7 10h.01M11 10h.01M15 10h.01M7 14h.01M17 14h.01M10 14h4' }));

    function AutoGrowTextarea({ value, onChange, disabled, className, placeholder }) {
      const ref = useRef(null);
      useEffect(() => {
        const el = ref.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = Math.max(126, el.scrollHeight + 2) + 'px';
      }, [value]);
      return h('textarea', {
        ref,
        className: className || 'dvo-textarea',
        value,
        onChange,
        disabled,
        placeholder,
        rows: 1,
        style: { overflowY: 'hidden' },
      });
    }

    function useOperatorOverview(api, sessionId, intervalMs = 2500) {
      const [overview, setOverview] = useState(null);
      useEffect(() => {
        let alive = true;
        let busy = false;
        let timer = null;
        const schedule = () => {
          if (!alive) return;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(load, Math.max(250, Number(intervalMs) || 2500));
        };
        const load = () => {
          if (!alive || busy) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { schedule(); return; }
          busy = true;
          api.overview(sessionId || '').then((value) => { if (alive) setOverview(value); }).catch(() => {}).finally(() => { busy = false; schedule(); });
        };
        load();
        return () => { alive = false; if (timer !== null) clearTimeout(timer); };
      }, [api, sessionId, intervalMs]);
      return overview;
    }

    function ComposerDock({ api: baseApi, t, open, sessionId, useInput }) {
      const api = useMemo(() => scopeApi(baseApi, sessionId), [baseApi, sessionId]);
      const overview = useOperatorOverview(api, sessionId || '');
      // Dock рендерится внутри разговора и получает штатный useInput.
      const readNativeInput = typeof useInput === 'function' ? useInput : (selector) => selector(undefined);
      const reactiveInput = readNativeInput((value) => value);
      useEffect(() => {
        nativeInputStore.hookSeen = typeof useInput === 'function';
        nativeInputStore.updates += 1;
        nativeInputStore.set(reactiveInput);
      }, [reactiveInput, useInput]);
      const quota = overview && overview.quota;
      if (!quota) return null;
      const unavailable = quota.kind === 'none' || quota.remainingPercent === null && quota.kind === 'quota';
      const shortWindow = quota.window === 'rolling' ? '5ч' : quota.window === 'weekly' ? 'нед' : quota.window === 'monthly' ? 'мес' : '';
      const compactLabel = quota.kind === 'quota' && quota.remainingPercent !== null && shortWindow
        ? `Q, ${shortWindow}: ${Math.round(Number(quota.remainingPercent) || 0)}%`
        : 'Q';
      const quotaTooltip = (() => {
        const lines = [];
        const windows = Array.isArray(overview.quotaWindows) ? overview.quotaWindows : [];
        if (windows.length) {
          lines.push('OpenCode Go');
          for (const item of windows) lines.push(`  ${item.label}: осталось ${Math.round(Number(item.remainingPercent) || 0)}%${item.resetLabel ? `, сброс ${item.resetLabel}` : ''}`);
        }
        const ds = overview.quotaDeepseek;
        if (ds) {
          lines.push('DeepSeek API');
          if (Array.isArray(ds.wallets) && ds.wallets.length) for (const wallet of ds.wallets) lines.push(`  ${wallet.total || '0'} ${wallet.currency || ''}: ${ds.available ? 'доступно' : 'недоступно'}`);
          else lines.push(`  ${ds.available ? 'доступно' : 'нет данных'}`);
        }
        if (Array.isArray(overview.quotaOtherProviders) && overview.quotaOtherProviders.length) {
          lines.push('Без публичной квоты: ' + overview.quotaOtherProviders.join(', '));
        }
        if (unavailable && !lines.length) lines.push((quota.title || t('quota')) + ': нет данных');
        lines.push('Нажмите, чтобы открыть все квоты');
        return lines.join('\n');
      })();
      const openAllQuotas = () => {
        try {
          const tabs = [...document.querySelectorAll('button,[role="tab"],a')];
          const tab = tabs.find((el) => el.offsetParent !== null && /^(квоты|quotas)$/i.test(String(el.textContent || '').trim()));
          if (tab) { tab.click(); return; }
        } catch { /* fall back to the operator panel */ }
        if (typeof open === 'function') open();
      };
      return h('button', {
        type: 'button', className: 'dvo-quotaDock',
        title: quotaTooltip,
        'aria-label': 'Q — все квоты',
        onClick: openAllQuotas,
      }, h('span', null, compactLabel));
    }

    let hudOpenSession = null;
    let hudFocusSession = null;
    const EMPTY_NATIVE_STATUS = new Map();

    /**
     * Единственный источник статусов — тот же uiSession.sessionStatus, который
     * читает нативная левая панель DSH. Порядок приоритета повторяет
     * sessionStatuses() из dsh-client-ui-workspace:
     * pendingInteraction → running → completionUnread (failed/done) → idle.
     */
    function nativeSessionView(entry) {
      if (!entry || typeof entry !== 'object') return null;
      if (entry.pendingInteraction) {
        const kind = typeof entry.pendingInteraction === 'string' ? entry.pendingInteraction : entry.pendingInteraction.kind;
        const label = kind === 'approval' ? 'Ожидает подтверждения' : kind === 'plan-review' ? 'План ждёт проверки' : kind === 'question' ? 'Ожидает ответа' : 'Ожидает внимания';
        return { tone: 'waiting', label };
      }
      if (entry.running === true) return { tone: 'running', label: 'Работает' };
      if (entry.completionUnread === true) return entry.completionFailed === true
        ? { tone: 'failed', label: 'Ошибка выполнения' }
        : { tone: 'done', label: 'Есть непрочитанный результат' };
      return { tone: '', label: 'Нет активной работы' };
    }

    function OperatorHud({ api: baseApi, t, useSessionStatus, useSessions }) {
      const api = useMemo(() => baseApi, [baseApi]);
      const overview = useOperatorOverview(api, '', 800);
      // Реактивный нативный id открытой сессии — рамка HUD не ждёт overview.
      const nativeSessions = typeof useSessions === 'function' ? useSessions((snapshot) => snapshot) : null;
      const reactiveCurrentId = (() => {
        try {
          return Object.values(nativeSessions?.byId || {}).find((row) => (row?.retainedBy?.mainView ?? 0) > 0)?.id || '';
        } catch { return ''; }
      })();
      latestAutofocusView = {
        at: Date.now(), stage: 'render', visible: ownerSessionId(), nativeView: reactiveCurrentId,
        requestId: overview?.openSessionRequest?.id || '', target: overview?.openSessionRequest?.sessionId || '',
        lastStage: latestAutofocusView?.stage, lastAttempt: latestAutofocusView?.attempt ?? null,
        lastStable: latestAutofocusView?.stable ?? null, lastCurrent: latestAutofocusView?.current ?? '',
        lease: { ...focusLeaseState },
      };
      const operatorPresence = overview && overview.operatorPresence ? overview.operatorPresence : null;
      useEffect(() => { operatorPresenceStore.set(operatorPresence); }, [operatorPresence]);
      const mode = useHudMode();
      const debugStatusLog = useDebugStatusLog();
      const voice = useVoiceEngine();
      const typing = useOwnerTyping();
      const displayStatusesRef = useRef({});
      // Штатный реактивный снимок InputShell DSH из моста ComposerDock:
      // { draft, draftRev, phase, ... }; DOM-опросов и input-событий нет.
      const nativeInput = useNativeInputSnapshot();
      const typingDetectorRef = useRef(null);
      if (typingDetectorRef.current === null) typingDetectorRef.current = createNativeTypingDetector();
      useEffect(() => {
        try {
          if (!nativeInput || typeof nativeInput !== 'object') {
            ownerTyping.debug.lastObservation = { at: Date.now(), hook: nativeInputStore.hookSeen, input: false, updates: nativeInputStore.updates };
            return;
          }
          const sid = ownerSessionId();
          const now = Date.now();
          const result = typingDetectorRef.current.observe({ sessionId: sid, draft: nativeInput.draft, draftRev: nativeInput.draftRev, phase: nativeInput.phase }, now);
          ownerTyping.debug.observations += 1;
          ownerTyping.debug.lastObservation = {
            at: now, hook: nativeInputStore.hookSeen, input: true, updates: nativeInputStore.updates, reason: result.reason, sid,
            draftLen: String(nativeInput.draft || '').length, rev: nativeInput.draftRev ?? null,
            phase: nativeInput.phase ?? null, typedNow: result.typedNow, active: result.active,
          };
          if (result.typedNow && sid) ownerTyping.mark(sid);
          else if (result.reason === 'not-editable' || result.reason === 'session-baseline') ownerTyping.clear();
        } catch (error) {
          ownerTyping.debug.lastError = { at: Date.now(), message: String(error && error.message ? error.message : error) };
        }
      }, [nativeInput]);
      // useSessionStatus — тот же root-hook, что читает левая панель DSH.
      // Селектор возвращает весь Map; пока патч не загружен, работает пустой.
      const nativeStatuses = typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot) : EMPTY_NATIVE_STATUS;
      useEffect(() => {
        const report = () => {
          try {
            if (!nativeStatuses || typeof nativeStatuses.forEach !== 'function' || typeof api.reportNativeStatus !== 'function') return;
            const payload = {};
            nativeStatuses.forEach((entry, sessionId) => {
              if (!entry || !sessionId) return;
              const pending = entry.pendingInteraction;
              payload[sessionId] = {
                running: entry.running === true,
                pendingInteraction: pending ? (typeof pending === 'string' ? pending : String(pending.kind || 'pending')) : null,
                completionUnread: entry.completionUnread === true,
                completionFailed: entry.completionFailed === true,
              };
            });
            Promise.resolve(api.reportNativeStatus(JSON.stringify({
              statuses: payload,
              typing: { sessionId: ownerTyping.sessionId, at: ownerTyping.at },
              displayStatuses: displayStatusesRef.current,
              autofocusView: latestAutofocusView,
              viewSessionId: ownerSessionId(),
            }))).catch(() => {});
          } catch { /* heartbeat must not affect HUD */ }
        };
        report();
        const timer = setInterval(report, 1000);
        return () => clearInterval(timer);
      }, [api, nativeStatuses]);
      // Публикуем те же подписи/тона, что HUD показывает в строках, для левой панели.
      const rowStatusViews = {};
      if (overview && Array.isArray(overview.sessions)) {
        for (const item of overview.sessions) {
          const entry = (() => {
            try {
              if (nativeStatuses instanceof Map) return nativeStatuses.get(item.sessionId) || null;
              return nativeStatuses && typeof nativeStatuses === 'object' ? nativeStatuses[item.sessionId] || null : null;
            } catch { return null; }
          })();
          const nativeView = nativeSessionView(entry);
          const typingHere = typing.active && typing.sessionId === item.sessionId;
          const customView = operatorCustomViewFor(item, nativeView, operatorPresence, typingHere);
          const tone = customView ? customView.tone : (nativeView ? nativeView.tone : '');
          const label = customView ? customView.label : (nativeView ? nativeView.label : item.status);
          rowStatusViews[item.sessionId] = `${tone || 'idle'}\t${label || 'Нет активной работы'}`;
        }
      }
      displayStatusesRef.current = rowStatusViews;
      const rowStatusSignature = JSON.stringify(rowStatusViews);
      useEffect(() => { rowStatusStore.set(rowStatusViews); }, [rowStatusSignature]);
      const focusRequestId = overview && overview.openSessionRequest ? String(overview.openSessionRequest.id || '') : '';
      const focusRequestSession = overview && overview.openSessionRequest ? String(overview.openSessionRequest.sessionId || '') : '';
      const focusSeenRef = useRef('');
      useEffect(() => {
        if (!focusRequestId || !focusRequestSession || focusSeenRef.current === focusRequestId) return;
        focusSeenRef.current = focusRequestId;
        if (typeof focusTrace === 'function') focusTrace('autofocus-request-seen', { requestId: focusRequestId, target: focusRequestSession, visible: ownerSessionId(), nativeView: reactiveCurrentId });
        latestAutofocusView = { ...latestAutofocusView, stage: 'seen', requestId: focusRequestId, target: focusRequestSession, lastStage: 'seen' };
        Promise.resolve(typeof hudFocusSession === 'function' ? hudFocusSession(focusRequestSession) : false)
          .then((opened) => {
            latestAutofocusView = { ...latestAutofocusView, stage: opened ? 'confirmed' : 'failed', lastStage: opened ? 'confirmed' : 'failed', lastCurrent: ownerSessionId() };
            if (typeof focusTrace === 'function') focusTrace('autofocus-result', { requestId: focusRequestId, target: focusRequestSession, opened, visible: ownerSessionId(), nativeView: reactiveCurrentId });
            if (!opened) { focusSeenRef.current = ''; return; }
            return api.ackOpenSession(focusRequestId).then((ack) => {
              latestAutofocusView = { ...latestAutofocusView, stage: 'acked', lastStage: 'acked' };
              if (typeof focusTrace === 'function') focusTrace('autofocus-ack', { requestId: focusRequestId, target: focusRequestSession, ack });
              return ack;
            });
          })
          .catch((error) => { focusSeenRef.current = ''; if (typeof focusTrace === 'function') focusTrace('autofocus-error', { requestId: focusRequestId, target: focusRequestSession, error: String(error?.message || error) }); });
      }, [focusRequestId, focusRequestSession, api]);
      const expanded = mode === 'expanded';
      const [islandBox, setIslandBox] = useState({ top: 136, width: null, left: null });
      const hudRootRef = useRef(null);
      const hudVisible = !!overview && mode !== 'hidden';
      useEffect(() => {
        let observed = null;
        let resizeObserver = null;
        const measure = () => {
          try {
            const visible = [...document.querySelectorAll('[data-conversation-session]')].filter((el) => el.offsetParent !== null);
            const nodes = visible.map((el) => ({ el, rect: el.getBoundingClientRect() })).filter((item) => item.rect.width > 240 && item.rect.height > 100);
            nodes.sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height));
            const chosen = nodes[0];
            if (chosen && chosen.el !== observed) {
              if (resizeObserver) resizeObserver.disconnect();
              observed = chosen.el;
              if (typeof ResizeObserver !== 'undefined') {
                resizeObserver = new ResizeObserver(() => measure());
                resizeObserver.observe(observed);
              }
            }
            const rect = chosen && chosen.rect;
            if (rect && Number.isFinite(rect.top) && Number.isFinite(rect.width) && rect.top > 30 && rect.top < 400 && rect.width > 240) {
              const next = {
                top: Math.max(136, Math.min(400, Math.round(rect.top + 28))),
                width: Math.max(240, Math.round(rect.width) - 28),
                left: Math.round(rect.left + rect.width / 2),
              };
              setIslandBox((prev) => (prev.top === next.top && prev.width === next.width && prev.left === next.left ? prev : next));
            }
          } catch { /* keep the CSS fallback below the header */ }
        };
        measure();
        window.addEventListener('resize', measure);
        const timer = setInterval(measure, 700);
        return () => { window.removeEventListener('resize', measure); clearInterval(timer); if (resizeObserver) resizeObserver.disconnect(); };
      }, []);
      // HUD живёт в shell.overlay и позиционируется fixed. Сдвигаем сам
      // scrollport разговора ниже HUD на его фактическую высоту: область
      // обзора начинается под панелью, поэтому ни верхний контент (включая
      // субагентов), ни прокручиваемые строки не рисуются за ней.
      useEffect(() => {
        if (!hudVisible) return undefined;
        let scroller = null;
        let originalMarginTop = '';
        let lastApplied = '';
        let frame = 0;
        const restore = () => {
          if (!scroller) return;
          try {
            scroller.style.marginTop = originalMarginTop;
          } catch { /* ignore */ }
          scroller = null;
          originalMarginTop = '';
          lastApplied = '';
        };
        const apply = () => {
          try {
            const root = hudRootRef.current;
            const visible = [...document.querySelectorAll('[data-conversation-session]')].filter((el) => el.offsetParent !== null);
            const nodes = visible.map((el) => ({ el, rect: el.getBoundingClientRect() }))
              .filter((item) => item.rect.width > 240 && item.rect.height > 100)
              .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height));
            const chosen = nodes[0];
            const nextScroller = chosen ? chosen.el.querySelector('[data-conversation-scroll]') : null;
            if (nextScroller !== scroller) {
              restore();
              scroller = nextScroller;
              if (scroller) {
                originalMarginTop = scroller.style.marginTop || '';
              }
            }
            if (!root || !scroller || !chosen) return;
            const rootRect = root.getBoundingClientRect();
            // Считаем от неподвижной рамки разговора, а не от уже сдвинутого
            // scrollport, чтобы отступ не осциллировал между тиками.
            const clearance = Math.max(0, Math.ceil(rootRect.bottom - chosen.rect.top + 12));
            const nextValue = clearance > 0 ? `${clearance}px` : '';
            if (nextValue === lastApplied) return;
            scroller.style.marginTop = nextValue || originalMarginTop;
            lastApplied = nextValue;
          } catch { /* layout reservation is best-effort */ }
        };
        const schedule = () => {
          if (frame) return;
          try { frame = requestAnimationFrame(() => { frame = 0; apply(); }); } catch { apply(); }
        };
        apply();
        const timer = setInterval(schedule, 300);
        window.addEventListener('resize', schedule);
        let observer = null;
        try {
          const root = hudRootRef.current;
          if (root && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(schedule);
            observer.observe(root);
          }
        } catch { /* ignore */ }
        return () => {
          clearInterval(timer);
          window.removeEventListener('resize', schedule);
          if (frame) { try { cancelAnimationFrame(frame); } catch { /* ignore */ } }
          if (observer) { try { observer.disconnect(); } catch { /* ignore */ } }
          restore();
        };
      }, [hudVisible]);
      if (!overview || mode === 'hidden') return null;
      const sessions = Array.isArray(overview.sessions) ? overview.sessions : [];
      const active = sessions.filter((item) => item.active).length;
      const statusLogs = overview.statusLogs && typeof overview.statusLogs === 'object' ? overview.statusLogs : {};
      const nativeOf = (item) => {
        try {
          if (nativeStatuses instanceof Map) return nativeStatuses.get(item.sessionId) || null;
          return nativeStatuses && typeof nativeStatuses === 'object' ? nativeStatuses[item.sessionId] || null : null;
        } catch { return null; }
      };
      const unreadCount = sessions.filter((item) => nativeOf(item) ? nativeOf(item).completionUnread === true : item.unread).length;
      const quota = overview.quota || {};
      const usage = overview.contextUsage || {};
      const micReady = !!overview.voiceReady;
      const micUsable = micReady || voice.active;
      const voicePhaseText = voice.active
        ? ({ starting: 'запуск…', calibrating: 'настраиваю…', listening: 'слушаю…', speech: 'говорю…', transcribing: 'распознаю…', error: 'ошибка' }[voice.phase] || 'слушаю…')
        : (voice.phase === 'error' ? 'ошибка микрофона' : '');
      const stateTone = (item, nativeView) => {
        if (nativeView) return nativeView.tone;
        const status = String(item.status || '');
        if (item.unread) return 'done unread';
        if (/ошибк|прерван/i.test(status)) return 'failed';
        if (/ждёт|ожида|требует проверки/i.test(status)) return 'waiting';
        if (/работает|выполняется/i.test(status)) return 'running';
        if (/результат|готов|done/i.test(status)) return 'done';
        if (item.active) return 'running';
        return '';
      };
      const toggleHudMic = () => {
        if (voiceEngine.active) {
          try { voiceEngine.stop(); } catch { /* ignore */ }
          try { stopAudio(); } catch { /* ignore */ }
          try { Promise.resolve(api.stopSpeech()).catch(() => {}); } catch { /* ignore */ }
          return;
        }
        if (!micReady) return;
        try { voiceEngine.start(api); } catch { /* microphone errors are shown in the HUD state chip */ }
      };
      const plainTitle = (value) => String(value || '').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'Без названия';
      const hudVoiceStyle = {};
      if (voice.active) {
        const level = Math.max(0, Math.min(1, Number(voice.level) || 0));
        const bands = Array.isArray(voice.bands) ? voice.bands : [];
        const avg = bands.length ? bands.reduce((sum, value) => sum + value, 0) / bands.length : 0;
        hudVoiceStyle['--dvo-grad-pos'] = Math.round(level * 170) + '%';
        hudVoiceStyle['--dvo-hue'] = Math.round(level * 95 + avg * 70) + 'deg';
      }
      return h('div', { ref: hudRootRef, className: 'dvo-island', 'data-dsh-voice-operator-hud': '1', style: { pointerEvents: 'auto', '--dvo-island-top': `${islandBox.top}px`, ...(islandBox.width === null ? {} : { width: `${islandBox.width}px` }), ...(islandBox.left === null ? {} : { left: `${islandBox.left}px` }) } },
        h('div', {
          className: 'dvo-islandPill dvo-islandPillInteractive' + (voice.active ? ' voice-active' : '') + (voice.active && voice.voiceSpeaking ? ' voice-speaking' : ''), role: 'button', tabIndex: 0, 'data-active': active > 0 ? 'true' : 'false',
          style: hudVoiceStyle,
          'aria-expanded': expanded, title: expanded ? t('hudCollapse') : t('hudExpand'),
          onClick: () => hudMode.set(expanded ? 'compact' : 'expanded'),
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              hudMode.set(expanded ? 'compact' : 'expanded');
            }
          },
        },
          h('span', { className: 'dvo-islandOrb', 'aria-hidden': true }),
          h('span', { className: 'dvo-islandPillBody' },
            h('span', { className: 'dvo-islandTitle' }, t('hudBrand')),
            h('span', { className: 'dvo-islandKpi' }, h('span', { className: 'dvo-islandMetric' }, t('hudLive')), h('b', null, `${active}/${sessions.length}`)),
            h('span', { className: 'dvo-islandKpi' }, h('span', { className: 'dvo-islandMetric' }, t('hudContext')), h('b', null, `${Number(usage.percent) || 0}%`)),
            voicePhaseText ? h('span', { className: 'dvo-islandVoiceState' + (voice.active ? ' on' : ' error'), role: 'status', 'aria-live': 'polite' }, voicePhaseText) : null,
            unreadCount ? h('span', { className: 'dvo-islandBadge ok' }, `${t('hudUnread')}: ${unreadCount}`) : null),
          h('span', { className: 'dvo-islandDock' },
            operatorPresence && operatorPresence.compaction ? h('span', { className: 'dvo-islandBadge compacting', title: 'DSH сжимает историю контекста' }, operatorPresence.compaction.label) : null,
            operatorPresence && operatorPresence.restart ? h('span', { className: 'dvo-islandBadge restart', title: 'DSH перезапустится после подтверждённого общего бездействия' }, operatorPresence.restart.label) : null,
            h('button', {
              type: 'button', className: 'dvo-islandMic' + (voice.active ? ' active' : ''),
              disabled: !micUsable,
              title: !micReady && !voice.active ? 'Модель ещё не загружена — сначала загрузите её в настройках оператора' : (voice.active ? 'Остановить запись' : 'Начать запись'),
              'aria-label': !micReady && !voice.active ? 'Микрофон недоступен: модель не загружена' : (voice.active ? 'Остановить запись' : 'Начать запись'),
              'aria-pressed': !!voice.active,
              onClick: (event) => { event.stopPropagation(); toggleHudMic(); },
              onKeyDown: (event) => event.stopPropagation(),
            }, h(MicIcon, { size: 17 }))),
          h('span', { className: 'dvo-islandChevron', 'aria-hidden': true },
            h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
              h('path', { d: 'm6 9 6 6 6-6' })))),
        expanded ? h('div', { className: 'dvo-islandExpanded', role: 'region', 'aria-label': t('hudTitle') },
          h('div', { className: 'dvo-islandMetric', style: { padding: '2px 9px 6px', fontSize: '10px', letterSpacing: '.08em', textTransform: 'uppercase' } }, t('hudToday')),
          Array.isArray(overview.quotaWindows) && overview.quotaWindows.length ? h('div', { className: 'dvo-islandQuotaStrip' },
            h('span', null, 'OpenCode Go:'),
            overview.quotaWindows.map((item) => h('span', { key: item.key }, `${item.label}: ${Math.round(Number(item.remainingPercent) || 0)}%`))) : null,
          sessions.length ? sessions.map((item) => {
            const isOpenNow = reactiveCurrentId ? item.sessionId === reactiveCurrentId : !!item.current;
            const nativeView = nativeSessionView(nativeOf(item));
            // Компактирование показываем и поверх running; остальные кастомные — поверх нейтрального idle.
            // Приоритет: Компактирование… → Печать… → Отработка инбокса → Ждёт рестарта.
            const typingHere = typing.active && typing.sessionId === item.sessionId;
            const customView = operatorCustomViewFor(item, nativeView, operatorPresence, typingHere);
            const shownStatus = customView ? customView.label : (nativeView ? nativeView.label : item.status);
            const shownTone = customView ? customView.tone : stateTone(item, nativeView);
            const shownAction = customView && item.action === 'ход завершён' ? '' : item.action;
            const actionNorm = String(shownAction || '').trim().toLocaleLowerCase('ru');
            const statusNorm = String(shownStatus || '').trim().toLocaleLowerCase('ru');
            const visibleAction = actionNorm && actionNorm !== statusNorm ? shownAction : '';
            const logEntries = Array.isArray(statusLogs[item.sessionId]) ? statusLogs[item.sessionId].slice(-4) : [];
            const logTitle = logEntries.length
              ? logEntries.map((entry) => `${formatStatusLogTime(entry.at)} ${entry.label}`).join('\n')
              : shownStatus;
            return h('button', {
              key: item.sessionId, type: 'button', className: 'dvo-islandRow' + (isOpenNow ? ' current' : ''),
              title: `Перейти в сессию «${plainTitle(item.title)}»`,
              'aria-label': `Перейти в сессию «${plainTitle(item.title)}»`,
              onClick: () => { try { if (typeof hudOpenSession === 'function') void hudOpenSession(item.sessionId); } catch { /* ignore */ } },
            },
              h('span', { className: 'dvo-islandDot ' + shownTone, title: shownStatus || item.action || '', 'aria-label': shownStatus || '' }),
              h('span', { className: 'dvo-islandMain' },
                h('span', { className: 'dvo-islandTitleLine' },
                  h('span', { className: 'dvo-islandName' }, plainTitle(item.title))),
                visibleAction ? h('span', { className: 'dvo-islandAction' }, visibleAction) : null),
              debugStatusLog ? h('span', {
                className: 'dvo-islandStatusLog', role: 'log', 'aria-label': `${t('hudStatusLog')}: ${plainTitle(item.title)}`,
                title: logTitle || '',
              },
              logEntries.length
                ? logEntries.map((entry, index) => {
                  const tone = String(entry.tone || 'idle').replace(/[^a-z_-]/gi, '') || 'idle';
                  const timeText = formatStatusLogTime(entry.at);
                  return h('span', {
                    key: `${entry.at}-${index}`, className: `dvo-islandLogLine dvo-log-${tone}${index === logEntries.length - 1 ? ' latest' : ''}`,
                    title: `${timeText} ${entry.label}`,
                  },
                    h('time', { className: 'dvo-islandLogTime', dateTime: new Date(Number(entry.at)).toISOString() }, timeText),
                    h('span', { className: 'dvo-islandLogLabel' }, entry.label));
                })
                : h('span', { className: 'dvo-islandState' }, shownStatus)) : h('span', { className: 'dvo-islandState', title: logTitle || '' }, shownStatus),
              h('span', { className: 'dvo-islandJumpGlyph', 'aria-hidden': true }, '↗'));
          }) : h('div', { className: 'dvo-islandEmpty' }, t('hudNoSessions'))) : null);
    }

    function HudHeaderButton({ t }) {
      const mode = useHudMode();
      const hidden = mode === 'hidden';
      const title = hidden ? t('hudShow') : t('hudHide');
      return h('button', {
        type: 'button', className: 'dvo-hudHeaderBtn', title, 'aria-label': title,
        onClick: () => hudMode.set(hidden ? 'expanded' : 'hidden'),
      }, h('span', null, 'HUD'), h('span', { 'aria-hidden': true }, hidden ? '▾' : '▴'));
    }

    function SessionTypingLeading({ sessionId }) {
      const raw = useRowStatusView(sessionId);
      if (!raw) return null;
      const [tone, label] = raw.split('\t');
      return h('span', { className: 'dvo-nativeTyping ' + tone, role: 'status', 'aria-label': label, title: label },
        h('span', { className: 'dvo-nativeTypingDot', 'aria-hidden': true }));
    }

    function SessionRowStatus({ sessionId }) {
      const raw = useRowStatusView(sessionId);
      if (!raw) return null;
      const [tone, label] = raw.split('\t');
      return h('span', { className: 'dvo-nativeRowStatus dvo-tone-' + tone, title: label, 'aria-label': label }, label);
    }

    function OperatorPanel({ api: baseApi, t, sessionId }) {
      const api = useMemo(() => scopeApi(baseApi, sessionId), [baseApi, sessionId]);
      const voice = useVoiceEngine();
      const [snap, setSnap] = useState(null);
      const [err, setErr] = useState('');
      const [draftText, setDraftText] = useState('');
      const [input, setInput] = useState('');
      const [customAnswer, setCustomAnswer] = useState('');
      const [busy, setBusy] = useState('');
      const [showInput, setShowInput] = useState(false);
      const [showSettings, setShowSettings] = useState(false);
      const [settingsModel, setSettingsModel] = useState('');
      const [settingsContext, setSettingsContext] = useState('');
      const [settingsNote, setSettingsNote] = useState('');
      const [modelLoaded, setModelLoaded] = useState(false);
      const [allLoaded, setAllLoaded] = useState(false);
      const draftKeyRef = useRef('');
      const feedScrollRef = useRef(null);
      const rootRef = useRef(null);
      const unreadAckRef = useRef(false);
      const autoCloseSettingsRef = useRef(false);
      const prevOwnerCountRef = useRef(null);
      const [showBriefDetails, setShowBriefDetails] = useState(false);

      useEffect(() => {
        setSnap(null);
        setErr('');
        setInput('');
        setDraftText('');
        setCustomAnswer('');
        setShowSettings(false);
        setShowBriefDetails(false);
        draftKeyRef.current = '';
        autoCloseSettingsRef.current = false;
        prevOwnerCountRef.current = null;
      }, [sessionId]);

      useEffect(() => {
        const onShowBriefDetails = () => setShowBriefDetails(true);
        window.addEventListener('dvo:show-brief-details', onShowBriefDetails);
        return () => window.removeEventListener('dvo:show-brief-details', onShowBriefDetails);
      }, []);

      useEffect(() => {
        const syncScope = () => {
          const el = rootRef.current;
          if (!el || el.offsetParent === null) return;
          voiceEngine.setScope(sessionId, baseApi);
          voiceEngine.setSnapshotSink((value) => { if (value) setSnap(value); });
        };
        syncScope();
        const timer = setInterval(syncScope, 600);
        return () => clearInterval(timer);
      }, [baseApi, sessionId]);

      const refresh = useCallback(async () => {
        try {
          const value = await api.snapshot();
          setSnap(value);
          setErr('');
          if (value && value.unreadResult && rootRef.current && rootRef.current.offsetParent !== null && !unreadAckRef.current) {
            unreadAckRef.current = true;
            api.ackResultNotice().then((after) => { if (after) setSnap(after); }).catch(() => {}).finally(() => {
              setTimeout(() => { unreadAckRef.current = false; }, 1500);
            });
          }
          return value;
        } catch (error) {
          setErr(String(error && error.message ? error.message : error));
          return null;
        }
      }, [api]);

      useEffect(() => {
        let alive = true;
        let inFlight = false;
        const load = () => {
          if (!alive || inFlight) return;
          inFlight = true;
          Promise.resolve(refresh()).catch(() => {}).finally(() => { inFlight = false; });
        };
        load();
        const timer = setInterval(load, 300);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [refresh]);

      useEffect(() => {
        if (!snap || !snap.options) return;
        setSettingsModel(String(snap.options.operatorModel || ''));
        setSettingsContext(String(snap.options.contextTokens || ''));
      }, [snap && snap.options && snap.options.operatorModel, snap && snap.options && snap.options.contextTokens]);

      const prevAllLoadedRef = useRef(false);
      useEffect(() => {
        const now = !!allLoaded;
        const was = prevAllLoadedRef.current;
        prevAllLoadedRef.current = now;
        if (now && !was) {
          // Full initialization finished: the helper is already warm, so the
          // Talk button becomes active immediately and the owner can speak at
          // once without pressing anything else.
          autoCloseSettingsRef.current = true;
          try {
            if (!voiceEngine.active) {
              void voiceEngine.start(baseApi, sessionId);
              voiceEngine.setScope(sessionId, baseApi);
              voiceEngine.setSnapshotSink((value) => { if (value) setSnap(value); });
            }
          } catch { /* ignore */ }
        } else if (!now && was && voiceEngine.active) {
          try { voiceEngine.stop(); } catch { /* ignore */ }
          try { stopAudio(); } catch { /* ignore */ }
          try { Promise.resolve(api.stopSpeech()).catch(() => {}); } catch { /* ignore */ }
        }
      }, [allLoaded, api, baseApi, sessionId]);

      const selectedOperatorModel = settingsModel || (snap && snap.options && snap.options.operatorModel) || '';
      useEffect(() => {
        if (!selectedOperatorModel) {
          setModelLoaded(false);
          setAllLoaded(false);
          return undefined;
        }
        let alive = true;
        const check = async () => {
          try {
            const status = await api.modelStatus(selectedOperatorModel);
            if (alive && status) {
              setModelLoaded(!!status.modelLoaded);
              setAllLoaded(!!status.allLoaded);
            }
          } catch (error) {
            clientTrace(api, sessionId || '', 'model-status-error', { error: error && error.message ? error.message : String(error) });
          }
        };
        check();
        const timer = setInterval(check, 1500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [selectedOperatorModel, api, sessionId]);

      useEffect(() => {
        const draft = snap && snap.draft;
        if (draft) {
          const key = draft.id + ':' + draft.hash;
          if (key !== draftKeyRef.current) {
            draftKeyRef.current = key;
            setDraftText(draft.ownerRequest || draft.briefText || '');
          }
        } else {
          draftKeyRef.current = '';
          setDraftText('');
        }
      }, [snap && snap.draft && snap.draft.id, snap && snap.draft && snap.draft.hash]);

      const ownerTranscriptCount = snap && Array.isArray(snap.transcript)
        ? snap.transcript.reduce((count, item) => count + (item && item.role === 'owner' ? 1 : 0), 0)
        : 0;
      const livePartialText = voice && voice.active ? String(voice.partialText || '').trim() : '';
      useEffect(() => {
        if (!snap) return;
        const prev = prevOwnerCountRef.current;
        prevOwnerCountRef.current = ownerTranscriptCount;
        const ownerIncreased = prev !== null && ownerTranscriptCount > prev;
        if (autoCloseSettingsRef.current && (ownerIncreased || livePartialText)) {
          autoCloseSettingsRef.current = false;
          setShowSettings(false);
        }
      }, [ownerTranscriptCount, livePartialText, snap]);
      const feedLength = (snap ? (snap.transcript ? snap.transcript.length : 0) + (snap.highlights ? snap.highlights.length : 0) : 0) + (livePartialText ? 1 : 0);
      const feedChars = (snap && Array.isArray(snap.transcript) ? snap.transcript.reduce((sum, item) => sum + String((item && item.text) || '').length, 0) : 0) + livePartialText.length;
      useEffect(() => {
        const el = feedScrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      }, [feedLength, feedChars, snap && snap.state]);

      const run = async (name, action) => {
        setBusy(name);
        setErr('');
        try {
          const result = await action();
          if (result) setSnap(result);
          else await refresh();
        } catch (error) {
          setErr(String(error && error.message ? error.message : error));
        } finally {
          setBusy('');
        }
      };

      const sendText = async () => {
        const text = input.trim();
        if (!text) return;
        setInput('');
        await run('send', async () => api.ownerMessage(text));
      };

      const startConversation = async () => {
        if (voiceEngine.active) return;
        if (!allLoaded || !!(snap && snap.modelLoad && snap.modelLoad.active)) {
          setErr(t('talkNeedsModel'));
          return;
        }
        setErr('');
        try {
          await voiceEngine.start(baseApi, sessionId);
          voiceEngine.setScope(sessionId, baseApi);
          voiceEngine.setSnapshotSink((value) => { if (value) setSnap(value); });
        } catch (error) {
          setErr(String(error && error.message ? error.message : error));
        }
      };
      const stopConversation = () => {
        try { voiceEngine.stop(); } catch { /* ignore */ }
        try { stopAudio(); } catch { /* ignore */ }
        try { Promise.resolve(api.stopSpeech()).catch(() => {}); } catch { /* ignore */ }
      };

      const updateDraft = async () => {
        if (!snap || !snap.draft) return;
        const text = draftText.trim();
        await run('draft', async () => {
          const updated = await api.updateDraft(text);
          draftKeyRef.current = updated.draft ? updated.draft.id + ':' + updated.draft.hash : '';
          return updated;
        });
      };

      const confirmAndRun = async () => {
        if (!snap || !snap.draft) return;
        await run('confirm', async () => {
          let current = snap;
          const currentOwner = snap.draft.ownerRequest || snap.draft.briefText || '';
          if (draftText.trim() && draftText.trim() !== currentOwner.trim()) {
            current = await api.updateDraft(draftText.trim());
            draftKeyRef.current = current.draft ? current.draft.id + ':' + current.draft.hash : '';
          }
          if (!current || !current.draft) throw new Error('черновик брифа пропал');
          return api.confirmBrief(current.draft.id, current.draft.hash);
        });
      };

      const setOption = async (patch) => {
        await run('options', () => api.updateOptions(JSON.stringify(patch)));
      };

      const cancelTask = () => run('cancel', () => api.cancelTask('отменено хозяином'));
      const resetTask = () => run('reset', () => api.resetTask());
      const stopReading = () => {
        try { stopAudio(); } catch { /* ignore */ }
        try { Promise.resolve(api.stopSpeech()).catch(() => {}); } catch { /* ignore */ }
      };
      const settingsPatch = () => {
        const patch = {};
        if (!snap || !snap.options) return patch;
        if (settingsModel && settingsModel !== String(snap.options.operatorModel || '')) patch.operatorModel = settingsModel;
        const contextValue = Number(settingsContext);
        const allowedContexts = Array.isArray(snap.contextTokenOptions) ? snap.contextTokenOptions : [];
        if (allowedContexts.includes(contextValue) && contextValue !== Number(snap.options.contextTokens)) patch.contextTokens = contextValue;
        return patch;
      };
      const saveSettings = async () => {
        if (!snap || !snap.options) return;
        const patch = settingsPatch();
        if (!Object.keys(patch).length) return;
        await run('options', () => api.updateOptions(JSON.stringify(patch)));
      };
      const toggleModel = async () => {
        if (!snap || !snap.options) return;
        if (busy === 'loadModel') {
          setSettingsNote('Останавливаю загрузку модели…');
          try {
            const result = await api.cancelLoadModel();
            if (result && result.ok === false) setSettingsNote(result.error || 'Не удалось остановить загрузку.');
          } catch (error) {
            setSettingsNote('Не удалось остановить загрузку: ' + String(error && error.message ? error.message : error));
          }
          return;
        }
        const model = settingsModel || options.operatorModel || '';
        if (!model) return;
        // Выгружать можно только полностью готовый контур. Если модель уже
        // держится роутером, а голос/STT после рестарта не прогреты, эта же
        // кнопка повторно проходит loadModel и догружает недостающее.
        const stopping = !!modelLoaded && !!allLoaded;
        const sttLabel = String(snap.voice && snap.voice.sttEngine || '').toLowerCase() === 'gigaam' ? 'GigaAM' : 'Whisper';
        setSettingsNote('');
        await run(stopping ? 'unloadModel' : 'loadModel', async () => {
          if (!stopping) {
            const patch = settingsPatch();
            if (Object.keys(patch).length) {
              try {
                const updated = await api.updateOptions(JSON.stringify(patch));
                if (updated) setSnap(updated);
              } catch { /* loadModel below also sets the operator model */ }
            }
          }
          const result = stopping ? await api.unloadModel(model) : await api.loadModel(model);
          let loaded = stopping ? true : false;
          if (result && typeof result.loaded === 'boolean') loaded = result.loaded;
          else if (result && result.ok) loaded = !stopping;
          let ready = false;
          if (result && typeof result.allLoaded === 'boolean') ready = result.allLoaded;
          else if (result && result.ok) ready = !stopping;
          setModelLoaded(!!loaded);
          setAllLoaded(!!ready);
          if (result && result.cancelled) {
            setSettingsNote('Загрузка остановлена хозяином.');
          } else if (result && result.ok) {
            if (!stopping) autoCloseSettingsRef.current = true;
            setSettingsNote(result.message || (stopping ? `Модель, голос и ${sttLabel} остановлены: ${model}` : `Всё загружено: ${model}, голос и ${sttLabel}.`));
          } else if (result && result.error) {
            setSettingsNote((stopping ? 'Не удалось остановить: ' : 'Не удалось загрузить: ') + result.error);
          }
          return null;
        });
      };
      const answerApproval = (decision) => {
        if (!snap || !snap.pendingApproval) return undefined;
        return run('approval', () => api.answerApproval(snap.pendingApproval.id, decision));
      };
      const answerQuestionOption = (question, label) => run('question', () => api.answerQuestion(snap.pendingQuestion.id, JSON.stringify({ answers: [{ id: question.id, selected: [label] }] })));
      const answerQuestionCustom = (question) => {
        const text = customAnswer.trim();
        if (!text) return undefined;
        setCustomAnswer('');
        return run('question', () => api.answerQuestion(snap.pendingQuestion.id, JSON.stringify({ answers: [{ id: question.id, selected: [], custom: text }] })));
      };
      const selectExecutor = (sessionId) => { if (sessionId) return run('executor', () => api.selectExecutor(sessionId)); return undefined; };

      if (!snap) {
        return h('div', { className: 'dvo-root' },
          h('div', { className: 'dvo-head' },
            h('div', { className: 'dvo-status' }, h('span', { className: 'dvo-dot' }), h('span', { className: 'dvo-statusText' }, '…'))),
          h('div', { className: 'dvo-feedScroll' }, err ? h('div', { className: 'dvo-err' }, err) : null));
      }

      const state = snap.state || 'idle';
      const draft = snap.draft;
      const pendingApproval = snap.pendingApproval;
      const pendingQuestion = snap.pendingQuestion;
      const candidates = snap.executorCandidates || [];
      const highlights = snap.highlights || [];
      const transcript = snap.transcript || [];
      const question = pendingQuestion && pendingQuestion.questions && pendingQuestion.questions[0];
      const options = snap.options || {};
      const loadState = snap.modelLoad || null;
      const voiceReady = !!allLoaded && !(loadState && loadState.active);
      const activeTask = state === 'running' || state === 'dispatching' || state === 'waiting' || state === 'confirmed';
      const modelLabel = snap.appliedModel || '';
      const executorLabel = snap.executorSessionId ? snap.executorSessionId : t('executorNone');
      const awaitingConfirm = !!draft && state === 'awaiting_owner_confirm';
      const canReset = state !== 'idle' || transcript.length > 0 || highlights.length > 0 || !!draft;
      const currentOwner = draft ? (draft.ownerRequest || draft.briefText || '') : '';
      const draftChanged = draft && draftText.trim() && draftText.trim() !== currentOwner.trim();
      const roleLabel = (role) => (role === 'owner' ? t('owner') : role === 'operator' ? t('operatorRole') : t('system'));
      const placeholder = awaitingConfirm ? t('confirmPlaceholder') : t('messagePlaceholder');

      // Unified voice-console feed: owner speech, operator replies, system notes, executor actions.
      // Executor tool/lifecycle actions stay in the main chat (and in speech when «Подробно» is on);
      // the operator panel text feed shows only the operator's own actions and dialogue.
      const EXECUTOR_TOOL_KINDS = new Set(['read', 'shell', 'web', 'admin', 'write', 'other', 'start', 'done', 'tool_error']);
      const operatorHighlights = highlights.filter((item) => {
        const kind = String(item.kind || '');
        const text = String(item.text || '');
        if (EXECUTOR_TOOL_KINDS.has(kind)) return false;
        // Legacy/executor tool failures must never clutter the plugin window. Only
        // detailed mode may voice them (and «Подробно» toggles that on the host).
        if (kind === 'error' && /^Ошибка инструмента\b/i.test(text)) return false;
        return true;
      });
      const highlightTimes = operatorHighlights.map((item) => toMs(item.time));
      let seq = 0;
      const feed = [];
      for (const item of transcript) {
        seq += 1;
        if (item.role === 'owner' || item.role === 'operator') {
          feed.push({ id: 't:' + item.id, kind: 'dialogue', role: item.role, text: item.text, time: item.time, seq });
        } else if (item.role === 'system') {
          const when = toMs(item.time);
          const duplicated = highlightTimes.some((t) => Math.abs(t - when) < 1200);
          if (!duplicated) feed.push({ id: 't:' + item.id, kind: 'system', role: 'system', text: item.text, time: item.time, seq });
        }
      }
      for (const item of operatorHighlights) {
        seq += 1;
        feed.push({ id: 'h:' + item.id, kind: 'action', role: 'action', text: item.text, time: item.time, seq, severity: item.severity, actionKind: item.kind });
      }
      feed.sort((a, b) => (toMs(a.time) - toMs(b.time)) || (a.seq - b.seq));
      if (livePartialText) {
        seq += 1;
        feed.push({ id: 'voice-partial-owner', kind: 'dialogue', role: 'owner', text: livePartialText, time: new Date().toISOString(), seq, live: true });
      }
      const empty = feed.length === 0 && !draft && !pendingApproval && !pendingQuestion;
      const micPhaseLabel = voice.active
        ? ({ starting: t('micStarting'), calibrating: t('micCalibrating'), listening: t('micListening'), speech: t('micSpeech'), transcribing: t('micTranscribing'), error: t('micError') }[voice.phase] || t('micListening'))
        : t('micOff');
      const talkStyle = {};
      if (voice.active) {
        const level = Math.max(0, Math.min(1, Number(voice.level) || 0));
        const bands = Array.isArray(voice.bands) ? voice.bands : [];
        const avg = bands.length ? bands.reduce((sum, value) => sum + value, 0) / bands.length : 0;
        talkStyle['--dvo-grad-pos'] = Math.round(level * 170) + '%';
        talkStyle['--dvo-hue'] = Math.round(level * 95 + avg * 70) + 'deg';
      }

      const briefFull = !!(awaitingConfirm || (draft && showBriefDetails));
      return h('div', { className: 'dvo-root' + (briefFull ? ' briefFull' : ''), ref: rootRef, 'data-dsh-voice-operator': '1', 'data-session-id': sessionId || '' },
        // compact status header
        h('div', { className: 'dvo-head' },
          h('div', { className: 'dvo-status' },
            h('span', { className: 'dvo-dot ' + state }),
            h('span', { className: 'dvo-statusText' }, stateLabel(t, state)),
            snap.accessTier ? h('span', { className: 'dvo-tier' }, snap.accessTier) : null,
            snap.contextUsage ? h('span', { className: 'dvo-contextItem', title: `${snap.contextUsage.usedTokens} / ${snap.contextUsage.limitTokens}` }, `${t('hudContext')}: ${Number(snap.contextUsage.percent) || 0}%`) : null),
          h('div', { className: 'dvo-headActions' },
            h('button', {
              type: 'button', className: 'dvo-iconBtn', title: t('stopReading'), 'aria-label': t('stopReading'),
              onClick: stopReading,
            }, h(SpeakerOffIcon)),
            h('button', {
              type: 'button', className: 'dvo-iconBtn' + (showSettings ? ' active' : ''), title: t('settings'), 'aria-label': t('settings'),
              'aria-expanded': showSettings, onClick: () => setShowSettings((value) => !value),
            }, h(SettingsIcon)),
            canReset ? h('button', { type: 'button', className: 'dvo-iconBtn', title: t('reset'), 'aria-label': t('reset'), disabled: !!busy, onClick: resetTask }, h(ResetIcon)) : null)),
        showSettings ? h('div', { className: 'dvo-settings' },
          (() => {
            const catalog = snap.catalog || {};
            const models = [...new Set([settingsModel, options.operatorModel, ...(Array.isArray(catalog.operatorModels) ? catalog.operatorModels : [])].filter(Boolean))];
            const maxContext = Number((catalog.operatorModelContexts || {})[settingsModel || options.operatorModel] || 0);
            const allContexts = Array.isArray(snap.contextTokenOptions) ? snap.contextTokenOptions : [4096, 8192, 16384, 32768, 65536, 131072, 262144];
            const contexts = allContexts.filter((value) => !maxContext || value <= maxContext);
            const contextOptions = contexts.length ? contexts : allContexts;
            return [
              h('label', { key: 'model', style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('optOperatorModel')),
                h('select', {
                  className: 'dvo-input',
                  style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', padding: '5px 8px' },
                  value: settingsModel || options.operatorModel || '',
                  onChange: (event) => {
                    const next = event.target.value;
                    setSettingsModel(next);
                    const nextMax = Number((catalog.operatorModelContexts || {})[next] || 0);
                    const nextContextRaw = nextMax && Number(settingsContext) > nextMax ? String(nextMax) : settingsContext;
                    if (nextContextRaw !== settingsContext) setSettingsContext(nextContextRaw);
                    const patch = {};
                    if (next !== String(options.operatorModel || '')) patch.operatorModel = next;
                    const contextValue = Number(nextContextRaw);
                    const allowedContexts = Array.isArray(snap.contextTokenOptions) ? snap.contextTokenOptions : [];
                    if (allowedContexts.includes(contextValue) && contextValue !== Number(options.contextTokens)) patch.contextTokens = contextValue;
                    if (Object.keys(patch).length) void run('options', () => api.updateOptions(JSON.stringify(patch)));
                  },
                }, models.map((model) => h('option', { key: model, value: model }, model)))),
              h('label', { key: 'context', style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('optContextSize')),
                h('select', {
                  className: 'dvo-input',
                  style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', padding: '5px 8px' },
                  value: settingsContext || options.contextTokens || 32768,
                  onChange: (event) => {
                    const next = event.target.value;
                    setSettingsContext(next);
                    const contextValue = Number(next);
                    const allowedContexts = Array.isArray(snap.contextTokenOptions) ? snap.contextTokenOptions : [];
                    if (allowedContexts.includes(contextValue) && contextValue !== Number(options.contextTokens)) {
                      void run('options', () => api.updateOptions(JSON.stringify({ contextTokens: contextValue })));
                    }
                  },
                }, contextOptions.map((value) => h('option', { key: value, value }, `${Math.round(value / 1024)}K (${value})`)))),
            ];
          })(),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
            h('button', {
              type: 'button', className: 'dvo-btn' + (modelLoaded && allLoaded ? ' danger' : ''),
              disabled: (!!busy && busy !== 'loadModel') || (busy === 'loadModel' && !!loadState?.cancelling),
              onClick: toggleModel,
            }, busy === 'unloadModel'
              ? t('unloadingModel')
              : (busy === 'loadModel' ? (loadState?.cancelling ? t('cancellingLoad') : t('cancelLoading')) : t(modelLoaded ? (allLoaded ? 'stopModel' : 'warmVoice') : 'loadModel')))),
          settingsNote ? h('div', { className: 'dvo-hint' }, settingsNote) : null) : null,
        (() => {
          if (!loadState) return null;
          const show = !!loadState.active || showSettings || loadState.ok === false || !!loadState.cancelled;
          if (!show) return null;
          const steps = Array.isArray(loadState.steps) ? loadState.steps : [];
          const percent = Math.max(0, Math.min(100, Number(loadState.percent) || 0));
          const indeterminate = !!loadState.active && loadState.indeterminate !== false;
          const barPercent = loadState.active ? Math.max(3, percent) : (loadState.ok ? 100 : (loadState.cancelled ? Math.max(3, percent) : 0));
          const stateClass = loadState.ok === false ? ' error' : (loadState.cancelled ? ' cancelled' : (!loadState.active && loadState.ok ? ' done' : ''));
          const heading = loadState.active ? 'Загрузка модели' : (loadState.cancelled ? 'Загрузка остановлена' : (loadState.ok ? 'Модель загружена' : 'Ошибка загрузки'));
          const badgeText = loadState.active ? (indeterminate ? 'идёт' : `${Math.round(percent)}%`) : (loadState.cancelled ? 'остановлено' : (loadState.ok ? 'готово' : 'ошибка'));
          return h('div', { className: 'dvo-loadWrap' },
            h('div', { className: 'dvo-modelLoad' + stateClass, role: 'status', 'aria-live': 'polite' },
              h('div', { className: 'dvo-modelLoadHead' },
                h('span', { className: 'dvo-modelLoadName', title: heading }, heading),
                h('span', { className: 'dvo-modelLoadPercent' }, badgeText)),
              h('div', { className: 'dvo-modelLoadDetail', title: loadState.message || '' }, loadState.message || (loadState.active ? 'Подготовка к загрузке…' : '')),
              h('div', { className: 'dvo-modelLoadTrack' + (indeterminate ? ' indeterminate' : ''), role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, ...(indeterminate ? {} : { 'aria-valuenow': Math.round(barPercent) }) }, h('div', { className: 'dvo-modelLoadFill', style: { width: indeterminate ? '36%' : `${barPercent}%` } })),
              steps.length ? h('div', { className: 'dvo-modelLoadSteps' }, steps.map((step) => {
                const status = String(step.status || 'pending');
                const mark = status === 'done' ? '✓' : status === 'error' ? '!' : status === 'loading' ? '…' : '·';
                const title = [step.label || step.id, step.detail].filter(Boolean).join(': ');
                return h('span', { key: String(step.id || step.label), className: 'dvo-modelLoadStep ' + status, title }, `${mark} ${step.label || step.id || ''}`);
              })) : null));
        })(),
        // executor/model context line
        h('div', { className: 'dvo-context' },
          h('span', { className: 'dvo-contextItem', title: executorLabel }, t('executor') + ': ' + executorLabel),
          modelLabel ? h('span', { className: 'dvo-contextSep' }, '·') : null,
          modelLabel ? h('span', { className: 'dvo-contextItem', title: modelLabel }, modelLabel) : null,
          snap.operatorModel ? h('span', { className: 'dvo-contextSep' }, '·') : null,
          snap.operatorModel ? h('span', { className: 'dvo-contextItem', title: snap.operatorModel }, t('operatorRole') + ': ' + snap.operatorModel) : null),
        activeTask || voice.phase === 'transcribing' ? h('div', { className: 'dvo-progress' }, h('i')) : null,
        // pinned active controls: approvals, questions, brief editor, task summary
        h('div', { className: 'dvo-pinned' },
          pendingApproval ? h('div', { className: 'dvo-card warn' },
            h('div', { className: 'dvo-cardHead' }, h('span', null, t('approval')), h('span', { className: 'dvo-cardSub' }, fmtTime(pendingApproval.time))),
            pendingApproval.sessionLabel ? h('div', { className: 'dvo-cardSub dvo-work' }, pendingApproval.sessionLabel) : null,
            h('div', { className: 'dvo-work' }, pendingApproval.toolName || 'tool'),
            pendingApproval.reason ? h('div', { className: 'dvo-cardSub dvo-work' }, pendingApproval.reason) : null,
            h('div', { className: 'dvo-row' },
              h('button', { className: 'dvo-btn primary', type: 'button', disabled: !!busy, onClick: () => answerApproval('allowed-once') }, t('approvalAllow')),
              h('button', { className: 'dvo-btn danger', type: 'button', disabled: !!busy, onClick: () => answerApproval('rejected') }, t('approvalReject')))) : null,
          question ? h('div', { className: 'dvo-card warn' },
            h('div', { className: 'dvo-cardHead' }, h('span', null, t('question')), h('span', { className: 'dvo-cardSub' }, fmtTime(pendingQuestion.time))),
            pendingQuestion.sessionLabel ? h('div', { className: 'dvo-cardSub dvo-work' }, pendingQuestion.sessionLabel) : null,
            h('div', { className: 'dvo-work' }, question.question || ''),
            question.detail ? h('div', { className: 'dvo-cardSub dvo-work' }, question.detail) : null,
            question.options && question.options.length ? h('div', { className: 'dvo-row' },
              question.options.map((option) => h('button', {
                key: option.label, type: 'button', className: 'dvo-btn', disabled: !!busy,
                onClick: () => answerQuestionOption(question, option.label),
              }, option.label))) : null,
            h('div', { className: 'dvo-row' },
              h('input', {
                className: 'dvo-input', style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', padding: '5px 8px', flex: '1 1 120px', width: 'auto' },
                value: customAnswer, placeholder: t('questionOther'),
                onChange: (event) => setCustomAnswer(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); answerQuestionCustom(question); } },
              }),
              h('button', { className: 'dvo-btn', type: 'button', disabled: !!busy || !customAnswer.trim(), onClick: () => answerQuestionCustom(question) }, t('questionAnswer')))) : null,
          awaitingConfirm ? h('div', { className: 'dvo-card warn' },
            h('div', { className: 'dvo-cardHead' }, h('span', null, t('brief')), h('span', { className: 'dvo-cardSub' }, t('briefPending'))),
            h(AutoGrowTextarea, {
              className: 'dvo-textarea',
              value: draftText,
              onChange: (event) => setDraftText(event.target.value),
              disabled: !!busy,
            }),
            h('div', { className: 'dvo-meta' },
              h('span', null, t('briefMeta')),
              draft.brief?.deliverable?.result_json_path ? h('span', { title: draft.brief.deliverable.result_json_path }, '· ' + draft.brief.deliverable.result_json_path) : null),
            draft.brief?.clarifications?.length ? h('div', { className: 'dvo-cardSub dvo-work' },
              'Уточнение: ' + draft.brief.clarifications[draft.brief.clarifications.length - 1].answer) : null,
            draft.brief?.decomposition?.prompts?.length ? h('div', { className: 'dvo-cardSub dvo-work' },
              'План: ' + draft.brief.decomposition.prompts.map((item, index) => `${index + 1}. ${item}`).join(' ')) : null,
            h('div', { className: 'dvo-voiceRow' },
              h('span', { className: 'dvo-voiceHint' }, t('voiceConfirmHint')),
              h('button', {
                type: 'button',
                className: 'dvo-voiceBtn' + (voice.active ? ' recording' : ''),
                disabled: !!busy || voice.active || !voiceReady,
                title: !voiceReady ? t('talkNeedsModel') : t('voiceConfirm'),
                onClick: startConversation,
              }, h(MicIcon, { size: 12 }), voice.active ? t('micListening') : t('voiceConfirm'))),
            h('div', { className: 'dvo-between' },
              h('button', { className: 'dvo-btn ghost', type: 'button', disabled: !!busy, onClick: cancelTask }, t('cancel')),
              h('div', { className: 'dvo-row' },
                draftChanged ? h('button', { className: 'dvo-btn', type: 'button', disabled: !!busy, onClick: updateDraft }, t('saveDraft')) : null,
                h('button', { className: 'dvo-btn primary', type: 'button', disabled: !!busy, onClick: confirmAndRun }, t('confirm'))))) : null,
          draft && !awaitingConfirm ? h('div', { className: 'dvo-card' },
            h('div', { className: 'dvo-cardHead' }, h('span', null, t('task')), h('span', { className: 'dvo-cardSub' }, snap.control ? String(snap.control.verdict || '') : (snap.approvedByOwner ? t('briefApproved') : stateLabel(t, state)))),
            h('div', { className: 'dvo-between', style: { gap: '6px' } },
              h('div', { className: 'dvo-taskTitle', title: draft.title || draft.ownerRequest || '', onClick: () => setShowBriefDetails((value) => !value) },
                draft.title || String(draft.ownerRequest || draft.brief?.owner_request || draft.briefText || '').replace(/\s+/g, ' ').trim().slice(0, 64)),
              h('button', {
                type: 'button', className: 'dvo-btn ghost', style: { flex: 'none' },
                onClick: () => setShowBriefDetails((value) => !value),
              }, t(showBriefDetails ? 'briefCollapse' : 'briefDetails'))),
            showBriefDetails ? h('div', { className: 'dvo-briefDetails' }, draft.briefText || draft.ownerRequest || draft.brief?.owner_request || '') : null,
            h('div', { className: 'dvo-meta' },
              h('span', null, t('executor') + ': ' + executorLabel),
              modelLabel ? h('span', null, '· ' + modelLabel) : null,
              activeTask ? h('button', { className: 'dvo-btn danger', type: 'button', disabled: !!busy, onClick: cancelTask }, t('cancel')) : null),
            snap.result && snap.result.json_path ? h('div', { className: 'dvo-meta' },
              h('span', { title: snap.result.json_path }, t('resultFile') + ': ' + snap.result.json_path),
              snap.result.status ? h('span', null, '· ' + snap.result.status) : null) : null) : null),
        // voice/dialogue/action log
        h('div', { className: 'dvo-feedScroll', ref: feedScrollRef },
          err ? h('div', { className: 'dvo-err' }, err) : null,
          voice.error ? h('div', { className: 'dvo-err' }, voice.error) : null,
          snap.lastError ? h('div', { className: 'dvo-err' }, snap.lastError) : null,
          empty ? h('div', { className: 'dvo-placeholder' },
            h('div', { className: 'dvo-placeholderTitle' }, t('emptyTitle')),
            h('div', { className: 'dvo-placeholderHint' }, t('emptyHint'))) : null,
          feed.length ? h('div', { className: 'dvo-feed' },
            feed.map((item) => {
              const isAction = item.kind === 'action';
              const isError = isAction && (item.severity === 'high' || item.actionKind === 'error');
              return h('div', { key: item.id, className: 'dvo-feedRow ' + (isAction ? 'action' : item.role) + (isError ? ' error' : '') },
                h('span', { className: 'dvo-feedDot' }),
                h('div', { className: 'dvo-feedBody' },
                  h('div', { className: 'dvo-feedMeta' },
                    h('span', { className: 'dvo-feedLabel' }, isAction ? t('actionLabel') : roleLabel(item.role)),
                    h('span', { className: 'dvo-feedTime' }, fmtTime(item.time))),
                  h('div', { className: 'dvo-feedText' }, item.text)));
            })) : null),
        // voice-first footer; text input is a secondary debug affordance
        h('div', { className: 'dvo-footer' },
          h('div', { className: 'dvo-voiceBar' },
            h('button', {
              type: 'button',
              className: 'dvo-talkBtn' + (voice.active ? (voice.voiceSpeaking ? ' active speaking' : ' active') : ''),
              style: talkStyle,
              disabled: !voice.active && (!!busy || !voiceReady),
              title: !voiceReady && !voice.active ? t('talkNeedsModel') : (voice.active ? t('stopTalk') : t('talk')),
              'aria-label': !voiceReady && !voice.active ? t('talkNeedsModel') : (t('talk') + (voice.active ? ' — ' + t('stopTalk') : '')),
              'aria-pressed': voice.active ? 'true' : 'false',
              onClick: () => { if (voice.active) stopConversation(); else startConversation(); },
            },
            voice.active ? h(StopIcon, { size: 15 }) : h(MicIcon, { size: 17 }),
            h('span', null, (!voiceReady && !voice.active) ? t('talkNeedsModel') : t('talk'))),
            h('label', { className: 'dvo-check', title: t('speechToggleTitle') },
              h('input', {
                type: 'checkbox',
                checked: !!options.detailSpeech,
                onChange: (event) => setOption({ detailSpeech: event.target.checked }),
              }),
              h('span', null, t('speechToggle'))),
            h('button', {
              type: 'button',
              className: 'dvo-textBtn',
              'aria-expanded': showInput,
              title: t('textMode'),
              onClick: () => setShowInput((v) => !v),
            }, h(KeyboardIcon), h('span', null, t('textMode')))),
          showInput ? h('div', { className: 'dvo-composerBox' },
            h('input', {
              className: 'dvo-input',
              value: input,
              placeholder,
              onChange: (event) => setInput(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendText(); } },
            }),
            h('button', {
              type: 'button',
              className: 'dvo-iconBtn send',
              title: t('send'),
              'aria-label': t('send'),
              disabled: !!busy || !input.trim(),
              onClick: sendText,
            }, h(SendIcon))) : null));
    }

    function apply(ctx) {
      const workspaceService = (() => { try { return ctx.uiWorkspace || ctx.get('uiWorkspace'); } catch { return null; } })();
      ctx.effect(() => ctx.locale.register(NS, { ru: DICT_RU, en: DICT_EN }), 'dsh-voice-operator: dictionaries');
      ctx.effect(() => installStyles(), 'dsh-voice-operator: styles');
      ctx.effect(() => installCompactPerformanceLabels(), 'dsh-voice-operator: compact performance labels');
      ctx.effect(() => {
        const markOwnerNavigation = (event) => {
          try {
            const target = event && event.target;
            if (target && typeof target.closest === 'function' && (target.closest('[data-dsh-voice-operator-hud]') || target.closest('.dvo-root'))) return;
            lastFocusUserInputAt = Date.now();
          } catch { /* input tracking is advisory */ }
        };
        document.addEventListener('pointerdown', markOwnerNavigation, true);
        document.addEventListener('keydown', markOwnerNavigation, true);
        return () => {
          document.removeEventListener('pointerdown', markOwnerNavigation, true);
          document.removeEventListener('keydown', markOwnerNavigation, true);
          focusLeaseState.lastCleanupAt = Date.now();
        };
      }, 'dsh-voice-operator: autofocus owner-navigation guard');
      return ctx.remote.$mount(VOICE_REMOTE).then(() => {
        ctx.inject(['remote.voiceOperator', 'slots'], (scope) => {
          const api = createApi(scope.remote.voiceOperator);
          const t = scope.locale.bind(NS);
          focusTrace = (event, data) => clientTrace(api, ownerSessionId(), event, data);
          scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            locale: NS,
            inject: () => ({ api }),
          }, OperatorPanel));

          scope.slots.inject('conversation.composer.dock', () => scope.slots.register({
            name: 'conversation.composer.dock',
            id: '@local/dsh-voice-operator/dock',
            order: 40,
            locale: NS,
            inject: () => ({
              api,
              open: () => {
                const sidebar = scope.get('sidebarRight');
                if (sidebar && typeof sidebar.openTab === 'function') sidebar.openTab(TAB_KIND);
              },
            }),
          }, ComposerDock));

          scope.slots.inject('shell.overlay', () => scope.slots.register({
            name: 'shell.overlay',
            id: '@local/dsh-voice-operator/hud',
            order: 40,
            locale: NS,
            inject: () => ({ api }),
          }, OperatorHud));

          scope.slots.inject('conversation.session.header.utilities', () => scope.slots.register({
            name: 'conversation.session.header.utilities',
            id: '@local/dsh-voice-operator/header-hud-toggle',
            order: 80,
            locale: NS,
          }, HudHeaderButton));

          scope.slots.inject('sidebar.session.row.leading', () => scope.slots.register({
            name: 'sidebar.session.row.leading',
            id: '@local/dsh-voice-operator/typing',
            locale: NS,
          }, SessionTypingLeading));

          scope.slots.inject('sidebar.session.row.trailing', () => scope.slots.register({
            name: 'sidebar.session.row.trailing',
            id: '@local/dsh-voice-operator/row-status',
            locale: NS,
          }, SessionRowStatus));

          scope.inject(['sidebarRightTabs'], (sidebarScope) => {
            sidebarScope.effect(() => sidebarScope.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              priority: 'builtin',
              title: () => t('title'),
              guide: [{
                id: 'open',
                order: 5,
                title: () => t('title'),
                description: () => t('description'),
              }],
            }), 'dsh-voice-operator: sidebar tab type');
          });

          const spoken = new Set();
          const pendingSpeechQueue = [];
          let initialized = false;
          let pollBusy = false;
          let playerBusy = false;
          let playingEntry = null;
          let speechDisposed = false;
          const clientSpeechPriority = (kind) => {
            const k = String(kind || 'info');
            if (['operator', 'question', 'approval'].includes(k)) return 0;
            if (['error', 'cancel', 'brief', 'dispatch', 'done', 'final'].includes(k)) return 1;
            return 2;
          };
          const speechPriorityOf = (item) => (Number.isFinite(Number(item && item.priority)) ? Number(item.priority) : clientSpeechPriority(item && item.kind));
          const speechSeqOf = (item, fallback = 0) => (Number.isFinite(Number(item && item.seq)) ? Number(item.seq) : fallback);
          const sortClientSpeechQueue = () => {
            pendingSpeechQueue.sort((a, b) => (a.priority - b.priority)
              || (a.seq - b.seq)
              || String((a.item && a.item.time) || '').localeCompare(String((b.item && b.item.time) || '')));
          };
          const removeStopAudioListener = registerStopAudioListener(() => {
            if (pendingSpeechQueue.length) {
              clientTrace(api, visibleActiveSession(), 'client-speech-queue-cleared', { count: pendingSpeechQueue.length });
              pendingSpeechQueue.length = 0;
            }
          });
          const visibleActiveSession = () => {
            try {
              // Авторитетный выбор DSH: uiWorkspace.replaceMain() синхронно
              // обновляет selection и mainReference при каждом переходе.
              const selected = String(workspaceService?.selection?.getSnapshot?.()?.sessionId || workspaceService?.mainReference?.sessionId || '').trim();
              if (selected) return selected;
              // The main conversation carries the authoritative session id even
              // when the operator panel is closed or lives in another session.
              const convs = [...document.querySelectorAll('[data-conversation-session]')];
              const visibleConv = convs.find((el) => el.offsetParent !== null);
              if (visibleConv) {
                const sid = visibleConv.getAttribute('data-conversation-session') || '';
                if (sid) return sid;
              }
              const roots = [...document.querySelectorAll('.dvo-root[data-session-id]')];
              const visibleRoot = roots.find((el) => el.offsetParent !== null);
              return visibleRoot ? (visibleRoot.getAttribute('data-session-id') || '') : '';
            } catch {
              return '';
            }
          };
          activeSessionResolver = visibleActiveSession;
          const safeService = (name) => {
            try { return scope.get(name); } catch { return undefined; }
          };
          const openSessionAction = async (params) => {
            const sessionId = String(params && params.sessionId ? params.sessionId : '').trim();
            if (!sessionId) return false;
            const uiWorkspace = safeService('uiWorkspace');
            const sessions = safeService('sessions');
            let opened = false;
            for (let attempt = 0; attempt < 12; attempt += 1) {
              try {
                if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
                  await Promise.resolve(uiWorkspace.openSession(sessionId));
                  opened = true;
                  break;
                }
              } catch { /* session list may not have the fresh id yet */ }
              try { if (sessions && typeof sessions.refresh === 'function') await sessions.refresh(); } catch { /* ignore */ }
              await new Promise((resolveWait) => setTimeout(resolveWait, 250));
            }
            if (opened) {
              // Keep the global voice engine pointed at the freshly opened
              // session so the next owner phrase targets it immediately.
              try { voiceEngine.setScope(sessionId, api); } catch { /* ignore */ }
            }
            if (opened && params && params.openPanel) {
              await new Promise((resolveWait) => setTimeout(resolveWait, 300));
              const sidebar = safeService('sidebarRight');
              if (sidebar && typeof sidebar.openTab === 'function') sidebar.openTab(TAB_KIND);
            }
            return opened;
          };
          hudOpenSession = (sessionId) => { bumpFocusLease('hud-open-session'); return openSessionAction({ sessionId }); };
          // Подтверждение автооткрытия только по фактически видимой сессии:
          // DSH после старта может восстановить прежнюю вкладку поверх первого вызова.
          const FOCUS_LEASE_MS = 180000;
          const startFocusLease = (target, leaseToken) => {
            const startedAt = Date.now();
            let corrections = 0;
            const traceLease = (event, extra = {}) => {
              try { if (typeof focusTrace === 'function') focusTrace(event, { target, at: Date.now(), corrections, ...extra }); } catch { /* diagnostics */ }
            };
            traceLease('autofocus-lease-start', { durationMs: FOCUS_LEASE_MS });
            void (async () => {
              while (leaseToken === focusLeaseToken && Date.now() - startedAt < FOCUS_LEASE_MS) {
                const current = visibleActiveSession();
                focusLeaseState.activeTarget = target;
                focusLeaseState.corrections = corrections;
                focusLeaseState.ticks += 1;
                focusLeaseState.lastTickAt = Date.now();
                focusLeaseState.lastSeen = current;
                if (current !== target) {
                  // Пользователь сам выбрал другую сессию — не перехватываем управление.
                  if (Date.now() - lastFocusUserInputAt < 1500) {
                    focusLeaseState.activeTarget = '';
                    traceLease('autofocus-lease-released', { reason: 'user-navigation', current });
                    return;
                  }
                  corrections += 1;
                  focusLeaseState.corrections = corrections;
                  traceLease('autofocus-lease-reassert', { current });
                  try { await openSessionAction({ sessionId: target }); } catch (error) { traceLease('autofocus-lease-open-error', { error: String(error?.message || error) }); }
                  if (leaseToken !== focusLeaseToken) return;
                  await new Promise((resolveWait) => setTimeout(resolveWait, 250));
                  continue;
                }
                await new Promise((resolveWait) => setTimeout(resolveWait, 300));
              }
              if (leaseToken === focusLeaseToken) {
                focusLeaseState.activeTarget = '';
                traceLease('autofocus-lease-finished', { reason: 'duration' });
              }
            })();
          };
          hudFocusSession = async (sessionId) => {
            const target = String(sessionId || '').trim();
            if (!target) return false;
            bumpFocusLease('new-request');
            const leaseToken = focusLeaseToken;
            let stable = 0;
            let lastOpenAt = 0;
            let openCalls = 0;
            const report = (event, extra = {}) => {
              const details = { at: Date.now(), target, visible: visibleActiveSession(), selected: String(workspaceService?.selection?.getSnapshot?.()?.sessionId || ''), nativeView: latestAutofocusView?.nativeView || '', stable, openCalls, ...extra };
              latestAutofocusView = { ...latestAutofocusView, ...details, lastStage: event, lastAttempt: details.attempt ?? latestAutofocusView?.lastAttempt ?? null, lastStable: stable, lastCurrent: details.visible };
              try { if (typeof focusTrace === 'function') focusTrace(event, details); } catch { /* diagnostics */ }
            };
            report('autofocus-start');
            for (let attempt = 0; attempt < 32; attempt += 1) {
              if (leaseToken !== focusLeaseToken) {
                report('autofocus-superseded');
                return false;
              }
              const current = visibleActiveSession();
              if (current === target) {
                stable += 1;
                report('autofocus-stable-tick', { attempt, current });
                if (stable >= 3) {
                  report('autofocus-confirmed');
                  startFocusLease(target, leaseToken);
                  return true;
                }
              } else {
                stable = 0;
                if (Date.now() - lastOpenAt >= 900) {
                  lastOpenAt = Date.now();
                  openCalls += 1;
                  report('autofocus-open-call', { attempt, current });
                  try { await openSessionAction({ sessionId: target }); } catch (error) { report('autofocus-open-error', { attempt, error: String(error?.message || error) }); }
                  report('autofocus-open-returned', { attempt, current: visibleActiveSession() });
                }
                report('autofocus-wait-tick', { attempt, current });
              }
              await new Promise((resolveWait) => setTimeout(resolveWait, 250));
            }
            const finalVisible = visibleActiveSession() === target;
            report('autofocus-timeout', { finalVisible });
            return finalVisible;
          };
          const openFileAction = async (params) => {
            const rawPath = String(params && (params.path || params.file) ? (params.path || params.file) : '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
            if (!rawPath) return false;
            const sessionId = String((params && params.sessionId) || visibleActiveSession() || '').trim();
            const encodeSeg = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ':');
            const encodedPath = rawPath.split('/').map(encodeSeg).join('/');
            const url = sessionId
              ? 'dsh-resource://file/session/' + encodeSeg(sessionId) + '/' + encodedPath
              : 'dsh-resource://file/absolute/' + encodedPath.replace(/^\/+/, '');
            const sidebar = safeService('sidebarRight');
            if (!sidebar || typeof sidebar.openResource !== 'function') return false;
            sidebar.openResource(url);
            return true;
          };
          const stopVoiceOnHide = () => {
            try { voiceEngine.stop(); } catch { /* ignore */ }
            try { stopAudio(); } catch { /* ignore */ }
            try { Promise.resolve(api.shutdownVoice(visibleActiveSession())).catch(() => {}); } catch { /* ignore */ }
          };
          const onVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') stopVoiceOnHide();
          };
          const onPageHide = () => {
            try { loopbackRef.stop(); } catch { /* ignore */ }
            try { Promise.resolve(api.shutdownVoice(visibleActiveSession())).catch(() => {}); } catch { /* ignore */ }
            try { voiceEngine.stop(); } catch { /* ignore */ }
            try { stopAudio(); } catch { /* ignore */ }
          };
          document.addEventListener('visibilitychange', onVisibilityChange);
          window.addEventListener('pagehide', onPageHide);
          window.addEventListener('beforeunload', onPageHide);
          const fetchFreshSpeechItem = async (activeSessionId, id) => {
            try {
              const fresh = await api.poll(activeSessionId);
              const found = (fresh.speechQueue || []).find((entry) => entry && entry.id === id);
              if (!found) return { exists: false, complete: true, text: '' };
              return { exists: true, complete: found.complete !== false, text: String(found.text || '') };
            } catch {
              return null;
            }
          };

          const drainSpeechQueue = async () => {
            if (speechDisposed || playerBusy) return;
            sortClientSpeechQueue();
            const entry = pendingSpeechQueue.shift();
            if (!entry) return;
            playerBusy = true;
            playingEntry = entry;
            const item = entry.item;
            const activeSessionId = visibleActiveSession();
            clientTrace(api, activeSessionId, 'poll-speech-pick', {
              id: item.id, kind: item.kind, priority: entry.priority, seq: entry.seq,
              complete: item.complete !== false, streaming: !!item.streaming, scopeSessionId: item.scopeSessionId, text: item.text,
            });
            let outcome = null;
            try {
              outcome = await playSpeech(api, item.text, item, (id) => fetchFreshSpeechItem(activeSessionId, id));
            } catch (error) {
              outcome = null;
              clientTrace(api, activeSessionId, 'play-error', { id: item.id, error: error && error.message ? error.message : String(error) });
            }
            const interrupted = !!(outcome && outcome.interrupted);
            const cancelled = !!(outcome && outcome.cancelled);
            clientTrace(api, activeSessionId, 'play-outcome', { id: item.id, kind: item.kind, priority: entry.priority, outcome });
            if (interrupted && typeof api.interruptSpeech === 'function') {
              try { const ir = await api.interruptSpeech(item.id, Number(outcome.fraction) || 0); clientTrace(api, activeSessionId, 'speech-interrupt-call', { id: item.id, fraction: Number(outcome.fraction) || 0, result: ir }); } catch { /* ignore */ }
              pendingSpeechQueue.length = 0;
              try { await api.stopSpeech(); clientTrace(api, activeSessionId, 'speech-stop-after-barge', { id: item.id }); } catch { /* ignore */ }
            } else {
              try { const ar = await api.ackSpeech(item.id); clientTrace(api, activeSessionId, 'speech-ack-call', { id: item.id, cancelled, result: ar }); } catch { /* ignore */ }
            }
            if (outcome && outcome.__speechSession && typeof outcome.__speechSession.markInterruptSettled === 'function') {
              try { outcome.__speechSession.markInterruptSettled(); } catch { /* ignore */ }
            }
            playerBusy = false;
            playingEntry = null;
            if (!speechDisposed && pendingSpeechQueue.length) setTimeout(() => { void drainSpeechQueue(); }, 0);
          };

          const poll = async () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (pollBusy) return;
            pollBusy = true;
            try {
              const activeSessionId = visibleActiveSession();
              if (activeSessionId && voiceEngine.getScopeId() !== activeSessionId) {
                try { voiceEngine.setScope(activeSessionId, api); } catch { /* ignore */ }
              }
              const snap = await api.poll(activeSessionId);
              if (speechDisposed) return;
              const hostQueue = Array.isArray(snap.speechQueue) ? snap.speechQueue : [];
              if (!initialized) {
                for (const item of hostQueue) {
                  if (!item || !item.id) continue;
                  spoken.add(item.id);
                  try { await api.ackSpeech(item.id); } catch { /* ignore */ }
                }
                initialized = true;
              }
              const hostIds = new Set(hostQueue.map((item) => item && item.id).filter(Boolean));
              for (let i = pendingSpeechQueue.length - 1; i >= 0; i -= 1) {
                if (!hostIds.has(pendingSpeechQueue[i].item.id)) {
                  clientTrace(api, activeSessionId, 'client-speech-drop', { id: pendingSpeechQueue[i].item.id, kind: pendingSpeechQueue[i].item.kind, reason: 'host-removed' });
                  pendingSpeechQueue.splice(i, 1);
                }
              }
              if (playingEntry && playingEntry.item && playingEntry.item.id && !hostIds.has(playingEntry.item.id)) {
                clientTrace(api, activeSessionId, 'play-preempt-host-removed', { id: playingEntry.item.id, kind: playingEntry.item.kind });
                try { stopCurrentPlayback(); } catch { /* ignore */ }
              }
              for (const item of hostQueue) {
                if (!item || !item.id || spoken.has(item.id)) continue;
                spoken.add(item.id);
                const priority = speechPriorityOf(item);
                const seq = speechSeqOf(item, Number(spoken.size) || 0);
                pendingSpeechQueue.push({ item: { ...item, priority, seq }, priority, seq });
                clientTrace(api, activeSessionId, 'poll-speech-enqueue', {
                  id: item.id, kind: item.kind, priority, seq, streaming: !!item.streaming,
                  complete: item.complete !== false, text: String(item.text || '').slice(0, 180),
                });
              }
              sortClientSpeechQueue();
              const nextEntry = pendingSpeechQueue[0];
              if (playingEntry && nextEntry && nextEntry.priority < playingEntry.priority) {
                clientTrace(api, activeSessionId, 'play-preempt-priority', {
                  playingId: playingEntry.item.id, playingKind: playingEntry.item.kind, playingPriority: playingEntry.priority,
                  nextId: nextEntry.item.id, nextKind: nextEntry.item.kind, nextPriority: nextEntry.priority,
                });
                try { stopCurrentPlayback(); } catch { /* ignore */ }
              }
              dvoDebug.poll = {
                at: Date.now(),
                queue: hostQueue.length,
                pending: pendingSpeechQueue.length,
                initialized,
                playing: playingEntry ? playingEntry.item.id : '',
                order: pendingSpeechQueue.slice(0, 6).map((entry) => ({ id: entry.item.id, kind: entry.item.kind, priority: entry.priority, seq: entry.seq })),
              };
              if (!playerBusy && pendingSpeechQueue.length) void drainSpeechQueue();
              for (const action of snap.uiActions || []) {
                try {
                  if (action.action === 'open_operator_panel') {
                    const sidebar = safeService('sidebarRight');
                    if (sidebar && typeof sidebar.openTab === 'function') sidebar.openTab(TAB_KIND);
                  } else if (action.action === 'open_session') {
                    bumpFocusLease('operator-open-session');
                    let params = {};
                    try { params = JSON.parse(action.params || '{}'); } catch { params = {}; }
                    await openSessionAction(params);
                  } else if (action.action === 'open_file') {
                    let params = {};
                    try { params = JSON.parse(action.params || '{}'); } catch { params = {}; }
                    await openFileAction(params);
                  } else if (action.action === 'show_brief_details') {
                    const sidebar = safeService('sidebarRight');
                    if (sidebar && typeof sidebar.openTab === 'function') sidebar.openTab(TAB_KIND);
                    try { window.dispatchEvent(new CustomEvent('dvo:show-brief-details')); } catch { /* ignore */ }
                  } else if (action.action === 'collapse_operator_hud') {
                    hudMode.set('compact');
                  } else if (action.action === 'expand_operator_hud') {
                    hudMode.set('expanded');
                  } else if (action.action === 'hide_operator_hud') {
                    hudMode.set('hidden');
                  } else if (action.action === 'show_operator_hud') {
                    hudMode.set('expanded');
                  }
                } catch { /* action failure must not block polling */ }
                try { await api.ackUiAction(action.id); } catch { /* ignore */ }
              }
            } catch (error) {
              dvoDebug.poll = { at: Date.now(), error: String(error && error.message ? error.message : error) };
            } finally {
              pollBusy = false;
            }
          };
          // Правая панель DSH по умолчанию хранит expanded отдельно для каждой
          // сессии. Держим глобальное намерение пользователя: открыта ли она
          // и какая вкладка была активна. При смене сессии восстанавливаем его,
          // даём DSH короткое окно на переключение layout, затем снова следим
          // за ручным открытием/закрытием.
          const RIGHT_PANEL_PREF = 'dsh-voice-operator.rightPanelGlobal';
          let panelPref = null;
          try { const raw = localStorage.getItem(RIGHT_PANEL_PREF); if (raw) panelPref = JSON.parse(raw); } catch { panelPref = null; }
          if (!panelPref || typeof panelPref !== 'object') panelPref = null;
          let panelSessionSeen = '';
          let panelTransitionUntil = 0;
          const savePanelPref = () => { try { localStorage.setItem(RIGHT_PANEL_PREF, JSON.stringify(panelPref || { open: false, kind: '' })); } catch { /* optional */ } };
          const syncGlobalRightPanel = () => {
            const sidebar = safeService('sidebarRight');
            if (!sidebar || typeof sidebar.isExpanded !== 'function') return;
            const sid = visibleActiveSession() || '';
            const isOpen = !!sidebar.isExpanded();
            let active = null;
            try { if (typeof sidebar.active === 'function') active = sidebar.active(); } catch { active = null; }
            const kind = active && active.kind ? String(active.kind) : '';
            const now = Date.now();
            if (sid !== panelSessionSeen) {
              panelSessionSeen = sid;
              panelTransitionUntil = now + 1800;
              if (isOpen && kind && (!panelPref || panelPref.open)) panelPref = { open: true, kind };
              else if (!panelPref) { panelPref = { open: isOpen, kind }; savePanelPref(); }
            }
            if (now < panelTransitionUntil) {
              if (panelPref && panelPref.open) {
                if (isOpen && kind) panelPref.kind = kind;
                if (!isOpen) {
                  try { sidebar.openTab(panelPref.kind || TAB_KIND); } catch { /* layout may still be switching */ }
                }
              } else if (panelPref && !panelPref.open && isOpen) {
                try { if (typeof sidebar.toggleExpanded === 'function') sidebar.toggleExpanded(); } catch { /* ignore */ }
              }
              return;
            }
            if (isOpen) {
              const nextKind = kind || (panelPref && panelPref.kind) || TAB_KIND;
              if (!panelPref || !panelPref.open || panelPref.kind !== nextKind) {
                panelPref = { open: true, kind: nextKind };
                savePanelPref();
              }
            } else if (panelPref && panelPref.open) {
              panelPref = { open: false, kind: panelPref.kind || TAB_KIND };
              savePanelPref();
            }
          };
          syncGlobalRightPanel();
          const panelTimer = setInterval(syncGlobalRightPanel, 250);
          const timer = setInterval(poll, 300);
          scope.effect(() => () => {
            speechDisposed = true;
            pendingSpeechQueue.length = 0;
            clearInterval(timer);
            clearInterval(panelTimer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('pagehide', onPageHide);
            window.removeEventListener('beforeunload', onPageHide);
            removeStopAudioListener();
            voiceEngine.stop();
            stopAudio();
          }, 'dsh-voice-operator: speech poller');
        });
      });
    }

    return {
      name: '@local/dsh-voice-operator',
      inject: ['slots', 'locale', 'remote', 'sessions', 'uiWorkspace', 'sidebarRight'],
      apply,
    };
  },
});
