package com.lifecuration.infra.python

import com.lifecuration.business.model.Place
import com.lifecuration.business.port.YoutubeAnalyzerPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.stereotype.Component

private val logger = KotlinLogging.logger {}

@Component
@ConditionalOnProperty(name = ["app.dev-mode"], havingValue = "true")
class MockYoutubeAnalyzer : YoutubeAnalyzerPort {

    override fun analyze(youtubeUrl: String): List<Place> {
        logger.info { "[DEV] MockYoutubeAnalyzer 실행 — 가짜 장소 데이터 반환" }
        return listOf(
            Place(
                placeName = "성수연방",
                address = "서울 성동구 연무장길 11",
                category = "카페",
                recommendedMenu = listOf("아인슈페너", "크로플"),
                mood = "힙하고 감각적인",
                thumbnailUrl = null,
            ),
            Place(
                placeName = "할머니맥주",
                address = "서울 마포구 와우산로 21",
                category = "바",
                recommendedMenu = listOf("생맥주", "닭강정"),
                mood = "편안하고 복고풍의",
                thumbnailUrl = null,
            ),
            Place(
                placeName = "광장시장",
                address = "서울 종로구 창경궁로 88",
                category = "시장",
                recommendedMenu = listOf("빈대떡", "육회", "마약김밥"),
                mood = "활기차고 전통적인",
                thumbnailUrl = null,
            ),
        )
    }
}
