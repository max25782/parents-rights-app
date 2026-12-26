#!/usr/bin/env bash
# Ежемесячная перепроверка: заново обходит проверенные источники, собирает черновики только по изменившимся
# страницам и показывает, что устарело. Утверждает всё равно человек.
set -e
cd "$(dirname "$0")/.."
npm run -s cli -- crawl
npm run -s cli -- extract
npm run -s cli -- stale
npm run -s cli -- review list
#!/usr/bin/env bash
# Ежемесячная перепроверка: заново обходит проверенные источники, собирает черновики только по изменившимся
# страницам и показывает, что устарело. Утверждает всё равно человек.
set -e
cd "$(dirname "$0")/.."
npm run -s cli -- crawl
npm run -s cli -- extract
npm run -s cli -- stale
npm run -s cli -- review list
#!/usr/bin/env bash
# Ежемесячная перепроверка: заново обходит проверенные источники, собирает черновики только по изменившимся
# страницам и показывает, что устарело. Утверждает всё равно человек.
set -e
cd "$(dirname "$0")/.."
npm run -s cli -- crawl
npm run -s cli -- extract
npm run -s cli -- stale
npm run -s cli -- review list
