/**
 * Operator-scoped tools registered by the `voice-operator` agent preset.
 * Every tool delegates to the root VoiceOperatorService, which checks that
 * the calling agent is the operator and enforces confirmation/policy rules.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'voice-operator-tools';
export const inject = ['tools', 'voiceOperator'];

const render = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }];
const JSON_OUTPUT = { schema: { type: 'json' }, render };

export function createOperatorTools(service) {
  const operate = (agent, action) => {
    if (!service.isOperator(agent)) throw new Error('voice-operator: инструмент доступен только агенту-оператору');
    return action();
  };

  const askOwner = defineTool({
    name: 'ask_owner',
    description: 'Задать хозяину короткий уточняющий вопрос (озвучивается и показывается в панели оператора).',
    parameters: {
      question: { type: 'string', required: true, description: 'Короткий вопрос хозяину.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.askOwner(args.question));
    },
  });

  const proposeBrief = defineTool({
    name: 'propose_brief',
    description: 'Собрать или обновить бриф для исполнителя и перевести задачу в ожидание подтверждения хозяина. Сам бриф не запускает.',
    parameters: {
      goal: { type: 'string', required: true, description: 'Цель задачи.' },
      context: { type: 'string', description: 'Контекст и исходные данные.' },
      constraints: { type: 'string', description: 'Ограничения.' },
      acceptance: { type: 'string', description: 'Критерии приёмки.' },
      target_session: { type: 'string', description: 'Целевая сессия исполнителя (необязательно).' },
      model: { type: 'string', description: 'Модель исполнителя provider/model (необязательно).' },
      detail_mode: { type: 'string', description: 'Режим детализации (кратко/обычно/подробно).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.proposeBrief(args));
    },
  });

  const startTask = defineTool({
    name: 'start_executor_task',
    description: 'Запустить подтверждённый хозяином бриф в существующей сессии исполнителя. Без подтверждения хозяина детерминированно отказывает.',
    parameters: {
      brief_id: { type: 'string', required: true, description: 'Идентификатор подтверждённого брифа.' },
      brief_hash: { type: 'string', required: true, description: 'sha256 текста брифа.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.startExecutorTask(args.brief_id, args.brief_hash));
    },
  });

  const cancelTask = defineTool({
    name: 'cancel_executor_task',
    description: 'Отменить текущую задачу оператора и прервать ход исполнителя.',
    parameters: {
      reason: { type: 'string', description: 'Причина отмены.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.cancelExecutorTask(args.reason || 'отменено оператором'));
    },
  });

  const executorStatus = defineTool({
    name: 'executor_status',
    description: 'Вернуть краткий статус исполнителя и последние вехи задачи.',
    parameters: {},
    output: JSON_OUTPUT,
    async execute(_args, exec) {
      return operate(exec.agent, () => service.executorStatus());
    },
  });

  const setExecutorModel = defineTool({
    name: 'set_executor_model',
    description: 'Сменить модель существующей сессии исполнителя по политике доступа. Не меняет модель оператора и дефолт пользователя.',
    parameters: {
      provider: { type: 'string', required: true, description: 'Провайдер модели, например opencode-go.' },
      model: { type: 'string', required: true, description: 'Идентификатор модели.' },
      reasoning_effort: { type: 'string', description: 'Усилие рассуждения (необязательно).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.setExecutorModel(args.provider, args.model, args.reasoning_effort || ''));
    },
  });

  const speak = defineTool({
    name: 'speak',
    description: 'Озвучить текст хозяину через голосовой контур оператора.',
    parameters: {
      text: { type: 'string', required: true, description: 'Текст для озвучки.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.speakText(args.text));
    },
  });

  const voiceUiAction = defineTool({
    name: 'voice_ui_action',
    description: 'Выполнить разрешённое пользовательское действие интерфейса DSH голосом (например, открыть панель оператора).',
    parameters: {
      action: { type: 'string', required: true, description: 'Идентификатор действия из allowlist.' },
      params: { type: 'string', description: 'JSON-параметры действия (необязательно).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      return operate(exec.agent, () => service.voiceUiAction(args.action, args.params || ''));
    },
  });

  return { askOwner, proposeBrief, startTask, cancelTask, executorStatus, setExecutorModel, speak, voiceUiAction };
}

export function apply(ctx) {
  const service = ctx.voiceOperator;
  const tools = createOperatorTools(service);
  for (const [key, tool] of Object.entries(tools)) {
    ctx.effect(() => ctx.tools.register(tool), `voice-operator tool: ${key}`);
  }
}
