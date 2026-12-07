/**
 * 관리자 "한도" 탭: 호출 한도 값 조회와 변경(app_settings), 지금 사용량, 변경 이력, HikerAPI 남은 호출.
 * 바꾼 값은 Edge Function이 60초 캐시로 읽으므로 최대 1분 뒤 적용된다 (docs/product/admin.md 3절).
 */
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Text, TextInput, View } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { LoadGate, Note, Row, Section, makeAdminStyles, useAdminLoad } from '@/components/admin/AdminParts';
import { COST_RATES, formatInt } from '@/lib/adminCost';
import { formatMonthDay } from '@/lib/adminData';
import { loadHikerBalance, loadSettingHistory, loadSettings, saveSetting } from '@/lib/adminInsightsApi';
import {
  SETTING_META,
  estimateHikerFreeLeft,
  historyChangeText,
  parseSettingInput,
  type AdminSetting,
  type SettingHistoryItem,
} from '@/lib/adminSettings';
import { alertFailure } from '@/lib/haptics';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/** 켜고 끄는 설정 값 표시 */
function onOff(v: number): string {
  return v === 1 ? '켜짐' : '꺼짐';
}

export function LimitsTab({ refreshKey, hikerCallsAllTime, onChanged }: { refreshKey: number; hikerCallsAllTime: number | null; onChanged: () => void }) {
  const settings = useAdminLoad(loadSettings, refreshKey);
  const history = useAdminLoad(loadSettingHistory, refreshKey);
  // 저장 뒤: refreshKey를 올려 이 탭(설정·이력)과 상단 경고를 함께 다시 읽는다
  const reloadAll = useCallback(async () => onChanged(), [onChanged]);

  return (
    <>
      <HikerCard refreshKey={refreshKey} hikerCallsAllTime={hikerCallsAllTime} />
      <LoadGate data={settings.data} error={settings.error} title="한도 설정을 불러오지 못했어요">
        {(list) => <SettingsList list={list} onSaved={reloadAll} />}
      </LoadGate>
      {history.data && history.data.length > 0 ? <HistoryCard items={history.data} /> : null}
    </>
  );
}

function SettingsList({ list, onSaved }: { list: AdminSetting[]; onSaved: () => Promise<void> }) {
  const groups = [...new Set(list.map((s) => SETTING_META[s.key].group))];
  return (
    <>
      {groups.map((g) => (
        <Section key={g} title={g}>
          {list
            .filter((s) => SETTING_META[s.key].group === g)
            .map((s) => (
              <SettingRow key={`${s.key}:${s.effective}`} s={s} onSaved={onSaved} />
            ))}
        </Section>
      ))}
      <Note>
        바꾼 값은 1분 안에 서버 함수에 적용돼요. 범위 밖 값(0 등)은 저장하지 않아요. 사용량은 오늘(시간 한도는 이번 시간) 기준이고,
        IP·회원 한도는 가장 많이 쓴 한 명의 값이에요.
        영상 분석 한도는 여기서 바꾼 값을 먼저 적용하고, 기본값 상태일 때 서버 환경변수가 있으면 화면에 보이지 않는 그 값을 적용해요.
      </Note>
    </>
  );
}

function SettingRow({ s, onSaved }: { s: AdminSetting; onSaved: () => Promise<void> }) {
  const styles = useThemedStyles(makeAdminStyles);
  const { colors } = useTheme();
  const meta = SETTING_META[s.key];
  const [text, setText] = useState(String(s.effective));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = text.trim() !== String(s.effective);
  const isSwitch = s.key.endsWith('.enabled');
  // 확인 문구용 이름 (라벨 뒤의 "(1 켜짐, 0 꺼짐)" 안내는 뺀다)
  const switchName = meta.label.replace(/\s*\(.*\)\s*$/, '');

  const save = async (value: number | null) => {
    setBusy(true);
    const r = await saveSetting(s.key, value);
    setBusy(false);
    if (!r.ok) {
      alertFailure('한도를 바꾸지 못했어요', r.message);
      return;
    }
    setError(null);
    await onSaved();
  };

  const onSave = () => {
    const parsed = parseSettingInput(s.key, text);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setError(null);
    if (isSwitch) {
      Alert.alert(parsed.value === 1 ? '켤까요?' : '끌까요?', `${switchName} · 1분 안에 적용돼요.`, [
        { text: '취소', style: 'cancel' },
        { text: parsed.value === 1 ? '켜기' : '끄기', onPress: () => void save(parsed.value) },
      ]);
      return;
    }
    Alert.alert(`${meta.label}을 ${formatInt(parsed.value)}${meta.unit}로 바꿀까요?`, `지금 값 ${formatInt(s.effective)} · 1분 안에 적용돼요.`, [
      { text: '취소', style: 'cancel' },
      { text: '바꾸기', onPress: () => void save(parsed.value) },
    ]);
  };

  const onReset = () => {
    if (isSwitch) {
      Alert.alert('기본값으로 되돌릴까요?', `${switchName} · 기본값 ${onOff(s.defaultValue)}`, [
        { text: '취소', style: 'cancel' },
        { text: '되돌리기', onPress: () => void save(null) },
      ]);
      return;
    }
    Alert.alert(`${meta.label}을 기본값으로 되돌릴까요?`, `기본값 ${formatInt(s.defaultValue)}${meta.unit}`, [
      { text: '취소', style: 'cancel' },
      { text: '되돌리기', onPress: () => void save(null) },
    ]);
  };

  // 켜고 끄는 키(.enabled)는 한도가 아니라 사용량을 보이지 않는다
  const used = s.usedScope === 'global' ? `지금 ${formatInt(s.usedNow)}` : `가장 많이 쓴 한 명 ${formatInt(s.usedNow)}`;
  const sub = (isSwitch
    ? [`지금 ${onOff(s.effective)}`, s.value === null ? '기본값' : `기본 ${onOff(s.defaultValue)}`]
    : [`${used} / ${formatInt(s.effective)}`, s.value === null ? '기본값' : `기본 ${formatInt(s.defaultValue)}`, `${s.min}~${s.max}`]
  )
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle}>{meta.label}</Text>
        <Text style={styles.rowSub}>{sub}</Text>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {s.value !== null && !busy ? (
          <PressableScale feedback="link" accessibilityRole="button" onPress={onReset} hitSlop={8}>
            <Text style={styles.linkText}>기본값으로</Text>
          </PressableScale>
        ) : null}
      </View>
      <View style={styles.inline}>
        <TextInput
          value={text}
          onChangeText={setText}
          keyboardType="number-pad"
          accessibilityLabel={`${meta.label} (${meta.unit})`}
          style={styles.input}
          maxLength={5}
          editable={!busy}
        />
        {busy ? (
          <ActivityIndicator color={colors.accent} accessibilityLabel="저장 중" />
        ) : (
          <PressableScale feedback="link"
            accessibilityRole="button"
            accessibilityState={{ disabled: !dirty }}
            disabled={!dirty}
            onPress={onSave}
            hitSlop={8}
          >
            <Text style={[styles.linkText, !dirty && styles.rowSub]}>저장</Text>
          </PressableScale>
        )}
      </View>
    </View>
  );
}

function HistoryCard({ items }: { items: SettingHistoryItem[] }) {
  return (
    <Section title="변경 이력" tag={`최근 ${items.length}건`}>
      {items.map((h, i) => (
        <Row
          key={`${h.key}-${h.changedAt ?? i}`}
          title={SETTING_META[h.key].label}
          sub={[formatMonthDay(h.changedAt), h.changedBy].filter(Boolean).join(' · ')}
          value={historyChangeText(h)}
        />
      ))}
    </Section>
  );
}

function HikerCard({ refreshKey, hikerCallsAllTime }: { refreshKey: number; hikerCallsAllTime: number | null }) {
  const balance = useAdminLoad(loadHikerBalance, refreshKey);
  const estimate = hikerCallsAllTime === null ? null : estimateHikerFreeLeft(hikerCallsAllTime, COST_RATES.hikerapiFreeCalls);
  return (
    <Section title="HikerAPI 남은 호출" tag={balance.data ? '실시간' : '추정'}>
      {balance.data ? (
        <>
          <Row title="남은 호출 수" value={`${formatInt(balance.data.requests)}회`} strong />
          {balance.data.amount !== null ? (
            <Row title="남은 금액" sub="한 시간마다 정산돼요" value={`${balance.data.amount.toFixed(2)} ${balance.data.currency ?? ''}`.trim()} />
          ) : null}
          <Note>HikerAPI 잔액 조회(무료, 호출을 쓰지 않음) 결과예요.</Note>
        </>
      ) : balance.error ? (
        estimate ? (
          <>
            <Row
              title={`무료 ${formatInt(COST_RATES.hikerapiFreeCalls)}회 중 남은 호출`}
              sub={`요청 기록 기준 사용 ${formatInt(estimate.used)}회`}
              value={`약 ${formatInt(estimate.left)}회`}
              strong
            />
            <Note>잔액 조회에 실패해 요청 기록으로 추정했어요. 180일 넘은 기록은 정리돼 실제보다 많이 남은 것처럼 보일 수 있어요. ({balance.error})</Note>
          </>
        ) : (
          <Note>잔액을 불러오지 못했어요. ({balance.error})</Note>
        )
      ) : (
        <Note>불러오는 중…</Note>
      )}
    </Section>
  );
}
