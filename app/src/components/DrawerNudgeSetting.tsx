import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';

import { readNudgeEnabled, resyncDrawerNudges, setNudgeEnabled } from '@/lib/drawerNudgeSync';
import { useNotificationPermission } from '@/lib/notifications';
import { fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 설정의 서랍 알림. 알림을 허용하지 않았으면 안내만 하고 권한을 묻지 않는다 */
export function DrawerNudgeSetting() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const permission = useNotificationPermission();
  const granted = permission === 'granted';
  const wasGranted = useRef<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    void readNudgeEnabled().then((on) => alive && setEnabled(on));
    return () => {
      alive = false;
    };
  }, []);

  // 이 화면을 보는 동안 권한이 바뀌면 다시 예약한다
  useEffect(() => {
    if (permission === null) return;
    if (wasGranted.current !== null && wasGranted.current !== granted) void resyncDrawerNudges();
    wasGranted.current = granted;
  }, [permission, granted]);

  if (enabled === null || permission === null) return null;
  const change = (on: boolean) => {
    setEnabled(on);
    void setNudgeEnabled(on);
  };
  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <Text style={styles.label}>서랍으로 내려가기 전 알림</Text>
        <Switch
          value={granted && enabled}
          disabled={!granted}
          onValueChange={change}
          trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
          accessibilityLabel="서랍으로 내려가기 전 알림"
        />
      </View>
      <Text style={styles.note}>
        {granted ? '목요일 저녁에 한 번, 일주일 안에 서랍으로 내려갈 곳을 모아 알려 드려요.' : '이 기기에서 Life Curation 알림을 허용하면 선택할 수 있어요.'}
      </Text>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: spacing.xs },
    row: { minHeight: size.minTouch, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    label: { flexShrink: 1, fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    note: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textTertiary },
  });
