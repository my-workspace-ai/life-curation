package com.lifecuration.application.service

import com.lifecuration.application.model.Place
import com.lifecuration.application.port.YoutubeAnalyzerPort
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import io.github.oshai.kotlinlogging.KotlinLogging

private val logger = KotlinLogging.logger {}

class PlaceService(
    private val youtubeAnalyzerPort: YoutubeAnalyzerPort,
) : AnalyzePlaceUseCase {

    override fun analyze(youtubeUrl: String): List<Place> {
        logger.debug { "YouTube URL 분석 시작: $youtubeUrl" }
        val results = youtubeAnalyzerPort.analyze(youtubeUrl)
        results.forEachIndexed { i, place -> logger.debug { "파싱 결과 [${i + 1}/${results.size}]: $place" } }
        return results
    }
}
