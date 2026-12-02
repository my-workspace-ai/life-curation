import { StyleSheet, Text } from 'react-native';
import Animated from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { fadeExiting, noticeEntering } from '@/components/Motion';
import { monthDayLabel } from '@/lib/placeDeadline';
import { fontSize, fontWeight, lineHeight, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 서랍 첫 안내. date = 처음 내려가는 날 'YYYY-MM-DD', dropped = 이미 서랍에 있는 곳 수 */
export function DrawerIntroCard({ date, dropped, onClose }: { date: string; dropped: number; onClose: () => void }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Animated.View entering={noticeEntering} exiting={fadeExiting}>
      <Card accessibilityRole="summary">
        <Text style={styles.title} accessibilityRole="header">
          안 간 곳은 서랍에 넣어 둘게요
        </Text>
        <Text style={styles.body}>
          {dropped > 0
            ? `저장하고 안 간 ${dropped}곳이 이미 서랍으로 내려갔어요. 지우지 않았으니 서랍에서 다시 꺼낼 수 있어요.`
            : `${monthDayLabel(date)}부터 오래된 곳이 하루에 최대 5곳씩 서랍으로 내려가요. 지우지 않으니 언제든 다시 꺼낼 수 있어요.`}
        </Text>
        <Text style={styles.body}>여행지처럼 천천히 갈 곳은 게시물 화면에서 ‘나중에 갈 곳’으로 표시하면 내려가지 않아요.</Text>
        <Button label="알겠어요" variant="secondary" onPress={onClose} accessibilityHint="서랍 안내를 닫아요" />
      </Card>
    </Animated.View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.bold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
  });
