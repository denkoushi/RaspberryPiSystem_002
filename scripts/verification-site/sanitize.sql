-- 検証場: 本番の写し(DB genpon)の中の秘密を、検証用の値に替える。何度流しても同じ結果になる。
-- 使い方: psql -d genpon -f sanitize.sql(remote.sh の data が流す)
-- 検証用のパスワード: 管理者 kenshoba-admin、納期管理 2520。端末の鍵は client-key-kenshoba-<端末名から決めた文字>(画面は client-key- で始まる鍵しか受け付けない)。
\set ON_ERROR_STOP on
begin;

create extension if not exists pgcrypto;

-- 仙台01(ローカル運用の端末)が写しに無ければ足す
insert into "ClientDevice" (id, name, location, "apiKey", "updatedAt", "defaultMode", "kioskInitialRoute",
                            "siteKey", "planningBoardOfflineEnabled", "localOperationEnabled")
select gen_random_uuid()::text, 'raspi4-sendai-01', '仙台工場 - Sendai-01', 'client-key-kenshoba-sendai01', now(), 'TAG',
       'grinding_planning_board', '第2工場', true, true
where not exists (select 1 from "ClientDevice" where name = 'raspi4-sendai-01');

-- 端末の鍵。決めた名前以外は id の英数字の先頭8文字
update "ClientDevice"
set "apiKey" = 'client-key-kenshoba-' || case name
      when 'raspi4-sendai-01' then 'sendai01'
      when 'raspi4-kensaku-stonebase01' then 'stonebase01'
      when 'raspi4-sessaku-01' then 'sessaku01'
      when 'raspi4_kensakuMain' then 'kensakumain'
      when 'aiwa タブレット(閲覧)' then 'aiwa'
      else left(regexp_replace(id, '[^a-zA-Z0-9]', '', 'g'), 8)
    end,
    "signagePreviewTargetApiKey" = null;

do $$
begin
  if to_regclass('public."ClientDevice_backup_20260228_dupfix"') is not null then
    update "ClientDevice_backup_20260228_dupfix"
    set "apiKey" = 'client-key-kenshoba-' || coalesce(
      nullif(left(regexp_replace(coalesce(id, ''), '[^a-zA-Z0-9]', '', 'g'), 8), ''),
      left(md5(coalesce(name, '')), 8));
  end if;
end
$$;

-- パスワード。すでに検証用の値なら作り直さない
update "User"
set "passwordHash" = crypt('kenshoba-admin', gen_salt('bf', 10))
where "passwordHash" !~ '^\$2[aby]\$' or crypt('kenshoba-admin', "passwordHash") is distinct from "passwordHash";

update "User" set "mfaEnabled" = false, "totpSecret" = null, "mfaBackupCodes" = '{}';

update "ProductionScheduleAccessPasswordConfig"
set "dueManagementPasswordHash" = crypt('2520', gen_salt('bf', 10))
where "dueManagementPasswordHash" !~ '^\$2[aby]\$' or crypt('2520', "dueManagementPasswordHash") is distinct from "dueManagementPasswordHash";

delete from "AuthSession";

drop extension pgcrypto;

do $$
begin
  if exists (select 1 from "ClientDevice" where "apiKey" not like 'client-key-kenshoba-%') then
    raise exception 'ClientDevice に検証用でない鍵が残っています';
  end if;
  if to_regclass('public."ClientDevice_backup_20260228_dupfix"') is not null
     and exists (select 1 from "ClientDevice_backup_20260228_dupfix" where "apiKey" is null or "apiKey" not like 'client-key-kenshoba-%') then
    raise exception 'ClientDevice の控えに検証用でない鍵が残っています';
  end if;
end
$$;

commit;
