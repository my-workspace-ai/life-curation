import { useEffect } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { DeadlineBadge } from '@/components/DeadlineBadge';
import { FadingBookmark } from '@/components/FadingBookmark';
import { Thumbnail } from '@/components/Thumbnail';
import { PLATFORM_LABEL } from '@/lib/analyzeClient';
import { fadeStage } from '@/lib/fading';
import { deadlineBadge } from '@/lib/placeDeadline';
import type { ForgottenReminder } from '@/lib/forgottenReminder';
import { logReminderShown } from '@/lib/reminderEvents';
import { markReminderShown } from '@/lib/reminderLogStorage';
import { fontSize, fontWeight, lineHeight, reminderCard, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type Props = {
  reminder: ForgottenReminder;
  /** 장소(또는 게시물) 상세로 이동. 없으면 버튼을 숨긴다 */
  onOpenPlace?: () => void;
  /** 처음 그릴 때 노출 기록을 남길지 (기본 true). 미리보기 등에서는 false */
  recordShown?: boolean;
};

/**
 * "하나 저장하면, 잊은 하나가 돌아온다" 카드 (결과 화면 아래).
 * 저장해 둔 썸네일과 원본 영상 링크로 그 영상을 다시 떠올리게 한다. 영상 파일은 재호스팅하지 않는다.
 */
export function ForgottenReminderCard({ reminder, onOpenPlace, recordShown = true }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { candidate: c } = reminder.pick;
  const { copy } = reminder;

  useEffect(() => {
    if (!recordShown) return;
    void markReminderShown(c.placeId);
    // 관리자 지표(리마인드 → 방문)용 서버 기록. 같은 날 같은 장소는 서버가 한 번만 기록한다
    void logReminderShown(c.placeId, 'result');
  }, [recordShown, c.placeId]);

  const platform = c.platform ? PLATFORM_LABEL[c.platform] : null;
  const openVideo = () => {
    if (c.sourceUrl) Linking.openURL(c.sourceUrl).catch(() => console.log('[reminder] open failed'));
  };
  const deadline = c.endsOn ? { endsOn: c.endsOn, endsReason: c.endsReason } : null;
  // 행이 accessible 이라 안쪽 배지 라벨은 읽히지 않는다 → 행 라벨에 배지 내용을 붙인다
  const badge = deadlineBadge(deadline, new Date());
  const rowLabel = badge ? `${copy.a11yLabel}, ${badge.a11yLabel}` : copy.a11yLabel;

  return (
    <Card>
      <FadingBookmark stage={fadeStage({ savedAt: c.savedAt, visitedAt: c.visitedAt }, new Date())} />
      <View style={styles.row} accessible accessibilityLabel={rowLabel}>
        <Thumbnail uri={c.thumbnailUrl} label={`${c.placeName} 저장 영상 썸네일`} />
        <View style={styles.texts}>
          <Text style={styles.headline}>{copy.headline}</Text>
          <Text style={styles.memo}>{copy.memo}</Text>
          <DeadlineBadge deadline={deadline} />
        </View>
      </View>
      <View style={styles.actions}>
        {c.sourceUrl ? (
          <View style={styles.action}>
            {c.platform === 'naver_list' ? (
              <Button label="네이버 지도 리스트" variant="secondary" onPress={openVideo} accessibilityLabel={`${c.placeName}, 가져온 네이버 지도 리스트 열기`} />
            ) : (
              <Button
                label="영상 다시 보기"
                variant="secondary"
                onPress={openVideo}
                accessibilityLabel={platform ? `${platform}에서 ${c.placeName} 영상 다시 보기` : `${c.placeName} 영상 다시 보기`}
              />
            )}
          </View>
        ) : null}
        {onOpenPlace ? (
          <View style={styles.action}>
            <Button label="장소 보기" variant="secondary" onPress={onOpenPlace} accessibilityLabel={`${c.placeName} 장소 보기`} />
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', gap: spacing.md, paddingRight: spacing.lg },
    texts: { flex: 1, gap: spacing.xs },
    headline: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    memo: { fontSize: fontSize.caption, color: c.textSecondary, fontStyle: reminderCard.memoFontStyle },
    actions: { flexDirection: 'row', gap: spacing.sm },
    action: { flex: 1 },
  });
