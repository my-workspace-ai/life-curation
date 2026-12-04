import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { LinkRow, TextLink } from '@/components/friends/FriendUi';
import { SLOT_LABEL, type CourseSlot } from '@/lib/course';
import { legLabel } from '@/lib/courseMap';
import { addStop, canSwap, DRAFT_TRANSPORT, dropStop, openSlots, swapStop, type CourseDraft } from '@/lib/pollCourse';
import { fontSize, fontWeight, lineHeight, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

const LARGE_TEXT = 1.3;

/** 정한 곳이 든 코스 초안. 정한 곳은 뺄 수 없고 나머지 칸은 빼거나 다른 곳으로 바꾼다. 빈 칸은 후보가 있을 때 추가한다 */
export function CourseDraftList({ draft, disabled, onChange }: { draft: CourseDraft; disabled: boolean; onChange: (next: CourseDraft) => void }) {
  const styles = useThemedStyles(makeStyles);
  // 글자가 크면 버튼을 다음 줄에 둔다
  const large = useWindowDimensions().fontScale > LARGE_TEXT;
  return (
    <View style={styles.list}>
      {draft.stops.map((s, i) => {
        const pinned = s.slot === draft.pinned;
        const meta = [SLOT_LABEL[s.slot], pinned ? '같이 정한 곳' : s.source === 'saved' ? '저장한 곳' : '근처 추천', legLabel(s.leg_distance_m, draft.transport ?? DRAFT_TRANSPORT)].filter(Boolean).join(' · ');
        return (
          <View key={s.slot} style={[styles.stop, large && styles.stacked]}>
            <View style={large ? null : styles.info}>
              <Text style={styles.meta}>{meta}</Text>
              <Text style={styles.name} lineBreakStrategyIOS="hangul-word">{`${i + 1}. ${s.place_name}`}</Text>
            </View>
            <DraftStopLinks draft={draft} slot={s.slot} disabled={disabled} onChange={onChange} />
          </View>
        );
      })}
      <DraftAddLinks draft={draft} disabled={disabled} onChange={onChange} />
    </View>
  );
}

interface EditProps {
  draft: CourseDraft;
  disabled: boolean;
  onChange: (next: CourseDraft) => void;
}

/** 한 칸의 바꾸기와 빼기. 정한 곳과 하나 남은 칸은 뺄 수 없다 */
export function DraftStopLinks({ draft, slot, disabled, onChange }: EditProps & { slot: CourseSlot }) {
  const name = draft.stops.find((s) => s.slot === slot)?.place_name;
  const swap = canSwap(draft, slot);
  const drop = slot !== draft.pinned && draft.stops.length > 1;
  if (name === undefined || (!swap && !drop)) return null;
  return (
    <LinkRow>
      {swap ? <TextLink label="바꾸기" accessibilityLabel={`${name}, 다른 곳으로 바꾸기`} disabled={disabled} onPress={() => onChange(swapStop(draft, slot))} /> : null}
      {drop ? <TextLink label="빼기" accessibilityLabel={`${name} 빼기`} disabled={disabled} onPress={() => onChange(dropStop(draft, slot))} /> : null}
    </LinkRow>
  );
}

/** 빈 칸 추가 */
export function DraftAddLinks({ draft, disabled, onChange }: EditProps) {
  const open = openSlots(draft);
  if (open.length === 0) return null;
  return (
    <LinkRow>
      {open.map((slot) => (
        <TextLink key={slot} label={`${SLOT_LABEL[slot]} 추가`} accessibilityLabel={`${SLOT_LABEL[slot]} 칸 추가하기`} disabled={disabled} onPress={() => onChange(addStop(draft, slot))} />
      ))}
    </LinkRow>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    list: { gap: spacing.md },
    stop: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: spacing.md },
    stacked: { flexDirection: 'column', alignItems: 'flex-start' },
    info: { flex: 1 },
    meta: { fontSize: fontSize.caption, lineHeight: lineHeight.body, color: c.textSecondary },
    name: { fontSize: fontSize.bodyLarge, lineHeight: lineHeight.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
  });
