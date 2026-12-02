/**
 * 키보드가 올라왔을 때 더 스크롤할 거리 (순수 함수, 좌표는 모두 화면 기준 pt).
 * 입력칸과 같은 묶음의 마지막 요소(저장 버튼)까지 보이게 하고, 자리가 모자라면 입력칸을 우선한다.
 */
export function revealDelta({
  fieldTop,
  fieldBottom,
  blockBottom,
  viewTop,
  visibleBottom,
  margin,
}: {
  fieldTop: number;
  fieldBottom: number;
  /** 입력칸과 저장 버튼을 묶은 영역의 아래쪽. 묶음이 없으면 null */
  blockBottom: number | null;
  viewTop: number;
  /** 키보드 위 (키보드가 가리지 않는 아래쪽 끝) */
  visibleBottom: number;
  margin: number;
}): number {
  const topRoom = fieldTop - viewTop - margin;
  const forField = Math.max(0, fieldBottom + margin - visibleBottom);
  const forBlock = Math.max(0, Math.max(blockBottom ?? fieldBottom, fieldBottom) + margin - visibleBottom);
  const down = Math.max(forField, Math.min(forBlock, Math.max(0, topRoom)));
  if (down > 0) return down;
  return Math.min(0, topRoom);
}
