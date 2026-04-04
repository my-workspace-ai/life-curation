package com.lifecuration.api.domain.place

import com.lifecuration.api.infra.python.PythonScriptRunner
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.stereotype.Service

private val logger = KotlinLogging.logger {}

@Service
class PlaceService(
    private val pythonScriptRunner: PythonScriptRunner,
) {
    fun analyze(youtubeUrl: String): ParsedPlaceDto {
        logger.debug { "YouTube URL 분석 시작: $youtubeUrl" }
        val result = pythonScriptRunner.run(youtubeUrl)
        logger.debug { "Python 파싱 결과: $result" }
        return result
    }
}
