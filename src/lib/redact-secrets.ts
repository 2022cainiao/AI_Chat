export function redactSecrets(value: string, keys: readonly string[] = []): string {
  const hidden = keys.reduce((text, key) => key ? text.replaceAll(key, '[已隐藏]') : text, value);
  return hidden
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏密钥]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
    .replace(/((?:api\s*key|密钥|访问令牌)\s*[:：=]\s*)[^\s,;，；]{8,}/gi, '$1[已隐藏]');
}
