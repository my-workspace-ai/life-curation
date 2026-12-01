import { useEffect, useState } from 'react';
import { Image, StyleSheet } from 'react-native';

import { radius, size, type Colors } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useTheme';

/** 게시물 썸네일. CDN·storage 주소는 만료·삭제될 수 있다 → 로드 실패하면 자리째 숨김 */
export function Thumbnail({ uri, label }: { uri: string | null; label: string }) {
  const styles = useThemedStyles(makeStyles);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [uri]);
  if (!uri || failed) return null;
  return (
    <Image
      source={{ uri }}
      style={styles.thumb}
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
  });
