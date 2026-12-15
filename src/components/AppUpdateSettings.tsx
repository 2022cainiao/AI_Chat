import Ionicons from '@expo/vector-icons/Ionicons';
import { applicationId, nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { checkForAppUpdate, parseAndroidVersionCode, type AppUpdateResult } from '../lib/app-updates';
import { fonts, themedStyles } from '../theme';

const installedCode = parseAndroidVersionCode(nativeBuildVersion);

export function AppUpdateSettings() {
  const { colors, styles } = useStyles();
  const [checking, setChecking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [result, setResult] = useState<AppUpdateResult | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  if (Platform.OS !== 'android' || applicationId !== 'com.cainiao.aichat' || installedCode === null) return null;
  const versionCode = installedCode;

  async function check() {
    if (request.current || opening) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setResult(null);
    setError('');
    try {
      const update = await checkForAppUpdate(versionCode, controller.signal);
      if (!controller.signal.aborted) setResult(update);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '检查更新失败，请重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  async function openDownload(url: string) {
    setOpening(true);
    setError('');
    try {
      await Linking.openURL(url);
    } catch {
      setError('无法打开下载链接，请确认设备有可用的浏览器后重试。');
    } finally {
      setOpening(false);
    }
  }

  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={styles.hint}>当前版本 {nativeApplicationVersion ?? versionCode}</Text>
        <Pressable
          accessibilityRole="button" accessibilityState={{ busy: checking, disabled: checking || opening }}
          disabled={checking || opening} onPress={check} style={styles.button}
        >
          {checking ? <ActivityIndicator size="small" color={colors.primary} /> : null}
          <Text style={styles.action}>{checking ? '正在检查…' : '检查更新'}</Text>
        </Pressable>
      </View>
      {result?.kind === 'no-release' ? <Text accessibilityLiveRegion="polite" style={styles.hint}>GitHub 暂未发布正式版本。</Text> : null}
      {result?.kind === 'current' ? <Text accessibilityLiveRegion="polite" style={styles.hint}>当前没有可用的更新。</Text> : null}
      {result?.kind === 'available' ? (
        <View style={styles.details}>
          <Text accessibilityLiveRegion="polite" style={styles.title}>发现新版本 {result.version}</Text>
          <Text style={styles.notes}>{result.notes || '该版本未附更新说明。'}</Text>
          <Text style={styles.hint}>下载后在浏览器中打开 APK，由 Android 确认安装。</Text>
          <Pressable
            accessibilityRole="button" accessibilityState={{ busy: opening, disabled: opening }}
            disabled={opening} onPress={() => openDownload(result.downloadUrl)} style={styles.button}
          >
            <Ionicons name="download-outline" size={18} color={colors.primary} />
            <Text style={styles.action}>{opening ? '正在打开…' : '在浏览器下载 APK'}</Text>
          </Pressable>
        </View>
      ) : null}
      {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  section: { marginTop: 12, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 15, backgroundColor: colors.surface, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  details: { gap: 8 },
  button: { minHeight: 44, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: colors.primarySoft, paddingHorizontal: 12, borderRadius: 12 },
  action: { flexShrink: 1, fontFamily: fonts.semibold, color: colors.primary, fontSize: 14 },
  title: { fontFamily: fonts.semibold, color: colors.text, fontSize: 15 },
  notes: { fontFamily: fonts.regular, color: colors.text, fontSize: 14, lineHeight: 21 },
  hint: { fontFamily: fonts.regular, color: colors.muted, fontSize: 13, lineHeight: 20 },
  error: { fontFamily: fonts.medium, color: colors.danger, fontSize: 13, lineHeight: 20 },
}));
