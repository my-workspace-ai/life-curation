import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Keyboard, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { PromptInput } from '@/components/PromptInput';
import { PressableScale } from '@/components/PressableScale';
import { createReadyCache, pollsClient, putHandoffPrompt } from '@/lib/polls';
import { fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 앱 실행 중 마지막으로 확인한 준비 상태. 홈에 돌아올 때 카드가 깜빡이지 않게 한다 */
const readyCache = createReadyCache(() => pollsClient.status());

/** 홈에서 문장을 쓰거나(키보드 받아쓰기) 눌러 후보를 추천받고 투표로 보내는 카드. 설계 docs/product/prompt-poll.md */
export function PromptCard({ signedIn }: { signedIn: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const [text, setText] = useState('');
  /** 서버가 투표까지 보낼 준비가 됐는지. 준비됐을 때만 카드를 보여 준다 */
  const [ready, setReady] = useState(readyCache.last);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void readyCache.check().then((v) => {
        if (alive) setReady(v);
      });
      return () => {
        alive = false;
      };
    }, []),
  );
  const go = () => {
    if (text.trim() === '') return;
    Keyboard.dismiss();
    putHandoffPrompt(text);
    router.push('/poll/new');
  };
  if (!ready) return null;
  return (
    <Card style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        어디로 갈지 같이 정하기
      </Text>
      <Text style={styles.body}>가고 싶은 곳을 말하듯 적으면 저장한 곳부터 골라 드려요. 친구에게 투표로 보낼 수도 있어요.</Text>
      <PromptInput value={text} onChange={setText} onSubmit={go} />
      <Button label="추천 받기" onPress={go} disabled={text.trim() === ''} />
      {signedIn ? (
        <View style={styles.row}>
          <PressableScale feedback="link" accessibilityRole="link" onPress={() => router.push('/poll')} style={styles.link}>
            <Text style={styles.linkText}>보낸 투표 보기</Text>
          </PressableScale>
        </View>
      ) : null}
    </Card>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    card: { gap: spacing.md },
    title: { fontSize: fontSize.bodyLarge, fontWeight: fontWeight.semibold, color: c.textPrimary },
    body: { fontSize: fontSize.body, lineHeight: lineHeight.body, color: c.textSecondary },
    row: { alignItems: 'center' },
    link: { minHeight: size.minTouch, justifyContent: 'center', paddingHorizontal: spacing.md },
    linkText: { fontSize: fontSize.body, fontWeight: fontWeight.semibold, color: c.accentText },
  });
