---
id: ext-source-addresses
type: registry
evidence_level: [внешнее]
source_url: "ответ внешнего исполнителя на запрос req_03f_source_urls от 21.10.2026; разборы — kit/internal/draft/responses/req_03f_source_urls.review.md и review2.md"
date_verified: 2026-10-21
used_in_skills: [03-prevalidation, m4-external-check]
freshness_ttl: 6m
---

# Адреса источников: реестр для проверки

**Что это.** Список адресов, собранных внешним исполнителем по запросу `req_03f_source_urls` (21.10.2026), для источников, которые упоминались в ответах без ссылок. Уровень `[внешнее]`: это адреса для проверки, а не подтверждение содержания. **Агент ссылки не открывал** — сеть закрыта, кроме клонирования из реестра (`kit/AGENTS.md`, раздел 4); четыре ключевых источника человек скачал копиями 21.10.2026, и они разобраны по файлам (раздел 1а). Остальные адреса остаются кандидатами до ручной проверки.

**Как пользоваться.** Перед цитированием в артефакте, отчёте или другой карточке: человек открывает 3–5 ключевых адресов и подтверждает, что страница та. Только после этого адрес можно ставить в находку. Пока не открыт — пометка «адрес из ответа, не открывался».

## 1. arXiv: 19 уникальных препринтов

| ID | Название по ответу | Дата | Адрес |
|---|---|---|---|
| 2608.27646 | If Agents Were Angels, No Governance Would Be Necessary | 2026-08-27 | https://arxiv.org/abs/2608.27646 | **проверено 21.10.2026**: копия PDF, v1 27.08.2026, авторы Redpanda Data |
| 2410.21819 | Self-Preference Bias in LLM-as-a-Judge | 2024-10-29 | https://arxiv.org/abs/2410.21819 |
| 2404.13076 | LLM Evaluators Recognize and Favor Their Own Generations | 2024-04-15 | https://arxiv.org/abs/2404.13076 |
| 2604.06996 | Self-Preference Bias in Rubric-Based Evaluation of LLMs | 2026-04-08 | https://arxiv.org/abs/2604.06996 |
| 2610.21063v1 | Approve What, Exactly? Effect Binding and Trusted Rendering | 2026-10-15 | https://arxiv.org/abs/2610.21063v1 |
| 2607.21325 | Cryptographically verifiable authorization for autonomous AI agents | 2026-07-23 | https://arxiv.org/abs/2607.21325 |
| 2604.07695 | AITH: A Post-Quantum Continuous Delegation Protocol | 2026-04-09 | https://arxiv.org/abs/2604.07695 |
| 2608.23642 | AI Agents Push Humans Out of the Loop | 2026-08-24 | https://arxiv.org/abs/2608.23642 |
| 2602.07186 | The Value of Variance: Mitigating Debate Collapse | 2026-02-06 | https://arxiv.org/abs/2602.07186 |
| 2511.07784 | Can LLM Agents Really Debate? | 2025-11-11 | https://arxiv.org/abs/2511.07784 |
| 2509.05396v1 | Talk Isn't Always Cheap: Failure Modes in Multi-Agent Debate | 2025-09-05 | https://arxiv.org/abs/2509.05396v1 |
| 2510.20963 | When and Why Does Multi-Agent Debate Fail? | 2025-10-23 | https://arxiv.org/abs/2510.20963 |
| 2502.08177 | SycEval: Evaluating LLM Sycophancy | 2025-02-12 | https://arxiv.org/abs/2502.08177 |
| 2609.22220 | Measuring the Checker: Mutation Analysis for GPU-Kernel Oracles | 2026-09-02 | https://arxiv.org/abs/2609.22220 |
| 2609.35841 | Beyond Rule-Based Mutation Testing | 2026-09-24 | https://arxiv.org/abs/2609.35841 |
| 2607.13707 | The Test Oracle Problem in Synthetic LLM-as-Judge Corpora | 2026-07-15 | https://arxiv.org/abs/2607.13707 |
| 2605.17305v1 | CyberCorrect: Closed-Loop Self-Correction | 2026-05-17 | https://arxiv.org/abs/2605.17305v1 |
| 2603.11445v1 | Verified Multi-Agent Orchestration | 2026-03-12 | https://arxiv.org/abs/2603.11445v1 |
| 2506.18403v2 | The Debugging Decay Index | 2025-06-23 | https://arxiv.org/abs/2506.18403v2 |

## 1а. Проверено человеком 21.10.2026 (копии файлов)

Человек скачал копии четырёх ключевых источников; файлы лежат в его личной папке источников и в публичный набор не входят. Разбор сделан локально, содержимое прочитано.

| Источник | Что в копии | Что это доказывает |
|---|---|---|
| arXiv 2608.27646v1 | заголовок совпадает: «If Agents Were Angels, No Governance Would Be Necessary…», v1 от 27.08.2026, авторы Redpanda Data; в тексте — эксперименты по out-of-band policy enforcement | идентификатор и статья существуют; прошлый разбор, назвавший arXiv 26xx синтетическими, ошибся |
| ФРС SR 26-2 | письмо FRB SR 26-2 от 17.04.2026, «Revised Guidance on Model Risk Management»; заменяет SR 11-7 (2011) и SR 21-8 (2021); адресовано банкам > $30 млрд | документ существует, дата и предмет совпадают с ответом |
| ISO 9001:2026 | ISO 9001, шестая редакция, 2026-09, ref. ISO 9001:2026(en), copyright ISO 2026; это sample-документ | стандарт существует; **официальный URL в ответе не подтверждён** — копия с реселлера, страница iso.org по пути `/standard/9001` не открывалась |
| Глава 7 CDC ACIP GRADE Handbook | print-to-PDF страницы cdc.gov (заголовок «Chapter 7: GRADE Criteria Determining Certainty of Evidence») | глава существует и доступна по адресу CDC |

**Что это меняет.** Утверждение первого разбора о «15 синтетических arXiv-ID и несуществующем SR 26-2» — ошибка; минимум четыре источника реальны. Правило «нет ссылки — нет находки» остаётся: адрес, не открытый человеком, по-прежнему кандидат.

## 2. Официальные документы и стандарты: 23 адреса

| Документ | Дата по ответу | Адрес | Замечание |
|---|---|---|---|
| ФРС SR 11-7 | 2011-04-04 | https://www.federalreserve.gov/supervisionreg/srletters/sr1107.htm | — |
| ФРС SR 26-2 | 2026-04-17 | https://www.federalreserve.gov/supervisionreg/srletters/SR2602.htm | **проверено 21.10.2026**: копия PDF — SR 26-2 от 17.04.2026, заменяет SR 11-7 и SR 21-8 |
| NIST SP 800-53 Rev. 5 | 2020-09-23 | https://csrc.nist.gov/pubs/sp/800/53/r5/final | — |
| NIST SP 800-53 Rev. 5.2.0 | 2026 | https://registry.oscal.io/catalogs/dafda8e4-a562-4eb5-a300-18559fd7923c | это OSCAL-каталог, а не релиз NIST |
| NIST AI RMF 1.0 | 2023-01-26 | https://airc.nist.gov/airmf-resources/airmf/0-ai-rmf-1-0/ | — |
| ISO/IEC 42001 | 2023 | https://www.iso.org/standard/81230.html | полный текст платный |
| ISO/IEC/IEEE 29119 (серия) | 2013–2021 | https://www.iso.org/standard/81286.html | — |
| ISO/IEC/IEEE 29119-1 | 2022 | https://www.iso.org/standard/81285.html | полный текст платный |
| ГОСТ Р 56921-2016 | 2016-05-18 | https://docs.cntd.ru/document/1200134997 | — |
| IETF RFC 9162 | 2021-10 | https://www.rfc-editor.org/rfc/rfc9162 | — |
| IETF RFC 8785 | 2020-09 | https://www.rfc-editor.org/rfc/rfc8785 | — |
| FIPS 204 | 2024-08-13 | https://csrc.nist.gov/pubs/fips/204/final | — |
| SLSA v1.0 Provenance | 2023 | https://slsa.dev/spec/v1.0/provenance | — |
| in-toto v1.2 | 2024 | https://github.com/in-toto/attestation/tree/v1.2 | — |
| Sigstore Security Model | документация | https://docs.sigstore.dev/about/security/ | — |
| ODNI ICD 203 | 2007, обновл. 2015 | https://www.dni.gov/files/documents/ICD%20203%20Analytic%20Standards.pdf | дата расходится с прежним разбором (2015) |
| GRADEpro Handbook | 2013 + обновления | https://gdt.gradepro.org/app/handbook/handbook.html | — |
| Cochrane Handbook Ch. 14 | 2023 (v6.4) | https://training.cochrane.org/handbook/current/chapter-14 | версия расходится с прежним разбором (v6.5) |
| CDC ACIP GRADE Ch. 7 | 2024-04-22 | https://www.cdc.gov/acip-grade-handbook/hcp/chapter-7-grade-criteria-determining-certainty-of-evidence/index.html | **проверено 21.10.2026**: копия печатной страницы cdc.gov (print-to-PDF) | — |
| OCEBM v2.1 | 2011 | https://www.cebm.ox.ac.uk/resources/levels-of-evidence/ocebm-levels-of-evidence | — |
| W3C PROV-DM | 2013-04-30 | https://www.w3.org/TR/prov-dm/ | — |
| ISO 9001:2015 | 2015 | https://www.iso.org/standard/62085.html | — |
| ISO 9001:2026 | 2026-09-16 | https://www.iso.org/standard/9001 | **проверено 21.10.2026**: копия ISO 9001:2026, 6-я редакция, 2026-09, ref. ISO 9001:2026(en) — но адрес `iso.org/standard/9001` **не подтверждён**: копия получена с реселлера, официальная страница ISO по этому пути не открывалась |

## 3. Чего в этом реестре нет

- **Проверки содержания у 38 адресов из 42.** Копии разобраны только у четырёх источников (раздел 1а). Названия и даты остальных пересказаны исполнителем; местами расходятся с прежним разбором (ODNI, Cochrane).
- **Разрешённого спора с прошлым разбором полностью.** Спор снят для четырёх проверенных источников: они существуют, прошлый разбор ошибся. Для остальных 15 arXiv-ID и 19 документов копий нет — там адреса остаются кандидатами.
- **Двух каналов.** Ответ заявляет два (Web Search и arXiv API), но второго набора фактов и склеенного расхождения в нём нет — это один канал с утверждением о двух. Для дип-запроса это не выполнено.
- **Официального адреса ISO 9001:2026.** Стандарт существует, но правильный URL страницы ISO не установлен; адрес из ответа не подтверждён.

## 4. Что осталось проверить

1. Открыть 3–5 адресов из оставшихся 38 — достаточно, чтобы понять, не собраны ли они по названиям.
2. Найти официальную страницу ISO 9001:2026 на `iso.org` (номер страницы неизвестен).
3. Проверить два спорных по датам пункта: ODNI ICD 203 (2007/2015) и Cochrane Handbook (v6.4/v6.5).

Проверенные четыре источника уже можно цитировать как `[внешнее]` с датой 21.10.2026 и указанием, что копия у человека.
