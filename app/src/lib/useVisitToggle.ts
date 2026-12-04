/**
 * 목록과 지도에서 "가 봤어요"를 바로 남기고 되돌린다. 화면을 먼저 바꾸고 실패하면 되돌린다 (rpc/set_place_visit).
 * 이 화면에서 방금 남긴 기록은 묻지 않고 되돌린다. 그 전의 기록은 게시물 화면과 같이 확인을 받는다.
 */
import { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';

import { refreshDrawerNudges } from './drawerNudgeSync';
import { alertFailure, haptic } from './haptics';
import type { SavedPlace, SavedPost } from './myPosts';
import { describeVisitError, isVisited, optimisticVisit, setPlaceVisit, visitOf, withVisit, type VisitState } from './placeVisit';
import { refreshPlanReminders } from './planReminderSync';
import { supabase } from './supabase';

type Update = (change: (posts: SavedPost[]) => SavedPost[]) => void;

export interface VisitToggle {
  busy: ReadonlySet<string>;
  /** 이 화면에서 방금 가 봤다고 남긴 장소 id */
  fresh: ReadonlySet<string>;
  toggle: (place: SavedPlace) => void;
  /** 목록을 읽기 전에 부른다. 돌려준 함수가 false 면 그 사이에 바뀐 것이 있어 읽은 목록을 버린다 (끝나면 다시 읽는다) */
  beginRead: () => () => boolean;
  /** 조건을 바꾸면 방금 남긴 줄을 더 붙잡지 않는다 */
  release: () => void;
}

export function useVisitToggle(update: Update, reload: () => void): VisitToggle {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const local = useRef({ changes: 0, pending: 0, again: false });
  const working = useRef(new Set<string>());
  /** 방금 남기기 전의 상태. 되돌리면 응답을 기다리는 동안에도 앞의 위치(곧 잊힐 곳 등)로 돌아온다 */
  const undo = useRef(new Map<string, VisitState>());
  const latest = useRef({ update, reload });
  latest.current = { update, reload };

  const change = useCallback(async (place: SavedPlace, visited: boolean) => {
    const id = place.id as string;
    const before = visitOf(place);
    const show = (v: VisitState) => latest.current.update((posts) => posts.map((p) => withVisit(p, id, v)));
    working.current.add(id);
    local.current.changes += 1;
    local.current.pending += 1;
    setBusy(new Set(working.current));
    setFresh((prev) => {
      const next = new Set(prev);
      if (visited) next.add(id);
      else next.delete(id);
      return next;
    });
    const back = visited ? undefined : undo.current.get(id);
    if (visited) undo.current.set(id, before);
    else undo.current.delete(id);
    show(back ?? optimisticVisit(before, visited, null));
    const r = await setPlaceVisit((fn, args) => (supabase ? supabase.rpc(fn, args) : Promise.reject(new Error('no client'))), id, visited, null);
    working.current.delete(id);
    local.current.pending -= 1;
    setBusy(new Set(working.current));
    if (r.ok) {
      show({ ...before, ...back, ...r.visit });
      haptic('success');
      AccessibilityInfo.announceForAccessibility(visited ? '다녀온 곳으로 표시했어요' : '다녀온 기록을 되돌렸어요');
      void refreshDrawerNudges();
      refreshPlanReminders();
    } else {
      console.log(`[my] visit error=${r.kind}`);
      show(before);
      if (visited) undo.current.delete(id);
      else if (back) undo.current.set(id, back);
      setFresh((prev) => {
        const next = new Set(prev);
        if (visited) next.delete(id);
        return next;
      });
      const d = describeVisitError(r.kind);
      alertFailure(d.title, d.message);
    }
    if (local.current.pending === 0 && (local.current.again || (!r.ok && r.kind === 'not_found'))) {
      local.current.again = false;
      latest.current.reload();
    }
  }, []);

  const toggle = useCallback(
    (place: SavedPlace) => {
      const id = place.id;
      if (!id || working.current.has(id)) return;
      if (!isVisited(place)) return void change(place, true);
      if (fresh.has(id) && !place.visitNote) return void change(place, false);
      Alert.alert('다녀온 기록을 지울까요?', place.visitNote ? '남긴 한 줄 기록도 함께 지워져요.' : undefined, [
        { text: '취소', style: 'cancel' },
        { text: '지우기', style: 'destructive', onPress: () => void change(place, false) },
      ]);
    },
    [change, fresh],
  );

  const beginRead = useCallback(() => {
    const at = local.current.changes;
    return () => {
      if (local.current.pending === 0 && at === local.current.changes) return true;
      if (local.current.pending > 0) local.current.again = true;
      else latest.current.reload();
      return false;
    };
  }, []);

  const release = useCallback(() => setFresh((prev) => (prev.size === 0 ? prev : new Set())), []);

  return { busy, fresh, toggle, beginRead, release };
}
