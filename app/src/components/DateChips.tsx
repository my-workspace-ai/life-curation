import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ChoiceChips } from '@/components/ChoiceChips';
import { PressableScale } from '@/components/PressableScale';
import { dateRange, inRange, monthLabel, monthOf, monthWeeks, shiftMonth, spokenDate, startMonth, WEEKDAYS, type DateRange } from '@/lib/calendar';
import { dateChoices } from '@/lib/polls';
import { courseMap, fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 날짜 칩. 가까운 날은 한 번에 고르고 '다른 날'은 그 자리에 달력을 연다 */
export function DateChips({ title, date, max = null, disabled = false, onPick }: {
  title: string;
  date: string | null;
  /** 고를 수 있는 마지막 날 (plan_date_max). 없으면 90일 뒤 */
  max?: string | null;
  disabled?: boolean;
  onPick: (date: string | null) => void;
}) {
  const choices = useMemo(() => dateChoices(date, undefined, max), [date, max]);
  const range = dateRange(max);
  const [open, setOpen] = useState(false);
  const pick = (value: string | null) => {
    setOpen(false);
    onPick(value);
  };
  return (
    <View style={{ gap: spacing.sm }}>
      <ChoiceChips
        title={title}
        choices={choices}
        selected={new Set([date ?? ''])}
        disabled={disabled}
        onToggle={(v) => pick(v === '' ? null : v)}
        more={range ? { label: '다른 날', accessibilityLabel: `${title} 다른 날 고르기`, expanded: open, onPress: () => setOpen(!open) } : undefined}
      />
      {open && range ? <Month selected={date} range={range} disabled={disabled} onPick={pick} /> : null}
    </View>
  );
}

function Month({ selected, range, disabled, onPick }: { selected: string | null; range: DateRange; disabled: boolean; onPick: (date: string) => void }) {
  const styles = useThemedStyles(makeStyles);
  const [month, setMonth] = useState(() => startMonth(selected, range));
  const arrow = (by: -1 | 1) => {
    const to = shiftMonth(month, by);
    const off = disabled || (by < 0 ? to < monthOf(range.min) : to > monthOf(range.max));
    return (
      <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${by < 0 ? '이전 달' : '다음 달'}, ${monthLabel(to)}`} accessibilityState={{ disabled: off }} disabled={off} onPress={() => setMonth(to)} style={styles.arrow}>
        <Text style={[styles.arrowText, off && styles.off]}>{by < 0 ? '‹' : '›'}</Text>
      </PressableScale>
    );
  };
  return (
    <View style={styles.box}>
      <View style={styles.week}>
        {arrow(-1)}
        <Text style={styles.month} accessibilityRole="header" accessibilityLiveRegion="polite">{monthLabel(month)}</Text>
        {arrow(1)}
      </View>
      <View style={styles.week} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {WEEKDAYS.map((w) => <Text key={w} maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={styles.weekday}>{w}</Text>)}
      </View>
      {monthWeeks(month).map((week, i) => (
        <View key={i} style={styles.week}>
          {week.map((d, n) => {
            if (d === null) return <View key={n} style={styles.cell} />;
            const on = d === selected;
            const off = disabled || !inRange(d, range);
            return (
              <View key={n} style={styles.cell}>
                <PressableScale feedback="chip" accessibilityRole="button" accessibilityLabel={spokenDate(d)} accessibilityState={{ selected: on, disabled: off }} disabled={off} onPress={() => onPick(d)} style={[styles.day, on && styles.dayOn]}>
                  <Text maxFontSizeMultiplier={courseMap.badgeMaxFontScale} style={[styles.dayText, off && styles.off, on && styles.dayTextOn]}>{Number(d.slice(8))}</Text>
                </PressableScale>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: spacing.sm },
    week: { flexDirection: 'row', alignItems: 'center' },
    arrow: { minWidth: size.minTouch, minHeight: size.minTouch, alignItems: 'center', justifyContent: 'center' },
    arrowText: { fontSize: fontSize.title, color: c.accentText },
    month: { flex: 1, textAlign: 'center', fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    weekday: { flex: 1, textAlign: 'center', fontSize: fontSize.caption, color: c.textTertiary },
    cell: { flex: 1 },
    day: { minHeight: size.minTouch, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
    dayOn: { backgroundColor: c.accentMuted },
    dayText: { fontSize: fontSize.body, color: c.textPrimary },
    dayTextOn: { color: c.accentOnMuted, fontWeight: fontWeight.semibold },
    off: { color: c.border },
  });
