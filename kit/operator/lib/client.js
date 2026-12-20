window.__ModuleLoader__.load({
  id: '@local/dsh-voice-operator',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef, useMemo } = React;

    const NS = 'voiceOperator';
    const TAB_ID = '@local/dsh-voice-operator/operator-tab';
    const TAB_KIND = 'voice-operator';

    const DICT_RU = {
      title: 'Оператор',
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
      loadingModel: 'Загружаю…',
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
      loadingModel: 'Loading…',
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
        descriptor('ownerMessage', [param('text'), param('scopeId')]),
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
        descriptor('modelStatus', [param('model')]),
        descriptor('unloadModel', [param('model')]),
        descriptor('ackUiAction', [param('id')]),
        descriptor('ackResultNotice', [param('scopeId')]),
        descriptor('shutdownVoice', [param('scopeId')]),
        descriptor('ensureLoopback', []),
        descriptor('poll', [param('activeSessionId')]),
        descriptor('clientTrace', [param('entryJson'), param('scopeId')]),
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
        poll: async (activeSessionId) => unwrap(await remote.poll(activeSessionId), 'poll'),
        clientTrace: async (entryJson, scopeId) => { try { await remote.clientTrace(entryJson, scopeId); } catch { /* ignore */ } return { ok: true }; },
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
        .dvo-modelLoad { display:flex; flex-direction:column; gap:5px; padding:7px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); }
        .dvo-modelLoad.error { border-color:var(--dsw-alias-state-error-primary); }
        .dvo-modelLoadHead { display:flex; justify-content:space-between; align-items:baseline; gap:8px; font-size:11.5px; color:var(--dsw-alias-label-secondary); }
        .dvo-modelLoadName { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .dvo-modelLoadPercent { flex:none; font-variant-numeric:tabular-nums; color:var(--dsw-alias-label-tertiary); }
        .dvo-modelLoadTrack { height:4px; border-radius:2px; background:var(--dsw-alias-border-l1); overflow:hidden; }
        .dvo-modelLoadFill { height:100%; border-radius:2px; background:var(--dsw-alias-state-business-primary); transition:width .25s ease; }
        .dvo-modelLoad.error .dvo-modelLoadFill { background:var(--dsw-alias-state-error-primary); }
        .dvo-modelLoadSteps { display:flex; flex-wrap:wrap; gap:3px 10px; font-size:10.5px; color:var(--dsw-alias-label-tertiary); }
        .dvo-modelLoadStep.loading { color:var(--dsw-alias-brand-primary); }
        .dvo-modelLoadStep.done { color:var(--dsw-alias-state-business-primary); }
        .dvo-modelLoadStep.error { color:var(--dsw-alias-state-error-primary); }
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
      `;
      document.head.appendChild(style);
      return () => { style.remove(); };
    }

    // Hot-test audio constants (kit/scripts/голос-чат.py listen()/say()).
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
      async handleBridgeEvent(message, generation) {
        if (!message || !message.type) return;
        const api = this.api;
        const scopeId = this.scopeId || '';
        if (message.type === 'speech-start') {
          this._speechActive = true;
          this.voiceSpeaking = true;
          this.partialText = '';
          this._transcribingSince = 0;
          if (this.phase !== 'error') this.phase = 'speech';
          clientTrace(api, scopeId, 'vad-speech-start', {
            source: 'python-aec3',
            rms: Number(message.rms || 0),
            prob: Number(message.prob || 0),
            delayMs: Number(message.delay_ms || 0),
          });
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
          this._emit(true);
          return;
        }
        if (message.type === 'transcript-partial') {
          const partial = String(message.text || '').trim();
          if (partial) {
            this.partialText = partial;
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

    function ComposerDock({ api: baseApi, t, open, sessionId }) {
      const api = useMemo(() => scopeApi(baseApi, sessionId), [baseApi, sessionId]);
      const [snap, setSnap] = useState(null);
      useEffect(() => {
        let alive = true;
        const load = () => api.snapshot().then((value) => { if (alive) setSnap(value); }).catch(() => {});
        load();
        const timer = setInterval(load, 2000);
        return () => { alive = false; clearInterval(timer); };
      }, [api]);
      const state = snap ? snap.state : 'idle';
      return h('button', {
        type: 'button',
        className: 'dvo-dock',
        title: t('description'),
        onClick: () => { if (typeof open === 'function') open(); },
      },
      h('span', { className: 'dvo-dot ' + state }),
      h('span', null, t('title')),
      h('span', { style: { opacity: .7 } }, stateLabel(t, state)));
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
              setModelLoaded(!!status.loaded);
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
        if (!allLoaded) {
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
        const model = settingsModel || options.operatorModel || '';
        if (!model) return;
        const stopping = !!modelLoaded;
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
          if (result && result.ok) {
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
            snap.accessTier ? h('span', { className: 'dvo-tier' }, snap.accessTier) : null),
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
              type: 'button', className: 'dvo-btn' + (modelLoaded ? ' danger' : ''),
              disabled: !!busy,
              onClick: toggleModel,
            }, busy === 'unloadModel'
              ? t('unloadingModel')
              : (busy === 'loadModel' ? t('loadingModel') : t(modelLoaded ? 'stopModel' : 'loadModel')))),
          settingsNote ? h('div', { className: 'dvo-hint' }, settingsNote) : null) : null,
        (() => {
          if (!loadState) return null;
          const show = !!loadState.active || showSettings || loadState.ok === false;
          if (!show) return null;
          const steps = Array.isArray(loadState.steps) ? loadState.steps : [];
          const percent = Math.max(0, Math.min(100, Number(loadState.percent) || 0));
          const barPercent = loadState.active ? Math.max(3, percent) : (loadState.ok ? 100 : 0);
          return h('div', { className: 'dvo-loadWrap' },
            h('div', { className: 'dvo-modelLoad' + (loadState.ok === false ? ' error' : '') },
              h('div', { className: 'dvo-modelLoadHead' },
                h('span', { className: 'dvo-modelLoadName' }, loadState.message || (loadState.active ? 'Загрузка…' : '')),
                h('span', { className: 'dvo-modelLoadPercent' }, loadState.active ? `${percent}%` : (loadState.ok ? 'готово' : (loadState.ok === false ? 'ошибка' : '')))),
              h('div', { className: 'dvo-modelLoadTrack' }, h('div', { className: 'dvo-modelLoadFill', style: { width: `${barPercent}%` } })),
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
                disabled: !!busy || voice.active || !allLoaded,
                title: !allLoaded ? t('talkNeedsModel') : t('voiceConfirm'),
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
              disabled: !voice.active && (!!busy || !allLoaded),
              title: !allLoaded && !voice.active ? t('talkNeedsModel') : (voice.active ? t('stopTalk') : t('talk')),
              'aria-label': !allLoaded && !voice.active ? t('talkNeedsModel') : (t('talk') + (voice.active ? ' — ' + t('stopTalk') : '')),
              'aria-pressed': voice.active ? 'true' : 'false',
              onClick: () => { if (voice.active) stopConversation(); else startConversation(); },
            },
            voice.active ? h(StopIcon, { size: 15 }) : h(MicIcon, { size: 17 }),
            h('span', null, (!allLoaded && !voice.active) ? t('talkNeedsModel') : t('talk'))),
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
      ctx.effect(() => ctx.locale.register(NS, { ru: DICT_RU, en: DICT_EN }), 'dsh-voice-operator: dictionaries');
      ctx.effect(() => installStyles(), 'dsh-voice-operator: styles');
      return ctx.remote.$mount(VOICE_REMOTE).then(() => {
        ctx.inject(['remote.voiceOperator', 'slots'], (scope) => {
          const api = createApi(scope.remote.voiceOperator);
          const t = scope.locale.bind(NS);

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
          const timer = setInterval(poll, 300);
          scope.effect(() => () => {
            speechDisposed = true;
            pendingSpeechQueue.length = 0;
            clearInterval(timer);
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
