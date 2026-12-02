import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Divider, FriendScreen, FriendSection, Muted } from '@/components/friends/FriendUi';
import { Message } from '@/components/Message';
import { describeFriendError, mondayLabel, type Candidate, type FriendError } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure } from '@/lib/haptics';
import { useForegroundFocus } from '@/lib/useForegroundFocus';
import { fontSize, fontWeight, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 비교할 내 장소 (/friends/places): 끄면 같은 이름의 가까운 저장까지 모든 친구와의 비교에서 빠진다 */
export default function FriendPlacesScreen() {
  return (
    <FriendScreen title="비교할 내 장소">
      <Places />
    </FriendScreen>
  );
}

/** 켜 둔 곳. 다시 켜서 월요일을 기다리는 곳도 켠 것으로 보여 준다 */
const isOn = (c: Candidate): boolean => !c.excluded || c.returnsAt !== null;

function Places() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [items, setItems] = useState<Candidate[] | null>(null);
  const [error, setError] = useState<FriendError | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    const r = await friendsApi.candidates();
    if (mine !== turn.current) return;
    setItems(r.ok ? r.value : null);
    setError(r.ok ? null : r.error);
  }, []);

  const leaveScreen = useCallback(() => {
    turn.current += 1;
  }, []);
  useForegroundFocus(load, leaveScreen);

  const toggle = async (c: Candidate) => {
    setBusyId(c.placeId);
    const r = await friendsApi.setExcluded(c.placeId, isOn(c));
    if (!r.ok) {
      const d = describeFriendError(r.error);
      alertFailure(d.title, d.message);
    }
    await load();
    setBusyId(null);
  };

  if (error) {
    const d = describeFriendError(error);
    return (
      <Message tone="error" title={d.title} body={d.message}>
        <Button label="다시 시도" variant="secondary" onPress={() => void load()} />
      </Message>
    );
  }
  if (!items) return <ActivityIndicator color={colors.accent} accessibilityLabel="비교할 장소 불러오는 중" />;
  return (
    <>
      <Muted>영상에서 찾은 곳만 비교해요. 직접 추가하거나 고친 곳은 비교하지 않아요. 끄면 서로의 화면에서 바로 사라지고, 다시 켜면 다음 월요일부터 보여요.</Muted>
      {items.length === 0 ? <Muted>비교할 수 있는 곳이 아직 없어요.</Muted> : null}
      {items.length > 0 ? (
        <FriendSection title={`비교하는 곳 ${items.filter(isOn).length}곳`}>
          {items.map((c, i) => (
            <View key={c.placeId} style={styles.item}>
              {i > 0 ? <Divider /> : null}
              <View style={styles.row}>
                <View style={styles.grow}>
                  <Text style={styles.name}>{c.placeName}</Text>
                  {c.detail ? <Text style={styles.meta}>{c.detail}</Text> : null}
                  {c.returnsAt && mondayLabel(c.returnsAt) ? <Text style={styles.meta}>{`${mondayLabel(c.returnsAt)}부터 다시 비교해요`}</Text> : null}
                </View>
                <Switch
                  value={isOn(c)}
                  disabled={busyId !== null}
                  onValueChange={() => void toggle(c)}
                  trackColor={{ true: colors.accent, false: colors.surfaceMuted }}
                  accessibilityLabel={`${c.placeName} 비교하기`}
                />
              </View>
            </View>
          ))}
        </FriendSection>
      ) : null}
    </>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    item: { gap: spacing.md },
    row: { minHeight: size.minTouch, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    grow: { flex: 1, gap: spacing.xs },
    name: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.textPrimary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
  });
