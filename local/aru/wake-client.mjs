// Sends a short message into an existing Aru conversation through a Host
// wake-bridge trigger. The protocol here follows the sender bundle v2 already
// used by the owner's StackChan tests: AES-256-GCM, no token in the body.
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';

export function validateSenderBundle(bundle) {
  const validUrl = typeof bundle?.submitURL === 'string'
    && /^https?:\/\//i.test(bundle.submitURL);
  const key = typeof bundle?.encryptionKey === 'string'
    ? Buffer.from(bundle.encryptionKey, 'base64')
    : Buffer.alloc(0);
  if (bundle?.schema !== 'aru.wake-bridge.sender-bundle.v2'
    || typeof bundle.triggerId !== 'string' || !bundle.triggerId
    || !validUrl
    || typeof bundle.submitToken !== 'string' || !bundle.submitToken
    || key.length !== 32) {
    throw new Error('Aru 发送凭据无效，请在 Host 触发器中重新复制');
  }
  return bundle;
}

export function parseSenderBundle(value) {
  let bundle;
  try {
    bundle = typeof value === 'string' ? JSON.parse(value.trim()) : value;
  } catch {
    throw new Error('Aru 发送凭据不是有效的 JSON');
  }
  return validateSenderBundle(bundle);
}

export function sealWakeEvent(bundle, content, options = {}) {
  validateSenderBundle(bundle);
  if (typeof content !== 'string' || !content.trim()) throw new Error('不能发送空消息');
  const eventId = options.eventId || randomUUID();
  const nonce = options.nonce || randomBytes(12);
  if (!Buffer.isBuffer(nonce) || nonce.length !== 12) throw new Error('加密随机数长度无效');
  const payload = Buffer.from(JSON.stringify({
    schema: 'aru.wake-bridge.payload.v2',
    eventId,
    triggerId: bundle.triggerId,
    content,
  }), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(bundle.encryptionKey, 'base64'), nonce);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    schema: 'aru.wake-bridge.sealed-event.v1',
    eventId,
    sealedPayload: Buffer.concat([nonce, ciphertext, tag]).toString('base64'),
  };
}

export async function submitWakeMessage(bundle, content, options = {}) {
  const envelope = sealWakeEvent(bundle, content, options);
  let response;
  try {
    response = await (options.fetchImpl || fetch)(bundle.submitURL, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bundle.submitToken, 'content-type': 'application/json' },
      body: JSON.stringify(envelope),
      redirect: 'error',
      signal: options.signal || AbortSignal.timeout(20_000),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('Aru Host 没有及时回应');
    throw new Error('连不上 Aru Host 的触发器');
  }
  if (!response.ok) throw new Error('Aru Host 拒绝提交（HTTP ' + response.status + '）');
  return { eventId: envelope.eventId, accepted: true };
}

export function createAruWakeTransport(bundle, options = {}) {
  validateSenderBundle(bundle);
  return async function sendWake(content) {
    return submitWakeMessage(bundle, content, options);
  };
}
