package com.lifecuration.application.service

import com.lifecuration.application.model.Place
import com.lifecuration.application.port.PlaceRepositoryPort
import com.lifecuration.application.port.YoutubeAnalyzerPort
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import com.lifecuration.application.usecase.DeletePlaceUseCase
import com.lifecuration.application.usecase.GetPlacesUseCase
import com.lifecuration.application.usecase.SavePlaceUseCase
import io.github.oshai.kotlinlogging.KotlinLogging

private val logger = KotlinLogging.logger {}

class PlaceService(
    private val youtubeAnalyzerPort: YoutubeAnalyzerPort,
    private val placeRepositoryPort: PlaceRepositoryPort,
) : AnalyzePlaceUseCase, SavePlaceUseCase, GetPlacesUseCase, DeletePlaceUseCase {

    override fun analyze(youtubeUrl: String): List<Place> {
        logger.debug { "YouTube URL 분석 시작: $youtubeUrl" }
        val results = youtubeAnalyzerPort.analyze(youtubeUrl)
        results.forEachIndexed { i, place -> logger.debug { "파싱 결과 [${i + 1}/${results.size}]: $place" } }
        return results
    }

    override fun save(places: List<Place>): List<Place> {
        logger.debug { "장소 저장 시작: ${places.size}개" }
        return places.map { placeRepositoryPort.save(it) }
    }

    override fun getByUserId(userId: Long): List<Place> =
        placeRepositoryPort.findAllByUserId(userId)

    override fun delete(id: Long, userId: Long) {
        placeRepositoryPort.findByIdAndUserId(id, userId)
            ?: throw NoSuchElementException("장소를 찾을 수 없거나 권한이 없습니다.")
        placeRepositoryPort.deleteById(id)
    }
}
