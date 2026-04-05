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

    override fun findAll(): List<Place> =
        placeJdbcRepository.findAll().map { it.toDomain() }

    override fun findById(id: Long): Place? =
        placeJdbcRepository.findById(id).orElse(null)?.toDomain()

    override fun deleteById(id: Long) =
        placeJdbcRepository.deleteById(id)
}
