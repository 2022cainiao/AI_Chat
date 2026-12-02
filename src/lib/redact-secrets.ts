export function redactSecrets(value: string): string {
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏密钥]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
    .replace(/((?:api\s*key|密钥|访问令牌)\s*[:：=]\s*)[^\s,;，；]{8,}/gi, '$1[已隐藏]');
}
