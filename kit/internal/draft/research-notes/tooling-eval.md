# Оценка навыков: что берём из promptfoo и lm-evaluation-harness

Разбор 01.11.2026. Клоны: `internal/research/promptfoo` (MIT, коммит см. `24_cloned_tooling.md`) и `internal/research/lm-evaluation-harness` (MIT). Пути — от корня клона, ссылка «файл:строка» сверяется `python kit/checks/tests/verify_notes.py`. Читаны файлы, не описания. В promptfoo конфигурационная документация лежит не в `docs/`, а в `site/docs/`.

**Зачем разбор.** Машинная проверка `kit/checks/tests/verify_skills.py` видит шапку и размер навыка, но не его поведение: срабатывает ли навык по триггеру и не грузится ли зря. Это единственный пробел, который касается всех навыков сразу.

## promptfoo — как устроен прогон

1. Один YAML-конфиг: обязательны `prompts` и `providers`, дальше `tests`, `defaultTest`, `outputPath`, `derivedMetrics` — `internal/research/promptfoo/site/docs/configuration/reference.md:29-53`. Минимальный рабочий пример — `internal/research/promptfoo/examples/simple-cli/promptfooconfig.yaml:1-23`.
2. **Случай = вход + ожидаемое поведение + признак прохождения.** У случая `vars` и `assert[]` с необязательным `threshold`; один случай прогоняется по всем промптам и провайдерам — `internal/research/promptfoo/site/docs/configuration/reference.md:57`. **Взять:** форма прогона навыка строится как случай, а не как «посмотрели и решили».
3. **Проверка — декларативный список с весом и порогом,** а не булев «ок/не ок»: `type`, `value`, `threshold`, `weight`, `metric` — `internal/research/promptfoo/site/docs/configuration/reference.md:142-153`. Итог: без порога нужны все утверждения, с порогом — взвешенное среднее не ниже порога (`internal/research/promptfoo/site/docs/configuration/expected-outputs/index.md:236`). **Взять:** вердикт навыка — не «нравится/не нравится», а счёт срабатываний и пользы.
4. **Результат пишется файлом, агрегат считается из файла:** форматы json/jsonl/csv/yaml/html — `internal/research/promptfoo/site/docs/configuration/outputs.md:24-41`, структура сводки — `:62-85`. **Взять:** отчёт о прогоне — файл в `workspace/n0001_ai_tech/n0001_workspace/artifacts/eval/`, а не пересказ в чате.
5. **Прогон проверок на заранее снятых выходах без вызова модели** — `internal/research/promptfoo/site/docs/configuration/expected-outputs/index.md:683-710`. **Взять целиком:** наш контур без сети и API; выходы снимает человек или агент, проверка формы — скриптом.
6. **Матрица прогонов** «промпт × модель» с фильтром «этот случай только для этих» — `internal/research/promptfoo/site/docs/configuration/reference.md:29-31`. **Взять частично:** у нас матрица «навык × три промпта» (срабатывание, контекст, отвлекающий), модель не меняется.

## lm-evaluation-harness — задача, примеры, метрики

1. Задача — YAML с полями `doc_to_text/target`, `num_fewshot`, `metric_list`, `output_type`, `metadata.version` — `internal/research/lm-evaluation-harness/docs/task_guide.md:11-63`. **Взять идею:** у прогона есть версия; после правки навыка прогон повторяется, старый результат не переписывается.
2. Примеры — строки датасета, промпт рендерится шаблоном, few-shot берётся из отдельного сплита — `internal/research/lm-evaluation-harness/docs/task_guide.md:31-41`. **Взять:** промпты для прогона берутся из реестра триггеров, а не придумываются на ходу.
3. Метрика = имя + агрегация + «больше значит лучше»; агрегат считается после прогона — `internal/research/lm-evaluation-harness/docs/task_guide.md:203-245`. **Взять:** «польза 1–5» и «срабатываний N из 3» — отдельные метрики, а не один вердикт.
4. Результат: агрегат `results_<дата>.json` и построчные `samples_<task>_<дата>.jsonl` — `internal/research/lm-evaluation-harness/lm_eval/loggers/evaluation_tracker.py:245-281`. **Взять:** разделение сводки и построчных записей; в форме это «Результат» и «Вывод».
5. Воспроизводимость: сиды, версия задачи, хэши входов в файле результата — `internal/research/lm-evaluation-harness/lm_eval/result_schema.py:25-52`. **Взять частью:** дата, версия набора и кто прогонял — в шапке формы.

## Что не переносим

- Вызовы моделей и провайдеры (`internal/research/promptfoo/site/docs/configuration/reference.md:149` — model-graded утверждения требуют провайдера) — у набора нет сети.
- Скачивание датасетов и логирование во внешние сервисы (`internal/research/lm-evaluation-harness/docs/task_guide.md:25-27`) — сеть.
- Запуск lm-eval целиком: torch, модели, 13 988 YAML-задач — тяжело и не нужно; читаем устройство, не ставим инструмент.
- Исполнение кода из конфига (javascript/python-ассерты) — противоречит правилу «проверки — наши скрипты».
- Копирование чужих файлов: лицензии MIT разрешают, но правило набора — берём приёмы и ссылки, не файлы.

## Что из этого вошло (v3.3, 01.11.2026)

- Форма прогона `kit/templates/reviews/skill-eval.md`: навык, три промпта (срабатывание, контекст, отвлекающий), результат по каждому, вердикт, счёт, дата следующего прогона.
- Инструмент `kit/checks/tests/eval_skills.py`: `--matrix` собирает матрицу из `kit/skills/INDEX.md`, `--check` проверяет заполненный отчёт по форме, `--json` — машиночитаемо. Сети нет, только stdlib.
- Что осталось: машинной проверки самого прогона нет и быть не может без исполнения модели; проверяется форма отчёта, качество прогона — за человеком и судьёй. В отчёте о готовности набора навык без прогона считается непроверенным.
