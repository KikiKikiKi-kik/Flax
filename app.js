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
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === (tab === 'jobs' || tab === 'top' ? 'search' : tab === 'admin' ? 'profile' : tab)));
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
    view.innerHTML = seg(HOME, 'jobs') + '<h2>Мини-игры</h2><div id="bot"></div><h2>Задания от друзей</h2><button class="btn alt" id="new">+ Дать задание</button>' + (jobs.map(j => {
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

  async admin(_, n) {
    const [players, items, jobs] = await Promise.all([
      q(db.rpc('admin_players')),
      q(db.from('listings').select('*').order('created_at', { ascending: false })),
      q(db.from('jobs').select('*').order('created_at', { ascending: false }))]);
    if (gone(n)) return;
    const row = (kind, id, title, sum) => `<div class="row">${esc(title)} · ${money(sum)}<br><br>
      <button class="btn red" data-kind="${kind}" data-del="${id}">Удалить</button></div>`;
    view.innerHTML = '<h2>Игроки</h2>' + players.map((p, k) => `<div class="row"><b>${esc(p.name)}</b> · ${money(p.balance)}<br>
        <span class="m">Ник для входа: ${esc(p.nick)}</span><br><br>
        <button class="btn" data-money="${k}">Выдать или забрать деньги</button>
        <button class="btn alt" data-pass="${k}">Новый пароль</button></div>`).join('')
      + '<h2>Товары</h2>' + (items.map(i => row('listing', i.id, i.title, i.price)).join('') || '<p class="m">Нет товаров</p>')
      + '<h2>Задания</h2>' + (jobs.map(j => row('job', j.id, j.title, j.reward)).join('') || '<p class="m">Нет заданий</p>');
    view.querySelectorAll('[data-money]').forEach(b => on(b, 'onclick', async () => {
      const p = players[b.dataset.money];
      const text = prompt(`Сколько дать игроку ${p.name}? Чтобы забрать, напишите с минусом: -500`);
      if (text === null) return;
      const amount = Number(text.replace(/\s/g, ''));
      if (!Number.isInteger(amount) || !amount || Math.abs(amount) > 1e9) return toast('Введите целое число');
      await q(db.rpc('admin_money', { p_user: p.id, p_amount: amount })); toast('Готово'); go('admin');
    }));
    view.querySelectorAll('[data-pass]').forEach(b => on(b, 'onclick', async () => {
      const p = players[b.dataset.pass];
      const password = prompt(`Новый пароль для ${p.nick} (от 6 символов)`);
      if (password === null) return;
      await q(db.rpc('admin_password', { p_user: p.id, p_password: password })); toast('Пароль изменён');
    }));
    view.querySelectorAll('[data-del]').forEach(b => on(b, 'onclick', async () => {
      if (!confirm('Удалить? Замороженные деньги вернутся.')) return;
      await q(db.rpc('admin_delete', { p_kind: b.dataset.kind, p_id: +b.dataset.del })); go('admin');
    }));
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
    // кнопка видна только админу; если admin.sql ещё не запущен, её просто нет
    const { data: admin } = await db.rpc('is_admin');
    if (admin === true && !gone(n)) {
      $('#out').insertAdjacentHTML('beforebegin', '<button class="btn" id="adm">🛠 Админка</button>');
      $('#adm').onclick = () => go('admin');
    }
  }
};

// Мини-игры: играют на телефоне, а отдых между играми и оплату считает база
const BOT = {
  pairs: { title: '🃏 Найди пары', pay: 600, info: 'Откройте все одинаковые картинки' },
  stop:  { title: '🎯 Точный удар', pay: 500, info: 'Остановите бегунок в зелёной зоне 3 раза' },
  mole:  { title: '🐹 Поймай крота', pay: 500, info: 'Нажмите на крота 5 раз' },
  coins: { title: '🪙 Ловец монет', pay: 400, info: 'Поймайте 10 монет' },
  odd:   { title: '🔍 Найди лишнее', pay: 400, info: 'Найдите другую картинку 5 раз' },
  math:  { title: '➕ Касса', pay: 400, info: 'Решите 5 лёгких примеров' },
  boxes: { title: '📦 Кладовщик', pay: 300, info: 'Нажмите коробки от 1 до 9' }
};
const clock = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const shuffle = a => a.map(x => [Math.random(), x]).sort((p, r) => p[0] - r[0]).map(x => x[1]);

async function botWork(n) {
  const state = await q(db.rpc('bot_state'));
  const box = $('#bot');
  if (gone(n) || !box) return;
  clearInterval(timer);
  box.innerHTML = Object.entries(BOT).map(([id, job]) => {
    const secs = state.find(x => x.job === id)?.secs ?? 0;
    const body = secs > 0 ? `<button class="btn alt" disabled>Отдых <span data-left="${secs}">${clock(secs)}</span></button>`
      : `<button class="btn" data-play="${id}">Играть</button>`;
    return `<div class="row"><b>${job.title}</b> · +${job.pay} ₽<br><span class="m">${job.info}</span><br><br>${body}</div>`;
  }).join('');

  box.querySelectorAll('[data-play]').forEach(b => on(b, 'onclick', async () => {
    await q(db.rpc('bot_start', { p_job: b.dataset.play }));
    if (!gone(n)) playGame(b.dataset.play, n);
  }));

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

async function reward(id, n) {
  const pay = await q(db.rpc('bot_finish', { p_job: id }));
  toast(`Заработано ${pay} ₽!`);
  await refreshBalance(); await botWork(n);
}

function playGame(id, n) {
  clearInterval(timer);
  const box = $('#bot');
  box.innerHTML = `<div class="row"><b>${BOT[id].title}</b><br><span class="m" id="hint">${BOT[id].info}</span><br><br>
    <div id="game"></div><br><button class="btn alt" id="back">Назад</button></div>`;
  const game = $('#game'), hint = $('#hint');
  box.scrollIntoView();
  $('#back').onclick = () => botWork(n);
  let over = false;
  const win = async () => {
    if (over) return;
    over = true; clearInterval(timer);
    try { await reward(id, n); }
    catch (e) { // например, пропал интернет: даём забрать награду ещё раз
      game.innerHTML = '<button class="btn">Забрать награду</button>';
      over = false; game.firstChild.onclick = win;
    }
  };

  if (id === 'coins') {
    let count = 0;
    game.innerHTML = '<div class="field"><button class="coin" aria-label="Монета">🪙</button></div>';
    const coin = game.querySelector('.coin');
    const jump = () => { coin.style.left = Math.random() * 80 + '%'; coin.style.top = Math.random() * 75 + '%'; };
    jump();
    coin.onclick = () => {
      hint.textContent = `Поймано ${++count} из 10`;
      if (count >= 10) { coin.hidden = true; win(); } else jump();
    };
  }

  if (id === 'pairs') {
    let open = [], found = 0;
    const cards = shuffle(['🍎', '🚗', '🐱', '⚽', '🎁', '🌟'].flatMap(x => [x, x]));
    game.innerHTML = `<div class="cells four">${cards.map((_, k) => `<button data-k="${k}">?</button>`).join('')}</div>`;
    game.querySelectorAll('[data-k]').forEach(b => b.onclick = () => {
      if (open.length === 2 || open.includes(b) || b.disabled) return;
      b.textContent = cards[b.dataset.k]; open.push(b);
      if (open.length < 2) return;
      if (open[0].textContent === open[1].textContent) {
        open.forEach(x => x.disabled = true); open = [];
        if (++found === 6) win();
      } else setTimeout(() => { open.forEach(x => x.textContent = '?'); open = []; }, 700);
    });
  }

  if (id === 'stop') {
    let pos = 0, step = 2, hits = 0;
    game.innerHTML = '<div class="track"><i></i><b></b></div><br><button class="btn">СТОП</button>';
    const mark = game.querySelector('b');
    timer = setInterval(() => {
      if (!mark.isConnected) return clearInterval(timer);
      pos += step; if (pos >= 100 || pos <= 0) step = -step;
      mark.style.left = pos + '%';
    }, 30);
    game.querySelector('.btn').onclick = () => {
      if (pos >= 30 && pos <= 70) hint.textContent = `Попаданий ${++hits} из 3`;
      else hint.textContent = `Мимо, ещё раз. Попаданий ${hits} из 3`;
      if (hits >= 3) win();
    };
  }

  if (id === 'boxes') {
    let next = 1;
    game.innerHTML = `<div class="cells three">${shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]).map(x => `<button data-x="${x}">📦${x}</button>`).join('')}</div>`;
    game.querySelectorAll('[data-x]').forEach(b => b.onclick = () => {
      if (+b.dataset.x !== next) return;
      b.disabled = true;
      if (++next > 9) win();
    });
  }

  if (id === 'mole') {
    let hits = 0, at = -1;
    game.innerHTML = `<div class="cells three">${'<button></button>'.repeat(9)}</div>`;
    const holes = [...game.querySelectorAll('.cells button')];
    const move = () => {
      if (!game.isConnected) return clearInterval(timer);
      if (at >= 0) holes[at].textContent = '';
      at = (at + 1 + Math.floor(Math.random() * 8)) % 9;
      holes[at].textContent = '🐹';
    };
    const restart = () => { clearInterval(timer); move(); timer = setInterval(move, 1100); };
    holes.forEach((h, k) => h.onpointerdown = () => {
      if (over || k !== at) return;
      hint.textContent = `Поймано ${++hits} из 5`;
      if (hits >= 5) win(); else restart();
    });
    restart();
  }

  if (id === 'odd') {
    let round = 0;
    const next = () => {
      const [a, b] = shuffle([['🍎', '🍅'], ['🐶', '🐱'], ['🌕', '🌝'], ['⚽', '🏀'], ['🚗', '🚕']])[0];
      const odd = Math.floor(Math.random() * 16);
      game.innerHTML = `<div class="cells four">${Array.from({ length: 16 }, (_, k) => `<button data-o="${k === odd ? 1 : 0}">${k === odd ? b : a}</button>`).join('')}</div>`;
      game.querySelectorAll('[data-o]').forEach(x => x.onclick = () => {
        if (x.dataset.o !== '1') return;
        hint.textContent = `Найдено ${++round} из 5`;
        if (round >= 5) win(); else next();
      });
    };
    next();
  }

  if (id === 'math') {
    let done = 0;
    const next = () => {
      const a = 1 + Math.floor(Math.random() * 10), b = 1 + Math.floor(Math.random() * 10), sum = a + b;
      game.innerHTML = `<p class="big">${a} + ${b} = ?</p><div class="cells three">${shuffle([sum - 1, sum, sum + 2]).map(v => `<button data-v="${v}">${v}</button>`).join('')}</div>`;
      game.querySelectorAll('[data-v]').forEach(x => x.onclick = () => {
        if (+x.dataset.v !== sum) { hint.textContent = 'Не совсем, попробуйте ещё'; return; }
        hint.textContent = `Верно ${++done} из 5`;
        if (done >= 5) win(); else next();
      });
    };
    next();
  }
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
