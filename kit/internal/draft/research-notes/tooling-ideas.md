# Клоны идей и гипотез: что берём для шагов 01–02

Разбор 01.11.2026. Клоны: `internal/research/ata-akhunzhanov-hypolab` (PolyForm Noncommercial 1.0.0 — код не берём) и `internal/research/eltntawy-idea-discovery-playbook` (MIT). Пути — от корня клона, ссылка «файл:строка» сверяется `python kit/checks/tests/verify_notes.py`.

## hypolab (H)

Плагин для агентных CLI: одна команда гонит семь фаз — гипотеза, ресёрч, проверка, лендинг, деплой, аутрич, отчёт — `internal/research/ata-akhunzhanov-hypolab/skills/hypolab/SKILL.md:9`. Лицензия запрещает перенос кода; берём только формулировки.

1. **Формула гипотезы и три критерия.** «We believe that [segment] will [action] when/because [trigger]» плюс проверяемость, точность, дискретность; одно утверждение без «и» — `internal/research/ata-akhunzhanov-hypolab/references/frameworks/testing-business-ideas.md:13`, `:31`. **Взять:** в `02-hadi-hypothesis` добавлено правило делить склейку «сделаем X и Y» на две гипотезы (частично уже было через «одну переменную»).
2. **Тип риска отдельным полем.** Рискованное допущение относится к problem / solution / monetization / distribution — `internal/research/ata-akhunzhanov-hypolab/references/schemas/hypothesis.schema.yaml:66-72`. **Взять:** в `01-field-filter` добавлен вопрос «в каком слое риск»: риск в деньгах или дистрибуции разговором не проверяется, значит поле не то.
3. **Критерий смерти с датой и действием.** «Если метрика не достигла порога к дате — kill/pivot» — `internal/research/ata-akhunzhanov-hypolab/references/frameworks/popper-falsifiability.md:42`. **Взять:** в `02` добавлено требование к порогу провала рядом с критерием подтверждения.
4. **Запрет ad hoc rescue.** Критерии, объявленные до старта, нельзя править задним числом: сдвиг порога или продление срока — уже спасение гипотезы — `internal/research/ata-akhunzhanov-hypolab/references/frameworks/popper-falsifiability.md:16-24`. **Взять:** в `02` добавлено правило «критерий заморожен при старте, правка — отдельной строкой с причиной».
5. **Обратная формулировка.** К гипотезе писать инверсию «что сделало бы это ложным?» и искать именно её — `internal/research/ata-akhunzhanov-hypolab/references/frameworks/testing-business-ideas.md:35`. **Взять:** в `02` добавлен раздел «Обратная формулировка».
6. Машинный контроль артефакта по схеме — `internal/research/ata-akhunzhanov-hypolab/skills/lab-outline/SKILL.md:97`, `internal/research/ata-akhunzhanov-hypolab/references/schemas/validate.py:9`. **Рассмотреть:** у нас `check_workspace.py` не проверяет `hadi-tracker.md` и `field-choice.md`; отдельный заказ.

## idea-discovery-playbook (P)

Шестнадцать навыков discovery до кода, фазы 0–7 — `internal/research/eltntawy-idea-discovery-playbook/skills/discovery-playbook/SKILL.md:19-28`.

1. **Карта допущений «важность × доказанность».** Приоритет — высоковажное с низкой доказанностью, 3–5 допущений на спринт, каждому самый дешёвый опровергающий тест — `internal/research/eltntawy-idea-discovery-playbook/skills/assumption-map/SKILL.md:18`, `:24`. **Частично уже есть:** `workspace/n0001_ai_tech/n0001_workspace/artifacts/assumptions.md` и условие смерти. **Рассмотреть:** колонки «чем опровергаем» и «порог провала» в `kit/templates/knowledge/assumptions.md`.
2. **Реестр допущений с колонками теста и провала** — `internal/research/eltntawy-idea-discovery-playbook/skills/assumption-map/SKILL.md:33`. **Рассмотреть:** то же, следующий заказ по шаблону.
3. **Кто не клиент.** До разговоров назвать, кто клиентом не является — `internal/research/eltntawy-idea-discovery-playbook/skills/problem-discovery/SKILL.md:16`. **Взять:** в `01-field-filter` добавлен дисквалификатор сегмента.
4. **Числовой критерий смерти проблемы** — меньше половины релевантных интервью подтверждают боль — `internal/research/eltntawy-idea-discovery-playbook/skills/problem-discovery/SKILL.md:92`. **Рассмотреть:** у фильтра `01` нет числа, при котором поле признаётся мёртвым; это следующий заказ, а не правка на ходу.
5. **Два порога в плане проверки** — success и явный fail threshold — `internal/research/eltntawy-idea-discovery-playbook/skills/validation-experiments/SKILL.md:50-52`. **Взять:** в `02` добавлен порог провала.
6. **«Что не проверяли»** отдельной строкой в сводке — `internal/research/eltntawy-idea-discovery-playbook/skills/discovery-synthesis/SKILL.md:36-38`. **Рассмотреть:** белое пятно есть в `01`, в выдаче `02` такой строки нет.

## Что не берём

- **Сеть:** MCP-серверы Telegram и Yandex, деплой лендинга — `internal/research/ata-akhunzhanov-hypolab/.mcp.json:1`; наш агент сетевых запросов не делает.
- **Синтетические пользователи** — авторы сами называют их фильтром, а не валидацией: `internal/research/ata-akhunzhanov-hypolab/references/frameworks/synthetic-users-limits.md:38`. Данные у нас только от живых людей.
- **Пайплайн из 15 + 16 навыков** и установка через npx — `internal/research/eltntawy-idea-discovery-playbook/README.md:8`: набор превратился бы в каталог.
- **Рыночная часть:** market sizing, LTV/CAC, weighted scorecard — `internal/research/eltntawy-idea-discovery-playbook/skills/idea-scorecard/SKILL.md:33`: нужны внешние данные, а взвешенная оценка подменяет вердикт по ступеням сигнала.
- **Платный трафик, fake door, Stripe** — противоречит таймбоксу артефакта и проверке разговором.

## Вердикт

Не «только подтверждение»: четыре правила вошли в навыки `01`/`02` (слой риска, кто не клиент, заморозка критерия, обратная проверка), порог провала добавлен; шаблоны `assumptions.md` и `field-choice.md` ждут отдельного заказа — колонки «чем опровергаем», «порог провала» и «кто не клиент». Остальное — подтверждение уже написанного.
