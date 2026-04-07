package com.lifecuration.infra.persistence

import com.lifecuration.business.model.Place
import com.lifecuration.business.port.PlaceRepositoryPort
import org.springframework.stereotype.Component
import java.util.UUID

@Component
class PlaceRepositoryAdapter(
    private val placeJdbcRepository: PlaceJdbcRepository,
) : PlaceRepositoryPort {

    override fun save(place: Place): Place {
        val entity = PlaceEntity.from(place)
        return if (placeJdbcRepository.existsById(entity.id)) {
            placeJdbcRepository.update(entity).toDomain()
        } else {
            placeJdbcRepository.insert(entity).toDomain()
        }
    }

    override fun countByUserId(userId: UUID): Int =
        placeJdbcRepository.countByUserId(userId)

    override fun findAllByUserId(userId: UUID): List<Place> =
        placeJdbcRepository.findAllByUserId(userId).map { it.toDomain() }

    override fun findByIdAndUserId(id: UUID, userId: UUID): Place? =
        placeJdbcRepository.findByIdAndUserId(id, userId).orElse(null)?.toDomain()

    override fun deleteById(id: UUID) =
        placeJdbcRepository.deleteById(id)
}
