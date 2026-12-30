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
  {
    id: "notes_0004_deliveries_activity_rosters",
    sql: `
      create table if not exists webhook_deliveries (
        id text primary key,
        target_type text not null,
        target_id text not null default '',
        target_name text not null default '',
        target_url text not null default '',
        event text not null default '',
        record_id text not null default '',
        http_status integer,
        latency_ms integer not null default 0,
        ok boolean not null default false,
        error_message text not null default '',
        attempt_count integer not null default 1,
        payload_json text not null default '{}',
        created_at timestamptz not null default now(),
        last_attempt_at timestamptz not null default now()
      );

      create index if not exists webhook_deliveries_created_idx on webhook_deliveries (created_at desc);
      create index if not exists webhook_deliveries_ok_idx on webhook_deliveries (ok, created_at desc);
      create index if not exists webhook_deliveries_target_idx on webhook_deliveries (target_type, target_id);
      create index if not exists webhook_deliveries_event_idx on webhook_deliveries (event, created_at desc);
      create index if not exists webhook_deliveries_record_idx on webhook_deliveries (record_id);

      create table if not exists record_activities (
        id text primary key,
        record_id text not null,
        kind text not null,
        actor_id text not null default '',
        actor_name text not null default '',
        actor_handle text not null default '',
        summary text not null default '',
        body text not null default '',
        metadata_json text not null default '{}',
        created_at timestamptz not null default now()
      );

      create index if not exists record_activities_record_idx on record_activities (record_id, created_at asc);
      create index if not exists record_activities_kind_idx on record_activities (kind, created_at desc);

      create table if not exists group_members (
        id text primary key,
        group_id text not null,
        member_id text not null,
        created_at timestamptz not null default now(),
        unique (group_id, member_id)
      );

      create index if not exists group_members_group_idx on group_members (group_id);
      create index if not exists group_members_member_idx on group_members (member_id);
    `,
  },
  {
    id: "notes_0005_dependencies_due_sla",
    sql: `
      alter table board_notes add column if not exists parent_id text;
      alter table board_notes add column if not exists due_at timestamptz;
      alter table board_notes add column if not exists sla_at timestamptz;
      alter table board_notes add column if not exists due_escalated_at timestamptz;
      alter table board_notes add column if not exists sla_escalated_at timestamptz;

      create index if not exists board_notes_parent_idx on board_notes (parent_id);
      create index if not exists board_notes_due_idx on board_notes (due_at);
      create index if not exists board_notes_sla_idx on board_notes (sla_at);

      create table if not exists record_links (
        id text primary key,
        from_id text not null,
        to_id text not null,
        kind text not null,
        created_at timestamptz not null default now(),
        unique (from_id, to_id, kind)
      );

      create index if not exists record_links_from_idx on record_links (from_id, kind);
      create index if not exists record_links_to_idx on record_links (to_id, kind);
    `,
  },
  {
    id: "notes_0006_reliable_queue",
    sql: `
      alter table directory_members add column if not exists webhook_signing_secret_encrypted text not null default '';
      alter table directory_members add column if not exists webhook_labels text not null default '[]';

      alter table assignment_groups add column if not exists webhook_signing_secret_enc text not null default '';
      alter table assignment_groups add column if not exists webhook_labels text not null default '[]';

      alter table note_hooks add column if not exists signing_secret_enc text not null default '';
      alter table note_hooks add column if not exists webhook_labels text not null default '[]';

      alter table webhook_deliveries add column if not exists event_id text not null default '';
      alter table webhook_deliveries add column if not exists status text not null default 'pending';
      alter table webhook_deliveries add column if not exists next_attempt_at timestamptz;
      alter table webhook_deliveries add column if not exists dead_reason text not null default '';
      alter table webhook_deliveries add column if not exists route text not null default '';

      update webhook_deliveries
         set status = case when ok then 'delivered' else 'dead' end,
             dead_reason = case when ok then '' else coalesce(nullif(error_message, ''), 'failed') end
       where coalesce(status, 'pending') = 'pending'
         and attempt_count > 0;

      create index if not exists webhook_deliveries_status_idx on webhook_deliveries (status, next_attempt_at);
      create index if not exists webhook_deliveries_event_id_idx on webhook_deliveries (event_id);

      create table if not exists board_change_log (
        seq bigserial primary key,
        record_id text not null,
        change_kind text not null default 'updated',
        assigned_to_id text not null default '',
        group_id text not null default '',
        tags text not null default '',
        audience text not null default '',
        title text not null default '',
        status text not null default '',
        trashed boolean not null default false,
        changed_at timestamptz not null default now()
      );

      create index if not exists board_change_log_record_idx on board_change_log (record_id, seq);
      create index if not exists board_change_log_assigned_idx on board_change_log (assigned_to_id, seq);
      create index if not exists board_change_log_group_idx on board_change_log (group_id, seq);

      create table if not exists board_settings (
        key text primary key,
        value text not null default '',
        updated_at timestamptz not null default now()
      );
    `,
  },
  {
    id: "notes_0007_global_hook_label_filters",
    sql: `
      alter table note_hooks add column if not exists webhook_labels text not null default '[]';
    `,
  },
  {
    id: "notes_0008_caller_snapshots",
    sql: `
      alter table board_notes add column if not exists caller_name text not null default '';
      alter table board_notes add column if not exists caller_handle text not null default '';
      alter table board_notes add column if not exists caller_kind text not null default '';

      update board_notes n
         set caller_name = m.name,
             caller_handle = m.handle,
             caller_kind = m.kind
        from directory_members m
       where n.caller_id = m.id
         and coalesce(n.caller_name, '') = '';
    `,
  },
  {
    id: "notes_0009_spaces",
    sql: `
      create table if not exists spaces (
        id text primary key,
        name text not null,
        slug text not null unique,
        version integer not null default 1,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create unique index if not exists spaces_slug_idx on spaces (slug);

      insert into spaces (id, name, slug, version)
      values ('spc_default', 'Default', 'default', 1)
      on conflict (id) do nothing;
    `,
  },
  {
    id: "notes_0010_space_columns",
    sql: `
      alter table board_notes add column if not exists space_id text not null default 'spc_default';
      alter table directory_members add column if not exists space_id text not null default 'spc_default';
      alter table assignment_groups add column if not exists space_id text not null default 'spc_default';
      alter table group_members add column if not exists space_id text not null default 'spc_default';
      alter table projects add column if not exists space_id text not null default 'spc_default';
      alter table note_hooks add column if not exists space_id text not null default 'spc_default';
      alter table webhook_deliveries add column if not exists space_id text not null default 'spc_default';
      alter table board_change_log add column if not exists space_id text not null default 'spc_default';
      alter table record_activities add column if not exists space_id text not null default 'spc_default';
      alter table record_links add column if not exists space_id text not null default 'spc_default';
      alter table mcp_keys add column if not exists space_id text not null default 'spc_default';
      alter table mcp_key_events add column if not exists space_id text not null default 'spc_default';
      alter table mcp_oauth_tokens add column if not exists space_id text not null default 'spc_default';
      alter table mcp_oauth_codes add column if not exists space_id text not null default 'spc_default';
      alter table board_notes add column if not exists project_id text;

      update board_notes set space_id = 'spc_default' where space_id is null or space_id = '';
      update directory_members set space_id = 'spc_default' where space_id is null or space_id = '';
      update assignment_groups set space_id = 'spc_default' where space_id is null or space_id = '';
      update group_members set space_id = 'spc_default' where space_id is null or space_id = '';
      update projects set space_id = 'spc_default' where space_id is null or space_id = '';
      update note_hooks set space_id = 'spc_default' where space_id is null or space_id = '';
      update webhook_deliveries set space_id = 'spc_default' where space_id is null or space_id = '';
      update board_change_log set space_id = 'spc_default' where space_id is null or space_id = '';
      update record_activities set space_id = 'spc_default' where space_id is null or space_id = '';
      update record_links set space_id = 'spc_default' where space_id is null or space_id = '';
      update mcp_keys set space_id = 'spc_default' where space_id is null or space_id = '';
      update mcp_key_events set space_id = 'spc_default' where space_id is null or space_id = '';
      update mcp_oauth_tokens set space_id = 'spc_default' where space_id is null or space_id = '';
      update mcp_oauth_codes set space_id = 'spc_default' where space_id is null or space_id = '';

      update board_notes n
         set project_id = p.id
        from projects p
       where n.project_id is null
         and n.space_id = p.space_id
         and (lower(n.project) = lower(p.name) or n.project = p.slug);

      create index if not exists board_notes_space_id_idx on board_notes (space_id);
      create index if not exists directory_members_space_id_idx on directory_members (space_id);
      create index if not exists assignment_groups_space_id_idx on assignment_groups (space_id);
      create index if not exists group_members_space_id_idx on group_members (space_id);
      create index if not exists projects_space_id_idx on projects (space_id);
      create index if not exists note_hooks_space_id_idx on note_hooks (space_id);
      create index if not exists webhook_deliveries_space_id_idx on webhook_deliveries (space_id);
      create index if not exists board_change_log_space_id_idx on board_change_log (space_id);
      create index if not exists record_activities_space_id_idx on record_activities (space_id);
      create index if not exists record_links_space_id_idx on record_links (space_id);
      create index if not exists mcp_keys_space_id_idx on mcp_keys (space_id);
      create index if not exists mcp_key_events_space_id_idx on mcp_key_events (space_id);
      create index if not exists mcp_oauth_tokens_space_id_idx on mcp_oauth_tokens (space_id);
      create index if not exists mcp_oauth_codes_space_id_idx on mcp_oauth_codes (space_id);
      create index if not exists board_notes_project_id_idx on board_notes (project_id);

      create unique index if not exists directory_members_space_id_id_uidx on directory_members (space_id, id);
      create unique index if not exists assignment_groups_space_id_id_uidx on assignment_groups (space_id, id);
      create unique index if not exists projects_space_id_id_uidx on projects (space_id, id);
      create unique index if not exists board_notes_space_id_id_uidx on board_notes (space_id, id);

      alter table projects drop constraint if exists projects_slug_key;
      alter table assignment_groups drop constraint if exists assignment_groups_slug_key;
      alter table directory_members drop constraint if exists directory_members_handle_key;
      drop index if exists projects_slug_idx;
      drop index if exists assignment_groups_slug_idx;
      drop index if exists directory_members_handle_idx;

      create unique index if not exists projects_space_slug_uidx on projects (space_id, slug);
      create unique index if not exists assignment_groups_space_slug_uidx on assignment_groups (space_id, slug);
      create unique index if not exists directory_members_space_handle_uidx on directory_members (space_id, lower(handle));

      do $$
      begin
        if not exists (select 1 from pg_constraint where conname = 'board_notes_space_id_fkey') then
          alter table board_notes add constraint board_notes_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'directory_members_space_id_fkey') then
          alter table directory_members add constraint directory_members_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'assignment_groups_space_id_fkey') then
          alter table assignment_groups add constraint assignment_groups_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'group_members_space_id_fkey') then
          alter table group_members add constraint group_members_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'projects_space_id_fkey') then
          alter table projects add constraint projects_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'note_hooks_space_id_fkey') then
          alter table note_hooks add constraint note_hooks_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'webhook_deliveries_space_id_fkey') then
          alter table webhook_deliveries add constraint webhook_deliveries_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'board_change_log_space_id_fkey') then
          alter table board_change_log add constraint board_change_log_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_activities_space_id_fkey') then
          alter table record_activities add constraint record_activities_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_links_space_id_fkey') then
          alter table record_links add constraint record_links_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'mcp_keys_space_id_fkey') then
          alter table mcp_keys add constraint mcp_keys_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'mcp_key_events_space_id_fkey') then
          alter table mcp_key_events add constraint mcp_key_events_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'mcp_oauth_tokens_space_id_fkey') then
          alter table mcp_oauth_tokens add constraint mcp_oauth_tokens_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'mcp_oauth_codes_space_id_fkey') then
          alter table mcp_oauth_codes add constraint mcp_oauth_codes_space_id_fkey foreign key (space_id) references spaces(id);
        end if;
      end $$;

      create table if not exists record_watchers (
        space_id text not null references spaces(id),
        record_id text not null,
        member_id text not null,
        created_at timestamptz not null default now(),
        primary key (space_id, record_id, member_id)
      );

      create index if not exists record_watchers_member_idx on record_watchers (space_id, member_id);

      alter table board_notes alter column assigned_to_id drop not null;
      alter table board_notes alter column assigned_to_id drop default;
      alter table board_notes alter column group_id drop not null;
      alter table board_notes alter column group_id drop default;
      alter table board_notes alter column caller_id drop not null;
      alter table board_notes alter column caller_id drop default;
      alter table mcp_keys alter column member_id drop not null;

      update board_notes set assigned_to_id = null where assigned_to_id = '';
      update board_notes set group_id = null where group_id = '';
      update board_notes set caller_id = null where caller_id = '';
      update board_notes set parent_id = null where parent_id = '';
      update board_notes set project_id = null where project_id = '';
      update mcp_keys set member_id = null where member_id = '';

      do $$
      declare
        rec record;
      begin
        for rec in
          select n.id, n.assigned_to_id
            from board_notes n
           where n.assigned_to_id is not null
             and not exists (
               select 1 from directory_members m
                where m.id = n.assigned_to_id and m.space_id = n.space_id
             )
        loop
          raise notice 'notes_0010 cleared dangling assignee note=% member=%', rec.id, rec.assigned_to_id;
          update board_notes set assigned_to_id = null where id = rec.id;
        end loop;
        for rec in
          select n.id, n.group_id
            from board_notes n
           where n.group_id is not null
             and not exists (
               select 1 from assignment_groups g
                where g.id = n.group_id and g.space_id = n.space_id
             )
        loop
          raise notice 'notes_0010 cleared dangling group note=% group=%', rec.id, rec.group_id;
          update board_notes set group_id = null where id = rec.id;
        end loop;
        for rec in
          select n.id, n.project_id
            from board_notes n
           where n.project_id is not null
             and not exists (
               select 1 from projects p
                where p.id = n.project_id and p.space_id = n.space_id
             )
        loop
          raise notice 'notes_0010 cleared dangling project note=% project=%', rec.id, rec.project_id;
          update board_notes set project_id = null where id = rec.id;
        end loop;
        for rec in
          select n.id, n.parent_id
            from board_notes n
           where n.parent_id is not null
             and not exists (
               select 1 from board_notes p
                where p.id = n.parent_id and p.space_id = n.space_id
             )
        loop
          raise notice 'notes_0010 cleared dangling parent note=% parent=%', rec.id, rec.parent_id;
          update board_notes set parent_id = null where id = rec.id;
        end loop;
        for rec in
          select l.id, l.from_id, l.to_id
            from record_links l
           where not exists (select 1 from board_notes n where n.id = l.from_id and n.space_id = l.space_id)
              or not exists (select 1 from board_notes n where n.id = l.to_id and n.space_id = l.space_id)
        loop
          raise notice 'notes_0010 cleared dangling link id=% from=% to=%', rec.id, rec.from_id, rec.to_id;
          delete from record_links where id = rec.id;
        end loop;
        for rec in
          select gm.id, gm.group_id, gm.member_id
            from group_members gm
           where not exists (select 1 from assignment_groups g where g.id = gm.group_id and g.space_id = gm.space_id)
              or not exists (select 1 from directory_members m where m.id = gm.member_id and m.space_id = gm.space_id)
        loop
          raise notice 'notes_0010 cleared dangling group member id=% group=% member=%', rec.id, rec.group_id, rec.member_id;
          delete from group_members where id = rec.id;
        end loop;
        for rec in
          select k.id, k.member_id
            from mcp_keys k
           where k.member_id is not null
             and not exists (
               select 1 from directory_members m
                where m.id = k.member_id and m.space_id = k.space_id
             )
        loop
          raise notice 'notes_0010 cleared dangling key member key=% member=%', rec.id, rec.member_id;
          update mcp_keys set member_id = null where id = rec.id;
        end loop;
      end $$;

      do $$
      declare
        note record;
        raw text;
        token text;
        parsed jsonb;
      begin
        for note in select id, space_id, watch_list from board_notes loop
          raw := coalesce(nullif(note.watch_list, ''), '[]');
          begin
            parsed := raw::jsonb;
            if jsonb_typeof(parsed) <> 'array' then
              parsed := to_jsonb(string_to_array(raw, ','));
            end if;
          exception when others then
            parsed := to_jsonb(string_to_array(raw, ','));
          end;
          for token in select trim(both '"' from value) from jsonb_array_elements_text(parsed) as value loop
            token := trim(token);
            if token = '' then
              continue;
            end if;
            if exists (select 1 from directory_members m where m.id = token and m.space_id = note.space_id) then
              insert into record_watchers (space_id, record_id, member_id)
              values (note.space_id, note.id, token)
              on conflict do nothing;
            else
              raise notice 'notes_0010 cleared dangling watcher note=% member=%', note.id, token;
            end if;
          end loop;
        end loop;
      end $$;

      do $$
      begin
        if not exists (select 1 from pg_constraint where conname = 'board_notes_assignee_space_fkey') then
          alter table board_notes add constraint board_notes_assignee_space_fkey
            foreign key (space_id, assigned_to_id) references directory_members(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'board_notes_group_space_fkey') then
          alter table board_notes add constraint board_notes_group_space_fkey
            foreign key (space_id, group_id) references assignment_groups(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'board_notes_project_space_fkey') then
          alter table board_notes add constraint board_notes_project_space_fkey
            foreign key (space_id, project_id) references projects(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'board_notes_parent_space_fkey') then
          alter table board_notes add constraint board_notes_parent_space_fkey
            foreign key (space_id, parent_id) references board_notes(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_links_from_space_fkey') then
          alter table record_links add constraint record_links_from_space_fkey
            foreign key (space_id, from_id) references board_notes(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_links_to_space_fkey') then
          alter table record_links add constraint record_links_to_space_fkey
            foreign key (space_id, to_id) references board_notes(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_watchers_record_space_fkey') then
          alter table record_watchers add constraint record_watchers_record_space_fkey
            foreign key (space_id, record_id) references board_notes(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'record_watchers_member_space_fkey') then
          alter table record_watchers add constraint record_watchers_member_space_fkey
            foreign key (space_id, member_id) references directory_members(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'group_members_group_space_fkey') then
          alter table group_members add constraint group_members_group_space_fkey
            foreign key (space_id, group_id) references assignment_groups(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'group_members_member_space_fkey') then
          alter table group_members add constraint group_members_member_space_fkey
            foreign key (space_id, member_id) references directory_members(space_id, id);
        end if;
        if not exists (select 1 from pg_constraint where conname = 'mcp_keys_member_space_fkey') then
          alter table mcp_keys add constraint mcp_keys_member_space_fkey
            foreign key (space_id, member_id) references directory_members(space_id, id);
        end if;
      end $$;
    `,
  },
  {
    id: "notes_0011_labels",
    sql: `
      create table if not exists labels (
        id text primary key,
        space_id text not null default 'spc_default',
        name text not null,
        version integer not null default 1,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      alter table labels add column if not exists version integer not null default 1;

      create unique index if not exists labels_space_name_uidx on labels (space_id, name);
      create index if not exists labels_space_id_idx on labels (space_id);

      insert into labels (id, space_id, name, version)
      select md5(coalesce(n.space_id, 'spc_default') || ':' || lower(trim(tag))),
             coalesce(n.space_id, 'spc_default'),
             lower(trim(tag)),
             1
        from (
          select space_id, unnest(string_to_array(tags, ',')) as tag
            from board_notes
           where coalesce(tags, '') <> ''
        ) n
       where trim(tag) <> ''
      on conflict do nothing;
    `,
    down: `
      delete from labels;
      drop table if exists labels;
    `,
  },
  {
    id: "notes_0012_versions_and_dates",
    sql: `
      alter table board_notes add column if not exists version integer not null default 1;
      alter table directory_members add column if not exists version integer not null default 1;
      alter table assignment_groups add column if not exists version integer not null default 1;
      alter table projects add column if not exists version integer not null default 1;
      alter table note_hooks add column if not exists version integer not null default 1;
      alter table if exists labels add column if not exists version integer not null default 1;
      alter table if exists spaces add column if not exists version integer not null default 1;
      alter table board_notes add column if not exists due_on date;
      alter table board_notes add column if not exists due_date_only boolean not null default false;
      alter table board_notes add column if not exists sla_on date;
      alter table board_notes add column if not exists sla_date_only boolean not null default false;
    `,
  },
  {
    id: "notes_0013_webhook_space",
    sql: `
      alter table directory_members add column if not exists webhook_signing_secret_previous_encrypted text not null default '';
      alter table directory_members add column if not exists webhook_signing_rotated_at timestamptz;
      alter table directory_members add column if not exists webhook_enabled boolean not null default true;

      alter table assignment_groups add column if not exists webhook_signing_secret_previous_enc text not null default '';
      alter table assignment_groups add column if not exists webhook_signing_rotated_at timestamptz;
      alter table assignment_groups add column if not exists webhook_enabled boolean not null default true;

      alter table note_hooks add column if not exists signing_secret_previous_enc text not null default '';
      alter table note_hooks add column if not exists signing_rotated_at timestamptz;
      alter table note_hooks add column if not exists enabled boolean not null default true;

      create index if not exists webhook_deliveries_space_due_idx
        on webhook_deliveries (space_id, status, next_attempt_at, created_at);
    `,
  },
  {
    id: "notes_0014_first_run",
    sql: `
      insert into board_settings (key, value, updated_at)
      select 'install_kind', 'upgrade', now()
      where not exists (select 1 from board_settings where key = 'install_kind')
        and (
          exists (select 1 from board_notes)
          or exists (select 1 from directory_members)
        );
    `,
  },
];
