-- Flax: запустите этот файл целиком ОДИН раз в Supabase → SQL Editor → Run
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  balance bigint not null default 10000 check (balance >= 0)  -- стартовые игровые деньги
);

create table public.listings (
  id bigint generated always as identity primary key,
  seller_id uuid not null default auth.uid() references public.profiles on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  price bigint not null check (price between 1 and 1000000000),
  description text not null default '' check (char_length(description) <= 2000),
  photo_url text not null check (photo_url like 'https://%'),
  status text not null default 'active' check (status in ('active','reserved','sold')),
  created_at timestamptz not null default now()
);

create table public.orders (
  id bigint generated always as identity primary key,
  listing_id bigint references public.listings on delete set null,
  buyer_id uuid not null references public.profiles on delete cascade,
  seller_id uuid not null references public.profiles on delete cascade,
  title text not null,
  price bigint not null,
  status text not null default 'waiting' check (status in ('waiting','done','cancelled')),
  created_at timestamptz not null default now()
);

create table public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null default auth.uid() references public.profiles on delete cascade,
  receiver_id uuid not null references public.profiles on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

-- Профиль создаётся сам при регистрации
create function public.new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name)
  values (new.id, coalesce(nullif(left(trim(new.raw_user_meta_data->>'name'), 30), ''), 'Игрок'));
  return new;
end $$;
create trigger on_auth_user after insert on auth.users for each row execute function public.new_user();

-- Защита: баланс и статусы из браузера изменить нельзя
alter table public.profiles enable row level security;
alter table public.listings enable row level security;
alter table public.orders   enable row level security;
alter table public.messages enable row level security;
revoke all on public.profiles, public.listings, public.orders, public.messages from anon, authenticated;
grant select (id, name), update (name) on public.profiles to authenticated;
grant select on public.listings, public.orders, public.messages to authenticated;
grant insert (title, price, description, photo_url) on public.listings to authenticated;
grant update (title, price, description, photo_url) on public.listings to authenticated;
grant insert (receiver_id, body) on public.messages to authenticated;

create policy p_read on public.profiles for select to authenticated using (true);
create policy p_upd  on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy l_read on public.listings for select to authenticated using (true);
create policy l_ins  on public.listings for insert to authenticated with check (seller_id = auth.uid());
create policy l_upd  on public.listings for update to authenticated using (seller_id = auth.uid()) with check (seller_id = auth.uid());
create policy o_read on public.orders   for select to authenticated using (auth.uid() in (buyer_id, seller_id));
create policy m_read on public.messages for select to authenticated using (auth.uid() in (sender_id, receiver_id));
create policy m_ins  on public.messages for insert to authenticated with check (sender_id = auth.uid() and receiver_id <> auth.uid());

create function public.my_balance() returns bigint language sql security definer set search_path = public as $$
  select balance from profiles where id = auth.uid()
$$;

-- Купить: деньги замораживаются, продавец их пока не получает
create function public.buy(p_listing bigint, p_price bigint) returns void language plpgsql security definer set search_path = public as $$
declare l listings;
begin
  select * into l from listings where id = p_listing for update;
  if not found or l.status <> 'active' then raise exception 'Товар уже недоступен'; end if;
  if l.seller_id = auth.uid() then raise exception 'Это ваш товар'; end if;
  if l.price <> p_price then raise exception 'Цена изменилась, откройте товар заново'; end if;
  update profiles set balance = balance - l.price where id = auth.uid() and balance >= l.price;
  if not found then raise exception 'Не хватает денег на балансе'; end if;
  insert into orders (listing_id, buyer_id, seller_id, title, price)
  values (l.id, auth.uid(), l.seller_id, l.title, l.price);
  update listings set status = 'reserved' where id = l.id;
end $$;

-- «Я получил товар»: деньги уходят продавцу
create function public.confirm_received(p_order bigint) returns void language plpgsql security definer set search_path = public as $$
declare o orders;
begin
  perform 1 from listings where id = (select listing_id from orders where id = p_order) for update;
  select * into o from orders where id = p_order for update;
  if not found or o.buyer_id <> auth.uid() or o.status <> 'waiting' then raise exception 'Нельзя подтвердить эту сделку'; end if;
  update profiles set balance = balance + o.price where id = o.seller_id;
  update orders set status = 'done' where id = o.id;
  update listings set status = 'sold' where id = o.listing_id;
end $$;

-- Отмена (только продавец): деньги возвращаются покупателю
create function public.cancel_order(p_order bigint) returns void language plpgsql security definer set search_path = public as $$
declare o orders;
begin
  perform 1 from listings where id = (select listing_id from orders where id = p_order) for update;
  select * into o from orders where id = p_order for update;
  if not found or o.seller_id <> auth.uid() or o.status <> 'waiting' then raise exception 'Нельзя отменить эту сделку'; end if;
  update profiles set balance = balance + o.price where id = o.buyer_id;
  update orders set status = 'cancelled' where id = o.id;
  update listings set status = 'active' where id = o.listing_id;
end $$;

-- Удалить товар в любой момент; незавершённая сделка отменяется с возвратом денег
create function public.delete_listing(p_listing bigint) returns void language plpgsql security definer set search_path = public as $$
declare o orders;
begin
  perform 1 from listings where id = p_listing and seller_id = auth.uid() for update;
  if not found then raise exception 'Это не ваш товар'; end if;
  for o in select * from orders where listing_id = p_listing and status = 'waiting' for update loop
    update profiles set balance = balance + o.price where id = o.buyer_id;
    update orders set status = 'cancelled' where id = o.id;
  end loop;
  delete from listings where id = p_listing;
end $$;

revoke execute on function public.my_balance(), public.buy(bigint,bigint), public.confirm_received(bigint),
  public.cancel_order(bigint), public.delete_listing(bigint) from public, anon;
grant execute on function public.my_balance(), public.buy(bigint,bigint), public.confirm_received(bigint),
  public.cancel_order(bigint), public.delete_listing(bigint) to authenticated;

-- Фотографии
insert into storage.buckets (id, name, public) values ('photos', 'photos', true);
create policy photos_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Сообщения в чате приходят сразу
alter publication supabase_realtime add table public.messages;
