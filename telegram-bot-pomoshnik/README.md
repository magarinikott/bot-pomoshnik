# Telegram Bot Pomoshnik

Это Telegram-бот для управления публикациями и подключениями соцсетей.

## Что уже умеет

- отвечает на `/start`
- показывает помощь через `/help`
- запускает сценарий подключения через `/connect`
- запускает сценарий создания публикации через `/post`
- умеет хранить состояние в памяти или в Cloudflare KV

## Что нужно для запуска

Создай файл `.dev.vars` рядом с этим README и добавь туда:

```text
TELEGRAM_BOT_TOKEN=...
ADMIN_TOKEN=...
PUBLIC_BASE_URL=...
VK_CLIENT_ID=...
VK_CLIENT_SECRET=...
```

Можно начать так:

```bash
cp .dev.vars.example .dev.vars
```

## Локальный запуск

```bash
npx wrangler dev
```

## Что важно помнить

- `TELEGRAM_BOT_TOKEN` - токен Telegram-бота
- `ADMIN_TOKEN` - токен для служебных setup-эндпоинтов
- `PUBLIC_BASE_URL` - публичный адрес воркера
- `VK_CLIENT_ID` и `VK_CLIENT_SECRET` - нужны для подключения VK через OAuth
