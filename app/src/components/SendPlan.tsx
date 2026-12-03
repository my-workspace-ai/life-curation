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
import { againIfLost, deliverPlan, describePlanFailure, preselected, sendOrder, sentLine } from '@/lib/receivedPlans';
import { fontSize, fontWeight, radius, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

type Friends = FriendState['friends'];
/** 누구에게 어떻게 보낼지. link 면 공유 창을 연다 */
export interface SendChoice {
  pairIds: string[];
  link: boolean;
}
const LINK_ONLY: SendChoice = { pairIds: [], link: true };
const UNSURE = { title: '보냈는지 확인하지 못했어요', message: "인터넷 연결을 확인하고 '친구에게 다시 보내기'를 눌러 주세요. 이미 보낸 친구에게 두 번 가지 않아요." };

/**
 * 친구에게 보내기. 연결된 친구가 없거나 보낼 수 없는 서버면 묻지 않고 공유 창으로 넘긴다.
 * choose → (저장, 링크에 붙이기) → deliver 순서로 부른다. 이미 보낸 친구는 다시 보내지 않는다.
 */
export function useSendPlan({ poll, onPoll, here }: { poll: OwnerPoll | null; onPoll: (p: OwnerPoll) => void; here: () => boolean }) {
  const can = poll?.sentPairIds !== undefined && !poll.hidden && poll.shareUrl !== null;
  const [friends, setFriends] = useState<Friends | null>(null);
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
    setPicked(new Set(preselected(list, latest.current?.sentPairIds ?? [])));
    chosen.current = null;
    setOpen(true);
    return new Promise((done) => { answer.current = done; });
  };

  /** 고른 친구에게 보낸다. 보냈으면 보낸 상태가 든 투표를, 못 보냈으면 알리고 null 을 돌려준다 */
  const deliver = async (target: OwnerPoll, pairIds: readonly string[]): Promise<OwnerPoll | null> => {
    const r = await deliverPlan(
      pairIds,
      () => withPollsAuth((t) => pollsClient.send(target.id, pairIds, t), authDeps),
      async () => {
        const m = await withPollsAuth((t) => pollsClient.mine(t), authDeps);
        return m.ok ? m.polls.find((p) => p.id === target.id)?.sentPairIds ?? null : null;
      },
    );
    if (r.kind === 'sent') {
      const next = { ...target, sentPairIds: [...new Set([...(target.sentPairIds ?? []), ...r.sent])] };
      onPoll(next);
      if (r.missed && here()) alertFailure('연결이 끊긴 친구에게는 보내지 못했어요', '링크로 보낼 수 있어요.');
      else if (here()) haptic('success');
      return next;
    }
    if (!here()) return null;
    const d = r.kind === 'unsure' ? UNSURE : describePlanFailure(r.failure, { title: '친구에게 보내지 못했어요', message: "잠시 뒤 '친구에게 다시 보내기'를 눌러 주세요." });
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
      onPoll({ ...now, sentPairIds: (now.sentPairIds ?? []).filter((id) => !ids.includes(id)) });
      if (here()) haptic('selection');
    } else if (here()) {
      const d = describePlanFailure(r, { title: '취소했는지 확인하지 못했어요', message: '잠시 뒤 다시 눌러 주세요.' });
      alertFailure(d.title, d.message);
    }
  };

  const sent = (poll?.sentPairIds ?? []).filter((id) => friends === null || friends.some((f) => f.id === id));
  const list = friends ?? [];
  const left = list.filter((f) => !sent.includes(f.id));
  const ids = left.filter((f) => picked.has(f.id)).map((f) => f.id);
  const line = can ? sentLine(list, sent) : null;

  const sheet: ReactNode = can ? (
    <Sheet open={open} onClose={() => close(null)} onClosed={finish}>
      {left.length > 0 ? (
        <PlacePicks
          items={left.map((f) => ({ key: f.id, name: f.nickname, detail: f.overlapCount > 0 ? `둘 다 찜한 곳 ${f.overlapCount}곳` : null }))}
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
          <Muted>{`${f.nickname}님에게 보냈어요`}</Muted>
          <TextLink label="보내기 취소" accessibilityLabel={`${f.nickname}님에게 보내기 취소`} disabled={working} onPress={() => void unsend([f.id])} />
        </View>
      ))}
      {left.length > 0 ? <Button label="보내기" onPress={() => close({ pairIds: ids, link: false })} disabled={working || ids.length === 0} /> : null}
      <Button label="링크만 보내기" variant="secondary" accessibilityHint="고른 친구에게는 보내지 않고 카카오톡 같은 앱으로 링크를 공유해요" onPress={() => close(LINK_ONLY)} disabled={working} />
      <LinkRow>
        <TextLink label="닫기" onPress={() => close(null)} />
      </LinkRow>
    </Sheet>
  ) : null;

  /** 보낸 상태와 시트. 여러 친구에게 보냈으면 시트에서 고른다 */
  const status = (onManage: () => void): ReactNode => (
    <>
      {line ? (
        <View>
          <Muted>{line}</Muted>
          <LinkRow>
            <TextLink label={working ? '취소하는 중…' : '보내기 취소'} accessibilityLabel={`${line}, 보내기 취소`} disabled={working} onPress={() => sent.length === 1 ? void unsend(sent) : onManage()} />
          </LinkRow>
        </View>
      ) : null}
      {sheet}
    </>
  );
  return { choose, deliver, status, hasSent: sent.length > 0 };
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
