import { useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

import { Button } from '@/components/Button';
import { KeyboardBlock, KeyboardFormScroll } from '@/components/KeyboardForm';
import { Message } from '@/components/Message';
import { PressableScale } from '@/components/PressableScale';
import type { SavedPlace } from '@/lib/myPosts';
import {
  applySearchResult,
  checkSearchQuery,
  describePlacesFailure,
  draftCoords,
  draftFromPlace,
  emptyDraft,
  LIMITS,
  placeInputFromDraft,
  placeInputFromSearchResult,
  type PlaceDraft,
  type PlaceInput,
  type SearchOutcome,
  type SearchResult,
} from '@/lib/placesClient';
import { fontSize, fontWeight, lineHeight, radius, size, spacing, type Colors } from '@/theme/tokens';
import { useTheme, useThemedStyles } from '@/theme/useTheme';

/**
 * TextInput maxLength 는 UTF-16 단위로 센다. 상한은 코드 포인트 기준(서버와 같음)이라
 * 이모지가 먼저 잘리지 않게 2배로 열어 두고, 정확한 검사는 placeInputFromDraft·checkSearchQuery 가 한다.
 */
const inputMaxLength = (codePoints: number) => codePoints * 2;

export type SubmitError = { title: string; message: string } | null;

/**
 * 장소 추가·수정 시트 (Modal pageSheet).
 * - 추가: 가게 이름 검색 → 결과를 고르면 바로 추가. 결과가 없으면 "직접 입력"으로 이름·주소를 써서 추가 (좌표 없음).
 * - 수정: 이름·주소·카테고리·추천 메뉴·분위기 폼. "검색해서 다시 고르기"로 이름·주소·카테고리·좌표를 채운다.
 *   이름이나 주소를 직접 고치면 좌표는 빼고 보낸다 (placesClient.placeInputFromDraft).
 * 열 때마다 상태를 새로 시작하도록 부모가 key 를 바꿔 준다.
 */
export function PlaceEditorSheet({
  visible,
  mode,
  place,
  onClose,
  onSubmit,
  search,
}: {
  visible: boolean;
  mode: 'add' | 'edit';
  /** 수정할 장소 (mode="edit") */
  place: SavedPlace | null;
  onClose: () => void;
  /** 저장 요청. 성공하면 null, 실패하면 화면에 보일 오류 */
  onSubmit: (input: PlaceInput) => Promise<SubmitError>;
  search: (query: string) => Promise<SearchOutcome>;
}) {
  const { scheme, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [view, setView] = useState<'search' | 'form'>(mode === 'add' ? 'search' : 'form');
  const [draft, setDraft] = useState<PlaceDraft>(() => (place ? draftFromPlace(place) : emptyDraft()));
  const [query, setQuery] = useState(mode === 'edit' && place?.place_name ? place.place_name : '');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searchError, setSearchError] = useState<SubmitError>(null);
  const [saving, setSaving] = useState(false);
  // saving 상태는 다음 렌더에야 반영되므로, 연속 탭으로 저장 요청이 두 번 나가지 않게 ref 로 막는다
  const savingRef = useRef(false);
  const [submitError, setSubmitError] = useState<SubmitError>(null);

  const title = mode === 'add' ? '장소 추가' : '장소 수정';
  const inputProps: Partial<TextInputProps> = {
    placeholderTextColor: colors.textTertiary,
    selectionColor: colors.accent,
    keyboardAppearance: scheme,
    autoCorrect: false,
  };

  const runSearch = async () => {
    const checked = checkSearchQuery(query);
    if (!checked.ok) {
      setSearchError({ title: checked.message, message: '' });
      return;
    }
    // 결과와 오류가 입력칸 아래에 나온다 (키보드의 검색 키와 같게)
    Keyboard.dismiss();
    setSearching(true);
    setSearchError(null);
    try {
      const r = await search(checked.query);
      if (r.ok) {
        setResults(r.results);
      } else {
        const d = describePlacesFailure(r);
        setResults(null);
        setSearchError({ title: d.title, message: d.message });
      }
    } finally {
      setSearching(false);
    }
  };

  const submit = async (input: PlaceInput) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSubmitError(null);
    try {
      const err = await onSubmit(input);
      if (err) setSubmitError(err);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onPickResult = (r: SearchResult) => {
    if (savingRef.current) return;
    if (mode === 'add') {
      void submit(placeInputFromSearchResult(r));
      return;
    }
    setDraft((d) => applySearchResult(d, r));
    setSubmitError(null);
    setView('form');
  };

  const onManualEntry = () => {
    // 추가: 검색어를 이름 칸에 미리 넣고 폼으로. 수정: 폼으로 돌아가기
    if (mode === 'add') setDraft(emptyDraft(query.trim()));
    setSubmitError(null);
    setView('form');
  };

  const onSaveForm = () => {
    if (savingRef.current) return;
    const r = placeInputFromDraft(draft);
    if (!r.ok) {
      setSubmitError({ title: r.message, message: '' });
      return;
    }
    void submit(r.input);
  };

  const coordsDropped = draft.coords !== null && draftCoords(draft) === null;
  const set = (field: keyof Pick<PlaceDraft, 'place_name' | 'address' | 'category' | 'menuText' | 'mood'>) => (text: string) =>
    setDraft((d) => ({ ...d, [field]: text }));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.flex}>
        <View style={styles.header}>
          <Text style={styles.headerTitle} accessibilityRole="header">
            {title}
          </Text>
          <PressableScale feedback="link" accessibilityRole="button" accessibilityLabel={`${title} 닫기`} onPress={onClose} hitSlop={spacing.sm} style={styles.headerButton}>
            <Text style={styles.link}>닫기</Text>
          </PressableScale>
        </View>

        <KeyboardFormScroll avoid="resize" style={styles.flex} contentContainerStyle={styles.content}>
          {view === 'search' ? (
            <>
              <Text style={styles.muted}>
                {mode === 'add' ? '가게 이름으로 검색해서 고르면 바로 추가돼요.' : '검색해서 고르면 이름·주소·카테고리·지도 위치를 채워요.'}
              </Text>
              <View style={styles.searchRow}>
                <TextInput
                  {...inputProps}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="가게 이름 (예: 송리단길 카페)"
                  accessibilityLabel="가게 이름 검색어"
                  returnKeyType="search"
                  onSubmitEditing={runSearch}
                  maxLength={inputMaxLength(LIMITS.query)}
                  autoFocus
                  style={[styles.input, styles.flex1]}
                />
                <View style={styles.searchButton}>
                  <Button label="검색" onPress={runSearch} disabled={searching || saving} accessibilityLabel="가게 검색" />
                </View>
              </View>

              {searching ? <ActivityIndicator color={colors.accent} accessibilityLabel="검색 중" /> : null}
              {searchError ? <Message tone="error" title={searchError.title} body={searchError.message || undefined} /> : null}

              {results !== null && !searching ? (
                results.length > 0 ? (
                  <View style={styles.results}>
                    {results.map((r, i) => (
                      <PressableScale
                        feedback="row"
                        key={`${i}-${r.place_name}-${r.address ?? ''}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${r.place_name}, ${r.address ?? '주소 없음'}${r.category ? `, ${r.category}` : ''}`}
                        accessibilityHint={mode === 'add' ? '이 장소를 게시물에 추가해요' : '이 장소의 정보로 채워요'}
                        accessibilityState={{ disabled: saving }}
                        disabled={saving}
                        onPress={() => onPickResult(r)}
                        style={styles.resultRow}
                      >
                        <View style={styles.resultTitleRow}>
                          <Text style={styles.resultName}>{r.place_name}</Text>
                          {r.category ? <Text style={styles.resultCategory}>{r.category}</Text> : null}
                        </View>
                        <Text style={styles.resultAddress}>{r.address ?? '주소 없음'}</Text>
                      </PressableScale>
                    ))}
                  </View>
                ) : (
                  <Message title="검색 결과가 없어요" body="다른 이름으로 검색하거나, 이름과 주소를 직접 입력해 주세요." />
                )
              ) : null}

              {saving ? <ActivityIndicator color={colors.accent} accessibilityLabel="저장 중" /> : null}
              {submitError ? <Message tone="error" title={submitError.title} body={submitError.message || undefined} /> : null}

              <Button
                label={mode === 'add' ? '찾는 곳이 없어요. 직접 입력할게요' : '검색하지 않고 돌아가기'}
                variant="secondary"
                onPress={onManualEntry}
                disabled={saving}
              />
            </>
          ) : (
            <>
              <Field label="장소 이름 (필수)">
                <TextInput {...inputProps} value={draft.place_name} onChangeText={set('place_name')} placeholder="가게 이름" accessibilityLabel="장소 이름" maxLength={inputMaxLength(LIMITS.place_name)} style={styles.input} />
              </Field>
              <Field label="주소">
                <TextInput {...inputProps} value={draft.address} onChangeText={set('address')} placeholder="예: 서울 송파구 백제고분로 1" accessibilityLabel="주소" maxLength={inputMaxLength(LIMITS.address)} style={styles.input} />
              </Field>
              <Field label="카테고리">
                <TextInput {...inputProps} value={draft.category} onChangeText={set('category')} placeholder="예: 카페" accessibilityLabel="카테고리" maxLength={inputMaxLength(LIMITS.category)} style={styles.input} />
              </Field>
              <Field label="추천 메뉴 (쉼표로 구분)">
                <TextInput {...inputProps} value={draft.menuText} onChangeText={set('menuText')} placeholder="예: 라떼, 스콘" accessibilityLabel="추천 메뉴, 쉼표로 구분" style={styles.input} />
              </Field>
              <KeyboardBlock style={styles.lastBlock}>
                <Field label="분위기">
                  <TextInput {...inputProps} value={draft.mood} onChangeText={set('mood')} placeholder="예: 조용하고 아늑해요" accessibilityLabel="분위기" maxLength={inputMaxLength(LIMITS.mood)} style={styles.input} />
                </Field>

                <Text style={styles.meta} accessibilityLiveRegion="polite">
                  {draftCoords(draft)
                    ? '지도 위치가 함께 저장돼요.'
                    : coordsDropped
                      ? '이름이나 주소를 직접 고쳐서 지도 위치는 빼고 저장해요. 정확한 위치가 필요하면 검색해서 다시 골라 주세요.'
                      : '지도 위치 없이 저장해요. 지도 링크는 이름·주소로 검색해요.'}
                </Text>

                <Button
                  label="검색해서 다시 고르기"
                  variant="secondary"
                  disabled={saving}
                  onPress={() => {
                    if (!query.trim() && draft.place_name.trim()) setQuery(draft.place_name.trim());
                    setResults(null);
                    setSearchError(null);
                    setView('search');
                  }}
                />
                {submitError ? <Message tone="error" title={submitError.title} body={submitError.message || undefined} /> : null}
                <Button label={saving ? '저장 중…' : '저장'} onPress={onSaveForm} disabled={saving} accessibilityLabel={`${title} 저장`} />
              </KeyboardBlock>
            </>
          )}
        </KeyboardFormScroll>
      </View>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    flex1: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.lg,
      backgroundColor: c.chrome,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.chromeBorder,
    },
    headerTitle: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    headerButton: { paddingVertical: spacing.xs },
    link: { fontSize: fontSize.body, fontWeight: fontWeight.medium, color: c.accentText },
    lastBlock: { gap: spacing.lg },
    content: { padding: spacing.xl, gap: spacing.lg },
    muted: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    meta: { fontSize: fontSize.caption, color: c.textTertiary },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    searchButton: { minWidth: size.minTouch },
    input: {
      minHeight: size.minTouch,
      backgroundColor: c.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: spacing.md,
      fontSize: fontSize.body,
      color: c.textPrimary,
    },
    results: {
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
    },
    resultRow: {
      gap: spacing.xs,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      backgroundColor: c.surface,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    resultTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    resultName: { flexShrink: 1, fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.textPrimary },
    resultCategory: { fontSize: fontSize.caption, color: c.textTertiary },
    resultAddress: { fontSize: fontSize.caption, color: c.textSecondary },
    field: { gap: spacing.xs },
    fieldLabel: { fontSize: fontSize.caption, fontWeight: fontWeight.semibold, color: c.textTertiary },
  });
