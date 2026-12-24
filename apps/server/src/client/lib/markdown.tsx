import type { ReactNode } from "react";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  return html;
}

export function MarkdownView({
  body,
  onToggleCheck,
}: {
  body: string;
  onToggleCheck?: (index: number) => void;
}) {
  const lines = (body || "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let checkIndex = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      const fence: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        fence.push(lines[i]);
        i += 1;
      }
      blocks.push(
        <pre key={key++} className="md-pre">
          <code>{fence.join("\n")}</code>
        </pre>,
      );
      i += 1;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const Tag = (`h${heading[1].length}` as "h1" | "h2" | "h3");
      blocks.push(
        <Tag key={key++} className="md-heading" dangerouslySetInnerHTML={{ __html: inlineMarkdown(heading[2]) }} />,
      );
      i += 1;
      continue;
    }

    const check = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (check) {
      const items: { checked: boolean; text: string; index: number }[] = [];
      while (i < lines.length) {
        const item = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/.exec(lines[i]);
        if (!item) break;
        items.push({
          checked: item[2] !== " ",
          text: item[3],
          index: checkIndex++,
        });
        i += 1;
      }
      blocks.push(
        <ul key={key++} className="md-checklist">
          {items.map((item) => (
            <li key={item.index}>
              <label>
                <input
                  type="checkbox"
                  checked={item.checked}
                  disabled={!onToggleCheck}
                  onChange={() => onToggleCheck?.(item.index)}
                />
                <span
                  className={item.checked ? "checked" : ""}
                  dangerouslySetInnerHTML={{ __html: inlineMarkdown(item.text) }}
                />
              </label>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      const items: string[] = [];
      while (i < lines.length) {
        const item = /^(\s*)[-*]\s+(.*)$/.exec(lines[i]);
        if (!item || /^\s*[-*]\s+\[[ xX]\]/.test(lines[i])) break;
        items.push(item[2]);
        i += 1;
      }
      blocks.push(
        <ul key={key++} className="md-list">
          {items.map((item, idx) => (
            <li key={idx} dangerouslySetInnerHTML={{ __html: inlineMarkdown(item) }} />
          ))}
        </ul>,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const para: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s+|```|\s*[-*]\s+)/.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={key++} className="md-p" dangerouslySetInnerHTML={{ __html: inlineMarkdown(para.join(" ")) }} />,
    );
  }

  if (blocks.length === 0) {
    return <p className="muted">No description yet.</p>;
  }

  return <div className="markdown-body">{blocks}</div>;
}
