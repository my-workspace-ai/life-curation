package com.lifecuration.business.support

import com.github.f4b6a3.uuid.UuidCreator
import java.util.UUID

/**
 * UUID 생성 유틸리티.
 *
 * 현재 UUID v7 (time-ordered epoch) 을 사용합니다.
 * 생성 라이브러리 교체나 버전 변경이 필요한 경우 이 파일만 수정하면 됩니다.
 */
object UuidGenerator {
    fun generate(): UUID = UuidCreator.getTimeOrderedEpochPlus1()
}
