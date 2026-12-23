# Мета-фреймворки, память и платформы навыков: что берём

Разбор 01.11.2026. Восемь новых клонов (девятый, `danielmiessler/fabric`, разобран раньше в `tooling-personal.md`). Пути — от корня клона, ссылка «файл:строка» сверяется `python kit/checks/tests/verify_notes.py`. Читаны файлы, а не описания из рассылки.

**Заказ владельца:** второй список — «мета-фреймворки» (Superpowers, grill-me, BMAD, addyosmani), системы памяти (Memory Bank, RIPER-5) и платформы управления навыками (meta_skill, PM Skills, fabric). Вопрос: что из этого ближе к нашей задумке и что забирать.

## 1. obra/superpowers

MIT, `2ce8aa1`, 2026-10-21, 2,1 МБ, 15 навыков в `skills/`: brainstorming, writing-plans, subagent-driven-development, writing-skills, systematic-debugging, verification-before-completion и др.

1. **Запрет начинать без допроса.** `internal/research/obra-superpowers/skills/brainstorming/SKILL.md:3`: навык «MUST use before any creative work… in software or out of it». Порядок жёсткий: разложить варианты отдельным сообщением, дать человеку выбрать, написать дизайн, получить одобрение и только потом план — `:28`. **Взять частично.** У нас тот же принцип в `kit/START.md` и навыке `00`; отличие — у нас жёсткий лимит вопросов (5/3), у них допрос до закрытия дерева решений.
2. **Мета-навык написания навыков через TDD.** `internal/research/obra-superpowers/skills/writing-skills/SKILL.md:14`: «пишешь pressure-сценарии с субагентами, смотришь, как агент падает без навыка, пишешь навык, смотришь, как проходит». `:16`: «если ты не видел, как агент провалился без навыка, ты не знаешь, что навык учит правильному». **Взять:** это сильнее нашей формы `skill-eval.md` — добавить в неё базовую линию (поведение без навыка) как обязательный пункт.
3. **Таблица анти-рационализации.** `internal/research/obra-superpowers/skills/verification-before-completion/SKILL.md:61`: таблица «отмазка → реальность»: «Should work now» → «RUN the verification», «I'm confident» → «Confidence ≠ evidence», «I'm tired» → «Exhaustion ≠ excuse», «Partial check is enough» → «Partial proves nothing». `:50` — красные флаги: слова «should», «probably», «seems to», восторг до проверки. **Взять.** У нас есть «не объявлять готовым», но нет разбора конкретных отговорок.
4. **Планы микро-шагами с критерием проверки каждого шага** — `internal/research/obra-superpowers/skills/writing-plans/SKILL.md` (разделы «Task Right-Sizing», «Step Granularity»). **Подтвердилось:** наш `planning.md` требует «как поймём, что сработало» у каждого шага, и `verify_planning.py` это проверяет.

**Отклонено:** subagent-driven development как рабочий режим — у нас шаг делает агент с человеком, а не «свежие субагенты»; дисциплина субагентов — инструмент разработки набора, не пользовательского маршрута.

## 2. mattpocock/skills

MIT, `4ae2317`, 2026-10-31, 1,1 МБ. Ключевые файлы: `docs/productivity/grill-me.md`, `docs/engineering/grill-with-docs.md`, `docs/productivity/writing-for-agents.md`.

1. **Допрос «фронтом», а не по одному.** `internal/research/mattpocock-skills/docs/productivity/grill-me.md:3`: «спрашивает раундами; каждый раунд — весь фронт, то есть все вопросы, чьи предпосылки уже выяснены; никогда не спрашивает то, что зависит от ещё не полученного ответа». **Взять как правило выбора вопросов.** Наш лимит 5/3 не отменяется: правило говорит, *какие* вопросы задавать, а не сколько.
2. **Провал — пассивность.** `:25`: «сорок раз „согласен“ — план написал агент, человек кивнул; кажется продуктивным, потому что длинно, но не решено ничего». **Взять как проверку:** вывод на подтверждение с длинным списком «ок» не считается согласием.
3. **Stateless против stateful.** `internal/research/mattpocock-skills/docs/engineering/grill-with-docs.md:3`: stateful-вариант читает репозиторий и хранит выученное в `GLOSSARY.md` и ADR; `:5` — пишет в репозиторий, поэтому нужны безопасные пути. **Подтвердилось:** у нас это `workspace/n0001_ai_tech/n0001_workspace/artifacts/memory/decisions.md` и `kit/GLOSSARY.md`.
4. **writing-for-agents.** Документ для агента пишется под минимальный расход токенов: императивы, однозначные термины, без маркетинга. **Подтвердилось:** наш `kit/AGENTS.md` §10 «два читателя» и правило «человеку не показывают кухню».

## 3. addyosmani/agent-skills

MIT, `8bfcc1f`, 2026-10-30, 1,6 МБ, 25 навыков (`skills/`): interview-me, planning-and-task-breakdown, using-agent-skills, doubt-driven-development, verification и др.

1. **Мета-навык выбора навыка.** `internal/research/addyosmani-agent-skills/skills/using-agent-skills/SKILL.md:3`: «Discover and invoke agent skills… meta-skill that governs how all other skills are discovered»; `:14` — дерево решений «задача пришла → какая фаза → какой навык». **Подтвердилось:** наш `m2-work-router` + `INDEX.md` делают то же; брать нечего, кроме формы дерева.
2. **Анти-рационализация в правилах проекта.** `internal/research/addyosmani-agent-skills/AGENTS.md:56`: «следующие мысли неверны и должны игнорироваться: „это слишком мелко для навыка“, „я быстро реализую“, „сначала соберу контекст“»; `:60`. **Взять:** короткая таблица отговорок в `kit/AGENTS.md` (см. §7).
3. **Каталог навыков инженерных процессов** (`planning-and-task-breakdown`, `interview-me`, `constraint-driven-development`, `doubt-driven-development`) — **подтверждение**: наш маршрут и `m3-judge` покрывают те же зоны для другой задачи.

**Отклонено:** 25 инженерных навыков целиком — другой домен (разработка кода); `evals/` и хуки — кода не копируем.

## 4. bmad-code-org/BMAD-METHOD

MIT, `bd70c64`, 2026-10-31, 6,2 МБ, 613 файлов: роли, воркфлоу, модули, установщик.

1. `internal/research/bmad-code-org-BMAD-METHOD/README.md:8`: «Agile Ai Driven Development — turn an idea or change request into working software without giving up the thinking»; `:10` — «decisions stay explicit, context carries forward, and the process sizes itself to the work». **Взять одну фразу как принцип:** процесс масштабируется под работу, но решения остаются явными.
2. Виртуальная команда ролей (ПМ, архитектор, UX, QA) — **отклонить.** У нас ответственность за решение у человека, агент не подменяет роли; «команда агентов» размывает подпись и вердикт.

## 5. vanzan01/cursor-memory-bank

Лицензии нет (правовая неопределённость), `7d879d8`, 2026-01-07, 1,5 МБ.

1. `internal/research/vanzan01-cursor-memory-bank/README.md:3`: «token-optimized, hierarchical task management system»; команды `/van` (инициализация), `/plan`, `/creative`, `/build`, `/reflect`, `/archive` — `:13-17`; файлы памяти: `tasks.md`, `activeContext.md`, `progress.md`, `projectbrief.md`, плюс `creative/` и `archive/`.
2. **Что взять:** разделение «задачи / активный контекст / прогресс / архив» как **вид** одного состояния. У нас это уже есть полями `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` и файлами `workspace/n0001_ai_tech/n0001_workspace/artifacts/research-queue.md`, `workspace/n0001_ai_tech/n0001_workspace/artifacts/memory/decisions.md`; второй комплект файлов завёл бы второй источник правды, что запрещено.
3. **Отклонить:** уровни сложности 1–4 и команды фаз — у нас фиксированный маршрут и роутер `m2`, который выбирает шаг по состоянию.

## 6. johnpeterman72/cursor_memory_riper_framework

Лицензии нет, `55969ae`, 2025-06-28, 0,1 МБ; в README прямо сказано «repo will NOT be maintained» — `internal/research/johnpeterman72-cursor_memory_riper_framework/README.md:1`.

1. `:6`: «robust rule set framework… designed to temper Claude's over-enthusiasm, ensuring it stays on track» — набор правил, который физически не даёт агенту прыгнуть из фазы планирования в исполнение.
2. **Подтвердилось:** у нас это ворота `03` (не собирать артефакт до проверки фактов), `m3-judge` и подпись человека; машинная часть — `check_workspace.py`. Нового брать нечего, репозиторий не поддерживается.

## 7. deanpeters/Product-Manager-Skills

**CC BY-NC-SA 4.0** (некоммерческая, с сохранением условий), `cfcb697`, 2026-10-15, 11,3 МБ, 483 файла: PM-артефакты и навыки под агентные среды, git-процесс.

**Не берём:** лицензия запрещает перенос в наш набор даже фрагментами без совместимой лицензии; домен — продуктовые артефакты, которые мы уже отклоняли (PRD, роадмапы). Только чтение как источник формулировок, и то без копирования.

## 8. Dicklesworthstone/meta_skill (`ms`)

MIT с rider-условием, `9eaa0d6`, 2026-11-01, 17,4 МБ, 519 файлов; Rust CLI.

1. `internal/research/Dicklesworthstone-meta_skill/README.md:13`: «local-first skill management platform» — SQLite + Git, гибридный поиск (лексический + семантический), граф зависимостей, провенанс, MCP-интеграция; `:42` — двойное хранение: SQLite для запросов, Git для истории.
2. **Что взять:** идею **провенанса навыка** (откуда правило пришло и когда менялось). У нас провенанс живёт только во внутренних заметках — публичный навык источник не называет; это уже зафиксировано в аудите покрытия.
3. **Отклонить платформу:** рантайм, база и MCP — второй источник правды и сеть; наш навык — markdown-файл и ссылки, проверяемые `verify_notes.py`.

## 9. danielmiessler/fabric (уже разобран)

MIT, в партии 2; `tooling-personal.md`. Patterns — библиотека формулировок (`extract_wisdom` и родственные), не методология. **Статус:** источник формулировок для документов, в навыки не переносится.

## Что у нас уже есть — честное сравнение

| Принцип из рассылки | Наш эквивалент | Сильнее или слабее |
|---|---|---|
| «Сначала допроси» (grill-me, brainstorming) | `kit/START.md` + `00-onboarding-interview`: один вопрос за сообщение, гейты, лимит 5/3, стоп-условия | **сильнее в дисциплине** (лимит, стоп-условия, запрет советов без состояния); слабее в полноте дерева решений — берём «фронт» как правило выбора вопросов |
| Жёсткие фазовые гейты (RIPER-5, Superpowers) | ворота `03`, `m3-judge`, подпись, `check_workspace.py`, `m2-work-router` | **равно или сильнее**: у нас гейты машинно проверяются и требуют подписи |
| Внешний стейт в Markdown (Memory Bank) | `workspace/n0001_ai_tech/n0001_workspace/artifacts/state.md` — единственная точка, `memory/decisions.md`, `planning.md`, журналы | **сильнее в целостности** (одна точка состояния, подпись решения), слабее в модульности для долгих проектов — но второй комплект файлов запрещён |
| Анти-рационализация (addyosmani, Superpowers) | «судья не автор», стоп-условия, запреты в навыках | **слабее**: нет таблицы конкретных отговорок |
| Мета-навык написания навыков | ? | **пробел**: как добавить навык, не сломав 16 проверок, нигде не описано |
| Eval навыков | `skill-eval.md` + `eval_skills.py` | **слабее**: нет базовой линии «как агент ведёт себя без навыка» |

## Что стоит взять (финальный список)

1. **Гейт доказательства в `m3-judge`.** Формула «назови команду → выполни заново → прочитай вывод → сверь → только потом утверждай» и таблица «утверждение / чем доказывается / чего недостаточно» — `internal/research/obra-superpowers/skills/verification-before-completion/SKILL.md:25`, `:40`. Плюс обязательные секции «за» и «против» со ссылками — `internal/research/danielmiessler-fabric/data/patterns/analyze_claims/system.md:20-46`; готовый образец рационализаций — `internal/research/addyosmani-agent-skills/skills/interview-me/SKILL.md:200`; формат вердикта с построчным списком отклонений — `internal/research/johnpeterman72-cursor_memory_riper_framework/cursor_enhanced_rule_set.md:112-120`.
2. **Таблица анти-рационализации в `kit/AGENTS.md`.** Отговорки уровня проекта («задача простая», «я уверен», «устал», «частичной проверки хватит») и их опровержение; с привязкой в `canon.required`, чтобы блок не исчез. Источники: `internal/research/obra-superpowers/skills/using-superpowers/SKILL.md:37`, `internal/research/addyosmani-agent-skills/AGENTS.md:56`.
3. **Мета-навык написания навыков `m6-skill-writer`** (dev-mode). Контракт разделов навыка: Overview / When to Use / Process / **Common Rationalizations** / Red Flags / Verification — `internal/research/addyosmani-agent-skills/docs/skill-anatomy.md:67`; TDD-дисциплина «сценарий давления без навыка → навык → сценарий проходит» — `internal/research/obra-superpowers/skills/writing-skills/SKILL.md:14`; идея машинной проверки триггерной формулировки — `internal/research/deanpeters-Product-Manager-Skills/scripts/check-skill-triggers.py:165-190`; зависимости навыков как данные — `internal/research/Dicklesworthstone-meta_skill/migrations/001_initial_schema.sql:234-238`.
4. **Базовая линия в eval-контуре.** Прогон без навыка (агент проваливается) → с навыком (проходит); отвлекающий промпт обязан называть, какой навык должен выиграть; в отчёт — хэш проверяемого файла (привязка прогона к версии) — идея `content_hash` из `internal/research/Dicklesworthstone-meta_skill/migrations/001_initial_schema.sql:19`. Правится `kit/templates/reviews/skill-eval.md` и `kit/checks/tests/eval_skills.py`.
5. **Дисциплина реестра и вопросов.** «Одна ветка — один триггер»: указатель (строка реестра, `description`) — условие срабатывания, а не заголовок; формулировка указателя решает, сработает ли навык — `internal/research/mattpocock-skills/docs/productivity/writing-for-agents.md:26`; в `00-onboarding-interview` — рекомендованный вариант в вопросе («да» = согласие) и правило зависимых вопросов: вопрос, зависящий от ещё открытого, уходит в следующий раунд — `internal/research/mattpocock-skills/docs/productivity/grilling.md:5`, `:27`.
6. **Дешёвые проверки до правок навыков.** В `verify_skills.py`: обязательные разделы (минимум «Когда запускать» и стоп-условия/запреты) и уникальность триггеров; в `05-validation-gate` — чек-лист ворот «все ДА → дальше, любое НЕТ → шаг не закрыт» — идея `internal/research/vanzan01-cursor-memory-bank/.cursor/rules/isolation_rules/Level1/workflow-level1.mdc:42-52`.

**Порядок внедрения по цене:** сначала проверки (п. 6, без правки навыков), затем контракты `m3-judge` (п. 1), затем гейты `05`, затем `m6-skill-writer` и eval-базовая линия (п. 3–4).

**Не берём:** виртуальную команду BMAD, уровни Memory Bank, платформу meta_skill с MCP/SQLite, PM-артефакты (лицензия и домен), копии чужих файлов. Из BMAD полезного для нас не осталось: каталог по запросу и «не менять работу без согласия» у нас уже есть, а бесконечная дивергенция идей противоречит нашим стоп-условиям.
