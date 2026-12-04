import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { LinkRow, Muted, TextLink } from '@/components/friends/FriendUi';
import { PlacePicks } from '@/components/friends/PlacePicks';
import { authDeps } from '@/lib/auth';
import type { FriendState } from '@/lib/friends';
import { friendsApi } from '@/lib/friendsApi';
import { alertFailure, haptic } from '@/lib/haptics';
import { pollsClient, withPollsAuth, type OwnerPoll } from '@/lib/polls';
import { againIfLost, canSendToApp, deliverPlan, describePlanFailure, describeSendFailure, preselected, reachedIds, SEND_UNSURE, sendOrder, sentIds, sentLines, withSent } from '@/lib/receivedPlans';
import { fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type Friends = FriendState['friends'];
/** 누구에게 어떻게 보낼지. link 면 공유 창을 연다. 친구와 link 를 함께 고르면 친구에게 보낸 뒤에 연다 */
export interface SendChoice {
  pairIds: string[];
  link: boolean;
}
const LINK_ONLY: SendChoice = { pairIds: [], link: true };

/**
 * 친구에게 보내기. 연결된 친구가 없거나 보낼 수 없는 서버면 묻지 않고 공유 창으로 넘긴다.
 * choose → (저장, 링크에 붙이기) → deliver 순서로 부른다. 이미 보낸 친구는 다시 보내지 않는다.
 * 정하기 전의 투표도 같은 시트로 보낸다.
 */
export function useSendPlan({ poll, draft = false, onPoll, here, from = null }: { poll: OwnerPoll | null; /** 투표를 만들기 전에 친구부터 고른다 */ draft?: boolean; onPoll: (p: OwnerPoll) => void; here: () => boolean; /** 이 친구의 화면에서 시작했다 (연결 id) */ from?: string | null }) {
  const can = poll !== null ? canSendToApp(poll) : draft;
  const [friends, setFriends] = useState<Friends | null>(null);
  const [looked, setLooked] = useState(false);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const answer = useRef<((c: SendChoice | null) => void) | null>(null);
  const chosen = useRef<SendChoice | null>(null);
  const alive = useRef(true);
  const latest = useRef(poll);
  latest.current = poll;

  const read = useCallback(async (): Promise<Friends | null> => {
    const r = await friendsApi.state();
    const list = r.ok ? sendOrder(r.value.friends) : null;
    if (list && alive.current) setFriends(list);
    if (alive.current) setLooked(true);
    return list;
  }, []);
  useEffect(() => {
    alive.current = true;
    if (can) void read();
    return () => {
      alive.current = false;
      answer.current?.(null);
      answer.current = null;
    };
  }, [can, read]);

  const finish = () => {
    answer.current?.(chosen.current);
    answer.current = null;
  };
  /** 시트를 닫은 뒤에 이어 간다. 닫히는 동안에는 공유 창을 열 수 없다 */
  const close = (c: SendChoice | null) => {
    if (!open) return;
    chosen.current = c;
    setOpen(false);
    if (Platform.OS !== 'ios') finish();
  };

  /** null = 닫았다 */
  const choose = async (): Promise<SendChoice | null> => {
    if (!can) return LINK_ONLY;
    const list = (await read()) ?? friends;
    if (!alive.current || !here()) return null;
    if (!list || list.length === 0) return LINK_ONLY;
    setPicked(new Set(preselected(list, latest.current ? sentIds(latest.current) : [], latest.current?.votePairIds ?? [], from)));
    chosen.current = null;
    setOpen(true);
    return new Promise((done) => { answer.current = done; });
  };

  /** 고른 친구에게 보낸다. 보냈으면 보낸 상태가 든 투표를, 못 보냈으면 알리고 null 을 돌려준다. 서버가 받지 않는 투표면 알리지 않고 onRefused 를 부른다 */
  const deliver = async (target: OwnerPoll, pairIds: readonly string[], onRefused?: () => void): Promise<OwnerPoll | null> => {
    const r = await deliverPlan(
      pairIds,
      () => withPollsAuth((t) => pollsClient.send(target.id, pairIds, t), authDeps),
      async () => {
        const m = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
        const found = m.ok ? m.polls.find((p) => p.id === target.id) : undefined;
        return found ? sentIds(found) : null;
      },
    );
    if (r.kind === 'sent') {
      const next = withSent(target, r.sent);
      onPoll(next);
      if (r.missed && here()) alertFailure('연결이 끊긴 친구에게는 보내지 못했어요', '링크로 보낼 수 있어요.');
      else if (here()) haptic('success');
      return next;
    }
    if (!here()) return null;
    if (onRefused && r.kind === 'failed' && (r.failure.error.code === 'NOT_DECIDED' || r.failure.error.code === 'CONFIG_MISSING')) {
      onRefused();
      return null;
    }
    const d = r.kind === 'unsure' ? SEND_UNSURE : describeSendFailure(r.failure, target.decided === null);
    alertFailure(d.title, d.message);
    return null;
  };

  const unsend = async (ids: readonly string[]) => {
    const target = latest.current;
    if (!target || locked.current) return;
    locked.current = true;
    setWorking(true);
    const r = await againIfLost(() => withPollsAuth((t) => pollsClient.unsend(target.id, ids, t), authDeps));
    locked.current = false;
    if (alive.current) setWorking(false);
    if (r.ok) {
      const now = latest.current ?? target;
      const keep = (list: string[]) => list.filter((id) => !ids.includes(id));
      onPoll({ ...now, ...(now.sentPairIds ? { sentPairIds: keep(now.sentPairIds) } : {}), ...(now.savedPairIds ? { savedPairIds: keep(now.savedPairIds) } : {}), ...(now.votePairIds ? { votePairIds: keep(now.votePairIds) } : {}) });
      if (here()) haptic('selection');
    } else if (here()) {
      const d = describePlanFailure(r, { title: '취소했는지 확인하지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
      alertFailure(d.title, d.message);
    }
  };

  const sent = (poll ? sentIds(poll) : []).filter((id) => friends === null || friends.some((f) => f.id === id));
  const list = friends ?? [];
  const left = list.filter((f) => !sent.includes(f.id));
  const ids = left.filter((f) => picked.has(f.id)).map((f) => f.id);
  /** 약속을 앱에서 볼 수 있는 친구 (투표로 보낸 친구 포함) */
  const reached = (poll ? reachedIds(poll) : []).filter((id) => friends === null || friends.some((f) => f.id === id));
  /** 보낸 친구와 담은 친구. 담은 친구는 정한 약속에만 있다 */
  const saved = poll !== null && poll.decided !== null ? poll.savedPairIds : undefined;
  const lines = can ? sentLines(list, reached, saved, poll?.decided === null ? '투표를' : '') : [];
  /** 정하기 전에 투표를 보냈고 약속은 보내지 않은 친구 */
  const voted = poll !== null && poll.decided !== null ? left.filter((f) => poll.votePairIds?.includes(f.id)) : [];

  const sheet: ReactNode = can ? (
    <Sheet open={open} onClose={() => close(null)} onClosed={finish}>
      {left.length > 0 ? (
        <PlacePicks
          items={left.map((f) => ({ key: f.id, name: f.nickname, detail: voted.includes(f) ? '투표를 보낸 친구' : f.overlapCount > 0 ? `둘 다 찜한 곳 ${f.overlapCount}곳` : null }))}
          picked={picked}
          onToggle={(k) => setPicked((s) => {
            const next = new Set(s);
            if (!next.delete(k)) next.add(k);
            return next;
          })}
        />
      ) : null}
      {list.filter((f) => sent.includes(f.id)).map((f) => (
        <View key={f.id}>
          <Muted>{sentLines([f], [f.id], saved, poll?.decided === null ? '투표를' : '')[0]}</Muted>
          <TextLink label="보내기 취소" accessibilityLabel={`${f.nickname} 님에게 보내기 취소`} disabled={working} onPress={() => void unsend([f.id])} />
        </View>
      ))}
      {left.length > 0 ? (
        <>
          {ids.length === 0 ? <Muted>보낼 친구를 골라 주세요.</Muted> : null}
          <Button label="보내기" onPress={() => close({ pairIds: ids, link: false })} disabled={working || ids.length === 0} />
          <Button label="앱으로 보내고 링크도 공유" variant="secondary" accessibilityHint="고른 친구의 앱으로 보낸 뒤 카카오톡 같은 앱으로 링크를 공유해요" onPress={() => close({ pairIds: ids, link: true })} disabled={working || ids.length === 0} />
        </>
      ) : (
        <Button label="링크 보내기" variant="secondary" accessibilityHint="카카오톡 같은 앱으로 링크를 공유해요" onPress={() => close(LINK_ONLY)} disabled={working} />
      )}
      {voted.map((f) => <TextLink key={f.id} label={`${f.nickname} 님에게 보낸 투표 취소`} disabled={working} onPress={() => void unsend([f.id])} />)}
      <LinkRow>
        {left.length > 0 ? <TextLink label="링크만 보내기" accessibilityLabel="고른 친구에게는 보내지 않고 링크만 보내기" disabled={working} onPress={() => close(LINK_ONLY)} /> : null}
        <TextLink label="닫기" onPress={() => close(null)} />
      </LinkRow>
    </Sheet>
  ) : null;

  /** 보낸 상태와 시트. 여러 친구에게 보냈으면 시트에서 고른다 */
  const status = (onManage: () => void): ReactNode => (
    <>
      {lines.length > 0 ? (
        <View>
          {lines.map((l) => <Muted key={l}>{l}</Muted>)}
          <LinkRow>
            <TextLink label={working ? '취소하는 중…' : '보내기 취소'} accessibilityLabel={`${lines.join(', ')}, 보내기 취소`} disabled={working} onPress={() => reached.length === 1 ? void unsend(reached) : onManage()} />
          </LinkRow>
        </View>
      ) : null}
      {sheet}
    </>
  );
  return { choose, deliver, status, hasSent: sent.length > 0, /** 앱에서 이 약속을 보는 친구가 있는지 */ hasReached: can && reached.length > 0, toApp: can && list.length > 0, /** 친구가 있는지 아직 모른다 */ looking: can && !looked, /** 아직 보내지 않은 앱 친구가 있는지 */ left: can && left.length > 0 };
}

function Sheet({ open, onClose, onClosed, children }: { open: boolean; onClose: () => void; onClosed: () => void; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} onDismiss={onClosed}>
      <View style={styles.back}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="보내지 않고 닫기" onPress={onClose} />
        <View style={styles.sheet} accessibilityViewIsModal>
          <ScrollView contentContainerStyle={styles.content} bounces={false}>
            <Text style={styles.title} accessibilityRole="header">누구에게 보낼까요?</Text>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    back: { flex: 1, justifyContent: 'flex-end', backgroundColor: c.scrim },
    sheet: { maxHeight: '80%', backgroundColor: c.background, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
    content: { padding: spacing.xl, paddingBottom: spacing.xxl, gap: spacing.md },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
  });
