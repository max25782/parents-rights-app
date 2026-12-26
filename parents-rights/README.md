# Помощник по правам: фронтенд

Next.js (App Router) + TypeScript + Tailwind + shadcn/ui. Три экрана из макета:

| Маршрут | Экран |
| --- | --- |
| `/` | Знакомство и регистрация |
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email` | Вход и учётная запись |
| `/security` | Второй фактор, выход |
| `/home` | Главная: разговор, отказ, загрузка документов, путь |
| `/chat` | Разговор с ассистентом |
| `/documents`, `/rights` | Заглушки «скоро» |

## Запуск

```bash
npm install
npm run dev
```

Открыть http://localhost:3000. Страницы рассчитаны на телефон (колонка до 430 px по центру).

Без `NEXT_PUBLIC_DEV_TOKEN` работает настоящий вход; с ним (`dev-local` и `ALLOW_DEV_AUTH=true` в бэкенде) вход пропускается. Адрес API задаётся `NEXT_PUBLIC_API_URL`; в бою фронтенд и API должны быть на одном сайте (один регистрируемый домен), иначе cookie сессии с `SameSite=Strict` не отправится.

## Структура

```
src/
  app/
    layout.tsx          шрифт Inter, мобильная колонка
    globals.css         тема shadcn: все цвета в CSS-переменных
    page.tsx            знакомство и регистрация
    home/page.tsx       главная
    chat/page.tsx       чат
  components/
    ui/                 button, input, label, card (shadcn)
    bottom-nav.tsx      нижняя навигация
    upload-actions.tsx  «Выбрать файл» / «Снять фото»
    chat-view.tsx       чат
    coming-soon.tsx     заглушка
  lib/utils.ts          cn()
components.json         конфиг shadcn
```

Новые компоненты shadcn добавляются как обычно:

```bash
npx shadcn@latest add dialog
```

## Что пока заглушка (ищи `TODO` в коде)

- Вход через Google и по телефону: кнопки выключены, не подключены.
- `src/components/chat-view.tsx`: диалог демонстрационный, ответы агента не подключены. Кнопка «Пока нет документов» продолжает интервью без документов.
- `src/components/upload-actions.tsx` и чат: файлы остаются в состоянии компонента. Нужны загрузка в зашифрованный S3 и запуск документного агента.
- `src/app/home/page.tsx`: статусы шагов статичные. Карточка «Получили отказ?» пока ведёт в общий чат.

## Иврит и RTL

Когда понадобится иврит, поменяй `lang` и добавь `dir="rtl"` на `<html>`. В компонентах уже использованы логические классы (`ps-`, `pe-`, `rounded-es-`), но шрифт Inter не содержит иврита: поставь, например, `npm i @fontsource-variable/heebo`, импортируй его в `layout.tsx` и добавь в `--font-sans` в `globals.css`.

Шрифт Inter подключён через пакет `@fontsource-variable/inter` (самохостинг), поэтому сборка не ходит в Google Fonts.
