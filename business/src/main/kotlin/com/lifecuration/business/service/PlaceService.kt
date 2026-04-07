package com.lifecuration.business.service

import com.lifecuration.business.exception.PlanLimitExceededException
import com.lifecuration.business.model.Place
import com.lifecuration.business.port.PlaceRepositoryPort
import com.lifecuration.business.port.UserPlanRepositoryPort
import com.lifecuration.business.port.YoutubeAnalyzerPort
import com.lifecuration.business.usecase.AnalyzePlaceUseCase
import com.lifecuration.business.usecase.DeletePlaceUseCase
import com.lifecuration.business.usecase.GetPlacesUseCase
import com.lifecuration.business.usecase.SavePlaceUseCase
import com.github.f4b6a3.uuid.UuidCreator
import io.github.oshai.kotlinlogging.KotlinLogging
import java.util.UUID

private val logger = KotlinLogging.logger {}

class PlaceService(
    private val youtubeAnalyzerPort: YoutubeAnalyzerPort,
    private val placeRepositoryPort: PlaceRepositoryPort,
    private val userPlanRepositoryPort: UserPlanRepositoryPort,
) : AnalyzePlaceUseCase, SavePlaceUseCase, GetPlacesUseCase, DeletePlaceUseCase {

    companion object {
        private const val FREE_PLAN_LIMIT = 30
    }

    override fun analyze(youtubeUrl: String): List<Place> {
        logger.debug { "YouTube URL 분석 시작: $youtubeUrl" }
        val results = youtubeAnalyzerPort.analyze(youtubeUrl)
        results.forEachIndexed { i, place -> logger.debug { "파싱 결과 [${i + 1}/${results.size}]: $place" } }
        return results
    }

    override fun save(userId: UUID, places: List<Place>): List<Place> {
        logger.debug { "장소 저장 시작: ${places.size}개" }
        val plan = userPlanRepositoryPort.findByUserId(userId)?.plan ?: "free"
        if (plan == "free") {
            val currentCount = placeRepositoryPort.countByUserId(userId)
            if (currentCount + places.size > FREE_PLAN_LIMIT) {
                throw PlanLimitExceededException()
            }
        }
        return places.map { placeRepositoryPort.save(it.copy(id = UuidCreator.getTimeOrderedEpochPlus1())) }
    }

    override fun getByUserId(userId: UUID): List<Place> =
        placeRepositoryPort.findAllByUserId(userId)

    override fun delete(id: UUID, userId: UUID) {
        placeRepositoryPort.findByIdAndUserId(id, userId)
            ?: throw NoSuchElementException("장소를 찾을 수 없거나 권한이 없습니다.")
        placeRepositoryPort.deleteById(id)
    }
}
