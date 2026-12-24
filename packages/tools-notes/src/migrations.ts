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
];
