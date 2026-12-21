// Minimal MCP Streamable HTTP JSON-RPC responder, compatible with the shape
// already accepted by Aru's MCP client in the StackChan bridge.
import { buildInstructions, buildTools } from './tools.mjs';

export const DEFAULT_PROTOCOL = '2025-11-25';
export const SUPPORTED_PROTOCOLS = new Set([DEFAULT_PROTOCOL, '2025-06-18', '2024-11-05']);

function result(id, value) {
  return { jsonrpc: '2.0', id, result: value };
}

function error(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function createMcpHandler({ engine, callTool, instructions }) {
  return async function handleOne(message) {
    const id = message?.id;
    if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return error(id ?? null, -32600, 'Invalid Request');
    }
    // Notifications get no JSON-RPC response.
    if (id === undefined) return null;
    if (message.method === 'initialize') {
      const requested = message.params?.protocolVersion;
      return result(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.has(requested) ? requested : DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'Coplay OG Companion', version: '0.1.0' },
        instructions,
      });
    }
    if (message.method === 'ping') return result(id, {});
    if (message.method === 'tools/list') {
      return result(id, { tools: buildTools() });
    }
    if (message.method === 'tools/call') {
      const name = message.params?.name;
      const args = message.params?.arguments ?? {};
      if (typeof name !== 'string') return error(id, -32602, '缺少工具名称');
      try {
        return result(id, await callTool(name, args));
      } catch (callError) {
        return result(id, {
          content: [{ type: 'text', text: String(callError?.message || callError || '工具执行失败') }],
          isError: true,
        });
      }
    }
    return error(id, -32601, 'Method not found');
  };
}

export function negotiatedProtocol(payload) {
  const list = Array.isArray(payload) ? payload : [payload];
  const requested = list.find(message => message?.method === 'initialize')?.params?.protocolVersion;
  return SUPPORTED_PROTOCOLS.has(requested) ? requested : DEFAULT_PROTOCOL;
}

export async function processMcpPayload(payload, contexts) {
  const messages = Array.isArray(payload) ? payload : [payload];
  const handleOne = contexts.handleOne || createMcpHandler(contexts);
  const responses = [];
  for (const message of messages) {
    const answer = await handleOne(message);
    if (answer) responses.push(answer);
  }
  return { responses: Array.isArray(payload) ? responses : (responses[0] ?? null), protocol: negotiatedProtocol(payload) };
}

export function buildDefaultInstructions(engine) {
  return buildInstructions(engine.settings.prompts);
}
