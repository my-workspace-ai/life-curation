package com.lifecuration.infra.python

import com.fasterxml.jackson.annotation.JsonProperty
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.lifecuration.application.model.Place
import com.lifecuration.application.port.YoutubeAnalyzerPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component

private val logger = KotlinLogging.logger {}

@Component
class PythonYoutubeAnalyzer(
    private val objectMapper: ObjectMapper,
    @Value("\${app.python-script-path}") private val scriptPath: String,
) : YoutubeAnalyzerPort {

    override fun analyze(youtubeUrl: String): Place {
        logger.debug { "Python 스크립트 실행: $scriptPath $youtubeUrl" }

        val process = ProcessBuilder("python3", scriptPath, youtubeUrl)
            .redirectErrorStream(true)
            .start()

        val output = process.inputStream.bufferedReader().readText()
        val exitCode = process.waitFor()

        if (exitCode != 0) {
            throw RuntimeException("Python 스크립트 실패 (exit=$exitCode): $output")
        }

        return objectMapper.readValue<PythonOutputDto>(output).toDomain()
    }

    private data class PythonOutputDto(
        @JsonProperty("place_name") val placeName: String?,
        @JsonProperty("address") val address: String?,
        @JsonProperty("category") val category: String?,
        @JsonProperty("recommended_menu") val recommendedMenu: List<String>?,
        @JsonProperty("mood") val mood: String?,
        @JsonProperty("thumbnail_url") val thumbnailUrl: String?,
    ) {
        fun toDomain() = Place(
            placeName = placeName,
            address = address,
            category = category,
            recommendedMenu = recommendedMenu,
            mood = mood,
            thumbnailUrl = thumbnailUrl,
        )
    }
}
