import { useState } from 'react';
import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { PromptInput } from '@/components/PromptInput';
import { PressableScale } from '@/components/PressableScale';
import { fontSize, fontWeight, lineHeight, size, spacing, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 홈: 문장을 쓰거나(키보드 받아쓰기) 눌러 후보를 추천받고 투표로 보낸다. 설계 docs/product/prompt-poll.md */
export function PromptCard({ signedIn }: { signedIn: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const [text, setText] = useState('');
  const go = () => router.push({ pathname: '/poll/new', params: { text: text.trim() } });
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
