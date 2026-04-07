package com.lifecuration.infra.python

import com.fasterxml.jackson.annotation.JsonProperty
import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.annotation.JsonDeserialize
import com.fasterxml.jackson.databind.deser.std.StdDeserializer
import com.fasterxml.jackson.module.kotlin.readValue
import com.lifecuration.business.model.Place
import com.lifecuration.business.port.YoutubeAnalyzerPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.stereotype.Component

private val logger = KotlinLogging.logger {}

@Component
@ConditionalOnProperty(name = ["app.dev-mode"], havingValue = "false", matchIfMissing = true)
class PythonYoutubeAnalyzer(
    private val objectMapper: ObjectMapper,
    @Value("\${app.python-script-path}") private val scriptPath: String,
) : YoutubeAnalyzerPort {

    override fun analyze(youtubeUrl: String): List<Place> {
        logger.debug { "Python 스크립트 실행: $scriptPath $youtubeUrl" }

        val process = ProcessBuilder("python3", scriptPath, youtubeUrl)
            .redirectErrorStream(true)
            .start()

        val output = process.inputStream.bufferedReader().readText()
        val exitCode = process.waitFor()

        if (exitCode != 0) {
            throw RuntimeException("Python 스크립트 실패 (exit=$exitCode): $output")
        }

        return objectMapper.readValue<List<PythonOutputDto>>(output).map { it.toDomain() }
    }

    private data class PythonOutputDto(
        @JsonProperty("place_name") val placeName: String?,
        @JsonProperty("address") val address: String?,
        @JsonProperty("category") val category: String?,
        @JsonProperty("recommended_menu") val recommendedMenu: List<String>?,
        @JsonProperty("mood") @JsonDeserialize(using = FlexibleStringDeserializer::class) val mood: String?,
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

    /** mood 필드가 문자열이나 배열로 올 때 모두 처리 */
    private class FlexibleStringDeserializer : StdDeserializer<String?>(String::class.java) {
        override fun deserialize(p: JsonParser, ctx: DeserializationContext): String? {
            val node: JsonNode = p.codec.readTree(p)
            return when {
                node.isNull -> null
                node.isArray -> node.map { it.asText() }.filter { it.isNotBlank() }.joinToString(", ")
                else -> node.asText().takeIf { it.isNotBlank() }
            }
        }
    }
}
