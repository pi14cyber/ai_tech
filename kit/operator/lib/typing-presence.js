/**
 * Чистый детектор набора текста владельцем по штатному снимку InputShell DSH.
 *
 * Вход: { sessionId, draft, draftRev, phase } — sessionId плюс поля снимка InputShell.
 * draft — обычная строка текста composer из нативного useInput/InputShell.
 * Никаких DOM-событий, input/beforeinput, isTrusted или опроса contenteditable.
 *
 * Политика:
 *  - первый снимок сессии — только базовый замер, печатью не считается;
 *  - смена сессии сбрасывает и базовый текст, и активную печать;
 *  - набором считается только увеличение длины draft (вставка символов);
 *    удаление, перемещение каретки и равная по длине замена таймер не продлевают;
 *  - пока фаза редактора не plain/claimed (отправка, очередь, отправлено),
 *    печать сбрасывается;
 *  - отметка живёт ровно holdMs после последней вставки, каждое продление
 *    сдвигает её на now.
 */
export const TYPING_HOLD_MS = 10000;
const EDITABLE_PHASES = new Set(['plain', 'claimed']);

export function createTypingDetector({ holdMs = TYPING_HOLD_MS } = {}) {
  const hold = Math.max(1, Number(holdMs) || TYPING_HOLD_MS);
  let sessionId = '';
  let baselineDraft = '';
  let baselineReady = false;
  let markedAt = 0;

  const activeAt = (now) => markedAt > 0 && now >= markedAt && now - markedAt < hold;

  return {
    /**
     * @returns {{active:boolean, markedAt:number, typedNow:boolean, reason:string}}
     */
    observe(input, now = Date.now()) {
      const state = input && typeof input === 'object' ? input : {};
      const sid = String(state.sessionId || '');
      const draft = typeof state.draft === 'string' ? state.draft : '';
      const phase = state.phase === undefined ? 'plain' : String(state.phase || 'plain');
      // Смена сессии: чужой/сохранённый черновик — новая база, не печать.
      if (sid !== sessionId) {
        sessionId = sid;
        baselineDraft = draft;
        baselineReady = true;
        markedAt = 0;
        return { active: false, markedAt: 0, typedNow: false, reason: 'session-baseline' };
      }
      if (!baselineReady) {
        baselineDraft = draft;
        baselineReady = true;
        return { active: false, markedAt: 0, typedNow: false, reason: 'baseline' };
      }
      const previousLength = baselineDraft.length;
      const grew = draft.length > previousLength;
      baselineDraft = draft;
      let typedNow = false;
      let reason = 'unchanged';
      if (!EDITABLE_PHASES.has(phase)) {
        markedAt = 0;
        reason = 'not-editable';
      } else if (grew) {
        // Если предыдущая отметка уже истекла, это новая вспышка печати.
        markedAt = Number(now) || Date.now();
        typedNow = true;
        reason = 'insert';
      } else if (draft.length < previousLength) {
        // baseline уже обновлён; удаление не продлевает таймер.
        reason = markedAt && activeAt(Number(now) || Date.now()) ? 'deleted' : 'deleted-idle';
      }
      const nowMs = Number(now) || Date.now();
      return { active: activeAt(nowMs), markedAt, typedNow, reason };
    },
    /** Проверка без нового снимка (для таймера истечения в UI). */
    status(now = Date.now()) {
      const nowMs = Number(now) || Date.now();
      return { active: activeAt(nowMs), markedAt, sessionId, expiresAt: markedAt ? markedAt + hold : 0 };
    },
  };
}
