const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!/^\d+:[\w-]+$/.test(token || '')) {
  console.error('Укажите TELEGRAM_BOT_TOKEN в .env.');
  process.exitCode = 1;
} else {
  try {
    const response = await fetch('https://api.telegram.org/bot' + token + '/getUpdates', {
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      console.error('Telegram отклонил запрос. Проверьте токен и убедитесь, что у бота нет активного webhook.');
      process.exitCode = 1;
    } else {
      const recipient = data.result.findLast(update =>
        update.message?.chat?.type === 'private' && update.message.text === '/start');
      if (recipient) console.log(String(recipient.message.chat.id));
      else {
        console.error('Личный чат не найден. Отправьте боту /start и повторите команду.');
        process.exitCode = 1;
      }
    }
  } catch {
    console.error('Не удалось связаться с Telegram.');
    process.exitCode = 1;
  }
}
