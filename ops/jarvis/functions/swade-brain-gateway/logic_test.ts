import { completionResponse, fallbackBody, jarvisBlocker, maxTokens, toJarvisPrompt, upstreamPath } from './logic.ts';
const eq = (a: unknown, b: unknown, msg: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };

Deno.test('plain chat goes to Jarvis', () => eq(jarvisBlocker({ messages: [{ role: 'user', content: 'hi' }] }), null, 'plain'));
Deno.test('tools, structured output, images and tool turns stay on OpenAI', () => {
  eq(jarvisBlocker({ messages: [{ role: 'user', content: 'x' }], tools: [{}] }), 'tools', 'tools');
  eq(jarvisBlocker({ messages: [{ role: 'user', content: 'x' }], response_format: { type: 'json_schema' } }), 'structured_output', 'rf');
  eq(jarvisBlocker({ messages: [{ role: 'user', content: 'x' }], response_format: { type: 'text' } }), null, 'rf text ok');
  eq(jarvisBlocker({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }] }), 'media', 'media');
  eq(jarvisBlocker({ messages: [{ role: 'assistant', content: null, tool_calls: [{}] }] }), 'tools', 'tool_calls');
  eq(jarvisBlocker({ messages: [{ role: 'user', content: 'x'.repeat(12001) }] }), 'too_long', 'long');
  eq(jarvisBlocker({ messages: [] }), 'no_messages', 'empty');
});
Deno.test('prompt flattening keeps system and recent history', () => {
  const p = toJarvisPrompt([{ role: 'system', content: 'Be Swarvis.' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' },
    { role: 'user', content: [{ type: 'text', text: 'c' }] }]);
  eq(p.system, 'Be Swarvis.', 'system');
  eq(p.prompt, 'Conversation so far:\nUser: a\nAssistant: b\n\nUser: c', 'prompt');
  eq(toJarvisPrompt([{ role: 'user', content: 'solo' }]).prompt, 'solo', 'single');
});
Deno.test('max tokens clamp', () => { eq(maxTokens({ max_tokens: 99999 }), 4000, 'cap'); eq(maxTokens({}), 800, 'default'); eq(maxTokens({ max_completion_tokens: 50 }), 50, 'mct'); });
Deno.test('fallback renames max_tokens for gpt-5', () => {
  const b = fallbackBody({ model: 'jarvis-everyday', max_tokens: 80, messages: [] }, 'gpt-5.4-mini');
  eq([b.model, b.max_tokens, b.max_completion_tokens], ['gpt-5.4-mini', undefined, 80], 'gpt5');
  eq(fallbackBody({ max_tokens: 5 }, 'gpt-4o-mini').max_tokens, 5, 'gpt4 keeps');
});
Deno.test('paths', () => { eq(upstreamPath('/swade-brain-gateway/v1/chat/completions'), 'chat/completions', 'chat'); eq(upstreamPath('/x/v1/../etc'), null, 'dots'); eq(upstreamPath('/x/models'), null, 'nov1'); });
Deno.test('SSE shape', async () => {
  const t = await completionResponse({ stream: true, stream_options: { include_usage: true } }, 'hello', 'jarvis/prada/q').text();
  if (!t.includes('"content":"hello"') || !t.trim().endsWith('data: [DONE]') || !t.includes('"usage"')) throw new Error(t);
  const j = await completionResponse({}, 'hi', 'm').json();
  eq(j.choices[0].message.content, 'hi', 'json');
});
