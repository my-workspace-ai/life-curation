package com.lifecuration.infra.persistence

import com.lifecuration.application.model.Place
import com.lifecuration.application.port.PlaceRepositoryPort
import org.springframework.stereotype.Component

@Component
class PlaceRepositoryAdapter(
    private val placeJdbcRepository: PlaceJdbcRepository,
) : PlaceRepositoryPort {

    override fun save(place: Place): Place =
        placeJdbcRepository.save(PlaceEntity.from(place)).toDomain()

    override fun countByUserId(userId: Long): Int =
        placeJdbcRepository.countByUserId(userId)

    override fun findAllByUserId(userId: Long): List<Place> =
        placeJdbcRepository.findAllByUserId(userId).map { it.toDomain() }

    override fun findByIdAndUserId(id: Long, userId: Long): Place? =
        placeJdbcRepository.findByIdAndUserId(id, userId).orElse(null)?.toDomain()

    override fun deleteById(id: Long) =
        placeJdbcRepository.deleteById(id)
}
