import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { summarizeUsage, usageForPeriod } from '../lib/api-usage';
import type { DailyUsage, UsagePeriod } from '../lib/api-usage';
import { PROVIDER_NAMES } from '../lib/providers';
import { loadApiUsage } from '../services/storage';
import { fonts, themedStyles } from '../theme';

const periods: UsagePeriod[] = ['今天', '本月', '近 90 天'];

export function ApiUsagePanel({ busy }: { busy: boolean }) {
  const { colors, styles } = useStyles();
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState<UsagePeriod>('本月');
  const [history, setHistory] = useState<DailyUsage[]>();
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const rows = useMemo(() => summarizeUsage(history ?? [], period), [history, period]);
  const daily = useMemo(() => expanded
    ? usageForPeriod(history ?? [], period).filter((row) => `${row.provider}/${row.model}` === expanded)
      .sort((a, b) => b.day.localeCompare(a.day))
    : [], [history, period, expanded]);
  const total = rows.reduce((sum, row) => sum + row.input + row.output, 0);
  const unknown = rows.reduce((sum, row) => sum + row.responses - row.reported, 0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    void loadApiUsage().then((data) => {
      if (active) setHistory(data);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [open, busy]);

  return (
    <View style={styles.panel}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.header} onPress={() => setOpen(!open)}>
        <Ionicons name="stats-chart-outline" size={20} color={colors.primary} />
        <Text style={styles.title}>模型用量</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
      </Pressable>
      {open ? <View style={styles.content}>
        <View style={styles.periods}>
          {periods.map((value) => (
            <Pressable accessibilityRole="radio" aria-checked={value === period} key={value} onPress={() => setPeriod(value)}
              style={[styles.tab, value === period && styles.selected]}>
              <Text style={styles.label}>{value}</Text>
            </Pressable>
          ))}
        </View>
        {failed ? <Text accessibilityRole="alert" style={styles.detail}>读取失败，请收起后重试。</Text>
          : !history ? <ActivityIndicator color={colors.primary} />
            : !rows.length ? <Text style={styles.detail}>这个时段还没有模型调用记录。</Text> : <>
              <Text style={styles.total}>{rows.some((row) => row.reported) ? `${total.toLocaleString()} Token` : '用量未返回'}</Text>
              {unknown ? <Text style={styles.detail}>{unknown} 次响应缺少用量，合计只含已返回的 Token。</Text> : null}
              {rows.map((row) => {
                const id = `${row.provider}/${row.model}`;
                const showDays = expanded === id;
                return (
                  <View key={id} style={styles.model}>
                    <Pressable accessibilityRole="button" accessibilityState={{ expanded: showDays }}
                      style={styles.header} onPress={() => setExpanded(showDays ? undefined : id)}>
                      <View style={styles.modelSummary}>
                        <Text style={styles.label}>{row.model}</Text>
                        <Text style={styles.detail}>{PROVIDER_NAMES[row.provider]} · {row.responses} 次响应 · {row.reported
                          ? `输入 ${row.input.toLocaleString()} / 输出 ${row.output.toLocaleString()}` : '用量未返回'}</Text>
                      </View>
                      <Ionicons name={showDays ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} />
                    </Pressable>
                    {showDays ? daily.map((item) => (
                      <Text key={item.day} style={styles.detail}>{item.day} · {item.reported
                        ? `输入 ${item.input.toLocaleString()} / 输出 ${item.output.toLocaleString()}` : '用量未返回'}
                        {item.reported < item.responses ? ` · 缺 ${item.responses - item.reported} 次` : ''}</Text>
                    )) : null}
                  </View>
                );
              })}
            </>}
        <Text style={styles.detail}>本机按天保留近 90 天的统计，包含聊天、联网模型、记忆整理和连接测试。Exa 次数单独计算。</Text>
      </View> : null}
    </View>
  );
}

const useStyles = themedStyles((colors) => StyleSheet.create({
  panel: { marginTop: 12, paddingHorizontal: 14, backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  header: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  content: { paddingBottom: 14, gap: 10 },
  periods: { flexDirection: 'row', gap: 6 },
  tab: { flex: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  selected: { backgroundColor: colors.primarySoft },
  total: { color: colors.primary, fontFamily: fonts.semibold, fontSize: 21 },
  label: { fontFamily: fonts.medium, fontSize: 14, color: colors.text },
  detail: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, lineHeight: 19 },
  model: { paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, gap: 4 },
  modelSummary: { flex: 1, gap: 4 },
}));
