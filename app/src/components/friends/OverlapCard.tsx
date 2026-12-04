import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { LinkRow, Name, TextLink } from '@/components/friends/FriendUi';
import { Thumbnail } from '@/components/Thumbnail';
import { fontSize, fontWeight, lineHeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 둘 다 찜한 곳 하나: 사진, 이름, 한 줄 정보와 주 행동 하나. 나머지는 '더 보기'에 넣는다 */
export function OverlapCard({ name, badge, info, photo, action, links, more }: {
  name: string;
  badge: string | null;
  info: string | null;
  photo: string | null;
  /** 상태 한 줄과 주 버튼 */
  action: ReactNode;
  /** 더 보기 앞에 표시할 글자 버튼 */
  links: ReactNode;
  more: ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Thumbnail uri={photo} label={`${name} 영상 사진`} small />
        <View style={styles.grow}>
          {badge ? <Text style={styles.badge}>{badge}</Text> : null}
          <Name>{name}</Name>
          {info ? <Text style={styles.info} numberOfLines={2} lineBreakStrategyIOS="hangul-word">{info}</Text> : null}
        </View>
      </View>
      {action}
      <LinkRow>
        {links}
        <TextLink label={open ? '접기' : '더 보기'} accessibilityLabel={`${name}, ${open ? '접기' : '더 보기'}`} onPress={() => setOpen(!open)} />
      </LinkRow>
      {open ? <LinkRow>{more}</LinkRow> : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.lg, gap: spacing.sm },
    head: { flexDirection: 'row', gap: spacing.md },
    grow: { flex: 1, gap: spacing.xs },
    badge: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.accentText },
    info: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
  });
