const repository = '2022cainiao/AI_Chat';
const releasesUrl = `https://github.com/${repository}/releases`;
const latestReleaseUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const apkNamePattern = /^AI-Chat-android-([1-9]\d*)\.apk$/;

export type AppUpdateResult =
  | { kind: 'no-release' | 'current' }
  | { kind: 'available'; version: string; notes: string; downloadUrl: string };

export function parseAndroidVersionCode(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const code = Number(value);
  return code <= 2_147_483_647 ? code : null;
}

export async function checkForAppUpdate(installedCode: number, signal: AbortSignal): Promise<AppUpdateResult> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel);
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    cancel();
  }, 12_000);

  try {
    let response: Response;
    try {
      response = await fetch(latestReleaseUrl, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
        signal: controller.signal,
      });
    } catch {
      throw new Error('无法连接 GitHub，请检查网络后重试。');
    }

    if (response.status === 404) return { kind: 'no-release' };
    if (response.status === 429 || (response.status === 403 && (
      response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')
    ))) {
      throw new Error('GitHub 暂时限制了查询次数，请稍后重试。');
    }
    if (!response.ok) throw new Error(`GitHub 暂时无法返回版本信息（${response.status}），请稍后重试。`);

    const release: unknown = await response.json().catch(() => null);
    controller.signal.throwIfAborted();
    return readAndroidRelease(release, installedCode);
  } catch (error) {
    signal.throwIfAborted();
    if (timedOut) throw new Error('检查更新超时，请重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

function readAndroidRelease(release: unknown, installedCode: number): AppUpdateResult {
  if (!release || typeof release !== 'object') throw new Error('GitHub 返回了无法识别的发布信息。');
  const { tag_name: tag, draft, prerelease, assets, body } = release as Record<string, unknown>;
  if (typeof tag !== 'string' || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)
    || draft !== false || prerelease !== false || !Array.isArray(assets)) {
    throw new Error('GitHub 返回了无法识别的正式版本信息。');
  }

  const apks = assets.filter((asset) => typeof asset?.name === 'string' && apkNamePattern.test(asset.name));
  if (apks.length !== 1) throw new Error('这个版本没有可识别的 Android 安装包。');
  const apk = apks[0];
  const code = parseAndroidVersionCode(apkNamePattern.exec(apk.name)?.[1] ?? null);
  const downloadUrl = `${releasesUrl}/download/${tag}/${apk.name}`;
  if (code === null || apk.state !== 'uploaded' || apk.browser_download_url !== downloadUrl) {
    throw new Error('GitHub 返回了无效的 Android 安装包信息。');
  }

  if (code <= installedCode) return { kind: 'current' };
  return { kind: 'available', version: tag.slice(1), notes: typeof body === 'string' ? body.trim() : '', downloadUrl };
}
