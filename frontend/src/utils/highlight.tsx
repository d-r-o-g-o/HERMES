import React from 'react';

// Deliberately language-agnostic: comments, strings, numbers and common keywords are enough to
// scan a file, and it needs no parser or extra dependency.
const TOKEN =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?:^|(?<=\s))#[^\n]*|--\s[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(0x[\da-fA-F]+|\d+(?:\.\d+)?)\b|\b(as|async|await|break|case|catch|class|const|continue|def|default|defer|do|elif|else|enum|except|export|extends|false|finally|fn|for|from|func|function|if|impl|import|in|interface|let|match|nil|none|None|not|null|package|private|public|pub|raise|return|select|self|static|struct|switch|then|this|throw|true|True|False|try|type|use|var|void|where|while|with|yield)\b/gm;

const MAX_CHARS = 60_000;

export function highlight(text: string): React.ReactNode {
  if (text.length > MAX_CHARS) return text;
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index!;
    if (at > last) out.push(text.slice(last, at));
    const cls = m[1] ? 'text-ink-mute' : m[2] ? 'text-ok' : m[3] ? 'text-warn' : 'text-brand-hover';
    out.push(
      <span key={at} className={cls}>
        {m[0]}
      </span>
    );
    last = at + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}
