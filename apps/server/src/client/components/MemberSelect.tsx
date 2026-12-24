import type { DirectoryMember } from "../api";

export function MemberSelect({
  members,
  value,
  onChange,
  placeholder = "Unassigned",
  allowEmpty = true,
  id,
}: {
  members: DirectoryMember[];
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  allowEmpty?: boolean;
  id?: string;
}) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">{placeholder}</option>}
      {members.map((member) => (
        <option key={member.id} value={member.id}>
          {member.name} (@{member.handle}) · {member.kind}
        </option>
      ))}
    </select>
  );
}

export function WatchListPicker({
  members,
  value,
  onChange,
}: {
  members: DirectoryMember[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  function toggle(id: string) {
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  }

  return (
    <div className="watch-picker">
      {members.length === 0 ? (
        <span className="muted">Add Directory members to build a watch list.</span>
      ) : members.map((member) => (
        <button
          key={member.id}
          type="button"
          className={`chip ${value.includes(member.id) ? "active" : ""}`}
          onClick={() => toggle(member.id)}
        >
          {member.name}
        </button>
      ))}
    </div>
  );
}
