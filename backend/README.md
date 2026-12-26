# Backend (NestJS 11, Prisma 7)

Монолит для сервиса помощи родителям детей с особыми потребностями.

- **Auth**: своя, в NestJS: Passport JWT, сессии в RDS, пароли argon2id, TOTP, подтверждение email. Второй фактор обязателен для документов и удаления данных.
- **RDS Postgres** (Prisma-клиент №1): данные родителей: дети, документы, переписка, напоминания, аудит.
- **Neon Postgres + pgvector** (Prisma-клиент №2, `KnowledgeModule`): публичная база знаний, которую наполняет `kb-crawler`.
- **S3**: документы (presigned POST, SSE-KMS, тег `retention`).
- **Redis + BullMQ**: очереди и cron (обработка документов, уборщик, уведомления, удаление всего).
- **Хранение 30 дней**: документы и переписка удаляются автоматически, если родитель явно не выбрал иное.

## Запуск

```bash
npm install                 # postinstall сам делает prisma generate для обоих клиентов
cp .env.example .env        # заполнить
docker compose up -d        # rds-postgres :5433, kb-postgres (pgvector) :5434, redis :6379

# схемы баз (один раз)
npm run prisma:migrate:rds
npx prisma migrate deploy --config prisma/kb/prisma.config.ts   # Neon; расширение vector ставит сама миграция

npm run start:dev           # http://localhost:3001/api/health
```

Если у тебя уже есть KB-база от `kb-crawler`, второй миграцией её схему трогать не нужно: схема KB идентична.

## Переменные окружения

См. `.env.example`. Обязательные: `RDS_DATABASE_URL`, `DATABASE_URL`, `AUTH_JWT_SECRET`, `AUTH_ENCRYPTION_KEY`, `S3_BUCKET_DOCS`; в production ещё `MAIL_FROM`. Без них приложение не стартует и пишет, чего именно не хватает.

- `DATABASE_URL`: база знаний в Neon, pooled-строка (хост с `-pooler`). `DIRECT_URL`: прямая строка, нужна только для `prisma migrate`.
- `AUTH_JWT_SECRET`: не короче 32 символов (`openssl rand -base64 48`).
- `AUTH_ENCRYPTION_KEY`: 32 байта в base64 (`openssl rand -base64 32`), шифрует TOTP-секреты. Смена ключа отключит всем второй фактор.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: вход через Google (необязательно). Redirect URI в Google Cloud Console должен совпадать буква в букву; локально открывайте фронтенд как `localhost:3000`, не `127.0.0.1`.
- `MAIL_FROM`: адрес отправителя SES. Без него (только не в production) ссылки подтверждения пишутся в лог.
- `REQUIRE_AAL2_FOR_UPLOAD=true`: документы и удаление данных только после второго фактора (действует 12 часов).
- `S3_KMS_KEY_ID`: ключ для SSE-KMS.
- `RETENTION_DEFAULT_DAYS=30`.

## Эндпоинты (префикс `/api`)

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/health` | проверка живости (public) |
| POST | `/auth/register`, `/auth/verify-email`, `/auth/login`, `/auth/refresh`, `/auth/logout` | учётная запись и сессия (access 15 мин, refresh в httpOnly cookie 30 дней) |
| POST | `/auth/forgot-password`, `/auth/reset-password` | восстановление пароля |
| GET | `/auth/google`, `/auth/google/callback` | вход через Google (первый фактор; TOTP всё равно нужен) |
| GET/POST | `/auth/me`, `/auth/totp/setup`, `/auth/totp/enable`, `/auth/totp/verify` | второй фактор и резервные коды |
| GET | `/overview` | сводка для главного экрана: шаги, документы на проверке, число вероятных прав, ближайший срок |
| POST/GET/PATCH/DELETE | `/children`, `/children/:id` | профили детей (до 10); факты проходят `sanitizeFacts` |
| POST/DELETE | `/children/:id/diagnoses` | диагнозы, добавленные родителем (сразу подтверждены) |
| GET | `/rights?childId&all` | «что положено»: вердикт по критериям базы, суммы, документы, сроки, источники, вопросы |
| POST | `/documents/upload-url` | presigned POST (нужен aal2) |
| POST | `/documents/:id/confirm` | подтвердить загрузку, запустить чтение |
| GET | `/documents`, `/documents/:id/download-url` | список, ссылка на скачивание |
| GET/POST | `/documents/:id/fields`, `/documents/:id/fields/confirm` | что прочитано из документа; родитель правит и подтверждает, только после этого факты идут в профиль |
| POST | `/documents/:id/fields` | добавить поле вручную (если читающий агент не подключён) |
| DELETE | `/documents/:id` | удалить сразу (файл, затем запись) |
| POST/GET/DELETE | `/conversations`, `/conversations/:id/messages` | чат |
| POST | `/conversations/:id/messages/stream` | то же, потоком SSE (`status`, `messages`, `done`, `error`) |
| POST/GET/PATCH/DELETE | `/appeals`, `/appeals/:id` | обжалования отказов, срок и статус (при смене срока напоминания пересчитываются) |
| POST | `/appeals/:id/drafts` | черновик: адвокат + проверяющий, одна доработка; 409 `FIELDS_NOT_CONFIRMED`, 501 `AGENT_NOT_CONNECTED`, 503 `DRAFT_UNVERIFIED`, 422 `DRAFT_REJECTED` |
| POST | `/appeals/:id/drafts/manual` | сохранить текст, исправленный родителем (новая версия) |
| GET/DELETE | `/reminders`, `/reminders/:id` | ближайшие напоминания о сроках |
| GET/PUT | `/privacy/retention` | режим хранения: 30 дней / до даты / бессрочно (нужно явное согласие) |
| DELETE | `/privacy/my-data` | удалить всё: S3, затем RDS вместе с учётной записью (нужен aal2) |
| `/knowledge/*` | assess, next-questions, benefits/:slug, search | база знаний |

Ошибки: `DAILY_LIMIT` (429), `CHILD_REQUIRED` (400), `MFA_REQUIRED` (403), коды обжалований выше.

## Агенты: как подключить

Оркестратор (`agents/agent-orchestrator.ts`) это код, а не модель: конечный автомат диалога, выбор следующего вопроса по критериям базы, фильтр фактов (`sanitizeFacts`), вердикты права (`criteria.ts`), подпись «данные проверены: …». Агенты только пишут текст и разбирают текст.

Каждый агент подключается заменой одной строки в `agents/agents.module.ts` (`useClass`) на реализацию контракта из `agents/contracts.ts`. Модель каждого задаётся `MODEL_<АГЕНТ>`; для вызова модели есть `LlmPort` (`llm/`), он пишет журнал `AgentRun` (хэш входа и токены, текста нет).

| Агент | Сейчас | Что вместо |
|---|---|---|
| router | `RuleRouter` (правила) | LLM-маршрутизатор (Haiku) |
| interviewer | `RuleInterviewer` (правила) | LLM: извлечение фактов + формулировка вопроса |
| reader | `NotConnectedReader`: документ уходит родителю на ручной ввод (`READER_UNAVAILABLE`) | vision-агент |
| expert | `SmartRightsExpert`: при `MODEL_EXPERT` и `MODEL_CHECKER` конкретные вопросы идут к `LlmRightsExpert` (retrieval v2, ответ только по материалам, у каждого утверждения дословная цитата на иврите); общий обзор «что положено» и режим без моделей считает код (`DeterministicRightsExpert`) | подключён (Sonnet 4.6) |
| checker | `LlmChecker` на `MODEL_CHECKER` (одна модель или несколько через запятую, берётся самый строгий вердикт) + проверка чисел кодом; без модели не подключён | подключён (Opus 4.6) |
| advocate | `NotConnectedAdvocate`: `/appeals/:id/drafts` отвечает 501 | адвокат (Opus 4.6) |

Правила безопасности, которые код держит независимо от агентов: ответ LLM-эксперта без одобрения проверяющего родителю не показывается («Не могу подтвердить…»); то же для черновиков обжалования; прочитанное из документов не попадает в профиль без подтверждения родителя.

## Хранение и удаление

- `Document.expiresAt`, `Conversation.expiresAt` (30 дней с последнего сообщения).
- Почасовой уборщик (`retention-sweep`): сначала файл в S3, потом строка. Зависшие `UPLOADING` старше 24 ч чистятся.
- Уведомления за 7 и 2 дня до удаления, по одному разу (`retention-notify`, 06:00).
- **Нужно создать в AWS**: lifecycle-правило S3, которое удаляет объекты с тегом `retention=30d` через 31 день (страховка), версионирование бакета выключено. Бэкапы RDS: срок 7 дней, иначе «удалено через 30 дней» неправда.

## Тесты

```bash
# нужны Postgres и Redis; по умолчанию TEST_PG_BASE=postgresql://pgtest@localhost:54329, TEST_REDIS_URL=redis://localhost:6390
npm test
```

`npm test` запускает jest с `NODE_OPTIONS=--experimental-vm-modules` (Prisma 7 грузит движок динамическим `import`; без флага интеграционные тесты молча пропускаются, смотрите, нет ли в выводе «пропущено»).

Тесты: вход и 2FA (`auth.e2e-spec.ts`), сроки, e2e по хранению и безопасности (`app.e2e-spec.ts`), и e2e платформы агентов (`agents.e2e-spec.ts`): интервью, права из базы, fail closed, дневной лимит, SSE, поля документов с подтверждением, обжалования с проверяющим, напоминания, сводка. Агенты в тестах подменяются через `overrideProvider`; модель и pgvector-поиск подменяются токенами `LLM` и `RETRIEVER`, так что тесты идут без AWS.

Промпты эксперта и проверяющего (`agents/llm/prompts.ts`) перенесены из kb-crawler без изменений: менять только вместе с eval-наборами (`eval-expert --check`, `eval-checker`).

## Что пока заглушка

- Роутер и интервьюер на правилах; читающий документы и адвокат не подключены.
- `KbRetriever` (поиск по pgvector, RRF) проверен только на SQL-тексте и фейках; на реальной базе с эмбеддингами не запускался.
- `privacy/notifier.ts`: письма уходят через SES только если задан `MAIL_FROM` (адрес берётся из таблицы `User`), иначе пишется в лог.
- Замок на диалог (`conversations.service.ts`) работает в одном процессе; для нескольких инстансов нужен Redis-замок.

## Не проверено на реальной инфраструктуре

Отправка писем через SES, вход за балансировщиком (нужен `trust proxy`, иначе лимит по IP общий на всех), реальные S3/KMS/lifecycle, Bedrock (в том числе доступность Cohere-эмбеддингов в il-central-1), `KnowledgeService.search` на pgvector с настоящими эмбеддингами, Redis ElastiCache с TLS (`rediss://`). Тестовые DDL (`test/*.sql`) написаны вручную, источник истины это `prisma/*/schema.prisma`.

Если родитель потерял и телефон, и резервные коды, второй фактор сбрасывается только вручную в базе.
