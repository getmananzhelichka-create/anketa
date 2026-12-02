import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isIP } from 'node:net';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/form.js', ['form.js', 'text/javascript']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};
const unavailable = 'Приём заявок пока недоступен.';
const sendError = 'Не удалось подтвердить отправку. Попробуйте позже.';
const maxBody = 16384;

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function reply(res, status, body, type = 'application/json') {
  res.writeHead(status, {...headers, 'Content-Type': type + '; charset=utf-8'});
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function validate(data, version) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {error: 'Проверьте данные заявки.'};
  const {name, inn, phone, work = '', orders = ''} = data;
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\r\n]/.test(name)) {
    return {field: 'name', error: 'Введите имя длиной до 100 символов.'};
  }
  if (typeof inn !== 'string' || !/^(?:[0-9]{10}|[0-9]{12})$/.test(inn)) {
    return {field: 'inn', error: 'ИНН должен состоять из 10 или 12 цифр.'};
  }
  if (typeof phone !== 'string' || phone.length > 32 || !/^\+?[0-9 ().-]+$/.test(phone.trim()) ||
      !/^\d{10,15}$/.test(phone.replace(/\D/g, ''))) {
    return {field: 'phone', error: 'Укажите телефон с 10–15 цифрами.'};
  }
  if (typeof work !== 'string' || work.length > 200) return {field: 'work', error: 'Сократите вид работ до 200 символов.'};
  if (typeof orders !== 'string' || orders.length > 1000) return {field: 'orders', error: 'Сократите описание заказа до 1000 символов.'};
  if (data.consent !== true) return {field: 'consent', error: 'Подтвердите согласие на обработку данных.'};
  if (data.consentVersion !== version) return {error: 'Текст согласия обновился. Обновите страницу.'};
}

export function makeServer(env = process.env, telegramFetch = fetch) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  const consentUrl = httpsUrl(env.CONSENT_URL);
  const privacyUrl = httpsUrl(env.PRIVACY_URL);
  const consentVersion = env.CONSENT_VERSION?.trim() || '';
  const onRender = env.RENDER === 'true' && env.RENDER_SERVICE_TYPE === 'web';
  const siteOrigin = httpsUrl(env.PUBLIC_ORIGIN || (onRender && env.RENDER_EXTERNAL_URL)).replace(/\/$/, '');
  const enabled = Boolean(/^\d+:[\w-]+$/.test(token || '') && /^[1-9]\d*$/.test(chatId || '') &&
    consentUrl && privacyUrl && consentVersion && consentVersion.length <= 80 && !/[\r\n]/.test(consentVersion));
  const attempts = new Map();
  const windowMs = 60_000;

  return createServer({requestTimeout: 15_000, headersTimeout: 10_000}, async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') return reply(res, 200, {ok: true});
      if (req.method === 'GET' && assets.has(req.url)) {
        const [file, type] = assets.get(req.url);
        return reply(res, 200, await readFile(new URL('./public/' + file, import.meta.url)), type);
      }
      if (req.method === 'GET' && req.url === '/api/config') {
        return reply(res, 200, {enabled, consentUrl, privacyUrl, consentVersion});
      }
      if (req.method !== 'POST' || req.url !== '/api/request') return reply(res, 404, {error: 'Страница не найдена.'});
      if (!enabled) return reply(res, 503, {error: unavailable});
      if (req.headers['sec-fetch-site'] === 'cross-site' || (siteOrigin && req.headers.origin !== siteOrigin)) {
        return reply(res, 403, {error: 'Отправьте заявку со страницы анкеты.'});
      }
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        return reply(res, 415, {error: 'Неверный формат заявки.'});
      }
      const now = Date.now();
      for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
      const peer = req.socket.remoteAddress;
      const forwarded = req.headers['x-anketa-client-ip'];
      const renderClient = req.headers['cf-connecting-ip'];
      let address = env.TRUST_LOOPBACK_PROXY === '1' && (peer === '127.0.0.1' || peer === '::1') &&
        typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
      if (onRender && typeof renderClient === 'string' && isIP(renderClient)) address = renderClient;
      const entry = attempts.get(address) || {until: now + windowMs, count: 0};
      if (entry.count >= 8 || (!attempts.has(address) && attempts.size >= 10000)) {
        res.setHeader('Retry-After', '60');
        return reply(res, 429, {error: 'Слишком много попыток. Попробуйте через минуту.'});
      }
      entry.count++;
      attempts.set(address, entry);
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn: false})) {
        size += chunk.length;
        if (size > maxBody) {
          res.setHeader('Connection', 'close');
          return reply(res, 413, {error: 'Заявка слишком большая.'});
        }
        chunks.push(chunk);
      }
      let data;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(res, 400, {error: 'Не удалось прочитать заявку.'});
      }
      const errors = validate(data, consentVersion);
      if (errors) return reply(res, 400, errors);
      if (data.website) return reply(res, 400, {error: 'Не удалось отправить заявку.'});
      const lines = [
        'Новая заявка · Эксперт-Центр',
        'Имя: ' + data.name.trim(),
        'ИНН: ' + data.inn,
        'Телефон: ' + data.phone.trim()
      ];
      if (data.work?.trim()) lines.push('Вид работ: ' + data.work.trim());
      if (data.orders?.trim()) lines.push('Интересующие заказы: ' + data.orders.trim());
      lines.push('Согласие: да', 'Редакция: ' + consentVersion, 'Время UTC: ' + new Date().toISOString());
      const telegram = await telegramFetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          chat_id: chatId, text: lines.join('\n'), protect_content: true,
          link_preview_options: {is_disabled: true}
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!telegram.ok || (await telegram.json()).ok !== true) return reply(res, 502, {error: sendError});
      return reply(res, 200, {ok: true});
    } catch {
      if (!res.headersSent && !res.destroyed) reply(res, 502, {error: sendError});
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || (process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1');
  makeServer().listen(port, host, () => console.log('Эксперт-Центр · порт ' + port));
}
