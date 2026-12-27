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

-- 3機能の試しに使わない記録と宛先は空にする
truncate "BackupConfigChange", "BackupHistory", "ClientLog", "ProductionScheduleOrderSplitAuditLog",
         "DueManagementProposalEvent", "DueManagementOperatorDecisionEvent", "ProcedureManualMailDelivery";
update "SignageSchedule" set "targetClientKeys" = '{}';
update "ProcedureMaterial" set "fromEmail" = null where "fromEmail" is not null;
update "ProcedureVideo" set "fromEmail" = null where "fromEmail" is not null;

drop extension pgcrypto;

-- 本番の鍵らしい文字がどこかに残っていれば、ここで止める(写しごと取り消す)。日程の行は件数が多く、鍵を持たないので見ない
do $$
declare
  item record;
  found boolean;
begin
  for item in
    select c.oid::regclass as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'CsvDashboardRow'
  loop
    execute format('select exists (select 1 from %s x where x::text ~* %L)', item.name,
      '(client-key-(?!kenshoba-)[a-z0-9]|hooks\.slack\.com|xox[bap]-|gh[pousr]_[a-z0-9]{20}|github_pat_|-----BEGIN'
      '|bearer [a-z0-9]{16}|"[a-z]*(password|secret|token|apikey)" *: *"[^"]{8,}|(rtsp|https?|postgres(ql)?)://[^/ "]+:[^@/ "]+@)') into found;
    if found then
      raise exception '本番の鍵らしい文字が % に残っています', item.name;
    end if;
  end loop;
end
$$;

commit;
