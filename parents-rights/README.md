# Помощник по правам: фронтенд

Next.js (App Router) + TypeScript + Tailwind + shadcn/ui. Три экрана из макета:

| Маршрут | Экран |
| --- | --- |
| `/` | Знакомство и регистрация |
| `/home` | Главная: разговор, отказ, загрузка документов, путь |
| `/chat` | Разговор с ассистентом |
| `/documents`, `/rights` | Заглушки «скоро» |

## Запуск

```bash
npm install
npm run dev
```

Открыть http://localhost:3000. Страницы рассчитаны на телефон (колонка до 430 px по центру).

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

- `src/app/page.tsx`: кнопки входа просто ведут на `/home`. Подключить Supabase Auth (Google, почта с подтверждением, телефон).
- `src/components/chat-view.tsx`: диалог демонстрационный, ответы агента не подключены. Кнопка «Пока нет документов» продолжает интервью без документов.
- `src/components/upload-actions.tsx` и чат: файлы остаются в состоянии компонента. Нужны загрузка в зашифрованный S3 и запуск документного агента.
- `src/app/home/page.tsx`: статусы шагов статичные. Карточка «Получили отказ?» пока ведёт в общий чат.

## Иврит и RTL

Когда понадобится иврит, поменяй `lang` и добавь `dir="rtl"` на `<html>`. В компонентах уже использованы логические классы (`ps-`, `pe-`, `rounded-es-`), но шрифт Inter не содержит иврита: поставь, например, `npm i @fontsource-variable/heebo`, импортируй его в `layout.tsx` и добавь в `--font-sans` в `globals.css`.

Шрифт Inter подключён через пакет `@fontsource-variable/inter` (самохостинг), поэтому сборка не ходит в Google Fonts.
