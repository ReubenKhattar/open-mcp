import type { DbMigration } from "./db.js";

export const CORE_MIGRATIONS: DbMigration[] = [
  {
    id: "core_0001_mcp_keys",
    sql: `
      create table if not exists mcp_keys (
        id text primary key,
        label text not null,
        note text not null default '',
        token_hash text not null unique,
        token_prefix text not null,
        status text not null default 'active',
        created_by text not null default '',
        created_at timestamptz not null default now(),
        last_used_at timestamptz,
        revoked_at timestamptz
      );

      create index if not exists mcp_keys_label_idx on mcp_keys (lower(label));
      create index if not exists mcp_keys_status_idx on mcp_keys (status, created_at desc);

      create table if not exists mcp_key_events (
        id text primary key,
        key_id text not null,
        key_label text not null default '',
        at timestamptz not null default now(),
        kind text not null,
        tool text not null default '',
        ok boolean,
        error text not null default '',
        target text not null default '',
        actor text not null default ''
      );

      create index if not exists mcp_key_events_key_idx on mcp_key_events (key_id, at desc);
      create index if not exists mcp_key_events_at_idx on mcp_key_events (at desc);
    `,
  },
  {
    id: "core_0002_mcp_oauth",
    sql: `
      create table if not exists mcp_oauth_clients (
        client_id text primary key,
        client_name text not null default '',
        redirect_uris text not null,
        token_endpoint_auth_method text not null default 'none',
        created_at timestamptz not null default now()
      );

      create table if not exists mcp_oauth_codes (
        code_hash text primary key,
        client_id text not null,
        user_id text not null,
        redirect_uri text not null,
        code_challenge text not null,
        expires_at timestamptz not null,
        created_at timestamptz not null default now()
      );

      create table if not exists mcp_oauth_tokens (
        token_hash text primary key,
        user_id text not null,
        client_id text not null,
        expires_at timestamptz not null,
        created_at timestamptz not null default now()
      );

      create index if not exists mcp_oauth_tokens_user_id_idx on mcp_oauth_tokens (user_id);
    `,
  },
  {
    id: "core_0003_mcp_keys_member_id",
    sql: `
      alter table mcp_keys add column if not exists member_id text;
      create index if not exists mcp_keys_member_id_idx on mcp_keys (member_id);
    `,
  },
  {
    id: "core_0004_admin_auth",
    sql: `
      create table if not exists board_settings (
        key text primary key,
        value text not null default '',
        updated_at timestamptz not null default now()
      );

      create table if not exists admin_password (
        id text primary key,
        password_hash text not null,
        updated_at timestamptz not null default now()
      );

      create table if not exists admin_setup_codes (
        id text primary key,
        code_hash text not null unique,
        expires_at timestamptz not null,
        consumed_at timestamptz,
        created_at timestamptz not null default now()
      );

      create table if not exists admin_setup_grants (
        id text primary key,
        code_id text not null,
        expires_at timestamptz not null,
        consumed_at timestamptz,
        created_at timestamptz not null default now()
      );

      create table if not exists admin_audit_log (
        id text primary key,
        space_id text not null default 'board',
        at timestamptz not null default now(),
        actor_type text not null,
        actor_id text not null default '',
        actor_label text not null default '',
        action text not null,
        entity_type text not null default '',
        entity_id text not null default '',
        summary text not null default ''
      );

      create index if not exists admin_audit_log_at_idx on admin_audit_log (at desc);
      create index if not exists admin_audit_log_action_idx on admin_audit_log (action, at desc);
    `,
  },
  {
    id: "core_0005_admin_sessions",
    sql: `
      create table if not exists admin_sessions (
        id text primary key,
        token_hash text not null unique,
        created_at timestamptz not null default now(),
        last_seen_at timestamptz not null default now(),
        expires_at timestamptz not null,
        user_agent text not null default ''
      );

      create index if not exists admin_sessions_expires_idx on admin_sessions (expires_at);
    `,
  },
  {
    id: "core_0006_key_scopes",
    sql: `
      alter table mcp_keys add column if not exists space_id text not null default 'spc_default';
      alter table mcp_oauth_tokens add column if not exists space_id text not null default 'spc_default';
      alter table mcp_oauth_codes add column if not exists space_id text not null default 'spc_default';
      alter table mcp_keys add column if not exists access text not null default 'write';
      alter table mcp_keys add column if not exists project_ids text not null default '[]';
      alter table mcp_keys add column if not exists label_names text not null default '[]';
      alter table mcp_keys add column if not exists restriction_mode text not null default 'open';

      update mcp_keys
         set access = 'write',
             project_ids = coalesce(nullif(project_ids, ''), '[]'),
             label_names = coalesce(nullif(label_names, ''), '[]'),
             restriction_mode = 'open'
       where access is null
          or access = ''
          or project_ids is null
          or label_names is null
          or restriction_mode is null
          or restriction_mode = '';

      create table if not exists admin_audit_log (
        id text primary key,
        space_id text not null default 'board',
        at timestamptz not null default now(),
        actor_type text not null,
        actor_id text not null default '',
        actor_label text not null default '',
        action text not null,
        entity_type text not null default '',
        entity_id text not null default '',
        summary text not null default ''
      );

      create index if not exists admin_audit_log_at_idx on admin_audit_log (at desc);
      create index if not exists admin_audit_log_space_idx on admin_audit_log (space_id, at desc);
    `,
    down: `
      alter table if exists mcp_keys drop column if exists access;
      alter table if exists mcp_keys drop column if exists project_ids;
      alter table if exists mcp_keys drop column if exists label_names;
      alter table if exists mcp_keys drop column if exists restriction_mode;
    `,
  },
  {
    id: "core_0007_backup_catalog",
    sql: `
      create table if not exists backup_catalog (
        id text primary key,
        file_name text not null default '',
        scope text not null default 'board',
        space_id text not null default '',
        reason text not null,
        status text not null default 'ok',
        byte_size integer not null default 0,
        protected boolean not null default false,
        awaiting_restore boolean not null default false,
        created_at timestamptz not null default now(),
        error text not null default ''
      );

      alter table backup_catalog add column if not exists awaiting_restore boolean not null default false;
      alter table backup_catalog add column if not exists awaiting_restore_at timestamptz;

      create index if not exists backup_catalog_created_idx on backup_catalog (created_at desc);
      create index if not exists backup_catalog_reason_idx on backup_catalog (reason, scope, space_id, created_at desc);
    `,
  },
];
