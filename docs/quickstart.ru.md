# Быстрый старт

SDK работает в серверных приложениях на Node.js 24 и использует ES-модули.
Версия для разработки задана в `.nvmrc`. Из исходного проекта соберите архив
командами `pnpm install --frozen-lockfile` и `pnpm pack`, затем установите его
в приложение командой `pnpm add /path/to/iexexchanger-exchanger-sdk-0.1.0.tgz`.

```ts
import { Client } from '@iexexchanger/exchanger-sdk'

const client = new Client({ origin: 'https://exchange.example' })
const response = await client.platform.ping()
console.log(response.result.status, response.result.site_name)
```

Для приватных методов передайте в конструктор `bearerToken` и `hmacSecret`,
полученные при выпуске одного API-ключа. Проверьте их вызовом
`client.platform.privatePing()`. Приватные запросы автоматически подписываются
по HMAC v2. При необходимости задайте язык ответа через `locale`.

Клиент возвращает `result`, метаданные API в `meta` и HTTP-метаданные в `http`.
Суммы, которые API возвращает десятичными строками, сохраняйте в этом виде.
Если сервер вернул структурированную ошибку, её машинный код доступен через
`ApiError.code`.

Перед созданием заявки, загрузкой чека или созданием выплаты сохраните ключ
идемпотентности вместе с входными данными. Если исход первой отправки неизвестен,
используйте те же данные и ключ в течение срока хранения операции на сервере.

Исходный проект содержит девять запускаемых примеров в `examples/`. Для
получения webhook подключите `verifyWebhook` из
`@iexexchanger/exchanger-sdk/webhook` и передайте ему исходные HTTP-байты,
заголовки и секрет конкретной подписки.
