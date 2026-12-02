import { useEffect, useState } from 'react';
import { Image, StyleSheet } from 'react-native';

import { postCard, radius, size, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/**
 * 게시물 썸네일. CDN·storage 주소는 만료·삭제될 수 있다 → 로드 실패하면 자리째 숨김.
 * small: 내 장소 목록 카드용 (훑어보기 좋게 작게)
 */
export function Thumbnail({ uri, label, small = false }: { uri: string | null; label: string; small?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  if (!uri || failed) return null;
  return (
    <Image
      source={{ uri }}
      style={small ? styles.thumbSmall : styles.thumb}
      resizeMode="cover"
      accessibilityIgnoresInvertColors
      accessibilityLabel={label}
      onError={() => setFailed(true)}
    />
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    thumb: { width: size.thumbWidth, height: size.thumbHeight, borderRadius: radius.md, backgroundColor: c.surfaceMuted },
    thumbSmall: { width: postCard.thumbWidth, height: postCard.thumbHeight, borderRadius: radius.sm, backgroundColor: c.surfaceMuted },
  });
