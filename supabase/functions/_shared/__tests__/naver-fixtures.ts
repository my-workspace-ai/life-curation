// 네이버 지도 리스트 테스트 픽스처 (만든 값, 실제 응답과 같은 필드 이름)

export const SHARE_ID = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** 만든 리스트 응답 (실제 응답과 같은 필드 이름) */
export function bookmark(o: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bookmarkId: 1001,
    name: "테스트 국밥",
    displayName: "",
    px: 127.0557,
    py: 37.5445,
    type: "place",
    sid: "1234567890",
    address: "서울 성동구 테스트로 1",
    memo: "개인 메모는 가져오지 않는다",
    mcid: "DINING",
    mcidName: "음식점",
    available: true,
    useTime: 1764979200000,
    lastUpdateTime: 1764979200000,
    creationTime: 1764979200000,
    ...o,
  };
}

export function listBody(items: Array<Record<string, unknown>>, folder: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    folder: {
      folderId: 42,
      name: "공개 - 테스트 맛집",
      memo: null,
      userId: "test****",
      bookmarkCount: items.length,
      shareId: SHARE_ID,
      encryptedUserIdNo: "ENCRYPTED-OWNER-NO",
      folderType: "SHARED",
      publicationStatus: "PUBLIC",
      ...folder,
    },
    bookmarkList: items,
    unavailableCount: 0,
    mismatchedCount: 0,
    removed: false,
  };
}
