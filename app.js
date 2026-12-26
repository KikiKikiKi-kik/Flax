const $ = s => document.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => Number(n).toLocaleString('ru-RU') + ' ₽';
let db, me, chatWith = null, timer = null, screen = 0;

function toast(text) {
  const t = $('#toast'); t.textContent = text; t.style.display = 'block';
  clearTimeout(t.h); t.h = setTimeout(() => t.style.display = 'none', 3500);
}
// Выполняет запрос и показывает ошибку, если она есть
async function q(promise) {
  const { data, error } = await promise;
  if (error) { toast(error.message); throw error; }
  return data;
}
// Не даёт нажать кнопку дважды
function on(el, event, fn) {
  el[event] = async e => {
    e.preventDefault();
    const b = el.tagName === 'FORM' ? el.querySelector('button') : el;
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(e); } finally { b.disabled = false; }
  };
}

async function refreshBalance() {
  $('#balance').textContent = 'Баланс: ' + money(await q(db.rpc('my_balance')));
}
async function names() {
  const list = await q(db.from('profiles').select('id,name'));
  return Object.fromEntries(list.map(p => [p.id, p.name]));
}

function go(tab, arg) {
  chatWith = null; clearInterval(timer); screen++;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === (tab === 'jobs' || tab === 'top' ? 'search' : tab)));
  window.scrollTo(0, 0);
  view.innerHTML = '<p class="m">Загрузка…</p>';
  refreshBalance();
  pages[tab](arg, screen);
}
// Пользователь успел уйти на другую вкладку
const gone = n => n !== screen;

// Переключатель разделов
const seg = (items, active) => `<div class="seg">${items.map(([k, t]) => `<button class="btn ${k === active ? 'on' : ''}" data-seg="${k}">${t}</button>`).join('')}</div>`;
const HOME = [['search', 'Товары'], ['jobs', 'Работа'], ['top', 'Топ']];
const bindSeg = fn => view.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => fn(b.dataset.seg));

const pages = {
  async jobs(_, n) {
    const [jobs, who] = await Promise.all([q(db.from('jobs').select('*').order('created_at', { ascending: false })), names()]);
    if (gone(n)) return;
    const btn = (job, act, text, style = '') => `<button class="btn ${style}" data-job="${job.id}" data-act="${act}">${text}</button>`;
    view.innerHTML = seg(HOME, 'jobs') + '<h2>Работа от бота</h2><div id="bot"></div><h2>Задания от друзей</h2><button class="btn alt" id="new">+ Дать задание</button>' + (jobs.map(j => {
      const mine = j.author_id === me, worker = j.worker_id === me;
      const status = { open: 'Свободно', taken: 'Выполняет: ' + esc(who[j.worker_id]), done: 'Выполнено ✅' }[j.status];
      return `<div class="row"><b>${esc(j.title)}</b> · ${money(j.reward)}<br>
        <span class="m">Заказчик: ${esc(who[j.author_id])}<br>${status}</span>
        <p style="white-space:pre-wrap">${esc(j.description)}</p>
        ${j.status === 'open' && !mine ? btn(j, 'take', 'Взять задание') : ''}
        ${j.status === 'taken' && mine ? btn(j, 'pay', 'Выполнено, заплатить') : ''}
        ${j.status === 'taken' && worker ? btn(j, 'refuse', 'Отказаться', 'alt') : ''}
        ${mine ? btn(j, 'remove', 'Удалить', 'red') : ''}
        ${mine && j.worker_id ? `<button class="btn alt" data-chat="${j.worker_id}">Чат</button>` : ''}
        ${!mine ? `<button class="btn alt" data-chat="${j.author_id}">Чат</button>` : ''}</div>`;
    }).join('') || '<p class="m">Пока нет заданий</p>');
    bindSeg(go);
    botWork(n);
    $('#new').onclick = () => go('add', 'job');
    const ask = { take: 'Взять это задание?', pay: 'Работа сделана? Деньги уйдут исполнителю.', refuse: 'Отказаться от задания?', remove: 'Удалить задание?' };
    view.querySelectorAll('[data-job]').forEach(b => on(b, 'onclick', async () => {
      if (!confirm(ask[b.dataset.act])) return;
      await q(db.rpc('job_action', { p_job: +b.dataset.job, p_action: b.dataset.act })); go('jobs');
    }));
    view.querySelectorAll('[data-chat]').forEach(b => b.onclick = () => go('chat', { id: b.dataset.chat, name: who[b.dataset.chat] }));
  },

  async top(_, n) {
    const list = await q(db.rpc('leaderboard'));
    if (gone(n)) return;
    view.innerHTML = seg(HOME, 'top') + list.map((p, k) =>
      `<div class="row">${['🥇', '🥈', '🥉'][k] ?? k + 1} <b>${esc(p.name)}</b> · ${money(p.balance)}</div>`).join('');
    bindSeg(go);
  },


  async search(_, n) {
    const [items, who] = await Promise.all([
      q(db.from('listings').select('*').eq('status', 'active').order('created_at', { ascending: false })), names()]);
    if (gone(n)) return;
    view.innerHTML = seg(HOME, 'search') + '<button class="btn alt" id="bonus">🎁 Забрать бонус дня 500 ₽</button><input id="s" type="search" placeholder="Поиск товаров"><div class="grid" id="g"></div>';
    bindSeg(go);
    on($('#bonus'), 'onclick', async () => {
      const got = await q(db.rpc('claim_bonus'));
      toast(got ? '+500 ₽!' : 'Сегодня уже забрали, приходите завтра'); await refreshBalance();
    });
    const draw = () => {
      const w = $('#s').value.trim().toLowerCase();
      const found = items.filter(i => (i.title + ' ' + i.description).toLowerCase().includes(w));
      $('#g').innerHTML = found.map(i => `<button class="card" data-id="${i.id}">
        <img src="${esc(i.photo_url)}" alt=""><div><b>${money(i.price)}</b><br>${esc(i.title)}<br>
        <span class="m">${esc(who[i.seller_id])}</span></div></button>`).join('') || '<p class="m">Ничего не найдено</p>';
      $('#g').querySelectorAll('[data-id]').forEach(el => el.onclick = () => go('item', +el.dataset.id));
    };
    $('#s').oninput = draw; draw();
  },

  async item(id, n) {
    const [i, who] = await Promise.all([q(db.from('listings').select('*').eq('id', id).maybeSingle()), names()]);
    if (gone(n)) return;
    if (!i) { view.innerHTML = '<p>Товар удалён</p>'; return; }
    const mine = i.seller_id === me;
    const state = { active: '', reserved: 'Забронирован', sold: 'Продан' }[i.status];
    view.innerHTML = `<img class="photo" src="${esc(i.photo_url)}" alt="">
      <h2>${esc(i.title)}</h2><h2>${money(i.price)}</h2>
      <p class="m">Продавец: ${esc(who[i.seller_id])} ${state ? '· ' + state : ''}</p>
      <p style="white-space:pre-wrap">${esc(i.description)}</p>
      ${mine ? '<button class="btn" id="edit">Изменить</button><button class="btn red" id="del">Удалить</button>'
             : `${i.status === 'active' ? '<button class="btn" id="buy">Купить</button>' : ''}<button class="btn alt" id="write">Написать продавцу</button>`}`;
    if (mine) {
      on($('#edit'), 'onclick', () => go('add', i));
      on($('#del'), 'onclick', async () => {
        if (!confirm('Удалить товар? Незавершённая покупка отменится, деньги вернутся.')) return;
        await q(db.rpc('delete_listing', { p_listing: i.id })); toast('Удалено'); go('profile');
      });
    } else {
      on($('#write'), 'onclick', () => go('chat', { id: i.seller_id, name: who[i.seller_id] }));
      if ($('#buy')) on($('#buy'), 'onclick', async () => {
        if (!confirm(`Купить за ${money(i.price)}? Деньги заморозятся, пока вы не получите товар.`)) return;
        await q(db.rpc('buy', { p_listing: i.id, p_price: i.price })); toast('Заказано! Договоритесь о встрече в чате'); go('deals');
      });
    }
  },

  // Добавление и изменение товара
  async add(item) {
    if (item === 'job') return jobForm();
    view.innerHTML = `${item ? '' : seg([['item', 'Товар'], ['job', 'Задание']], 'item')}<h2>${item ? 'Изменить товар' : 'Новый товар'}</h2>
      <form id="f">
        <label class="m">Фото${item ? ' (можно не менять)' : ''}<input id="photo" type="file" accept="image/*" ${item ? '' : 'required'}></label>
        <img class="photo" id="pre" alt="" ${item ? `src="${esc(item.photo_url)}"` : 'hidden'}>
        <input id="title" placeholder="Название" maxlength="80" required value="${esc(item?.title)}">
        <input id="price" type="number" inputmode="numeric" placeholder="Цена, ₽" min="1" max="1000000000" step="1" required value="${esc(item?.price)}">
        <textarea id="desc" rows="4" maxlength="2000" placeholder="Описание">${esc(item?.description)}</textarea>
        <button class="btn">${item ? 'Сохранить' : 'Опубликовать'}</button>
      </form>`;
    bindSeg(k => { if (k === 'job') go('add', 'job'); });
    $('#photo').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      $('#pre').src = URL.createObjectURL(f); $('#pre').hidden = false;
    };
    on($('#f'), 'onsubmit', async () => {
      const row = { title: $('#title').value.trim(), price: Number($('#price').value), description: $('#desc').value.trim() };
      if (!row.title) return toast('Напишите название');
      const file = $('#photo').files[0];
      if (file) row.photo_url = await upload(file);
      if (item) await q(db.from('listings').update(row).eq('id', item.id));
      else await q(db.from('listings').insert(row));
      toast('Готово!'); go('profile');
    });
  },

  async deals(_, n) {
    const [orders, who] = await Promise.all([q(db.from('orders').select('*').order('created_at', { ascending: false })), names()]);
    if (gone(n)) return;
    view.innerHTML = '<h2>Сделки</h2>' + (orders.map(o => {
      const buyer = o.buyer_id === me, other = buyer ? o.seller_id : o.buyer_id;
      const status = { waiting: buyer ? 'Ждёт получения, деньги заморожены' : 'Отдайте товар покупателю',
                       done: 'Завершена ✅', cancelled: 'Отменена, деньги возвращены' }[o.status];
      return `<div class="row"><b>${esc(o.title)}</b> · ${money(o.price)}<br>
        <span class="m">${buyer ? 'Покупка у' : 'Продажа для'} ${esc(who[other])}<br>${status}</span><br><br>
        ${o.status === 'waiting' && buyer ? `<button class="btn" data-ok="${o.id}">Я получил товар</button>` : ''}
        ${o.status === 'waiting' && !buyer ? `<button class="btn red" data-no="${o.id}">Отменить и вернуть деньги</button>` : ''}
        <button class="btn alt" data-chat="${other}">Чат</button></div>`;
    }).join('') || '<p class="m">Пока нет сделок</p>');
    const action = (attr, fn, ask) => view.querySelectorAll(`[data-${attr}]`).forEach(b => on(b, 'onclick', async () => {
      if (!confirm(ask)) return;
      await q(db.rpc(fn, { p_order: +b.dataset[attr] })); go('deals');
    }));
    action('ok', 'confirm_received', 'Товар у вас? Деньги уйдут продавцу, отменить это нельзя.');
    action('no', 'cancel_order', 'Отменить сделку и вернуть деньги покупателю?');
    view.querySelectorAll('[data-chat]').forEach(b => b.onclick = () => go('chat', { id: b.dataset.chat, name: who[b.dataset.chat] }));
  },

  async chats(_, n) {
    const [msgs, who] = await Promise.all([q(db.from('messages').select('*').order('id', { ascending: false }).limit(1000)), names()]);
    if (gone(n)) return;
    const last = new Map();
    for (const m of msgs) {
      const other = m.sender_id === me ? m.receiver_id : m.sender_id;
      if (!last.has(other)) last.set(other, m);
    }
    view.innerHTML = '<h2>Чаты</h2>' + ([...last].map(([id, m]) => `<button class="row" data-id="${id}">
      <b>${esc(who[id])}</b><br><span class="m">${m.sender_id === me ? 'Вы: ' : ''}${esc(m.body.slice(0, 60))}</span></button>`).join('')
      || '<p class="m">Чтобы начать чат, откройте товар и нажмите «Написать продавцу»</p>');
    view.querySelectorAll('[data-id]').forEach(b => b.onclick = () => go('chat', { id: b.dataset.id, name: who[b.dataset.id] }));
  },

  async chat(user, n) {
    view.innerHTML = `<h2>${esc(user.name)}</h2><div id="list"></div>
      <form class="send" id="f"><input id="text" maxlength="1000" placeholder="Сообщение" autocomplete="off"><button class="btn" aria-label="Отправить">➤</button></form>`;
    chatWith = user.id;
    on($('#f'), 'onsubmit', async () => {
      const body = $('#text').value.trim(); if (!body) return;
      await q(db.from('messages').insert({ receiver_id: user.id, body }));
      $('#text').value = ''; await loadChat(n);
    });
    await loadChat(n);
    if (!gone(n)) timer = setInterval(() => loadChat(n), 5000); // запас, если realtime отключится
  },

  async profile(_, n) {
    const [prof, items, session] = await Promise.all([
      q(db.from('profiles').select('name').eq('id', me).single()),
      q(db.from('listings').select('*').eq('seller_id', me).order('created_at', { ascending: false })),
      q(db.auth.getSession())]);
    if (gone(n)) return;
    const label = { active: 'В продаже', reserved: 'Забронирован', sold: 'Продан' };
    view.innerHTML = `<h2>Профиль</h2><p class="m">Ник для входа: ${esc(session.session.user.user_metadata.name)}</p>
      <form id="f"><input id="name" maxlength="30" required value="${esc(prof.name)}"><button class="btn">Сохранить имя</button></form>
      <h2>Мои товары</h2><div class="grid">${items.map(i => `<button class="card" data-id="${i.id}">
        <img src="${esc(i.photo_url)}" alt=""><div><b>${money(i.price)}</b><br>${esc(i.title)}<br><span class="m">${label[i.status]}</span></div></button>`).join('')
        || '<p class="m">Нажмите «+», чтобы добавить товар</p>'}</div><br><button class="btn alt" id="out">Выйти</button>`;
    on($('#f'), 'onsubmit', async () => {
      const name = $('#name').value.trim(); if (!name) return toast('Введите имя');
      await q(db.from('profiles').update({ name }).eq('id', me)); toast('Имя изменено');
    });
    view.querySelectorAll('[data-id]').forEach(b => b.onclick = () => go('item', +b.dataset.id));
    on($('#out'), 'onclick', () => db.auth.signOut());
  }
};

// Работа от бота: вопросы, проверку и оплату делает база, а не телефон
const BOT = {
  cashier:    { title: '🧾 Кассир', pay: 150, info: 'Посчитайте сдачу за 40 секунд' },
  accountant: { title: '📊 Бухгалтер', pay: 250, info: 'Большой пример за 60 секунд, без калькулятора' },
  programmer: { title: '💻 Программист', pay: 200, info: 'Разгадайте ряд чисел за 90 секунд' },
  guard:      { title: '🕵️ Охранник', pay: 200, info: 'Запомните 9 цифр за 4 секунды' },
  loader:     { title: '📦 Кладовщик', pay: 150, info: 'Нажмите числа от 1 до 25 по порядку за 40 секунд' },
  safe:       { title: '🔐 Взломщик сейфа', pay: 700, info: 'Код из 4 разных цифр, 8 попыток' },
  courier:    { title: '🚴 Курьер', pay: 300, info: 'Доставка 15 минут, можно закрыть сайт' }
};
const clock = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
let loaderGame = { key: '', next: 1 };

async function botWork(n) {
  const state = await q(db.rpc('bot_state'));
  const box = $('#bot');
  if (gone(n) || !box) return;
  clearInterval(timer);
  const typed = [...box.querySelectorAll('input')].map(i => [i.id, i.value]);
  box.innerHTML = Object.entries(BOT).map(([id, job]) => {
    const w = state.find(x => x.job === id) ?? { working: false, secs: 0 };
    const input = text => `<input id="in-${id}" inputmode="numeric" autocomplete="off" placeholder="${text}"><button class="btn" data-done="${id}">Ответить</button>`;
    let body;
    if (w.secs > 0) body = `<button class="btn alt" disabled>${w.working ? 'В пути' : 'Отдых'} <span data-left="${w.secs}">${clock(w.secs)}</span></button>`;
    else if (!w.working) body = `<button class="btn" data-start="${id}">Начать</button>`;
    else if (id === 'courier') body = `<button class="btn" data-done="${id}">Забрать зарплату</button>`;
    else if (id === 'guard') body = `<p class="code">${esc(w.q?.digits ?? '•••••••••')}</p>${input('9 цифр')}`;
    else if (id === 'safe') body = w.q.tries.map(t => `<div class="m">${esc(t)}</div>`).join('') + input('4 цифры');
    else if (id === 'loader') {
      const key = w.q.cells.join();
      if (loaderGame.key !== key) loaderGame = { key, next: 1 };
      body = `<div class="cells">${w.q.cells.map(c => `<button data-cell="${c}" ${c < loaderGame.next ? 'disabled' : ''}>${c}</button>`).join('')}</div>`;
    } else body = `<p><b>${esc(w.q.text)}</b></p>${input('Ответ')}`;
    const left = w.working && w.time_left ? `<p class="m">⏱ Осталось <span data-left="${w.time_left}">${clock(w.time_left)}</span></p>` : '';
    return `<div class="row"><b>${job.title}</b> · +${job.pay} ₽<br><span class="m">${job.info}</span>${left || '<br><br>'}${body}</div>`;
  }).join('');
  typed.forEach(([id, value]) => { const el = document.getElementById(id); if (el) el.value = value; });

  const finish = async (id, answer = null) => {
    const res = await q(db.rpc('bot_finish', { p_job: id, p_answer: answer }));
    toast(res.msg);
    const el = document.getElementById('in-' + id); if (el) el.value = '';
    await refreshBalance(); await botWork(n);
  };
  box.querySelectorAll('[data-start]').forEach(b => on(b, 'onclick', async () => {
    await q(db.rpc('bot_start', { p_job: b.dataset.start })); await botWork(n);
  }));
  box.querySelectorAll('[data-done]').forEach(b => on(b, 'onclick', async () => {
    const id = b.dataset.done;
    if (id === 'courier') return finish(id);
    const value = $('#in-' + id).value.trim(); if (!value) return toast('Введите ответ');
    await finish(id, value);
  }));
  box.querySelectorAll('[data-cell]').forEach(b => b.onclick = async () => {
    if (+b.dataset.cell !== loaderGame.next) return toast('Сейчас нужно ' + Math.min(loaderGame.next, 25));
    b.disabled = loaderGame.next < 25;
    if (loaderGame.next < 25) { loaderGame.next++; return; }
    try { await finish('loader'); } catch (e) { /* слишком быстро: можно нажать 25 ещё раз */ }
  });
  const digits = box.querySelector('.code');
  if (digits) setTimeout(() => digits.textContent = '•••••••••', 4000);

  const from = Date.now();
  timer = setInterval(() => {
    if (!box.isConnected) return clearInterval(timer);
    let ready = false;
    box.querySelectorAll('[data-left]').forEach(el => {
      const left = Math.max(0, el.dataset.left - Math.floor((Date.now() - from) / 1000));
      el.textContent = clock(left); ready ||= !left;
    });
    if (ready) { clearInterval(timer); botWork(n); }
  }, 1000);
}

function jobForm() {
  view.innerHTML = `${seg([['item', 'Товар'], ['job', 'Задание']], 'job')}<h2>Новое задание</h2>
    <form id="f"><input id="title" placeholder="Что сделать" maxlength="80" required>
      <input id="price" type="number" inputmode="numeric" placeholder="Награда, ₽" min="1" max="1000000000" step="1" required>
      <textarea id="desc" rows="4" maxlength="2000" placeholder="Подробности"></textarea>
      <button class="btn">Опубликовать</button></form>`;
  bindSeg(k => { if (k === 'item') go('add'); });
  on($('#f'), 'onsubmit', async () => {
    const title = $('#title').value.trim(); if (!title) return toast('Напишите, что сделать');
    await q(db.rpc('create_job', { p_title: title, p_reward: Number($('#price').value), p_desc: $('#desc').value.trim() }));
    toast('Задание опубликовано'); go('jobs');
  });
}

async function loadChat(n) {
  const other = chatWith;
  if (!other || gone(n)) return;
  const msgs = await q(db.from('messages').select('*')
    .or(`and(sender_id.eq.${me},receiver_id.eq.${other}),and(sender_id.eq.${other},receiver_id.eq.${me})`)
    .order('id', { ascending: false }).limit(200));
  const list = $('#list');
  if (gone(n) || !list) return;
  const newest = String(msgs[0]?.id ?? '');
  if (list.dataset.last === newest) return;
  list.dataset.last = newest;
  list.innerHTML = msgs.reverse().map(m => `<div class="msg ${m.sender_id === me ? 'me' : ''}">${esc(m.body)}</div>`).join('');
  window.scrollTo(0, document.body.scrollHeight);
}

// Уменьшаем фото перед загрузкой, чтобы не тратить место
async function upload(file) {
  let img;
  try { img = await createImageBitmap(file); }
  catch (e) { toast('Не получилось открыть фото, выберите JPG или PNG'); throw e; }
  const k = Math.min(1, 1200 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  const path = `${me}/${Date.now()}.jpg`;
  await q(db.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' }));
  return db.storage.from('photos').getPublicUrl(path).data.publicUrl;
}

function loginScreen() {
  $('#tabs').hidden = true; $('#balance').textContent = '';
  view.innerHTML = `<h2>Вход в Flax</h2><p class="m">Игровая барахолка для друзей. Деньги ненастоящие.</p>
    <form id="f">
      <input id="nick" placeholder="Ник" maxlength="30" required autocomplete="username" autocapitalize="off">
      <input id="pass" type="password" placeholder="Пароль (от 6 символов)" minlength="6" required autocomplete="current-password">
      <button class="btn">Войти</button>
    </form><button class="btn alt" id="reg">Зарегистрироваться</button>`;
  const creds = async () => ({ email: await fakeEmail($('#nick').value), password: $('#pass').value });
  on($('#f'), 'onsubmit', async () => {
    const { error } = await db.auth.signInWithPassword(await creds());
    if (error) toast(error.code === 'invalid_credentials' ? 'Неверный ник или пароль' : error.message);
  });
  on($('#reg'), 'onclick', async () => {
    if (!$('#f').reportValidity()) return;
    const name = $('#nick').value.trim(); if (!name) return toast('Введите ник');
    const { data, error } = await db.auth.signUp({ ...await creds(), options: { data: { name } } });
    if (error) return toast(error.code === 'user_already_exists' ? 'Такой ник уже занят' : error.message);
    if (!data.session) toast('Выключите Confirm email в настройках Supabase');
  });
}

// Supabase требует email, поэтому делаем скрытый из ника. Писем на него никто не получает:
// в имени 36 символов, а Gmail разрешает зарегистрировать не больше 30.
async function fakeEmail(nick) {
  const bytes = new TextEncoder().encode(nick.trim().toLowerCase());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'flax' + [...hash.slice(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('') + '@gmail.com';
}

function start() {
  const cfg = window.FLAX_CONFIG;
  if (!cfg.url.startsWith('https://')) { view.innerHTML = '<p>Откройте файл config.js и вставьте URL и ключ Supabase.</p>'; return; }
  db = window.supabase.createClient(cfg.url, cfg.key);
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => go(b.dataset.tab));
  db.channel('msgs').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, p => {
    if (chatWith) loadChat(screen);
    else if (p.new.receiver_id === me) toast('Новое сообщение 💬');
  }).subscribe();
  db.auth.onAuthStateChange((_, session) => {
    const id = session?.user.id ?? null;
    if (id === me) return;
    me = id;
    // setTimeout: внутри этого обработчика нельзя сразу делать запросы
    setTimeout(() => { if (me) { $('#tabs').hidden = false; go('search'); } else { screen++; chatWith = null; clearInterval(timer); loginScreen(); } });
  });
}
start();
