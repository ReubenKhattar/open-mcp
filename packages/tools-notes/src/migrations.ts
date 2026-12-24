import type { DbMigration } from "@open-mcp/core";

export const NOTES_MIGRATIONS: DbMigration[] = [
  {
    id: "notes_0001_schema",
    sql: `
      create table if not exists projects (
        id text primary key,
        name text not null,
        slug text not null unique,
        description text not null default '',
        archived_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create index if not exists projects_slug_idx on projects (slug);

      create table if not exists assignment_groups (
        id text primary key,
        name text not null,
        slug text not null unique,
        description text not null default '',
        webhook_url text not null default '',
        webhook_bearer_enc text not null default '',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create index if not exists assignment_groups_slug_idx on assignment_groups (slug);

      create table if not exists board_notes (
        id text primary key,
        title text not null default '',
        body text not null default '',
        project text not null default '',
        folder text not null default '',
        source text not null default '',
        tags text not null default '',
        kind text not null default 'note',
        audience text not null default '',
        status text not null default '',
        claimed_by text not null default '',
        pinned boolean not null default false,
        daily_on date,
        trashed_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create index if not exists board_notes_updated_idx on board_notes (updated_at desc);
      create index if not exists board_notes_project_idx on board_notes (lower(project));
      create index if not exists board_notes_audience_idx on board_notes (lower(audience));

      create table if not exists note_hooks (
        id text primary key,
        environment text not null default 'all',
        name text not null,
        url text not null,
        bearer_enc text not null default '',
        updated_at timestamptz not null default now()
      );
    `,
  },
  {
    id: "notes_0002_priority",
    sql: `
      alter table board_notes add column if not exists priority text not null default 'normal';
      create index if not exists board_notes_priority_idx on board_notes (priority);
    `,
  },
  {
    id: "notes_0003_directory_ownership",
    sql: `
      create table if not exists directory_members (
        id text primary key,
        name text not null,
        handle text not null unique,
        kind text not null default 'user',
        role text not null default '',
        webhook_url text not null default '',
        webhook_secret_encrypted text not null default '',
        webhook_events text not null default '["created","assigned","reassigned","reopened","resolved","closed","blocked","status_changed","work_note","comment"]',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create unique index if not exists directory_members_handle_idx on directory_members (lower(handle));
      create index if not exists directory_members_kind_idx on directory_members (kind, lower(name));

      alter table board_notes add column if not exists caller_id text not null default '';
      alter table board_notes add column if not exists assigned_to_id text not null default '';
      alter table board_notes add column if not exists watch_list text not null default '[]';
      alter table board_notes add column if not exists group_id text not null default '';

      create index if not exists board_notes_caller_idx on board_notes (caller_id);
      create index if not exists board_notes_assigned_idx on board_notes (assigned_to_id);
      create index if not exists board_notes_group_id_idx on board_notes (group_id);

      update board_notes n
      set group_id = g.id
      from assignment_groups g
      where coalesce(n.group_id, '') = ''
        and coalesce(n.audience, '') <> ''
        and (lower(n.audience) = lower(g.name) or n.audience = g.slug);
    `,
  },
];
