import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ChoiceChips } from '@/components/ChoiceChips';
import { PressableScale } from '@/components/PressableScale';
import { dateRange, inRange, monthLabel, monthOf, monthWeeks, shiftMonth, spokenDate, startMonth, WEEKDAYS, type DateRange } from '@/lib/calendar';
import { hourChoices, minuteChoices, pickHour, pickMinute } from '@/lib/planTime';
import { dateChoices } from '@/lib/polls';
import { courseMap, fontSize, fontWeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 날짜 칩. 가까운 날은 한 번에 고르고 '다른 날'은 칩 아래에 달력을 연다. onPickTime 을 주면 날짜를 고른 뒤 시간도 고를 수 있다 */
export function DateChips({ title, date, max = null, disabled = false, suggest = false, time = null, onPick, onPickTime }: {
  title: string;
  date: string | null;
  /** 고를 수 있는 마지막 날 (plan_date_max). 없으면 90일 뒤 */
  max?: string | null;
  disabled?: boolean;
  /** 다가오는 토요일을 칩으로 제안한다 */
  suggest?: boolean;
  time?: string | null;
  onPick: (date: string | null) => void;
  onPickTime?: (time: string | null) => void;
}) {
  const choices = useMemo(() => dateChoices(date, undefined, max, suggest), [date, max, suggest]);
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
      {onPickTime && date !== null ? <TimeChips time={time} disabled={disabled} onPick={onPickTime} /> : null}
    </View>
  );
}

/** 시간은 선택이다. 시를 고르면 그 아래에서 정각과 30분을 고른다 */
function TimeChips({ time, disabled, onPick }: { time: string | null; disabled: boolean; onPick: (time: string | null) => void }) {
  const styles = useThemedStyles(makeStyles);
  const [open, setOpen] = useState(false);
  const hours = useMemo(() => hourChoices(time), [time]);
  const label = time === null ? '시간 정하기' : `${time} 시간 바꾸기`;
  return (
    <View style={{ gap: spacing.sm }}>
      <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open, disabled }} disabled={disabled} onPress={() => setOpen(!open)} style={styles.time}>
        <Text style={styles.timeText}>{open ? '시간 접기' : time === null ? '시간 정하기 (선택)' : `${time} · 시간 바꾸기`}</Text>
      </PressableScale>
      {open ? (
        <ChoiceChips
          title="몇 시에 만날까요?"
          choices={[{ value: '', label: '정하지 않음', accessibilityLabel: '시간 정하지 않음' }, ...hours.map((h) => ({ ...h, accessibilityLabel: h.label }))]}
          selected={new Set([time === null ? '' : time.slice(0, 2)])}
          disabled={disabled}
          onToggle={(v) => onPick(v === '' ? null : pickHour(time, v))}
        />
      ) : null}
      {open && time !== null ? (
        <ChoiceChips
          title="몇 분에 만날까요?"
          choices={minuteChoices(time).map((m) => ({ ...m, accessibilityLabel: `${Number(time.slice(0, 2))}시 ${m.label}` }))}
          selected={new Set([time.slice(3)])}
          disabled={disabled}
          onToggle={(v) => onPick(pickMinute(time, v))}
        />
      ) : null}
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
    time: { minHeight: size.minTouch, alignSelf: 'flex-start', justifyContent: 'center' },
    timeText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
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
