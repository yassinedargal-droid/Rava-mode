-- À exécuter dans Supabase > SQL Editor (projet Rava Mode)
create extension if not exists pg_net;

create or replace function public.rava_notify_telegram()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, net
as $$
begin
  begin
    perform net.http_post(
      url := 'https://www.rava-mode.com/api/notify',
      body := jsonb_build_object('table', TG_TABLE_NAME, 'record', to_jsonb(NEW)),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-notify-secret', '236274982b3146c833ac52a35d4211c91057551522aca27f'
      )
    );
  exception when others then
    null; -- une panne de notification ne doit jamais empêcher l'enregistrement d'une commande
  end;
  return NEW;
end;
$$;

drop trigger if exists rava_notify_commandes on public.orders;
create trigger rava_notify_commandes
  after insert on public.orders
  for each row execute function public.rava_notify_telegram();
