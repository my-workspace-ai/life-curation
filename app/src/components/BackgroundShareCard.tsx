import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { backgroundShareCopy, type BackgroundShareStatus } from '@/lib/backgroundShare';
import { useBackgroundShareStatus } from '@/lib/notifications';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * "공유하면 앱을 열지 않고 저장" 안내 (iOS).
 * - 설정 탭: 지금 상태를 늘 보여 준다 (`show` 기본값)
 * - 분석 결과 화면: 로그인했는데 알림이 꺼져 있을 때만 (`show={['needs-permission', 'denied']}`). 앱을 열어 저장한 바로 그 순간에 권한을 묻는다
 */
export function BackgroundShareCard({
  show = ['ready', 'needs-login', 'needs-permission', 'denied'],
  framed = false,
}: {
  show?: BackgroundShareStatus[];
  /** 카드 테두리로 감싼다 (설정 탭처럼 이미 카드 안이면 false) */
  framed?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const { status, enable } = useBackgroundShareStatus();
  if (!status || !show.includes(status)) return null;
  const copy = backgroundShareCopy(status);
  if (!copy) return null;
  const content = (
    <View style={styles.wrap} accessibilityRole="summary">
      <Text style={styles.title}>{copy.title}</Text>
      <Text style={styles.body}>{copy.body}</Text>
      {copy.action ? (
        <Button
          label={copy.action}
          variant={status === 'needs-permission' ? 'primary' : 'secondary'}
          onPress={() => void enable()}
          accessibilityHint={status === 'denied' ? '설정 앱의 Life Curation 화면을 열어요' : '알림 허용 여부를 물어봐요'}
        />
      ) : null}
    </View>
  );
  return framed ? <Card>{content}</Card> : content;
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: spacing.sm },
    title: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
