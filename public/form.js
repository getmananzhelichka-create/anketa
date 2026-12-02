const form = document.querySelector('#request');
const button = form.querySelector('button');
const status = document.querySelector('#status');
let config;

function show(message, error = false) {
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

async function loadConfig() {
  try {
    const response = await fetch('/api/config');
    if (!response.ok) throw new Error();
    config = await response.json();
    for (const [id, url] of [['terms', config.consentUrl], ['privacy', config.privacyUrl]]) {
      if (!url) continue;
      const link = document.getElementById(id);
      link.href = url;
      link.hidden = false;
    }
    if (!config.enabled) {
      show('Приём заявок пока недоступен.');
      return;
    }
    button.disabled = false;
  } catch {
    show('Не удалось загрузить настройки формы. Обновите страницу.', true);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!config?.enabled || button.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  data.consent = form.elements.consent.checked;
  data.consentVersion = config.consentVersion;
  button.disabled = true;
  show('Отправляем заявку…');
  try {
    const response = await fetch('/api/request', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) {
      if (result.field) form.elements.namedItem(result.field)?.focus();
      show(result.error || 'Не удалось отправить заявку. Попробуйте позже.', true);
      return;
    }
    form.reset();
    show('Заявка отправлена. Мы свяжемся с вами по указанному телефону.');
  } catch {
    show('Не удалось подтвердить отправку. Проверьте подключение и попробуйте позже.', true);
  } finally {
    button.disabled = false;
  }
});

loadConfig();
