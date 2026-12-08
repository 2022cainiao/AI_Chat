import assert from 'node:assert/strict';
import test from 'node:test';

import { checkForAppUpdate, parseAndroidVersionCode } from '../src/lib/app-updates';

const apk = {
  name: 'AI-Chat-android-10.apk',
  state: 'uploaded',
  browser_download_url: 'https://github.com/2022cainiao/AI_Chat/releases/download/v0.3.0/AI-Chat-android-10.apk',
};
const release = { tag_name: 'v0.3.0', draft: false, prerelease: false, assets: [apk], body: '修复更新流程。' };

test('checks the public release and compares Android build numbers numerically', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(release));
  const { signal } = new AbortController();

  assert.deepEqual(await checkForAppUpdate(9, signal), {
    kind: 'available', version: '0.3.0', notes: '修复更新流程。', downloadUrl: apk.browser_download_url,
  });
  assert.deepEqual(await checkForAppUpdate(10, signal), { kind: 'current' });
  assert.deepEqual(await checkForAppUpdate(11, signal), { kind: 'current' });
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/repos/2022cainiao/AI_Chat/releases/latest');
  assert.equal(options?.credentials, 'omit');
});

test('distinguishes an unpublished release from network and rate-limit failures', async (t) => {
  const { signal } = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  assert.deepEqual(await checkForAppUpdate(9, signal), { kind: 'no-release' });

  fetch.mock.mockImplementation(async () => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
  await assert.rejects(checkForAppUpdate(9, signal), /限制了查询次数/);

  fetch.mock.mockImplementation(async () => { throw new TypeError('Network request failed'); });
  await assert.rejects(checkForAppUpdate(9, signal), /无法连接 GitHub/);
});

test('rejects an ambiguous, incomplete or foreign APK before exposing a download', async (t) => {
  const { signal } = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...release, assets: [apk, apk] }));
  await assert.rejects(checkForAppUpdate(9, signal), /没有可识别的 Android 安装包/);

  fetch.mock.mockImplementation(async () => Response.json({ ...release, assets: [{ ...apk, state: 'starter' }] }));
  await assert.rejects(checkForAppUpdate(9, signal), /无效的 Android 安装包信息/);

  fetch.mock.mockImplementation(async () => Response.json({ ...release, assets: [{ ...apk, browser_download_url: 'https://example.com/release.apk' }] }));
  await assert.rejects(checkForAppUpdate(9, signal), /无效的 Android 安装包信息/);

  fetch.mock.mockImplementation(async () => Response.json({ ...release, prerelease: true }));
  await assert.rejects(checkForAppUpdate(9, signal), /无法识别的正式版本信息/);
});

test('a closed settings page cancels its pending update request', async (t) => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const pending = checkForAppUpdate(9, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fetch.mock.calls[0].arguments[1]?.signal?.aborted, true);
});

test('only positive Android version codes fit the release contract', () => {
  assert.equal(parseAndroidVersionCode('10'), 10);
  for (const value of [null, '', '0', '-1', '1.0', '1beta', '2147483648']) {
    assert.equal(parseAndroidVersionCode(value), null);
  }
});
