// 假的 ACP 服务（测试 src/core/acp.js 用）：一行一个 JSON-RPC。回答里带上进程号、模型、模式、权限有没有被拒，方便检查
let buf = '', id = 1000; const ses = {}; const wait = {};
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) on(JSON.parse(line)); } });
function on(m) {
  if (m.id != null && !m.method) { if (wait[m.id]) { wait[m.id](m); delete wait[m.id]; } return; }
  const p = m.params || {}, ok = result => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1 });
  if (m.method === 'session/new') { const sid = 's' + (++id); ses[sid] = { model: '', mode: '', cwd: p.cwd, mcp: p.mcpServers }; return ok({ sessionId: sid, modes: { availableModes: [{ id: 'plan' }, { id: 'auto' }] } }); }
  if (m.method === 'session/set_model') { ses[p.sessionId].model = p.modelId; return ok({}); }
  if (m.method === 'session/set_mode') { ses[p.sessionId].mode = p.modeId; return ok({}); }
  if (m.method === 'session/close') { delete ses[p.sessionId]; return ok({}); }
  if (m.method === 'session/prompt') {
    const s = ses[p.sessionId], text = p.prompt[0].text, rid = ++id;
    wait[rid] = r => {
      const said = { pid: process.pid, model: s.model, mode: s.mode, perm: r.result && r.result.outcome && r.result.outcome.outcome, mcp: s.mcp, cwd: s.cwd, open: Object.keys(ses).length, len: text.length, head: text.slice(0, 20) };
      const j = JSON.stringify(said);
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想想' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: j.slice(0, 10) } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: j.slice(10) } } } });
      ok({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 7, cachedReadTokens: 50 } });
    };
    return send({ jsonrpc: '2.0', id: rid, method: 'session/request_permission', params: { sessionId: p.sessionId, toolCall: { title: 'run_command' }, options: [] } });
  }
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
}
