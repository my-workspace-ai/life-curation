/** 약속과 투표 알림을 권할지 — 순수 로직 (Node 테스트용). 화면은 components/friends/AlertOffer.tsx */
export interface AlertOfferState {
  /** 닫았거나 허용하지 않았다 */
  no: boolean;
}

export const alertOfferKey = (userId: string): string => `lc.alertOffer.${userId}`;

/** 약속 화면에서 닫았는지 */
export const planOfferKey = (userId: string): string => `lc.alertOffer.plan.${userId}`;

export function parseAlertOffer(raw: string | null): AlertOfferState {
  try {
    const v = (raw === null ? null : JSON.parse(raw)) as Partial<AlertOfferState> | null;
    return { no: v?.no === true };
  } catch {
    return { no: false };
  }
}

/** wanted = 이 기기에서 직접 켠 회원, denied = 휴대폰 설정에서 거부 */
export function canOfferAlerts(s: AlertOfferState, now: { ios: boolean; on: boolean; wanted: boolean; denied: boolean }): boolean {
  return now.ios && !now.on && !now.wanted && !now.denied && !s.no;
}
