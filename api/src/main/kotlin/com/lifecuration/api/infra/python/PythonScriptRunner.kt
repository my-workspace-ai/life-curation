package com.lifecuration.api.infra.python

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.lifecuration.api.domain.place.ParsedPlaceDto
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component

private val logger = KotlinLogging.logger {}

@Component
class PythonScriptRunner(
    private val objectMapper: ObjectMapper,
    @Value("\${app.python-script-path}") private val scriptPath: String,
) {
    fun run(youtubeUrl: String): ParsedPlaceDto {
        logger.debug { "Python 스크립트 실행: $scriptPath $youtubeUrl" }

        val process = ProcessBuilder("python3", scriptPath, youtubeUrl)
            .redirectErrorStream(true)
            .start()

        val output = process.inputStream.bufferedReader().readText()
        val exitCode = process.waitFor()

        if (exitCode != 0) {
            throw RuntimeException("Python 스크립트 실패 (exit=$exitCode): $output")
        }

        return objectMapper.readValue(output)
    }
}
