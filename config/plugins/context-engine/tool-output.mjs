// Only fold repeated identical build progress lines. Preserve every distinct
// line, including diagnostics in the middle. Never change an original message.
export function preprocessToolOutputs(messages) {
  let out = messages, saved = 0;
  for (const [i, m] of messages.entries()) {
    if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const [j, p] of m.content.entries()) {
      if (p?.type !== "tool-result" || !["shell", "bash"].includes(p.name) ||
          p.result?.type !== "text" || p.state?.metadata?.exit || p.state?.status === "error") continue;
      const t = p.result.value;
      if (typeof t !== "string" || t.length < 4096 || /(?:\[rtk\]|trimmed to save context)/i.test(t)) continue;
      const lines = t.split("\n"), compact = [];
      for (let k = 0; k < lines.length;) {
        const line = lines[k++];
        compact.push(line);
        if (!/^\s*(?:Compiling|Building|Downloading|Installing) /.test(line) ||
            /error|warn|fail|exception|denied/i.test(line)) continue;
        const start = k;
        while (lines[k] === line) k++;
        if (k - start >= 4) compact.push(`[previous line repeated ${k - start} additional times]`);
        else for (let n = start; n < k; n++) compact.push(line);
      }
      const value = compact.join("\n");
      if (value.length >= t.length) continue;
      if (out === messages) out = messages.slice();
      if (out[i] === m) out[i] = { ...m, content: m.content.slice() };
      out[i].content[j] = { ...p, result: { ...p.result, value } };
      saved += t.length - value.length;
    }
  }
  return { messages: out, saved };
}
