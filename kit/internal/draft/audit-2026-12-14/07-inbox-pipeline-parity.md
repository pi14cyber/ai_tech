# 07. Парность пайплайна инбокса с 77K_documents

Дата: 15.12.2026. Вопрос владельца: полностью ли интегрирован пайплайн инбокса из 77K, с реестрами.
Ответ: **нет, ядро перенесено, полной парности с реестрами нет.** Сверка ниже.

## Матрица

| Компонент 77K | У нас | Статус |
|---|---|---|
| Зоны `инбокс/вопросы|запросы|ответы`, журнал, статусы | `inbox/questions|requests|answers`, журнал 7 колонок | ✅ (ASCII — C8) |
| `scripts/инбокс.py` (новая/запрос/закрыть/статус/проверить) | `kit/checks/tests/inbox.py` (5 команд) | ✅ |
| Приёмка «инбокс» | `kit/checks/tests/verify_inbox.py` | ⚠️ базовая: зоны, журнал, дубли, пары, выезды, «одна в работе» |
| `kit/checks/tests/selftest_inbox.py` | `kit/checks/tests/selftest_inbox.py` | ✅ зелёный |
| `kit/checks/tests/pair_rules.py --selftest` | `kit/checks/tests/pair_rules.py --selftest` | ✅ зелёный, тестов меньше |
| TXT-first (`scripts/inbox_to_txt.py`) | `kit/checks/tests/inbox_to_txt.py` | ✅ + OCR-фолбэк |
| Кейс-шаблон и депозит | `kit/templates/inbox/case.md` | ✅, но пути депозита не проверяются |
| `check_uncommitted.py` | `kit/checks/tests/check_uncommitted.py` | ✅ |
| `new_request.py` + `request_precheck.py` | — | ❌ пары создаются вручную |
| Полнота ответа (Q1.N, лишние блоки, финальная строка) | — | ❌ `pair_rules` проверяет только заготовку/статус |
| `verify_requests.py` / `verify_research.py` для инбокса | есть для `workspace/n0001_ai_tech/n0001_workspace/artifacts/`/`kit/internal` | ❌ инбокс не покрыт |
| Гейт «запрос параллельно разрешён» | `--gate` блокирует незакрытую пару | ❌ расходится: 77K параллельные разрешает |
| Сырой ответ (`_ответ_сырой.md`), два слоя | — | ❌ (D16: один канал) |
| `verify_txt_pairs.py`, `РЕЕСТР-пдф-тхт.md` | INDEX только | ❌ глобальной проверки пар PDF→TXT нет |
| Проверка путей депозита и кейс-ссылок | — | ❌ |
| `факты.yaml` + `verify_facts.py`, реестр источников S-ID | — | ❌ наши депозиты — карточки знаний без ID |
| `реестр-проектов.md`, `gen_answers_index --check` | — | ❌ |
| `sources_status.py --strict` | `workspace/n0001_ai_tech/n0001_workspace/artifacts/sources/.../ПЕРВОИСТОЧНИКИ.md` | ⚠️ файл-аналог есть, сверки нет |
| `verify_questions`, `check_appl_folders`, `verify_impact` | — | ❌ 77K-специфичны, не переносились |

## Вывод

Для рабочего пайплайна хватает ядра: приём, журнал, пара, TXT, закрытие, приёмка, selftest.
До полной парности не хватает: машинной полноты ответа, нового запроса из скрипта, TXT-реестра
пар, проверки депозитов, реестров фактов/источников/проектов и сверки первоисточников.
Порядок: блокеры (полнота ответа, гейт, депозит/TXT) → реестры (TXT-пары, факты, источники,
проекты) → 77K-специфичные блоки по необходимости. Осознанные отличия: C8 (ASCII), D18
(непрочитанное не валит), D16 (один канал).

## Обновление 15.12.2026: парность доделана

- `new_request.py` — создание пары + precheck + строка журнала.
- `pair_rules.py` — Q-полнота (блоки, ссылки/объём, финальная строка) и ворота как в 77K:
  параллельные запросы разрешены, блокирует только единица «в работе» и закрытая пара в инбоксе.
- `inbox.py` — проверка путей депозита и кейс-ссылок.
- `verify_txt_pairs.py` + `workspace/n0001_ai_tech/n0001_workspace/artifacts/inbox-txt/REGISTRY.md` — пары «тяжёлый файл → TXT».
- `sources_status.py` — структура и пути `ПЕРВОИСТОЧНИКИ.md`.
- `verify_facts.py` — реестр фактов (опционален, пока не заведён).
- `gen_answers_index.py` + `workspace/n0001_ai_tech/n0001_workspace/artifacts/cases/ANSWERS-INDEX.md` — индекс архивных ответов.
- Всё вызывается 18-й проверкой `verify_inbox.py`; число проверок приёмки не менялось.
- Осталось из 77K-специфичного: двухслойные ответы (`_ответ_сырой.md`) — сознательно нет (D16);
  реестр проектов не заведён (нет данных).

## Обновление 2 (15.12.2026): реестры F/S — итоговый артефакт

- `kit/knowledge/sources.yaml` — 22 источника (S-001…S-022), связаны с локальными файлами/клонами.
- `kit/knowledge/facts.yaml` — 26 фактов (F-001…F-026): сжатые утверждения, ссылка на S-ID, уровень, статус, дата, теги.
- `gen_registry_md.py` собирает `REGISTRY-FACTS.md`/`REGISTRY-SOURCES.md`; `--check` сверяет.
- `verify_facts.py` переписан на схему F/S и входит в 18-ю проверку (вместе с `gen_registry_md.py`).
- Депозит кейса и журнала теперь принимает F-ID/S-ID; правило записано в AGENTS §3, GLOSSARY, шаблоне кейса, концепте §18.

## Обновление 3 (15.12.2026): импакт и заявки

- `verify_impact.py` — портирован принцип 77K: содержательный ответ обязан объявить
  `**Импакт:** F-…/S-…` или «нет — причина»; F/S сверяются с реестрами; старые ответы до cutoff
  не проверяются. Вызывается 18-й проверкой.
- `check_application_packs.py` — обобщённый аналог `check_appl_folders.py`: 77K привязан к
  `реестр-инвесторов.csv`, у нас условная проверка `workspace/n0001_ai_tech/n0001_workspace/artifacts/applications/` + `APPLICATIONS.md`
  (нет папки — пропуск). Принцип: папка заявки только для активного адресата.
- Оба добавлены в extra-проверки `verify_inbox.py`; число блоков приёмки не менялось.

## Обновление 4 (15.12.2026): структура и пример заявок

- `verify_structure.py` догнал 77K по типу проверки: обязательные зоны (kit/rules…workspace,
  inbox/questions|requests|answers), whitelist реестров в `kit/knowledge` (INDEX, facts, sources,
  REGISTRY-*), запрет старых каталогов (`docs/`, `реестры/`, `workspace/n0001_ai_tech/n0001_workspace/artifacts/responses/inbox`,
  кириллические зоны), скан устаревших путей в живых доках. Нашлась реальная нестыковка:
  `workspace/n0001_ai_tech/n0001_workspace/artifacts/responses/inbox` в `AGENTS.md`/`METHODOLOGY.md` → исправлено на `inbox/answers`.
- Добавлен пример домена заявок: `kit/internal/examples/applications-grants/` — показывает
  обобщённую проверку `check_application_packs.py` без инвесторской схемы 77K.
