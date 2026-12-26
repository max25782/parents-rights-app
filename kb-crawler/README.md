# kb-crawler

Отдельный пакет: собирает базу знаний о правах и льготах. Пользовательских данных не касается.

```
sources → crawl → normalize → extract (LLM) → проверка цитат → черновик → человек → версия правила → чанки → эмбеддинги
```

## Запуск

```bash
npm i
cp .env.example .env            # DATABASE_URL, CRAWLER_USER_AGENT, модели
npx prisma migrate dev          # создать таблицы (нужен pgvector: create extension vector;)
npm run db:generate
npm run cli -- seed             # записать реестр источников (все три волны)
npm run cli -- sources          # статус проверки каждого источника
```

## Порядок работы с источником

1. Открыть robots.txt и условия использования сайта, сузить `entryUrls` и `allowPrefixes` до нужных разделов
   (`src/sources/registry.ts` или прямо в таблице `Source`).
2. `npm run cli -- approve-source btl --note "robots.txt и ToS проверены 2026-..."`.
   Пока источник не отмечен, `crawl` его пропускает.
3. `npm run cli -- crawl --source btl` — обход. Страница перезаписывается только если изменился её текст.
4. `npm run cli -- extract --source btl` — модель собирает черновики. Каждое поле обязано иметь
   дословную цитату из источника; поле без реальной цитаты отбрасывается.
   Одна льгота обычно описана на многих страницах (обзор, суммы, условия, порядок подачи). Черновики одной льготы
   (по slug) **сливаются в один**: пункты с разных страниц копятся, каждая цитата помнит свою страницу
   (`review show` печатает её). Если страница изменилась, заменяются только пункты с этой страницы.
   Модель получает список уже известных льгот и должна использовать их slug и название.
   Чтобы переобработать уже скачанные страницы (после смены промпта или модели):
   ```sql
   UPDATE "RuleDraft" SET status='SUPERSEDED' WHERE status='PENDING';
   UPDATE "RawDocument" SET "extractedAt"=NULL;
   ```
5. `npm run cli -- review list | show <id> | approve <id> --by max | reject <id> --by max --note "..."`.
   Суммы, сроки и условия всегда идут на ручную проверку.
6. `npm run cli -- embed` — эмбеддинги для утверждённых чанков.

## Тесты

```bash
npm test         # юнит-тесты всегда; интеграционные идут, если доступен тестовый Postgres
```

Интеграционные тесты ждут Postgres по `TEST_DATABASE_URL` (по умолчанию `postgresql://pgtest@localhost:54329/postgres`)
и сами создают таблицы из `test/schema.sql`. Это ручной DDL для тестов: в нём нет pgvector.
Боевая схема создаётся только через `prisma migrate dev`.

## Не проверено на реальных данных

- Реальные сайты (gov.il, btl.gov.il, города): адреса в реестре — точки входа, их нужно вычитать и сузить.
- gov.il рисуется скриптами: для таких источников `renderJs = true` и нужен `npm i playwright`.
- Порядок букв при чтении ивритских PDF; сканы идут в `needsOcr` и пока пропускаются (Textract не подключён).
- Bedrock: доступность моделей в `il-central-1`; эмбеддинги Cohere на иврите.
- Реальный S3 (`KB_RAW_BUCKET`), pgvector и поиск по нему.
