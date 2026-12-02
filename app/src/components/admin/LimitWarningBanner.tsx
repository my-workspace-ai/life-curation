/**
 * 관리자 화면 맨 위 경고: 서비스 전체 한도(분석·취향 문장)의 오늘 사용량이 80%를 넘으면 보여 준다.
 * 데이터: admin_list_settings() (한도 탭과 같은 RPC). 불러오지 못하면 아무것도 그리지 않는다.
 */
import { Text } from 'react-native';

import { PressableScale } from '@/components/PressableScale';
import { makeAdminStyles, useAdminLoad } from '@/components/admin/AdminParts';
import { loadSettings } from '@/lib/adminInsightsApi';
import { limitWarnings, warningText } from '@/lib/adminSettings';
import { useThemedStyles } from '@/theme/useTheme';

export function LimitWarningBanner({ refreshKey, onPress }: { refreshKey: number; onPress: () => void }) {
  const styles = useThemedStyles(makeAdminStyles);
  const { data } = useAdminLoad(loadSettings, refreshKey);
  const warnings = data ? limitWarnings(data) : [];
  if (warnings.length === 0) return null;
  return (
    <PressableScale feedback="card"
      accessibilityRole="button"
      accessibilityHint="한도 탭으로 이동합니다"
      onPress={onPress}
      style={styles.warn}
    >
      <Text style={styles.warnTitle}>오늘 한도의 80%를 넘었어요</Text>
      {warnings.map((w) => (
        <Text key={w.key} style={styles.warnBody}>
          {warningText(w)}
        </Text>
      ))}
      <Text style={styles.warnBody}>다 쓴 한도의 기능은 내일까지 막혀요. 서비스 전체 한도는 모든 회원, 비로그인 한도는 로그인하지 않은 사람에게 적용돼요. 한도 탭에서 값을 확인하세요.</Text>
    </PressableScale>
  );
}
