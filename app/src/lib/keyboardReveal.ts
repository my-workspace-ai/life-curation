/**
 * 키보드 이벤트에서 키보드 위쪽 좌표를 읽는다 (순수 함수).
 * null: 앱이 백그라운드로 갈 때 iOS 가 보내는 높이 0짜리 이벤트라 무시해야 한다.
 * '크로스페이드 전환 선호'에서는 높이만 있고 좌표가 0으로 온다.
 */
export function keyboardTopOf({ screenY, height }: { screenY: number; height: number }, windowHeight: number): number | null {
  if (height <= 0) return null;
  return screenY > 0 ? screenY : windowHeight - height;
}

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
  grew = 0,
}: {
  fieldTop: number;
  fieldBottom: number;
  /** 입력칸과 저장 버튼을 묶은 영역의 아래쪽. 묶음이 없으면 null */
  blockBottom: number | null;
  viewTop: number;
  /** 키보드 위 (키보드가 가리지 않는 아래쪽 끝) */
  visibleBottom: number;
  margin: number;
  /** 지난번에 잰 뒤 입력칸이 길어진 높이 */
  grew?: number;
}): number {
  const topRoom = fieldTop - viewTop - margin;
  const belowField = fieldBottom + margin - visibleBottom;
  // 입력칸이 보이는 높이보다 커서 위아래가 모두 잘리면, 아래 끝을 보며 쓰던 때(길어지기 전에 아래 끝이 보였다)만
  // 길어진 만큼 따라간다. 가운데를 고치는 중이면 그대로 둔다
  if (topRoom <= 0 && belowField >= 0) return belowField - grew < 1 ? belowField : 0;
  const forField = Math.max(0, belowField);
  const forBlock = Math.max(0, Math.max(blockBottom ?? fieldBottom, fieldBottom) + margin - visibleBottom);
  const down = Math.max(forField, Math.min(forBlock, Math.max(0, topRoom)));
  if (down > 0) return down;
  // 위로 잘린 입력칸을 내릴 때 아래쪽(커서)이 다시 키보드에 가리지 않는 만큼만
  return Math.min(0, Math.max(topRoom, belowField));
}
