# 01. Инвентарь локальных репозиториев

Дата: 14.12.2026. Режим: разработка набора, read-only по отношению к чужим репозиториям.
Метод: обход всех папок «GitHub» на дисках, `git log/status` без правок, поиск маркеров агентной
инфраструктуры, чтение только правил и шапок скриптов. Сеть не использовалась; внешние ссылки
из переписки не открывались. Сырые данные — [`repo-inventory.tsv`](repo-inventory.tsv).

## 1. Где лежат репозитории

Пять папок с именем «GitHub»; 35 репозиториев (33 уникальных: один старый репо продублирован).

| Корень | Репо | Живых за 60 дней | Роль |
|---|---:|---:|---|
| `F:\GitHub` | 17 | 5 | рабочая папка проектов |
| `D:\github` | 14 | 1 (`ai_tech`) | фреймворк и старые проекты |
| `C:\Users\misha\YandexDisk\…\DESKTOP-P8FGM8L\Документы\GitHub` | 2 | 0 | старое (tgitchcopy, twitchbot), 2022 |
| `C:\Users\misha\YandexDisk\…\DESKTOP-8ARI442\Документы\GitHub` | 1 | 0 | старое (loveratiotwitchchat), 2023 |
| `E:\перенос200424\Documents\GitHub` | 1 | 0 | дубль loveratiotwitchchat с C: |

## 2. Живые репозитории (коммиты за 60 дней)

| Репозиторий | Последний коммит | Коммитов 60д | Незакоммичено | Маркеры агентной инфраструктуры |
|---|---|---:|---:|---|
| `F:\GitHub\77K_documents` | 13.12.2026 | 387 | 81 | `AGENTS.md`, `kit/` (practices, skills, scripts, templates), `инбокс/`, `библиотека/`, `выходные/` |
| `F:\GitHub\MAI_documents` | 30.11.2026 | 129 | 33 | `kit/` (форк ядра ai_tech), `scripts/`, `инбокс/`, `библиотека/`, `выходные/` |
| `D:\github\ai_tech` | 17.11.2026 | 139 | 54 | `AGENTS.md`, `kit/` — сам фреймворк |
| `F:\GitHub\disser` | 10.12.2026 | 28 | 4 | `AGENTS.md`, `scripts/`, `библиотека/` |
| `F:\GitHub\matcalc` | 26.11.2026 | 26 | 8 | `scripts/checks/`, `docs/`, `QWEN.md` (Qwen Code) |
| `F:\GitHub\watcher` | 23.11.2026 | 4 | 29 | `docs/`, `scripts/`, `tests/` (сборщик Telegram и сайтов) |

## 3. Остальные репозитории (для состава, не для переноса практик)

- **Инструментальные/железные:** `ai_meas`, `SpecBridge`, `advantech_proj`, `advantech_proj-1`,
  `testbenchnew`, `oscilloscope_owon_vds6102a`, `owoncontrol-qt`, `pypid`, `minimalmodbus`,
  `seal-application-notes`; в `D:\github` — `AnylizeTV` (внутри 6 вложенных репо), `front_tru`,
  `front_tru.worktrees` (worktree `agents-checking-in-chat`), `pdu2`, `pdu-prototype-no-luci`.
- **Старые/разовые:** `tex_rep`, `truemetr` (только `templates/`), `dpt_res` (два разных репо),
  `article_elec`, `heat_calc`, `Heh`, `solid-octo-funicular2`, `lifa`, `tex_art`, `77k_site`
  (сайт 77К, последний коммит 21.07.2026).
- **Старые копии 2022–2023:** `tgitchcopy`, `twitchbot`, `loveratiotwitchchat` на Яндекс.Диске
  и `E:`; практик уровня ядра там нет.

## 4. Что это значит для задачи

1. **Майнить надо два корня, а не один.** `D:\github` — фреймворк и старые железячные проекты;
   `F:\GitHub` — живая документационная работа и сборщик источников. «Домашний репозиторий»
   (паттерн Home Repo) физически один — `D:\github\ai_tech`, но читать он должен оба корня.
2. **Живых источников практик шесть, и они распадаются на три семейства:**
   - ядро — `ai_tech` и два его форка: `MAI_documents/kit`, `77K_documents/kit` (по их README —
     «дословный оригинал не править, актуальная копия под наши пути»); дрейф форков уже виден;
   - документационное семейство — `77K_documents`, `MAI_documents`, `disser`, `matcalc`
     (инбокс/библиотека/журнал/приёмка; у matcalc раскладки нет, только `scripts/checks` и `paths.py`);
   - сборщик — `watcher` (подписка проект → `store/<проект>/`, JSONL, robots, бюджеты).
3. **У всех четырёх документационных репо есть незакоммиченные правки.** Добывать практики
   можно только от зафиксированного состояния: `77K_documents` — коммит `e103f84` (13.12.2026),
   `MAI_documents` — `HEAD` (30.11.2026); в чужих репо ничего не коммитить, не перемещать, не удалять.
4. **Приватность и секреты — на границе.** В `77K_documents` вне git лежат `confidential/`,
   `know_how/`, `архив/`, `data_room/`; в `watcher` — `store/proekt-nepotism/` с персональными
   данными и `tgpars.md` с ключами (не отслеживается). Эти зоны не читаются и не цитируются.
