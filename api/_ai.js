// One door to the Claude Messages API for "fill this form" calls (Mail reader, WhatsApp sorting, quotation OCR).
// Some models refuse a forced tool_choice ({type:'tool'} / {type:'any'}) with HTTP 400. When that happens the call is
// repeated with tool_choice 'auto' plus a plain instruction to answer through the tool, and that model is remembered so
// later calls skip the failing first try. If the reply still comes back as text, a JSON object in it is used instead.
const noForce = new Set();

function asToolUse(d, toolName) {
  if ((d.content || []).some(c => c.type === 'tool_use')) return d;
  const text = (d.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { d.content = [...(d.content || []), { type: 'tool_use', name: toolName, input: JSON.parse(m[0]) }]; } catch { /* not JSON */ } }
  return d;
}

// body: a normal Messages API body that includes tools + tool_choice {type:'tool', name}. Returns { r, d } like fetch + json.
export async function claudeMessages(key, body, timeoutMs = 60000) {
  const toolName = body.tool_choice?.name || body.tools?.[0]?.name;
  const send = async b => {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify(b)
    });
    return { r, d: await r.json().catch(() => ({})) };
  };
  const relaxed = () => ({
    ...body, tool_choice: { type: 'auto' },
    system: `${body.system || ''}\n\nAlways answer by calling the ${toolName} tool exactly once, with every field you can fill. Do not answer in plain text.`.trim()
  });
  if (!noForce.has(body.model)) {
    const first = await send(body);
    const msg = String(first.d?.error?.message || '');
    if (!(first.r.status === 400 && /tool_choice/i.test(msg))) { if (first.r.ok) asToolUse(first.d, toolName); return first; }
    noForce.add(body.model);
  }
  const second = await send(relaxed());
  if (second.r.ok) asToolUse(second.d, toolName);
  return second;
}
